/**
 * What the statutory bonus of an accounting year is worked out from: the approved results of its twelve months, with the corrections that
 * were paid since, the days worked in the locked attendance months, the approved legal rule, and the decisions of people. It decides
 * nothing. What is missing for everybody stops the year; what is missing for one person becomes a refusal with its reason.
 */
import type { HrSalaryBonusLine, HrSalaryBonusYear } from "@prisma/client";
import { HR_SALARY_BONUS_PART, hrSalaryBonusDecisionsSchema, INDIA_STATE_NAMES, type HrSalaryBonusDays, type HrSalaryBonusDecisions, type HrSalaryBonusLineState } from "@timesheet/shared";
import { openHrText, sealHrText } from "../hr-support/seal.js";
import { payrollMonthLabel } from "../payroll-month-guard.service.js";
import { assertBonusPercent, Explanation, isAboveBonusLimit, lastDay, openRuleBook, PayrollStop, rupees, statutoryBonus, type BonusMonth, type ExplainedLine, type MonthInput, type MonthResult, type Paise, type RuleValues } from "../salary-tax/engine/index.js";
import { loadLegalRules } from "../salary-tax/platform.js";
import { addDays, daysProblem, daysWorked, markOfUntracked, standingOfDays, type Attendance, type DaysStanding } from "./bonus-days.js";
import { monthsBetween, monthShift, pack, uniqueIds, unpack, type Tx } from "./core.js";
import { monthOf } from "./correction-chain.js";
import { openCorrection } from "./corrections-shared.js";
import { loadLockedMonth, MonthStop } from "./gather.js";
import { approvedRunsOf, openApprovedRun, type ApprovedRun, type PaidPerson } from "./outputs.js";
import { loadSetup } from "./setup.js";

export const BONUS = "HrSalaryBonusYear";
const LINE = "HrSalaryBonusLine";
type BonusRow = Pick<HrSalaryBonusYear, "id" | "decisionsEnc">;
export const sealBonusDecisions = (id: string, decisions: HrSalaryBonusDecisions) => sealHrText(BONUS, id, "decisions", JSON.stringify(decisions));
export function openBonusDecisions(row: BonusRow): HrSalaryBonusDecisions | null {
  const text = openHrText(BONUS, row.id, "decisions", row.decisionsEnc);
  return text === null ? null : hrSalaryBonusDecisionsSchema.parse(JSON.parse(text));
}
/** Decisions that named somebody, until somebody changed them. */
export interface ReplacedDecisions {
  decisions: HrSalaryBonusDecisions;
  decidedById: string | null;
  replacedById: string;
  replacedAt: string;
}
export const sealReplaced = (id: string, all: readonly ReplacedDecisions[]) => sealHrText(BONUS, id, "replaced", JSON.stringify(all));
/** From the first. */
export function openReplaced(row: Pick<HrSalaryBonusYear, "id" | "replacedEnc">): ReplacedDecisions[] {
  const text = openHrText(BONUS, row.id, "replaced", row.replacedEnc);
  return text === null ? [] : (JSON.parse(text) as ReplacedDecisions[]).map((r) => ({ ...r, decisions: hrSalaryBonusDecisionsSchema.parse(r.decisions) }));
}
export const lastMonthOf = (firstMonth: string): string => monthShift(firstMonth, 11);
/** "April 2026 to March 2027". */
export const bonusYearInWords = (firstMonth: string): string => `${payrollMonthLabel(firstMonth)} to ${payrollMonthLabel(lastMonthOf(firstMonth))}`;

