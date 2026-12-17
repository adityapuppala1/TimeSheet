/**
 * 7.6 work from home — the pure rules (no I/O), so the quarter and quota edge cases are testable
 * without a database (tests/unit/wfh-calc.test.ts). work-from-home.service.ts loads the facts.
 *
 * THE POLICY (HR application requirements §2, configurable per workspace):
 *   - office-mode employees get N working days of WFH per CALENDAR quarter (Jan-Mar, Apr-Jun,
 *     Jul-Sep, Oct-Dec); unused days do not carry into the next quarter;
 *   - a WFH day is a working day: weekends and the person's holidays are never WFH days, so a
 *     request for a Saturday or a holiday costs nothing and is refused when it costs nothing at all.
 */

export type WorkModeValue = "OFFICE" | "REMOTE" | "HYBRID";
export const WORK_MODES: readonly WorkModeValue[] = ["OFFICE", "REMOTE", "HYBRID"];

const dayMs = 86_400_000;

function addDays(dateKey: string, days: number): string {
  return new Date(new Date(`${dateKey}T00:00:00Z`).getTime() + days * dayMs).toISOString().slice(0, 10);
}

function weekday(dateKey: string): number {
  return new Date(`${dateKey}T00:00:00Z`).getUTCDay();
}

/** "2026-Q4" for any day in October-December 2026. */
export function quarterOf(dateKey: string): string {
  const month = Number(dateKey.slice(5, 7));
  return `${dateKey.slice(0, 4)}-Q${Math.floor((month - 1) / 3) + 1}`;
}

/** The first and last calendar day of a quarter key. */
export function quarterBounds(quarter: string): { from: string; to: string } {
  const year = Number(quarter.slice(0, 4));
  const q = Number(quarter.slice(-1));
  const startMonth = (q - 1) * 3 + 1;
  const from = `${year}-${String(startMonth).padStart(2, "0")}-01`;
  const nextStart = q === 4 ? `${year + 1}-01-01` : `${year}-${String(startMonth + 3).padStart(2, "0")}-01`;
  return { from, to: addDays(nextStart, -1) };
}

/** The quarters a range touches, in order (a request must touch exactly one). */
export function quartersIn(startDate: string, endDate: string): string[] {
  const out: string[] = [];
  for (let q = quarterOf(startDate); ; ) {
    out.push(q);
    const { to } = quarterBounds(q);
    if (to >= endDate || out.length > 8) break;
    q = quarterOf(addDays(to, 1));
  }
  return out;
}

/** GlobalAttendanceSettings.wfhWorkModes as stored → a clean list; NULL / junk = ["OFFICE"]. */
export function wfhModes(value: unknown): WorkModeValue[] {
  const list = Array.isArray(value) ? value.filter((v): v is WorkModeValue => WORK_MODES.includes(v as WorkModeValue)) : [];
  return list.length ? [...new Set(list)] : ["OFFICE"];
}

/** Whether a person with this work mode gets the WFH quota. No mode recorded = OFFICE. */
export function wfhEligible(workMode: WorkModeValue | null | undefined, modes: readonly WorkModeValue[]): boolean {
  return modes.includes(workMode ?? "OFFICE");
}

/**
 * The working days in [startDate, endDate]: weekdays in `workingDays` that are not the person's
 * holidays. At most 120 calendar days are walked (a WFH request is days, not months).
 */
export function wfhWorkingDays(
  startDate: string,
  endDate: string,
  rules: { workingDays: readonly number[]; isHoliday: (dateKey: string) => boolean }
): string[] {
  const out: string[] = [];
  let walked = 0;
  for (let d = startDate; d <= endDate && walked < 120; d = addDays(d, 1), walked++) {
    if (rules.workingDays.includes(weekday(d)) && !rules.isHoliday(d)) out.push(d);
  }
  return out;
}

export interface QuotaFacts {
  /** The quota for the quarter (wfhDaysPerQuarter). */
  quota: number;
  /** Days already APPROVED in the quarter. */
  approved: number;
  /** Days PENDING in the quarter. */
  pending: number;
}

/** What is left before a new request: the quota less approved and pending days (never below 0). */
export function remainingDays(f: QuotaFacts): number {
  return Math.max(0, f.quota - f.approved - f.pending);
}

export type QuotaVerdict = { ok: true; overQuota: boolean } | { ok: false; message: string };

/** A request of `days` against the quarter: within, flagged over, or refused. */
export function quotaVerdict(f: QuotaFacts, days: number, rule: "BLOCK" | "ALLOW_FLAGGED", quarter: string): QuotaVerdict {
  const left = remainingDays(f);
  if (days <= left) return { ok: true, overQuota: false };
  if (rule === "ALLOW_FLAGGED") return { ok: true, overQuota: true };
  const label = quarter.replace("-", " ");
  const waiting = f.pending ? " (including requests still waiting)" : "";
  return {
    ok: false,
    message:
      left === 0
        ? `You have used your ${f.quota} work-from-home day(s) for ${label}${waiting}.`
        : `Only ${left} work-from-home day(s) left for ${label}; this asks for ${days}.`
  };
}

/** Day keys shared by two lists (for the overlap checks). */
export function sharedDays(a: readonly string[], b: Iterable<string>): string[] {
  const set = new Set(b);
  return a.filter((d) => set.has(d));
}

/** `dayKeys` as stored (JSON) → string[] of YYYY-MM-DD. */
export function dayKeysOf(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v)) : [];
}
