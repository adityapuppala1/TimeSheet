/** Pure, but for the seal: one person's result, what is unusual about it, and the totals of a run. */
import { HR_SALARY_TAX_REGIME_LABELS, type HrSalaryFlag, type HrSalaryLine, type HrSalaryResultState, type HrSalaryResultView, type HrSalaryTotals, type HrSalaryWageClass } from "@timesheet/shared";
import { openHrText, sealHrText } from "../hr-support/seal.js";
import { ABOVE_LIMIT_REMARK, calculateMonth, finalSettlement, firstDay, TAX_NO_LATER_REMARK, lastDay, PayrollStop, yearOfMonth, type AmountLine, type MonthInput, type MonthResult, type Paise } from "../salary-tax/engine/index.js";
import { payrollMonthLabel } from "../payroll-month-guard.service.js";
import { amountText, dayInWords, markOf, monthShift, pack, unpack } from "./core.js";
import type { MonthFacts, PersonFacts, ResultSums } from "./gather.js";
import { datesInWords, daysInWords, lineLabel, shownLine } from "./words.js";

export interface WorkedOut {
  userId: string;
  state: HrSalaryResultState;
  code: string | null;
  reason: string | null;
  input: MonthInput | null;
  result: MonthResult | null;
  sums: ResultSums | null;
  uses: PersonFacts["uses"];
}
export interface Before {
  sums: ResultSums | null;
  ruleIds: ReadonlySet<string>;
}

/* ---------- Unusual changes ---------- */

const unpaidOf = (input: MonthInput): string => String(input.unpaid.reduce((t, u) => t + (u.part === "FULL" ? 1 : 0.5), 0));
const lineSum = (lines: readonly AmountLine[], start: string): Paise => lines.filter((l) => l.code.startsWith(start)).reduce((t, l) => t + l.amount, 0n);

const since = (p: PersonFacts) => (p.about.payFrom === null ? "" : ` on ${dayInWords(p.about.payFrom)}`);
/** Reasons the records give for another net pay than last month. No amount: a list of names and reasons is enough to look closer. */
function changeReasons(p: PersonFacts, input: MonthInput, result: MonthResult, before: ResultSums): string[] {
  const has = (yes: boolean, text: string) => (yes ? [text] : []);
  return [
    ...has(p.about.pay.join() !== before.pay.join(), `The agreed pay changed${since(p)}.`),
    ...has(unpaidOf(input) !== before.unpaidDays, `Unpaid days: ${unpaidOf(input)}, last month ${before.unpaidDays}.`),
    ...has(input.oneOffs.length > 0, `Paid once: ${input.oneOffs.map((o) => o.label).join(", ")}.`),
    ...has(input.corrections.length > 0, `Correction for ${input.corrections.map((c) => payrollMonthLabel(c.forMonth)).join(", ")}.`),
    ...has(input.expenses.length > 0, "Expenses are repaid."),
    ...has(result.returnedTotal > 0n, "Contributions that the authority has returned are paid."),
    ...has(lineSum(result.deductions, "LOAN:") + lineSum(result.deductions, "RECOVERY:") + lineSum(result.deductions, "OWED_BACK:") + lineSum(result.deductions, "OVERPAID_") > 0n, "A loan or recovery is taken."),
    ...has(input.lastWorkingDay !== null && input.lastWorkingDay < lastDay(input.month), `The last working day is ${dayInWords(input.lastWorkingDay ?? "")}.`)
  ];
}

