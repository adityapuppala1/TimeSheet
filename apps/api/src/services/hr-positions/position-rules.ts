/** Position rules without a database (programme phase 2 D7, D10). */

const DAY_MS = 86_400_000;

export interface HrHolderFacts {
  active: boolean;
  /** A leaver's last working day. */
  lastWorkingDate: Date | null;
}

export interface HrPositionSeat {
  status: string;
  holderId: string | null;
  vacantSince: Date | null;
}

/** An OPEN position without an active holder is vacant. `since` is null when the day is not known. */
export function hrVacancyOf(p: HrPositionSeat, holder: HrHolderFacts | undefined): { vacant: boolean; since: Date | null } {
  if (p.status !== "OPEN" || (p.holderId !== null && holder?.active === true)) return { vacant: false, since: null };
  return { vacant: true, since: p.holderId === null ? p.vacantSince : (holder?.lastWorkingDate ?? null) };
}

/** Whole days, never negative. */
export function hrDaysSince(since: Date | null, today: Date): number | null {
  return since === null ? null : Math.max(0, Math.floor((today.getTime() - since.getTime()) / DAY_MS));
}

export function hrAverage(values: readonly number[]): number | null {
  return values.length === 0 ? null : Math.round((values.reduce((sum, v) => sum + v, 0) / values.length) * 10) / 10;
}

/** The nearest ancestor in `shown`. Ends on a loop, which only a hand-edited table could hold. */
export function hrVisibleParent(byId: ReadonlyMap<string, { reportsToId: string | null }>, shown: ReadonlySet<string>, id: string): string | null {
  const seen = new Set([id]);
  let at = byId.get(id)?.reportsToId ?? null;
  while (at !== null && !seen.has(at)) {
    if (shown.has(at)) return at;
    seen.add(at);
    at = byId.get(at)?.reportsToId ?? null;
  }
  return null;
}
