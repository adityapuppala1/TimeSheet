/**
 * Interview and offer settings (programme phase 4 D5, D12, D14, D20): one versioned row, the contract's defaults while it does not
 * exist. Read by hr-interviews/ and hr-offers/.
 */
import { isDeepStrictEqual } from "node:util";
import type { Prisma } from "@prisma/client";
import { HR_DEFAULT_INTERVIEW_OFFER_SETTINGS, SUPER_ADMIN_ONLY_SETTINGS, hrInterviewOfferSettingsInputSchema, hrRoundsForJob, type HrInterviewOfferSettingsInput, type HrInterviewOfferSettingsView, type HrJobRound, type HrPayCurrency } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { AppError } from "../../middleware/error.js";
import { hrKeyRingConfigured } from "../../utils/hr-crypto.js";
import { auditTx } from "../audit.service.js";
import type { HrHiringActor } from "../hr-approval-requests/approval-requests.service.js";
import { hrHiringAiOn } from "../hr-hiring/ai/index.js";
import { hrStringsOf } from "../hr-hiring/application-views.js";
import { getHrHiringSettings } from "../hr-hiring/settings.js";
import { HR_ORG_PERSON_WHERE, hrOrgTransaction, ipOf } from "../hr-organisation/org-shared.js";
import { assertHrmsModuleEnabled } from "../hrms-settings.service.js";
import { withoutReservedSettings } from "../super-admin-settings.js";

type Tx = Prisma.TransactionClient;
export type HrInterviewOfferSettings = HrInterviewOfferSettingsInput;

export const HR_INTERVIEW_OFFER_SETTINGS_ID = "default";
const ENTITY = "HrInterviewOfferSettings";
const changedMeanwhile = () => new AppError(409, "Somebody else changed these settings. Load the latest, then make your change again.", { code: "HR_HIRING_SETTINGS_CHANGED" });

/** The settings as stored. Only saveHrInterviewOfferSettings writes the row, through the shared schema. */
export async function getHrInterviewOfferSettings(db: Tx = prisma): Promise<HrInterviewOfferSettings> {
  const row = await db.hrInterviewOfferSettings.findUnique({ where: { id: HR_INTERVIEW_OFFER_SETTINGS_ID } });
  if (!row) return structuredClone(HR_DEFAULT_INTERVIEW_OFFER_SETTINGS) as HrInterviewOfferSettings;
  return {
    version: row.version,
    defaultRounds: row.defaultRounds as unknown as HrInterviewOfferSettings["defaultRounds"],
    pipelineRounds: row.pipelineRounds as unknown as HrInterviewOfferSettings["pipelineRounds"],
    feedbackDueHours: row.feedbackDueHours,
    offerApproval: row.offerApproval,
    approversSeePay: row.approversSeePay,
    offerDays: row.offerDays,
    currency: row.currency as HrPayCurrency,
    minBasicPercent: row.minBasicPercent,
    offerTemplates: row.offerTemplates as unknown as HrInterviewOfferSettings["offerTemplates"]
  };
}

/** The rounds a job starts with: its pipeline's own, else the default ones, with its must-have skills (D5). */
export function hrStartingRounds(job: { pipelineId: string; skills: unknown }, settings: HrInterviewOfferSettings): HrJobRound[] {
  const rounds = settings.pipelineRounds.find((p) => p.pipelineId === job.pipelineId)?.rounds ?? settings.defaultRounds;
  return hrRoundsForJob(rounds, hrStringsOf(job.skills));
}

/** The Offer chain was saved with a fallback person who can still decide. */
async function offerChainSet(): Promise<boolean> {
  const chain = await prisma.hrApprovalChain.findUnique({ where: { kind: "OFFER" }, select: { fallbackId: true } });
  if (!chain?.fallbackId) return false;
  return (await prisma.user.count({ where: { id: chain.fallbackId, ...HR_ORG_PERSON_WHERE } })) > 0;
}

export async function getHrInterviewOfferSettingsView(): Promise<HrInterviewOfferSettingsView> {
  const [settings, hiring, approvalChainSet, ai] = await Promise.all([getHrInterviewOfferSettings(), getHrHiringSettings(), offerChainSet(), hrHiringAiOn()]);
  return { ...settings, pipelines: hiring.pipelines.filter((p) => !p.archived).map(({ id, name }) => ({ id, name })), payReady: hrKeyRingConfigured(), approvalChainSet, aiWording: ai.wording };
}

const SETTING_KEYS = ["defaultRounds", "pipelineRounds", "feedbackDueHours", "offerApproval", "approversSeePay", "offerDays", "currency", "minBasicPercent", "offerTemplates"] as const;

export async function saveHrInterviewOfferSettings(actor: HrHiringActor, body: unknown): Promise<HrInterviewOfferSettingsView> {
  const sent = hrInterviewOfferSettingsInputSchema.parse(body);
  await assertHrmsModuleEnabled("hiring");
  const { pipelines } = await getHrHiringSettings();
  const cleaned = { ...sent, pipelineRounds: sent.pipelineRounds.filter((r) => pipelines.some((p) => p.id === r.pipelineId)) };
  await hrOrgTransaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM \`HrInterviewOfferSettings\` WHERE id = ${HR_INTERVIEW_OFFER_SETTINGS_ID} FOR UPDATE`;
    const current = await getHrInterviewOfferSettings(tx);
    if (current.version !== cleaned.version) throw changedMeanwhile();
    // Whether offers need approval, and who sees their pay, is a super admin's: from an HR Admin a changed one is refused, the stored kept.
    const input = { ...current, ...withoutReservedSettings(actor, cleaned, current, SUPER_ADMIN_ONLY_SETTINGS.offers) };
    // By value: MySQL 8 gives a JSON column back with its keys in another order.
    const changed = SETTING_KEYS.filter((k) => !isDeepStrictEqual(input[k], current[k]));
    if (changed.length === 0) return;
    const data = { ...input, version: current.version + 1, updatedById: actor.id };
    // The first save of two at once wins the primary key; the other is told that the settings changed.
    if (current.version === 0) await tx.hrInterviewOfferSettings.create({ data: { id: HR_INTERVIEW_OFFER_SETTINGS_ID, ...data }, select: { id: true } });
    else await tx.hrInterviewOfferSettings.update({ where: { id: HR_INTERVIEW_OFFER_SETTINGS_ID }, data, select: { id: true } });
    await auditTx(tx, actor.id, "hr.interview_offer_settings_updated", ENTITY, HR_INTERVIEW_OFFER_SETTINGS_ID, { version: data.version, changed }, ipOf(actor));
  }, changedMeanwhile);
  return getHrInterviewOfferSettingsView();
}
