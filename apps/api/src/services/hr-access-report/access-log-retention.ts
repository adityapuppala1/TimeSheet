/**
 * HRMS known-gap fix A5: the data access log's keep period. Rows of the access log's own actions (HR_ACCESS_LOG_ACTIONS:
 * reveals, opened records and documents, every HR, transfer and payroll download, and this log's own rows) older than
 * HrmsSettings.accessLogRetentionYears (1-50, default 7) are deleted by the nightly worker
 * (workers/hr-access-log-retention.worker.ts). NO OTHER AUDIT ROW IS EVER DELETED: the delete's where is the allowlist AND the
 * cutoff, checked twice (on the read of the ids and again on the delete itself).
 *
 * The cutoff is the same instant N calendar years ago (UTC). Bounded: ids are read in batches and deleted by id, at most
 * HR_ACCESS_LOG_PRUNE_MAX_BATCHES batches a run, so one huge backlog cannot hold the org loop open (the next night continues).
 * The read uses AuditLog_action_createdAt_idx (action IN the list, createdAt below the cutoff).
 *
 * A run that deleted rows writes one system row, hr.access_log_pruned { rows, to: <the cutoff day> }, which the log shows
 * ("Removed rows past the keep period"), so a gap in the log is never silent. A dry run counts and deletes nothing.
 *
 * It runs whatever the module switches say: keeping personal-data access records past their period is the thing being
 * fixed, and a workspace that switched People (HR) off still holds the rows.
 */
import type { Prisma } from "@prisma/client";
import { HR_ACCESS_LOG_RETENTION_DEFAULT_YEARS, hrAccessLogRetentionYearsSchema } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { HR_ACCESS_LOG_ACTIONS } from "../../utils/hr-audit-visibility.js";
import { audit } from "../audit.service.js";
import { HR_ACCESS_LOG_ENTITY } from "./access-report.service.js";

export const HR_ACCESS_LOG_PRUNE_BATCH = 5000;
export const HR_ACCESS_LOG_PRUNE_MAX_BATCHES = 20;

export interface HrAccessLogPruneResult {
  years: number;
  cutoff: Date;
  /** Dry run: the rows that would go. Otherwise: the rows deleted. */
  rows: number;
  dryRun: boolean;
}

/** The workspace's keep period, without creating the settings row (a worker read). */
async function keepYears(): Promise<number> {
  const row = await prisma.hrmsSettings.findUnique({ where: { id: "global" }, select: { accessLogRetentionYears: true } });
  const parsed = hrAccessLogRetentionYearsSchema.safeParse(row?.accessLogRetentionYears);
  return parsed.success ? parsed.data : HR_ACCESS_LOG_RETENTION_DEFAULT_YEARS;
}

/** The same instant `years` calendar years before `now` (UTC); 29 February falls back to 28 February. */
export function hrAccessLogCutoff(now: Date, years: number): Date {
  const cutoff = new Date(now.getTime());
  cutoff.setUTCFullYear(now.getUTCFullYear() - years);
  if (cutoff.getUTCMonth() !== now.getUTCMonth()) cutoff.setUTCDate(0);
  return cutoff;
}

/** The only rows this file may delete: the access log's own actions, older than the cutoff. */
export function hrAccessLogExpiredWhere(cutoff: Date): Prisma.AuditLogWhereInput {
  return { AND: [{ action: { in: [...HR_ACCESS_LOG_ACTIONS] } }, { createdAt: { lt: cutoff } }] };
}

export async function pruneHrAccessLog(now: Date = new Date(), options: { dryRun?: boolean } = {}): Promise<HrAccessLogPruneResult> {
  const years = await keepYears();
  const cutoff = hrAccessLogCutoff(now, years);
  const where = hrAccessLogExpiredWhere(cutoff);
  if (options.dryRun) return { years, cutoff, rows: await prisma.auditLog.count({ where }), dryRun: true };

  let rows = 0;
  for (let batch = 0; batch < HR_ACCESS_LOG_PRUNE_MAX_BATCHES; batch += 1) {
    const ids = (await prisma.auditLog.findMany({ where, select: { id: true }, take: HR_ACCESS_LOG_PRUNE_BATCH })).map((r) => r.id);
    if (ids.length === 0) break;
    // The allowlist and the cutoff again on the delete itself: an id can only ever name an expired access log row.
    rows += (await prisma.auditLog.deleteMany({ where: { AND: [where, { id: { in: ids } }] } })).count;
    if (ids.length < HR_ACCESS_LOG_PRUNE_BATCH) break;
  }
  if (rows > 0) {
    await audit(undefined, "hr.access_log_pruned", HR_ACCESS_LOG_ENTITY, undefined, { rows, to: cutoff.toISOString().slice(0, 10) }, {
      actorType: "SYSTEM",
      actorLabel: "hr-access-log-retention",
    });
  }
  return { years, cutoff, rows, dryRun: false };
}
