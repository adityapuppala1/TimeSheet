/**
 * What is waiting for a decision by people whose role is about to lose the module, for the preview of "Roles & access":
 * they can't decide it any more, so the super admin is told how many before saving. Counts only, never who or what.
 */
import { accessTitle, type HrApprovalChainKind, type RoleAccessNewRequests, type RoleAccessNotCounted, type RoleAccessOpenApprovals, type RoleName } from "@timesheet/shared";
import { prisma } from "../config/prisma.js";
import { getAttendanceSettings } from "./attendance-settings.service.js";
import { HR_ORG_PERSON_WHERE } from "./hr-organisation/org-shared.js";
import { APPROVAL_KIND_MODULE } from "./module-access-kinds.js";

/** Rows read per module. Beyond it the count reads "at least". */
const ROWS_MAX = 5000;
const WAITING = { status: "PENDING" as const };

/** Who each waiting item waits for, one entry per item. */
type Waiting = Promise<(string | null | undefined)[]>;

const named = { approverId: true, user: { select: { managerId: true } } } as const;
/** The named approver, else the person's manager: how the inboxes read a request. */
const approverOf = (rows: Promise<{ approverId: string | null; user: { managerId: string | null } }[]>): Waiting => rows.then((all) => all.map((r) => r.approverId ?? r.user.managerId));

async function chainSteps(kinds: HrApprovalChainKind[]): Waiting {
  const requests = await prisma.hrApprovalRequest.findMany({ where: { status: "PENDING", kind: { in: kinds } }, select: { id: true }, take: ROWS_MAX });
  if (requests.length === 0) return [];
  const steps = await prisma.hrApprovalStep.findMany({ where: { status: "PENDING", requestId: { in: requests.map((r) => r.id) } }, select: { personId: true } });
  return steps.map((s) => s.personId);
}

async function managerAcceptances(): Waiting {
  const exits = await prisma.hrExit.findMany({ where: { status: "SUBMITTED", managerAcceptedAt: null }, select: { userId: true }, take: ROWS_MAX });
  if (exits.length === 0) return [];
  const people = await prisma.user.findMany({ where: { id: { in: exits.map((e) => e.userId) } }, select: { managerId: true } });
  return people.map((p) => p.managerId);
}

const SOURCES: Record<string, () => Waiting> = {
  "timesheets.approvals": () => prisma.timesheet.findMany({ where: { status: "SUBMITTED" }, select: { user: { select: { managerId: true } } }, take: ROWS_MAX }).then((rows) => rows.map((r) => r.user.managerId)),
  "leave.approvals": () => approverOf(prisma.leaveRequest.findMany({ where: WAITING, select: named, take: ROWS_MAX })),
  "leave.comp_off": () => approverOf(prisma.compOffRequest.findMany({ where: WAITING, select: named, take: ROWS_MAX })),
  "leave.wfh": () => approverOf(prisma.workFromHomeRequest.findMany({ where: WAITING, select: named, take: ROWS_MAX })),
  "attendance.overtime": () => approverOf(prisma.overtimeClaim.findMany({ where: WAITING, select: named, take: ROWS_MAX })),
  "attendance.team": () => approverOf(prisma.attendanceRegularizationRequest.findMany({ where: WAITING, select: named, take: ROWS_MAX })),
  "attendance.roster": () => prisma.attendanceRosterSwap.findMany({ where: { status: "AGREED" }, select: { managerId: true }, take: ROWS_MAX }).then((rows) => rows.map((r) => r.managerId)),
  "tickets.signoffs": () => prisma.approvalStep.findMany({ where: { decision: "PENDING", request: { status: "PENDING" } }, select: { approverId: true }, take: ROWS_MAX }).then((rows) => rows.map((r) => r.approverId)),
  "changes.requests": () => prisma.changeApproval.findMany({ where: WAITING, select: { approverId: true }, take: ROWS_MAX }).then((rows) => rows.map((r) => r.approverId)),
  "exits.work": managerAcceptances,
  ...Object.fromEntries(Object.entries(APPROVAL_KIND_MODULE).map(([kind, key]) => [key, () => chainSteps([kind as HrApprovalChainKind])]))
};

/** Any person of the role can decide these, so they wait for the whole role. */
async function hrChangesFor(roleSize: number): Promise<RoleAccessOpenApprovals[]> {
  const count = await prisma.hrChangeRequest.count({ where: { status: "PENDING", expiresAt: { gt: new Date() } } });
  return count > 0 && roleSize > 0 ? [{ key: "hr_approvals", title: accessTitle("hr_approvals"), count, people: roleSize }] : [];
}

