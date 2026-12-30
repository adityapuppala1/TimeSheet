/**
 * Final settlements. One is a run about one person (runs.ts): it is worked out, sent, approved by another person, sent back and thrown away
 * as a month is. Here is what only a settlement has: it begins from an exit, people enter what the law leaves to them, and it is paid in
 * two parts, each on its own day.
 */
import { randomUUID } from "node:crypto";
import type { HrExitType, Prisma } from "@prisma/client";
import { hrSalarySettlementCreateSchema, hrSalarySettlementDecideSchema, hrSalarySettlementPaidSchema, type HrSalaryLeavingReason, type HrSalaryRunState, type HrSalarySettlementRow, type HrSalarySettlements, type HrSalarySettlementView } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { dateKeyToUtc } from "../../utils/recipient-time.js";
import { recordHrRecordView } from "../hr-access-report/record-views.js";
import { sameUserId } from "../hr-change/eligibility.js";
import { hrOrgPersonOf, loadHrOrgPeople } from "../hr-organisation/org-shared.js";
import { encashableDaysOn } from "../hr-payroll/payroll-fnf.js";
import { hrToday } from "../hr-positions/position-shared.js";
import { isHrmsModuleOn } from "../hrms-settings.service.js";
import { leavingStop } from "../salary-tax/legal-gaps.js";
import { isSalaryApprovedByProfessional, loadLegalRules } from "../salary-tax/platform.js";
import { hasRight, requireReader, requireRight, salaryRunning } from "./access.js";
import { isCalculating, newSalt } from "./calculate.js";
import { amountText, dayInWords, LONG, salaryAudit, salaryInvalid, salaryNotFound, salaryOwn, salaryState, salaryTransaction, type SalaryActor, type Tx } from "./core.js";
import { runStateOf, runView } from "./run-views.js";
import { assertSeen, is, lockRun, note, otherTaxYear, withHand, write } from "./runs.js";
import { loadSetup } from "./setup.js";
import { approvedSettlementsOf, unfinishedSettlement, waitingExits } from "./settled.js";
import { attendanceOfSettlement } from "./settled-attendance.js";
import { exitStop, joinedOnOf, loadExit, openDecisions, paysTwice, sealDecisions, settlementOf, taxFreeUsedBy, type ExitFacts } from "./settlement-facts.js";
import { amountsOf, isOpenPayment, paymentsOf } from "./settlement-parts.js";

const SHOWN = 200;
const CLOSED = ["APPROVED", "PAID"];
const dayText = (d: Date | null) => d?.toISOString().slice(0, 10) ?? null;

/* ---------- The list ---------- */

/** Names and days, no amount. The reader's own is not in it. */
export async function listSalarySettlements(actor: SalaryActor): Promise<HrSalarySettlements> {
  const settings = await requireReader(actor);
  await recordHrRecordView(actor, { area: "salary_list", list: "SETTLEMENTS", month: null, subjectUserId: null });
  const rows = await prisma.hrSalarySettlement.findMany({ where: { liveKey: { not: null }, userId: { not: actor.id } }, orderBy: [{ lastDay: "desc" }, { id: "asc" }], take: SHOWN });
  const runs = new Map((await prisma.hrSalaryRun.findMany({ where: { id: { in: rows.map((r) => r.id) } } })).map((r) => [r.id, r]));
  const waiting = hasRight(actor, settings, "prepare") ? (await waitingExits(prisma, hrToday(), { take: SHOWN })).filter((e) => !sameUserId(e.userId, actor.id)) : [];
  const people = await loadHrOrgPeople(prisma, [...rows.map((r) => r.userId), ...waiting.map((e) => e.userId)]);
  return {
    items: rows.flatMap((r): HrSalarySettlementRow[] => {
      const run = runs.get(r.id);
      return run ? [{ id: r.id, exitId: r.exitId, person: hrOrgPersonOf(people, r.userId), lastDay: r.lastDay, month: run.month, state: runStateOf(run), trial: run.trial, wagesDueOn: r.wagesDueOn, gratuityDueOn: r.gratuityDueOn, wagesPaidOn: r.wagesPaidOn, gratuityPaidOn: r.gratuityPaidOn }] : [];
    }),
    waiting: waiting.map((e) => ({ exitId: e.id, person: hrOrgPersonOf(people, e.userId), lastDay: e.lastDay }))
  };
}

