/**
 * Everything one month's salary is worked out from, read from the records of the program: the locked attendance month, the approved pay,
 * the set-up, the platform's rules, items, expenses, corrections and what was paid earlier in the tax year.
 *
 * It decides nothing and has no fallback. What is missing for one person becomes a refusal with the reason; what is missing for everybody
 * stops the month. The same records give the same result, so a mark over it (`mac`) shows that something has changed since.
 */
import { hrSalaryPartKey, type HrPay, type HrSalaryPersonFacts } from "@timesheet/shared";
import type { HrExpenseClaim, HrSalaryResult } from "@prisma/client";
import { payrollMonthLabel } from "../payroll-month-guard.service.js";
import type { PayrollRegister, PayrollReport, PayrollRow } from "../payroll-export.service.js";
import { snapshotHash } from "../payroll-lock.service.js";
import { moneyText } from "../hr-expenses/money.js";
import { loadPayRecords, type PayRecord } from "../hr-pay/records.js";
import { hrToday } from "../hr-positions/position-shared.js";
import { openHrText } from "../hr-support/seal.js";
import { ENGINE_VERSION, firstDay, lastDay, monthlyParts, openRuleBook, PayrollStop, rupees, serviceBetween, type AnyRuleEntry, type Correction, type MonthInput, type OneOff, type Paise, type PayComponent, type PayMonthOf, type RecoveryGround, type RuleBook, type SettlementInput, type TaxRegime, type TaxYear } from "../salary-tax/engine/index.js";
import { legalStop } from "../salary-tax/legal-gaps.js";
import { isSalaryApprovedByProfessional, loadLegalRules } from "../salary-tax/platform.js";
import { attendanceDays, type AttendanceDays } from "./attendance-days.js";
import { BENEFIT_ALLOWANCE_PART, benefitAmounts, type BenefitAmount } from "./benefit-amounts.js";
import { dayInWords, idList, insurancePeriodStart, monthsBetween, monthShift, pack, taxYearStart, uniqueIds, unpack, type Tx } from "./core.js";
import { openClosings, openCorrection, type Closing } from "./corrections-shared.js";
import { loadItems, recoveryCode, type SalaryItem } from "./items.js";
import { loadPayMonths, loadSetup, policyGaps, type SetupBook } from "./setup.js";
import { taxCalendar, type TaxCalendar } from "./tax-calendar.js";
import { employmentsOf, isFromBefore, sharesDay, type Employment } from "./employments.js";
import { acceptedExits, isPaidByHand, lastChanceToSettle, paidByHand, settledIn, settledUntil, type ExitFacts, type PaidByHand } from "./settled.js";
import { countedTax, jobsOf, loadTaxRecords, onlyProvenIn, taxRulesOf, taxYearEnd, type TaxRecord } from "./tax-record.js";

/** Stored with each result, sealed: what lists, later months and the check of unusual changes need. */
export interface ResultSums {
  gross: Paise;
  deductions: Paise;
  net: Paise;
  taxable: Paise;
  professionalTax: Paise;
  taxDeducted: Paise;
  /** The tax year it counted in. Without it: the year of the month. */
  taxYear?: string;
  insured: boolean;
  /** Of the account the pay goes to: a keyed mark, never the number. */
  bank: string | null;
  /** Of that account. Results from before it was kept have none. */
  ifsc?: string | null;
  /** The pay records in force. */
  pay: string[];
  unpaidDays: string;
  flags: Array<{ flag: string; reasons: string[]; detail?: string; exitId?: string | null }>;
  /** Of a final settlement: what is due with the wages, and the gratuity. Together the net pay. */
  parts?: { wages: Paise; gratuity: Paise };
}
export interface Refusal {
  code: string;
  text: string;
}
/** What the records say about a person beside the figures: for the flags. */
export interface PersonAbout {
  bank: string | null;
  ifsc: string | null;
  pay: string[];
  payFrom: string | null;
  joinedOn: string | null;
  lastWorkingDay: string | null;
  opening: boolean;
  /** Of the last month that was worked out here in this tax year. */
  lastBank: string | null;
  lastIfsc: string | null | undefined;
  /** The person declared an earlier employer of this tax year. */
  earlierEmployer: boolean;
  /** Something declared doesn't count, because nobody has accepted it. */
  claimsHeld: boolean;
  /** Something declared counts, and nobody has checked it. */
  claimsUnchecked: boolean;
  /** The person wants to take out or change an earlier employer HR has decided about. */
  changeWaits: boolean;
  /** Their last working day, when nobody has settled it: once this month is approved, nobody can. Without it: nothing of the kind. */
  unsettled?: string;
  /** Together with `unsettled`: the accepted exit. */
  exitId?: string;
  /** Together with `unsettled`: there is no accepted exit either, so nobody could begin a settlement. */
  noExit?: true;
  /** Settled, and paid here again without a new joining day. `unpaid`: the days between that nobody has paid. */
  paidAgain?: { settledTo: string; unpaid: { from: string; to: string } | null };
  /** Of a settlement that pays unused leave: the earlier ones that did, in half days. null: not kept any more. */
  leaveBefore?: { now: number; earlier: Array<{ lastDay: string; halfDays: number | null }> };
  /** This run pays days of work, and the page of the exit says that the settlement of this employment is paid. Without it: nothing of the kind. */
  paidByHand?: { lastDay: string; paidOn: string };
  /** Joined again, and an employment of this tax year from before is neither settled here nor recorded as paid. Asked until a run of the new one is approved. */
  notSettledBefore?: { exitId: string; lastDays: string[] };
}
export interface PersonFacts {
  userId: string;
  input: MonthInput | null;
  refusal: Refusal | null;
  about: PersonAbout;
  /** Items, corrections, expense batches and the tax declaration in the input, with their versions. Results from before declarations have no `tax`. */
  uses: { items: string[]; corrections: string[]; batches: string[]; tax?: string[] };
  /** Of a final settlement: what is paid and taken on leaving, by the decisions about it. */
  leaving?: Omit<SettlementInput, "lastMonth">;
}
export interface MonthFacts {
  month: string;
  /** The month of the payment. */
  paidIn: string;
  trial: boolean;
  /** Without a number: attendance that isn't locked yet, which only a final settlement uses. */
  snapshot: { id: string | null; version: number | null; hash: string };
  book: RuleBook;
  setup: SetupBook;
  people: PersonFacts[];
  /** Who entered an item, or decided a correction or recorded a return, or accepted a tax claim, that is used here, and who gave money up since the last approved run. */
  writers: string[];
  closings: Closing[];
  /** The approved month before this one: what "unusual" is measured against. */
  previous: { id: string; calcId: string; fingerprint: string } | null;
  payDay: { day: number; states: Array<{ state: string; day: number }> };
  /** The state of each person that has one, for the days of payment. */
  states: string[];
  /** Of a final settlement: the last days for its two payments, by the approved rule. */
  leavingDays?: { wages: string; gratuity: string; ruleId: string };
  /** Everything above in one text, for the mark. */
  basis: string;
}
/** Stops the month as a whole. The text never holds an amount. */
export class MonthStop extends Error {}

/* ---------- The locked month ---------- */

export interface LockedMonth {
  id: string;
  version: number;
  hash: string;
  report: PayrollReport;
  register: PayrollRegister;
}
export async function loadLockedMonth(db: Tx, month: string): Promise<LockedMonth> {
  const lock = await db.payrollMonthLock.findUnique({ where: { month }, select: { status: true, snapshotId: true } });
  const label = payrollMonthLabel(month);
  if (lock?.status !== "LOCKED" || lock.snapshotId === null) throw new MonthStop(`The attendance and leave month ${label} is not locked.`);
  const snap = await db.payrollMonthSnapshot.findUnique({ where: { id: lock.snapshotId } });
  if (!snap || snapshotHash(snap.report, snap.summaryCsv, snap.registerCsv) !== snap.contentHash) throw new MonthStop(`The locked figures of ${label} are damaged. Ask whoever runs the server.`);
  // The lock of the payroll hand-off: one person sends the month, another approves it.
  if (snap.preparedById === null || snap.preparedById === snap.lockedById) throw new MonthStop(`${label} was locked by one person. Open it and lock it again with a second person's approval.`);
  return { id: snap.id, version: snap.version, hash: snap.contentHash, ...(JSON.parse(snap.report) as { report: PayrollReport; register: PayrollRegister }) };
}

/* ---------- Rules ---------- */

