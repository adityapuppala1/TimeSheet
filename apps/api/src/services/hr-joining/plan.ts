/**
 * The joining plan (programme phase 5 D15): a buddy, the first week, and goals for 30, 60 and 90 days.
 *
 *   edit        hr:manage with hr:view, or the person's manager; never one's own
 *   mark goals  the same
 *   read        hr:view, the manager, the person after joining; the buddy sees the first week only
 *
 * The row is made on the first save; until then everybody sees what the settings would give. Dates are never stored: they follow the
 * joining date. LOCKS: the person, then the row, whose version the editor sends back.
 */
import type { Prisma } from "@prisma/client";
import {
  hrJoiningGoalDoneSchema,
  hrJoiningPlanSchema,
  hrStrictObject,
  type HrFirstWeekItem,
  type HrGoalDay,
  type HrJoiningGoalView,
  type HrJoiningPlanView,
  type HrJoiningSubject,
  type HrMyJoiners,
  type HrOrgPerson
} from "@timesheet/shared";
import { z } from "zod";
import { prisma } from "../../config/prisma.js";
import { auditTx } from "../audit.service.js";
import type { HrHiringActor } from "../hr-approval-requests/approval-requests.service.js";
import { tickHrChecklistActions } from "../hr-checklists/checklist-actions.js";
import { assertHrOrgPeople, hrOrgPersonOf, hrOrgTransaction, ipOf, loadHrOrgPeople } from "../hr-organisation/org-shared.js";
import { hrToday } from "../hr-positions/position-shared.js";
import { searchHrPeople } from "../hr-support/people.js";
import { assertHrmsModuleEnabled } from "../hrms-settings.service.js";
import { hrNextWorkingDays } from "../hr-working-days.js";
import { hasModule, moduleOff } from "../module-access.service.js";
import { getHrJoiningSettings, type HrJoiningSettings } from "./settings.js";
import { hrJoiningChanged, hrJoiningInvalid, hrJoiningNotAccepted, hrJoiningNotFound, hrJoiningOwner, hrJoiningSubjectMeta, hrManages, hrReads, loadHrJoiningPerson, lockHrJoiningPerson, type HrJoiningPerson } from "./shared.js";
import { ACTIVE_EMPLOYEE_WHERE } from "../people-visibility.service.js";

type Tx = Prisma.TransactionClient;
const ENTITY = "HrJoiningPlan";
const DAY_MS = 86_400_000;
const MY_JOINERS_DAYS = 100;

interface WeekLine {
  id: string;
  day: number;
  title: string;
  withPersonId: string | null;
}
interface GoalLine {
  id: string;
  dueDay: HrGoalDay;
  title: string;
  doneAt: string | null;
  doneById: string | null;
}
export interface HrPlanContent {
  id: string | null;
  seen: number;
  buddyId: string | null;
  firstWeek: WeekLine[];
  goals: GoalLine[];
}

const dayKey = (d: Date) => d.toISOString().slice(0, 10);
const after = (from: Date, days: number) => new Date(from.getTime() + days * DAY_MS);

const planWhere = (person: Pick<HrJoiningPerson, "userId" | "preJoinerId">): Prisma.HrJoiningPlanWhereInput =>
  person.userId === null ? { preJoinerId: person.preJoinerId } : { userId: person.userId };

/** The stored plan, or what the settings give. "Your buddy" in the settings has a name only once there is a buddy. */
export async function hrPlanOf(db: Tx, person: Pick<HrJoiningPerson, "userId" | "preJoinerId" | "managerId">, settings?: HrJoiningSettings): Promise<HrPlanContent> {
  const row = await db.hrJoiningPlan.findFirst({ where: planWhere(person) });
  if (row) return { id: row.id, seen: row.version, buddyId: row.buddyId, firstWeek: row.firstWeek as unknown as WeekLine[], goals: row.goals as unknown as GoalLine[] };
  const { firstWeek, goals } = settings ?? (await getHrJoiningSettings(db));
  return {
    id: null,
    seen: 0,
    buddyId: null,
    firstWeek: firstWeek.map(({ id, day, title, who }) => ({ id, day, title, withPersonId: who === "MANAGER" ? person.managerId : null })),
    goals: goals.map((g) => ({ ...g, doneAt: null, doneById: null }))
  };
}