/* ---------- One ---------- */

const REASONS: Record<HrExitType, HrSalaryLeavingReason | null> = { RESIGNATION: "RESIGNATION", TERMINATION: "TERMINATION", PROBATION_TERMINATION: "TERMINATION", END_OF_CONTRACT: "FIXED_TERM_ENDED", OTHER: null };
const DAY = 86_400_000;
/** The approved settlements of an earlier employment, with the leave each one paid and what was free of tax. */
async function earlierOnes(userId: string, id: string): Promise<NonNullable<HrSalarySettlementView["earlier"]>> {
  const rows = (await approvedSettlementsOf(prisma, userId)).filter((s) => s.id !== id);
  return Promise.all(rows.map(async (s) => {
    const halves = openDecisions(await settlementOf(prisma, s.id))?.leave.halfDays;
    const used = await taxFreeUsedBy(prisma, s.id);
    return { id: s.id, lastDay: s.lastDay, leaveDays: halves === undefined ? null : halves / 2, taxFreeUsed: used && { gratuity: amountText(used.gratuity), leave: amountText(used.leave) } };
  }));
}
/** `earlier`: once a settlement has paid unused leave, the balance of the program can still hold it, so nobody is led to pay it again. */
async function suggestedFor(exit: ExitFacts | null, lastDay: string, earlier: NonNullable<HrSalarySettlementView["earlier"]>): Promise<HrSalarySettlementView["suggested"]> {
  if (exit === null) return { reason: null, noticeDaysShort: null, leaveDays: null };
  const short = exit.policyLastDay === null ? null : Math.max(0, Math.round((exit.policyLastDay.getTime() - dateKeyToUtc(lastDay).getTime()) / DAY));
  return { reason: REASONS[exit.type], noticeDaysShort: short, leaveDays: earlier.some((s) => s.leaveDays !== 0) ? null : await encashableDaysOn(exit.userId, lastDay) };
}
async function settlementView(actor: SalaryActor, id: string): Promise<HrSalarySettlementView> {
  const kind = await prisma.hrSalaryRun.findUnique({ where: { id }, select: { kind: true } });
  if (kind?.kind !== "SETTLEMENT") throw salaryNotFound();
  // It refuses the reader's own.
  const run = await runView(actor, id);
  const row = await settlementOf(prisma, id);
  const [settings, people, amounts, exit] = [await requireReader(actor), await loadHrOrgPeople(prisma, [row.userId, row.decidedById]), await amountsOf(prisma, await prisma.hrSalaryRun.findUniqueOrThrow({ where: { id }, select: { calcId: true } })), await loadExit(prisma, row.exitId)];
  const payments = paymentsOf(row, amounts);
  const [prepare, approve] = [hasRight(actor, settings, "prepare"), hasRight(actor, settings, "approve")];
  const decide = prepare && (run.state === "NEW" || run.state === "READY");
  const earlier = await earlierOnes(row.userId, id);
  return {
    run,
    person: hrOrgPersonOf(people, row.userId),
    exitId: row.exitId,
    lastDay: row.lastDay,
    decisions: openDecisions(row),
    decidedBy: hrOrgPersonOf(people, row.decidedById),
    suggested: await suggestedFor(decide ? exit : null, row.lastDay, earlier),
    earlier,
    attendance: CLOSED.includes(run.state) ? await attendanceOfSettlement(prisma, { id, userId: row.userId, month: run.month }) : null,
    payments: payments.map((p) => ({ ...p, amount: p.amount === null ? null : amountText(p.amount) })),
    can: { decide, pay: (prepare || approve) && CLOSED.includes(run.state) && payments.some(isOpenPayment) }
  };
}
/** On record before it is answered: it shows one person's amounts and why they left. */
export async function getSalarySettlement(actor: SalaryActor, id: string): Promise<HrSalarySettlementView> {
  await requireReader(actor);
  const view = await settlementView(actor, id);
  const { userId } = await settlementOf(prisma, id);
  await salaryAudit(prisma, actor, "result_viewed", "HrSalaryResult", id, { subjectUserId: userId, month: view.run.month });
  return view;
}