const COMPANY = ["PAY_POLICY", "NET_PAY", "LEAVE_ENCASHMENT"] as const;
/** `basis` says what a day of leave is worth. It is read where the pay is, not by the calculation. */
const valuesOf = ({ basis: _basis, ...values }: Record<string, unknown>) => values;
/** The company's own dated rules as entries of the calculation. They cover the month and nothing else. */
function companyRules(setup: SetupBook): AnyRuleEntry[] {
  return COMPANY.flatMap((kind) => {
    const entry = setup.entry("POLICY", kind);
    if (entry === null) return [];
    const approvedOn = (entry.decidedAt ?? entry.createdAt).toISOString().slice(0, 10);
    return [{ id: entry.id, kind, scope: "COMPANY", from: firstDay(entry.fromMonth), to: null, source: { title: "Company rule", reference: entry.name, issuedOn: approvedOn, address: "Workspace set-up" }, approval: { state: "APPROVED", approvedBy: entry.decidedById ?? "", approvedOn }, values: valuesOf(entry.values as Record<string, unknown>) } as unknown as AnyRuleEntry];
  });
}
/** `paidIn`: of a final settlement, which isn't paid on the usual day. */
export async function openBook(db: Tx, month: string, paidIn?: string): Promise<{ book: RuleBook; setup: SetupBook; legal: AnyRuleEntry[]; paid: PayMonthOf }> {
  const [setup, legal, usual] = [await loadSetup(db, month), await loadLegalRules(), await loadPayMonths(db)];
  const paid: PayMonthOf = (m) => (paidIn !== undefined && m === month ? paidIn : usual(m));
  const gaps = policyGaps(setup);
  if (gaps.length > 0) throw new MonthStop(gaps.join(" "));
  // Whoever leaves in February has no March, so the question about that March is not theirs.
  const stops = legalStop(legal, month, paidIn === undefined ? paid : (m) => (m === month ? paidIn : m));
  if (stops !== null) throw new MonthStop(stops);
  try {
    return { book: openRuleBook([...legal, ...companyRules(setup)]), setup, legal, paid };
  } catch (error) {
    if (error instanceof PayrollStop) throw new MonthStop(error.message);
    throw error;
  }
}

/* ---------- One person ---------- */

class Refused extends Error {
  constructor(
    readonly code: string,
    message: string
  ) {
    super(message);
  }
}
export const refuse = (code: string, text: string): never => {
  throw new Refused(code, text);
};
/** What it gives, or why the records don't allow it. */
export function orRefusal<T>(work: () => T): { ok: true; value: T } | { ok: false; refusal: Refusal } {
  try {
    return { ok: true, value: work() };
  } catch (error) {
    if (error instanceof Refused || error instanceof PayrollStop) return { ok: false, refusal: { code: error.code, text: error.message } };
    throw error;
  }
}

export interface Records {
  month: string;
  setup: SetupBook;
  book: RuleBook;
  legal: readonly AnyRuleEntry[];
  days: readonly string[];
  report: PayrollReport;
  codes: ReadonlyMap<string, readonly string[]>;
  users: ReadonlyMap<string, SalaryUser>;
  pay: ReadonlyMap<string, PayRecord[]>;
  items: ReadonlyMap<string, SalaryItem[]>;
  corrections: ReadonlyMap<string, Array<{ id: string; version: number; diff: Correction }>>;
  expenses: ReadonlyMap<string, Array<{ claim: Pick<HrExpenseClaim, "id" | "code">; amount: Paise; batchId: string }>>;
  history: History;
  benefits: ReadonlyMap<string, readonly BenefitAmount[]>;
  /** Of the tax year of the month. */
  tax: ReadonlyMap<string, TaxRecord>;
  calendar: TaxCalendar;
  /** The month of the payment. */
  paidIn: string;
}

export function classOf(setup: SetupBook, label: string) {
  if (setup.waiting("PART", hrSalaryPartKey(label))) refuse("PART_WAITS", `The class of "${label}" waits for approval.`);
  return setup.part(label) ?? refuse("PART_WITHOUT_CLASS", `The pay line "${label}" has no class in the set-up.`);
}

/**
 * March, for a pay that held for all of it: of how many whole months of the tax year it is the last. 1 in every other case. So the months
 * pay exactly the yearly amount, and a rounding difference isn't left over.
 */
export function monthsClosed(month: string, payFrom: string, days: { joinedOn: string; lastWorkingDay: string | null }, paidElsewhereUpTo: string | null): number {
  const whole = (day: string) => (day.endsWith("-01") ? day.slice(0, 7) : monthShift(day.slice(0, 7), 1));
  if (!month.endsWith("-03") || (days.lastWorkingDay !== null && days.lastWorkingDay < lastDay(month))) return 1;
  const from = [taxYearStart(month), whole(payFrom), whole(days.joinedOn), ...(paidElsewhereUpTo === null ? [] : [monthShift(paidElsewhereUpTo, 1)])].sort((a, b) => a.localeCompare(b)).at(-1)!;
  return Math.max(1, monthsBetween(from, month).length);
}

function componentsOf(r: Records, pay: HrPay, closes: number): PayComponent[] {
  if (pay.currency !== "INR") refuse("NOT_RUPEES", "The agreed pay is not in rupees.");
  const codes = pay.lines.map((l) => hrSalaryPartKey(l.label));
  if (new Set(codes).size !== codes.length) refuse("PART_TWICE", "The agreed pay lists one pay line twice.");
  const policy = r.setup.policy("PAY_POLICY")!;
  const monthly = monthlyParts(pay.lines.map((l, i) => ({ code: codes[i], yearly: rupees(String(l.amount)) })), policy.earningRounding, hrSalaryPartKey(r.setup.policy("RUN_CHECKS")!.restPart), closes);
  return pay.lines.map((l, i) => {
    const { wageClass, taxable, professionalTax } = classOf(r.setup, l.label);
    return { code: `PAY:${codes[i]}`, label: l.label.trim(), wageClass, taxable, professionalTax, monthly: monthly.get(codes[i])! };
  });
}

/** The records in force on a day of the month the person was employed, oldest first. */
function payOf(r: Records, userId: string, days: AttendanceDays): PayRecord[] {
  const first = days.joinedOn > firstDay(r.month) ? days.joinedOn : firstDay(r.month);
  const last = lastDay(r.month);
  const live = (r.pay.get(userId) ?? []).filter((p) => p.live && p.effectiveFrom <= last);
  const start = live.find((p) => p.effectiveFrom <= first);
  if (!start) return refuse("NO_PAY", "There is no approved pay record for the first days of the month.");
  return [start, ...live.filter((p) => p.effectiveFrom > first).reverse()];
}

function siteOf(r: Records, userId: string, person: HrSalaryPersonFacts): { state: string; covered: boolean } {
  const siteId = r.users.get(userId)?.siteId ?? null;
  if (siteId !== null && r.setup.waiting("SITE", siteId)) refuse("SITE_WAITS", "The state of the work site waits for approval.");
  const site = siteId === null ? null : r.setup.site(siteId);
  const state = person.state ?? site?.state ?? refuse("NO_STATE", siteId === null ? "The person has no work site and no state of their own." : "The work site has no state in the set-up.");
  if (person.stateInsurance.covered !== "BY_SITE") return { state, covered: person.stateInsurance.covered === "YES" };
  return { state, covered: site?.stateInsuranceCovered ?? refuse("NO_SITE", "Cover by the State Insurance follows the work site, and there is none in the set-up.") };
}

/** Does a rule or the pay change on a day inside the month? Then the date of each unpaid day matters. */
function changesInside(r: Records, pay: readonly PayRecord[]): boolean {
  const [first, last] = [firstDay(r.month), lastDay(r.month)];
  return pay.length > 1 || r.legal.some((e) => (e.kind === "PROVIDENT_FUND" || e.kind === "STATE_INSURANCE") && e.from > first && e.from <= last);
}

/** The age reached by the end of the tax year. Only asked for when the rule has more than one. */
function ageOf(r: Records, userId: string, regime: TaxRegime): number {
  const at = r.calendar.taxedIn(r.month);
  const rule = r.book.one("INCOME_TAX", `IN/${regime}`, firstDay(at), lastDay(at));
  if (rule.values.ages.length === 1) return 0;
  const born = r.users.get(userId)?.dateOfBirth ?? refuse("NO_BIRTH_DATE", "The tax depends on the age, and there is no date of birth.");
  return serviceBetween(born.toISOString().slice(0, 10), taxYearEnd(r.calendar.yearOf(r.month).name)).years;
}