/** Day 1 is the joining day itself; the next ones are the workspace's working days, its public holidays left out. */
async function weekDates(db: Tx, joiningDate: Date, last: number): Promise<string[]> {
  const dates = [dayKey(joiningDate), ...(await hrNextWorkingDays(db, joiningDate, last - 1, 45))];
  // A workspace without working days still gets dates.
  while (dates.length < last) dates.push(dayKey(after(joiningDate, dates.length)));
  return dates;
}

export async function hrFirstWeekOf(db: Tx, plan: HrPlanContent, joiningDate: Date, people: ReadonlyMap<string, HrOrgPerson>): Promise<Array<HrFirstWeekItem & { withPersonId: string | null }>> {
  const dates = await weekDates(db, joiningDate, 5);
  return [...plan.firstWeek].sort((a, b) => a.day - b.day).map(({ id, day, title, withPersonId }) => ({ id, day, date: dates[day - 1], title, withPersonId, withPerson: hrOrgPersonOf(people, withPersonId)?.name ?? null }));
}
export const hrPlanPeople = (db: Tx, plan: HrPlanContent, managerId: string | null) => loadHrOrgPeople(db, [managerId, plan.buddyId, ...plan.firstWeek.map((w) => w.withPersonId), ...plan.goals.map((g) => g.doneById)]);

/* ---------- Who ---------- */

type Sight = "EDIT" | "READ" | "OWN" | "BUDDY";
/** null: the 404 of an unknown id. HR's side is the module Joiners (hrReads); the person, the manager and the buddy have "My joiners". */
function sightOf(viewer: HrHiringActor, person: HrJoiningPerson, buddyId: string | null): Sight | null {
  const near = hasModule(viewer, "onboarding.my_joiners");
  if (person.userId === viewer.id) {
    if (!near) throw moduleOff("onboarding.my_joiners");
    return "OWN";
  }
  if (hrManages(viewer) || (near && person.managerId === viewer.id)) return "EDIT";
  if (hrReads(viewer)) return "READ";
  return near && buddyId === viewer.id && person.open ? "BUDDY" : null;
}

async function viewOf(db: Tx, person: HrJoiningPerson, plan: HrPlanContent, sight: Sight): Promise<HrJoiningPlanView> {
  const joiningDate = person.joiningDate ?? hrToday();
  const people = await hrPlanPeople(db, plan, person.managerId);
  const today = dayKey(hrToday());
  const goals = plan.goals.map((g): HrJoiningGoalView => {
    const dueOn = dayKey(after(joiningDate, g.dueDay));
    return { id: g.id, dueDay: g.dueDay, dueOn, title: g.title, doneAt: g.doneAt, doneBy: hrOrgPersonOf(people, g.doneById), overdue: g.doneAt === null && dueOn < today };
  });
  const edit = sight === "EDIT" && person.open;
  return {
    seen: plan.seen,
    person: { name: person.name, joiningDate: dayKey(joiningDate), designation: person.designation },
    manager: hrOrgPersonOf(people, person.managerId),
    buddy: hrOrgPersonOf(people, plan.buddyId),
    firstWeek: await hrFirstWeekOf(db, plan, joiningDate, people),
    goals: sight === "BUDDY" ? null : goals,
    can: { edit, markGoals: edit }
  };
}

export async function getHrJoiningPlan(viewer: HrHiringActor, kind: HrJoiningSubject, id: string): Promise<HrJoiningPlanView> {
  const person = await loadHrJoiningPerson(kind, id);
  const plan = await hrPlanOf(prisma, person);
  const sight = sightOf(viewer, person, plan.buddyId);
  if (sight === null) throw hrJoiningNotFound();
  return viewOf(prisma, person, plan, sight);
}

/** The caller's own, only once somebody has made one. */
export async function getMyHrJoiningPlan(viewer: HrHiringActor): Promise<HrJoiningPlanView | null> {
  const plan = await prisma.hrJoiningPlan.count({ where: { userId: viewer.id } });
  return plan === 0 ? null : getHrJoiningPlan(viewer, "people", viewer.id);
}

/* ---------- Writing ---------- */