/** `keys`: the sub-modules the role is about to lose. */
export async function countOpenApprovals(role: RoleName, keys: readonly string[]): Promise<RoleAccessOpenApprovals[]> {
  const asked = keys.filter((key) => key in SOURCES);
  const hrChanges = keys.includes("hr_approvals");
  if (asked.length === 0 && !hrChanges) return [];
  const people = new Set((await prisma.user.findMany({ where: { status: "ACTIVE", deletedAt: null, isAgent: false, role: { name: role } }, select: { id: true } })).map((p) => p.id));
  const found = await Promise.all(
    asked.map(async (key) => {
      const waiting = (await SOURCES[key]()).filter((id): id is string => typeof id === "string" && people.has(id));
      return { key, title: accessTitle(key), count: waiting.length, people: new Set(waiting).size };
    })
  );
  return [...found.filter((f) => f.count > 0), ...(hrChanges ? await hrChangesFor(people.size) : [])];
}

/* ---------- What happens to the next request ---------- */

/** Whether a role still has the module after the save. */
type StillHas = (role: RoleName, key: string) => boolean;
type Route = Pick<RoleAccessNewRequests, "goesTo" | "who">;

/** Requests with a named approver: without one, the pool that decides for people who have no manager. */
const POOLED: ReadonlySet<string> = new Set(["leave.approvals", "leave.comp_off", "leave.wfh", "attendance.overtime", "attendance.team"]);

async function poolRoute(key: string, stillHas: StillHas): Promise<Route> {
  const { leaveApprovalFallback } = await getAttendanceSettings();
  const admins = leaveApprovalFallback !== "SUPER_ADMINS" && stillHas("ADMIN", key);
  return { goesTo: "OTHERS", who: admins ? "Admins and super admins decide new requests." : "Super admins decide new requests." };
}

const FIXED_ROUTES: Record<string, Route> = {
  "timesheets.approvals": { goesTo: "OTHERS", who: "Another person who can approve timesheets is asked, or a super admin." },
  "changes.requests": { goesTo: "OTHERS", who: "Super admins are asked to approve new changes." },
  "attendance.roster": { goesTo: "OTHERS", who: "Whoever plans the shifts of every team decides new shift swaps." },
  "tickets.signoffs": { goesTo: "OTHERS", who: "The person who asks for a sign-off has to choose somebody else." },
  "exits.work": { goesTo: "OTHERS", who: "HR accepts new resignations in the manager's place." },
  "performance.team": { goesTo: "NOBODY", who: "Reviews and goals still go to these managers, who can't open them. HR has to hand a review to somebody else." },
  hr_approvals: { goesTo: "OTHERS", who: "The other people with HR approvals decide new changes, or a super admin." }
};

/** An approval chain passes over people who lost the module. What is left of it is known only per request, so the promise is no
 *  bigger than the fallback person: when they can't decide either, a request can end up with nobody. */
async function chainRoute(kind: HrApprovalChainKind, key: string, stillHas: StillHas): Promise<Route> {
  const chain = await prisma.hrApprovalChain.findFirst({ where: { kind }, select: { fallbackId: true } });
  const person = chain && (await prisma.user.findFirst({ where: { id: chain.fallbackId, ...HR_ORG_PERSON_WHERE }, select: { role: { select: { name: true } }, userRoles: { select: { role: { select: { name: true } } } } } }));
  const able = person && [person.role.name, ...person.userRoles.map((r) => r.role.name)].some((role) => stillHas(role, key));
  if (able) return { goesTo: "OTHERS", who: "The other people in the approval chain are asked, and then its fallback person." };
  return { goesTo: "NOBODY", who: "If nobody else in the approval chain can use this module, new requests can't be sent. Choose a fallback person who can under Approval chains." };
}

const KIND_OF = new Map(Object.entries(APPROVAL_KIND_MODULE).map(([kind, key]) => [key, kind as HrApprovalChainKind]));

async function routeOf(key: string, stillHas: StillHas): Promise<Route | null> {
  if (POOLED.has(key)) return poolRoute(key, stillHas);
  if (FIXED_ROUTES[key]) return FIXED_ROUTES[key];
  const kind = KIND_OF.get(key);
  return kind ? chainRoute(kind, key, stillHas) : null;
}

export async function newRequestRoutes(keys: readonly string[], stillHas: StillHas): Promise<RoleAccessNewRequests[]> {
  const found = await Promise.all(keys.map(async (key) => ({ key, title: accessTitle(key), route: await routeOf(key, stillHas) })));
  return found.flatMap(({ key, title, route }) => (route ? [{ key, title, ...route }] : []));
}

const NOT_COUNTED: Record<string, string> = {
  "performance.team": "Reviews to write and goals to agree",
  "pay.team": "Pay rounds waiting for a manager's proposals",
  "pay.reviews": "Pay rounds in progress",
  probation: "Probation decisions",
  "attendance.late_marks": "Late marks to look at",
  "hiring.my_interviews": "Interview scorecards to fill in",
  "helpdesk.desk": "Open HR cases",
  "exits.work": "Areas to clear and work to hand over for people who are leaving",
  "onboarding.checklists": "Checklist tasks",
  "expenses.pay": "Approved claims waiting to be paid"
};

export const notCountedWork = (keys: readonly string[]): RoleAccessNotCounted[] => keys.flatMap((key) => (NOT_COUNTED[key] ? [{ key, title: accessTitle(key), what: NOT_COUNTED[key] }] : []));