function oneOffsOf(r: Records, items: readonly SalaryItem[], benefits: readonly BenefitAmount[]): OneOff[] {
  const line = (code: string, label: string, amount: Paise): OneOff => {
    const { wageClass, taxable, professionalTax } = classOf(r.setup, label);
    return { code, label, wageClass, taxable, professionalTax, amount };
  };
  return [
    ...items.filter((i) => i.kind === "ONE_OFF").map((i) => line(`ONCE:${i.id}`, i.details.label, i.open)),
    ...benefits.flatMap((b) => (b.allowance === null ? [] : [{ ...line(`BENEFIT_ALLOWANCE:${b.id}`, BENEFIT_ALLOWANCE_PART, rupees(b.allowance)), label: b.label }]))
  ];
}

const NOTHING = { taxable: 0n, professionalTax: 0n, taxDeducted: 0n };
/** The pay of an employment here counts already. Declared as an earlier employer it would count twice, also when HR has refused the line. */
function assertNotOwn(record: TaxRecord, here: readonly Employment[]): void {
  const twice = here.find((e) => jobsOf(record).some((job) => sharesDay(job.details, e)));
  if (twice) refuse("EARLIER_TWICE", `The person has declared an earlier employer for days they were employed here, up to ${dayInWords(twice.to)}, and that pay counts already. They have to take that line out of their tax declaration, or correct its days if it is another employer. If HR has checked the line before, HR also has to agree.`);
}
/** The regime, the claims and the earlier employers, as far as they count this month. Without a declaration: the new regime and no claim. */
function taxOf(r: Records, userId: string, person: HrSalaryPersonFacts, days: AttendanceDays, { earlier, here }: Pick<Past, "earlier" | "here">, about: PersonAbout): MonthInput["tax"] {
  const record = r.tax.get(userId);
  const regime = record?.regime ?? "NEW";
  const plain = { regime, age: ageOf(r, userId, regime), resident: person.resident, hasPan: true, claims: [], otherIncome: 0n, houseLoss: 0n, otherTaxDeducted: 0n, earlier, previousEmployer: NOTHING };
  if (!record || record.claims.length + jobsOf(record).length === 0) return plain;
  const policy = r.setup.policy("TAX_DECLARATIONS") ?? refuse("TAX_DAYS_NOT_SET", "The person has declared something for their tax, and the set-up doesn't say from which month only accepted claims count.");
  const { opening } = person;
  assertNotOwn(record, here);
  // Of somebody who was employed here before, the set-up holds that time.
  if (jobsOf(record).length > 0 && here.length === 0 && opening !== null && opening.upTo >= r.calendar.yearOf(r.month).first && opening.upTo < days.joinedOn.slice(0, 7)) refuse("EARLIER_TWICE", "The set-up has figures from before the person joined, and the person has declared an earlier employer. They would count twice: take them out of the set-up.");
  // No later month could put the last pay right.
  const lastPay = days.lastWorkingDay !== null && days.lastWorkingDay <= lastDay(r.month);
  const counted = countedTax(record, taxRulesOf(r.legal, r.calendar.taxedIn(r.month)), lastPay || onlyProvenIn(r.month, policy, r.calendar));
  about.earlierEmployer = jobsOf(record).length > 0;
  about.changeWaits = record.leaving.length > 0;
  about.claimsHeld = counted.held;
  about.claimsUnchecked = counted.unchecked;
  return { ...plain, claims: counted.claims, houseLoss: counted.houseLoss, previousEmployer: counted.previousEmployer };
}

/** `afterLeaving`: the person left in an earlier month. No pay and no benefits, only what is still open. */
function inputOf(r: Records, userId: string, days: AttendanceDays, about: PersonAbout, afterLeaving = false): MonthInput {
  const user = r.users.get(userId) ?? refuse("NO_ACCOUNT", "The account of this person is gone.");
  if (r.setup.waiting("PERSON", userId)) refuse("PERSON_WAITS", "The set-up of this person waits for approval.");
  const person = r.setup.person(userId) ?? refuse("NO_SET_UP", "The set-up has nothing about this person: provident fund, State Insurance and state.");
  if (!user.hasPan) refuse("NO_PAN", "There is no PAN. Tax without a PAN is not supported.");
  const pay = afterLeaving ? [] : payOf(r, userId, days);
  about.pay = pay.map((p) => p.id);
  about.payFrom = pay.at(-1)?.effectiveFrom ?? null;
  about.opening = person.opening !== null;
  if (days.undated && changesInside(r, pay)) refuse("DAYS_WITHOUT_DATE", "The pay or a rule changes inside the month, and some unpaid days have no date of their own.");
  const { state, covered } = siteOf(r, userId, person);
  const items = r.items.get(userId) ?? [];
  const benefits = afterLeaving ? [] : (r.benefits.get(userId) ?? []);
  if (benefits.some((b) => b.currency !== "INR")) refuse("NOT_RUPEES", "A benefit of this person has an amount that is not in rupees.");
  const { providentFund: pf, stateInsurance: esi } = person;
  const past = r.history.of(userId, person, days.joinedOn, afterLeaving ? days.lastWorkingDay!.slice(0, 7) : null);
  about.lastBank = past.bank;
  about.lastIfsc = past.ifsc;
  if (past.notSettled) about.notSettledBefore = past.notSettled;
  const upTo = person.opening?.upTo ?? null;
  return {
    month: r.month,
    paidIn: r.paidIn,
    yearEnd: r.calendar.yearOf(r.month).last,
    joinedOn: days.joinedOn,
    lastWorkingDay: days.lastWorkingDay,
    pay: pay.map((p) => ({ from: p.effectiveFrom, components: componentsOf(r, p.pay, p === pay[0] ? monthsClosed(r.month, p.effectiveFrom, days, upTo) : 1) })),
    unpaid: days.unpaid,
    oneOffs: oneOffsOf(r, items, benefits),
    expenses: (r.expenses.get(userId) ?? []).map((e) => ({ code: `EXPENSE:${e.claim.id}`, label: `Expense ${e.claim.code}`, amount: e.amount })),
    returned: items.filter((i) => i.kind === "RETURN").map((i) => ({ code: `RETURN:${i.id}`, label: i.details.label, amount: i.open })),
    corrections: (r.corrections.get(userId) ?? []).map((c) => c.diff),
    recoveries: [
      ...items.filter((i) => i.kind === "RECOVERY").map((i) => ({ code: recoveryCode(i), label: i.details.label, ground: i.details.ground as RecoveryGround, amount: i.open })),
      ...benefits.flatMap((b) => (b.employee === null ? [] : [{ code: `BENEFIT_SHARE:${b.id}`, label: b.label, ground: "AUTHORISED_IN_WRITING" as const, amount: rupees(b.employee) }]))
    ],
    loans: items.filter((i) => i.kind === "LOAN").map((i) => ({ code: `LOAN:${i.id}`, label: i.details.label, outstanding: i.open, instalment: rupees(i.details.instalment!), yearlyInterestPercent: i.details.yearlyInterestPercent })),
    settleLoans: days.lastWorkingDay !== null && days.lastWorkingDay <= lastDay(r.month),
    ...(afterLeaving ? { afterLeaving } : {}),
    providentFund: { memberFrom: pf.memberFrom, pensionFrom: pf.pensionFrom, notMemberReason: pf.notMemberReason, notInPensionReason: pf.notInPensionReason, employeeOnFullWages: pf.employeeOnFullWages, employerOnFullWages: pf.employerOnFullWages, higherPension: pf.higherPension },
    stateInsurance: { workplaceCovered: covered, coveredEarlierInPeriod: past.insured, disabled: esi.disabled, employerShareWaived: esi.employerShareWaived },
    state: { state, taxGroup: person.taxGroup, professionalTaxExemptReason: person.professionalTaxExemptReason, welfareFundExemptReason: person.welfareFundExemptReason },
    tax: taxOf(r, userId, person, days, past, about)
  };
}

/* ---------- Earlier months ---------- */

