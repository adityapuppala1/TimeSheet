/** Pure helpers for the compact Insights tables (People, Leave lapse forecast). */

export type SortDir = "asc" | "desc";

export function nameMatches(name: string, query: string): boolean {
  const q = query.trim().toLowerCase();
  return q === "" || name.toLowerCase().includes(q);
}

/** Stable sort by a key; null/undefined/NaN always sort last, whichever the direction. */
export function sortRows<T>(rows: readonly T[], key: (row: T) => string | number | null | undefined, dir: SortDir): T[] {
  const sign = dir === "asc" ? 1 : -1;
  const isNull = (v: string | number | null | undefined): v is null | undefined => v == null || (typeof v === "number" && Number.isNaN(v));
  const compare = (av: string | number, bv: string | number): number => {
    if (typeof av === "string" && typeof bv === "string") return av.localeCompare(bv, undefined, { sensitivity: "base" });
    if (av === bv) return 0;
    return av < bv ? -1 : 1;
  };
  return rows
    .map((row, index) => ({ row, index, v: key(row) }))
    .sort((a, b) => {
      const av = a.v;
      const bv = b.v;
      if (isNull(av) || isNull(bv)) {
        if (isNull(av) && isNull(bv)) return a.index - b.index;
        return isNull(av) ? 1 : -1;
      }
      const c = compare(av, bv);
      return c === 0 ? a.index - b.index : c * sign;
    })
    .map((x) => x.row);
}

interface PersonFacts {
  presenceRate?: number | null;
  medianPunchMinute?: number | null;
  drifting?: boolean;
}

export function hasNoData(p: PersonFacts): boolean {
  return p.presenceRate == null && p.medianPunchMinute == null;
}

export function peopleTotals(people: readonly PersonFacts[]): { total: number; drifting: number; noData: number } {
  return { total: people.length, drifting: people.filter((p) => p.drifting).length, noData: people.filter(hasNoData).length };
}

function plural(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}

/** "24 people · 3 drifting later · 5 without data" (parts with a zero count are left out). */
export function peopleHeader(t: { total: number; drifting: number; noData: number }): string {
  const parts = [plural(t.total, "person", "people")];
  if (t.drifting > 0) parts.push(`${t.drifting} drifting later`);
  if (t.noData > 0) parts.push(`${t.noData} without data`);
  return parts.join(" · ");
}

/** A person is "too late" when the last day to start leave has passed, or is unknown while days will lapse. */
export function isTooLate(row: { lastDayToStart: string | null; totalLapse: number }, today: string): boolean {
  if (row.lastDayToStart === null) return row.totalLapse > 0;
  return row.lastDayToStart < today;
}

export function tooLateCount(rows: ReadonlyArray<{ lastDayToStart: string | null; totalLapse: number }>, today: string): number {
  return rows.filter((r) => isTooLate(r, today)).length;
}

/** `formatDays` returns the figure with its unit, e.g. "84 days". */
export function atRiskHeader(rows: ReadonlyArray<{ totalLapse: number }>, formatDays: (n: number) => string): string {
  const days = rows.reduce((s, r) => s + r.totalLapse, 0);
  return `${plural(rows.length, "person", "people")} at risk · ${formatDays(days)} would lapse`;
}

export function tooLateNote(count: number): string {
  return count === 1
    ? "For 1 person there are fewer working days left than days that will lapse."
    : `For ${count} people there are fewer working days left than days that will lapse.`;
}
