/**
 * Leave liability and lapse forecast (7.x) — the PURE half. Everything here is arithmetic on facts the
 * service loads; nothing reads or writes the database, and nothing here ever produces a ledger row.
 *
 * ONE SET OF RULES. The figures are built from the same primitives the balance screen and the year-end
 * run already use, so the three always agree:
 *   - the ledger split by kind: leave-calc.ts#ledgerFactsOf (also leave.service.ts#getBalances);
 *   - accrual due by a date: leave-calc.ts#accruedThrough (also the accrual worker);
 *   - the year-end split into carry and lapse: leave-calc.ts#rolloverDeltas (the rollover itself:
 *     up to carryForwardMax carries, the rest expires, a negative balance carries in full).
 * At today's date the projected year-end equals getBalances' projectedYearEnd and the lapse equals its
 * expiringAtYearEnd (tests/unit/leave-liability.test.ts pins that).
 *
 * WHAT THE PRODUCT HAS NO RULE FOR, reported as such rather than assumed:
 *   - carried-forward days have no expiry date inside the new year (they are an ordinary part of the
 *     balance once carried): `carriedExpiry` is "NO_RULE";
 *   - no `encashable` figure is produced here: exit encashment (HR policies) is added on top by
 *     leave-liability.service.ts from leave-calc.ts#encashableSplit;
 *   - no salary or daily rate is stored: liability is in DAYS only.
 * Comp-off credits DO expire on a date (comp-off.service.ts#expireCompOffCredits): those are listed per
 * type with their date, separately from the year-end figures.
 */
import { accruedThrough, addDaysKey, leaveYearBounds, rolloverDeltas, type TypeBalanceFacts } from "./leave-calc.js";

const r2 = (n: number) => Math.round(n * 100) / 100;

export interface ForecastTypeRules {
  id: string;
  code: string;
  name: string;
  annualQuota: number;
  accrual: "YEARLY_UPFRONT" | "MONTHLY_PRORATA";
  /** 0 = nothing carries (the schema's own definition). */
  carryForwardMax: number;
  allowNegative: boolean;
  isPaid: boolean;
}

export interface ForecastInput {
  type: ForecastTypeRules;
  facts: TypeBalanceFacts;
  leaveYear: number;
  startMonth: number;
  /** The date the report is "as of", inside `leaveYear`. */
  asOf: string;
  /** The person's own today: before it, accrual is the schedule's; from it, posted accrual counts too. */
  today: string;
  /** The date accrual counts from, as the accrual worker uses it (leave-calc.ts#accrualJoinKey:
   *  User.joinDate, else createdAt; a year with accrual already posted keeps createdAt). */
  joinedKey: string | null;
  /** PENDING requests in the leave year (not yet in the ledger). */
  pendingDays: number;
  /** APPROVED requests in the leave year that start after `asOf` (already debited by the ledger). */
  scheduledDays: number;
}

export type CarryRule = { kind: "CAP"; max: number } | { kind: "NONE" };

export interface MonthForecast {
  /** YYYY-MM */
  month: string;
  /** Accrued in the leave year by the month's last day (or the year end). */
  accrued: number;
  /** Available at the month's end if nothing more is taken (pending requests counted as taken). */
  available: number;
  /** What would lapse if the year ended with `available` unused. */
  wouldLapse: number;
}

export interface TypeForecast {
  leaveTypeId: string;
  code: string;
  name: string;
  isPaid: boolean;
  leaveYear: number;
  yearEnd: string;
  /** Carried in from the previous year (CARRY_FORWARD and its corrections). */
  opening: number;
  accruedToDate: number;
  /** Leave already taken (approved and started by the as-of date) plus deductions. */
  taken: number;
  /** Approved leave that starts after the as-of date (already off the balance). */
  scheduled: number;
  adjusted: number;
  pending: number;
  /** Ledger plus accrual due by the as-of date. */
  balance: number;
  /** balance − pending: what can still be asked for. */
  available: number;
  /** Accrual still to land before the year end. */
  projectedAccrual: number;
  /** available + projectedAccrual: the balance the year end would settle if nothing more is taken. */
  projectedYearEnd: number;
  carryForward: number;
  lapse: number;
  carryRule: CarryRule;
  /** Carried days expire inside the new year? The product has no such rule. */
  carriedExpiry: "NO_RULE";
  /** A negative projection: a debt that carries in full (allowNegative types). */
  debt: boolean;
  /** The year has been closed by the rollover already: the figures describe what it settled. */
  settled: boolean;
  monthly: MonthForecast[];
}

/** "up to N days carry" or "nothing carries". Pure. */
export function carryRuleOf(carryForwardMax: number): CarryRule {
  const max = r2(Math.max(0, carryForwardMax));
  return max > 0 ? { kind: "CAP", max } : { kind: "NONE" };
}

/** The year-end split of a projected balance, by the rollover's own rule. Pure. */
export function yearEndSplit(projected: number, carryForwardMax: number): { carryForward: number; lapse: number } {
  const { carry } = rolloverDeltas(projected, carryForwardMax);
  return { carryForward: carry, lapse: projected > 0 ? r2(projected - carry) : 0 };
}

