/**
 * One person's pay for one month. Pure: everything comes in as an argument and the same input gives the same result.
 *
 * Order: earnings by day, one-off payments, corrections of earlier months; wages; PF, ESI, professional tax, welfare fund, income tax;
 * then recoveries and loans within the limit for deductions; then the net pay. The sums always add up:
 *
 *   gross + repaid expenses + returned contributions - deductions + rounding = net pay - owed by the person
 *
 * Income tax takes at most what the other required deductions leave of the pay; the rest waits for later months. Nothing is ever taken from
 * repaid expenses, nor from own contributions of the person that an authority has returned: neither is pay. `owed` is above zero only when the other required deductions are more than the pay, and then `owedReason` says so: such a
 * person can owe an amount and still get their expenses.
 */
import { firstDay, lastDay, monthDays, monthsLeftInTaxYear, nextMonth, partsOf, type Day, type Month } from "./dates.js";
import type { DayWeights } from "./day-shares.js";
import { PayrollStop, requireInput } from "./errors.js";
import { Explanation, type ExplainedLine } from "./explain.js";
import { taxForMonth, taxForYear, type TaxClaim, type TaxRegime, type YearTax } from "./income-tax.js";
import { add, atLeastZero, fraction, least, multiply, percent, round, showRupees, sum, ZERO, type Fraction, type Paise } from "./money.js";
import { employerContribution, NO_FUND_WAGES, providentFund, type EmployerDays, type ProvidentFundFacts, type ProvidentFundWages } from "./provident-fund.js";
import { recover, type Loan, type Recovered, type Recovery } from "./recoveries.js";
import type { RuleBook } from "./rule-book.js";
import { stateInsurance, type StateInsuranceFacts } from "./state-insurance.js";
import { professionalTax, professionalTaxAhead, welfareFund, type StateFacts } from "./state-levies.js";
import { taxedIn, taxYearOf, taxYearSpan } from "./tax-year.js";
import { WAGE_CLASSES, wagesOf, type WageClass, type WagePart } from "./wages.js";

/** Raise it when a change of the program can change a figure. It is stored with every result. */
export const ENGINE_VERSION = 7;
/** What every screen, payslip and file must show until a professional has approved the rules and the examples. */
export const NOT_CHECKED = "Not checked by a payroll professional.";
export const ABOVE_LIMIT_REMARK = "The deductions required by law are above the limit for deductions. A payroll professional must decide.";

export interface PayPart {
  code: string;
  label: string;
  wageClass: WageClass;
  taxable: boolean;
  /** Counts as salary for professional tax. */
  professionalTax: boolean;
}
export interface PayComponent extends PayPart {
  /** For a whole month. */
  monthly: Paise;
}
export interface OneOff extends PayPart {
  amount: Paise;
}
export interface AmountLine {
  code: string;
  label: string;
  amount: Paise;
}

/** The difference an earlier month makes, worked out again with ITS rules (corrections.ts). */
export interface Correction {
  forMonth: Month;
  reason: string;
  earnings: Paise;
  taxable: Paise;
  deductions: AmountLine[];
  employerCosts: AmountLine[];
  /** Contributions that lay too high since an earlier correction and are right now, as amounts above zero: nothing is made or taken for them. */
  usedUp?: AmountLine[];
  /** Earnings less deductions. Below zero: the person was paid too much. */
  net: Paise;
}

export interface TaxFacts {
  regime: TaxRegime;
  age: number;
  resident: boolean;
  /** Without a PAN another rate applies. It is not supported and stops the calculation. */
  hasPan: boolean;
  claims: TaxClaim[];
  otherIncome: Paise;
  houseLoss: Paise;
  otherTaxDeducted: Paise;
  /** This tax year, before this month, with this employer. */
  earlier: { taxable: Paise; professionalTax: Paise; taxDeducted: Paise };
  previousEmployer: { taxable: Paise; professionalTax: Paise; taxDeducted: Paise };
}

