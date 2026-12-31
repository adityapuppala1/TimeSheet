/** The pure parts of the phone's timesheet pages: a week's days, its sums, which day is short. Tests: tests/unit/phone-timesheet.test.ts. */
import { formatLocale } from "../../../lib/format";

export interface TimeRow {
  id: string;
  userId?: string | null;
  user?: { id?: string | null; name?: string | null } | null;
  workDate: string;
  totalHours: number | string | null | undefined;
  status: string;
  projectId?: string | null;
  project?: { name?: string | null } | null;
}

/** What attendance knows about one day. `undefined` means nothing is known, never "nothing expected". */
export interface KnownDay {
  status: string;
  work?: { state: string; workedMinutes: number | null; expectedMinutes: number } | null;
}

export const dayKeyOf = (row: { workDate: string }) => String(row.workDate).slice(0, 10);
const round = (n: number) => Math.round(n * 100) / 100;
/** 7.5 → "7.5h", 7.25 → "7.25h". */
export const hoursText = (n: number) => `${round(n)}h`;

/** Hours that stand: a refused entry is meant to be logged again, so it is not counted twice. */
export const standingHours = (rows: readonly TimeRow[]) => round(rows.filter((r) => r.status !== "REJECTED").reduce((sum, r) => sum + Number(r.totalHours ?? 0), 0));

/** Monday to Friday, and a weekend day when it has something to show or is expected at work. */
export function stripDays(week: readonly string[], rows: readonly TimeRow[], known: (day: string) => KnownDay | undefined, selected: string): string[] {
  return week.filter((day, i) => i < 5 || day === selected || rows.some((r) => dayKeyOf(r) === day) || (known(day)?.work?.expectedMinutes ?? 0) > 0);
}

/** What a day is measured against: the time at work when the punches measured it, else what was expected. */
export function dayTarget(day: KnownDay | undefined): { hours: number; kind: "worked" | "expected" } | null {
  const work = day?.work;
  if (!work) return null;
  if (work.state === "MEASURED" && work.workedMinutes) return { hours: round(work.workedMinutes / 60), kind: "worked" };
  return work.expectedMinutes > 0 ? { hours: round(work.expectedMinutes / 60), kind: "expected" } : null;
}

export interface ShortDay {
  day: string;
  logged: number;
  /** Missing hours; null when only "nothing is logged" is known. */
  short: number | null;
  target: { hours: number; kind: "worked" | "expected" } | null;
}

/** Days before today with less logged than worked or expected. Today is still going on. */
export function shortDays(week: readonly string[], rows: readonly TimeRow[], known: (day: string) => KnownDay | undefined, today: string): ShortDay[] {
  const out: ShortDay[] = [];
  for (const day of week) {
    if (day >= today) continue;
    const info = known(day);
    if (!info || info.status === "WEEKEND" || info.status === "HOLIDAY" || info.status === "LEAVE") continue;
    const logged = standingHours(rows.filter((r) => dayKeyOf(r) === day));
    const target = dayTarget(info);
    if (target && logged < target.hours - 0.01) out.push({ day, logged, short: round(target.hours - logged), target });
    else if (!target && logged === 0) out.push({ day, logged, short: null, target });
  }
  return out;
}

export interface ProjectSum {
  id: string;
  name: string;
  total: number;
  byDay: Record<string, number>;
}

export function projectSums(rows: readonly TimeRow[]): ProjectSum[] {
  const map = new Map<string, ProjectSum>();
  for (const r of rows) {
    if (r.status === "REJECTED") continue;
    const id = r.projectId ?? r.project?.name ?? "";
    const sum = map.get(id) ?? { id, name: r.project?.name ?? "No project", total: 0, byDay: {} };
    const hours = Number(r.totalHours ?? 0);
    sum.total = round(sum.total + hours);
    sum.byDay[dayKeyOf(r)] = round((sum.byDay[dayKeyOf(r)] ?? 0) + hours);
    map.set(id, sum);
  }
  return [...map.values()].sort((a, b) => b.total - a.total);
}

/** A calendar day ("YYYY-MM-DD") in words. Read as UTC so that no zone moves it. */
export const dayWords = (day: string, options: Intl.DateTimeFormatOptions) =>
  new Date(`${day}T00:00:00Z`).toLocaleDateString(formatLocale(), { ...options, timeZone: "UTC" });
export const weekWords = (from: string, to: string) => `${dayWords(from, { day: "numeric", month: "short" })} to ${dayWords(to, { day: "numeric", month: "short" })}`;
