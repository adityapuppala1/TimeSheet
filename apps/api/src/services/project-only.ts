/**
 * WHAT: which requirements documents and company goals a person may see.
 *
 * WHY: for the company's own people both are the whole workspace's. An external account with the plain Employee role
 * (external-access.ts) sees those of the projects it is a member of, by the same project scope as tickets.
 *  - A document belongs to its project. One that names none belongs to the projects of its related tickets, and is shown when
 *    every one of them is theirs. Without either it has no project and is not shown. They see it once it is finished, without the
 *    interview and the uploaded source: whoever relates it to a ticket shares the document, not the notes behind it.
 *  - A goal is shown when it has links and every one is their project or a ticket in it: its figure counts all of them together.
 */
import { permissions } from "@timesheet/shared";
import type { Prisma } from "@prisma/client";
import { prisma } from "../config/prisma.js";
import { AppError } from "../middleware/error.js";
import { isOutsider } from "./external-access.js";
import { hasModule } from "./module-access.service.js";
import { ticketProjectScope } from "./ticket.service.js";

export interface ProjectViewer {
  id: string;
  role: string;
  accountType?: string;
  permissions?: readonly string[];
  deniedModules?: readonly string[];
}

/** The projects an external account is limited to, or null for everybody else. */
const onlyProjects = async (user: ProjectViewer): Promise<string[] | null> =>
  isOutsider(user.role, user.accountType) ? (await ticketProjectScope({ user })).projectIds : null;

/** A filter for the documents this person may see; one that matches nothing when they can't open documents at all. */
export async function documentWhere(user: ProjectViewer): Promise<Prisma.RequirementsDocumentWhereInput> {
  if (!user.permissions?.includes(permissions.TICKETS_VIEW) || !hasModule(user, "planning.requirements")) return { id: { in: [] } };
  const projectIds = await onlyProjects(user);
  if (!projectIds) return {};
  const related = { some: { ticket: { deletedAt: null, projectId: { in: projectIds } } }, none: { ticket: { projectId: { notIn: projectIds } } } };
  return { status: "READY", OR: [{ projectId: { in: projectIds } }, { projectId: null, ticketLinks: related }] };
}

/** What follows a document's id at the addresses that show the finished document; every other one works on it or shows its source. */
const READING = ["GET ", "GET tickets", "POST tickets", "DELETE tickets", "GET export.md", "POST export.pdf"];
const NOTES = { interviewTranscript: [], sourceDocumentName: null, sourceDocumentSize: null, sourceDocumentText: null, sourceDocumentUploadedById: null, sourceDocumentUploadedBy: null, sourceDocumentUploadedAt: null, sourceDocumentPath: null };

/** A document as this person may see it. */
export const documentFor = <T extends object>(user: ProjectViewer, doc: T): T => (isOutsider(user.role, user.accountType) ? { ...doc, ...NOTES } : doc);

/** Somebody else's document, an unknown one and an address that is not for them: one answer. `address`: "GET tickets". */
export async function assertDocumentVisible(user: ProjectViewer, id: string, address: string): Promise<void> {
  if (!isOutsider(user.role, user.accountType)) return;
  if (!READING.includes(address)) throw new AppError(404, "That requirements document no longer exists — refresh and retry.");
  const found = await prisma.requirementsDocument.findFirst({ where: { AND: [{ id }, await documentWhere(user)] }, select: { id: true } });
  if (!found) throw new AppError(404, "That requirements document no longer exists — refresh and retry.");
}

/** The goals an external account may see, or null for everybody else: all of them. */
export async function visibleGoalIds(user: ProjectViewer): Promise<Set<string> | null> {
  const projectIds = await onlyProjects(user);
  if (!projectIds) return null;
  const links = await prisma.goalLink.findMany({ where: { goal: { deletedAt: null } }, select: { goalId: true, targetType: true, targetId: true } });
  const ticketIds = links.filter((l) => l.targetType === "TICKET").map((l) => l.targetId);
  const tickets = ticketIds.length === 0 ? [] : await prisma.ticket.findMany({ where: { id: { in: ticketIds }, projectId: { in: projectIds }, deletedAt: null }, select: { id: true } });
  const theirs = { PROJECT: new Set(projectIds), TICKET: new Set(tickets.map((t) => t.id)), PORTFOLIO: new Set<string>() };
  const foreign = new Set(links.filter((l) => !theirs[l.targetType].has(l.targetId)).map((l) => l.goalId));
  return new Set(links.map((l) => l.goalId).filter((id) => !foreign.has(id)));
}

export const goalsIn = (visible: Set<string> | null): Prisma.GoalWhereInput => (visible ? { id: { in: [...visible] } } : {});
export const goalWhere = async (user: ProjectViewer): Promise<Prisma.GoalWhereInput> => goalsIn(await visibleGoalIds(user));

/** Names no goal above or below that they can't see. `children`: how many they can. */
export function goalFor<T extends { parentId: string | null; _count: { children: number } }>(goal: T, visible: Set<string> | null, children: number): T {
  if (!visible) return goal;
  return { ...goal, parentId: goal.parentId && visible.has(goal.parentId) ? goal.parentId : null, _count: { ...goal._count, children } };
}
