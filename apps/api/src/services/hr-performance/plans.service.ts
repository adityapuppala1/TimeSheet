/** Improvement plans (programme phase 6 D17). Their outcome starts nothing: no exit, no pay, no probation. */
import type { Prisma } from "@prisma/client";
import {
  HR_PERF_PAGE_SIZE,
  hrImprovementPlanCloseSchema,
  hrImprovementPlanCreateSchema,
  hrImprovementPlanExtendSchema,
  hrImprovementPlanNoteSchema,
  hrImprovementPlanSaveSchema,
  hrImprovementPlanStatuses,
  hrPerfVersionSchema,
  type HrImprovementOutcome,
  type HrImprovementPlanInput,
  type HrImprovementPlanList,
  type HrImprovementPlanRow,
  type HrImprovementPlanStatus,
  type HrImprovementPlanView,
  type HrOrgPerson,
  type HrPerfCheckInStatus
} from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { auditTx } from "../audit.service.js";
import { HR_ORG_PERSON_WHERE, hrOrgPersonOf, ipOf, loadHrOrgPeople } from "../hr-organisation/org-shared.js";
import { assertHrmsModuleEnabled, isHrmsModuleOn } from "../hrms-settings.service.js";
import { assertNotErased, iso, lockPlan, mayConfigure, perfForbidden, perfIncomplete, perfInvalid, perfPersonInvalid, perfPlanNotFound, perfState, perfTransaction, type HrPerfActor, type Tx } from "./core.js";
import { assertVersion } from "./entry-access.js";
import { mayPlanFrom } from "./entry-view.js";
import { readPage } from "./lists.js";
import { perfNotices, tell, type PerfNotice } from "./notices.js";
import { loadRecords } from "./records.js";
import { assertPerfAdvanced } from "./settings.js";
import { ACTIVE_EMPLOYEE_WHERE } from "../people-visibility.service.js";

const ROW = { id: true, userId: true, managerId: true, status: true, version: true, startsOn: true, endsOn: true, reviewDates: true, startedAt: true, readAt: true, outcome: true } as const satisfies Prisma.HrImprovementPlanSelect;
const FULL = { ...ROW, reason: true, targets: true, support: true, outcomeNote: true, extensions: true, erasedAt: true } as const satisfies Prisma.HrImprovementPlanSelect;
type PlanRow = Prisma.HrImprovementPlanGetPayload<{ select: typeof ROW }>;
type PlanFull = Prisma.HrImprovementPlanGetPayload<{ select: typeof FULL }>;

const datesOf = (plan: { reviewDates: unknown }): string[] => (Array.isArray(plan.reviewDates) ? (plan.reviewDates as string[]) : []);
const json = (value: unknown) => value as Prisma.InputJsonValue;

/* ---------- Who ---------- */

interface PlanRelation {
  self: boolean;
  manager: boolean;
  config: boolean;
}
/** On a plan about themselves an hr:config holder is the person and nothing else, as on their own review (D4). */
function relationToPlan(actor: HrPerfActor, plan: { userId: string; managerId: string; status: string }): PlanRelation {
  const self = plan.userId === actor.id;
  return { self: self && plan.status !== "DRAFT", manager: !self && plan.managerId === actor.id, config: !self && mayConfigure(actor) };
}

async function planFor(db: Tx, actor: HrPerfActor, id: string): Promise<{ plan: PlanFull; who: PlanRelation }> {
  const plan = await db.hrImprovementPlan.findUnique({ where: { id }, select: FULL });
  if (!plan) throw perfPlanNotFound();
  const who = relationToPlan(actor, plan);
  if (!who.self && !who.manager && !who.config) throw perfPlanNotFound();
  return { plan, who };
}

/** The plan under its lock, allowed, in this version. */
async function change(actor: HrPerfActor, id: string, version: number, allowed: (who: PlanRelation) => boolean, statuses: readonly HrImprovementPlanStatus[], action: string, work: (tx: Tx, plan: PlanFull) => Promise<object | void>): Promise<PlanFull> {
  if (!allowed((await planFor(prisma, actor, id)).who)) throw perfForbidden();
  return perfTransaction(async (tx) => {
    await lockPlan(tx, id);
    const { plan, who } = await planFor(tx, actor, id);
    if (!allowed(who)) throw perfForbidden();
    assertNotErased(plan);
    assertVersion(plan.version, version);
    if (!statuses.some((s) => s === plan.status)) throw perfState("This is not possible in the plan's present state.");
    const extra = await work(tx, plan);
    await auditTx(tx, actor.id, `hr.performance_plan_${action}`, "HrImprovementPlan", plan.id, { subjectUserId: plan.userId, ...extra }, ipOf(actor));
    return plan;
  });
}

