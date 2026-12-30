/**
 * WHAT: the per-workspace storage limit (storage phase B,
 * docs/superpowers/specs/2026-12-17-storage-phase-b-design.md): the meter, the hold every user upload
 * takes before it writes, the walk that recounts a workspace, and the 80% / 95% warnings.
 *
 * THE METER is one control-plane row per workspace (`OrgStorageUsage`), so neither an upload nor the
 * platform console walks the disk to learn how full a workspace is. `usedBytes` = the last walk's total
 * plus every byte accepted since. A walk runs every six hours (workers/storage-usage.worker.ts), in the
 * background when a request finds the row stale, on demand from Settings, and synchronously ONCE for a
 * workspace that has never been measured.
 *
 * WHAT IS COUNTED is what the workspace can still reach, found by phase A's collector
 * (backup-files.service.ts#collectWorkspaceFiles) over `readCountedFileRefs`: in `<documents>/<orgId>/`
 * only the files a LIVE row names (an attachment of a timesheet or ticket that is not deleted, a leave
 * document, a Requirements Studio source file), plus legacy flat files, avatars, the logo and sealed HR
 * files, and the space of Buddy Chat's files as its rows state it. Links are never followed; face imagery and `incoming/` are never included. Files no row reaches
 * (a deleted attachment, the earlier files of a multi-file upload that then failed) stay on disk and in
 * backups, but stop counting at the next walk.
 *
 * CONCURRENCY. A hold is ONE conditional UPDATE: `usedBytes += n WHERE usedBytes <= limit - n`. InnoDB
 * takes the row lock for it, so parallel holds serialise and the accepted total cannot pass the limit.
 * A walk adds (its total - usedBytes as read at its start): bytes held while it ran are kept, and may
 * be counted twice until the next walk (fails closed). The `walks` Map stops two walks in one process;
 * across replicas the walk's write is conditional on `scannedAt` being what it read at its start, so of
 * two walks that overlap only the first to finish is kept (the other would count the files twice).
 * Deletes are not subtracted: a delete of an attachment, ticket or timesheet schedules a recount a few
 * seconds later (`scheduleWorkspaceRecount`, debounced per workspace), which frees the space.
 *
 * FAILS OPEN. Only a full workspace refuses an upload. If the meter cannot be read, measured or updated
 * (control database down, a first walk that fails), the upload is allowed, the failure is logged and a
 * background recount is scheduled. A first walk that failed is not retried inside later requests.
 *
 * WHAT IS NEVER BLOCKED: reads, downloads and deletes (they never wait on this module), the logo replace
 * (`recordWorkspaceStorage`: counted, never refused) and face captures (not counted). Inbound email
 * skips an attachment that does not fit and still creates its ticket (email-intake.service.ts).
 *
 * WARNINGS go to the workspace's super admins at 80% and 95%: in-app (category `storage.warning`) and by
 * email (template `storage.warning`, sent like the billing mail: transactional, to the super admins, never
 * to the audit BCC). `warnedLevel` is raised by a conditional UPDATE, so one crossing notifies once however
 * many uploads race over it; a walk that finds less lowers it, which re-arms the next crossing. A warning
 * that cannot be written or mailed never fails the upload that crossed the line.
 */
import type { PrismaClient } from "@prisma/client";
import {
  storageWarningLevel,
  formatStorageBytes,
  type PlanTier,
  type StorageWarningLevel,
  type WorkspaceStorageBreakdown,
  type WorkspaceStorageUsage
} from "@timesheet/shared";
import { controlPrisma } from "../config/control-prisma.js";
import { requireTenantContext, tenantContext } from "../config/tenant-context.js";
import { AppError } from "../middleware/error.js";
import { readFeatureOverrides, resolveEntitlement } from "../utils/feature-overrides.js";
import { runInBackground } from "../utils/run-in-background.js";
import { collectWorkspaceFiles, defaultStorageTrees, readCountedFileRefs, type CollectedFiles, type StorageTrees } from "./backup-files.service.js";
import { heldByFiles } from "./buddy/files/space.js";
import { templates } from "./mail-templates.js";
import { dispatchInAppToMany, dispatchTransactional } from "./notify.service.js";
import { effectiveTier, getPlanningQuota } from "./plan-limits.service.js";

const MB = 1024 * 1024;

/** A count older than this is refreshed in the background by the next request that reads the meter. */
export const STORAGE_RECOUNT_AFTER_MS = 6 * 60 * 60 * 1000;

/** Settings' "Recount now" within this of the last count answers with that count instead of walking again. */
export const STORAGE_RECOUNT_MIN_INTERVAL_MS = 60 * 1000;