type Kept = Pick<ResultSums, "taxable" | "professionalTax" | "taxDeducted" | "taxYear" | "insured" | "bank" | "ifsc"> & { id: string; approved: boolean; settlement: boolean };
type Paid = MonthInput["tax"]["earlier"];
const PAID = ["taxable", "professionalTax", "taxDeducted"] as const;
type Stored = Kept & { month: string };
interface Past {
  earlier: Paid;
  /** Earlier employments with this company in the tax year. */
  here: Employment[];
  insured: boolean;
  bank: string | null;
  ifsc: string | null | undefined;
  notSettled?: PersonAbout["notSettledBefore"];
}
/** What an earlier result was worked out with. `paid`: everything of its tax year up to and with it. */
interface Opened {
  joinedOn: string;
  lastWorkingDay: string | null;
  paid: Paid;
}
/** What months alone can't say of a person. */
interface Known {
  /** The joining day of the account now. */
  joinedOn: string | null;
  /** The accepted ones of the tax year, the first first. */
  exits: ExitFacts[];
  /** By result, of those that were needed. null: it can't be read any more. */
  opened: Map<string, Opened | null>;
}
type Opening = HrSalaryPersonFacts["opening"];
const enteredOf = (o: NonNullable<Opening>): Paid => ({ taxable: rupees(o.taxable), professionalTax: rupees(o.professionalTax), taxDeducted: rupees(o.taxDeducted) });
const isLess = (a: Paid, b: Paid): boolean => PAID.some((of) => a[of] < b[of]);
const NOTHING_KNOWN: Known = { joinedOn: null, exits: [], opened: new Map() };
const NEXT_MONTH = "The run of the next month then asks for the figures of both, in the set-up of this person.";
/** What was worked out here earlier in the tax year. A month that is neither here nor in the opening figures refuses the person. */
export class History {
  constructor(
    private readonly month: string,
    private readonly year: TaxYear,
    private readonly results: ReadonlyMap<string, ReadonlyMap<string, Kept>>,
    private readonly known: ReadonlyMap<string, Known> = new Map()
  ) {}
  /** An approved month stays in the year it was worked out for, also if the answer for March is another one now. */
  private ofYear(month: string, userId: string): Stored | undefined {
    const sums = this.results.get(month)?.get(userId);
    return sums !== undefined && (sums.taxYear ?? taxYearStart(month)) === this.year.name ? { ...sums, month } : undefined;
  }
  private about(userId: string): Known {
    return this.known.get(userId) ?? NOTHING_KNOWN;
  }
  private isBefore(userId: string, month: string, joinedOn: string): boolean {
    const id = this.results.get(month)?.get(userId)?.id;
    return isFromBefore(month, (id === undefined ? null : this.about(userId).opened.get(id)?.lastWorkingDay) ?? null, joinedOn);
  }
  /** The results of the tax year of employments that ended before `joinedOn`, the first first. */
  private before(userId: string, joinedOn: string | null): Stored[] {
    if (joinedOn === null) return [];
    const months = [...this.results.keys()].filter((m) => this.isBefore(userId, m, joinedOn)).sort((a, b) => a.localeCompare(b));
    return months.flatMap((m) => this.ofYear(m, userId) ?? []);
  }
  /** An attendance month can still have the joining day of before. For a month before the account's own, that is right. */
  private assertSameJoining(userId: string, joinedOn: string, before: readonly Stored[]): void {
    const { joinedOn: now } = this.about(userId);
    if (now === null || now > lastDay(this.month) || before.at(-1)?.id === this.before(userId, now).at(-1)?.id) return;
    refuse("OTHER_JOINING_DAY", "The attendance month has another joining day than the account, and something is approved from before. Correct the account if it is wrong, then open the month and lock it again.");
  }
  /**
   * What the company paid in this tax year before the person joined again, each amount once. null: nothing that is known here.
   * The last approved result from before holds all of the year up to it, with the figures of the set-up it was worked out with. Figures in the
   * set-up that reach at least as far take its place, because they hold all of that time too. Whatever doesn't fit together is refused.
   */
  private paidBefore(userId: string, before: readonly Stored[], hand: PaidByHand | undefined, opened: Opening): Paid | null {
    if (hand !== undefined) this.assertEntered(hand, opened);
    if (before.length === 0) return hand === undefined ? null : enteredOf(opened!);
    const last = before.at(-1)!;
    const paid = this.about(userId).opened.get(last.id)?.paid ?? null;
    const upTo = payrollMonthLabel(last.month);
    const entered = opened && enteredOf(opened);
    // `assertAllEntered` has compared them.
    if (opened !== null && entered !== null && opened.upTo >= last.month) return entered;
    if (paid === null) return refuse("EARLIER_MONTHS_DIFFER", `What was approved here before they joined again can't be read any more. Enter in the set-up of this person everything the company paid them in this tax year up to and including ${upTo}.`);
    const added = (of: keyof Paid) => before.filter((r) => opened !== null && r.month > opened.upTo).reduce((t, r) => t + r[of], entered?.[of] ?? 0n);
    if (entered !== null && PAID.some((of) => added(of) !== paid[of])) {
      refuse("EARLIER_MONTHS_DIFFER", `The set-up has other figures from before than ${upTo} was approved with. Enter those again, or enter everything the company paid them in this tax year up to and including ${upTo}, with the approved months and the final settlement.`);
    }
    return paid;
  }
  /** Figures of the set-up hold everything of the year up to their month, so they can't be less than what is approved here up to it, in whichever employment. */
  private assertAllEntered(userId: string, opened: Opening): void {
    if (opened === null) return;
    const last = [...this.results.keys()].filter((m) => m <= opened.upTo).sort((a, b) => a.localeCompare(b)).flatMap((m) => this.ofYear(m, userId) ?? []).filter((r) => r.approved).at(-1);
    const paid = last && this.about(userId).opened.get(last.id)?.paid;
    if (paid && isLess(enteredOf(opened), paid)) refuse("EARLIER_MONTHS_DIFFER", `The set-up says what the company paid them up to and including ${payrollMonthLabel(opened.upTo)}, and that is less than what was approved here. Enter everything of this tax year up to and including that month, with the approved months and any final settlement.`);
  }
  /** The figures of a settlement that was paid by hand are nowhere in the program. */
  private assertEntered({ lastDay: until, paidOn }: PaidByHand, opened: Opening): void {
    const month = until.slice(0, 7);
    if (opened !== null && opened.upTo >= month) return;
    const what = `Their final settlement up to ${dayInWords(until)} was paid by hand, on ${dayInWords(paidOn)}, and the tax of the year needs its figures.`;
    if (month === this.month) refuse("EARLIER_BY_HAND", `${what} They joined again in the same month, and two employments in one month are not supported: work the rest out by hand, with a payroll professional, and leave them out here. ${NEXT_MONTH}`);
    refuse("EARLIER_BY_HAND", `${what} Enter in the set-up of this person what the company paid them in this tax year, with that settlement and any month approved here: taxable pay, professional tax and income tax, with figures up to and including ${payrollMonthLabel(month)}.`);
  }
  /** No run pays the first days of somebody who joined again in the month in which the employment of before was paid. */
  private assertFirstDays(userId: string, joinedOn: string, exits: readonly ExitFacts[]): void {
    const month = joinedOn.slice(0, 7);
    const here = this.results.get(month)?.get(userId);
    const until = here === undefined ? exits.filter((e) => isPaidByHand(e) && e.lastDay.startsWith(month)).at(-1)?.lastDay : this.about(userId).opened.get(here.id)?.lastWorkingDay;
    if (!until) return;
    const label = payrollMonthLabel(month);
    refuse("EARLIER_BY_HAND", `They joined again on ${dayInWords(joinedOn)}, and ${label} was paid for their employment up to ${dayInWords(until)}. Two employments in one month are not supported, so their pay from ${dayInWords(joinedOn)} to ${dayInWords(lastDay(month))} is worked out by hand, with a payroll professional, and the tax of the year needs it. Enter in the set-up of this person what the company paid them in this tax year, with that pay, any final settlement and any month approved here: taxable pay, professional tax and income tax, with figures up to and including ${label}.`);
  }
  private employmentsBefore(userId: string, before: readonly Stored[], exits: readonly ExitFacts[]): Employment[] {
    const { opened } = this.about(userId);
    const read = before.flatMap((r) => opened.get(r.id) ?? []);
    const ends = [...read.flatMap((o) => o.lastWorkingDay ?? []), ...exits.map((e) => e.lastDay)];
    const last = before.at(-1);
    // Paid to the end of its month, and no last working day is known.
    return employmentsOf(read.map((o) => o.joinedOn), last === undefined || ends.some((d) => d >= firstDay(last.month)) || opened.get(last.id)?.lastWorkingDay ? ends : [...ends, lastDay(last.month)]);
  }
  /** Employments of the year that ended without anything that says what was paid at the end. */
  private notSettled(exits: readonly ExitFacts[], before: readonly Stored[], opened: Opening): PersonAbout["notSettledBefore"] {
    const open = exits.filter((e) => !e.settled && e.paidOn === null && !(opened !== null && opened.upTo >= e.lastDay.slice(0, 7)) && !before.some((r) => r.month === e.lastDay.slice(0, 7)));
    return open.length === 0 ? undefined : { exitId: open.at(-1)!.id, lastDays: open.map((e) => e.lastDay) };
  }
  /** `lastMonth`: the last one with work, of somebody who has left. A later month without a result had nothing to pay. */
  of(userId: string, person: HrSalaryPersonFacts, joinedOn: string, lastMonth: string | null = null): Past {
    const { opening } = person;
    const period = insurancePeriodStart(this.month);
    // The insurance period of a March that opens a tax year began before that year.
    const start = [this.year.first, period].sort((a, b) => a.localeCompare(b))[0];
    const known = opening !== null && opening.upTo >= start && opening.upTo < this.month ? opening : null;
    const from = [start, joinedOn.slice(0, 7), known ? monthShift(known.upTo, 1) : start].sort((a, b) => a.localeCompare(b)).at(-1)!;
    const months = monthsBetween(from, monthShift(this.month, -1)).map((m) => ({ m, sums: this.isBefore(userId, m, joinedOn) ? undefined : this.results.get(m)?.get(userId) }));
    const exits = this.about(userId).exits.filter((e) => e.lastDay < joinedOn);
    const gap = months.find((x) => x.sums === undefined && (lastMonth === null || x.m <= lastMonth));
    if (gap?.m === joinedOn.slice(0, 7)) this.assertFirstDays(userId, joinedOn, exits);
    if (gap) refuse("EARLIER_MONTHS_MISSING", `There is no approved result for ${payrollMonthLabel(gap.m)}, and no figures of that time in the set-up. The tax of the year needs them.`);
    const opened = known !== null && known.upTo >= this.year.first ? known : null;
    const before = this.before(userId, joinedOn);
    this.assertSameJoining(userId, joinedOn, before);
    this.assertAllEntered(userId, opened);
    const paid = this.paidBefore(userId, before, exits.filter(isPaidByHand).at(-1), opened);
    const march = monthShift(this.year.name, -1);
    const alone = before.length > 0 || months.some((x) => x.m === march) || (opened !== null && opened.upTo >= march) ? [] : [march];
    const counted = [...alone, ...months.map((x) => x.m)].flatMap((m) => this.ofYear(m, userId) ?? []);
    const paidUntil = (of: keyof Paid) => paid?.[of] ?? (opened ? rupees(opened[of]) : 0n);
    const add = (of: keyof Paid) => counted.reduce((t, sums) => t + sums[of], paidUntil(of));
    const insured = months.some((x) => x.m >= period && x.sums?.insured === true) || (known !== null && known.upTo >= period && known.stateInsuranceInPeriod);
    const last = months.filter((x) => x.sums !== undefined).at(-1)?.sums;
    const notSettled = months.some((x) => x.sums?.approved) ? undefined : this.notSettled(exits, before, opened);
    return { earlier: { taxable: add("taxable"), professionalTax: add("professionalTax"), taxDeducted: add("taxDeducted") }, here: this.employmentsBefore(userId, before, exits), insured, bank: last?.bank ?? null, ifsc: last?.ifsc, ...(notSettled ? { notSettled } : {}) };
  }
}
const PAGE = 500;
export const openSums = (row: { id: string; sumsEnc: string | null }): ResultSums | null => {
  const text = openHrText("HrSalaryResult", row.id, "sums", row.sumsEnc);
  return text === null ? null : unpack<ResultSums>(text);
};
export type StoredRow = Pick<HrSalaryResult, "id" | "userId" | "state" | "mac" | "refusalCode" | "refusalEnc" | "inputEnc" | "resultEnc" | "sumsEnc">;
/** The results of one calculation, a page at a time. Of the sealed texts only those named with `false` are read; the others are null. */
export async function eachResult(db: Tx, calcId: string, omit: { inputEnc?: false; resultEnc?: false; sumsEnc?: false; refusalEnc?: false }, see: (rows: StoredRow[]) => void | Promise<void>, size = PAGE): Promise<void> {
  let after: string | undefined;
  for (;;) {
    const rows: Array<Omit<HrSalaryResult, "inputEnc" | "resultEnc" | "sumsEnc" | "refusalEnc">> = await db.hrSalaryResult.findMany({ where: { calcId, ...(after ? { id: { gt: after } } : {}) }, orderBy: { id: "asc" }, take: size, omit: { inputEnc: true, resultEnc: true, sumsEnc: true, refusalEnc: true, ...omit } });
    await see(rows.map((r) => ({ inputEnc: null, resultEnc: null, sumsEnc: null, refusalEnc: null, ...r })));
    if (rows.length < size) return;
    after = rows.at(-1)!.id;
  }
}
const APPROVED_STATES: ReadonlySet<string> = new Set(["APPROVED", "PAID"]);
interface HistoryOf {
  setup: SetupBook;
  /** By person, the joining day of the attendance. Without one: that of the account. */
  joined?: ReadonlyMap<string, string | null>;
  /** Of this person only, and nobody else's results are opened. */
  userId?: string;
}
/**
 * Approved months, with the approved settlements of their leavers: together they say what a person was paid. A trial also builds on earlier
 * trials, or a second month could never be tried.
 */