/** Of one person, sealed as one. */
export interface BonusData {
  months: BonusMonth[];
  /** As the attendance months count them, days at work and paid leave, or as a person has decided. */
  daysWorked: number;
  /** Only where attendance can't tell the days, or a person has decided them. */
  days?: HrSalaryBonusDays;
  /** Where the days from when attendance was switched off are enough by themselves, whatever was decided: the attendance a decision for everybody rests on. */
  untracked?: { recorded: number; worked: number };
  bonus: Paise;
  paidDuringYear: Paise;
  toPay: Paise;
  /** Why it could not be worked out, why nothing is due, or why they are left out. */
  reason: string | null;
  steps: ExplainedLine[];
}
export interface BonusFigures {
  userId: string;
  state: HrSalaryBonusLineState;
  data: BonusData;
}
export const sealBonusData = (id: string, data: BonusData) => sealHrText(LINE, id, "data", pack(data));
export const openBonusData = (row: Pick<HrSalaryBonusLine, "id" | "dataEnc">): BonusData | null => {
  const text = openHrText(LINE, row.id, "data", row.dataEnc);
  return text === null ? null : unpack<BonusData>(text);
};

/* ---------- The twelve months ---------- */

interface OfPerson {
  months: Map<string, Omit<BonusMonth, "minimumWage">>;
  state: string;
  paidDuringYear: Paise;
}
const least = (a: Paise, b: Paise): Paise => (a < b ? a : b);
/** Without a wage of its own there is no such month: somebody who has left and got something later. */
function wagesOfMonth(month: string, { wholeMonth, socialSecurity }: MonthResult["wages"]): Omit<BonusMonth, "minimumWage"> | null {
  return wholeMonth > 0n ? { month, monthlyWages: wholeMonth, earnedWages: least(socialSecurity, wholeMonth) } : null;
}
/** What parts of the class for a bonus under the law have paid. `ours`: payments of an approved bonus of another year. */
function bonusIn(input: MonthInput, result: MonthResult, ours: ReadonlySet<string>): Paise {
  const codes = new Set([...input.pay.flatMap((p) => p.components), ...input.oneOffs].filter((p) => p.wageClass === "BONUS_BY_LAW" && !ours.has(p.code)).map((p) => p.code));
  return result.earnings.filter((e) => codes.has(e.code)).reduce((t, e) => t + e.amount, 0n);
}
function addMonth(all: Map<string, OfPerson>, month: string, { userId, input, result }: PaidPerson, ours: ReadonlySet<string>): void {
  const mine = all.get(userId) ?? { months: new Map(), state: "", paidDuringYear: 0n };
  const wages = wagesOfMonth(month, result.wages);
  if (wages) mine.months.set(month, wages);
  // The last month says where they work.
  mine.state = input.state.state;
  mine.paidDuringYear += bonusIn(input, result, ours);
  all.set(userId, mine);
}
/** A month that was corrected and paid counts as it is right now. Whoever has a correction nobody has finished waits for it. */
async function correct(db: Tx, all: Map<string, OfPerson>, months: readonly string[]): Promise<Map<string, string>> {
  const rows = await db.hrSalaryCorrection.findMany({ where: { forMonth: { in: [...months] }, userId: { in: [...all.keys()] }, state: { in: ["PROPOSED", "ACCEPTED", "PAID"] } }, omit: { detailsEnc: false }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] });
  const paidAt = new Map((await db.hrSalaryRun.findMany({ where: { id: { in: uniqueIds(rows.flatMap((r) => r.inRunId ?? [])) } }, select: { id: true, approvedAt: true } })).map((r) => [r.id, r.approvedAt?.getTime() ?? 0]));
  const at = (r: (typeof rows)[number]) => paidAt.get(r.inRunId ?? "") ?? 0;
  const refused = new Map<string, string>();
  for (const r of rows.filter((x) => x.state !== "PAID")) refused.set(r.userId, `A correction of ${payrollMonthLabel(r.forMonth)} is not decided or not paid yet. Finish it first: it can change the wages of the year.`);
  for (const r of rows.filter((x) => x.state === "PAID").sort((a, b) => at(a) - at(b))) {
    const details = openCorrection(r);
    if (details === null) {
      refused.set(r.userId, `The correction of ${payrollMonthLabel(r.forMonth)} can't be read any more.`);
      continue;
    }
    const wages = wagesOfMonth(r.forMonth, monthOf(details).wages);
    if (wages) all.get(r.userId)!.months.set(r.forMonth, wages);
    else all.get(r.userId)!.months.delete(r.forMonth);
  }
  return refused;
}
/** Every month needs its approved run, or the year would be too low without a word. */
async function runsOfYear(db: Tx, months: readonly string[]): Promise<ApprovedRun[]> {
  const runs = await approvedRunsOf(db, months);
  const missing = months.filter((m) => !runs.some((r) => r.month === m && r.kind === "MONTH"));
  if (missing.length > 0) throw new MonthStop(`There is no approved salary run here for ${missing.map(payrollMonthLabel).join(", ")}. The bonus of a year needs all twelve months.`);
  return runs;
}