/** A delete (or an upload let through while the meter was unreachable) recounts this long after the last one. */
export const STORAGE_DELETE_RECOUNT_DELAY_MS = 15 * 1000;

export const STORAGE_LIMIT_REACHED = "STORAGE_LIMIT_REACHED";

export const storageLimitReached = () =>
  new AppError(409, "This workspace has used all of its file storage. Delete files you no longer need, or ask a workspace admin about more storage.", {
    code: STORAGE_LIMIT_REACHED
  });

/** True for the refusal above, whoever threw it. */
export const isStorageLimitReached = (error: unknown): boolean => error instanceof AppError && error.code === STORAGE_LIMIT_REACHED;

/** A limit in bytes; anything that is not a positive, finite number of MB is no storage at all (fails closed). */
export const limitBytesOf = (limitMb: number): number => (Number.isFinite(limitMb) && limitMb > 0 ? limitMb * MB : 0);

const EMPTY_BREAKDOWN: WorkspaceStorageBreakdown = { attachments: 0, hrDocuments: 0, avatars: 0, logo: 0, buddyFiles: 0 };

/** Which tree a collected file came from, by the first segment of its archive path (backup-files.service.ts). */
const TREE_OF: Record<string, keyof WorkspaceStorageBreakdown> = {
  documents: "attachments",
  "documents-legacy": "attachments",
  hr: "hrDocuments",
  avatars: "avatars",
  branding: "logo"
};

/** Bytes per tree. Pure. */
export function breakdownOf(collected: CollectedFiles): WorkspaceStorageBreakdown {
  const out = { ...EMPTY_BREAKDOWN };
  for (const file of collected.files) {
    const tree = TREE_OF[file.archivePath.split("/")[0]];
    if (tree) out[tree] += file.bytes;
  }
  return out;
}

const breakdownFrom = (raw: unknown): WorkspaceStorageBreakdown => {
  const value = (raw ?? {}) as Partial<Record<keyof WorkspaceStorageBreakdown, unknown>>;
  const num = (n: unknown) => (typeof n === "number" && Number.isFinite(n) ? n : 0);
  return { attachments: num(value.attachments), hrDocuments: num(value.hrDocuments), avatars: num(value.avatars), logo: num(value.logo), buddyFiles: num(value.buddyFiles) };
};

/* ------------------------------------------------------------------ *
 * The row
 * ------------------------------------------------------------------ */

type MeterRow = { usedBytes: number; scannedBytes: number; breakdown: unknown; scannedAt: Date | null; warnedLevel: number };

function readRow(orgId: string): Promise<MeterRow | null> {
  return controlPrisma.orgStorageUsage.findUnique({
    where: { organizationId: orgId },
    select: { usedBytes: true, scannedBytes: true, breakdown: true, scannedAt: true, warnedLevel: true }
  });
}

/** Creates the row if it is missing (INSERT IGNORE: two first uploads cannot both fail on the key). */
async function ensureRow(orgId: string): Promise<void> {
  await controlPrisma.orgStorageUsage.createMany({ data: [{ organizationId: orgId }], skipDuplicates: true });
}

/** A negative usedBytes can only come from a release racing a walk; it is put back to 0. Never throws. */
async function clampAtZero(orgId: string): Promise<void> {
  await controlPrisma.orgStorageUsage.updateMany({ where: { organizationId: orgId, usedBytes: { lt: 0 } }, data: { usedBytes: 0 } }).catch(() => undefined);
}

async function limitBytesFor(orgId: string): Promise<number> {
  return limitBytesOf(await getPlanningQuota(orgId, "storageLimitMb"));
}

const isStale = (row: MeterRow, now = Date.now()) => !row.scannedAt || now - row.scannedAt.getTime() > STORAGE_RECOUNT_AFTER_MS;

/** Whole megabytes, upwards. */
const inMb = (bytes: number) => Math.ceil(bytes / MB) * MB;

/** Files of Buddy Chat are shown in whole megabytes, and with them the sums they are part of: the exact size of one file would tell which one somebody sent. */
function usageOf(row: MeterRow, limitBytes: number): WorkspaceStorageUsage {
  const breakdown = breakdownFrom(row.breakdown);
  const shown = breakdown.buddyFiles > 0 ? inMb : (bytes: number) => bytes;
  return {
    usedBytes: shown(Math.max(0, row.usedBytes)),
    limitBytes,
    breakdown: { ...breakdown, buddyFiles: inMb(breakdown.buddyFiles) },
    sinceCountBytes: shown(Math.max(0, row.usedBytes - row.scannedBytes)),
    countedAt: row.scannedAt ? row.scannedAt.toISOString() : null
  };
}

