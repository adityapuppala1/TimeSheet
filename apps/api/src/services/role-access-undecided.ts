/**
 * "Roles & access", preview: whose own requests nobody could decide after the save. Somebody at the top (often the only super admin)
 * has their hours and leave decided by the few people below them who hold the right. When a choice takes the module from the last of
 * those, nobody is left, and the rules never let a person decide their own instead (timesheet-approval-scope.service.ts,
 * leave.service.ts). The requests would wait without a word, so the preview names the people.
 */
import { accessTitle, permissions, resolveHeldRoles, rolesOffered, type RoleAccessOwnUndecided, type RoleName } from "@timesheet/shared";
import { prisma } from "../config/prisma.js";
import { getAttendanceSettings } from "./attendance-settings.service.js";
import { grants, holderWhere, holdsRoleWhere } from "./hr-recipients.js";
import { approverPoolRoles } from "./leave.service.js";
import { COUNTED_PEOPLE, NOT_DEACTIVATED } from "./people-visibility.service.js";
import { loadReportingRows } from "./reporting-line.service.js";
import { othersWhoMayDecide } from "./timesheet-approval-scope.service.js";

/** Whether a role has the module: once with the choices as stored, once as they would be. */
type Has = (role: RoleName, key: string) => boolean;
interface Named {
  id: string;
  name: string;
}
const ROLES = { id: true, name: true, role: { select: { name: true } }, userRoles: { select: { role: { select: { name: true } } } } } as const;
type Person = Named & { role: { name: string }; userRoles: { role: { name: string } }[] };

/** The same question as keepWithModule: only roles the module is offered to count, and holding none of them loses nothing. */
function able(person: Person, key: string, has: Has): boolean {
  const held = resolveHeldRoles(person.role.name as RoleName, person.userRoles.map((r) => r.role.name as RoleName));
  const offered = held.filter((role) => rolesOffered(key).includes(role));
  return offered.length === 0 || offered.some((role) => has(role, key));
}

async function hoursUndecided(before: Has, after: Has): Promise<Named[]> {
  const key = "timesheets.approvals";
  const holders: Person[] = await prisma.user.findMany({ where: { ...NOT_DEACTIVATED, isAgent: false, ...holdsRoleWhere(grants(permissions.TIMESHEETS_APPROVE)) }, select: ROLES });
  const ids = (has: Has) => holders.filter((h) => able(h, key, has)).map((h) => h.id);
  const [was, now] = [ids(before), ids(after)];
  if (now.length === was.length) return [];
  const [rows, people] = await Promise.all([loadReportingRows(), prisma.user.findMany({ where: COUNTED_PEOPLE, select: { id: true, name: true }, orderBy: { name: "asc" } })]);
  return people.filter((p) => othersWhoMayDecide(rows, now, p.id).length === 0 && othersWhoMayDecide(rows, was, p.id).length > 0);
}

/** Everybody else's request can go to a super admin, so only a super admin who is alone can be left without anybody. */
async function requestsUndecided(key: string, before: Has, after: Has): Promise<Named[]> {
  const supers = await prisma.user.findMany({ where: holderWhere(["SUPER_ADMIN"]), select: { id: true }, take: 2 });
  if (supers.length !== 1) return [];
  const person = await prisma.user.findFirst({ where: { id: supers[0].id, ...COUNTED_PEOPLE }, select: { id: true, name: true, managerId: true } });
  if (!person) return [];
  const { leaveApprovalFallback } = await getAttendanceSettings();
  const pool = approverPoolRoles(leaveApprovalFallback ?? "ADMINS");
  const deciders: Person[] = await prisma.user.findMany({ where: { AND: [{ id: { not: person.id } }, { OR: [holderWhere(pool), { id: person.managerId ?? "", ...NOT_DEACTIVATED }] }] }, select: ROLES });
  const some = (has: Has) => deciders.some((d) => able(d, key, has));
  return some(before) && !some(after) ? [{ id: person.id, name: person.name }] : [];
}

const REQUEST_KEYS: ReadonlySet<string> = new Set(["leave.approvals", "leave.comp_off", "leave.wfh", "attendance.overtime", "attendance.team"]);

/** `keys`: the sub-modules the role is about to lose. */
export async function ownRequestsUndecided(keys: readonly string[], before: Has, after: Has): Promise<RoleAccessOwnUndecided[]> {
  const asked = keys.filter((key) => key === "timesheets.approvals" || REQUEST_KEYS.has(key));
  const found = await Promise.all(asked.map(async (key) => ({ key, title: accessTitle(key), people: key === "timesheets.approvals" ? await hoursUndecided(before, after) : await requestsUndecided(key, before, after) })));
  return found.filter((f) => f.people.length > 0);
}
