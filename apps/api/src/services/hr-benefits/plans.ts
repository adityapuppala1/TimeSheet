/** What HR sets up: plans, what they cost from which day, their documents, and the yearly windows. */
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { HrBenefitCost, HrBenefitWindow } from "@prisma/client";
import {
  HR_BENEFIT_ALLOWANCE_KINDS,
  hrBenefitAmountFits,
  hrBenefitArchiveSchema,
  hrBenefitCostRemoveSchema,
  hrBenefitCostSchema,
  hrBenefitPlanSaveSchema,
  hrBenefitPlanSchema,
  hrBenefitWindowSaveSchema,
  hrBenefitWindowSchema,
  hrBenefitWindowState,
  hrVersionSchema,
  type HrBenefitCostView,
  type HrBenefitLevel,
  type HrBenefitPlanInput,
  type HrBenefitPlans,
  type HrBenefitPlanView,
  type HrBenefitWindowInput,
  type HrBenefitWindowView
} from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { getHrModuleSettings } from "../hr-module-settings.js";
import { HRMS_SETTINGS_ID } from "../hrms-settings.service.js";
import { hrOrgTransaction } from "../hr-organisation/org-shared.js";
import { amountsOf, assertBenefitDesk, auditBenefit, benefitChanged, benefitInvalid, benefitNotFound, benefitState, benefitToday, dateOf, dayOf, lockBenefitPlan, type HrBenefitActor, type Tx } from "./core.js";
import { planFiles } from "./files.js";
import { windowDays } from "./occasions.js";
import { planOf, runningCover, type PlanRow } from "./rules.js";

const PLAN = "HrBenefitPlan";
const WINDOW = "HrBenefitWindow";

/* ---------- Plans ---------- */

const inputOf = (p: PlanRow): HrBenefitPlanInput => ({ kind: p.kind, name: p.name, insurer: p.insurer, policyNumber: p.policyNumber, summary: p.summary, claimHelp: p.claimHelp, claimLink: p.claimLink, claimPhone: p.claimPhone, levels: p.levels, relations: p.relations, maxCovered: p.maxCovered, needsNominees: p.needsNominees, rules: p.rules });

export function costView(c: HrBenefitCost, today: string): HrBenefitCostView {
  return { ...amountsOf(c)!, id: c.id, level: c.level as HrBenefitLevel, validFrom: dayOf(c.validFrom), removable: dayOf(c.validFrom) > today };
}

export async function getBenefitPlans(actor: HrBenefitActor): Promise<HrBenefitPlans> {
  assertBenefitDesk(actor);
  const live = { where: { archivedAt: null }, select: { id: true, name: true }, orderBy: { name: "asc" } } as const;
  const [plans, covered, waiting, departments, grades, sites, { currency }] = await Promise.all([
    prisma.hrBenefitPlan.findMany({ orderBy: [{ name: "asc" }, { id: "asc" }] }),
    prisma.hrBenefitEnrolment.groupBy({ by: ["planId"], where: { ...runningCover(benefitToday()), startsOn: { lte: dateOf(benefitToday()) } }, _count: true }),
    prisma.hrBenefitEnrolment.groupBy({ by: ["planId"], where: { status: "SUBMITTED" }, _count: true }),
    prisma.hrDepartment.findMany(live),
    prisma.hrGrade.findMany(live),
    prisma.attendanceSite.findMany({ where: { enabled: true }, select: { id: true, name: true }, orderBy: { name: "asc" } }),
    getHrModuleSettings("benefits")
  ]);
  const countOf = (rows: readonly { planId: string | null; _count: number }[], id: string) => rows.find((r) => r.planId === id)?._count ?? 0;
  return {
    plans: plans.map(planOf).map((p) => ({ id: p.id, version: p.version, kind: p.kind, name: p.name, insurer: p.insurer, archived: p.archivedAt !== null, covered: countOf(covered, p.id), waiting: countOf(waiting, p.id) })),
    options: { departments, sites, grades },
    currency
  };
}
export async function getBenefitPlan(actor: HrBenefitActor, id: string): Promise<HrBenefitPlanView> {
  assertBenefitDesk(actor);
  const row = await prisma.hrBenefitPlan.findUnique({ where: { id } });
  if (!row) throw benefitNotFound();
  const [costs, files] = await Promise.all([prisma.hrBenefitCost.findMany({ where: { planId: id }, orderBy: [{ validFrom: "desc" }, { level: "asc" }] }), planFiles([id])]);
  const today = benefitToday();
  return { ...inputOf(planOf(row)), id, version: row.version, archived: row.archivedAt !== null, costs: costs.map((c) => costView(c, today)), files: files.get(id) ?? [] };
}

