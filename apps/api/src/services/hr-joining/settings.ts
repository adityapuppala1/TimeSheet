/**
 * Settings of joining and staff letters (programme phase 5): one versioned row, the contract's defaults while it does not exist.
 * LOCKS: the row is taken alone.
 */
import { isDeepStrictEqual } from "node:util";
import type { Prisma } from "@prisma/client";
import {
  HR_DEFAULT_JOINER_DOCUMENTS,
  HR_DEFAULT_JOINING_SETTINGS,
  hrJoiningSettingsInputSchema,
  hrPresentLetterTemplates,
  type EmploymentTypeKey,
  type HrJoinerRules,
  type HrJoiningSettingsInput,
  type HrJoiningSettingsView
} from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { AppError } from "../../middleware/error.js";
import { hrKeyRingConfigured } from "../../utils/hr-crypto.js";
import { auditTx } from "../audit.service.js";
import type { HrHiringActor } from "../hr-approval-requests/approval-requests.service.js";
import { hrOrgTransaction, ipOf } from "../hr-organisation/org-shared.js";
import { assertHrmsModuleEnabled, isHrmsModuleOn } from "../hrms-settings.service.js";
import { hrPhotoCheckState } from "../hr-joining-ai/index.js";
import { hrJoiningAiOn } from "../hr-organisation/ai-features.js";
import { hrJoiningInvalid } from "./shared.js";

type Tx = Prisma.TransactionClient;
export type HrJoiningSettings = HrJoiningSettingsInput;

const ID = "default";
const TYPES = ["FULL_TIME", "PART_TIME", "CONTRACT", "INTERN"] as const satisfies readonly EmploymentTypeKey[];
const changedMeanwhile = () => new AppError(409, "Somebody else changed these settings. Load the latest, then make your change again.", { code: "HR_JOINING_SETTINGS_CHANGED" });

/** What a joiner may be asked for: never a health type, one that only HR uploads, or one that is kept from the person. */
export const HR_JOINER_TYPE_WHERE = { archivedAt: null, employeeCanUpload: true, hiddenFromPerson: false, category: { not: "MEDICAL" } } as const satisfies Prisma.HrDocumentTypeWhereInput;

async function defaults(db: Tx): Promise<HrJoiningSettings> {
  const codes = Object.values(HR_DEFAULT_JOINER_DOCUMENTS).flatMap((all) => all.map((d) => d.code));
  const types = await db.hrDocumentType.findMany({ where: { AND: [HR_JOINER_TYPE_WHERE, { code: { in: codes } }] }, select: { id: true, code: true } });
  const documentsOf = (type: EmploymentTypeKey) =>
    HR_DEFAULT_JOINER_DOCUMENTS[type].flatMap(({ code, required }) => {
      const found = types.find((t) => t.code === code);
      return found ? [{ typeId: found.id, required }] : [];
    });
  const rules = Object.fromEntries(TYPES.map((t) => [t, { fields: HR_DEFAULT_JOINING_SETTINGS.rules[t].fields, documents: documentsOf(t) }])) as HrJoiningSettings["rules"];
  return { ...HR_DEFAULT_JOINING_SETTINGS, rules };
}

/** As stored: only saveHrJoiningSettings writes the row, through the shared schema. An untouched first letter text reads as the present default. */
export async function getHrJoiningSettings(db: Tx = prisma): Promise<HrJoiningSettings> {
  const row = await db.hrJoiningSettings.findUnique({ where: { id: ID } });
  if (!row) return defaults(db);
  return {
    version: row.version,
    portalEnabled: row.portalEnabled,
    sendAfterOffer: row.sendAfterOffer,
    linkDays: row.linkDays,
    remindDaysBefore: row.remindDaysBefore,
    rules: row.rules as unknown as HrJoiningSettings["rules"],
    askPolicies: row.askPolicies,
    firstWeek: row.firstWeek as unknown as HrJoiningSettings["firstWeek"],
    goals: row.goals as unknown as HrJoiningSettings["goals"],
    offices: row.offices as unknown as HrJoiningSettings["offices"],
    guides: row.guides as unknown as HrJoiningSettings["guides"],
    companyAddress: row.companyAddress,
    labourId: row.labourId,
    letterTemplates: hrPresentLetterTemplates(row.letterTemplates as unknown as HrJoiningSettings["letterTemplates"])
  };
}