export async function loadHistory(db: Tx, month: string, year: TaxYear, trial: boolean, of: HistoryOf): Promise<History> {
  const { userId } = of;
  const from = [monthShift(year.name, -1), insurancePeriodStart(month)].sort((a, b) => a.localeCompare(b))[0];
  const approved = { state: { in: ["APPROVED", "PAID"] } };
  const runs = await db.hrSalaryRun.findMany({ where: { month: { gte: from, lt: month }, calcId: { not: null }, OR: [{ kind: "MONTH", liveKey: { not: null }, ...(trial ? {} : approved) }, { kind: "SETTLEMENT", ...approved }] }, select: { month: true, calcId: true, kind: true, state: true } });
  const results = new Map<string, Map<string, Kept>>();
  for (const run of runs) {
    const people = results.get(run.month) ?? new Map<string, Kept>();
    const see = (rows: ReadonlyArray<Pick<StoredRow, "id" | "userId" | "state" | "sumsEnc">>) => {
      for (const row of rows) {
        const sums = row.state === "OK" ? openSums(row) : null;
        if (sums) people.set(row.userId, { id: row.id, approved: APPROVED_STATES.has(run.state), settlement: run.kind === "SETTLEMENT", taxable: sums.taxable, professionalTax: sums.professionalTax, taxDeducted: sums.taxDeducted, taxYear: sums.taxYear, insured: sums.insured, bank: sums.bank, ifsc: sums.ifsc });
      }
    };
    if (userId === undefined) await eachResult(db, run.calcId!, { sumsEnc: false }, see);
    else see(await db.hrSalaryResult.findMany({ where: { calcId: run.calcId!, userId }, select: { id: true, userId: true, state: true, sumsEnc: true } }));
    results.set(run.month, people);
  }
  return new History(month, year, results, await loadKnown(db, month, year, results, of));
}
/** Which results have to be read as they were worked out: the last ones from before a joining day, all settlements, and the last one the figures of the set-up reach. */
function toRead(own: ReadonlyArray<Stored>, joiningDays: ReadonlyArray<string | null>, opening: Opening): Stored[] {
  const again = joiningDays.flatMap((day) => {
    const upTo = day === null ? [] : own.filter((r) => r.month <= day.slice(0, 7));
    return [...upTo.filter((r) => r.settlement || r.month === day!.slice(0, 7)), ...upTo.filter((r) => r.month < day!.slice(0, 7)).slice(-1)];
  });
  return [...again, ...(opening === null ? [] : own.filter((r) => r.approved && r.month <= opening.upTo).slice(-1))];
}
/** The joining days, the exits of the tax year, and what the results that matter were worked out with. */
async function loadKnown(db: Tx, month: string, year: TaxYear, results: ReadonlyMap<string, ReadonlyMap<string, Kept>>, { setup, joined, userId }: HistoryOf): Promise<Map<string, Known>> {
  const exits = groupBy(await acceptedExits(db, firstDay(year.first), lastDay(month), userId === undefined ? undefined : [userId]), (e) => e.userId);
  const own = new Map<string, Stored[]>();
  for (const m of [...results.keys()].sort((a, b) => a.localeCompare(b))) for (const [id, kept] of results.get(m)!) if ((kept.taxYear ?? taxYearStart(m)) === year.name) own.set(id, [...(own.get(id) ?? []), { ...kept, month: m }]);
  const ids = uniqueIds([...exits.keys(), ...own.keys()]);
  const accounts = new Map((await db.user.findMany({ where: { id: { in: ids } }, select: { id: true, joinDate: true } })).map((u) => [u.id, dayText(u.joinDate)]));
  const out = new Map(ids.map((id): [string, Known] => [id, { joinedOn: accounts.get(id) ?? null, exits: exits.get(id) ?? [], opened: new Map() }]));
  const wanted = new Map(ids.flatMap((id) => toRead(own.get(id) ?? [], [accounts.get(id) ?? null, joined?.get(id) ?? null], setup.person(id)?.opening ?? null).map((r) => [r.id, r] as const)));
  const list = [...wanted.values()];
  for (let i = 0; i < list.length; i += 100) {
    for (const row of await db.hrSalaryResult.findMany({ where: { id: { in: list.slice(i, i + 100).map((r) => r.id) } }, select: { id: true, userId: true, inputEnc: true } })) {
      const text = openHrText("HrSalaryResult", row.id, "input", row.inputEnc);
      out.get(row.userId)!.opened.set(row.id, text === null ? null : openedOf(unpack<{ input: MonthInput }>(text).input, wanted.get(row.id)!));
    }
  }
  return out;
}
const openedOf = ({ joinedOn, lastWorkingDay, tax: { earlier } }: MonthInput, kept: Kept): Opened => ({
  joinedOn,
  lastWorkingDay,
  paid: { taxable: earlier.taxable + kept.taxable, professionalTax: earlier.professionalTax + kept.professionalTax, taxDeducted: earlier.taxDeducted + kept.taxDeducted }
});

