/**
 * Provident fund, pension and insurance contributions of one person for one month.
 *
 * A month is cut wherever the rule changes and wherever a membership begins. Each piece uses its own ceiling, reduced to its days, and
 * the pieces are added exactly. Rounding comes once, at the end, for each contribution. The employer's PF share is what is left of the
 * employer's whole contribution after the pension part.
 */
import { dayAfter, firstDay, lastDay, type Day, type Month } from "./dates.js";
import { daysBetween, shareOf, type DayWeights } from "./day-shares.js";
import { PayrollStop, requireInput } from "./errors.js";
import type { Explanation } from "./explain.js";
import { fraction, multiply, percent, round, rupees, showValue, smaller, ZERO, add, type Fraction, type Paise } from "./money.js";
import type { RuleBook, RulePart } from "./rule-book.js";

export interface ProvidentFundFacts {
  /** The first day of membership. null: not a member. */
  memberFrom: Day | null;
  pensionFrom: Day | null;
  /** Why somebody within the ceiling is not a member (or not in the pension scheme). A stated reason, never a guess. */
  notMemberReason?: string;
  notInPensionReason?: string;
  /** Contributions on the whole wage, above the ceiling. */
  employeeOnFullWages: boolean;
  employerOnFullWages: boolean;
  /** The old option for a pension on higher wages. It is not supported and stops the calculation. */
  higherPension: boolean;
}

export interface ProvidentFundInput {
  book: RuleBook;
  month: Month;
  facts: ProvidentFundFacts;
  /** Earned in the month, in the sense of the wage definition. */
  wages: Paise;
  /** For a whole month without absence: decides who must be a member. */
  fullMonthWages: Paise;
  weights: DayWeights;
  /** The person's first and last day of employment. null: stays. Both cut the month in the same way. */
  joinedOn: Day;
  lastWorkingDay: Day | null;
}

/** Who, and on which days: what the employer's part needs beside the wages. */
export type EmployerDays = Pick<ProvidentFundInput, "facts" | "weights" | "joinedOn" | "lastWorkingDay">;
type Days = EmployerDays & Pick<ProvidentFundInput, "book" | "month">;

/** The wages each contribution was worked out on, up to its ceiling, to the paisa. Zero: no such contribution. */
export interface ProvidentFundWages {
  own: Paise;
  employer: Paise;
  pension: Paise;
  insurance: Paise;
}
export const NO_FUND_WAGES: ProvidentFundWages = { own: 0n, employer: 0n, pension: 0n, insurance: 0n };
export interface ProvidentFundResult {
  wages: ProvidentFundWages;
  employee: Paise;
  employerFund: Paise;
  pension: Paise;
  insurance: Paise;
  admin: Paise;
}

interface Piece {
  part: RulePart<"PROVIDENT_FUND">;
  from: Day;
  to: Day;
  inPension: boolean;
  wages: Fraction;
  /** The part of a ceiling this piece may use. */
  ceilingShare: Fraction;
}

const later = (a: Day, b: Day) => (a > b ? a : b);
const sooner = (a: Day, b: Day) => (a < b ? a : b);
/** The days of the month that count: a member and employed. `from` after `to`: none. */
const memberDaysOf = ({ month, joinedOn, lastWorkingDay }: Days, memberFrom: Day) => ({
  start: later(later(memberFrom, joinedOn), firstDay(month)),
  end: lastWorkingDay === null ? lastDay(month) : sooner(lastWorkingDay, lastDay(month))
});
const said = (reason: string | undefined) => (reason ?? "").trim() !== "";