type Flags = ResultSums["flags"];
function firstPay(p: PersonFacts, month: string, year: string, anyBefore: boolean): Flags {
  const { joinedOn } = p.about;
  const reasons = joinedOn !== null && joinedOn.slice(0, 7) >= monthShift(month, -1) ? [`Joined on ${dayInWords(joinedOn)}.`] : [];
  if (!anyBefore || p.about.opening) reasons.push("The first month that is worked out here.");
  return [{ flag: "FIRST_PAY", reasons }, ...noEarlierPay(p, year)];
}
function noEarlierPay(p: PersonFacts, year: string): Flags {
  const { joinedOn } = p.about;
  if (joinedOn === null || joinedOn.slice(0, 7) <= year || p.about.opening || p.about.earlierEmployer) return [];
  return [{ flag: "NO_EARLIER_PAY", reasons: [`Joined on ${dayInWords(joinedOn)}, during the tax year. Ask for the pay and the tax of an earlier employer: without them the tax can come out too low.`] }];
}
/** Another number or another IFSC. A last result from before the IFSC was kept says nothing about it. */
const isOtherAccount = (p: PersonFacts, bank: string | null, ifsc: string | null | undefined): boolean => p.about.bank !== bank || (ifsc !== undefined && p.about.ifsc !== ifsc);
/** Against the month before. */
function changesSince(p: PersonFacts, input: MonthInput, result: MonthResult, last: ResultSums, lastRules: ReadonlySet<string>, changePercent: number): Flags {
  const flags: Flags = [];
  const gap = result.netPay - last.net;
  const size = gap < 0n ? -gap : gap;
  if (size * 100n > last.net * BigInt(changePercent)) flags.push({ flag: gap > 0n ? "NET_UP" : "NET_DOWN", reasons: changeReasons(p, input, result, last) });
  if (isOtherAccount(p, last.bank, last.ifsc)) flags.push({ flag: "NEW_BANK", reasons: [] });
  if (p.about.pay.join() !== last.pay.join()) flags.push({ flag: "PAY_CHANGED", reasons: [`The agreed pay changed${since(p)}.`] });
  if (result.ruleIds.some((id) => !lastRules.has(id))) flags.push({ flag: "RULE_CHANGED", reasons: ["A rule that was not used last month. The result names it."] });
  return flags;
}
/** Somebody who left in an earlier month: nothing is compared, but everything that stays open is named. */
function leaverFlags(p: PersonFacts, result: MonthResult): Flags {
  const rest = result.owed > 0n || result.carriedForward.length > 0 || result.loans.some((l) => l.outstanding > 0n);
  return [...(p.about.bank === null || isOtherAccount(p, p.about.lastBank, p.about.lastIfsc) ? [{ flag: "NEW_BANK", reasons: [] }] : []), ...(rest ? [{ flag: "LEAVER_REST", reasons: [] }] : [])];
}
function usualFlags(p: PersonFacts, input: MonthInput, result: MonthResult, before: Before | null, anyBefore: boolean, changePercent: number): Flags {
  if (input.afterLeaving) return leaverFlags(p, result);
  // Whoever joined again in this month was paid for another employment before it.
  return before?.sums && input.joinedOn < firstDay(input.month) ? changesSince(p, input, result, before.sums, before.ruleIds, changePercent) : firstPay(p, input.month, result.taxYear, anyBefore);
}
/**
 * Of a final settlement. It is no usual month, so nothing is compared with the one before. The wages are taxed by the approved rule for the
 * month they are due in. Gratuity that is due in another tax year than that is for a professional: the figures are not changed for it, and
 * somebody has to write down what the professional said.
 */
function settlementFlags(p: PersonFacts, result: MonthResult, gratuity: Paise, due: NonNullable<MonthFacts["leavingDays"]>): Flags {
  const other = gratuity > 0n && yearOfMonth(due.gratuity.slice(0, 7)) !== result.taxYear;
  return [...leaverFlags(p, result), ...noEarlierPay(p, result.taxYear), ...(other ? [{ flag: "OTHER_TAX_YEAR", reasons: [] }] : [])];
}
function zeroReasons(input: MonthInput, result: MonthResult): string[] {
  if (input.afterLeaving) return [`Left on ${dayInWords(input.lastWorkingDay!)}.`];
  return result.gross === 0n && input.unpaid.length > 0 ? [`Unpaid days: ${unpaidOf(input)}.`] : [];
}
/** Whoever leaves is often paid at once. In March that can be another tax year than the one of the run. A settlement knows its day. */
function paidEarlier(p: PersonFacts, input: MonthInput, result: MonthResult): string[] {
  if (p.leaving || input.paidIn === undefined || result.taxYear <= input.month) return [];
  return [`The tax follows the payment in ${payrollMonthLabel(input.paidIn)}. If this person is paid before that month, the tax belongs to the tax year before: leave the person out and let a payroll professional work it out.`];
}
function paidAgainText({ settledTo, unpaid }: NonNullable<PersonFacts["about"]["paidAgain"]>): string {
  const gap = unpaid === null ? [] : [`No run or settlement has paid the days from ${dayInWords(unpaid.from)} to ${dayInWords(unpaid.to)}`];
  return [`Settled up to ${dayInWords(settledTo)}`, ...gap].join(". ");
}
const leaveDays = (halves: number): string => `${halves / 2} ${halves === 2 ? "day" : "days"}`;
const leaveText = ({ now, earlier }: NonNullable<PersonFacts["about"]["leaveBefore"]>): string =>
  [...earlier.map((e) => `The settlement up to ${dayInWords(e.lastDay)} paid ${e.halfDays === null ? "unused leave, or none: how much isn't kept any more" : leaveDays(e.halfDays)}`), `This one pays ${leaveDays(now)}`].join(". ");