/* ---------- Start and decide ---------- */

export async function startSalarySettlement(actor: SalaryActor, body: unknown): Promise<HrSalarySettlementView> {
  await requireRight(actor, "prepare");
  const { exitId } = hrSalarySettlementCreateSchema.parse(body);
  const exit = await loadExit(prisma, exitId);
  if (exit?.id !== exitId) throw salaryNotFound();
  if (sameUserId(exit.userId, actor.id)) throw salaryOwn("Nobody prepares their own settlement. Another person has to do it.");
  const there = await prisma.hrSalarySettlement.findUnique({ where: { liveKey: exitId }, select: { id: true } });
  if (there) {
    const run = await prisma.hrSalaryRun.findUnique({ where: { id: there.id }, select: { state: true, startedById: true } });
    // The same request again.
    if (run?.state === "NEW" && sameUserId(run.startedById, actor.id)) return settlementView(actor, there.id);
    throw ONE;
  }
  const stopped = exitStop(exit);
  if (stopped !== null) throw salaryState(stopped);
  const lastDay = dayText(exit.lastWorkingDate)!;
  const month = lastDay.slice(0, 7);
  const setup = await loadSetup(prisma, month);
  if (setup.waiting("POLICY", "WORKED_OUT_BY") || setup.policy("WORKED_OUT_BY")?.by !== "OWN") throw salaryState("The set-up doesn't say, approved, that this month is worked out here.");
  const missing = leavingStop(await loadLegalRules(), lastDay);
  if (missing !== null) throw salaryState(missing);
  const trial = !(await isSalaryApprovedByProfessional());
  const id = randomUUID();
  await salaryTransaction(async (tx) => {
    // Of two that begin for one person, the second waits here and then sees the first.
    await tx.$queryRaw`SELECT id FROM \`User\` WHERE id = ${exit.userId} FOR UPDATE`;
    const open = await unfinishedSettlement(tx, exit.userId);
    if (open !== null) throw open.exitId === exitId ? ONE : salaryState(`There is another settlement of this person that is not finished, up to ${dayInWords(open.lastDay)}. Approve it or throw it away first.`);
    const paid = await paysTwice(tx, { userId: exit.userId, exitId, lastDay }, await joinedOnOf(tx, exit.userId));
    if (paid !== null) throw salaryState(paid);
    await tx.hrSalaryRun.create({ data: { id, kind: "SETTLEMENT", month, liveKey: null, state: "NEW", trial, saltEnc: newSalt(id), touchedIds: [actor.id], payBy: [], ruleIds: [], startedById: actor.id }, select: { id: true } });
    await tx.hrSalarySettlement.create({ data: { id, userId: exit.userId, exitId, liveKey: exitId, lastDay }, select: { id: true } });
    await note(tx, actor, "settlement_started", { id, month, about: exit.userId }, { trial });
  }, ONE);
  return settlementView(actor, id);
}
const ONE = salaryState("There is a settlement for this exit already.");

/** Every part with its reason, all at once. Whoever enters them had a hand in it and can't approve it. */
export async function decideSalarySettlement(actor: SalaryActor, id: string, body: unknown): Promise<HrSalarySettlementView> {
  await requireRight(actor, "prepare");
  const { seen, decisions } = hrSalarySettlementDecideSchema.parse(body);
  await salaryTransaction(async (tx) => {
    const run = await lockRun(tx, id, actor);
    if (run.about === null) throw salaryNotFound();
    if (isCalculating(run)) throw salaryRunning();
    if (!is(run, "NEW", "READY", "CALCULATING")) throw salaryState("The decisions belong to a settlement that is not sent. Send it back first.");
    assertSeen(run, seen);
    await tx.hrSalarySettlement.update({ where: { id }, data: { decisionsEnc: sealDecisions(id, decisions), decidedById: actor.id }, select: { id: true } });
    await write(tx, run, { touchedIds: withHand(run, actor), outOfDate: run.calcId !== null });
    await note(tx, actor, "settlement_decided", run);
  });
  return settlementView(actor, id);
}