/** Refuses facts that contradict the ceiling, instead of leaving somebody out in silence. */
function checkMembership({ facts, fullMonthWages }: ProvidentFundInput, latest: RulePart<"PROVIDENT_FUND">, isMember: boolean, end: Day): void {
  const { wageCeiling, pensionCeiling } = latest.entry.values;
  if (facts.higherPension) throw new PayrollStop("NEEDS_DECISION", "A pension on higher wages is not supported.");
  requireInput(facts.memberFrom !== null || facts.pensionFrom === null, "Somebody who is not a PF member can't be in the pension scheme.");
  if (facts.memberFrom === null || !isMember) {
    if (fullMonthWages <= rupees(wageCeiling) && !said(facts.notMemberReason)) throw new PayrollStop("NEEDS_DECISION", "The person is not a member of the provident fund in this month, and the set-up needs a reason for that.");
    return;
  }
  requireInput(facts.pensionFrom === null || facts.pensionFrom >= facts.memberFrom, "The pension membership can't begin before the PF membership.");
  const outside = facts.pensionFrom === null || facts.pensionFrom > end;
  if (outside && fullMonthWages <= rupees(pensionCeiling) && !said(facts.notInPensionReason)) throw new PayrollStop("NEEDS_DECISION", "The person is not in the pension scheme in this month, and the set-up needs a reason for that.");
}

function piecesOf({ month, facts, wages, weights }: Days & Pick<ProvidentFundInput, "wages">, parts: ReadonlyArray<RulePart<"PROVIDENT_FUND">>, { start, end }: { start: Day; end: Day }): Piece[] {
  const memberDays = daysBetween(start, end);
  const monthLength = daysBetween(firstDay(month), lastDay(month));
  const pieces: Piece[] = [];
  for (const part of parts) {
    if (part.to < start || part.from > end) continue;
    const last = sooner(part.to, end);
    let from = later(part.from, start);
    const cut = facts.pensionFrom !== null && facts.pensionFrom > from && facts.pensionFrom <= last ? facts.pensionFrom : null;
    const ends = cut === null ? [last] : [dayBefore(cut, from), last];
    for (const to of ends) {
      const base = part.entry.values.partMonthCeiling === "WHOLE" ? memberDays : monthLength;
      pieces.push({
        part,
        from,
        to,
        inPension: facts.pensionFrom !== null && facts.pensionFrom <= from,
        wages: multiply(fraction(wages), shareOf(weights, month, from, to)),
        ceilingShare: fraction(daysBetween(from, to), base)
      });
      from = dayAfter(to);
    }
  }
  return pieces;
}
/** The day before `cut`, found forwards from `from`, which lies before it. */
function dayBefore(cut: Day, from: Day): Day {
  let day = from;
  while (dayAfter(day) < cut) day = dayAfter(day);
  return day;
}

const capped = (piece: Piece, ceiling: string): Fraction => smaller(piece.wages, multiply(fraction(rupees(ceiling)), piece.ceilingShare));
const employerBaseOf = (piece: Piece, facts: ProvidentFundFacts): Fraction => (facts.employerOnFullWages ? piece.wages : capped(piece, piece.part.entry.values.wageCeiling));