/* ---------- The bonus ---------- */

interface Rule {
  values: RuleValues<"BONUS">;
  work: (person: { months: BonusMonth[]; daysWorked: number }, explain: Explanation) => Paise;
}
/** The approved rule on the last day of the year, and the percent people have decided. */
async function ruleOf(lastMonth: string, percent: string | null): Promise<Rule> {
  const on = lastDay(lastMonth);
  const legal = await loadLegalRules();
  try {
    const book = openRuleBook(legal);
    const { values } = book.one("BONUS", "IN", on, on);
    const rate = percent ?? values.leastPercent;
    // Refused for everybody at once when the percent lies outside the rule.
    assertBonusPercent(values, rate);
    return { values, work: (person, explain) => statutoryBonus({ book, on, ...person, percent: rate }, explain) };
  } catch (error) {
    if (error instanceof PayrollStop) throw new MonthStop(error.message);
    throw error;
  }
}
/** Why this percent can't be decided on for a year. null: it can, or there is no approved rule yet, which the calculation says by itself. */
export async function bonusPercentProblem(firstMonth: string, percent: string | null): Promise<string | null> {
  if (percent === null) return null;
  const legal = await loadLegalRules();
  const on = lastDay(lastMonthOf(firstMonth));
  try {
    assertBonusPercent(openRuleBook(legal).one("BONUS", "IN", on, on).values, percent);
    return null;
  } catch (error) {
    if (error instanceof PayrollStop) return error.code === "INPUT_INVALID" ? error.message : null;
    throw error;
  }
}
const NOTHING: BonusData = { months: [], daysWorked: 0, bonus: 0n, paidDuringYear: 0n, toPay: 0n, reason: null, steps: [] };

