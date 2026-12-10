/**
 * Shift settings form rules (Workspace settings → Attendance → Shifts, components/attendance/Shifts.tsx).
 * The add form and the edit form share them, and they mirror the server's own checks
 * (apps/api attendance-shift.service.ts shiftBody / shiftAssignmentBody), which decide in the end.
 */

/** The server's bounds. */
export const SHIFT_BREAK_MAX = 720;
export const SHIFT_GRACE_MAX = 240;
export const SHIFT_NAME_MAX = 80;

/** What the shift form holds: text as typed, days as picked. */
export interface ShiftFormValues {
  name: string;
  start: string;
  end: string;
  breakMin: string;
  graceMin: string;
  days: number[];
}

/** "HH:MM" to minutes after midnight, or null. Pure. */
export function toMinute(hhmm: string): number | null {
  const m = /^(\d{2}):(\d{2})$/.exec(hhmm);
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h > 23 || min > 59) return null;
  return h * 60 + min;
}

/** "22:00" for 1320. Pure. */
export function minuteText(m: number): string {
  return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
}

/** The form's values for an existing shift (the edit form starts from them). Pure. */
export function shiftFormValuesOf(s: { name: string; startMinute: number; endMinute: number; breakMinutes: number; graceMinutes?: number; workingDays: number[] }): ShiftFormValues {
  return {
    name: s.name,
    start: minuteText(s.startMinute),
    end: minuteText(s.endMinute),
    breakMin: String(s.breakMinutes),
    graceMin: String(s.graceMinutes ?? 0),
    days: [...s.workingDays].sort((a, b) => a - b)
  };
}

/** Why the form cannot be saved yet, or null. Pure. */
export function shiftFormProblem(v: ShiftFormValues): string | null {
  if (!v.name.trim()) return "Give the shift a name.";
  if (v.name.trim().length > SHIFT_NAME_MAX) return `Keep the name under ${SHIFT_NAME_MAX} characters.`;
  const start = toMinute(v.start);
  const end = toMinute(v.end);
  if (start === null || end === null) return "Set a start and an end time.";
  if (start === end) return "A shift must not start and end at the same minute.";
  const brk = Number(v.breakMin);
  if (v.breakMin.trim() === "" || !Number.isInteger(brk) || brk < 0 || brk > SHIFT_BREAK_MAX) return `The break is a whole number of minutes, 0 to ${SHIFT_BREAK_MAX}.`;
  const grace = Number(v.graceMin);
  if (v.graceMin.trim() === "" || !Number.isInteger(grace) || grace < 0 || grace > SHIFT_GRACE_MAX) return `The grace is a whole number of minutes, 0 to ${SHIFT_GRACE_MAX}.`;
  if (v.days.length === 0) return "Pick at least one working day.";
  return null;
}

/** The request body for a valid form (call shiftFormProblem first). Pure. */
export function shiftBodyOf(v: ShiftFormValues) {
  return {
    name: v.name.trim(),
    startMinute: toMinute(v.start)!,
    endMinute: toMinute(v.end)!,
    breakMinutes: Number(v.breakMin),
    graceMinutes: Number(v.graceMin),
    workingDays: [...v.days].sort((a, b) => a - b)
  };
}

/**
 * Why an assignment's dates cannot be saved, or null. The end date is optional (open-ended); when
 * set it must not be before the start (the same day is a one-day assignment). Pure.
 */
export function assignmentRangeProblem(from: string, to: string | null | undefined): string | null {
  const day = /^\d{4}-\d{2}-\d{2}$/;
  if (!day.test(from)) return "Pick the date the shift starts.";
  if (!to) return null;
  if (!day.test(to)) return "Pick a valid end date, or leave it empty.";
  if (to < from) return "The end date must be on or after the start date.";
  return null;
}