/** Every id of a rule names something that exists. */
async function assertRules(tx: Tx, { departmentIds, siteIds, gradeIds }: HrBenefitPlanInput["rules"]): Promise<void> {
  const [departments, sites, grades] = [
    await tx.hrDepartment.count({ where: { id: { in: departmentIds } } }),
    await tx.attendanceSite.count({ where: { id: { in: siteIds } } }),
    await tx.hrGrade.count({ where: { id: { in: gradeIds } } })
  ];
  if (departments !== departmentIds.length || sites !== siteIds.length || grades !== gradeIds.length) throw benefitInvalid("Choose departments, sites and grades from the list.");
}
export async function createBenefitPlan(actor: HrBenefitActor, body: unknown): Promise<HrBenefitPlanView> {
  assertBenefitDesk(actor);
  const input = hrBenefitPlanSchema.parse(body);
  const id = randomUUID();
  await hrOrgTransaction(async (tx) => {
    await assertRules(tx, input.rules);
    await tx.hrBenefitPlan.create({ data: { id, ...input, createdById: actor.id }, select: { id: true } });
    await auditBenefit(tx, actor, "plan_created", PLAN, id);
  });
  return getBenefitPlan(actor, id);
}
/** What people have keeps its level, people and amounts; the texts are read from the plan as it is. */
export async function saveBenefitPlan(actor: HrBenefitActor, id: string, body: unknown): Promise<HrBenefitPlanView> {
  assertBenefitDesk(actor);
  const { version, plan } = hrBenefitPlanSaveSchema.parse(body);
  await hrOrgTransaction(async (tx) => {
    const row = planOf(await lockBenefitPlan(tx, id, version));
    // The kind decides which plans exclude each other, and which costs are allowed.
    if (row.kind !== plan.kind) throw benefitState("The kind of a plan can't change. Archive it and add another one.");
    const before = inputOf(row);
    const changed = (Object.keys(plan) as (keyof HrBenefitPlanInput)[]).filter((k) => !isDeepStrictEqual(before[k], plan[k]));
    if (changed.length === 0) return;
    await assertRules(tx, plan.rules);
    await tx.hrBenefitPlan.update({ where: { id }, data: { ...plan, version: row.version + 1, updatedById: actor.id }, select: { id: true } });
    await auditBenefit(tx, actor, "plan_updated", PLAN, id, { changed });
  });
  return getBenefitPlan(actor, id);
}
/** Nobody new can choose it, and nothing that waits can be approved. Who has it keeps it. */
export async function archiveBenefitPlan(actor: HrBenefitActor, id: string, body: unknown): Promise<HrBenefitPlanView> {
  assertBenefitDesk(actor);
  const { version, archived } = hrBenefitArchiveSchema.parse(body);
  await hrOrgTransaction(async (tx) => {
    const row = await lockBenefitPlan(tx, id, version);
    if ((row.archivedAt !== null) === archived) return;
    await tx.hrBenefitPlan.update({ where: { id }, data: { archivedAt: archived ? new Date() : null, version: row.version + 1, updatedById: actor.id }, select: { id: true } });
    await auditBenefit(tx, actor, archived ? "plan_archived" : "plan_restored", PLAN, id);
  });
  return getBenefitPlan(actor, id);
}

/* ---------- Costs ---------- */

const isZero = (amount: string) => !/[1-9]/.test(amount);
export async function addBenefitCost(actor: HrBenefitActor, planId: string, body: unknown): Promise<HrBenefitPlanView> {
  assertBenefitDesk(actor);
  const { version, level, validFrom, employee, employer, allowance } = hrBenefitCostSchema.parse(body);
  const { currency } = await getHrModuleSettings("benefits");
  if (![employee, employer, allowance].every((a) => hrBenefitAmountFits(a, currency))) throw benefitInvalid(`An amount has too many decimals for ${currency}.`);
  const id = randomUUID();
  await hrOrgTransaction(async (tx) => {
    const plan = planOf(await lockBenefitPlan(tx, planId, version));
    if (!plan.levels.includes(level)) throw benefitInvalid("This plan does not offer that level.");
    if (!isZero(allowance) && !HR_BENEFIT_ALLOWANCE_KINDS.includes(plan.kind)) throw benefitInvalid("Only an allowance or a wellness plan can pay an allowance.");
    await tx.hrBenefitCost.create({ data: { id, planId, level, validFrom: dateOf(validFrom), currency, employeeAmount: employee, employerAmount: employer, allowanceAmount: allowance, createdById: actor.id }, select: { id: true } });
    await tx.hrBenefitPlan.update({ where: { id: planId }, data: { version: plan.version + 1, updatedById: actor.id }, select: { id: true } });
    await auditBenefit(tx, actor, "cost_added", PLAN, planId, { costId: id, validFrom });
  }, () => benefitState("There is a cost for this level from that day already. Choose another day."));
  return getBenefitPlan(actor, planId);
}
/** Only one that has not started. A choice that was made with it keeps its amounts. */
export async function removeBenefitCost(actor: HrBenefitActor, planId: string, body: unknown): Promise<HrBenefitPlanView> {
  assertBenefitDesk(actor);
  const { version, costId } = hrBenefitCostRemoveSchema.parse(body);
  await hrOrgTransaction(async (tx) => {
    const plan = await lockBenefitPlan(tx, planId, version);
    const { count } = await tx.hrBenefitCost.deleteMany({ where: { id: costId, planId, validFrom: { gt: dateOf(benefitToday()) } } });
    if (count === 0) throw benefitState("Only a cost that has not started can be removed. Add one with a later day instead.");
    await tx.hrBenefitPlan.update({ where: { id: planId }, data: { version: plan.version + 1, updatedById: actor.id }, select: { id: true } });
    await auditBenefit(tx, actor, "cost_removed", PLAN, planId, { costId });
  });
  return getBenefitPlan(actor, planId);
}