/** What has to do with a final settlement, another one or none. The program knows no reason for any of them, so each needs a note. */
function settledFlags({ unsettled, exitId, noExit, paidByHand, paidAgain, leaveBefore, notSettledBefore }: PersonFacts["about"]): Flags {
  const without = noExit ? { detail: `There is no accepted exit with the last working day ${dayInWords(unsettled!)}` } : {};
  return [
    ...(unsettled ? [{ flag: "NOT_SETTLED", reasons: [], exitId: exitId ?? null, ...without }] : []),
    ...(paidByHand ? [{ flag: "SETTLED_BY_HAND", reasons: [], detail: `Recorded as paid on ${dayInWords(paidByHand.paidOn)}, for work up to ${dayInWords(paidByHand.lastDay)}` }] : []),
    ...(notSettledBefore ? [{ flag: "EARLIER_NOT_SETTLED", reasons: [], exitId: notSettledBefore.exitId, detail: `Neither settled here nor recorded as paid: the employment up to ${notSettledBefore.lastDays.map(dayInWords).join(", and the one up to ")}` }] : []),
    ...(paidAgain ? [{ flag: "PAID_AFTER_SETTLEMENT", reasons: [], detail: paidAgainText(paidAgain) }] : []),
    ...(leaveBefore ? [{ flag: "LEAVE_PAID_BEFORE", reasons: [], detail: leaveText(leaveBefore) }] : [])
  ];
}
/** `usual`: how it compares with what came before. Here comes what is worth a look in any month. */
function flagsOf(p: PersonFacts, input: MonthInput, result: MonthResult, usual: Flags): Flags {
  const flags = [...usual];
  const add = (flag: HrSalaryFlag, reasons: string[]) => {
    flags.push({ flag, reasons });
  };
  if (input.lastWorkingDay !== null && input.lastWorkingDay <= lastDay(input.month)) add("LAST_PAY", [`The last working day is ${dayInWords(input.lastWorkingDay)}.`, ...paidEarlier(p, input, result)]);
  flags.push(...settledFlags(p.about));
  if (result.netPay === 0n) add("ZERO_PAY", zeroReasons(input, result));
  if (result.remarks.includes(ABOVE_LIMIT_REMARK)) add("ABOVE_LIMIT", []);
  if (result.owed > 0n) add("OWED", [`${result.owedReason ?? ""} The rest is taken back from the next pay, as a recovery.`.trim()]);
  if (p.about.claimsHeld && !p.about.changeWaits) add("CLAIMS_WAIT", ["Something the person declared is not accepted yet, so it doesn't count in this month."]);
  if (p.about.changeWaits) add("CLAIMS_WAIT", ["The person asked to take out or change an earlier employer that HR has checked. The checked figures count until HR has decided about that."]);
  if (p.about.claimsUnchecked) add("CLAIMS_UNCHECKED", ["The person declared tax claims or an earlier employer. They count in this month, and nobody has checked them yet."]);
  if (result.taxNotTaken > 0n) add("TAX_LEFT", result.remarks.includes(TAX_NO_LATER_REMARK) ? [] : ["Later months of the tax year catch up."]);
  if (result.tooHigh.length > 0) add("TOO_HIGH", [`For ${[...new Set(input.corrections.filter((c) => [...c.deductions, ...c.employerCosts].some((l) => l.amount < 0n)).map((c) => payrollMonthLabel(c.forMonth)))].join(", ")}. It must be put right with the authority; nothing is paid back before it is recorded that the authority returned it.`]);
  return flags;
}