/** Last day of the calendar month `dateKey` is in. Pure. */
export function monthEndOf(dateKey: string): string {
  const y = Number(dateKey.slice(0, 4));
  const m = Number(dateKey.slice(5, 7));
  const next = m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, "0")}-01`;
  return addDaysKey(next, -1);
}

/** The month keys from `from`'s month to `to`'s month, inclusive. Pure. */
export function monthsFrom(from: string, to: string): string[] {
  const out: string[] = [];
  for (let d = `${from.slice(0, 7)}-01`; d <= to && out.length < 24; d = addDaysKey(monthEndOf(d), 1)) out.push(d.slice(0, 7));
  return out;
}

/**
 * One person's forecast for one leave type. Pure.
 *
 * The ledger is authoritative for everything that has happened; the schedule supplies accrual that is
 * due but not yet posted (or, for a past as-of date, only what was due by then). EXPIRY rows are left
 * out of the balance on purpose: they are the year-end settlement itself, so a closed year is
 * reported as what it settled rather than as zero.
 */
export function forecastType(input: ForecastInput): TypeForecast {
  const { type, facts, leaveYear, startMonth, asOf, today, joinedKey } = input;
  const bounds = leaveYearBounds(leaveYear, startMonth);
  const rules = { annualQuota: type.annualQuota, accrual: type.accrual };
  const due = (d: string) => accruedThrough(rules, leaveYear, startMonth, d, joinedKey);
  const activity = r2(facts.ledgerSum + facts.expired);
  const posted = r2(facts.accrued);
  const accruedToDate = asOf >= today ? Math.max(posted, due(asOf)) : due(asOf);
  const balance = r2(activity - posted + accruedToDate);
  const pending = r2(Math.max(0, input.pendingDays));
  const available = r2(balance - pending);
  const projectedAccrual = r2(Math.max(0, due(bounds.to) - accruedToDate));
  const projectedYearEnd = r2(available + projectedAccrual);
  const split = yearEndSplit(projectedYearEnd, type.carryForwardMax);
  const scheduled = r2(Math.max(0, input.scheduledDays));
  const monthly = monthsFrom(asOf, bounds.to).map((month) => {
    const end = monthEndOf(`${month}-01`);
    const cut = end > bounds.to ? bounds.to : end;
    const accrued = r2(Math.max(accruedToDate, due(cut)));
    const avail = r2(available + (accrued - accruedToDate));
    return { month, accrued, available: avail, wouldLapse: yearEndSplit(avail, type.carryForwardMax).lapse };
  });
  return {
    leaveTypeId: type.id,
    code: type.code,
    name: type.name,
    isPaid: type.isPaid,
    leaveYear,
    yearEnd: bounds.to,
    opening: r2(facts.carried),
    accruedToDate: r2(accruedToDate),
    taken: r2(facts.used - scheduled),
    scheduled,
    adjusted: r2(facts.adjusted),
    pending,
    balance,
    available,
    projectedAccrual,
    projectedYearEnd,
    carryForward: split.carryForward,
    lapse: split.lapse,
    carryRule: carryRuleOf(type.carryForwardMax),
    carriedExpiry: "NO_RULE",
    debt: projectedYearEnd < 0,
    settled: facts.expired !== 0,
    monthly
  };
}

/**
 * The last day a person can START leave and still use `days` before `yearEnd`: counting back working,
 * non-holiday days from the year end (a half day needs a whole day to sit in). Null when nothing
 * lapses. Pure.
 */
export function lastDayToStart(days: number, yearEnd: string, isWorkingDay: (dateKey: string) => boolean): string | null {
  if (days <= 0) return null;
  let counted = 0;
  let d = yearEnd;
  for (let i = 0; i < 800; i += 1) {
    if (isWorkingDay(d)) {
      counted += 1;
      if (counted >= days) return d;
    }
    d = addDaysKey(d, -1);
  }
  return d;
}

/** Whole days from `today` to `yearEnd` (0 on the last day itself). Pure. */
export function daysUntil(today: string, yearEnd: string): number {
  return Math.round((Date.parse(`${yearEnd}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000);
}

/**
 * The notice lead time that is due today, or null: the SMALLEST configured lead time the remaining
 * days fit inside. A workspace that switches the feature on 20 days before the year end sends the
 * 30-day notice, never a late 60-day one as well. Pure.
 */
export function dueLeadTime(daysLeft: number, leads: readonly number[]): number | null {
  if (daysLeft < 0) return null;
  const fit = leads.filter((l) => l > 0 && daysLeft <= l).sort((a, b) => a - b);
  return fit[0] ?? null;
}

/** The configured lead times, largest first, without duplicates. Pure. */
export function leadTimesOf(first: number | null | undefined, second: number | null | undefined): number[] {
  return [...new Set([first, second].filter((v): v is number => typeof v === "number" && v > 0))].sort((a, b) => b - a);
}

