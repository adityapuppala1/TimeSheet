/** A clock time in a time zone, and the instant it means (programme phase 4 D6). */
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

function partsIn(at: Date, timeZone: string): Record<string, string> {
  const format = new Intl.DateTimeFormat("en-GB", { timeZone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
  return Object.fromEntries(format.formatToParts(at).map((p) => [p.type, p.value]));
}

/** "2027-01-11T10:00" as it reads on a clock there. */
export function clockIn(at: Date, timeZone: string): string {
  const p = partsIn(at, timeZone);
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
}

/** null: a clock change skips this time. A time that comes twice is the first of the two. */
export function instantOf(clock: string, timeZone: string): Date | null {
  const asUtc = Date.parse(`${clock}:00.000Z`);
  const offsetAt = (at: number) => Date.parse(`${clockIn(new Date(at), timeZone)}:00.000Z`) - at;
  const found = [asUtc - DAY, asUtc + DAY].map((at) => asUtc - offsetAt(at)).filter((at) => clockIn(new Date(at), timeZone) === clock);
  return found.length === 0 ? null : new Date(Math.min(...found));
}

const longDay = (at: Date, timeZone: string) => new Intl.DateTimeFormat("en-GB", { timeZone, weekday: "long", day: "numeric", month: "long", year: "numeric" }).format(at).replace(",", "");

/** "Monday 11 January 2027, 10:00 to 11:00 (Asia/Kolkata)" */
export function whenText(startsAt: Date, endsAt: Date, timeZone: string): string {
  return `${longDay(startsAt, timeZone)}, ${clockIn(startsAt, timeZone).slice(11)} to ${clockIn(endsAt, timeZone).slice(11)} (${timeZone})`;
}

/** The first and the last instant of the day it is now in a time zone. */
export function dayAround(now: Date, timeZone: string): { from: Date; to: Date } {
  const day = clockIn(now, timeZone).slice(0, 10);
  const next = new Date(Date.parse(`${day}T00:00:00.000Z`) + DAY).toISOString().slice(0, 10);
  // Where midnight itself is skipped the day starts an hour later.
  const start = (d: string) => instantOf(`${d}T00:00`, timeZone) ?? instantOf(`${d}T01:00`, timeZone) ?? new Date(`${d}T00:00:00.000Z`);
  return { from: start(day), to: start(next) };
}