/* ---------- One result ---------- */

interface Figures {
  input: MonthInput;
  result: MonthResult;
  parts?: NonNullable<ResultSums["parts"]>;
}
/** A final settlement is its last month with the payments on leaving in it, and shows how both were found. */
function figuresFor(facts: MonthFacts, p: PersonFacts, lastMonth: MonthInput): Figures {
  if (!p.leaving) return { input: lastMonth, result: calculateMonth(facts.book, lastMonth) };
  const { total, input, dueWithWages, explanation } = finalSettlement(facts.book, { ...p.leaving, lastMonth });
  // The wages of a whole month are found in both.
  const how = explanation.filter((e) => e.code !== "WAGES_WHOLE_MONTH");
  const ruleIds = [...new Set([...total.ruleIds, ...how.flatMap((e) => e.ruleIds), facts.leavingDays!.ruleId])];
  return { input, result: { ...total, explanation: [...how, ...total.explanation], ruleIds }, parts: { wages: dueWithWages, gratuity: total.netPay - dueWithWages } };
}

export function workOut(facts: MonthFacts, p: PersonFacts, before: Before | null, anyBefore: boolean): WorkedOut {
  const { userId, uses } = p;
  const none = { userId, input: null, result: null, sums: null, uses };
  if (p.refusal) return { ...none, state: "REFUSED", code: p.refusal.code, reason: p.refusal.text };
  if (p.input === null) return { ...none, state: "LEFT_OUT", code: null, reason: null };
  try {
    const { input, result, parts } = figuresFor(facts, p, p.input);
    const usual = parts ? settlementFlags(p, result, parts.gratuity, facts.leavingDays!) : usualFlags(p, input, result, before, anyBefore, facts.setup.policy("RUN_CHECKS")!.changePercent);
    const taken = (code: string) => result.deductions.filter((d) => d.code === code || d.code.startsWith(`${code}_2`)).reduce((t, d) => t + d.amount, 0n);
    const sums: ResultSums = {
      gross: result.gross,
      deductions: result.deductionsTotal,
      net: result.netPay,
      taxable: result.taxable,
      professionalTax: taken("PROFESSIONAL_TAX"),
      taxDeducted: taken("INCOME_TAX"),
      taxYear: result.taxYear,
      // Also in a month without wages: the cover goes on.
      insured: result.explanation.some((e) => e.code === "ESI_EMPLOYER"),
      bank: p.about.bank,
      ifsc: p.about.ifsc,
      pay: p.about.pay,
      unpaidDays: unpaidOf(input),
      flags: flagsOf(p, input, result, usual),
      ...(parts ? { parts } : {})
    };
    return { userId, state: "OK", code: null, reason: null, input, result, sums, uses };
  } catch (error) {
    if (error instanceof PayrollStop) return { ...none, state: "REFUSED", code: error.code, reason: error.message };
    throw error;
  }
}