const staff = (w: PlanRelation) => w.manager || w.config;
const config = (w: PlanRelation) => w.config;

/* ---------- Reads ---------- */

/** The first review date without a note, while it runs. */
function nextReview(plan: PlanRow, noted: ReadonlySet<string>): string | null {
  return plan.status === "ACTIVE" ? (datesOf(plan).find((d) => !noted.has(`${plan.id}:${d}`)) ?? null) : null;
}

async function rowsOf(plans: readonly PlanRow[]): Promise<HrImprovementPlanRow[]> {
  const [people, notes] = await Promise.all([
    loadHrOrgPeople(prisma, plans.flatMap((p) => [p.userId, p.managerId])),
    prisma.hrImprovementPlanNote.findMany({ where: { planId: { in: plans.map((p) => p.id) } }, select: { planId: true, reviewDate: true } })
  ]);
  const noted = new Set(notes.map((n) => `${n.planId}:${n.reviewDate}`));
  return plans.map((p) => ({
    id: p.id,
    person: hrOrgPersonOf(people, p.userId) as HrOrgPerson,
    manager: hrOrgPersonOf(people, p.managerId),
    status: p.status as HrImprovementPlanStatus,
    startsOn: p.startsOn,
    endsOn: p.endsOn,
    nextReviewOn: nextReview(p, noted),
    outcome: p.outcome as HrImprovementOutcome | null
  }));
}

/** Plans about the caller, from their start on. */
export async function plansAbout(userId: string): Promise<HrImprovementPlanRow[]> {
  return rowsOf(await prisma.hrImprovementPlan.findMany({ where: { userId, status: { not: "DRAFT" } }, select: ROW, orderBy: [{ startsOn: "desc" }, { id: "asc" }] }));
}

/** May this person draft a plan for anybody: hr:config, or the reviewer of somebody (D17). */
async function mayDraft(actor: HrPerfActor): Promise<boolean> {
  if (mayConfigure(actor)) return true;
  return (await loadRecords(prisma, { reviewerId: actor.id, userId: { not: actor.id }, state: { in: ["ACTIVE", "PUBLISHED", "ACKNOWLEDGED"] } })).some((r) => r.person.active && mayPlanFrom(r));
}

/** hr:config sees all but those about themselves; everybody else the ones they run. */
export async function listPerfPlans(actor: HrPerfActor, query: { status?: unknown; page?: unknown }): Promise<HrImprovementPlanList> {
  const page = readPage(query.page);
  const asked = query.status === undefined || query.status === "" ? undefined : query.status;
  const status = hrImprovementPlanStatuses.find((s) => s === asked);
  if (asked !== undefined && !status) throw perfInvalid("Choose another status.");
  const where: Prisma.HrImprovementPlanWhereInput = { userId: { not: actor.id }, ...(mayConfigure(actor) ? {} : { managerId: actor.id }), ...(status ? { status } : {}) };
  const [plans, total, draft, moduleOn] = await Promise.all([
    prisma.hrImprovementPlan.findMany({ where, select: ROW, orderBy: [{ createdAt: "desc" }, { id: "asc" }], skip: (page - 1) * HR_PERF_PAGE_SIZE, take: HR_PERF_PAGE_SIZE }),
    prisma.hrImprovementPlan.count({ where }),
    mayDraft(actor),
    isHrmsModuleOn("performance")
  ]);
  return { items: await rowsOf(plans), total, page, canCreate: draft && moduleOn };
}

