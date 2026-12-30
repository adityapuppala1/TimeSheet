/**
 * Everything one final settlement is worked out from: the exit record, the decisions of people about it, the attendance of the last month,
 * and the same pay, set-up, rules, items and corrections a month uses (gather.ts). It decides nothing and has no fallback.
 *
 * Attendance: the locked month when it is locked. A final settlement is due before most months are locked, so otherwise the figures of
 * this person as they are now, with their mark among the facts: any change of them before the approval makes the settlement out of date.
 */
import type { HrExit, HrSalarySettlement } from "@prisma/client";
import { HR_SALARY_NOTICE_PART, hrSalarySettlementDecisionsSchema, type HrSalarySettlementDecisions } from "@timesheet/shared";
import { AppError } from "../../middleware/error.js";
import { hrSettlementDueOn } from "../hr-exit-work/due-date.js";
import { hrToday } from "../hr-positions/position-shared.js";
import { openHrText, sealHrText } from "../hr-support/seal.js";
import { computePayrollMonth, type PayrollRegister, type PayrollReport } from "../payroll-export.service.js";
import { payrollMonthLabel } from "../payroll-month-guard.service.js";
import { ENGINE_VERSION, rupees, type AnyRuleEntry, type MonthInput, type Paise, type SettlementInput, type SettlementNotice } from "../salary-tax/engine/index.js";
import { leavingStop } from "../salary-tax/legal-gaps.js";
import { isSalaryApprovedByProfessional, loadLegalRules } from "../salary-tax/platform.js";
import { attendanceDays } from "./attendance-days.js";
import { benefitAmounts } from "./benefit-amounts.js";
import { dayInWords, idList, markOf, pack, uniqueIds, unpack, type Tx } from "./core.js";
import { openClosings } from "./corrections-shared.js";
import { classOf, factsOf, groupBy, loadHistory, loadLockedMonth, loadUsers, markOfRules, MonthStop, openBook, openCorrections, orRefusal, previousOf, refuse, type MonthFacts, type PersonFacts, type Records, type Told } from "./gather.js";
import { loadItems } from "./items.js";
import { loadPayRecords } from "../hr-pay/records.js";
import { approvedSettlementsOf, paidByMonth, settledBefore } from "./settled.js";
import type { SetupBook } from "./setup.js";
import { taxCalendar } from "./tax-calendar.js";
import { countedTax, loadTaxRecords, taxRulesOf } from "./tax-record.js";

const ENTITY = "HrSalarySettlement";
export type SettlementRow = HrSalarySettlement;
export const sealDecisions = (id: string, decisions: HrSalarySettlementDecisions) => sealHrText(ENTITY, id, "decisions", JSON.stringify(decisions));
export const openDecisions = (row: Pick<SettlementRow, "id" | "decisionsEnc">): HrSalarySettlementDecisions | null => {
  const text = openHrText(ENTITY, row.id, "decisions", row.decisionsEnc);
  return text === null ? null : hrSalarySettlementDecisionsSchema.parse(JSON.parse(text));
};
export async function settlementOf(db: Tx, id: string): Promise<SettlementRow> {
  const row = await db.hrSalarySettlement.findUnique({ where: { id }, omit: { decisionsEnc: false } });
  if (row === null) throw new Error("the settlement of a run is missing");
  return row;
}

/* ---------- The exit ---------- */