/** Before the transaction: who may, and the module. */
async function assertEditor(actor: HrHiringActor, kind: HrJoiningSubject, id: string): Promise<HrJoiningPerson> {
  const person = await loadHrJoiningPerson(kind, id);
  const { buddyId } = await hrPlanOf(prisma, person);
  const sight = sightOf(actor, person, buddyId);
  if (sight !== "EDIT") throw hrJoiningNotFound();
  await assertHrmsModuleEnabled("onboarding");
  if (!person.open) throw hrJoiningNotAccepted();
  return person;
}

async function lockPlan(tx: Tx, actor: HrHiringActor, kind: HrJoiningSubject, id: string, seen: number): Promise<{ person: HrJoiningPerson; plan: HrPlanContent }> {
  const person = await lockHrJoiningPerson(tx, kind, id);
  const found = await tx.hrJoiningPlan.findFirst({ where: planWhere(person), select: { id: true } });
  if (found) await tx.$queryRaw`SELECT id FROM \`HrJoiningPlan\` WHERE id = ${found.id} FOR UPDATE`;
  const plan = await hrPlanOf(tx, person);
  // The manager may have changed meanwhile.
  if (sightOf(actor, person, plan.buddyId) !== "EDIT") throw hrJoiningNotFound();
  if (!person.open) throw hrJoiningNotAccepted();
  if (plan.seen !== seen) throw hrJoiningChanged();
  return { person, plan };
}

async function write(tx: Tx, actor: HrHiringActor, person: HrJoiningPerson, plan: HrPlanContent, fields: string[]): Promise<void> {
  const data = { buddyId: plan.buddyId, firstWeek: plan.firstWeek as unknown as Prisma.InputJsonValue, goals: plan.goals as unknown as Prisma.InputJsonValue, updatedById: actor.id };
  const { id } = plan.id === null
    ? await tx.hrJoiningPlan.create({ data: { ...hrJoiningOwner(person), ...data, createdById: actor.id }, select: { id: true } })
    : await tx.hrJoiningPlan.update({ where: { id: plan.id }, data: { ...data, version: { increment: 1 } }, select: { id: true } });
  await auditTx(tx, actor.id, "hr.joining_plan_updated", ENTITY, id, { ...hrJoiningSubjectMeta(person), fields }, ipOf(actor));
}

export async function saveHrJoiningPlan(actor: HrHiringActor, kind: HrJoiningSubject, id: string, body: unknown): Promise<HrJoiningPlanView> {
  await assertEditor(actor, kind, id);
  const input = hrJoiningPlanSchema.parse(body);
  const saved = await hrOrgTransaction(
    async (tx) => {
      const { person, plan } = await lockPlan(tx, actor, kind, id, input.seen);
      if (input.buddyId !== null && (input.buddyId === person.userId || input.buddyId === person.managerId)) throw hrJoiningInvalid("Choose a buddy other than the person and their manager.");
      const known = new Set([plan.buddyId, person.managerId, ...plan.firstWeek.map((w) => w.withPersonId)]);
      await assertHrOrgPeople(tx, [input.buddyId, ...input.firstWeek.map((w) => w.withPersonId)].filter((p): p is string => p !== null && !known.has(p)));
      const goals = input.goals.map((g): GoalLine => {
        const before = plan.goals.find((o) => o.id === g.id);
        if (!before?.doneAt) return { ...g, doneAt: null, doneById: null };
        if (before.title !== g.title || before.dueDay !== g.dueDay) throw hrJoiningInvalid("A goal that is done cannot be changed. Mark it as not done first.");
        return before;
      });
      if (plan.goals.some((g) => g.doneAt !== null && !input.goals.some((n) => n.id === g.id))) throw hrJoiningInvalid("A goal that is done cannot be removed. Mark it as not done first.");
      const next: HrPlanContent = { ...plan, buddyId: input.buddyId, firstWeek: input.firstWeek, goals };
      await write(tx, actor, person, next, ["buddyId", "firstWeek", "goals"]);
      return { person, next };
    },
    // Two first saves at once: the second sees the plan of the first.
    () => hrJoiningChanged()
  );
  const { person, next } = saved;
  await tickHrChecklistActions(person.userId === null ? { preJoinerId: person.preJoinerId! } : { userId: person.userId }, [
    ...(next.buddyId === null ? [] : (["BUDDY"] as const)),
    ...(next.firstWeek.length === 0 ? [] : (["FIRST_WEEK"] as const)),
    ...(next.goals.length === 0 ? [] : (["GOALS"] as const))
  ]);
  return getHrJoiningPlan(actor, kind, id);
}