export interface StoredResult {
  input: MonthInput;
  result: MonthResult;
  uses: PersonFacts["uses"];
}
const RESULT = "HrSalaryResult";
/** The mark covers the very text that is sealed, so whatever is opened later is what was approved. */
export function sealResult(id: string, salt: string, w: WorkedOut) {
  const input = pack({ input: w.input, uses: w.uses });
  const result = w.result === null ? null : pack(w.result);
  const sums = w.sums === null ? null : pack(w.sums);
  return {
    mac: markOf(salt, [w.userId, w.state, w.code, w.reason, input, result, sums]),
    refusalEnc: w.reason === null ? null : sealHrText(RESULT, id, "refusal", w.reason),
    inputEnc: sealHrText(RESULT, id, "input", input),
    resultEnc: result === null ? null : sealHrText(RESULT, id, "result", result),
    sumsEnc: sums === null ? null : sealHrText(RESULT, id, "sums", sums)
  };
}
interface SealedRow {
  id: string;
  userId: string;
  state: string;
  mac: string;
  refusalCode: string | null;
  refusalEnc: string | null;
  inputEnc: string | null;
  resultEnc: string | null;
  sumsEnc: string | null;
}
/** As it is shown: with the days in words. */
export const openRefusal = (row: { id: string; refusalEnc?: string | null }): string => datesInWords(openHrText(RESULT, row.id, "refusal", row.refusalEnc ?? null) ?? "");
/** null when what is stored is not what was worked out. */
export function openChecked(row: SealedRow, salt: string): { uses: PersonFacts["uses"]; input: MonthInput | null; result: MonthResult | null; sums: ResultSums | null } | null {
  const [input, result, sums, refusal] = (["input", "result", "sums", "refusal"] as const).map((f) => openHrText(RESULT, row.id, f, row[`${f}Enc`]));
  if (input === null || markOf(salt, [row.userId, row.state, row.refusalCode, refusal, input, result, sums]) !== row.mac) return null;
  return { ...unpack<{ input: MonthInput | null; uses: PersonFacts["uses"] }>(input), result: result === null ? null : unpack<MonthResult>(result), sums: sums === null ? null : unpack<ResultSums>(sums) };
}
export function openStored(row: Pick<SealedRow, "id" | "inputEnc" | "resultEnc">): StoredResult | null {
  const input = openHrText(RESULT, row.id, "input", row.inputEnc);
  const result = openHrText(RESULT, row.id, "result", row.resultEnc);
  return input === null || result === null ? null : { ...unpack<{ input: MonthInput; uses: PersonFacts["uses"] }>(input), result: unpack<MonthResult>(result) };
}

/**
 * Somebody who left in an earlier month still gets a result while something of theirs is open. When every figure of it is
 * zero, there is nothing a payslip could say: they were not employed. Corrected contributions alone are something it has to say.
 */
export const hasPayslip = ({ input, result }: Pick<StoredResult, "input" | "result">): boolean => !input.afterLeaving || input.corrections.length > 0 || result.tooHigh.length > 0 || [result.gross, result.expensesTotal, result.returnedTotal, result.netPay, result.deductionsTotal, result.owed, result.employerCostsTotal].some((amount) => amount !== 0n);

/* ---------- For the person themself ---------- */

export const OWN_STATED = "As the company's set-up says. Ask HR if you want to know why.";
const NOT_A_MEMBER = "Not a member: the wages are above the ceiling.";
/**
 * The steps that quote what somebody typed in the set-up about a person: why no provident fund, why no professional tax, why no welfare
 * fund. Whoever they are about reads neutral words instead. It is done when the view is made, so it holds for results from before too.
 */
export function ownFigures(figures: NonNullable<HrSalaryResultView["figures"]>): NonNullable<HrSalaryResultView["figures"]> {
  const neutral = ({ code, how }: { code: string; how: string }): string => {
    if (code === "PF_NONE" && how !== NOT_A_MEMBER) return `Not a member. ${OWN_STATED}`;
    return (code === "PROFESSIONAL_TAX" || code === "WELFARE_FUND_EMPLOYEE") && how.startsWith("Exempt:") ? `Exempt. ${OWN_STATED}` : how;
  };
  return { ...figures, explanation: figures.explanation.map((e) => ({ ...e, how: neutral(e) })) };
}

/* ---------- Totals ---------- */

