/**
 * The People AI switches (programme phase 1 D7), all off at first, and what they switch: matching unmatched department and
 * designation text, and drafting a job description (phase 2 D11). The three hiring switches are read here and used by services/hr-hiring/ai/. Suggestions only: nothing here writes a match or a
 * description, whatever a capability policy says.
 *
 * An AI module: the boundary test keeps the rest of HR (the change engine, checklists, pre-joiners) out of its imports, so it does
 * not use org-shared.ts.
 */
import { Prisma } from "@prisma/client";
import { hrAiFeatures, isHrAiFeatureReady, type HrAiFeature, type HrJobDraft, type HrOrgAliasKind, type HrmsModule } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { AppError } from "../../middleware/error.js";
import { errorCodeOf } from "../../utils/error-code.js";
import { draftHrJobDescription, isHrOrgMatchAiReady, matchHrOrgTexts } from "../ai.service.js";
import { auditTx } from "../audit.service.js";
import { isHrProviderStop } from "../hr-ai-provider.js";
import type { HrJobDraftFacts } from "../hr-job-description-prompt.js";
import { HR_ORG_MATCH_MAX_TARGETS, HR_ORG_MATCH_MAX_TEXTS } from "../hr-org-match-prompt.js";
import { assertHrmsModuleEnabled, HRMS_SETTINGS_ID } from "../hrms-settings.service.js";

type Switches = Record<HrAiFeature, boolean>;

/** Only an exact `true` is on, so a malformed or older value reads as off. */
export function readHrAiSwitches(stored: unknown): Switches {
  const value = stored !== null && typeof stored === "object" && !Array.isArray(stored) ? (stored as Record<string, unknown>) : {};
  return Object.fromEntries(hrAiFeatures.map((f) => [f, value[f] === true])) as Switches;
}

async function switchesIn(db: Prisma.TransactionClient): Promise<Switches> {
  const row = await db.hrmsSettings.findUnique({ where: { id: HRMS_SETTINGS_ID }, select: { aiFeatures: true } });
  return readHrAiSwitches(row?.aiFeatures);
}

/** The stored switches alone, without asking whether AI is set up (the AI tab's catalogue). */
export const getHrAiSwitches = (): Promise<Switches> => switchesIn(prisma);

interface SwitchActor {
  id: string;
  ip?: string;
}

/** Under the row's lock, so two people switching different helpers at once both keep their change. Lost lock contention is thrown as it is. */
async function writeSwitch(actor: SwitchActor, feature: HrAiFeature, enabled: boolean): Promise<void> {
  await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM \`HrmsSettings\` WHERE id = ${HRMS_SETTINGS_ID} FOR UPDATE`;
    const current = await switchesIn(tx);
    if (current[feature] === enabled) return;
    // In the contract but not built yet (HR_AI_FEATURES_NOT_READY).
    if (enabled && !isHrAiFeatureReady(feature)) throw new AppError(409, "This AI helper is not available yet.", { code: "HR_AI_NOT_READY" });
    // The row exists: a switch changes only with the core module on, or off again after it was on.
    await tx.hrmsSettings.update({ where: { id: HRMS_SETTINGS_ID }, data: { aiFeatures: { ...current, [feature]: enabled }, updatedById: actor.id }, select: { id: true } });
    await auditTx(tx, actor.id, "hr.ai_features_updated", "HrmsSettings", HRMS_SETTINGS_ID, { changed: [feature], switches: { [feature]: { from: current[feature], to: enabled } } }, actor.ip ? { ipAddress: actor.ip } : undefined);
  }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
}

/** One switch (the AI tab, the only place they change). Turning a helper on needs its modules; turning it off never asks the plan. */
export async function setHrAiFeature(actor: SwitchActor, feature: HrAiFeature, enabled: boolean, modules: readonly HrmsModule[]): Promise<void> {
  if (enabled) for (const module of modules) await assertHrmsModuleEnabled(module);
  await writeSwitch(actor, feature, enabled);
}

/** The switch is on and AI is set up, allowed and within budget. The AI side is only asked when the switch is on. */
export async function isHrDepartmentMatchOn(): Promise<boolean> {
  return (await switchesIn(prisma)).DEPARTMENT_MATCH && (await isHrOrgMatchAiReady());
}

export async function isHrJobDescriptionOn(): Promise<boolean> {
  return (await switchesIn(prisma)).JOB_DESCRIPTION && (await isHrOrgMatchAiReady());
}

export interface HrHiringAi {
  resumeFill: boolean;
  evidence: boolean;
  update: boolean;
  /** Phase 4 D31. */
  questions: boolean;
  notes: boolean;
  wording: boolean;
}

/** The hiring switches alone (hiring plan D11): what the careers page tells candidates about AI. */
export async function hrHiringAiSwitches(): Promise<HrHiringAi> {
  const on = await switchesIn(prisma);
  return { resumeFill: on.RESUME_FILL, evidence: on.RESUME_EVIDENCE, update: on.CANDIDATE_UPDATE, questions: on.INTERVIEW_QUESTIONS, notes: on.INTERVIEW_NOTES, wording: on.OFFER_WORDING };
}

/** The same, and AI is set up, allowed and within budget. */
export async function hrHiringAiOn(): Promise<HrHiringAi> {
  const on = await hrHiringAiSwitches();
  if (Object.values(on).some(Boolean) && (await isHrOrgMatchAiReady())) return on;
  return { resumeFill: false, evidence: false, update: false, questions: false, notes: false, wording: false };
}