const day = (d: Date) => d.toISOString().slice(0, 10);
export type ExitFacts = Pick<HrExit, "id" | "userId" | "type" | "status" | "lastWorkingDate" | "policyLastDay" | "fnfPaidOn" | "erasedAt">;
export const loadExit = (db: Tx, id: string): Promise<ExitFacts | null> => db.hrExit.findUnique({ where: { id }, select: { id: true, userId: true, type: true, status: true, lastWorkingDate: true, policyLastDay: true, fnfPaidOn: true, erasedAt: true } });
/** Why there can be no settlement of this exit. null: there can. */
export function exitStop(exit: ExitFacts | null): string | null {
  if (exit === null || exit.erasedAt !== null) return "The exit record is gone.";
  if ((exit.status !== "ACCEPTED" && exit.status !== "COMPLETED") || exit.lastWorkingDate === null) return "Only an accepted exit with a last working day can be settled.";
  // Its own payment is recorded after the approval, when nobody asks this any more.
  if (exit.fnfPaidOn !== null) return `The page of the exit says that its settlement was paid on ${dayInWords(day(exit.fnfPaidOn))}. The same time would be paid twice. If that is wrong, take the day of payment out there first.`;
  return day(exit.lastWorkingDate) > day(hrToday()) ? `The last working day is ${dayInWords(day(exit.lastWorkingDate))}. A settlement begins on that day, when everything until then is known.` : null;
}
/** The records of the employment that is over are gone with the new joining day, so its service can't be counted here. */
const joinedAgain = (lastDay: string, joinedOn: string | null): string | null =>
  joinedOn === null || joinedOn <= lastDay
    ? null
    : `They joined again on ${dayInWords(joinedOn)}, after this last working day, ${dayInWords(lastDay)}, so this employment can't be settled here any more. If the joining day is wrong, correct it. If it is right, let a payroll professional work out this settlement by hand, pay it, and enter the day of payment on the page of the exit. The salary runs of the new employment then ask for its figures in the set-up of this person.`;
/**
 * Why this settlement would pay something a month or another settlement has paid, or would be about an employment that isn't theirs any
 * more. Asked when it begins, and with every reading of its facts: when it is worked out, sent and approved.
 */
export const paysTwice = async (db: Tx, leaver: { userId: string; exitId: string; lastDay: string }, joinedOn: string | null): Promise<string | null> =>
  (await paidByMonth(db, leaver.userId, leaver.lastDay.slice(0, 7))) ?? joinedAgain(leaver.lastDay, joinedOn) ?? settledBefore(db, leaver, joinedOn);

export async function joinedOnOf(db: Tx, userId: string): Promise<string | null> {
  const joined = (await db.user.findUnique({ where: { id: userId }, select: { joinDate: true } }))?.joinDate ?? null;
  return joined && day(joined);
}

/* ---------- Attendance ---------- */

interface Attended {
  report: PayrollReport;
  register: PayrollRegister;
  snapshot: MonthFacts["snapshot"];
  told: Told;
}
const OTHER_DAY = "The locked attendance month doesn't have this last working day. Open the month and lock it again, or correct the exit.";
/** As it is now. Switched off, there is nothing to read, and only a locked month can say who was there. */
async function liveMonth(month: string, email: string) {
  try {
    return await computePayrollMonth(month, { employee: email, leavers: true, hrColumns: true });
  } catch (error) {
    if (error instanceof AppError) throw new MonthStop(`The attendance of ${payrollMonthLabel(month)} isn't locked, and it can't be read: ${error.message}`);
    throw error;
  }
}
async function attended(db: Tx, month: string, person: { id: string; email: string }, lastDay: string): Promise<Attended> {
  const lock = await db.payrollMonthLock.findUnique({ where: { month }, select: { status: true } });
  const locked = lock?.status === "LOCKED" ? await loadLockedMonth(db, month) : null;
  const { report, register } = locked ?? (await liveMonth(month, person.email));
  const row = report.rows.find((r) => r.userId === person.id);
  if (!row) throw new MonthStop(locked ? `This person is not part of the locked attendance month ${payrollMonthLabel(month)}. Open it and lock it again.` : `There is no attendance of this person for ${payrollMonthLabel(month)}.`);
  if (row.hr?.lastWorkingDate !== lastDay) throw new MonthStop(locked ? OTHER_DAY : "The account of this person has another last working day than the exit. Correct one of them.");
  if (!locked && row.pendingTotal > 0) throw new MonthStop("Leave, attendance corrections or late marks of this person still wait for a decision. Decide them first: they change the last pay.");
  const codes = register.rows.find((r) => r.userId === person.id)?.codes ?? [];
  const unpaidTypes = new Set(report.leaveTypes.filter((t) => !t.isPaid).map((t) => t.code));
  const verdict = attendanceDays(row, codes, register.days, { unpaidTypes, absentIsUnpaid: report.rules.absentIsUnpaid });
  const told: Told = verdict.ok ? verdict : { ok: false, code: "ATTENDANCE", reason: verdict.reason ?? "The attendance says that the person was not employed in this month." };
  const mark = locked?.hash ?? markOf(month, [row.joinDate, row.hr.lastWorkingDate, row.calendarDays, row.notApplicable, row.lossOfPayDays, codes]);
  return { report, register, snapshot: { id: locked?.id ?? null, version: locked?.version ?? null, hash: mark }, told };
}

