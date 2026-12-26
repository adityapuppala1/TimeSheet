/**
 * Who sees what of a leaver's exit work (programme phase 8, "Who sees what").
 *
 *   hr:view             everything, never their own exit
 *   the present manager the MANAGER area and the handover
 *   people named        the area they were named for when the exit was accepted, once it was asked
 *
 * Everybody else, the leaver included, gets the 404 of an unknown exit. Only an accepted or completed exit has work: the clearance rows of
 * a withdrawn one stay and are never shown. Rights come from permission keys and from the exit, never from a role name.
 */
import type { Prisma } from "@prisma/client";
import { permissions, type HrClearanceArea, type HrOrgPerson } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { may } from "../hr-approval-requests/views.js";
import { sameUserId } from "../hr-change/eligibility.js";
import { HR_CHECKLIST_ACTIVE_HUMAN_WHERE } from "../hr-checklists/checklist-rules.js";
import { hrChecklistToday } from "../hr-checklists/run-views.js";
import { assertHrUserNotErased } from "../hr-erased.js";
import { hrExitNotFound } from "../hr-offboarding/exit-access.js";
import { hrOrgBusy, loadHrOrgPeople } from "../hr-organisation/org-shared.js";
import { hrSubjectTransaction, lockProfileSubject } from "../hr-profile/profile.service.js";
import { hrToday } from "../hr-positions/position-shared.js";
import { activeHrPeople } from "../hr-support/people.js";
import { hrDaysAfter } from "../hr-working-days.js";
import { hasModule, moduleOff } from "../module-access.service.js";
import { exitChanged, exitForbidden } from "./errors.js";
import { readClearanceRules, type HrClearanceRules, type HrExitActor } from "./settings.js";

type Tx = Prisma.TransactionClient;

export const HR_EXIT_WORK_STATUSES = ["ACCEPTED", "COMPLETED"] as const;

export const EXIT_WORK_SELECT = {
  id: true,
  userId: true,
  status: true,
  acceptedAt: true,
  lastWorkingDate: true,
  clearanceRules: true,
  clearanceAskedOn: true,
  fnfStatus: true,
  fnfDays: true,
  fnfDayKind: true,
  fnfDueOn: true,
  fnfPaidOn: true,
  fnfPaidById: true,
  fnfSignedOffAt: true,
  fnfSignedOffById: true,
  settlementVersion: true,
  erasedAt: true
} as const satisfies Prisma.HrExitSelect;
export type ExitWorkRow = Prisma.HrExitGetPayload<{ select: typeof EXIT_WORK_SELECT }>;

const LEAVER_SELECT = { id: true, designation: true, department: true, managerId: true } as const;
export interface Leaver {
  id: string;
  designation: string;
  department: string;
  /** The present manager, while they are an active person. */
  managerId: string | null;
}

export interface ExitSight {
  exit: ExitWorkRow & { lastWorkingDate: Date };
  leaver: Leaver;
  person: HrOrgPerson;
  rules: HrClearanceRules | null;
  /** Active people who sign each area. Empty: HR does it. */
  owners: ReadonlyMap<HrClearanceArea, string[]>;
  hr: boolean;
  /** hr:manage with hr:view. */
  manages: boolean;
  manager: boolean;
  /** The areas this reader signs as one of its own people. */
  mine: HrClearanceArea[];
  /** The leaver reading their own handover list. Never true for the exit work itself. */
  self: boolean;
}

export interface LeaverFacts {
  designation: string;
  employeeCode: string | null;
  managerName: string | null;
}
/** For the head of the page. The people named for an area get the designation only. */
export async function leaverFacts(db: Tx, sight: ExitSight): Promise<LeaverFacts> {
  const { leaver, hr, manager, self } = sight;
  if (!hr && !manager && !self) return { designation: leaver.designation, employeeCode: null, managerName: null };
  const [user, people] = await Promise.all([db.user.findUnique({ where: { id: leaver.id }, select: { employeeCode: true } }), loadHrOrgPeople(db, [leaver.managerId])]);
  return { designation: leaver.designation, employeeCode: user?.employeeCode ?? null, managerName: people.get(leaver.managerId ?? "")?.name ?? null };
}

/** HR's side of an exit. Its switch in "Roles & access" is Exits; the manager's and the areas' side has "Clearance and handover". */
export const reads = (viewer: HrExitActor) => hasModule(viewer, "exits.manage") && may(viewer, permissions.HR_VIEW);
export const helps = (viewer: HrExitActor) => hasModule(viewer, "exits.work");
export const manages = (viewer: HrExitActor) => reads(viewer) && may(viewer, permissions.HR_MANAGE);

const dayKey = (d: Date) => d.toISOString().slice(0, 10);
export const dayOf = dayKey;
export const dayOrNull = (d: Date | null) => (d === null ? null : dayKey(d));
/** A moment (done at, signed at) as the workspace's own day. `dayOf` is for DATE columns only: of a moment it gives the day in UTC. */
export const momentDay = (at: Date) => hrChecklistToday(at);
/** The same as a date at midnight UTC, as DATE columns are read. */
export const momentDate = (at: Date) => new Date(`${momentDay(at)}T00:00:00.000Z`);