export interface MonthInput {
  month: Month;
  /** The month in which it is paid. Without it: in the month itself. */
  paidIn?: Month;
  /** The last month of its tax year, when the caller knows how that year's March is paid. Without it: March is paid as this month is. */
  yearEnd?: Month;
  joinedOn: Day;
  /** null: stays. */
  lastWorkingDay: Day | null;
  /** The pay in force, each from its first day. */
  pay: Array<{ from: Day; components: PayComponent[] }>;
  /** Days without pay. Two halves of one day are listed as two entries. */
  unpaid: Array<{ day: Day; part: "FULL" | "HALF" }>;
  oneOffs: OneOff[];
  /** Approved expenses. Not pay: no contribution, no tax. */
  expenses: AmountLine[];
  /** Own contributions of the person that an authority has given back. Not pay either: they were taken from pay that was counted then. */
  returned?: AmountLine[];
  corrections: Correction[];
  recoveries: Recovery[];
  loans: Loan[];
  /** On leaving: loans are due as a whole. */
  settleLoans: boolean;
  /** The person left in an EARLIER month: only corrections, payments made once, recoveries, loans, income tax and expenses. */
  afterLeaving?: boolean;
  providentFund: ProvidentFundFacts;
  stateInsurance: StateInsuranceFacts;
  state: StateFacts;
  tax: TaxFacts;
}

export interface MonthResult {
  month: Month;
  engineVersion: number;
  /** true: example rules. Never pay it. */
  example: boolean;
  notice: typeof NOT_CHECKED;
  earnings: AmountLine[];
  expenses: AmountLine[];
  returned: AmountLine[];
  deductions: AmountLine[];
  employerCosts: AmountLine[];
  gross: Paise;
  expensesTotal: Paise;
  returnedTotal: Paise;
  deductionsTotal: Paise;
  /** What the approved rounding of the net pay adds or takes away. */
  rounding: Paise;
  netPay: Paise;
  owed: Paise;
  owedReason: string | null;
  employerCostsTotal: Paise;
  /** Income tax that is due but didn't fit in the pay. Later months of the tax year catch up. */
  taxNotTaken: Paise;
  /** Contributions of earlier months that were too high, by month. For a person to put right with the authority: nothing is paid back here. */
  tooHigh: AmountLine[];
  taxable: Paise;
  /** The tax year it counts in, by its first month. */
  taxYear: Month;
  wages: { socialSecurity: Paise; payment: Paise; wholeMonth: Paise };
  /** What the provident fund, pension and insurance were worked out on. Results from before it was kept have none, and get none. */
  fundWages?: ProvidentFundWages;
  yearTax: YearTax;
  carriedForward: Recovery[];
  loans: Recovered["loans"];
  /** What a person should look at. */
  remarks: string[];
  explanation: ExplainedLine[];
  ruleIds: string[];
}

const HALF = fraction(1n, 2n);
const ONE = fraction(1n);

/** The paid part (0, a half or 1) of every calendar day of the month. */
function paidDays(input: MonthInput): Map<Day, Fraction> {
  const days = new Map<Day, Fraction>();
  for (const day of monthDays(input.month)) days.set(day, day >= input.joinedOn && (input.lastWorkingDay === null || day <= input.lastWorkingDay) ? ONE : ZERO);
  for (const { day, part } of input.unpaid) {
    const left = days.get(day);
    requireInput(left !== undefined, "An unpaid day lies outside the month.");
    const off = part === "FULL" ? ONE : HALF;
    requireInput(left.n * off.d >= off.n * left.d, "A day is unpaid more than once, or the person was not employed on it.");
    days.set(day, fraction(left.n * off.d - off.n * left.d, left.d * off.d));
  }
  return days;
}

const known = (c: PayPart) => c.code.trim() !== "" && (WAGE_CLASSES as readonly string[]).includes(c.wageClass);