/* ---------- What is paid on leaving ---------- */

/** For a whole month, of the pay in force on the last working day. */
function monthlyBase(input: MonthInput, basis: "BASIC_AND_DEARNESS" | "GROSS"): Paise {
  const pay = [...input.pay].reverse().find((p) => p.from <= input.lastWorkingDay!);
  return (pay?.components ?? []).filter((c) => basis === "GROSS" || c.wageClass === "BASIC" || c.wageClass === "DEARNESS").reduce((t, c) => t + c.monthly, 0n);
}
function noticeOf(setup: SetupBook, input: MonthInput, { kind, days, ground }: HrSalarySettlementDecisions["notice"]): SettlementNotice | null {
  if (kind === "NONE") return null;
  const { basis, monthCountsAs } = setup.policy("NOTICE_PAY")!;
  const base = { days, monthlyBase: monthlyBase(input, basis), monthCountsAs };
  if (kind === "TAKE") return { ...base, kind, ground: ground! };
  const { wageClass, taxable, professionalTax } = classOf(setup, HR_SALARY_NOTICE_PART);
  return { ...base, kind, wageClass, taxable, professionalTax };
}
function leaveBase(setup: SetupBook, input: MonthInput, halfDays: number): Paise {
  if (halfDays === 0) return 0n;
  const { basis } = setup.policy("LEAVE_ENCASHMENT")!;
  return monthlyBase(input, basis ?? refuse("LEAVE_WITHOUT_BASIS", "The set-up doesn't say whether unused leave is paid on gross pay or on basic and dearness pay. Enter the payment for unused leave again, with that answer."));
}
const HELD_BACK = { NONE: () => 0n, ALL: () => "ALL" as const, PART: (amount: string | null) => rupees(amount!) };
function leavingOf(setup: SetupBook, input: MonthInput, { service, gratuityHeldBack, notice, leave, taxFree }: HrSalarySettlementDecisions): Omit<SettlementInput, "lastMonth"> {
  return {
    gratuity: { reason: service.reason, fixedTerm: service.fixedTerm, continuousServiceConfirmed: service.noBreaks, pieceRatedOrSeasonal: service.pieceRatedOrSeasonal },
    gratuityWithheld: HELD_BACK[gratuityHeldBack.kind](gratuityHeldBack.amount),
    notice: noticeOf(setup, input, notice),
    leave: { halfDays: leave.halfDays, monthlyBase: leaveBase(setup, input, leave.halfDays) },
    exemptions: { averageSalary: rupees(taxFree.averageSalary), gratuityUsedBefore: rupees(taxFree.gratuityUsedBefore), leaveUsedBefore: rupees(taxFree.leaveUsedBefore) }
  };
}
export interface TaxFreeUsed {
  gratuity: Paise;
  leave: Paise;
}
/** Free of tax up to and with this approved settlement: what its decisions say was used before, and its own. null: that isn't kept any more. */
export async function taxFreeUsedBy(db: Tx, id: string): Promise<TaxFreeUsed | null> {
  const row = await settlementOf(db, id);
  const run = await db.hrSalaryRun.findUnique({ where: { id }, select: { calcId: true } });
  const result = run?.calcId ? await db.hrSalaryResult.findFirst({ where: { calcId: run.calcId, userId: row.userId, state: "OK" }, select: { id: true, inputEnc: true } }) : null;
  const [decisions, input] = [openDecisions(row), result && openHrText("HrSalaryResult", result.id, "input", result.inputEnc)];
  if (decisions === null || input === null) return null;
  const { oneOffs } = unpack<{ input: MonthInput }>(input).input;
  const free = (code: string) => oneOffs.filter((o) => o.code === code).reduce((t, o) => t + o.amount, 0n);
  return { gratuity: rupees(decisions.taxFree.gratuityUsedBefore) + free("GRATUITY_FREE"), leave: rupees(decisions.taxFree.leaveUsedBefore) + free("LEAVE_ENCASHMENT_FREE") };
}
/** The law gives each of the two once in a life. What a settlement here has used can't be left out of the decisions; more can have been used elsewhere. */
function assertAllUsed({ taxFree }: HrSalarySettlementDecisions, before: readonly TaxFreeUsed[]): void {
  const less = [
    ...(before.some((b) => b.gratuity > rupees(taxFree.gratuityUsedBefore)) ? ["gratuity"] : []),
    ...(before.some((b) => b.leave > rupees(taxFree.leaveUsedBefore)) ? ["unused leave"] : [])
  ];
  if (less.length > 0) refuse("TAX_FREE_USED", `An earlier final settlement here has paid more ${less.join(" and more ")} free of tax than the decisions say was used before. Enter at least the amount that stands with the earlier settlement, and more if another employer has paid any free of tax.`);
}
/** The balance of the program can still hold leave that a settlement has paid. */
async function leavePaidBefore(db: Tx, userId: string, id: string): Promise<Array<{ lastDay: string; halfDays: number | null }>> {
  const earlier = (await approvedSettlementsOf(db, userId)).filter((s) => s.id !== id);
  const all = await Promise.all(earlier.map(async (s) => ({ lastDay: s.lastDay, halfDays: openDecisions(await settlementOf(db, s.id))?.leave.halfDays ?? null })));
  return all.filter((s) => s.halfDays !== 0);
}
/** With what is paid on leaving, or refused when the set-up can't say how. */
function withLeaving(p: PersonFacts, setup: SetupBook, decisions: HrSalarySettlementDecisions, before: readonly TaxFreeUsed[]): PersonFacts {
  const { input } = p;
  if (input === null) return p;
  const leaving = orRefusal(() => {
    assertAllUsed(decisions, before);
    return leavingOf(setup, input, decisions);
  });
  return leaving.ok ? { ...p, leaving: leaving.value } : { ...p, input: null, refusal: leaving.refusal };
}