export const hrJoiningTypeOf = (employmentType: string | null): EmploymentTypeKey => TYPES.find((t) => t === employmentType) ?? "FULL_TIME";
/** D8: by employment type; none set counts as full time. */
export const hrJoinerRulesOf = (settings: HrJoiningSettings, employmentType: string | null): HrJoinerRules => settings.rules[hrJoiningTypeOf(employmentType)];

async function problemsOf(): Promise<string[]> {
  const [onboarding, documents, notice] = await Promise.all([
    isHrmsModuleOn("onboarding"),
    isHrmsModuleOn("documents"),
    prisma.hrCompanyPolicy.count({ where: { kind: "PRIVACY_NOTICE", archivedAt: null, currentVersionId: { not: null } } })
  ]);
  return [
    ...(onboarding ? [] : ["Onboarding is switched off, so joiners cannot open their page."]),
    ...(hrKeyRingConfigured() ? [] : ["The server has no encryption keys, so joiners cannot give their details. Ask your administrator to set them."]),
    ...(documents ? [] : ["Documents are switched off, so joiners are not asked for documents or to read policies."]),
    ...(notice > 0 ? [] : ["No privacy notice is published. Publish one, so that joiners know what happens with their details."])
  ];
}

export async function getHrJoiningSettingsView(): Promise<HrJoiningSettingsView> {
  const [settings, documentTypes, sites, problems, photoCheck, ai] = await Promise.all([
    getHrJoiningSettings(),
    prisma.hrDocumentType.findMany({ where: HR_JOINER_TYPE_WHERE, orderBy: [{ sortOrder: "asc" }, { name: "asc" }], select: { id: true, name: true, maskedCopyOnly: true } }),
    prisma.attendanceSite.findMany({ orderBy: { name: "asc" }, select: { id: true, name: true } }),
    problemsOf(),
    hrPhotoCheckState(),
    hrJoiningAiOn()
  ]);
  return { ...settings, documentTypes, sites, problems, photoCheck, aiAnswers: ai.answers };
}

/** Types and sites exist. One that was stored already may stay, though it was archived since; the page leaves it out. */
async function assertKnown(tx: Tx, input: HrJoiningSettings, current: HrJoiningSettings): Promise<void> {
  const typesOf = (s: HrJoiningSettings) => new Set(TYPES.flatMap((t) => s.rules[t].documents.map((d) => d.typeId)));
  const sitesOf = (s: HrJoiningSettings) => new Set(s.offices.flatMap((o) => o.siteId ?? []));
  const added = (now: Set<string>, before: Set<string>) => [...now].filter((id) => !before.has(id));
  const types = added(typesOf(input), typesOf(current));
  const sites = added(sitesOf(input), sitesOf(current));
  const [knownTypes, knownSites] = await Promise.all([tx.hrDocumentType.count({ where: { AND: [HR_JOINER_TYPE_WHERE, { id: { in: types } }] } }), tx.attendanceSite.count({ where: { id: { in: sites } } })]);
  if (knownTypes !== types.length) throw hrJoiningInvalid("Choose documents from the list. Health documents, and those only HR uploads, cannot be asked for.");
  if (knownSites !== sites.length) throw hrJoiningInvalid("Choose sites from the list.");
}

export async function saveHrJoiningSettings(actor: HrHiringActor, body: unknown): Promise<HrJoiningSettingsView> {
  const input = hrJoiningSettingsInputSchema.parse(body);
  await assertHrmsModuleEnabled("onboarding");
  await hrOrgTransaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM \`HrJoiningSettings\` WHERE id = ${ID} FOR UPDATE`;
    const current = await getHrJoiningSettings(tx);
    if (current.version !== input.version) throw changedMeanwhile();
    // By value: MySQL 8 gives a JSON column back with its keys in another order.
    const changed = (Object.keys(input) as (keyof HrJoiningSettings)[]).filter((k) => !isDeepStrictEqual(input[k], current[k]));
    if (changed.length === 0) return;
    await assertKnown(tx, input, current);
    const data = { ...input, version: current.version + 1, updatedById: actor.id };
    // The first save of two at once wins the primary key; the other is told that the settings changed.
    if (current.version === 0) await tx.hrJoiningSettings.create({ data: { id: ID, ...data }, select: { id: true } });
    else await tx.hrJoiningSettings.update({ where: { id: ID }, data, select: { id: true } });
    await auditTx(tx, actor.id, "hr.joining_settings_updated", "HrJoiningSettings", ID, { version: data.version, changed }, ipOf(actor));
  }, changedMeanwhile);
  return getHrJoiningSettingsView();
}