export function providentFund(input: ProvidentFundInput, explain: Explanation): ProvidentFundResult {
  const { book, month, facts } = input;
  const parts = book.parts("PROVIDENT_FUND", "IN", firstDay(month), lastDay(month));
  const latest = parts[parts.length - 1];
  if (parts.length > 1 && parts.some((p) => p.entry.values.midMonth === "REFUSE")) throw new PayrollStop("RULE_CHANGES_MID_MONTH", `The provident fund rule changes on ${latest.from}, inside the month, and splitting the month is not approved.`);
  const span = memberDaysOf(input, facts.memberFrom ?? firstDay(month));
  const isMember = facts.memberFrom !== null && span.start <= span.end;
  checkMembership(input, latest, isMember, span.end);
  const none = { wages: NO_FUND_WAGES, employee: 0n, employerFund: 0n, pension: 0n, insurance: 0n, admin: 0n };
  if (!isMember) {
    const why = said(facts.notMemberReason) ? facts.notMemberReason : "the wages are above the ceiling";
    explain.add("PF_NONE", "Provident fund", `Not a member: ${why}.`, 0n, [latest.entry]);
    return none;
  }

  const pieces = piecesOf(input, parts, span);
  const rules = [...new Set(pieces.map((p) => p.part.entry))];
  const rounding = latest.entry.values.rounding;
  const totals = { employee: ZERO, employer: ZERO, pension: ZERO, insurance: ZERO, admin: ZERO };
  const bases = { ...totals };
  const how: Record<keyof typeof totals, string[]> = { employee: [], employer: [], pension: [], insurance: [], admin: [] };
  const count = (key: keyof typeof totals, piece: Piece, rate: string, on: Fraction) => {
    totals[key] = add(totals[key], multiply(on, percent(rate)));
    bases[key] = add(bases[key], on);
    const days = pieces.length > 1 ? ` (${piece.from} to ${piece.to})` : "";
    how[key].push(`${rate}% of ${showValue(on)}${days}`);
  };
  for (const piece of pieces) {
    const v = piece.part.entry.values;
    const onCeiling = capped(piece, v.wageCeiling);
    count("employee", piece, v.employeePercent, facts.employeeOnFullWages ? piece.wages : onCeiling);
    const employerBase = employerBaseOf(piece, facts);
    count("employer", piece, v.employerPercent, employerBase);
    if (piece.inPension) count("pension", piece, v.pensionPercent, capped(piece, v.pensionCeiling));
    count("insurance", piece, v.insurancePercent, capped(piece, v.insuranceCeiling));
    count("admin", piece, v.adminPercent, employerBase);
  }

  const line = (key: keyof typeof totals, code: string, label: string) => explain.add(code, label, `${how[key].join(" + ") || "Not in the pension scheme"} = ${showValue(totals[key])}, rounded.`, round(totals[key], rounding), rules);
  const employee = line("employee", "PF_EMPLOYEE", "Provident fund, own share");
  const employer = line("employer", "PF_EMPLOYER_ALL", "Provident fund, employer's whole contribution");
  const pension = line("pension", "PF_PENSION", "Pension scheme, taken out of the employer's contribution");
  const employerFund = explain.add("PF_EMPLOYER_FUND", "Provident fund, employer's share", "The employer's whole contribution less the pension part.", employer - pension, rules);
  const insurance = line("insurance", "PF_INSURANCE", "Insurance scheme, employer");
  const admin = line("admin", "PF_ADMIN", "Administrative charges, employer");
  const base = (key: keyof typeof bases) => round(bases[key], { unit: "0.01", mode: "HALF_UP" });
  return { wages: { own: base("employee"), employer: base("employer"), pension: base("pension"), insurance: base("insurance") }, employee, employerFund, pension, insurance, admin };
}

/**
 * The employer's own contribution when the rule for wages counts it among the excluded payments. Each then depends on the other: the
 * contribution is a share of the wages, and the wages can hold a part of the contribution. Beginning at zero both only rise, by less each
 * time, until the rounded amount stays the same. The month is cut as for the contributions themselves, so both give one amount.
 */
export function employerContribution(input: Days, wagesWith: (employerPf: Paise) => Paise): Paise {
  const { book, month, facts } = input;
  if (facts.memberFrom === null) return 0n;
  const span = memberDaysOf(input, facts.memberFrom);
  if (span.start > span.end) return 0n;
  const parts = book.parts("PROVIDENT_FUND", "IN", firstDay(month), lastDay(month));
  const { rounding } = parts[parts.length - 1].entry.values;
  let now = 0n;
  for (;;) {
    const pieces = piecesOf({ ...input, wages: wagesWith(now) }, parts, span);
    const next = round(pieces.reduce((t, p) => add(t, multiply(employerBaseOf(p, facts), percent(p.part.entry.values.employerPercent))), ZERO), rounding);
    if (next <= now) return now;
    now = next;
  }
}

/** The charge of an establishment for a month has a least amount. Returns what the people's shares fall short of it. */
export function adminShortfall(book: RuleBook, month: Month, peoplesCharges: Paise): Paise {
  const least = rupees(book.parts("PROVIDENT_FUND", "IN", lastDay(month), lastDay(month))[0].entry.values.adminMinimum);
  return peoplesCharges < least ? least - peoplesCharges : 0n;
}