function checkInput(input: MonthInput): void {
  const [first, last] = [firstDay(input.month), lastDay(input.month)];
  for (const day of [input.joinedOn, input.lastWorkingDay ?? last, ...input.pay.map((p) => p.from)]) partsOf(day);
  if (input.afterLeaving) requireInput(input.lastWorkingDay !== null && input.lastWorkingDay < first && input.joinedOn <= input.lastWorkingDay && input.unpaid.length === 0, "Only somebody who left in an earlier month is paid without days of the month.");
  else requireInput(input.joinedOn <= last && (input.lastWorkingDay === null || (input.lastWorkingDay >= first && input.lastWorkingDay >= input.joinedOn)), "The person was not employed in this month.");
  const pays = input.afterLeaving ? "A person who has left has no pay of the month." : "The pay must be listed from the oldest to the newest, with its parts.";
  requireInput(input.pay.length > 0 !== Boolean(input.afterLeaving) && input.pay.every((p, i) => p.components.length > 0 && (i === 0 || p.from > input.pay[i - 1].from)), pays);
  if (!input.afterLeaving) requireInput(input.pay[0].from <= (input.joinedOn > first ? input.joinedOn : first), "There is no pay for the first days of the month.");
  const parts = [...input.pay.flatMap((p) => p.components), ...input.oneOffs];
  requireInput(parts.every(known), "A part of the pay has no code or an unknown class.");
  requireInput(input.pay.every((p) => new Set(p.components.map((c) => c.code)).size === p.components.length), "A part of the pay is listed twice.");
  if (parts.some((p) => p.wageClass === "IN_KIND")) throw new PayrollStop("NEEDS_DECISION", "Pay in kind is not supported: a payroll professional must first decide how it counts. It is never paid out as money.");
  const amounts = [...input.pay.flatMap((p) => p.components.map((c) => c.monthly)), ...input.oneOffs.map((o) => o.amount), ...input.expenses.map((e) => e.amount), ...(input.returned ?? []).map((e) => e.amount)];
  requireInput(amounts.every((a) => typeof a === "bigint" && a >= 0n), "An amount is missing or below zero.");
  requireInput(input.corrections.every((c) => c.forMonth < input.month && c.reason.trim() !== "" && c.net === c.earnings - sum(c.deductions.map((d) => d.amount))), "A correction must be for an earlier month, give a reason and add up.");
  if (!input.tax.hasPan) throw new PayrollStop("NEEDS_DECISION", "There is no PAN. Tax without a PAN is not supported.");
}

interface Earned {
  lines: OneOff[];
  weights: DayWeights;
  /** The pay in force on the person's first and last day in the month. */
  firstPay: PayComponent[];
  wholeMonth: PayComponent[];
}

/** Each part of the pay by calendar days: monthly amount x paid days / days of the month, over every pay in force. */
function earn(book: RuleBook, input: MonthInput, explain: Explanation): Earned {
  const policy = book.one("PAY_POLICY", "COMPANY", firstDay(input.month), lastDay(input.month));
  const days = monthDays(input.month);
  const paid = paidDays(input);
  const inForce = (day: Day) => [...input.pay].reverse().find((p) => p.from <= day);
  const weights = new Map<Day, Fraction>();
  const parts = new Map<string, { part: PayComponent; amount: Fraction; how: string[] }>();
  for (const day of days) {
    const pay = inForce(day);
    weights.set(day, pay ? multiply(fraction(sum(pay.components.map((c) => c.monthly))), paid.get(day) ?? ZERO) : ZERO);
  }
  for (const pay of input.pay) {
    const share = days.filter((d) => inForce(d) === pay).reduce((total, d) => add(total, paid.get(d) ?? ZERO), ZERO);
    if (pay.from > lastDay(input.month) || !days.some((d) => inForce(d) === pay)) continue;
    const shown = share.d === 1n ? share.n.toString() : `${share.n / share.d}.5`;
    for (const c of pay.components) {
      const before = parts.get(c.code) ?? { part: c, amount: ZERO, how: [] };
      requireInput(before.part.wageClass === c.wageClass && before.part.taxable === c.taxable && before.part.professionalTax === c.professionalTax, "A part of the pay changes its class inside the month.");
      before.how.push(`${showRupees(c.monthly)} x ${shown} / ${days.length} days`);
      parts.set(c.code, { part: c, amount: add(before.amount, multiply(fraction(c.monthly), multiply(share, fraction(1n, BigInt(days.length))))), how: before.how });
    }
  }
  const lines = [...parts.values()].map(({ part, amount, how }) => {
    const { code, label, wageClass, taxable, professionalTax: levied } = part;
    return { code, label, wageClass, taxable, professionalTax: levied, amount: explain.add(part.code, part.label, how.join(" + "), round(amount, policy.values.earningRounding), [policy]) };
  });
  const last = input.lastWorkingDay !== null && input.lastWorkingDay < lastDay(input.month) ? input.lastWorkingDay : lastDay(input.month);
  const start = input.joinedOn > firstDay(input.month) ? input.joinedOn : firstDay(input.month);
  return { lines, weights, firstPay: inForce(start)?.components ?? [], wholeMonth: inForce(last)?.components ?? [] };
}
const NO_MONTH: Earned = { lines: [], weights: new Map(), firstPay: [], wholeMonth: [] };

