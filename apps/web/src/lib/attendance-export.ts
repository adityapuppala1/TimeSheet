/**
 * CSV of the Team calendar's visible range: one row per person with attendance % and a column per day.
 * Built from the cells already on screen, so the file always matches what the viewer sees.
 * Escaping (quotes, leading = + - @ formula injection) is csv-export.ts#csvCell.
 */
import { toCsv } from "./csv-export";
import type { Cell, CellKind, PersonRollup } from "./attendance-rollup";

const LABEL: Record<CellKind, string> = {
  PRESENT: "Present",
  LATE: "Late",
  HALF: "Half day",
  ABSENT: "Absent",
  LEAVE: "On leave",
  LEAVE_PENDING: "Leave pending",
  HOLIDAY: "Holiday",
  WEEKEND: "Weekend",
  NOT_YET: "Not yet in",
  FUTURE: "Upcoming",
  UNKNOWN: "No data"
};

export function teamAttendanceCsv(
  days: readonly string[],
  people: ReadonlyArray<{ id: string; name: string }>,
  cells: ReadonlyMap<string, readonly Cell[]>,
  rollups: ReadonlyMap<string, PersonRollup>
): string {
  const headers = ["Name", "Attendance %", "Present", "Late", "Absent", "Leave days", "Hours", ...days];
  const rows = people.map((p) => {
    const r = rollups.get(p.id);
    const row = cells.get(p.id) ?? [];
    return [p.name, r?.pct ?? "", r?.present ?? "", r?.late ?? "", r?.absent ?? "", r?.leaveDays ?? "", r?.hours ?? "", ...days.map((_, i) => LABEL[row[i]?.kind ?? "UNKNOWN"])];
  });
  return toCsv(headers, rows);
}
