/** How much of a leaver's work has no new owner yet (programme phase 8 D11), for many exits at once. What counts is in handover-where.ts. */
import type { Prisma } from "@prisma/client";
import { APPROVAL_WHERE, PROJECT_WHERE, REPORT_WHERE, TICKET_WHERE } from "./handover-where.js";

type Tx = Prisma.TransactionClient;

export async function hrHandoverLeft(db: Tx, leavers: ReadonlyArray<{ exitId: string; userId: string }>): Promise<Map<string, number>> {
  const ids = leavers.map((l) => l.userId);
  if (ids.length === 0) return new Map();
  const tickets = await db.ticket.groupBy({ by: ["assigneeId"], where: { ...TICKET_WHERE, assigneeId: { in: ids } }, _count: { _all: true } });
  const reports = await db.user.groupBy({ by: ["managerId"], where: { ...REPORT_WHERE, managerId: { in: ids } }, _count: { _all: true } });
  const steps = await db.hrApprovalStep.groupBy({ by: ["personId"], where: { ...APPROVAL_WHERE, personId: { in: ids } }, _count: { _all: true } });
  const projects = await db.userProjectAssignment.findMany({ where: { userId: { in: ids }, project: PROJECT_WHERE }, select: { userId: true, projectId: true } });
  // A leaver stays a member of the project, so a finished line is only known by its row.
  const done = await db.hrExitHandover.findMany({ where: { exitId: { in: leavers.map((l) => l.exitId) }, kind: "PROJECT", doneAt: { not: null } }, select: { exitId: true, itemId: true } });
  const doneKeys = new Set(done.map((d) => `${d.exitId}:${d.itemId}`));
  const exitOf = new Map(leavers.map((l) => [l.userId, l.exitId]));
  const left = new Map(ids.map((id) => [id, 0]));
  const add = (userId: string | null, count: number) => {
    if (userId !== null && left.has(userId)) left.set(userId, left.get(userId)! + count);
  };
  for (const t of tickets) add(t.assigneeId, t._count._all);
  for (const r of reports) add(r.managerId, r._count._all);
  for (const s of steps) add(s.personId, s._count._all);
  for (const p of projects) if (!doneKeys.has(`${exitOf.get(p.userId)}:${p.projectId}`)) add(p.userId, 1);
  return left;
}
