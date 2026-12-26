/**
 * Who could take over (programme phase 8 D11), by a fixed rule and never by AI. A ticket: the active member of its project who resolved most
 * tickets there in 180 days, then the one with the fewest open tickets, then the name. A report or an approval: the leaver's manager.
 * A project: nobody. Somebody who is leaving too is never suggested.
 */
import type { Prisma } from "@prisma/client";
import type { HrHandoverSuggestReason } from "@timesheet/shared";
import { HR_ORG_PERSON_WHERE } from "../hr-organisation/org-shared.js";
import { TICKET_WHERE } from "./handover-where.js";

type Tx = Prisma.TransactionClient;
const DAY_MS = 86_400_000;
const LOOK_BACK_DAYS = 180;

export interface HrHandoverCandidate {
  id: string;
  name: string;
  resolved: number;
  open: number;
}
export interface HrSuggestion {
  id: string;
  why: HrHandoverSuggestReason;
}
/** Pure. */
export function hrBestCandidate(candidates: readonly HrHandoverCandidate[]): HrSuggestion | null {
  const [best] = [...candidates].sort((a, b) => b.resolved - a.resolved || a.open - b.open || a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  if (!best) return null;
  return { id: best.id, why: best.resolved > 0 ? "RESOLVED_HERE" : "ON_PROJECT" };
}

/** Of these people, the ones with an exit that is accepted and not over. */
export async function leavingPeople(db: Tx, ids: Iterable<string>): Promise<Set<string>> {
  const rows = await db.hrExit.findMany({ where: { userId: { in: [...new Set(ids)] }, status: "ACCEPTED" }, select: { userId: true } });
  return new Set(rows.map((r) => r.userId));
}

export interface ProjectMembers {
  /** Project id -> the people who may take a ticket of it. */
  members: ReadonlyMap<string, ReadonlySet<string>>;
  best: ReadonlyMap<string, HrSuggestion | null>;
}

export async function suggestForProjects(db: Tx, leaverId: string, projectIds: readonly string[], now: Date = new Date()): Promise<ProjectMembers> {
  const rows = await db.userProjectAssignment.findMany({
    where: { projectId: { in: [...new Set(projectIds)] }, userId: { not: leaverId }, user: HR_ORG_PERSON_WHERE },
    select: { projectId: true, userId: true, user: { select: { name: true } } }
  });
  const ids = [...new Set(rows.map((r) => r.userId))];
  const leaving = await leavingPeople(db, ids);
  const since = new Date(now.getTime() - LOOK_BACK_DAYS * DAY_MS);
  const resolved = await db.ticket.groupBy({ by: ["projectId", "assigneeId"], where: { deletedAt: null, projectId: { in: [...projectIds] }, assigneeId: { in: ids }, resolvedAt: { gte: since } }, _count: { _all: true } });
  const open = await db.ticket.groupBy({ by: ["assigneeId"], where: { ...TICKET_WHERE, assigneeId: { in: ids } }, _count: { _all: true } });
  const openOf = new Map(open.map((o) => [o.assigneeId, o._count._all]));
  const resolvedOf = new Map(resolved.map((r) => [`${r.projectId}:${r.assigneeId}`, r._count._all]));
  const members = new Map<string, Set<string>>();
  const best = new Map<string, HrSuggestion | null>();
  for (const projectId of new Set(projectIds)) {
    const own = rows.filter((r) => r.projectId === projectId);
    members.set(projectId, new Set(own.map((r) => r.userId)));
    const candidates = own.filter((r) => !leaving.has(r.userId)).map((r) => ({ id: r.userId, name: r.user.name, resolved: resolvedOf.get(`${projectId}:${r.userId}`) ?? 0, open: openOf.get(r.userId) ?? 0 }));
    best.set(projectId, hrBestCandidate(candidates));
  }
  return { members, best };
}