export interface HrSupportAi {
  policyAnswers: boolean;
  caseReply: boolean;
  caseCategory: boolean;
  receiptFill: boolean;
}
/** Programme phase 7 D30: the support switches, while AI is set up, allowed and within budget. */
export async function hrSupportAiOn(): Promise<HrSupportAi> {
  const on = await switchesIn(prisma);
  const wanted: HrSupportAi = { policyAnswers: on.POLICY_ANSWERS, caseReply: on.CASE_REPLY, caseCategory: on.CASE_CATEGORY, receiptFill: on.RECEIPT_FILL };
  if (Object.values(wanted).some(Boolean) && (await isHrOrgMatchAiReady())) return wanted;
  return { policyAnswers: false, caseReply: false, caseCategory: false, receiptFill: false };
}

/** Programme phase 5 D21: the joining switches, while AI is set up, allowed and within budget. */
export async function hrJoiningAiOn(): Promise<{ photoCheck: boolean; answers: boolean }> {
  const on = await switchesIn(prisma);
  const wanted = { photoCheck: on.DOCUMENT_CHECK, answers: on.JOINING_ANSWERS };
  if (Object.values(wanted).some(Boolean) && (await isHrOrgMatchAiReady())) return wanted;
  return { photoCheck: false, answers: false };
}

export interface HrPerformanceAi {
  goalWording: boolean;
  comment: boolean;
  gaps: boolean;
}
/** Programme phase 6 D20: the performance switches, while AI is set up, allowed and within budget. */
export async function hrPerformanceAiOn(): Promise<HrPerformanceAi> {
  const on = await switchesIn(prisma);
  const wanted: HrPerformanceAi = { goalWording: on.GOAL_WORDING, comment: on.REVIEW_COMMENT, gaps: on.REVIEW_GAPS };
  if (Object.values(wanted).some(Boolean) && (await isHrOrgMatchAiReady())) return wanted;
  return { goalWording: false, comment: false, gaps: false };
}

/** Programme phase 8 D25: the exit switches, while AI is set up, allowed and within budget. */
export async function hrExitAiOn(): Promise<{ handover: boolean; themes: boolean }> {
  const on = await switchesIn(prisma);
  const wanted = { handover: on.EXIT_HANDOVER, themes: on.EXIT_THEMES };
  if (Object.values(wanted).some(Boolean) && (await isHrOrgMatchAiReady())) return wanted;
  return { handover: false, themes: false };
}

/** Programme phase 9 D19: the insight switches, while AI is set up, allowed and within budget. */
export async function hrInsightsAiOn(): Promise<{ brief: boolean; questions: boolean }> {
  const on = await switchesIn(prisma);
  const wanted = { brief: on.HR_BRIEFING, questions: on.REPORT_QUESTIONS };
  if (Object.values(wanted).some(Boolean) && (await isHrOrgMatchAiReady())) return wanted;
  return { brief: false, questions: false };
}

/** Wording of an announcement, and the themes of a survey's own words: each while its switch is on and AI is set up, allowed and within budget. */
export const hrAnnouncementWordingOn = async (): Promise<boolean> => (await switchesIn(prisma)).ANNOUNCEMENT_WORDING && (await isHrOrgMatchAiReady());
export const hrSurveyThemesOn = async (): Promise<boolean> => (await switchesIn(prisma)).SURVEY_THEMES && (await isHrOrgMatchAiReady());
/** Course outlines and questions from a document, on the same terms. */
export const hrCourseDraftOn = async (): Promise<boolean> => (await switchesIn(prisma)).COURSE_DRAFT && (await isHrOrgMatchAiReady());

/** Phase 2 D11: a draft the requester edits. The caller has checked that they may raise a requisition. */
export async function draftHrJobDescriptionWithAi(facts: HrJobDraftFacts, userId: string): Promise<HrJobDraft> {
  if (!(await isHrJobDescriptionOn())) throw new AppError(403, "Help with job descriptions is switched off for this workspace.", { code: "HR_AI_OFF" });
  const text = await draftHrJobDescription(facts, userId).catch((error: unknown) => {
    if (isHrProviderStop(error)) throw error;
    console.warn(`[hr-organisation] AI job description failed: ${errorCodeOf(error)}`);
    return "";
  });
  if (text === "") throw new AppError(502, "No draft could be written. Try again, or write the description yourself.", { code: "HR_AI_FAILED" });
  return { text };
}

/** text index -> the target AI suggests. Never throws: without AI, the rules' answer stands. */
export async function suggestHrOrgMatchesWithAi<T extends { id: string; name: string }>(kind: HrOrgAliasKind, texts: readonly string[], targets: readonly T[], userId: string): Promise<Map<number, T>> {
  if (texts.length === 0 || targets.length === 0 || targets.length > HR_ORG_MATCH_MAX_TARGETS) return new Map();
  try {
    const matches = await matchHrOrgTexts({ kind, texts: texts.slice(0, HR_ORG_MATCH_MAX_TEXTS), targets: targets.map((t) => t.name), userId });
    return new Map([...matches].map(([text, target]) => [text, targets[target]]));
  } catch (error) {
    console.warn(`[hr-organisation] AI matching failed: ${errorCodeOf(error)}`);
    return new Map();
  }
}
