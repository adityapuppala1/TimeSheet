/** Pure rules of the roster screens: the unsaved cells over a board, what a cell reads as, and what publishing changes. */
import {
  ROSTER_CELL_LABELS,
  ROSTER_WARNING_LABELS,
  rosterPlannedShift,
  rosterWeekday,
  type RosterBoard,
  type RosterBoardDay,
  type RosterCellKind,
  type RosterPublishedCell,
  type RosterShift,
  type RosterWarning
} from "@timesheet/shared";
import { minuteText } from "../../../lib/shift-form";

export interface CellEdit {
  personId: string;
  date: string;
  kind: RosterCellKind;
  shiftId: string | null;
}
/** Unsaved cells of one week, by `person|date`. */
export type Edits = Record<string, CellEdit>;
export const cellKey = (personId: string, date: string) => `${personId}|${date}`;

/** A day equal to what is published is no draft. */
function draftOf(day: RosterBoardDay, edit: CellEdit): RosterBoardDay["draft"] {
  const published = day.published;
  const same =
    (edit.kind === "USUAL" && published === null) ||
    (edit.kind === "OFF" && published?.kind === "OFF") ||
    (edit.kind === "SHIFT" && published?.kind === "SHIFT" && published.shift.id === edit.shiftId);
  return same ? null : { kind: edit.kind, shiftId: edit.shiftId };
}

/** The board as it reads with the unsaved cells on it. A locked day keeps what the server says. */
export function applyEdits(board: RosterBoard, edits: Edits): RosterBoard {
  return {
    ...board,
    people: board.people.map((p) => ({
      ...p,
      days: p.days.map((d) => {
        const edit = edits[cellKey(p.id, d.date)];
        return edit && !d.locked ? { ...d, draft: draftOf(d, edit) } : d;
      })
    }))
  };
}

/** The unsaved cells the board can still take: people and open days that are there now. */
export function usableEdits(board: RosterBoard, edits: Edits): CellEdit[] {
  const open = new Set(board.people.flatMap((p) => p.days.filter((d) => !d.locked).map((d) => cellKey(p.id, d.date))));
  return Object.values(edits).filter((e) => open.has(cellKey(e.personId, e.date)));
}

export const timesText = (s: Pick<RosterShift, "startMinute" | "endMinute">) => `${minuteText(s.startMinute)}–${minuteText(s.endMinute)}`;
export const timesWords = (s: Pick<RosterShift, "startMinute" | "endMinute">) => `${minuteText(s.startMinute)} to ${minuteText(s.endMinute)}`;

export interface CellFace {
  name: string;
  times: string;
  tone: "shift" | "off" | "usual";
}

const OFF_FACE: CellFace = { name: ROSTER_CELL_LABELS.OFF, times: "", tone: "off" };

/** What a person's day reads as on the board. */
export function cellFace(day: RosterBoardDay, shifts: readonly RosterShift[]): CellFace {
  const kind: RosterCellKind = day.draft?.kind ?? day.published?.kind ?? "USUAL";
  if (kind === "OFF") return OFF_FACE;
  const planned = rosterPlannedShift(day, shifts);
  if (kind === "USUAL") {
    if (planned === null) return OFF_FACE;
    return { name: ROSTER_CELL_LABELS.USUAL, times: planned === "WORKSPACE" ? "Normal hours" : timesText(planned), tone: "usual" };
  }
  if (planned === null || planned === "WORKSPACE") return { name: "Shift", times: "", tone: "shift" };
  return { name: planned.name, times: timesText(planned), tone: "shift" };
}

export const AWAY_TEXT = { PENDING: "Away, not approved", HALF: "Half day away", FULL: "Away" } as const;

const utc = (day: string) => new Date(`${day}T00:00:00Z`);
const fmt = (day: string, options: Intl.DateTimeFormatOptions) => utc(day).toLocaleDateString("en-GB", { ...options, timeZone: "UTC" });
/** "Tue 29 Dec" */
export const dayText = (day: string) => `${fmt(day, { weekday: "short" })} ${fmt(day, { day: "numeric", month: "short" })}`;
export const weekdayShort = (day: string) => fmt(day, { weekday: "short" });
export const dayOfMonth = (day: string) => fmt(day, { day: "numeric" });
export const isWeekend = (day: string) => [0, 6].includes(rosterWeekday(day));
/** "28 December to 3 January" */
export const weekRange = (first: string, last: string) => `${fmt(first, { day: "numeric", month: "long" })} to ${fmt(last, { day: "numeric", month: "long" })}`;

/** How many are planned on a shift that day, counted as the warnings count them. */
export function plannedOn(board: RosterBoard, shiftId: string, date: string): number {
  return board.people.filter((p) =>
    p.days.some((d) => {
      if (d.date !== date || d.away === "FULL" || d.holiday) return false;
      const planned = rosterPlannedShift(d, board.shifts);
      return planned !== null && planned !== "WORKSPACE" && planned.id === shiftId;
    })
  ).length;
}

export function warningText(w: RosterWarning, board: RosterBoard): string {
  if (w.code === "TOO_FEW") {
    const shift = board.shifts.find((s) => s.id === w.shiftId)?.name ?? "A shift";
    return `${ROSTER_WARNING_LABELS.TOO_FEW}: ${shift} has ${w.have ?? 0} of ${w.need ?? 0}`;
  }
  const name = board.people.find((p) => p.id === w.personId)?.name ?? "Somebody";
  const words = ROSTER_WARNING_LABELS[w.code];
  return `${name}: ${words.charAt(0).toLowerCase()}${words.slice(1)}`;
}

export interface PersonChange {
  personId: string;
  name: string;
  lines: string[];
}

/** What publishing would change, per person: the days that carry a draft. */
export function publishChanges(board: RosterBoard): PersonChange[] {
  return board.people
    .map((p) => ({
      personId: p.id,
      name: p.name,
      lines: p.days
        .filter((d) => d.draft !== null && !d.locked)
        .map((d) => {
          const face = cellFace(d, board.shifts);
          const times = face.times ? `, ${face.times}` : "";
          return `${dayText(d.date)}: ${face.name}${times}`;
        })
    }))
    .filter((c) => c.lines.length > 0);
}

export const countDays = (changes: PersonChange[]) => changes.reduce((n, c) => n + c.lines.length, 0);
export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** A published day in words, for swaps and the employee's week. */
export function publishedText(cell: RosterPublishedCell): { name: string; times: string } {
  if (cell.kind === "OFF") return { name: ROSTER_CELL_LABELS.OFF, times: "No work" };
  return { name: cell.shift.name, times: timesWords(cell.shift) };
}