/* ---------- The month ---------- */

export const groupBy = <T>(rows: readonly T[], key: (row: T) => string): Map<string, T[]> => {
  const out = new Map<string, T[]>();
  for (const row of rows) {
    const list = out.get(key(row));
    if (list) list.push(row);
    else out.set(key(row), [row]);
  }
  return out;
};

export interface GatherOptions {
  /** With a written reason, by a note of the run. */
  leftOut?: ReadonlySet<string>;
}
interface SalaryUser {
  siteId: string | null;
  dateOfBirth: Date | null;
  hasPan: boolean;
  bank: string | null;
  ifsc: string | null;
  status: string;
  joinedOn: string | null;
  lastWorkingDay: string | null;
}
const dayText = (d: Date | null) => d?.toISOString().slice(0, 10) ?? null;
export async function loadUsers(db: Tx, ids: string[]): Promise<Map<string, SalaryUser>> {
  const [users, profiles] = await Promise.all([
    db.user.findMany({ where: { id: { in: ids } }, select: { id: true, siteId: true, dateOfBirth: true, status: true, joinDate: true, lastWorkingDate: true } }),
    db.employeeProfile.findMany({ where: { userId: { in: ids } }, select: { userId: true, panEnc: true, bankAccountIdx: true, bankIfsc: true } })
  ]);
  const profile = new Map(profiles.map((p) => [p.userId, p]));
  return new Map(users.map((u) => [u.id, { siteId: u.siteId, dateOfBirth: u.dateOfBirth, hasPan: Boolean(profile.get(u.id)?.panEnc), bank: profile.get(u.id)?.bankAccountIdx ?? null, ifsc: profile.get(u.id)?.bankIfsc ?? null, status: u.status, joinedOn: dayText(u.joinDate), lastWorkingDay: dayText(u.lastWorkingDate) }]));
}
/** The part both a run and a correction need: rules, attendance, set-up and pay of the month. */
async function monthRecords(db: Tx, month: string, only?: ReadonlySet<string>) {
  const locked = await loadLockedMonth(db, month);
  const { book, setup, legal, paid } = await openBook(db, month);
  const rows = locked.report.rows.filter((r) => !only || only.has(r.userId)).sort((a, b) => a.userId.localeCompare(b.userId));
  const ids = rows.map((r) => r.userId);
  const [users, pay] = await Promise.all([loadUsers(db, ids), loadPayRecords(db, ids, { liveKey: { not: null } })]);
  return {
    locked,
    rows,
    ids,
    month,
    setup,
    book,
    legal,
    calendar: taxCalendar(legal, paid),
    paidIn: paid(month),
    days: locked.register.days,
    report: locked.report,
    codes: new Map(locked.register.rows.map((r) => [r.userId, r.codes])),
    users,
    pay: groupBy(pay, (p) => p.userId)
  };
}

/** The claims of the batches this month's salary pays, and that no other run has paid. */
export const openExpenseBatches = (db: Tx, month: string) => db.hrExpenseBatch.findMany({ where: { salaryMonth: month, status: "OPEN", salaryRunId: null }, select: { id: true, code: true }, orderBy: { id: "asc" } });
async function loadExpenses(db: Tx, month: string): Promise<Records["expenses"]> {
  const batches = await openExpenseBatches(db, month);
  if (batches.length === 0) return new Map();
  const links = await db.hrExpenseBatchClaim.findMany({ where: { batchId: { in: batches.map((b) => b.id) }, liveKey: { not: null } }, select: { batchId: true, claimId: true } });
  const batchOf = new Map(links.map((l) => [l.claimId, l.batchId]));
  const claims = await db.hrExpenseClaim.findMany({ where: { id: { in: [...batchOf.keys()] }, status: "APPROVED" }, select: { id: true, code: true, personId: true, currency: true, total: true }, orderBy: { id: "asc" } });
  return new Map([...groupBy(claims, (c) => c.personId)].map(([userId, list]) => [userId, list.map((c) => ({ claim: c, amount: rupees(c.total === null ? "0" : moneyText(c.total, c.currency)), batchId: batchOf.get(c.id)! }))]));
}

/** With its version: any change of the declaration, also one that waits, makes a run that is not approved out of date. */
const taxUse = (record: TaxRecord | undefined): string[] => (record ? [`${record.id}:${record.version}`] : []);

export type Told = { ok: true; days: AttendanceDays } | { ok: false; code: string; reason: string };
/** The input of one person, or why there is none. */
export function factsOf(r: Records, userId: string, employed: Pick<PersonAbout, "joinedOn" | "lastWorkingDay">, told: Told, how: { leftOut: boolean; afterLeaving: boolean }): PersonFacts {
  const about: PersonAbout = { bank: r.users.get(userId)?.bank ?? null, ifsc: r.users.get(userId)?.ifsc ?? null, pay: [], payFrom: null, ...employed, opening: false, lastBank: null, lastIfsc: undefined, earlierEmployer: false, claimsHeld: false, claimsUnchecked: false, changeWaits: false };
  const items = r.items.get(userId) ?? [];
  const uses = { items: items.map((i) => `${i.id}:${i.version}`), corrections: (r.corrections.get(userId) ?? []).map((c) => `${c.id}:${c.version}`), batches: uniqueIds((r.expenses.get(userId) ?? []).map((e) => e.batchId)), tax: taxUse(r.tax.get(userId)) };
  const out = (input: MonthInput | null, refusal: Refusal | null): PersonFacts => ({ userId, input, refusal, about, uses });
  if (how.leftOut) return { ...out(null, null), uses: { items: [], corrections: [], batches: uses.batches, tax: [] } };
  const input = orRefusal(() => (told.ok ? inputOf(r, userId, told.days, about, how.afterLeaving) : refuse(told.code, told.reason)));
  return input.ok ? out(input.value, null) : out(null, input.refusal);
}

/** null: not employed on any day of the month. */
function personFacts(r: Records, row: PayrollRow, unpaidTypes: ReadonlySet<string>, leftOut: boolean): PersonFacts | null {
  const verdict = attendanceDays(row, r.codes.get(row.userId) ?? [], r.days, { unpaidTypes, absentIsUnpaid: r.report.rules.absentIsUnpaid });
  if (!verdict.ok && verdict.reason === null) return null;
  const told: Told = verdict.ok ? verdict : { ok: false, code: "ATTENDANCE", reason: verdict.reason };
  return factsOf(r, row.userId, { joinedOn: row.joinDate, lastWorkingDay: row.hr?.lastWorkingDate ?? null }, told, { leftOut, afterLeaving: false });
}