/* ------------------------------------------------------------------ *
 * The walk
 * ------------------------------------------------------------------ */

/** One walk per workspace per process at a time; a second caller waits for the first. */
const walks = new Map<string, Promise<void>>();

/** Workspaces whose first, synchronous walk failed in this process: later holds fail open instead of walking again. */
const firstWalkFailed = new Set<string>();

async function walk(orgId: string, client: PrismaClient, trees: StorageTrees): Promise<void> {
  await ensureRow(orgId);
  const before = await readRow(orgId);
  const startedWith = before?.usedBytes ?? 0;
  const collected = await collectWorkspaceFiles(orgId, await readCountedFileRefs(client, orgId), trees);
  // Files of Buddy Chat by their rows, not from the disk: the space of an upload counts from its start, before its bytes are there.
  const breakdown = { ...breakdownOf(collected), buddyFiles: await heldByFiles(client) };
  const total = breakdown.attachments + breakdown.hrDocuments + breakdown.avatars + breakdown.logo + breakdown.buddyFiles;
  const json: Record<string, number> = { ...breakdown };
  // Relative, so whatever was held while the walk ran survives it. Conditional on scannedAt (null on the
  // first count) being what this walk read: if another replica's walk wrote in between, its total already
  // stands and this one is discarded (header, CONCURRENCY).
  const written = await controlPrisma.orgStorageUsage.updateMany({
    where: { organizationId: orgId, scannedAt: before?.scannedAt ?? null },
    data: { usedBytes: { increment: total - startedWith }, scannedBytes: total, breakdown: json, scannedAt: new Date() }
  });
  firstWalkFailed.delete(orgId);
  if (written.count === 1) await clampAtZero(orgId);
}

function walkOnce(orgId: string, client: PrismaClient, trees: StorageTrees): Promise<void> {
  const running = walks.get(orgId);
  if (running !== undefined) return running;
  const started = walk(orgId, client, trees).finally(() => walks.delete(orgId));
  walks.set(orgId, started);
  return started;
}

/**
 * Walks this workspace's files (tenant context required) and replaces the counted total, then re-judges
 * the warnings (lowering `warnedLevel` if usage fell). Returns the usage as it now stands.
 */
export async function recountWorkspaceStorage(trees: StorageTrees = defaultStorageTrees()): Promise<WorkspaceStorageUsage> {
  const { orgId, client } = requireTenantContext();
  await walkOnce(orgId, client, trees);
  const limitBytes = await limitBytesFor(orgId);
  await evaluateStorageWarnings(limitBytes, true);
  const row = await readRow(orgId);
  return usageOf(row ?? { usedBytes: 0, scannedBytes: 0, breakdown: null, scannedAt: null, warnedLevel: 0 }, limitBytes);
}

/**
 * The meter row, walked first if this workspace has never been measured. Throws (so a hold fails open)
 * when that first walk fails, and without walking at all once it has failed in this process: the
 * background recount the hold schedules measures it instead.
 */
async function measuredRow(orgId: string): Promise<MeterRow> {
  const row = await readRow(orgId);
  if (row?.scannedAt) return row;
  if (firstWalkFailed.has(orgId)) throw new Error("the workspace has not been counted yet; a recount is scheduled");
  try {
    await walkOnce(orgId, requireTenantContext().client, defaultStorageTrees());
  } catch (error) {
    firstWalkFailed.add(orgId);
    throw error;
  }
  const measured = await readRow(orgId);
  if (!measured) throw new Error("the storage meter row is missing after a count");
  return measured;
}

function refreshIfStale(row: MeterRow): void {
  if (!isStale(row)) return;
  runInBackground(recountWorkspaceStorage(), "storage-recount");
}

/** Pending debounced recounts, one timer per workspace. */
const pendingRecounts = new Map<string, ReturnType<typeof setTimeout>>();

/** A walk already running started before whatever scheduled this one, so it is waited for and then walked again. */
async function recountAfterRunningWalk(): Promise<void> {
  await walks.get(requireTenantContext().orgId)?.catch(() => undefined);
  await recountWorkspaceStorage();
}

/**
 * Recounts this workspace in the background `delayMs` after the LAST call (a burst of deletes is one walk).
 * Called after an attachment, ticket or timesheet is deleted, so the space comes back within seconds rather
 * than at the six-hourly walk, and after a hold that failed open. Never throws; outside a workspace it does
 * nothing. The timer does not keep the process alive.
 */
