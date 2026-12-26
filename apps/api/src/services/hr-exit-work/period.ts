/** Twelve whole months ending in June or December (programme phase 8 D15). */
import { hrToday } from "../hr-positions/position-shared.js";

export interface HrExitPeriod {
  /** "2026-01" and "2026-12". */
  from: string;
  to: string;
  start: Date;
  /** The last day. */
  end: Date;
}
const monthKey = (d: Date) => d.toISOString().slice(0, 7);

/** Pure. `today` decides the default: the last such period that is over. */
export function exitPeriodOf(to?: string, today: Date = hrToday()): HrExitPeriod {
  const month = to ?? lastFinished(today);
  const [year, number] = month.split("-").map(Number);
  const start = new Date(Date.UTC(year - 1, number, 1));
  const end = new Date(Date.UTC(year, number, 0));
  return { from: monthKey(start), to: monthKey(end), start, end };
}
function lastFinished(today: Date): string {
  const year = today.getUTCFullYear();
  return today.getUTCMonth() >= 6 ? `${year}-06` : `${year - 1}-12`;
}
/** The thirteen days a headcount is taken: the first of each month and the day after the end. */
export const headcountDays = (p: HrExitPeriod): Date[] => Array.from({ length: 13 }, (_, i) => new Date(Date.UTC(p.start.getUTCFullYear(), p.start.getUTCMonth() + i, 1)));