/** Only when the wage rule counts the employer's PF contribution among the excluded payments. */
function employerPfIn(book: RuleBook, month: Month, parts: readonly WagePart[], pf: EmployerDays): Paise | undefined {
  const rule = book.one("WAGE_DEFINITION", "IN", firstDay(month), lastDay(month));
  return rule.values.employerPfCounts ? employerContribution({ book, month, ...pf }, (employerPf) => wagesOf({ parts, purpose: "SOCIAL_SECURITY", rule, employerPf })) : undefined;
}
/** Monthly wages without absence, in the sense of social security, of the pay in force on a day. */
export function wholeMonthWages(book: RuleBook, month: Month, components: readonly PayComponent[], pf: ProvidentFundFacts, explain?: Explanation): Paise {
  const rule = book.one("WAGE_DEFINITION", "IN", firstDay(month), lastDay(month));
  const parts = components.map((c) => ({ wageClass: c.wageClass, amount: c.monthly }));
  // As a member on every day of the month, each day with the rule that holds on it.
  const facts = pf.memberFrom !== null && pf.memberFrom <= lastDay(month) ? { ...pf, memberFrom: firstDay(month), pensionFrom: null } : { ...pf, memberFrom: null };
  const whole: EmployerDays = { facts, weights: new Map(), joinedOn: firstDay(month), lastWorkingDay: null };
  return wagesOf(
    { parts, purpose: "SOCIAL_SECURITY", rule, employerPf: employerPfIn(book, month, parts, whole) },
    explain && { to: explain, code: "WAGES_WHOLE_MONTH", label: "Wages for a whole month" }
  );
}

function incomeTax(book: RuleBook, input: MonthInput, now: { taxable: Paise; wholeMonth: Paise; professionalTax: Paise; professionalSalary: Paise; atMost: Paise }, explain: Explanation): { year: YearTax; month: Paise; notTaken: Paise; monthsAhead: number; taxYear: Month } {
  const { tax: t, month } = input;
  const { name, rule: ofYear } = taxYearOf(book, month, input.paidIn);
  if (ofYear !== null) explain.add("TAX_YEAR", "Tax year of this pay", `It is paid after the end of the tax year of its month. By the approved rule it belongs to the tax year of the ${name > month ? "payment" : "salary month"}.`, 0n, [ofYear]);
  const at = taxedIn(month, name);
  const rule = book.one("INCOME_TAX", `IN/${t.regime}`, firstDay(at), lastDay(at));
  const ahead = monthsLeftInTaxYear(month, input.lastWorkingDay, input.yearEnd ?? taxYearSpan(book, name, (m) => (input.paidIn !== undefined && input.paidIn > month ? nextMonth(m) : m)).last);
  const toDate = t.previousEmployer.taxable + t.earlier.taxable + now.taxable;
  if (toDate < 0n) {
    const months = input.corrections.filter((c) => c.taxable < 0n).map((c) => c.forMonth);
    throw new PayrollStop("NEEDS_DECISION", `The correction for ${months.join(", ")} takes away more than was paid so far in this tax year. Take it back, and accept it again in a later month, when enough has been paid.`);
  }
  const salary = toDate + now.wholeMonth * BigInt(ahead.length);
  explain.add("TAX_SALARY", "Salary of the tax year", `So far ${showRupees(t.previousEmployer.taxable + t.earlier.taxable)}, this month ${showRupees(now.taxable)}, and ${ahead.length} months of ${showRupees(now.wholeMonth)} expected.`, salary);
  const aheadTax = professionalTaxAhead({ book, month, facts: input.state, salary: now.professionalSalary, ahead });
  const year = taxForYear(
    rule,
    { salary, professionalTax: t.previousEmployer.professionalTax + t.earlier.professionalTax + now.professionalTax + aheadTax, claims: t.claims, otherIncome: t.otherIncome, houseLoss: t.houseLoss, age: t.age, resident: t.resident },
    explain
  );
  const deducted = t.previousEmployer.taxDeducted + t.earlier.taxDeducted + t.otherTaxDeducted;
  const { taken, notTaken } = taxForMonth(rule, { tax: year.tax, deducted, monthsAhead: ahead.length, salaryToDate: toDate, salaryOfYear: salary, atMost: now.atMost }, explain);
  return { year, month: taken, notTaken, monthsAhead: ahead.length, taxYear: name };
}