export async function markHrJoiningGoal(actor: HrHiringActor, kind: HrJoiningSubject, id: string, goalId: string, body: unknown): Promise<HrJoiningPlanView> {
  await assertEditor(actor, kind, id);
  const { seen, done } = hrJoiningGoalDoneSchema.parse(body);
  await hrOrgTransaction(async (tx) => {
    const { person, plan } = await lockPlan(tx, actor, kind, id, seen);
    const goal = plan.goals.find((g) => g.id === goalId);
    if (!goal) throw hrJoiningNotFound();
    if ((goal.doneAt !== null) === done) return;
    const goals = plan.goals.map((g) => (g.id === goalId ? { ...g, doneAt: done ? new Date().toISOString() : null, doneById: done ? actor.id : null } : g));
    await write(tx, actor, person, { ...plan, goals }, ["goals"]);
  }, () => hrJoiningChanged());
  return getHrJoiningPlan(actor, kind, id);
}

const colleagueQuery = hrStrictObject({ q: z.string().trim().min(2, "Type at least 2 characters.").max(100) });
/** For the buddy and the first week: only for who may edit this plan. */
export async function searchHrPlanColleagues(actor: HrHiringActor, kind: HrJoiningSubject, id: string, query: unknown): Promise<{ items: HrOrgPerson[] }> {
  const person = await assertEditor(actor, kind, id);
  const { q } = colleagueQuery.parse(query);
  return { items: await searchHrPeople(q, 10, person.userId ?? "") };
}

/* ---------- My joiners ---------- */

const CARD = { id: true, name: true, designation: true, managerId: true } as const;

export async function getMyHrJoiners(viewer: HrHiringActor): Promise<HrMyJoiners> {
  const today = hrToday();
  const buddyOf = await prisma.hrJoiningPlan.findMany({ where: { buddyId: viewer.id }, select: { preJoinerId: true, userId: true } });
  const mine = (ids: (string | null)[]) => ({ OR: [{ managerId: viewer.id }, { id: { in: ids.filter((i): i is string => i !== null) } }] });
  const [joiners, people] = await Promise.all([
    prisma.hrPreJoiner.findMany({ where: { ...mine(buddyOf.map((b) => (b.userId === null ? b.preJoinerId : null))), status: "ACCEPTED", erasedAt: null }, select: { ...CARD, plannedJoinDate: true } }),
    prisma.user.findMany({ where: { AND: [ACTIVE_EMPLOYEE_WHERE, mine(buddyOf.map((b) => b.userId)), { id: { not: viewer.id }, joinDate: { gte: after(today, -MY_JOINERS_DAYS), lte: after(today, MY_JOINERS_DAYS) } }] }, select: { ...CARD, joinDate: true } })
  ]);
  const rows = [
    ...joiners.map(({ plannedJoinDate, ...j }) => ({ ...j, subject: "joiners" as const, joining: plannedJoinDate })),
    ...people.map(({ joinDate, ...p }) => ({ ...p, subject: "people" as const, joining: joinDate! }))
  ].sort((a, b) => a.joining.getTime() - b.joining.getTime() || a.name.localeCompare(b.name));
  const plans = await prisma.hrJoiningPlan.findMany({ where: { OR: [{ preJoinerId: { in: joiners.map((j) => j.id) }, userId: null }, { userId: { in: people.map((p) => p.id) } }] } });
  return {
    items: rows.map((r) => {
      const plan = plans.find((p) => (r.subject === "people" ? p.userId === r.id : p.preJoinerId === r.id && p.userId === null));
      const manager = r.managerId === viewer.id;
      const goals = (plan?.goals as unknown as GoalLine[] | undefined) ?? [];
      return {
        subject: r.subject,
        id: r.id,
        name: r.name,
        designation: r.designation,
        joiningDate: dayKey(r.joining),
        role: manager ? "MANAGER" : "BUDDY",
        planReady: plan !== undefined,
        goalsOpen: manager ? goals.filter((g) => g.doneAt === null).length : 0
      };
    })
  };
}