export async function getPerfPlan(actor: HrPerfActor, id: string): Promise<HrImprovementPlanView> {
  const { plan, who } = await planFor(prisma, actor, id);
  const [[row], notes, moduleOn] = await Promise.all([
    rowsOf([plan]),
    prisma.hrImprovementPlanNote.findMany({ where: { planId: plan.id }, select: { reviewDate: true, byId: true, progress: true, note: true, createdAt: true }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] }),
    isHrmsModuleOn("performance")
  ]);
  const people = await loadHrOrgPeople(prisma, notes.map((n) => n.byId));
  const live = plan.erasedAt === null;
  const [draft, running] = [live && plan.status === "DRAFT", live && plan.status === "ACTIVE"];
  return {
    ...row,
    version: plan.version,
    plan: { reason: plan.reason ?? "", targets: (plan.targets ?? []) as HrImprovementPlanInput["targets"], support: plan.support ?? "", reviewDates: datesOf(plan), startsOn: plan.startsOn, endsOn: plan.endsOn },
    notes: notes.map((n) => ({ reviewDate: n.reviewDate, at: n.createdAt.toISOString(), by: hrOrgPersonOf(people, n.byId), progress: (n.progress ?? "ON_TRACK") as HrPerfCheckInStatus, note: n.note ?? "" })),
    readAt: iso(plan.readAt),
    outcomeNote: plan.outcomeNote ?? "",
    can: {
      edit: draft && staff(who),
      start: draft && who.config && moduleOn,
      remove: draft && staff(who),
      extend: running && who.config,
      note: running && staff(who),
      close: running && who.config,
      markRead: who.self && live && plan.readAt === null
    }
  };
}

/* ---------- Writes ---------- */

const activePerson = async (db: Tx, id: string) => db.user.findFirst({ where: { id, ...HR_ORG_PERSON_WHERE }, select: { id: true, managerId: true } });

/** Whom the caller may draft for, and who runs the plan. Unknown, inactive and not theirs are one answer. */
async function draftFor(actor: HrPerfActor, personId: string, managerId: string | null): Promise<{ userId: string; managerId: string }> {
  const person = await prisma.user.findFirst({ where: { id: personId, ...ACTIVE_EMPLOYEE_WHERE }, select: { id: true, managerId: true } });
  if (!person || person.id === actor.id) throw perfPersonInvalid();
  const hr = mayConfigure(actor);
  if (!hr) {
    const reviewed = await loadRecords(prisma, { reviewerId: actor.id, userId: person.id });
    if (!reviewed.some((r) => mayPlanFrom(r))) throw perfPersonInvalid();
    // The reviewer runs what they draft: somebody else's plan would be hidden from them the moment it exists.
    if (managerId !== null && managerId !== actor.id) throw perfIncomplete([{ path: "managerId", message: "Only an HR admin can choose somebody else to run the plan. Leave this empty." }]);
  }
  const wanted = managerId ?? (hr ? person.managerId : actor.id);
  const manager = wanted === null || wanted === person.id ? null : await activePerson(prisma, wanted);
  if (!manager) throw perfPersonInvalid();
  return { userId: person.id, managerId: manager.id };
}

const columnsOf = (plan: HrImprovementPlanInput) => ({ startsOn: plan.startsOn, endsOn: plan.endsOn, reviewDates: json(plan.reviewDates), reason: plan.reason, targets: json(plan.targets), support: plan.support });

export async function createPerfPlan(actor: HrPerfActor, body: unknown): Promise<HrImprovementPlanView> {
  const { personId, managerId, plan } = hrImprovementPlanCreateSchema.parse(body);
  if (!(await mayDraft(actor))) throw perfForbidden();
  await assertHrmsModuleEnabled("performance");
  const who = await draftFor(actor, personId, managerId);
  const id = await perfTransaction(async (tx) => {
    const row = await tx.hrImprovementPlan.create({ data: { ...who, ...columnsOf(plan), status: "DRAFT", createdById: actor.id }, select: { id: true } });
    await auditTx(tx, actor.id, "hr.performance_plan_drafted", "HrImprovementPlan", row.id, { subjectUserId: who.userId }, ipOf(actor));
    return row.id;
  });
  return getPerfPlan(actor, id);
}

const next = { version: { increment: 1 } } as const;

export async function savePerfPlan(actor: HrPerfActor, id: string, body: unknown): Promise<HrImprovementPlanView> {
  const { version, plan } = hrImprovementPlanSaveSchema.parse(body);
  await change(actor, id, version, staff, ["DRAFT"], "updated", async (tx, p) => {
    await tx.hrImprovementPlan.update({ where: { id: p.id }, data: { ...columnsOf(plan), ...next }, select: { id: true } });
  });
  return getPerfPlan(actor, id);
}

export async function removePerfPlan(actor: HrPerfActor, id: string, version: number): Promise<void> {
  await change(actor, id, version, staff, ["DRAFT"], "deleted", async (tx, p) => {
    await tx.hrImprovementPlan.delete({ where: { id: p.id }, select: { id: true } });
  });
}

const tellBoth = (plan: { userId: string; managerId: string }, actor: HrPerfActor, notice: PerfNotice) => tell([plan.userId, plan.managerId].filter((p) => p !== actor.id), notice);