/* ---------- Yearly windows ---------- */

const windowView = (w: HrBenefitWindow, today: string): HrBenefitWindowView => ({ ...windowDays(w), id: w.id, version: w.version, state: hrBenefitWindowState({ ...windowDays(w), cancelled: w.cancelledAt !== null }, today) });
export async function getBenefitWindows(actor: HrBenefitActor): Promise<{ windows: HrBenefitWindowView[] }> {
  assertBenefitDesk(actor);
  const today = benefitToday();
  return { windows: (await prisma.hrBenefitWindow.findMany({ orderBy: [{ opensOn: "desc" }, { id: "asc" }], take: 100 })).map((w) => windowView(w, today)) };
}

/** The settings row is there in every workspace, so its lock keeps two windows from being written past each other. */
async function lockWindows(tx: Tx): Promise<void> {
  await tx.$queryRaw`SELECT id FROM \`HrmsSettings\` WHERE id = ${HRMS_SETTINGS_ID} FOR UPDATE`;
}
async function assertNoOverlap(tx: Tx, { opensOn, closesOn }: HrBenefitWindowInput, exceptId?: string): Promise<void> {
  const meets = await tx.hrBenefitWindow.count({ where: { cancelledAt: null, id: { not: exceptId }, opensOn: { lte: dateOf(closesOn) }, closesOn: { gte: dateOf(opensOn) } } });
  if (meets > 0) throw benefitState("Another window is open on some of these days.");
}
const columns = (w: HrBenefitWindowInput) => ({ name: w.name, opensOn: dateOf(w.opensOn), closesOn: dateOf(w.closesOn), coverFrom: dateOf(w.coverFrom) });

export async function createBenefitWindow(actor: HrBenefitActor, body: unknown): Promise<{ windows: HrBenefitWindowView[] }> {
  assertBenefitDesk(actor);
  const input = hrBenefitWindowSchema.parse(body);
  if (input.closesOn < benefitToday()) throw benefitInvalid("The last day is over already.");
  const id = randomUUID();
  await hrOrgTransaction(async (tx) => {
    await lockWindows(tx);
    await assertNoOverlap(tx, input);
    await tx.hrBenefitWindow.create({ data: { id, ...columns(input), createdById: actor.id }, select: { id: true } });
    await auditBenefit(tx, actor, "window_created", WINDOW, id, { opensOn: input.opensOn, closesOn: input.closesOn, coverFrom: input.coverFrom });
  });
  return getBenefitWindows(actor);
}
async function lockWindow(tx: Tx, id: string, seen: number): Promise<HrBenefitWindow> {
  await lockWindows(tx);
  const row = await tx.hrBenefitWindow.findUnique({ where: { id } });
  if (!row) throw benefitNotFound();
  if (row.version !== seen) throw benefitChanged();
  if (row.cancelledAt !== null) throw benefitState("This window is cancelled.");
  return row;
}
export async function saveBenefitWindow(actor: HrBenefitActor, id: string, body: unknown): Promise<{ windows: HrBenefitWindowView[] }> {
  assertBenefitDesk(actor);
  const { version, window } = hrBenefitWindowSaveSchema.parse(body);
  const today = benefitToday();
  await hrOrgTransaction(async (tx) => {
    const row = await lockWindow(tx, id, version);
    const before = windowDays(row);
    if (before.closesOn < today) throw benefitState("This window is over.");
    // People have chosen with that first day of cover, so only its end can move.
    if (before.opensOn <= today && (window.opensOn !== before.opensOn || window.coverFrom !== before.coverFrom)) throw benefitState("This window is open. You can change its name and its last day only.");
    if (window.closesOn < today) throw benefitInvalid("The last day is over already.");
    await assertNoOverlap(tx, window, id);
    await tx.hrBenefitWindow.update({ where: { id }, data: { ...columns(window), version: row.version + 1 }, select: { id: true } });
    await auditBenefit(tx, actor, "window_updated", WINDOW, id, { opensOn: window.opensOn, closesOn: window.closesOn, coverFrom: window.coverFrom });
  });
  return getBenefitWindows(actor);
}
/** Nobody can choose in it any more. What was sent stays, and is decided as before. */
export async function cancelBenefitWindow(actor: HrBenefitActor, id: string, body: unknown): Promise<{ windows: HrBenefitWindowView[] }> {
  assertBenefitDesk(actor);
  const { version } = hrVersionSchema.parse(body);
  await hrOrgTransaction(async (tx) => {
    const row = await lockWindow(tx, id, version);
    await tx.hrBenefitWindow.update({ where: { id }, data: { cancelledAt: new Date(), version: row.version + 1 }, select: { id: true } });
    await auditBenefit(tx, actor, "window_cancelled", WINDOW, id);
  });
  return getBenefitWindows(actor);
}
