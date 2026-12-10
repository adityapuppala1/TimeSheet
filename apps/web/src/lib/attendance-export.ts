/**
 * CSV of the Team calendar's range: one row per person (Department, Manager and Site included) with
 * attendance % and a column per day. The calendar builds it from every page of its filtered read, so
 * the file follows the active filters.
 * Escaping (quotes, leading = + - @ formula injection) is csv-export.ts#csvCell.
 */
import { toCsv } from "./csv-export";
import { csvDayLabel } from "./auto-punch-out";
import type { Cell, CellKind, PersonRollup } from "./attendance-rollup";
import { csvHours } from "./work-hours";
import type { WorkTotals } from "../services/attendance-api";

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

/** Worked-hours columns (only while that feature is on): measured days only, estimates counted apart. */
const WORK_HEADERS = ["Worked h", "Expected h", "Overtime h", "Short days", "Day-off h", "Estimated days"];

function workCells(w: WorkTotals | undefined): Array<string | number> {
  if (!w) return WORK_HEADERS.map(() => "");
  return [csvHours(w.workedMinutes), csvHours(w.expectedMinutes), csvHours(w.overtimeMinutes), w.shortDays, csvHours(w.dayOffMinutes), w.estimateDays];
}

export function teamAttendanceCsv(
  days: readonly string[],
  people: ReadonlyArray<{ id: string; name: string; org?: { department: string | null; manager: { name: string } | null; site: { name: string } | null }; work?: WorkTotals }>,
  cells: ReadonlyMap<string, readonly Cell[]>,
  rollups: ReadonlyMap<string, PersonRollup>
): string {
  const work = people.some((p) => p.work);
  const headers = ["Name", "Department", "Manager", "Site", "Attendance %", "Present", "Late", "Absent", "Leave days", "Hours", ...(work ? WORK_HEADERS : []), ...days];
  const rows = people.map((p) => {
    const r = rollups.get(p.id);
    const row = cells.get(p.id) ?? [];
    return [
      p.name,
      p.org?.department ?? "",
      p.org?.manager?.name ?? "",
      p.org?.site?.name ?? "",
      r?.pct ?? "",
      r?.present ?? "",
      r?.late ?? "",
      r?.absent ?? "",
      r?.leaveDays ?? "",
      r?.hours ?? "",
      ...(work ? workCells(p.work) : []),
      // A day whose punch-out was closed automatically is marked: its hours are an estimate.
      ...days.map((_, i) => csvDayLabel(LABEL[row[i]?.kind ?? "UNKNOWN"], row[i]?.autoClosed))
    ];
  });
  return toCsv(headers, rows);
}
