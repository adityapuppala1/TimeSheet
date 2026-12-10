/**
 * Leave liability and lapse forecast (7.x): the words and small rules the screens use. Pure and
 * unit-tested (tests/unit/leave-liability.test.ts). The server computes every figure; nothing here
 * recalculates a balance.
 */
import type { CarryRule, LiabilityFiguresDto, LiabilityGroupDto, MonthForecast, MyLapseType } from "../services/leave-api";
import { formatDays } from "./leave-ui";

/** "31 Dec 2026", from a YYYY-MM-DD key. */
export function shortDate(dateKey: string): string {
  return new Date(`${dateKey}T12:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
}

/** "Dec 2026", from a YYYY-MM key. */
export function monthText(month: string): string {
  return new Date(`${month}-15T12:00:00Z`).toLocaleDateString("en-GB", { month: "short", year: "numeric", timeZone: "UTC" });
}

/** "Up to 5 days carry forward" / "Nothing carries forward". */
export function carryRuleText(rule: CarryRule): string {
  return rule.kind === "CAP" ? `Up to ${formatDays(rule.max)} carry forward` : "Nothing carries forward";
}

/**
 * The employee's one line per type: "By 31 Dec 2026: 5 days will carry forward, 7 days will lapse if
 * not used." A debt, or nothing to lapse, reads differently. Null when there is nothing worth saying.
 */
export function lapseLine(t: Pick<MyLapseType, "carryForward" | "lapse" | "debt" | "projectedYearEnd">, yearEnd: string): string | null {
  const by = `By ${shortDate(yearEnd)}`;
  if (t.debt) return `${by}: ${formatDays(Math.abs(t.projectedYearEnd))} owed will carry into next year.`;
  if (t.lapse > 0 && t.carryForward > 0) return `${by}: ${formatDays(t.carryForward)} will carry forward, ${formatDays(t.lapse)} will lapse if not used.`;
  if (t.lapse > 0) return `${by}: ${formatDays(t.lapse)} will lapse if not used. Nothing carries forward.`;
  if (t.carryForward > 0) return `${by}: ${formatDays(t.carryForward)} will carry forward. Nothing will lapse.`;
  return null;
}

/** "Start leave by 15 Dec 2026 to use them all" or, when that day has passed, the plain fact. */
export function lastDayText(lastDay: string | null, today: string): string | null {
  if (!lastDay) return null;
  if (lastDay < today) return "There are fewer working days left than days that will lapse.";
  return `Start leave by ${shortDate(lastDay)} to use them all.`;
}

/** A figure, or "—" with the reason when the group is too small. */
export function figureText(value: number | undefined, suppressed: boolean): string {
  if (suppressed || value === undefined) return "—";
  return String(Math.round(value * 100) / 100);
}

export function suppressedText(minGroupSize: number): string {
  return `Hidden: fewer than ${minGroupSize} people, and a total would describe individuals.`;
}

/** The rows a group table shows, in a stable order, with the suppressed ones last. */
export function groupRows(groups: readonly LiabilityGroupDto[]): LiabilityGroupDto[] {
  return [...groups].sort((a, b) => Number(a.suppressed) - Number(b.suppressed) || (b.lapse ?? 0) - (a.lapse ?? 0) || a.label.localeCompare(b.label));
}

export function totalsLine(t: LiabilityFiguresDto): string {
  return `${t.people} people hold ${formatDays(t.balance)} of paid leave today; by the year end ${formatDays(t.carryForward)} would carry forward and ${formatDays(t.lapse)} would lapse.`;
}

/** The bar heights of the month-by-month chart, 0-100 against the largest month. */
export function monthBars(months: readonly MonthForecast[]): Array<MonthForecast & { pct: number; lapsePct: number }> {
  const max = Math.max(1, ...months.map((m) => Math.max(0, m.available)));
  return months.map((m) => ({ ...m, pct: Math.round((Math.max(0, m.available) / max) * 100), lapsePct: Math.round((Math.max(0, m.wouldLapse) / max) * 100) }));
}

export function liabilityFilename(asOf: string | null, filtered: boolean): string {
  return `leave-liability-${asOf ?? "today"}${filtered ? "-filtered" : ""}.csv`;
}

export const isDateKey = (v: string) => /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`));
