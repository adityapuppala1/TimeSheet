/**
 * The one rule for "closed on time", shared by the goals' ON_TIME_RATE and the work facts of a review: closed by the planned
 * endDate, falling back to the SLA-derived `dueAt` when the ticket was never scheduled. Tickets with neither date are left out
 * rather than counted as on time.
 */
const dayFloor = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();

export interface ClosedTicket {
  closedAt: Date | null;
  endDate: Date | null;
  dueAt: Date | null;
}

function closedOnTime(t: ClosedTicket): boolean {
  if (t.closedAt === null) return false;
  // endDate is a DATE column: closing any time that day is on time, so compare days.
  if (t.endDate) return dayFloor(t.closedAt) <= dayFloor(t.endDate);
  return t.dueAt !== null && t.closedAt <= t.dueAt;
}

/** Whole percent of the dated tickets, or null when none had a date. */
export function onTimeShare(closed: readonly ClosedTicket[]): number | null {
  const dated = closed.filter((t) => t.endDate ?? t.dueAt);
  if (dated.length === 0) return null;
  return Math.round((dated.filter(closedOnTime).length / dated.length) * 100);
}
