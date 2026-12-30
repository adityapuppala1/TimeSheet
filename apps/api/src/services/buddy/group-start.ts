/**
 * A new group in one step: from a department, a project, or the people who joined lately. This only makes the list. The person takes people out of it, names the group, and
 * creates it like any other (groups.ts), where everything is asked again. The group does not follow the department or the project afterwards.
 *
 * IT SHOWS NOTHING NEW: only for those who may create groups, and of what they see anyway.
 *   DEPARTMENT  is in the people search for everybody.
 *   PROJECT     the projects this person sees in the list of projects, which names their people (ticketProjectScope).
 *   JOINED      only for whoever sees joining dates today: with "Manage people" or the HR record. Everybody else is not offered it, and is refused here. No date is in the answer.
 * And the people are active employees who can use Buddy Chat. Whoever blocked the caller is left out like everybody who can't be added, without a word: listed, they would make
 * the whole group fail, and the refusal could only mean a block.
 */
import type { Prisma } from "@prisma/client";
import { BUDDY_LIMITS, buddyGroupPeopleSchema, buddyJoinedDays, permissions, type BuddyGroupPeople, type BuddyGroupPeopleInput, type BuddyGroupSources } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { AppError } from "../../middleware/error.js";
import { hrChecklistToday } from "../hr-checklists/run-views.js";
import { keepWithModule } from "../module-access.service.js";
import { ticketProjectScope } from "../ticket.service.js";
import { withRelations } from "./contacts.js";
import type { BuddyCaller } from "./gate.js";
import { PERSON_SELECT, REACHABLE_WHERE, withoutBlockers } from "./people.js";

const DAY_MS = 86_400_000;
const LISTED = 500;
/** More than a group can hold, so that the number is right for every list that could become one. */
const READ_MOST = 2 * BUDDY_LIMITS.groupPeopleMax;

interface Asking {
  id: string;
  role: string;
  permissions: readonly string[];
}

function assertMayCreate(caller: BuddyCaller): void {
  if (!caller.mayCreateGroups) throw new AppError(403, "You can't create groups in this workspace.", { code: "BUDDY_NOT_ALLOWED" });
}
/** `permissions` has already lost what the person's modules take away (requireAuth). */
const seesJoining = (user: Asking): boolean => user.permissions.includes(permissions.USERS_MANAGE) || user.permissions.includes(permissions.HR_VIEW);

async function projectsOf(user: Asking): Promise<Prisma.ProjectWhereInput> {
  const { unrestricted, projectIds } = await ticketProjectScope({ user });
  return { deletedAt: null, status: "ACTIVE", ...(unrestricted ? {} : { id: { in: projectIds } }) };
}

export async function groupSources(user: Asking, caller: BuddyCaller): Promise<BuddyGroupSources> {
  assertMayCreate(caller);
  const [departments, projects] = await Promise.all([
    // Grouped by the database, which takes "Sales" and "sales" for the same, as the list of people does.
    prisma.user.groupBy({ by: ["department"], where: { AND: [REACHABLE_WHERE, { id: { not: caller.id } }, { department: { not: null } }] }, orderBy: { department: "asc" }, take: LISTED }),
    prisma.project.findMany({ where: await projectsOf(user), orderBy: [{ name: "asc" }, { id: "asc" }], take: LISTED, select: { id: true, name: true } })
  ]);
  return { departments: departments.map((row) => row.department?.trim() ?? "").filter((name) => name !== ""), projects, joinedDays: seesJoining(user) ? [...buddyJoinedDays] : [] };
}

async function membersOf(user: Asking, input: BuddyGroupPeopleInput): Promise<Prisma.UserWhereInput> {
  if (input.from === "DEPARTMENT") return { department: input.department };
  if (input.from === "PROJECT") {
    const project = await prisma.project.findFirst({ where: { AND: [await projectsOf(user), { id: input.projectId }] }, select: { id: true } });
    if (!project) throw new AppError(404, "This project was not found.", { code: "BUDDY_PROJECT_NOT_FOUND" });
    return { projectAssignments: { some: { projectId: project.id } } };
  }
  if (!seesJoining(user)) throw new AppError(403, "You can't see when people joined.", { code: "BUDDY_NOT_ALLOWED" });
  // Dates without a time, so days are counted from midnight to midnight. Whoever starts next week has not joined yet.
  const today = new Date(hrChecklistToday());
  return { joinDate: { gte: new Date(today.getTime() - input.days * DAY_MS), lte: today } };
}

export async function groupPeople(user: Asking, caller: BuddyCaller, input: unknown): Promise<BuddyGroupPeople> {
  const asked = buddyGroupPeopleSchema.parse(input);
  assertMayCreate(caller);
  const rows = await prisma.user.findMany({
    where: { AND: [REACHABLE_WHERE, { id: { not: caller.id } }, await membersOf(user, asked)] },
    orderBy: [{ name: "asc" }, { id: "asc" }],
    take: READ_MOST,
    select: { ...PERSON_SELECT, department: true }
  });
  const kept = await withoutBlockers(caller.id, await keepWithModule(rows.map((row) => row.id), "buddy.chat"));
  const people = rows.filter((row) => kept.has(row.id));
  return { people: await withRelations(caller, people.slice(0, BUDDY_LIMITS.groupPeopleMax - 1)), total: people.length };
}
