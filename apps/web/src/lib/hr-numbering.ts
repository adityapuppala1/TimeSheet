/** Pure helpers for Employee code numbering. The format itself is the shared formatHrEmployeeCode. */
import { formatHrEmployeeCode, hrNumberSeriesInputSchema, type HrNumberSeriesInput, type HrNumberSeriesView, type HrSeriesScope } from "@timesheet/shared";
import { fieldErrors } from "./hr-organisation";

export const HR_SERIES_LABELS: Record<HrSeriesScope, string> = {
  DEFAULT: "Default series",
  FULL_TIME: "Full time",
  PART_TIME: "Part time",
  CONTRACT: "Contract",
  INTERN: "Intern"
};

/** Stands in for the joiner's department code in the preview. */
export const DEPARTMENT_PLACEHOLDER = "DEPT";

export type SeriesDraft = Omit<HrNumberSeriesInput, "digits" | "nextNumber" | "loadedNextNumber"> & { digits: string; nextNumber: string; loadedNextNumber: number; counterYear: number | null };

export function toSeriesDraft(v: HrNumberSeriesView): SeriesDraft {
  return {
    enabled: v.enabled,
    prefix: v.prefix,
    separator: v.separator,
    yearMode: v.yearMode,
    includeDepartment: v.includeDepartment,
    digits: String(v.digits),
    nextNumber: String(v.nextNumber),
    loadedNextNumber: v.nextNumber,
    counterYear: v.counterYear,
    resetYearly: v.resetYearly
  };
}

export function parseSeriesDraft(d: SeriesDraft): { input: HrNumberSeriesInput | null; errors: Record<string, string> } {
  const whole = (s: string) => (/^\d+$/.test(s.trim()) ? Number(s.trim()) : 0);
  // The counter's year is shown, never sent.
  const fields: Partial<SeriesDraft> = { ...d };
  delete fields.counterYear;
  const parsed = hrNumberSeriesInputSchema.safeParse({ ...fields, digits: whole(d.digits), nextNumber: whole(d.nextNumber) });
  return parsed.success ? { input: parsed.data, errors: {} } : { input: null, errors: fieldErrors(parsed.error.issues) };
}

/** The joining year the preview speaks about: this year, or the counter's when January joiners were already converted. */
export const previewYear = (d: Pick<SeriesDraft, "resetYearly" | "counterYear">, thisYear: number) => (d.resetYearly ? Math.max(thisYear, d.counterYear ?? 0) : thisYear);

/** The code for the draft's next number (offset 1 = the one after), or null while a number is unreadable. */
export function seriesPreview(d: SeriesDraft, joinYear: number, offset = 0): string | null {
  const digits = Number(d.digits);
  const next = Number(d.nextNumber);
  if (!Number.isInteger(next) || next < 1 || !Number.isInteger(digits) || digits < 1 || digits > 8) return null;
  // The server restarts at 1 for a new year, unless HR sets a number now.
  const restarts = d.resetYearly && d.counterYear !== null && joinYear > d.counterYear && next === d.loadedNextNumber;
  return formatHrEmployeeCode(
    { prefix: d.prefix.trim().toUpperCase(), separator: d.separator, yearMode: d.yearMode, includeDepartment: d.includeDepartment, digits },
    { number: (restarts ? 1 : next) + offset, joinYear, departmentCode: DEPARTMENT_PLACEHOLDER }
  );
}