interface Contributions {
  fundWages: ProvidentFundWages;
  own: AmountLine[];
  employer: AmountLine[];
  professionalTax: Paise;
}
/** PF, ESI, professional tax and welfare fund of the month. Somebody who has left pays none: the corrections bring those of their months. */
function contributions(book: RuleBook, input: MonthInput, of: { pay: readonly OneOff[]; earned: Earned; socialSecurity: Paise; wholeMonth: Paise }, explain: Explanation): Contributions {
  const { month } = input;
  const { pay, earned, socialSecurity, wholeMonth } = of;
  const first = firstDay(month);
  if (input.afterLeaving) {
    if (socialSecurity > 0n || pay.some((p) => p.professionalTax && p.amount > 0n)) throw new PayrollStop("NEEDS_DECISION", "A payment after the last working day counts as wages or for professional tax. A payroll professional must decide which contributions it needs.");
    explain.add("AFTER_LEAVING", "Contributions", `The last working day was ${input.lastWorkingDay}. This month has no wages and no contributions of its own.`, 0n);
    return { fundWages: NO_FUND_WAGES, own: [], employer: [], professionalTax: 0n };
  }
  const { joinedOn, lastWorkingDay } = input;
  const pf = providentFund({ book, month, facts: input.providentFund, wages: socialSecurity, fullMonthWages: wholeMonth, weights: earned.weights, joinedOn, lastWorkingDay }, explain);
  // A rise inside the month doesn't end the cover: the pay at the beginning is compared with the ceiling.
  const ceilingWages = wholeMonthWages(book, month, earned.firstPay, input.providentFund);
  const esi = stateInsurance({ book, month, facts: input.stateInsurance, wages: socialSecurity, ceilingWages, weights: earned.weights, firstDayAtWork: joinedOn > first ? joinedOn : first }, explain);
  const levy = professionalTax({ book, month, facts: input.state, salary: levied(pay, (p) => p.amount) }, explain);
  const fund = welfareFund({ book, month, facts: input.state, lastWorkingDay }, explain);
  return {
    fundWages: pf.wages,
    professionalTax: levy,
    own: [
      { code: "PF_EMPLOYEE", label: "Provident fund", amount: pf.employee },
      { code: "ESI_EMPLOYEE", label: "Employees' State Insurance", amount: esi.employee },
      { code: "PROFESSIONAL_TAX", label: "Professional tax", amount: levy },
      { code: "WELFARE_FUND_EMPLOYEE", label: "Labour welfare fund", amount: fund.employee }
    ],
    employer: [
      { code: "PF_EMPLOYER_FUND", label: "Provident fund", amount: pf.employerFund },
      { code: "PF_PENSION", label: "Pension scheme", amount: pf.pension },
      { code: "PF_INSURANCE", label: "Insurance scheme", amount: pf.insurance },
      { code: "PF_ADMIN", label: "PF administrative charges", amount: pf.admin },
      { code: "ESI_EMPLOYER", label: "Employees' State Insurance", amount: esi.employer },
      { code: "WELFARE_FUND_EMPLOYER", label: "Labour welfare fund", amount: fund.employer }
    ]
  };
}
/** The part of the pay that counts as salary for professional tax. */
const levied = <T extends PayPart>(all: readonly T[], amount: (part: T) => Paise): Paise => sum(all.filter((p) => p.professionalTax).map(amount));

interface FromEarlier {
  arrears: AmountLine[];
  /** Paid too much: taken back within the limit, like any other recovery. */
  overpaid: Recovery[];
  own: AmountLine[];
  employer: AmountLine[];
  tooHigh: AmountLine[];
}
/**
 * What the corrections bring into this month. Pay and contributions are apart: missed contributions are always made, whether the pay itself
 * went up, down or stayed. Contributions that were too high are listed and never paid back or set off by the program.
 */
