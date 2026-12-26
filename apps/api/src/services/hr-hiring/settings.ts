/**
 * Hiring settings (programme phase 3 D16): one versioned row, the contract's defaults while it does not exist.
 *
 * LOCKS: a write that stores a pipeline, reason or source id takes the row in share mode first (readHrHiringSettingsTx), before the
 * order of hr-approval-requests/subjects.ts, so an id cannot disappear between the check and the write.
 */
import { isDeepStrictEqual } from "node:util";
import type { Prisma } from "@prisma/client";
import {
  HR_BUILT_IN_SOURCE_LABELS,
  HR_CANDIDATE_RETENTION_DAYS,
  HR_DEFAULT_PRIVACY_NOTICE,
  HR_DEFAULT_REJECTION_REASONS,
  HR_DEFAULT_STAGES,
  HR_REAPPLY_DAYS,
  hrBuiltInSources,
  hrHiringSettingsInputSchema,
  UNLIMITED_PLAN_ITEMS,
  type HrHiringSettingsInput,
  type HrHiringSettingsView,
  type HrNamed
} from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { requireTenantContext } from "../../config/tenant-context.js";
import { AppError } from "../../middleware/error.js";
import { hrKeyRingConfigured } from "../../utils/hr-crypto.js";
import { auditTx } from "../audit.service.js";
import type { HrHiringActor } from "../hr-approval-requests/approval-requests.service.js";
import { hrOrgTransaction, ipOf } from "../hr-organisation/org-shared.js";
import { assertHrmsModuleEnabled } from "../hrms-settings.service.js";
import { getPlanningEntitlements } from "../plan-limits.service.js";

type Tx = Prisma.TransactionClient;

export type HrHiringSettings = HrHiringSettingsInput;

export const HR_HIRING_SETTINGS_ID = "default";
/** Jobs that count towards the plan's limit (D1). */
export const HR_COUNTED_JOB_STATUSES = ["OPEN", "ON_HOLD"];

const changedMeanwhile = () => new AppError(409, "Somebody else changed these settings. Load the latest, then make your change again.", { code: "HR_HIRING_SETTINGS_CHANGED" });
const inUse = (what: string) => new AppError(409, `A ${what} in use cannot be removed. Archive it instead.`, { code: "HR_HIRING_SETTINGS_IN_USE" });

function defaults(): HrHiringSettings {
  return {
    version: 0,
    pipelines: [{ id: "default", name: "Standard", archived: false, stages: HR_DEFAULT_STAGES.map((s) => ({ ...s })) }],
    rejectionReasons: HR_DEFAULT_REJECTION_REASONS.map((r) => ({ ...r })),
    sources: [],
    careers: { enabled: false, accent: "", headline: "", intro: "", process: "", privacyNotice: HR_DEFAULT_PRIVACY_NOTICE, contactEmail: "" },
    candidateRetentionDays: HR_CANDIDATE_RETENTION_DAYS.default,
    talentPoolDays: HR_CANDIDATE_RETENTION_DAYS.default,
    reapplyDays: HR_REAPPLY_DAYS.default
  };
}

/** No colour and an empty one are the same, and so are no address and an empty one: kept as "". */
const filled = (careers: HrHiringSettings["careers"]): HrHiringSettings["careers"] => ({ ...careers, accent: careers.accent ?? "", contactEmail: careers.contactEmail ?? "" });

/** The settings as stored. Only saveHrHiringSettings writes the row, through the shared schema. */
export async function getHrHiringSettings(db: Tx = prisma): Promise<HrHiringSettings> {
  const row = await db.hrHiringSettings.findUnique({ where: { id: HR_HIRING_SETTINGS_ID } });
  if (!row) return defaults();
  return {
    version: row.version,
    pipelines: row.pipelines as HrHiringSettings["pipelines"],
    rejectionReasons: row.rejectionReasons as HrHiringSettings["rejectionReasons"],
    sources: row.sources as HrHiringSettings["sources"],
    careers: filled(row.careers as HrHiringSettings["careers"]),
    candidateRetentionDays: row.candidateRetentionDays,
    talentPoolDays: row.talentPoolDays,
    reapplyDays: row.reapplyDays
  };
}

/** The settings, held in share mode until the transaction ends. */
export async function readHrHiringSettingsTx(tx: Tx): Promise<HrHiringSettings> {
  await tx.$queryRaw`SELECT id FROM \`HrHiringSettings\` WHERE id = ${HR_HIRING_SETTINGS_ID} LOCK IN SHARE MODE`;
  return getHrHiringSettings(tx);
}

/** What the source filter offers: the built-in sources and the workspace's own that are not archived. Names only, nothing about anyone. */
export function hrSourcesInUse(settings: HrHiringSettings): HrNamed[] {
  const own = settings.sources.filter((s) => !s.archived).map(({ id, name }) => ({ id, name }));
  return [...hrBuiltInSources.map((id) => ({ id, name: HR_BUILT_IN_SOURCE_LABELS[id] })), ...own];
}