/**
 * Somebody who is not in the month and still has something open: a correction, an expense of this salary, or the rest of a loan, a recovery
 * or a payment made once. Whoever has left gets a result of their own. Nobody is passed over in silence, but for people who haven't
 * started yet: their entries wait for them.
 */
function outsideFacts(r: Records, userId: string, leftOut: boolean): PersonFacts | null {
  const user = r.users.get(userId);
  const { joinedOn = null, lastWorkingDay = null } = user ?? {};
  if (user?.status !== "INACTIVE" && joinedOn !== null && joinedOn > lastDay(r.month)) return null;
  const left = user?.status === "INACTIVE" && joinedOn !== null && lastWorkingDay !== null && lastWorkingDay < firstDay(r.month);
  const told: Told = left ? { ok: true, days: { joinedOn, lastWorkingDay, unpaid: [], undated: false } } : { ok: false, code: "NOT_IN_MONTH", reason: "The person has something open, but isn't in the attendance month and has no last working day before it. If the person has left, close their account with the last working day." };
  return factsOf(r, userId, { joinedOn, lastWorkingDay }, told, { leftOut, afterLeaving: true });
}

/** The approved run of the month before. */
export async function previousOf(db: Tx, month: string): Promise<MonthFacts["previous"]> {
  const run = await db.hrSalaryRun.findFirst({ where: { kind: "MONTH", month: monthShift(month, -1), state: { in: ["APPROVED", "PAID"] } }, select: { id: true, calcId: true, fingerprint: true } });
  return run?.calcId ? { id: run.id, calcId: run.calcId, fingerprint: run.fingerprint ?? "" } : null;
}

/** Accepted corrections of earlier months that no approved run has paid. */
export async function openCorrections(db: Tx, month: string, userId?: string) {
  const rows = await db.hrSalaryCorrection.findMany({ where: { state: "ACCEPTED", forMonth: { lt: month }, ...(userId === undefined ? {} : { userId }) }, omit: { detailsEnc: false }, orderBy: [{ forMonth: "asc" }, { id: "asc" }] });
  return rows.flatMap((c) => {
    const details = openCorrection(c);
    return details === null ? [] : [{ id: c.id, version: c.version, userId: c.userId, hands: [...(c.decidedById === null ? [] : [c.decidedById]), ...(details.hands ?? [])], diff: details.diff }];
  });
}
const JOINED_AGAIN = `Their final settlement has paid this month, and they joined again in it. Two employments in one month are not supported: work the rest out by hand, with a payroll professional, and leave them out here. ${NEXT_MONTH}`;
/**
 * What the locked month says of somebody whose settlement paid it up to `settledOn`. null: the same, so there is nothing left to pay them
 * here. `later`: the register has a day of theirs after it. An account that is opened again keeps its old last working day.
 */
function otherThanSettled(row: PayrollRow, settledOn: string, later: boolean): string | null {
  if (row.joinDate !== null && row.joinDate > settledOn) return JOINED_AGAIN;
  const last = row.hr?.lastWorkingDate ?? null;
  if (last === settledOn && !later) return null;
  if (last === settledOn) return `Their final settlement has paid this month up to ${dayInWords(settledOn)}. The locked attendance month has them employed after that day, and their account still has that last working day. No run pays the days after it by itself. If they didn't come back, close the account again, then open the month and lock it again. If they did, take the last working day out of the account, enter the day they came back as their joining day, work the rest of this month out by hand, with a payroll professional, and leave them out here. ${NEXT_MONTH}`;
  const now = last === null ? "they are still employed" : `their last working day is ${dayInWords(last)}`;
  return `Their final settlement has paid this month up to ${dayInWords(settledOn)}, and in the locked attendance month ${now}. No run pays or takes back the days between by itself. If the account is wrong, correct it, then open the month and lock it again. If it is right, work the difference out by hand, with a payroll professional, and leave them out here.`;
}
const employedAfter = (r: Records, userId: string, day: string): boolean => (r.codes.get(userId) ?? []).some((code, i) => code !== "NA" && (r.days[i] ?? "") > day);
/** They must not go unseen: neither the settlement nor this run would pay the rest. */
const notAsSettled = (r: Records, row: PayrollRow, reason: string): PersonFacts =>
  factsOf(r, row.userId, { joinedOn: row.joinDate, lastWorkingDay: row.hr?.lastWorkingDate ?? null }, { ok: false, code: "SETTLED_IN_MONTH", reason }, { leftOut: false, afterLeaving: false });
const works = (p: PersonFacts): p is PersonFacts & { input: MonthInput } => p.input !== null && !p.input.afterLeaving;
/** An account can be closed with a last working day without any exit. Nobody would miss the settlement then. */
async function nameWithoutExit(db: Tx, month: string, people: readonly PersonFacts[]): Promise<void> {
  const leavers = people.filter(works).filter((p) => p.input.lastWorkingDay !== null && p.input.lastWorkingDay <= lastDay(month) && !p.about.unsettled && !p.about.paidByHand);
  if (leavers.length === 0) return;
  const exits = await db.hrExit.findMany({ where: { userId: { in: leavers.map((p) => p.userId) }, status: { in: ["ACCEPTED", "COMPLETED"] }, erasedAt: null, lastWorkingDate: { not: null } }, select: { userId: true, lastWorkingDate: true } });
  for (const p of leavers) if (!exits.some((e) => e.userId === p.userId && dayText(e.lastWorkingDate)! >= p.input.joinedOn)) Object.assign(p.about, { unsettled: p.input.lastWorkingDay!, noExit: true });
}
/** Whoever a settlement has paid and who is at work again with the joining day of before. Said in the first month that pays them: after its approval it is answered. */
async function namePaidAgain(db: Tx, month: string, people: readonly PersonFacts[]): Promise<void> {
  const ends = await settledUntil(db, firstDay(month));
  const back = people.filter(works).filter((p) => (ends.get(p.userId) ?? "") >= p.input.joinedOn);
  if (back.length === 0) return;
  const runs = new Map((await db.hrSalaryRun.findMany({ where: { kind: "MONTH", month: { lt: month }, state: { in: ["APPROVED", "PAID"] }, calcId: { not: null } }, select: { calcId: true, month: true } })).map((r) => [r.calcId!, r.month]));
  const results = await db.hrSalaryResult.findMany({ where: { userId: { in: back.map((p) => p.userId) }, state: "OK", calcId: { in: [...runs.keys()] } }, select: { id: true, userId: true, calcId: true, inputEnc: true } });
  for (const p of back) {
    const settledTo = ends.get(p.userId)!;
    const since = results.filter((r) => r.userId === p.userId && runs.get(r.calcId)! > settledTo.slice(0, 7)).map((r) => openHrText("HrSalaryResult", r.id, "input", r.inputEnc));
    if (since.some((text) => text !== null && !unpack<{ input: MonthInput }>(text).input.afterLeaving)) continue;
    const [from, to] = [dayAfter(settledTo, 1), dayAfter(firstDay(month), -1)];
    p.about.paidAgain = { settledTo, unpaid: from <= to ? { from, to } : null };
  }
}
const dayAfter = (day: string, days: number): string => new Date(Date.parse(`${day}T00:00:00.000Z`) + days * 86_400_000).toISOString().slice(0, 10);
export const markOfRules = (legal: readonly AnyRuleEntry[]) => legal.map((e) => [e.id, e.approval.state, e.from, e.to]);