/** The last days for both payments, by the approved rule that holds on the last working day. */
async function daysToPay(db: Tx, legal: readonly AnyRuleEntry[], lastDay: string): Promise<NonNullable<MonthFacts["leavingDays"]>> {
  const missing = leavingStop(legal, lastDay);
  if (missing !== null) throw new MonthStop(missing);
  const rule = legal.find((e): e is Extract<AnyRuleEntry, { kind: "LEAVING_PAY_DAYS" }> => e.kind === "LEAVING_PAY_DAYS" && e.approval.state === "APPROVED" && e.from <= lastDay && (e.to === null || e.to >= lastDay))!;
  const at = new Date(`${lastDay}T00:00:00.000Z`);
  const { wages, gratuity } = rule.values;
  return { wages: day(await hrSettlementDueOn(db, at, wages.days, wages.counted)), gratuity: day(await hrSettlementDueOn(db, at, gratuity.days, gratuity.counted)), ruleId: rule.id };
}

/* ---------- All of it ---------- */

export async function gatherSettlement(db: Tx, run: { id: string; month: string }): Promise<MonthFacts> {
  const { month } = run;
  const row = await settlementOf(db, run.id);
  const { userId, lastDay } = row;
  const decisions = openDecisions(row);
  if (decisions === null) throw new MonthStop("Enter the decisions about this settlement first.");
  const exit = await loadExit(db, row.exitId);
  const stopped = exitStop(exit) ?? (day(exit!.lastWorkingDate!) === lastDay ? await paysTwice(db, row, await joinedOnOf(db, userId)) : "The last working day of the exit has changed. Throw this settlement away and start it again.");
  if (stopped !== null) throw new MonthStop(stopped);
  const person = await db.user.findUnique({ where: { id: userId }, select: { id: true, email: true, status: true } });
  // Only then is the last month cut at the last working day.
  if (person?.status !== "INACTIVE") throw new MonthStop("The account of this person is still open. It closes by itself the day after the last working day. Settle after that, or close it now.");

  const leavingDays = await daysToPay(db, await loadLegalRules(), lastDay);
  const paidIn = leavingDays.wages.slice(0, 7);
  const { book, setup, legal, paid } = await openBook(db, month, paidIn);
  if (setup.policy("WORKED_OUT_BY")!.by !== "OWN") throw new MonthStop("The set-up says that a provider works out this month. Only one of the two can pay a person.");
  const calendar = taxCalendar(legal, paid);
  const year = calendar.yearOf(month);
  const trial = !(await isSalaryApprovedByProfessional());
  const { report, register, snapshot, told } = await attended(db, month, person, lastDay);
  // The gratuity counts from the joining day of the attendance, which can be another one than the account has now.
  const again = told.ok ? await settledBefore(db, row, told.days.joinedOn) : null;
  if (again !== null) throw new MonthStop(again);

  const [users, pay, items, corrections, history, benefits, closings, previous, declared] = await Promise.all([
    loadUsers(db, [userId]),
    loadPayRecords(db, [userId], { liveKey: { not: null } }),
    loadItems(db, { userId, state: "ACTIVE", erasedAt: null }),
    openCorrections(db, month, userId),
    loadHistory(db, month, year, trial, { setup, userId, joined: new Map([[userId, told.ok ? told.days.joinedOn : null]]) }),
    benefitAmounts([userId], month),
    openClosings(db),
    previousOf(db, month),
    loadTaxRecords(db, { taxYear: year.name, userId })
  ]);
  // There is no later pay: loans and recoveries put off to a later month are due now. A payment planned for later stays for its month.
  const due = items.filter((i) => i.month <= month || i.kind === "LOAN" || i.kind === "RECOVERY");
  const records: Records = {
    month, setup, book, legal, report, users, benefits, history, calendar, paidIn,
    days: register.days,
    codes: new Map(),
    pay: groupBy(pay, (p) => p.userId),
    items: groupBy(due, (i) => i.userId),
    corrections: groupBy(corrections, (c) => c.userId),
    expenses: new Map(),
    tax: new Map(declared.map((d) => [d.userId, d]))
  };
  const usedBefore = (await Promise.all((await approvedSettlementsOf(db, userId)).filter((s) => s.id !== run.id).map((s) => taxFreeUsedBy(db, s.id)))).filter((u) => u !== null);
  const facts = withLeaving(factsOf(records, userId, { joinedOn: users.get(userId)?.joinedOn ?? null, lastWorkingDay: lastDay }, told, { leftOut: false, afterLeaving: false }), setup, decisions, usedBefore);
  if (facts.input !== null && decisions.leave.halfDays > 0) {
    const earlier = await leavePaidBefore(db, userId, run.id);
    if (earlier.length > 0) facts.about.leaveBefore = { now: decisions.leave.halfDays, earlier };
  }
  const own = closings.filter((c) => c.userId === userId);
  const checkers = declared.flatMap((d) => countedTax(d, taxRulesOf(legal, calendar.taxedIn(month)), true).hands);
  const people = [facts];
  return {
    month,
    paidIn,
    trial,
    snapshot,
    book,
    setup,
    people,
    writers: uniqueIds([...checkers, ...due.flatMap((i) => idList(i.writerIds)), ...corrections.flatMap((c) => c.hands), ...own.map((c) => c.byId), ...(row.decidedById === null ? [] : [row.decidedById])]),
    closings: own,
    previous,
    payDay: setup.policy("PAY_DAY")!,
    states: facts.input ? [facts.input.state.state] : [],
    leavingDays,
    basis: pack({ month, paidIn, taxYear: year, trial, engine: ENGINE_VERSION, snapshot, setup: setup.ids(), legal: markOfRules(legal), previous: previous && [previous.id, previous.fingerprint], closings: own.map((c) => c.id), exit: [exit!.id, lastDay], leavingDays, decisions, people })
  };
}