function fromEarlierMonths(corrections: readonly Correction[], explain: Explanation): FromEarlier {
  const named = (c: Correction, l: AmountLine, amount: Paise): AmountLine => ({ code: `${l.code}_${c.forMonth}`, label: `${l.label}, ${c.forMonth}`, amount });
  const more = (of: "deductions" | "employerCosts") => corrections.flatMap((c) => c[of].filter((l) => l.amount > 0n).map((l) => named(c, l, l.amount)));
  const out: FromEarlier = { arrears: [], overpaid: [], own: more("deductions"), employer: more("employerCosts"), tooHigh: corrections.flatMap((c) => [...c.deductions, ...c.employerCosts].filter((l) => l.amount < 0n).map((l) => named(c, l, -l.amount))) };
  for (const c of corrections) {
    const label = `Correction for ${c.forMonth}`;
    if (c.earnings > 0n) out.arrears.push({ code: `ARREARS_${c.forMonth}`, label, amount: explain.add(`ARREARS_${c.forMonth}`, label, `${c.reason}. The month was worked out again with its own rules.`, c.earnings) });
    else if (c.earnings < 0n) out.overpaid.push({ code: `OVERPAID_${c.forMonth}`, label: `Paid too much for ${c.forMonth}`, ground: "OVERPAYMENT", amount: -c.earnings });
  }
  for (const l of [...out.own, ...out.employer]) explain.add(l.code, l.label, "Missing in that month, by its own rules.", l.amount);
  for (const c of corrections) for (const l of c.usedUp ?? []) explain.add(`USED_UP_${l.code}_${c.forMonth}`, `${l.label}, ${c.forMonth}`, "Contributed before and too high until now. It is right again: nothing is taken or paid for it.", l.amount);
  for (const l of out.tooHigh) explain.add(`TOO_HIGH_${l.code}`, l.label, "Too high in that month, by its own rules. It is not paid back here: it must be put right with the authority.", l.amount);
  return out;
}

const NOT_ZERO = (l: AmountLine) => l.amount !== 0n;
const LATER = "Not all of the income tax that is due fits in the pay of this month. Later months of the tax year catch up.";
export const TAX_NO_LATER_REMARK = "Not all of the income tax that is due fits in the pay, and no later month of this tax year follows. A payroll professional must decide.";