export function scheduleWorkspaceRecount(delayMs = STORAGE_DELETE_RECOUNT_DELAY_MS): void {
  const ctx = tenantContext.getStore();
  if (!ctx) return;
  clearTimeout(pendingRecounts.get(ctx.orgId));
  const timer = setTimeout(() => {
    pendingRecounts.delete(ctx.orgId);
    runInBackground(tenantContext.run(ctx, recountAfterRunningWalk), "storage-recount");
  }, delayMs);
  timer.unref?.();
  pendingRecounts.set(ctx.orgId, timer);
}

/* ------------------------------------------------------------------ *
 * Warnings
 * ------------------------------------------------------------------ */

const STORAGE_SETTINGS_PATH = "/app/settings?tab=storage";

/**
 * The email leg, sent like the billing mail (billing-notify.service.ts): one transactional message to the
 * super admins, who are the people who can delete files or ask for more storage. Not toggle-gated (it is a
 * plan limit, not activity), and never to the audit BCC, which would only copy the same super admins again.
 */
async function mailSuperAdmins(to: string[], level: StorageWarningLevel, used: string, limit: string): Promise<void> {
  if (to.length === 0) return;
  await dispatchTransactional({
    to: to.join(","),
    templateKey: "storage.warning",
    vars: { level, used, limit },
    fallback: { subject: `File storage is ${level}% full`, html: templates.storageWarning({ level: String(level), used, limit }) },
    skipBcc: true
  });
}

async function notifySuperAdmins(level: StorageWarningLevel, usedBytes: number, limitBytes: number): Promise<void> {
  const admins = await requireTenantContext().client.user.findMany({
    where: { status: "ACTIVE", deletedAt: null, isAgent: false, role: { name: "SUPER_ADMIN" } },
    select: { id: true, email: true }
  });
  const used = formatStorageBytes(usedBytes);
  const limit = formatStorageBytes(limitBytes);
  // Detached: an upload never waits on SMTP, and a bell that cannot be written does not stop the mail.
  runInBackground(mailSuperAdmins(admins.map((admin) => admin.email), level, used, limit), "storage-warning-mail");
  await dispatchInAppToMany({
    userIds: admins.map((admin) => admin.id),
    category: "storage.warning",
    title: `File storage is ${level}% full`,
    body: `This workspace has used ${used} of ${limit}. At 100% new uploads are refused (reading, downloading and deleting still work). Delete files you no longer need, or ask about more storage.`,
    link: STORAGE_SETTINGS_PATH
  });
}

/**
 * Raises `warnedLevel` to the level usage has reached and, when THIS call raised it, tells the super
 * admins. `lower` (after a walk) also brings it down to the current level, which re-arms the next crossing.
 * Never throws: a warning must not fail the upload or the walk that triggered it.
 */
export async function evaluateStorageWarnings(limitBytes: number, lower: boolean): Promise<void> {
  const { orgId } = requireTenantContext();
  try {
    const row = await readRow(orgId);
    if (!row) return;
    const level = storageWarningLevel(row.usedBytes, limitBytes);
    if (level > row.warnedLevel) {
      const raised = await controlPrisma.orgStorageUsage.updateMany({ where: { organizationId: orgId, warnedLevel: { lt: level } }, data: { warnedLevel: level } });
      if (raised.count === 1) await notifySuperAdmins(level, row.usedBytes, limitBytes);
    } else if (lower && level < row.warnedLevel) {
      await controlPrisma.orgStorageUsage.updateMany({ where: { organizationId: orgId, warnedLevel: { gt: level } }, data: { warnedLevel: level } });
    }
  } catch (error) {
    console.warn(`[storage] could not record or send a storage warning for ${orgId}: ${(error as Error).message}`);
  }
}

/* ------------------------------------------------------------------ *
 * Holds
 * ------------------------------------------------------------------ */

export interface StorageHold {
  /** The write stored `actualBytes` (compressed, or sealed): the meter moves to that. Never throws. */
  settle(actualBytes: number): Promise<void>;
  /** The write failed or was rolled back: the bytes are given back. Idempotent, never throws. */
  release(): Promise<void>;
}

async function adjust(orgId: string, delta: number): Promise<void> {
  if (delta === 0) return;
  try {
    await controlPrisma.orgStorageUsage.updateMany({ where: { organizationId: orgId }, data: { usedBytes: { increment: delta } } });
    if (delta < 0) await clampAtZero(orgId);
  } catch (error) {
    // The next walk corrects the meter; an upload must not fail over its bookkeeping.
    console.warn(`[storage] could not adjust the storage meter for ${orgId}: ${(error as Error).message}`);
  }
}

