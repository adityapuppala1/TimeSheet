/**
 * What an erase does to somebody's performance records (programme phase 6 D22), for hr-retention/anonymiser.ts: goals, texts,
 * reasons, ratings and scores about them go; ids, dates and statuses stay. Feedback they wrote about a colleague is about the
 * colleague, and stays with them.
 */
import { Prisma } from "@prisma/client";
import type { Tx } from "./core.js";

const ENTRY = "entry:";
const PLAN = "plan:";

/** The entries and plans that still hold something, as items of the erase plan. */
export async function perfEraseItems(db: Tx, userId: string): Promise<string[]> {
  const where = { userId, erasedAt: null };
  const [entries, plans] = await Promise.all([db.hrPerfEntry.findMany({ where, select: { id: true } }), db.hrImprovementPlan.findMany({ where, select: { id: true } })]);
  return [...entries.map((e) => ENTRY + e.id), ...plans.map((p) => PLAN + p.id)];
}

const idsOf = (rowIds: readonly string[], prefix: string) => ({ in: rowIds.filter((r) => r.startsWith(prefix)).map((r) => r.slice(prefix.length)) });

export async function erasePerfTx(tx: Tx, rowIds: readonly string[], now: Date): Promise<void> {
  const none = Prisma.DbNull;
  const where = { entryId: idsOf(rowIds, ENTRY) };
  // The entries first: the lock order of core.ts.
  await tx.hrPerfEntry.updateMany({ where: { id: where.entryId }, data: { finalRating: null, acknowledgementComment: null, hrNotes: none, erasedAt: now, version: { increment: 1 } } });
  await tx.hrPerfSheet.updateMany({ where, data: { goals: none, sentGoals: none, note: null, version: { increment: 1 } } });
  await tx.hrPerfGoalChange.updateMany({ where, data: { reason: null, beforeGoals: none, afterGoals: none, note: null } });
  await tx.hrPerfCheckIn.updateMany({ where, data: { progress: null, comment: null } });
  await tx.hrPerfReview.updateMany({ where, data: { content: none, score: none, workFacts: none, returnedNote: null, version: { increment: 1 } } });
  await tx.hrPerfPeerRequest.updateMany({ where, data: { strengths: null, improvements: null, version: { increment: 1 } } });
  await tx.hrPerfRatingChange.updateMany({ where, data: { fromRating: null, toRating: null, reason: null } });
  const planId = idsOf(rowIds, PLAN);
  await tx.hrImprovementPlan.updateMany({ where: { id: planId }, data: { reason: null, targets: none, support: null, extensions: none, outcome: null, outcomeNote: null, erasedAt: now, version: { increment: 1 } } });
  await tx.hrImprovementPlanNote.updateMany({ where: { planId }, data: { progress: null, note: null } });
}
