/**
 * Employee code numbering, the pure half (programme phase 1 D5). The preview and the conversion both go through
 * hrCodeCandidates, so what HR sees is what the conversion would take.
 */
import { formatHrEmployeeCode, type HrNumberSeriesInput, type HrSeriesScope } from "@timesheet/shared";

export interface HrSeriesRow extends HrNumberSeriesInput {
  scope: HrSeriesScope;
  counterYear: number | null;
}

/** The enabled series for the employment type, else the enabled DEFAULT one, else null: codes are not automatic. */
export function applicableHrSeries<T extends { scope: string; enabled: boolean }>(rows: readonly T[], employmentType: string | null): T | null {
  const enabled = (scope: string) => rows.find((r) => r.scope === scope && r.enabled) ?? null;
  return (employmentType === null ? null : enabled(employmentType)) ?? enabled("DEFAULT");
}

/** A joiner of a year before the counter's (December's joiner converted after January's). Their year's sequence is over for the
 *  counter, so the code comes from the numbers used that year (hrLateYearCandidate) and the counter does not move. */
export function isHrLateYear(series: Pick<HrSeriesRow, "resetYearly" | "counterYear">, joinYear: number): boolean {
  return series.resetYearly && series.counterYear !== null && joinYear < series.counterYear;
}

/** What every code of this series and year starts with. */
export function hrCodeYearStem(series: HrSeriesRow, joinYear: number): string {
  const year = series.yearMode === "YY" ? String(joinYear).slice(-2) : String(joinYear);
  return [series.prefix, year].filter((part) => part !== "").join(series.separator) + series.separator;
}

/** The number after the highest one used that year, or the lowest free one when the digits have run out. `usedCodes` start with
 *  the stem; one of another shape was typed by hand and is not counted. */
export function hrLateYearCandidate(series: HrSeriesRow, input: { joinYear: number; departmentCode: string | null }, usedCodes: readonly string[]): HrCodeCandidate | null {
  const stemLength = hrCodeYearStem(series, input.joinYear).length;
  // With no separator only this series' own digit count tells a department code from the number.
  const tail = series.separator === "" ? new RegExp(`^[A-Za-z0-9]{0,8}?(\\d{${series.digits}})$`) : new RegExp(`^(?:[A-Za-z0-9]{1,8}${series.separator})?(\\d{1,8})$`);
  const used = new Set(usedCodes.flatMap((code) => tail.exec(code.slice(stemLength))?.[1] ?? []).map(Number));
  const limit = 10 ** series.digits - 1;
  let number = [...used].reduce((a, b) => Math.max(a, b), 0) + 1;
  if (number > limit) {
    number = 1;
    while (used.has(number)) number++;
    if (number > limit) return null;
  }
  return { code: formatHrEmployeeCode(series, { number, ...input }), number, counterYear: series.counterYear };
}

/** Where the counter stands for this joining year. A yearly series restarts at 1 for a LATER year than its counter's. The first
 *  code adopts its joining year without restarting. */
function counterFor(series: HrSeriesRow, joinYear: number): { start: number; counterYear: number | null } {
  if (!series.resetYearly) return { start: series.nextNumber, counterYear: series.counterYear };
  if (series.counterYear === null) return { start: series.nextNumber, counterYear: joinYear };
  return joinYear > series.counterYear ? { start: 1, counterYear: joinYear } : { start: series.nextNumber, counterYear: series.counterYear };
}

export interface HrCodeCandidate {
  code: string;
  number: number;
  counterYear: number | null;
}

/** `count` codes to try, `offset` numbers after the series' next one. Fewer (or none) once the digits run out. */
export function hrCodeCandidates(series: HrSeriesRow, input: { joinYear: number; departmentCode: string | null }, offset: number, count: number): HrCodeCandidate[] {
  const { start, counterYear } = counterFor(series, input.joinYear);
  const last = Math.min(start + offset + count - 1, 10 ** series.digits - 1);
  const out: HrCodeCandidate[] = [];
  for (let number = start + offset; number <= last; number++) out.push({ code: formatHrEmployeeCode(series, { number, ...input }), number, counterYear });
  return out;
}