/** The lowest wage by law is asked for only when it can change the figure: above the amount the bonus is worked out on. */
function minimumFor(rule: Rule, mine: OfPerson, decisions: HrSalaryBonusDecisions, personal: string | null): Paise | string {
  const counts = [...mine.months.values()].some((m) => m.monthlyWages > rupees(rule.values.calculatedUpTo) && m.monthlyWages <= rupees(rule.values.eligibleUpTo));
  if (!counts) return 0n;
  const amount = personal ?? decisions.minimumWages.find((w) => w.state === mine.state)?.amount;
  return amount === undefined ? `Enter the minimum wage for ${INDIA_STATE_NAMES[mine.state] ?? mine.state}: the wages of this person lie above the amount the bonus is worked out on.` : rupees(amount);
}
const takenText = (takeOff: boolean) => (takeOff ? "Taken off, by a written decision. Never more than the bonus." : "Not taken off, by a written decision.");
/** null: whoever earns above the limit in every month gets none, however many days they worked. */
const standingFor = (mine: OfPerson, days: Attendance | undefined, rule: Rule): DaysStanding | null => (isAboveBonusLimit(rule.values, [...mine.months.values()]) ? null : standingOfDays(days, [...mine.months.keys()], rule.values.leastDaysWorked));
/** The first step is the bonus itself. */
const whyNothing = (bonus: Paise, steps: readonly ExplainedLine[]): string => (bonus > 0n ? "The bonus that was paid during the year is not less than this one." : (steps[0]?.how ?? ""));
type ForEverybody = Parameters<typeof daysWorked>[3];
function figuresFor(userId: string, mine: OfPerson, days: Attendance | undefined, rule: Rule, decisions: HrSalaryBonusDecisions, everybody: ForEverybody, stopped: string | undefined): BonusFigures {
  const special = decisions.people.find((p) => p.userId === userId);
  if (special?.leftOut) return { userId, state: "LEFT_OUT", data: { ...NOTHING, reason: special.note } };
  const refused = (reason: string): BonusFigures => ({ userId, state: "REFUSED", data: { ...NOTHING, reason } });
  if (stopped !== undefined) return refused(stopped);
  if (mine.months.size === 0) return { userId, state: "NONE", data: { ...NOTHING, reason: "No wages of a month in this year, only something paid later." } };
  const asked = rule.values.leastDaysWorked;
  const standing = standingFor(mine, days, rule);
  const { worked, told, unknown } = standing === null ? { worked: days?.recorded ?? 0, unknown: null } : daysWorked(standing, asked, special?.days ?? null, everybody);
  if (unknown !== null) return { userId, state: "DAYS_UNKNOWN", data: { ...NOTHING, daysWorked: worked, days: told, reason: unknown } };
  const minimumWage = worked < asked ? 0n : minimumFor(rule, mine, decisions, special?.minimumWage ?? null);
  if (typeof minimumWage === "string") return refused(minimumWage);
  const months = [...mine.months.values()].sort((a, b) => a.month.localeCompare(b.month)).map((m) => ({ ...m, minimumWage }));
  const explain = new Explanation();
  try {
    const bonus = rule.work({ months, daysWorked: worked }, explain);
    const taken = decisions.paidDuringYear.takeOff ? least(mine.paidDuringYear, bonus) : 0n;
    if (mine.paidDuringYear > 0n) explain.add("PAID_DURING_YEAR", "Bonus paid during the year", takenText(decisions.paidDuringYear.takeOff), taken);
    const toPay = bonus - taken;
    const reason = toPay > 0n ? null : whyNothing(bonus, explain.lines);
    return { userId, state: toPay > 0n ? "DUE" : "NONE", data: { months, daysWorked: worked, ...(told ? { days: told } : {}), bonus, paidDuringYear: mine.paidDuringYear, toPay, reason, steps: explain.lines } };
  } catch (error) {
    if (error instanceof PayrollStop) return refused(error.message);
    throw error;
  }
}

/** The bonus is paid under a pay line, and only its approved class makes sure that it is no wage for other contributions. */
async function assertPart(db: Tx, payMonth: string, lastMonth: string): Promise<void> {
  if (payMonth <= lastMonth) throw new MonthStop("The bonus is paid after the end of its year. Choose a later month of payment.");
  const setup = await loadSetup(db, payMonth);
  if (setup.part(HR_SALARY_BONUS_PART)?.wageClass !== "BONUS_BY_LAW") throw new MonthStop(`The set-up of ${payrollMonthLabel(payMonth)} needs an approved pay part "${HR_SALARY_BONUS_PART}" with the class for a bonus under the law.`);
}

