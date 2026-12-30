/**
 * Which day, result or exit belongs to which employment of a person here. Whoever is taken on again has one before their joining day and
 * one from it, and both can lie in one month: so everything is asked by the day, never by the month alone.
 */

/** In days. `from` null: not known. */
export interface Employment {
  from: string | null;
  to: string;
}
/** Is the result of this month one of an employment that ended before `joinedOn`? `lastWorkingDay`: as it was worked out with. */
export const isFromBefore = (month: string, lastWorkingDay: string | null, joinedOn: string): boolean =>
  month < joinedOn.slice(0, 7) || (month === joinedOn.slice(0, 7) && lastWorkingDay !== null && lastWorkingDay < joinedOn);

/** From the joining and the last days that are known. A last day without a joining day of its own after the last day before it: not known. */
export function employmentsOf(joiningDays: readonly string[], lastDays: readonly string[]): Employment[] {
  const ends = [...new Set(lastDays)].sort((a, b) => a.localeCompare(b));
  return ends.map((to, i) => {
    const starts = joiningDays.filter((d) => d <= to && (i === 0 || d > ends[i - 1])).sort((a, b) => a.localeCompare(b));
    return { from: starts[0] ?? null, to };
  });
}
/** Do they share a day for certain? Of an employment without a known first day only the last one is certain. */
export const sharesDay = (days: { from: string; to: string }, e: Employment): boolean => days.from <= e.to && days.to >= (e.from ?? e.to);