function holdOf(orgId: string, bytes: number): StorageHold {
  let done = false;
  return {
    async settle(actualBytes) {
      if (done) return;
      done = true;
      await adjust(orgId, Math.max(0, Math.ceil(actualBytes)) - bytes);
    },
    async release() {
      if (done) return;
      done = true;
      await adjust(orgId, -bytes);
    }
  };
}

/** What a hold that failed open returns: nothing was held, so there is nothing to settle or give back. */
const NO_HOLD: StorageHold = { settle: async () => undefined, release: async () => undefined };

async function takeHold(orgId: string, n: number): Promise<StorageHold> {
  const row = await measuredRow(orgId);
  const limitBytes = await limitBytesFor(orgId);
  if (limitBytes === 0) throw storageLimitReached();
  // THE conditional UPDATE (header): atomic under the row lock, so parallel holds cannot overshoot.
  const held = await controlPrisma.orgStorageUsage.updateMany({
    where: { organizationId: orgId, usedBytes: { lt: limitBytes, lte: limitBytes - n } },
    data: { usedBytes: { increment: n } }
  });
  if (held.count !== 1) throw storageLimitReached();
  await evaluateStorageWarnings(limitBytes, false);
  refreshIfStale(row);
  return holdOf(orgId, n);
}

/**
 * Holds `bytes` of this workspace's storage before a user upload writes anything. Refuses with 409
 * STORAGE_LIMIT_REACHED when the workspace is already full or the bytes would take it past its limit
 * (and with the same refusal when the plan allows no storage). Any OTHER failure fails open (header):
 * logged, the upload allowed with nothing held, and a background recount scheduled to count it.
 * Tenant context required.
 */
export async function holdWorkspaceStorage(bytes: number): Promise<StorageHold> {
  const { orgId } = requireTenantContext();
  try {
    return await takeHold(orgId, Math.max(0, Math.ceil(bytes)));
  } catch (error) {
    if (isStorageLimitReached(error)) throw error;
    console.warn(`[storage] could not check the storage limit for ${orgId}, so the upload was allowed: ${(error as Error).message}`);
    scheduleWorkspaceRecount();
    return NO_HOLD;
  }
}

/** Counts a write that must never be refused (the logo replace). Never throws. */
export async function recordWorkspaceStorage(bytes: number): Promise<void> {
  let orgId = "?";
  try {
    orgId = requireTenantContext().orgId;
    await ensureRow(orgId);
    await controlPrisma.orgStorageUsage.updateMany({ where: { organizationId: orgId }, data: { usedBytes: { increment: Math.max(0, Math.ceil(bytes)) } } });
  } catch (error) {
    console.warn(`[storage] could not count a write for ${orgId}: ${(error as Error).message}`);
  }
}

/* ------------------------------------------------------------------ *
 * Reads
 * ------------------------------------------------------------------ */

/** Settings > Storage & logs. Measures a never-measured workspace once; refreshes a stale count in the background. */
export async function getWorkspaceStorageUsage(): Promise<WorkspaceStorageUsage> {
  const { orgId } = requireTenantContext();
  const row = await measuredRow(orgId);
  refreshIfStale(row);
  return usageOf(row, await limitBytesFor(orgId));
}

/** Settings' "Recount now": a walk, unless one finished within the last minute. */
export async function recountWorkspaceStorageNow(): Promise<WorkspaceStorageUsage> {
  const { orgId } = requireTenantContext();
  const row = await readRow(orgId);
  if (row?.scannedAt && Date.now() - row.scannedAt.getTime() < STORAGE_RECOUNT_MIN_INTERVAL_MS) return usageOf(row, await limitBytesFor(orgId));
  return recountWorkspaceStorage();
}

/** The console's Storage column for one workspace. Pure: the caller loads the rows once for the whole list. */
export function storageSummaryFor(
  org: { planTier: PlanTier; trialTier: PlanTier | null; trialEndsAt: Date | null; featureOverrides: unknown },
  usage: { usedBytes: number; scannedAt: Date | null } | undefined,
  tierLimitsMb: Record<PlanTier, number>
): { usedBytes: number | null; limitBytes: number; countedAt: string | null } {
  const tier = effectiveTier(org);
  const limitMb = resolveEntitlement<number>({ storageLimitMb: tierLimitsMb[tier] }, readFeatureOverrides(org.featureOverrides), "storageLimitMb");
  return {
    usedBytes: usage ? Math.max(0, usage.usedBytes) : null,
    limitBytes: limitBytesOf(limitMb),
    countedAt: usage?.scannedAt ? usage.scannedAt.toISOString() : null
  };
}