/** A source key or id with its label. */
export function hrSourceNamed(settings: HrHiringSettings, source: string): HrNamed {
  const builtIn = hrBuiltInSources.find((s) => s === source);
  if (builtIn) return { id: source, name: HR_BUILT_IN_SOURCE_LABELS[builtIn] };
  return { id: source, name: settings.sources.find((s) => s.id === source)?.name ?? "Removed source" };
}

/** The plan's limit. null = unlimited. Never call it while rows are locked: it reads the control plane. */
export async function maxOpenHrJobs(): Promise<number | null> {
  const { maxOpenJobs } = await getPlanningEntitlements(requireTenantContext().orgId);
  return maxOpenJobs >= UNLIMITED_PLAN_ITEMS ? null : maxOpenJobs;
}

export const countOpenHrJobs = (db: Tx = prisma) => db.hrJob.count({ where: { status: { in: HR_COUNTED_JOB_STATUSES } } });

async function usedIds(db: Tx): Promise<HrHiringSettingsView["used"]> {
  const [pipelines, reasons, sources] = await Promise.all([
    db.hrJob.groupBy({ by: ["pipelineId"], _count: { _all: true } }),
    db.hrApplication.groupBy({ by: ["rejectionReasonId"], _count: { _all: true } }),
    db.hrApplication.groupBy({ by: ["source"], _count: { _all: true } })
  ]);
  const builtIn: readonly string[] = hrBuiltInSources;
  return {
    pipelines: pipelines.map((p) => p.pipelineId),
    rejectionReasons: reasons.flatMap((r) => r.rejectionReasonId ?? []),
    sources: sources.map((s) => s.source).filter((s) => !builtIn.includes(s))
  };
}

export async function getHrHiringSettingsView(): Promise<HrHiringSettingsView> {
  const [settings, maxOpenJobs, openJobs, used] = await Promise.all([getHrHiringSettings(), maxOpenHrJobs(), countOpenHrJobs(), usedIds(prisma)]);
  return { ...settings, filesReady: hrKeyRingConfigured(), maxOpenJobs, openJobs, used };
}

function assertNothingUsedRemoved(used: HrHiringSettingsView["used"], input: HrHiringSettings): void {
  const missing = (ids: readonly string[], kept: ReadonlyArray<{ id: string }>) => ids.some((id) => !kept.some((k) => k.id === id));
  if (missing(used.pipelines, input.pipelines)) throw inUse("pipeline");
  if (missing(used.rejectionReasons, input.rejectionReasons)) throw inUse("reason");
  if (missing(used.sources, input.sources)) throw inUse("source");
}

const SETTING_KEYS = ["pipelines", "rejectionReasons", "sources", "careers", "candidateRetentionDays", "talentPoolDays", "reapplyDays"] as const;

export async function saveHrHiringSettings(actor: HrHiringActor, body: unknown): Promise<HrHiringSettingsView> {
  const parsed = hrHiringSettingsInputSchema.parse(body);
  const sent = { ...parsed, careers: filled(parsed.careers) };
  await assertHrmsModuleEnabled("hiring");
  const reserved: readonly string[] = hrBuiltInSources;
  if (sent.sources.some((s) => reserved.includes(s.id.toUpperCase()))) throw new AppError(422, "Reload the page, then add this source again.", { code: "HR_HIRING_SETTINGS_INVALID" });
  if (sent.careers.enabled && !hrKeyRingConfigured()) {
    throw new AppError(409, "Résumés cannot be stored yet. Ask whoever runs the server to set HR_DATA_KEYS, then switch the careers page on.", { code: "HR_KEYS_MISSING" });
  }
  await hrOrgTransaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM \`HrHiringSettings\` WHERE id = ${HR_HIRING_SETTINGS_ID} FOR UPDATE`;
    const current = await getHrHiringSettings(tx);
    if (current.version !== sent.version) throw changedMeanwhile();
    // A page loaded before the address existed does not send one: the stored one stays.
    const contactEmail = parsed.careers.contactEmail ?? current.careers.contactEmail;
    const input = { ...sent, careers: { ...sent.careers, contactEmail } };
    // By value: MySQL 8 gives a JSON column back with its keys in another order.
    const changed = SETTING_KEYS.filter((k) => !isDeepStrictEqual(input[k], current[k]));
    if (changed.length === 0) return;
    assertNothingUsedRemoved(await usedIds(tx), input);
    const data = { ...input, version: current.version + 1, updatedById: actor.id };
    // The first save of two at once wins the primary key; the other is told that the settings changed.
    if (current.version === 0) await tx.hrHiringSettings.create({ data: { id: HR_HIRING_SETTINGS_ID, ...data }, select: { id: true } });
    else await tx.hrHiringSettings.update({ where: { id: HR_HIRING_SETTINGS_ID }, data, select: { id: true } });
    await auditTx(tx, actor.id, "hr.hiring_settings_updated", "HrHiringSettings", HR_HIRING_SETTINGS_ID, { version: data.version, changed }, ipOf(actor));
  }, changedMeanwhile);
  return getHrHiringSettingsView();
}