/* ------------------------------------------------------------------ *
 * Aggregates (days only; suppressed below the workspace's minGroupSize)
 * ------------------------------------------------------------------ */

export interface LiabilityFigures {
  people: number;
  /** Positive balances as of the date: days the organisation owes now. */
  balance: number;
  projectedYearEnd: number;
  carryForward: number;
  lapse: number;
}

export interface GroupTotal extends Partial<LiabilityFigures> {
  key: string;
  label: string;
  /** True when the group is smaller than minGroupSize: no figures, only the fact it exists. */
  suppressed: boolean;
}

export interface PersonForGroups {
  userId: string;
  types: ReadonlyArray<Pick<TypeForecast, "leaveTypeId" | "isPaid" | "balance" | "projectedYearEnd" | "carryForward" | "lapse">>;
}

/** Sums over PAID types (unpaid leave is no liability); negative balances count as zero owed. Pure. */
export function figuresOf(people: readonly PersonForGroups[]): LiabilityFigures {
  const out: LiabilityFigures = { people: people.length, balance: 0, projectedYearEnd: 0, carryForward: 0, lapse: 0 };
  for (const p of people) {
    for (const t of p.types) {
      if (!t.isPaid) continue;
      out.balance += Math.max(0, t.balance);
      out.projectedYearEnd += Math.max(0, t.projectedYearEnd);
      out.carryForward += Math.max(0, t.carryForward);
      out.lapse += t.lapse;
    }
  }
  return { people: out.people, balance: r2(out.balance), projectedYearEnd: r2(out.projectedYearEnd), carryForward: r2(out.carryForward), lapse: r2(out.lapse) };
}

/** Totals per group (department, manager, location); a group under minGroupSize shows no figures. Pure. */
export function groupTotals<P extends PersonForGroups>(people: readonly P[], groupOf: (p: P) => { key: string; label: string }, minGroupSize: number): GroupTotal[] {
  const groups = new Map<string, { label: string; members: P[] }>();
  for (const p of people) {
    const g = groupOf(p);
    const entry = groups.get(g.key) ?? { label: g.label, members: [] };
    entry.members.push(p);
    groups.set(g.key, entry);
  }
  return [...groups.entries()]
    .map(([key, g]) => (g.members.length < minGroupSize ? { key, label: g.label, suppressed: true } : { key, label: g.label, suppressed: false, ...figuresOf(g.members) }))
    .sort((a, b) => a.label.localeCompare(b.label));
}

export interface TypeTotal {
  leaveTypeId: string;
  code: string;
  name: string;
  isPaid: boolean;
  suppressed: boolean;
  people?: number;
  balance?: number;
  projectedYearEnd?: number;
  carryForward?: number;
  lapse?: number;
  peopleLapsing?: number;
}

type TotalsRow = Pick<TypeForecast, "leaveTypeId" | "code" | "name" | "isPaid" | "balance" | "projectedYearEnd" | "carryForward" | "lapse">;

/** Totals per leave type over everyone in scope who has the type; suppressed below minGroupSize. Pure. */
export function typeTotals(people: ReadonlyArray<{ types: readonly TotalsRow[] }>, minGroupSize: number): TypeTotal[] {
  const byType = new Map<string, { t: TotalsRow; rows: TotalsRow[] }>();
  for (const p of people) {
    for (const t of p.types) {
      const entry = byType.get(t.leaveTypeId) ?? { t, rows: [] };
      entry.rows.push(t);
      byType.set(t.leaveTypeId, entry);
    }
  }
  return [...byType.values()].map(({ t, rows }) => {
    const base = { leaveTypeId: t.leaveTypeId, code: t.code, name: t.name, isPaid: t.isPaid };
    if (rows.length < minGroupSize) return { ...base, suppressed: true };
    return {
      ...base,
      suppressed: false,
      people: rows.length,
      balance: r2(rows.reduce((s, r) => s + Math.max(0, r.balance), 0)),
      projectedYearEnd: r2(rows.reduce((s, r) => s + Math.max(0, r.projectedYearEnd), 0)),
      carryForward: r2(rows.reduce((s, r) => s + Math.max(0, r.carryForward), 0)),
      lapse: r2(rows.reduce((s, r) => s + r.lapse, 0)),
      peopleLapsing: rows.filter((r) => r.lapse > 0).length
    };
  });
}

/** "4 days of Privilege leave and 1.5 days of Casual leave". Pure. */
export function lapseText(types: ReadonlyArray<{ name: string; lapse: number }>): string {
  const parts = types.filter((t) => t.lapse > 0).map((t) => `${dayCount(t.lapse)} of ${t.name}`);
  if (parts.length <= 1) return parts[0] ?? "";
  return `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`;
}

/** "1 day", "0.5 day", "4 days". Pure. */
export function dayCount(n: number): string {
  const v = r2(n);
  return `${v} ${v === 1 || v === 0.5 ? "day" : "days"}`;
}

/** "31 Dec 2026". Pure. */
export function longDate(dateKey: string): string {
  return new Date(`${dateKey}T12:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
}
