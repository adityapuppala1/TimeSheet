/** The exit numbers without a database (programme phase 8 D15). PURE. Days are UTC midnights, as a DATE column holds them. */
import { hrAttritionTenths, hrHideSmallCounts, type HrHiddenCounts } from "@timesheet/shared";

export interface HrNumbersPerson {
  id: string;
  joined: Date | null;
  /** null: works here. "UNKNOWN": the account ended, nobody noted when. */
  left: Date | "UNKNOWN" | null;
}
export interface HrLeaver {
  resigned: boolean;
  joined: Date | null;
  lastDay: Date;
  department: string;
}

/** Somebody works here on a day from their first to their last. An account that ended on an unknown day is never counted. */
export const headcountOn = (people: readonly HrNumbersPerson[], day: Date): number =>
  people.filter((p) => p.left !== "UNKNOWN" && p.joined !== null && p.joined <= day && (p.left === null || p.left >= day)).length;

export const leftEarly = ({ joined, lastDay }: Pick<HrLeaver, "joined" | "lastDay">): boolean =>
  joined !== null && lastDay < new Date(Date.UTC(joined.getUTCFullYear() + 1, joined.getUTCMonth(), joined.getUTCDate()));

/** Largest first, then by name. */
export function groupsOf(names: readonly string[]): HrHiddenCounts {
  const counts = new Map<string, number>();
  for (const name of names) counts.set(name, (counts.get(name) ?? 0) + 1);
  return hrHideSmallCounts([...counts].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)));
}

/**
 * Groups of a window made of half years. Two windows share a half, so counts hidden only per window could be worked out by taking
 * one window from the next. Each half is hidden on its own first, and a window is made of nothing but those results.
 */
export function groupsOfHalves(halves: ReadonlyArray<readonly string[]>): HrHiddenCounts {
  const shown = new Map<string, number>();
  let pool = 0;
  for (const names of halves) {
    const half = groupsOf(names);
    if (half.hidden) pool += names.length;
    else pool += half.others ?? 0;
    for (const { name, count } of half.items) shown.set(name, (shown.get(name) ?? 0) + count);
  }
  const items = [...shown].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
  // The pool as single people: they stay together, and the smallest group joins them when they are too few.
  return hrHideSmallCounts([...items, ...Array.from({ length: pool }, () => ({ name: "", count: 1 }))]);
}

/** `second`: the first day of the second half year of the window. */
export function leaverNumbers(leavers: readonly HrLeaver[], headcounts: readonly number[], second: Date) {
  const sum = headcounts.reduce((n, h) => n + h, 0);
  return {
    leavers: leavers.length,
    resigned: leavers.filter((l) => l.resigned).length,
    averageHeadcount: headcounts.length === 0 ? 0 : Math.round(sum / headcounts.length),
    attritionTenths: hrAttritionTenths(leavers.length, headcounts),
    early: leavers.filter(leftEarly).length,
    departments: groupsOfHalves([leavers.filter((l) => l.lastDay < second), leavers.filter((l) => l.lastDay >= second)].map((half) => half.map((l) => l.department || "No department")))
  };
}
