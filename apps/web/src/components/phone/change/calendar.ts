/** Which day a window falls on, and how it reads, in UTC like the desktop calendar. */
const DAY_MS = 86_400_000;

export function onDay(start: string, end: string, day: Date): boolean {
  return Date.parse(start) < day.getTime() + DAY_MS && Date.parse(end) > day.getTime();
}

/** "22:00 – 23:00", with the day where the window crosses midnight. */
export function utcSpan(start: string, end: string): string {
  const [a, b] = [new Date(start).toISOString(), new Date(end).toISOString()];
  const same = a.slice(0, 10) === b.slice(0, 10);
  const stamp = (v: string) => (same ? v.slice(11, 16) : `${v.slice(5, 10)} ${v.slice(11, 16)}`);
  return `${stamp(a)} – ${stamp(b)}`;
}