export async function gatherMonth(db: Tx, month: string, options: GatherOptions = {}): Promise<MonthFacts> {
  const trial = !(await isSalaryApprovedByProfessional());
  const base = await monthRecords(db, month);
  const year = base.calendar.yearOf(month);
  const by = base.setup.policy("WORKED_OUT_BY")!.by;
  if (by !== "OWN") throw new MonthStop("The set-up says that a provider works out this month. Only one of the two can pay a month.");
  const [items, opened, expenses, history, benefits, closings, previous, declared, settled] = await Promise.all([
    loadItems(db, { state: "ACTIVE", month: { lte: month }, erasedAt: null }),
    openCorrections(db, month),
    loadExpenses(db, month),
    loadHistory(db, month, year, trial, { setup: base.setup, joined: new Map(base.rows.map((r) => [r.userId, r.joinDate])) }),
    benefitAmounts(base.ids, month),
    openClosings(db),
    previousOf(db, month),
    loadTaxRecords(db, { taxYear: year.name }),
    settledIn(db, month)
  ]);
  const records: Records = { ...base, items: groupBy(items, (i) => i.userId), corrections: groupBy(opened, (c) => c.userId), expenses, history, benefits, tax: new Map(declared.map((d) => [d.userId, d])) };
  const unpaidTypes = new Set(base.report.leaveTypes.filter((t) => !t.isPaid).map((t) => t.code));
  const isLeftOut = (userId: string) => options.leftOut?.has(userId) ?? false;
  // Their settlement has paid this month. What it left open waits for the next one.
  const settledOn = new Map(settled.map((s) => [s.userId, s.lastDay]));
  const inMonth = base.rows.flatMap((row): PersonFacts[] => {
    const last = settledOn.get(row.userId);
    const other = last === undefined ? null : otherThanSettled(row, last, employedAfter(records, row.userId, last));
    if (last !== undefined && other === null) return [];
    if (other !== null && !isLeftOut(row.userId)) return [notAsSettled(records, row, other)];
    const facts = personFacts(records, row, unpaidTypes, isLeftOut(row.userId));
    return facts === null ? [] : [facts];
  });
  const seen = new Set([...inMonth.map((p) => p.userId), ...settledOn.keys()]);
  const outside = uniqueIds([...records.items.keys(), ...records.corrections.keys(), ...expenses.keys()]).filter((id) => !seen.has(id));
  const withUsers: Records = { ...records, users: await loadUsers(db, outside) };
  const people = [...inMonth, ...outside.flatMap((id) => outsideFacts(withUsers, id, isLeftOut(id)) ?? [])];
  const unsettled = await lastChanceToSettle(db, month, people.filter((p) => p.input !== null).map((p) => p.userId));
  for (const p of people) {
    const left = unsettled.get(p.userId);
    // An exit from before they joined belongs to an employment that is over.
    if (p.input !== null && left !== undefined && left.lastDay >= p.input.joinedOn) Object.assign(p.about, { unsettled: left.lastDay, exitId: left.exitId });
  }
  // Whoever left in an earlier month gets no pay for a day here, only what is still open.
  const working = new Map(people.flatMap((p) => (p.input === null || p.input.afterLeaving ? [] : [[p.userId, { about: p.about, joinedOn: p.input.joinedOn }]])));
  for (const { userId, lastDay: last, paidOn } of working.size === 0 ? [] : await paidByHand(db, "1900-01-01", lastDay(month), [...working.keys()])) {
    const p = working.get(userId)!;
    if (last >= p.joinedOn) p.about.paidByHand = { lastDay: last, paidOn };
  }
  await nameWithoutExit(db, month, people);
  await namePaidAgain(db, month, people);

  const here = new Set(people.filter((p) => p.uses.items.length + p.uses.corrections.length > 0).map((p) => p.userId));
  const taxed = new Set(people.filter((p) => p.input !== null).map((p) => p.userId));
  const taxRules = taxRulesOf(base.legal, base.calendar.taxedIn(month));
  const checkers = declared.filter((d) => taxed.has(d.userId)).flatMap((d) => countedTax(d, taxRules, true).hands);
  const writers = uniqueIds([...checkers, ...items.filter((i) => here.has(i.userId)).flatMap((i) => idList(i.writerIds)), ...opened.filter((c) => here.has(c.userId)).flatMap((c) => c.hands), ...closings.map((c) => c.byId)]);
  const snapshot = { id: base.locked.id, version: base.locked.version, hash: base.locked.hash };
  const payDay = base.setup.policy("PAY_DAY")!;
  return {
    month,
    paidIn: base.paidIn,
    trial,
    snapshot,
    book: base.book,
    setup: base.setup,
    people,
    writers,
    closings,
    previous,
    payDay,
    states: uniqueIds(people.flatMap((p) => (p.input ? [p.input.state.state] : []))),
    basis: pack({ month, paidIn: base.paidIn, taxYear: year, trial, engine: ENGINE_VERSION, snapshot, setup: base.setup.ids(), legal: markOfRules(base.legal), previous: previous && [previous.id, previous.fingerprint], closings: closings.map((c) => c.id), settled: settled.map((s) => s.id), people: people.map((p) => ({ ...p, about: { ...p.about } })) })
  };
}

/** For a correction: the facts of a past month as they are now. What was paid with it stays as it was. */
export async function gatherAgain(db: Tx, month: string, stored: ReadonlyMap<string, MonthInput>): Promise<{ book: RuleBook; snapshotVersion: number; inputs: Map<string, MonthInput | Refusal> }> {
  const base = await monthRecords(db, month, new Set(stored.keys()));
  const unpaidTypes = new Set(base.report.leaveTypes.filter((t) => !t.isPaid).map((t) => t.code));
  const none = new Map();
  const frozen = (userId: string) => stored.get(userId)!;
  // The figures of the year are not worked out again, and neither are the regime and the claims of then: the tax of the year is estimated anew in the current month.
  const history = { of: (userId: string) => ({ earlier: frozen(userId).tax.earlier, here: [], insured: frozen(userId).stateInsurance.coveredEarlierInPeriod, bank: null, ifsc: undefined }) } as unknown as History;
  const records: Records = { ...base, items: none, corrections: none, expenses: none, history, benefits: none, tax: none };
  const inputs = new Map<string, MonthInput | Refusal>();
  for (const row of base.rows) {
    const facts = personFacts(records, row, unpaidTypes, false);
    const kept = frozen(row.userId);
    if (facts?.input) inputs.set(row.userId, { ...facts.input, oneOffs: kept.oneOffs, expenses: kept.expenses, returned: kept.returned, corrections: kept.corrections, recoveries: kept.recoveries, loans: kept.loans, settleLoans: kept.settleLoans, tax: kept.tax });
    else inputs.set(row.userId, facts?.refusal ?? { code: "NOT_EMPLOYED", text: "The attendance month says that the person was not employed. A payroll professional must decide what to do with the pay." });
  }
  for (const userId of stored.keys()) if (!inputs.has(userId)) inputs.set(userId, { code: "NOT_IN_MONTH", text: "The person is not part of the attendance month any more." });
  return { book: base.book, snapshotVersion: base.locked.version, inputs };
}

/**
 * For the comparison of the two regimes: the next month of the tax year that isn't approved, as a whole month of the agreed pay without
 * anything special. No attendance is read and nothing is stored. `record`: what the person has declared.
 *
 * It is shown to the person, so it uses only pay that has started today: a rise is told on its first day and not here before it. And it
 * opens nobody else's results.
 */
export async function gatherEstimate(db: Tx, userId: string, month: string, record: TaxRecord | null): Promise<{ book: RuleBook; inputFor: (regime: TaxRegime) => MonthInput | Refusal }> {
  const { book, setup, legal, paid } = await openBook(db, month);
  const calendar = taxCalendar(legal, paid);
  const [users, pay, history, benefits] = [await loadUsers(db, [userId]), await loadPayRecords(db, [userId], { liveKey: { not: null }, effectiveFrom: { lte: hrToday() } }), await loadHistory(db, month, calendar.yearOf(month), false, { setup, userId }), await benefitAmounts([userId], month)];
  const none = new Map();
  const base = { month, setup, book, legal, calendar, paidIn: paid(month), days: [], codes: none, users, pay: groupBy(pay, (p) => p.userId), items: none, corrections: none, expenses: none, history, benefits };
  const user = users.get(userId);
  return {
    book,
    inputFor: (regime) => {
      const records = { ...base, tax: new Map(record ? [[userId, { ...record, regime }]] : [[userId, { ...NO_RECORD, userId, regime }]]) } as unknown as Records;
      const told: Told = user?.joinedOn ? { ok: true, days: { joinedOn: user.joinedOn, lastWorkingDay: user.lastWorkingDay, unpaid: [], undated: false } } : { ok: false, code: "NOT_IN_MONTH", reason: "There is no first day of work." };
      const { input, refusal } = factsOf(records, userId, { joinedOn: user?.joinedOn ?? null, lastWorkingDay: user?.lastWorkingDay ?? null }, told, { leftOut: false, afterLeaving: false });
      return input ?? refusal!;
    }
  };
}
const NO_RECORD: Omit<TaxRecord, "userId"> = { id: "none", taxYear: "", version: 0, submittedAt: null, openUntil: null, regime: "NEW", chosenAt: null, claims: [], previous: [], leaving: [], withdrawn: { claims: [], previous: [] } };