export async function loadLeavers(db: Tx, userIds: readonly string[]): Promise<Map<string, Leaver>> {
  const rows = await db.user.findMany({ where: { id: { in: [...new Set(userIds)] } }, select: LEAVER_SELECT });
  const managers = await activeHrPeople(db, rows.map((r) => r.managerId));
  return new Map(
    rows.map((r) => [r.id, { id: r.id, designation: r.designation ?? "", department: r.department ?? "", managerId: r.managerId !== null && managers.has(r.managerId) && !sameUserId(r.managerId, r.id) ? r.managerId : null }])
  );
}

/** `active`: the named people who still are active. The leaver never signs their own exit. */
export function ownersOfAreas(rules: HrClearanceRules | null, leaver: Leaver, active: ReadonlySet<string>): Map<HrClearanceArea, string[]> {
  const managerOf = leaver.managerId === null ? [] : [leaver.managerId];
  return new Map((rules?.areas ?? []).map(({ area, ownerIds }) => [area, area === "MANAGER" ? managerOf : ownerIds.filter((id) => active.has(id) && !sameUserId(id, leaver.id))]));
}
/** Until an area is asked, the people named for it do not know that somebody leaves. HR reminding an area asks it early. */
export const areasAsked = (exit: { lastWorkingDate: Date; clearanceAskedOn: Date | null }, rules: HrClearanceRules | null): boolean =>
  exit.clearanceAskedOn !== null || (rules !== null && hrToday() >= hrDaysAfter(exit.lastWorkingDate, -rules.askDaysBefore));
export const namedPeopleOf = (rules: HrClearanceRules | null) => (rules?.areas ?? []).flatMap((a) => a.ownerIds);

/** The exit as this reader may see it, or the 404. */
export async function loadExitSight(viewer: HrExitActor, exitId: string, db: Tx = prisma): Promise<ExitSight> {
  const sight = await sightOf(viewer, exitId, db);
  if (sight.self) throw hrExitNotFound();
  return sight;
}
/** For the handover (D12): the leaver, their manager and HR. The people named for an area do not read what the leaver works on. */
export async function loadHandoverSight(viewer: HrExitActor, exitId: string, db: Tx = prisma): Promise<ExitSight> {
  const sight = await sightOf(viewer, exitId, db);
  if (!sight.self && !sight.manager && !sight.hr) throw hrExitNotFound();
  return sight;
}

async function sightOf(viewer: HrExitActor, exitId: string, db: Tx): Promise<ExitSight> {
  const exit = await db.hrExit.findUnique({ where: { id: exitId }, select: EXIT_WORK_SELECT });
  if (exit?.id !== exitId || !exit.lastWorkingDate || !(HR_EXIT_WORK_STATUSES as readonly string[]).includes(exit.status)) throw hrExitNotFound();
  const leaver = (await loadLeavers(db, [exit.userId])).get(exit.userId);
  if (!leaver) throw hrExitNotFound();
  const rules = readClearanceRules(exit.clearanceRules);
  const owners = ownersOfAreas(rules, leaver, await activeHrPeople(db, namedPeopleOf(rules)));
  const self = sameUserId(leaver.id, viewer.id);
  const named = [...owners].filter(([, ids]) => ids.some((id) => sameUserId(id, viewer.id))).map(([area]) => area);
  const leads = leaver.managerId !== null && sameUserId(leaver.managerId, viewer.id);
  const mine = helps(viewer) ? named : [];
  const manager = leads && helps(viewer);
  // Whoever leaves has no HR rights over their own exit.
  const hr = !self && reads(viewer);
  const asked = mine.length > 0 && areasAsked({ ...exit, lastWorkingDate: exit.lastWorkingDate }, rules);
  if (!self && !hr && !manager && !asked) throw leads ? moduleOff("exits.work") : hrExitNotFound();
  const people = await loadHrOrgPeople(db, [leaver.id]);
  return { exit: { ...exit, lastWorkingDate: exit.lastWorkingDate }, leaver, person: people.get(leaver.id)!, rules, owners, hr, manages: !self && manages(viewer), manager, mine, self };
}

/**
 * One write about an exit: the leaver's and the actor's User rows in one ascending statement, the HrExit row, then the sight read again
 * under the locks, so a withdrawal, an erase or a new manager that committed first wins. `also`: other people the write reaches.
 */
export async function exitWorkTransaction<T>(actor: HrExitActor, early: ExitSight, work: (tx: Tx, sight: ExitSight) => Promise<T>, also: readonly string[] = []): Promise<T> {
  return hrSubjectTransaction(async (tx) => {
    await lockProfileSubject(tx, early.leaver.id, actor.id, ...also);
    await assertHrUserNotErased(tx, early.leaver.id);
    await tx.$queryRaw`SELECT id FROM \`HrExit\` WHERE id = ${early.exit.id} FOR UPDATE`;
    const load = early.self ? loadHandoverSight : loadExitSight;
    return work(tx, await load(actor, early.exit.id, tx));
  }, hrOrgBusy);
}

export function assertSettlementSeen(sight: ExitSight, seen: number): void {
  if (sight.exit.settlementVersion !== seen) throw exitChanged();
}
export function assertManages(sight: ExitSight): void {
  if (!sight.manages) throw exitForbidden();
}
export const isActivePersonId = async (db: Tx, id: string) => (await db.user.count({ where: { id, ...HR_CHECKLIST_ACTIVE_HUMAN_WHERE } })) > 0;