export function calculateMonth(book: RuleBook, input: MonthInput): MonthResult {
  checkInput(input);
  const explain = new Explanation();
  const { month } = input;
  const [first, last] = [firstDay(month), lastDay(month)];

  const earned = input.afterLeaving ? NO_MONTH : earn(book, input, explain);
  for (const o of input.oneOffs) explain.add(o.code, o.label, "Paid once, as entered.", o.amount);
  const pay: OneOff[] = [...earned.lines, ...input.oneOffs];
  const wageRule = book.one("WAGE_DEFINITION", "IN", first, last);
  const employerPf = employerPfIn(book, month, pay, { facts: input.providentFund, weights: earned.weights, joinedOn: input.joinedOn, lastWorkingDay: input.lastWorkingDay });
  const wages = (purpose: "SOCIAL_SECURITY" | "PAYMENT", code: string, label: string) => wagesOf({ parts: pay, purpose, rule: wageRule, employerPf }, { to: explain, code, label });
  const socialSecurity = wages("SOCIAL_SECURITY", "WAGES_SOCIAL_SECURITY", "Wages for PF and ESI");
  const payment = wages("PAYMENT", "WAGES_PAYMENT", "Wages for the limit of deductions");
  const wholeMonth = wholeMonthWages(book, month, earned.wholeMonth, input.providentFund, explain);
  const own = contributions(book, input, { pay, earned, socialSecurity, wholeMonth }, explain);

  const past = fromEarlierMonths(input.corrections, explain);
  const gross = sum(pay.map((p) => p.amount)) + sum(past.arrears.map((a) => a.amount));
  const beforeTax = [...own.own, ...past.own];
  const taxable = sum(pay.filter((p) => p.taxable).map((p) => p.amount)) + sum(input.corrections.map((c) => c.taxable));
  const tax = incomeTax(
    book,
    input,
    {
      taxable,
      wholeMonth: sum(earned.wholeMonth.filter((c) => c.taxable).map((c) => c.monthly)),
      professionalTax: own.professionalTax,
      professionalSalary: levied(earned.wholeMonth, (c) => c.monthly),
      atMost: atLeastZero(gross - sum(beforeTax.map((l) => l.amount)))
    },
    explain
  );
  const byLaw = [...own.own, { code: "INCOME_TAX", label: "Income tax", amount: tax.month }, ...past.own].filter(NOT_ZERO);
  const required = sum(byLaw.map((l) => l.amount));

  const limitRule = book.one("DEDUCTION_LIMIT", "IN", first, last);
  // Recoveries may use the limit and the pay, never gratuity and other payments on leaving.
  const usable = gross - sum(pay.filter((p) => p.wageClass === "EXIT_PAYMENT").map((p) => p.amount));
  // Somebody who has left has no wages in this month: the limit is a share of what they still get.
  const limitBase = input.afterLeaving ? usable : payment;
  const limit = round(multiply(fraction(limitBase), percent(limitRule.values.percent)), { unit: "0.01", mode: "DOWN" });
  const room = explain.add("ROOM_FOR_RECOVERIES", "Room for recoveries and loans", `${limitRule.values.percent}% of ${input.afterLeaving ? "what is still paid" : "wages"} is ${showRupees(limit)}. The deductions required by law take ${showRupees(required)}.`, atLeastZero(least(limit - required, usable - required)), [limitRule]);
  const recovered = recover({ room, loans: input.loans, recoveries: [...past.overpaid, ...input.recoveries], settleLoans: input.settleLoans, policy: book.one("PAY_POLICY", "COMPANY", first, last) }, explain);

  const deductions = [...byLaw, ...recovered.taken.filter(NOT_ZERO)];
  const deductionsTotal = sum(deductions.map((d) => d.amount));
  const expensesTotal = sum(input.expenses.map((e) => e.amount));
  const returned = (input.returned ?? []).map(({ code, label, amount }) => ({ code, label, amount: explain.add(code, label, "Taken from the pay of an earlier month and given back by the authority. It is not pay: no contribution, no tax and no deduction.", amount) }));
  const returnedTotal = sum(returned.map((e) => e.amount));
  // Neither is ever touched: what the pay can't cover is owed, and both are still paid.
  const balance = gross - deductionsTotal;
  const owed = atLeastZero(-balance);
  const netRule = book.one("NET_PAY", "COMPANY", first, last);
  const exact = atLeastZero(balance) + expensesTotal + returnedTotal;
  const netPay = round(fraction(exact), netRule.values.rounding);
  const rounding = netPay - exact;
  const rounded = rounding === 0n ? "" : ` Rounded by ${showRupees(rounding)}.`;
  const alsoReturned = returnedTotal === 0n ? "" : ` + returned contributions ${showRupees(returnedTotal)}`;
  const notCovered = owed === 0n ? "" : ` The pay does not cover ${showRupees(owed)} of the deductions; expenses and returned contributions are not used for them.`;
  explain.add("NET_PAY", "Net pay", `Gross ${showRupees(gross)} - deductions ${showRupees(deductionsTotal)} + expenses ${showRupees(expensesTotal)}${alsoReturned}.${notCovered}${rounded}`, netPay, [netRule]);
  const employerCosts = [...own.employer, ...past.employer].filter(NOT_ZERO);

  const remarks: string[] = [];
  if (required > limit) remarks.push(ABOVE_LIMIT_REMARK);
  if (recovered.carriedForward.length > 0) remarks.push("Some recoveries did not fit and are carried forward.");
  if (tax.notTaken > 0n) remarks.push(tax.monthsAhead > 0 ? LATER : TAX_NO_LATER_REMARK);
  if (past.tooHigh.length > 0) remarks.push("Contributions of an earlier month were too high. They are not paid back here and must be put right with the authority.");
  const owedReason = owed > 0n ? "The deductions required by law are more than the pay of this month." : null;
  if (owedReason) remarks.push(owedReason);

  return {
    month,
    engineVersion: ENGINE_VERSION,
    example: book.example,
    notice: NOT_CHECKED,
    earnings: [...pay.map(({ code, label, amount }) => ({ code, label, amount })), ...past.arrears],
    expenses: input.expenses.map(({ code, label, amount }) => ({ code, label, amount })),
    returned,
    deductions,
    employerCosts,
    gross,
    expensesTotal,
    returnedTotal,
    deductionsTotal,
    rounding,
    netPay,
    owed,
    owedReason,
    employerCostsTotal: sum(employerCosts.map((c) => c.amount)),
    taxNotTaken: tax.notTaken,
    tooHigh: past.tooHigh,
    taxable,
    taxYear: tax.taxYear,
    wages: { socialSecurity, payment, wholeMonth },
    fundWages: own.fundWages,
    yearTax: tax.year,
    carriedForward: recovered.carriedForward,
    loans: recovered.loans,
    remarks,
    explanation: explain.lines,
    ruleIds: explain.ruleIds()
  };
}
