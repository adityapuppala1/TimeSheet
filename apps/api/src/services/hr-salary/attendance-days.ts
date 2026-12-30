/** Pure: the unpaid days of one person from the row of a locked month and its register. */
import type { MonthInput } from "../salary-tax/engine/index.js";

export interface AttendanceRow {
  joinDate: string | null;
  calendarDays: number;
  notApplicable: number;
  lossOfPayDays: number;
  hr?: { lastWorkingDate: string | null };
}
export interface AttendanceDays {
  joinedOn: string;
  lastWorkingDay: string | null;
  unpaid: MonthInput["unpaid"];
  /** Some unpaid days have no date of their own (late marks, a weekend taken as leave). They count on the last days worked. */
  undated: boolean;
}
export type AttendanceVerdict = { ok: true; days: AttendanceDays } | { ok: false; reason: string } | { ok: false; reason: null };

const HALF_LEAVE = /^L:(.+)\/2\+(.+)$/;
/** Unpaid halves of one day by its register code. */
function unpaidHalves(code: string, unpaidTypes: ReadonlySet<string>, absentIsUnpaid: boolean): number {
  const absent = (c: string, halves: number) => (c === "A" && absentIsUnpaid ? halves : 0);
  const half = HALF_LEAVE.exec(code);
  if (half) return (unpaidTypes.has(half[1]) ? 1 : 0) + absent(half[2], 1);
  if (code.startsWith("L:")) return unpaidTypes.has(code.slice(2)) ? 2 : 0;
  return absent(code, 2);
}

/** `reason: null`: not employed on any day of the month, so not part of the run. */
export function attendanceDays(row: AttendanceRow, codes: readonly string[], days: readonly string[], rules: { unpaidTypes: ReadonlySet<string>; absentIsUnpaid: boolean }): AttendanceVerdict {
  const no = (reason: string): AttendanceVerdict => ({ ok: false, reason });
  if (codes.length !== days.length || days.length !== row.calendarDays) return no("The register of the month doesn't fit its summary.");
  const employed = days.filter((_, i) => codes[i] !== "NA");
  if (employed.length === 0) return { ok: false, reason: null };
  if (row.joinDate === null) return no("There is no joining date.");
  const { joinDate: joinedOn } = row;
  const lastWorkingDay = row.hr?.lastWorkingDate ?? null;
  const counted = days.filter((d) => d >= joinedOn && (lastWorkingDay === null || d <= lastWorkingDay));
  if (counted.length !== row.calendarDays - row.notApplicable || counted.length !== employed.length || counted.some((d, i) => d !== employed[i])) return no("The days employed in the attendance month don't fit the joining and the last working day. If the person has left, their account has to be closed with that last working day. If not, open the month and lock it again.");

  const total = row.lossOfPayDays * 2;
  if (!Number.isInteger(total) || total < 0) return no("The unpaid days hold less than half a day. Put the attendance month right first.");
  const halves = new Map(days.map((d, i) => [d, unpaidHalves(codes[i], rules.unpaidTypes, rules.absentIsUnpaid)]));
  let rest = total - [...halves.values()].reduce((a, b) => a + b, 0);
  if (rest < 0) return no("The register shows more unpaid days than the summary of the month.");
  const undated = rest > 0;
  for (const day of [...employed].reverse()) {
    const more = Math.min(rest, 2 - halves.get(day)!);
    halves.set(day, halves.get(day)! + more);
    rest -= more;
  }
  if (rest > 0) return no("There are more unpaid days than days employed.");
  const unpaid = [...halves].flatMap(([day, n]): MonthInput["unpaid"] => (n === 0 ? [] : [{ day, part: n === 2 ? "FULL" : "HALF" }]));
  return { ok: true, days: { joinedOn, lastWorkingDay, unpaid, undated } };
}