export async function startPerfPlan(actor: HrPerfActor, id: string, body: unknown): Promise<HrImprovementPlanView> {
  const { version } = hrPerfVersionSchema.parse(body);
  if (!config((await planFor(prisma, actor, id)).who)) throw perfForbidden();
  await assertHrmsModuleEnabled("performance");
  await assertPerfAdvanced();
  const plan = await change(actor, id, version, config, ["DRAFT"], "started", async (tx, p) => {
    if (!(await activePerson(tx, p.userId)) || !(await activePerson(tx, p.managerId))) throw perfPersonInvalid();
    await tx.hrImprovementPlan.update({ where: { id: p.id }, data: { status: "ACTIVE", startedAt: new Date(), startedById: actor.id, ...next }, select: { id: true } });
  });
  tellBoth(plan, actor, perfNotices.planStarted(plan.id));
  return getPerfPlan(actor, id);
}

/** A later end, more review dates or another manager. What the person read stays. */
export async function extendPerfPlan(actor: HrPerfActor, id: string, body: unknown): Promise<HrImprovementPlanView> {
  const { version, endsOn, reviewDates, managerId, reason } = hrImprovementPlanExtendSchema.parse(body);
  const plan = await change(actor, id, version, config, ["ACTIVE"], "extended", async (tx, p) => {
    if (endsOn < p.endsOn) throw perfInvalid("A running plan can only be made longer.");
    const ordered = reviewDates.every((d, i) => i === 0 || d > (reviewDates[i - 1] ?? ""));
    if (!ordered || reviewDates.some((d) => d < p.startsOn || d > endsOn)) throw perfInvalid("Put the review dates in order, inside the plan.");
    const noted = await tx.hrImprovementPlanNote.findMany({ where: { planId: p.id }, select: { reviewDate: true } });
    if (noted.some((n) => !reviewDates.includes(n.reviewDate))) throw perfInvalid("A review date with a note cannot be taken out.");
    if (managerId !== p.managerId && (managerId === p.userId || !(await activePerson(tx, managerId)))) throw perfPersonInvalid();
    const log = [...(Array.isArray(p.extensions) ? p.extensions : []), { at: new Date().toISOString(), byId: actor.id, endsOn, reason }];
    await tx.hrImprovementPlan.update({ where: { id: p.id }, data: { endsOn, reviewDates: json(reviewDates), managerId, extensions: json(log), ...next }, select: { id: true } });
  });
  tellBoth({ userId: plan.userId, managerId }, actor, perfNotices.planChanged(plan.id));
  return getPerfPlan(actor, id);
}

export async function notePerfPlan(actor: HrPerfActor, id: string, body: unknown): Promise<HrImprovementPlanView> {
  const { version, reviewDate, progress, note } = hrImprovementPlanNoteSchema.parse(body);
  await change(actor, id, version, staff, ["ACTIVE"], "noted", async (tx, p) => {
    if (!datesOf(p).includes(reviewDate)) throw perfInvalid("Choose one of the plan's review dates.");
    await tx.hrImprovementPlanNote.create({ data: { planId: p.id, reviewDate, byId: actor.id, progress, note }, select: { id: true } });
    await tx.hrImprovementPlan.update({ where: { id: p.id }, data: next, select: { id: true } });
  });
  return getPerfPlan(actor, id);
}

export async function closePerfPlan(actor: HrPerfActor, id: string, body: unknown): Promise<HrImprovementPlanView> {
  const { version, outcome, note } = hrImprovementPlanCloseSchema.parse(body);
  const plan = await change(actor, id, version, config, ["ACTIVE"], "closed", async (tx, p) => {
    await tx.hrImprovementPlan.update({ where: { id: p.id }, data: { status: "CLOSED", outcome, outcomeNote: note, closedById: actor.id, closedAt: new Date(), ...next }, select: { id: true } });
  });
  tellBoth(plan, actor, perfNotices.planClosed(plan.id));
  return getPerfPlan(actor, id);
}

export async function readPerfPlan(actor: HrPerfActor, id: string, body: unknown): Promise<HrImprovementPlanView> {
  const { version } = hrPerfVersionSchema.parse(body);
  await change(actor, id, version, (w) => w.self, ["ACTIVE", "CLOSED"], "read", async (tx, p) => {
    if (p.readAt !== null) throw perfState("You have confirmed this already.");
    await tx.hrImprovementPlan.update({ where: { id: p.id }, data: { readAt: new Date(), ...next }, select: { id: true } });
  });
  return getPerfPlan(actor, id);
}