/** Codes that belong to one person or claim are added up under one name. */
const TOTAL_NAMES: ReadonlyArray<[start: string, code: string, label: string]> = [
  ["PAY:", "PAY", "Agreed pay"],
  ["ONCE:", "ONCE", "Paid once"],
  ["BENEFIT_ALLOWANCE:", "BENEFIT_ALLOWANCE", "Benefit allowances"],
  ["ARREARS_", "ARREARS", "Corrections of earlier months"],
  ["EXPENSE:", "EXPENSES", "Repaid expenses"],
  ["RETURN:", "RETURNED", "Contributions returned by the authority"],
  ["RECOVERY:", "RECOVERIES", "Recoveries"],
  ["OWED_BACK:", "OWED_BACK", "Owed before, taken back"],
  ["BENEFIT_SHARE:", "BENEFIT_SHARES", "Shares of benefits"],
  ["OVERPAID_", "OVERPAID", "Paid too much before"],
  ["LOAN:", "LOANS", "Loans"]
];
export class Totals {
  private readonly sums = { gross: 0n, expenses: 0n, returned: 0n, deductions: 0n, netPay: 0n, employerCosts: 0n, owed: 0n };
  private readonly codes = new Map<string, { label: string; amount: Paise }>();
  add(r: MonthResult): void {
    this.sums.gross += r.gross;
    this.sums.expenses += r.expensesTotal;
    this.sums.returned += r.returnedTotal;
    this.sums.deductions += r.deductionsTotal;
    this.sums.netPay += r.netPay;
    this.sums.employerCosts += r.employerCostsTotal;
    this.sums.owed += r.owed;
    for (const line of [...r.earnings, ...r.expenses, ...r.returned, ...r.deductions]) this.line(line, "");
    for (const line of r.employerCosts) this.line(line, ", employer");
  }
  private line({ code, label, amount }: AmountLine, who: string): void {
    const group = TOTAL_NAMES.find(([start]) => code.startsWith(start));
    const key = group ? group[1] : code;
    const now = this.codes.get(key) ?? { label: group ? group[2] : `${label}${who}`, amount: 0n };
    this.codes.set(key, { ...now, amount: now.amount + amount });
  }
  view(): HrSalaryTotals {
    const text = Object.fromEntries(Object.entries(this.sums).map(([k, v]) => [k, amountText(v)])) as unknown as Omit<HrSalaryTotals, "byCode">;
    return { ...text, byCode: [...this.codes].map(([code, c]) => ({ code, label: c.label, amount: amountText(c.amount) })) };
  }
}

/* ---------- For the screens ---------- */

const withClass = (all: readonly HrSalaryLine[], classes: ReadonlyMap<string, HrSalaryWageClass>): HrSalaryLine[] =>
  all.map((l) => {
    const wageClass = classes.get(l.code);
    return wageClass === undefined ? l : { ...l, wageClass };
  });
const lines = (all: readonly AmountLine[]): HrSalaryLine[] => all.map(shownLine);
/** What the tax rests on. The sums below it name every claim with its amount. */
function taxBasisOf({ regime, claims, houseLoss, previousEmployer }: MonthInput["tax"]): string {
  const declared = claims.length > 0 || houseLoss > 0n ? "with the claims in the sums below" : "without any claims";
  return `${HR_SALARY_TAX_REGIME_LABELS[regime]}, ${declared}.${previousEmployer.taxable > 0n ? " An earlier employer of this tax year is part of it." : ""}`;
}
/** The class each line of pay was worked out with, by its code. Arrears of an earlier month have none of their own. */
const classesOf = (input: MonthInput) => new Map([...input.pay.flatMap((p) => p.components), ...input.oneOffs].map((l) => [l.code, l.wageClass as HrSalaryWageClass]));
export const figuresOf = ({ input, result: r }: Pick<StoredResult, "input" | "result">): NonNullable<HrSalaryResultView["figures"]> => ({
  earnings: withClass(lines(r.earnings), classesOf(input)),
  expenses: lines(r.expenses),
  returned: lines(r.returned),
  deductions: lines(r.deductions),
  employerCosts: lines(r.employerCosts),
  gross: amountText(r.gross),
  expensesTotal: amountText(r.expensesTotal),
  returnedTotal: amountText(r.returnedTotal),
  deductionsTotal: amountText(r.deductionsTotal),
  rounding: amountText(r.rounding),
  netPay: amountText(r.netPay),
  owed: amountText(r.owed),
  owedReason: r.owedReason,
  taxNotTaken: amountText(r.taxNotTaken),
  tooHigh: lines(r.tooHigh),
  employerCostsTotal: amountText(r.employerCostsTotal),
  taxBasis: taxBasisOf(input.tax),
  remarks: r.remarks,
  explanation: r.explanation.map((e) => ({ code: e.code, label: lineLabel(e.code, e.label), how: daysInWords(e.how), amount: amountText(e.amount), ruleIds: e.ruleIds }))
});