interface YearFacts {
  all: Map<string, OfPerson>;
  days: Map<string, Attendance>;
  stopped: Map<string, string>;
  rule: Rule;
  /** Whom a decision for everybody would settle, if nothing were decided about them. */
  untracked: Map<string, NonNullable<BonusData["untracked"]>>;
  mark: string;
}
async function factsOfYear(db: Tx, firstMonth: string, percent: string | null): Promise<YearFacts> {
  const lastMonth = lastMonthOf(firstMonth);
  const months = monthsBetween(firstMonth, lastMonth);
  const rule = await ruleOf(lastMonth, percent);
  const runs = await runsOfYear(db, months);
  const ours = new Set((await db.hrSalaryBonusLine.findMany({ where: { itemId: { not: null } }, select: { itemId: true } })).map((l) => `ONCE:${l.itemId}`));
  const [all, days] = [new Map<string, OfPerson>(), new Map<string, Attendance>()];
  for (const run of runs) for (const person of (await openApprovedRun(run)).people) addMonth(all, run.month, person, ours);
  for (const month of months) addDays(days, month, await loadLockedMonth(db, month));
  const stopped = await correct(db, all, months);
  const untracked: YearFacts["untracked"] = new Map();
  for (const [userId, mine] of all) {
    const standing = mine.months.size === 0 ? null : standingFor(mine, days.get(userId), rule);
    if (standing !== null && standing.withUntracked !== null) untracked.set(userId, { recorded: standing.told.recorded, worked: standing.withUntracked });
  }
  return { all, days, stopped, rule, untracked, mark: markOfUntracked([...untracked].map(([userId, u]) => ({ userId, ...u }))) };
}
/** Everybody who was paid in the year, by person. The same records and decisions give the same figures. */
export async function gatherBonus(db: Tx, { firstMonth }: Pick<HrSalaryBonusYear, "firstMonth">, decisions: HrSalaryBonusDecisions): Promise<BonusFigures[]> {
  await assertPart(db, decisions.payMonth, lastMonthOf(firstMonth));
  const { all, days, stopped, rule, untracked, mark } = await factsOfYear(db, firstMonth, decisions.percent);
  let everybody: ForEverybody = "NONE";
  if (decisions.everybody) everybody = decisions.everybody.mark === mark ? "HOLDS" : "CHANGED";
  return uniqueIds(all.keys()).map((userId) => {
    const figures = figuresFor(userId, all.get(userId)!, days.get(userId), rule, decisions, everybody, stopped.get(userId));
    const open = untracked.get(userId);
    return open ? { ...figures, data: { ...figures.data, untracked: open } } : figures;
  });
}
const sameDays = (a: DaysChoice | undefined, b: DaysChoice): boolean => a !== undefined && a.worked === b.worked && a.recorded === b.recorded && a.withoutRecord === b.withoutRecord && a.workedOnDayOff === b.workedOnDayOff;
type DaysChoice = NonNullable<HrSalaryBonusDecisions["people"][number]["days"]>;
/**
 * Why days can't be decided like that. Only what is new is held against the attendance: an earlier decision that no longer fits doesn't stop
 * a change of the percent, and the calculation asks for it again.
 */
export async function bonusDaysProblem(db: Tx, firstMonth: string, before: HrSalaryBonusDecisions | null, next: HrSalaryBonusDecisions, nameOf: (userId: string) => string): Promise<string | null> {
  const fresh = next.people.flatMap((p) => (p.days && !sameDays(before?.people.find((b) => b.userId === p.userId)?.days ?? undefined, p.days) ? [{ userId: p.userId, days: p.days }] : []));
  const forAll = next.everybody && next.everybody.mark !== before?.everybody?.mark ? next.everybody : null;
  if (fresh.length === 0 && forAll === null) return null;
  const { all, days, rule, untracked, mark } = await factsOfYear(db, firstMonth, next.percent);
  if (forAll !== null && untracked.size === 0) return "Nobody's days worked depend on months in which attendance was switched off, so there is nothing to decide for everybody.";
  if (forAll !== null && forAll.mark !== mark) return "The attendance or the pay of the year has changed since this was opened. Work the year out again and decide from that.";
  for (const p of fresh) {
    const mine = all.get(p.userId);
    if (mine === undefined || mine.months.size === 0) return `${nameOf(p.userId)} has no wages in this year, so there are no days to decide.`;
    const standing = standingFor(mine, days.get(p.userId), rule);
    const problem = standing === null ? `The wages of ${nameOf(p.userId)} are above the limit for the bonus in every month, so their days worked change nothing.` : daysProblem(nameOf(p.userId), standing, p.days);
    if (problem !== null) return problem;
  }
  return null;
}