/* ---------- Paid ---------- */

/** The money was sent outside the program. When both parts that have an amount are paid, so is the settlement. */
export async function markSalarySettlementPaid(actor: SalaryActor, id: string, body: unknown): Promise<HrSalarySettlementView> {
  await requireRight(actor, "prepare", "approve");
  const { seen, part, paidOn, reference } = hrSalarySettlementPaidSchema.parse(body);
  if (paidOn > dayText(hrToday())!) throw salaryInvalid("The day it was paid can't be in the future.");
  const legal = await loadLegalRules();
  await salaryTransaction(async (tx) => {
    const run = await lockRun(tx, id, actor);
    if (run.about === null) throw salaryNotFound();
    const row = await settlementOf(tx, id);
    const payments = paymentsOf(row, await amountsOf(tx, run));
    const mine = payments.find((p) => p.part === part)!;
    // The same request again.
    if (mine.paidOn === paidOn && mine.reference === reference) return;
    if (!is(run, "APPROVED", "PAID")) throw salaryState("Only an approved settlement can be paid.");
    if (mine.paidOn !== null) throw salaryState("This payment is recorded already.");
    assertSeen(run, seen);
    if (!isOpenPayment(mine)) throw salaryState("There is nothing to pay in this part.");
    if (paidOn < row.lastDay) throw salaryInvalid("The day it was paid lies before the last working day.");
    const otherYear = await otherTaxYear(tx, run, mine.dueOn!.slice(0, 7), paidOn, legal);
    if (otherYear !== null) throw salaryState(otherYear);
    await tx.hrSalarySettlement.update({ where: { id }, data: part === "WAGES" ? { wagesPaidOn: paidOn, wagesRef: reference } : { gratuityPaidOn: paidOn, gratuityRef: reference }, select: { id: true } });
    const rest = payments.filter((p) => p !== mine && isOpenPayment(p));
    // The day of the later one, for lists and the payslip's sum.
    const last = [paidOn, ...payments.flatMap((p) => p.paidOn ?? [])].sort((a, b) => a.localeCompare(b)).at(-1)!;
    await write(tx, run, rest.length === 0 ? { state: "PAID", paidOn: last, reference, paidById: actor.id } : {});
    // The exit measures the wages against its last day. Without any to pay it is the gratuity.
    if (part === "WAGES" || (payments[0].amount ?? 0n) === 0n) await markExit(tx, row.exitId, { fnfPaidOn: dateKeyToUtc(paidOn), fnfPaidById: actor.id });
    await note(tx, actor, "settlement_paid", run, { part, paidOn });
  }, undefined, LONG);
  return settlementView(actor, id);
}

/* ---------- The exit ---------- */

/** Its due and paid days follow the approved settlement. Its sign-off stays with the people of the exit. */
async function markExit(tx: Tx, exitId: string, data: Prisma.HrExitUpdateManyMutationInput): Promise<void> {
  await tx.hrExit.updateMany({ where: { id: exitId, erasedAt: null }, data: { ...data, settlementVersion: { increment: 1 } } });
}
/** For the page of the exit: the day of payment comes from here, so nobody enters another one by hand. */
export async function paidFromSalary(db: Tx, exitId: string): Promise<boolean> {
  if (!(await isHrmsModuleOn("salary"))) return false;
  const row = await db.hrSalarySettlement.findUnique({ where: { liveKey: exitId } });
  const run = row && (await db.hrSalaryRun.findUnique({ where: { id: row.id }, select: { state: true, calcId: true } }));
  return run !== null && CLOSED.includes(run.state as HrSalaryRunState) && paymentsOf(row!, await amountsOf(db, run)).some((p) => (p.amount ?? 0n) > 0n);
}
