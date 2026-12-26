/**
 * Who may act on an entry (programme phase 6 D2 to D4), and the one way an action on it runs: found and allowed first, then the
 * cycle in share mode and the entry's row locked, and everything read and checked again under the lock.
 */
import { auditTx } from "../audit.service.js";
import { ipOf } from "../hr-organisation/org-shared.js";
import { prisma } from "../../config/prisma.js";
import type { AppError } from "../../middleware/error.js";
import { assertNotErased, lockEntries, perfChanged, perfEntryNotFound, perfForbidden, perfOwn, perfTransaction, type HrPerfActor, type Tx } from "./core.js";
import { loadRecord, relationTo, type PerfRecord } from "./records.js";
import type { PerfRelation } from "./visibility.js";

export type PerfNeed = "PERSON" | "REVIEWER" | "PERSON_OR_REVIEWER" | "REVIEWER_OR_HR" | "HR";

const ALLOWED: Record<PerfNeed, (r: PerfRelation) => boolean> = {
  PERSON: (r) => r.self,
  REVIEWER: (r) => !r.self && r.reviewer,
  PERSON_OR_REVIEWER: (r) => r.self || r.reviewer,
  REVIEWER_OR_HR: (r) => !r.self && (r.reviewer || r.config),
  HR: (r) => !r.self && r.config
};

/** May not know of it: 404. May know, but not act: 403. HR on their own: 403 with the reason. */
export function assertPerfMay(relation: PerfRelation, need: PerfNeed): void {
  if (!relation.self && !relation.reviewer && !relation.config && !relation.view) throw perfEntryNotFound();
  if (ALLOWED[need](relation)) return;
  throw relation.self && relation.config && need !== "PERSON" && need !== "REVIEWER" ? perfOwn() : perfForbidden();
}

export async function findEntry(id: string): Promise<{ id: string; cycleId: string; userId: string; reviewerId: string; state: string }> {
  const entry = await prisma.hrPerfEntry.findUnique({ where: { id }, select: { id: true, cycleId: true, userId: true, reviewerId: true, state: true } });
  if (!entry) throw perfEntryNotFound();
  return entry;
}

export async function actOnEntry<T>(actor: HrPerfActor, entryId: string, need: PerfNeed, work: (tx: Tx, record: PerfRecord) => Promise<T>): Promise<T> {
  const entry = await findEntry(entryId);
  assertPerfMay(relationTo(actor, entry), need);
  return perfTransaction(async (tx) => {
    await lockEntries(tx, entry.cycleId, [entry.id]);
    const record = await loadRecord(tx, entry.id);
    if (!record) throw perfEntryNotFound();
    // A hand-over that won meanwhile: the former reviewer is nobody now.
    assertPerfMay(relationTo(actor, record.entry), need);
    assertNotErased(record.entry);
    return work(tx, record);
  });
}

export function assertOpen(block: AppError | null): void {
  if (block) throw block;
}
export function assertVersion(now: number, sent: number): void {
  if (now !== sent) throw perfChanged();
}

/** Ids, codes and field names only: never a rating, a score, a reason or a text. */
export async function auditEntry(tx: Tx, actor: HrPerfActor, action: string, record: PerfRecord, extra: Record<string, unknown> = {}): Promise<void> {
  await auditTx(tx, actor.id, `hr.performance_${action}`, "HrPerfEntry", record.entry.id, { subjectUserId: record.entry.userId, cycleId: record.cycle.id, ...extra }, ipOf(actor));
}

export async function auditCycle(tx: Tx, actor: HrPerfActor, action: string, cycleId: string, extra: Record<string, unknown> = {}): Promise<void> {
  await auditTx(tx, actor.id, `hr.performance_${action}`, "HrPerfCycle", cycleId, extra, ipOf(actor));
}
