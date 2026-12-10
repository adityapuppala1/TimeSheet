/**
 * The "auto-closed" punch-out (7.x, api attendance-punch-out.service.ts): nobody punched out, so the
 * workspace's sweep closed the day at the shift end and marked it. Every view that shows a punch-out
 * says so with the same words, so a manager reading hours knows which ones are a guess. Pure; tested
 * in tests/unit/auto-punch-out.test.ts.
 */

export const AUTO_CLOSED_LABEL = "Auto-closed";

export const AUTO_CLOSED_TOOLTIP =
  "Nobody punched out, so the punch-out was set to the shift end automatically. The hours are an estimate until a correction is approved.";

/** "18:00 · 8h 2m" for a punch-out, with " (auto-closed)" when the sweep set it; "Not recorded" without one. */
export function punchOutLine(
  punchOutAt: string | null | undefined,
  autoClosed: boolean | undefined,
  format: { clock: (iso: string) => string; duration?: (minutes: number) => string },
  punchInAt?: string | null
): string {
  if (!punchOutAt) return "Not recorded";
  let text = format.clock(punchOutAt);
  if (punchInAt && format.duration) {
    const minutes = Math.round((Date.parse(punchOutAt) - Date.parse(punchInAt)) / 60_000);
    if (Number.isFinite(minutes) && minutes >= 0) text += ` · ${format.duration(minutes)}`;
  }
  return autoClosed ? `${text} (auto-closed)` : text;
}

/** A day's CSV label, marked when its punch-out was closed automatically (its hours are a guess). */
export function csvDayLabel(label: string, autoClosed: boolean | undefined): string {
  return autoClosed ? `${label} (auto-closed)` : label;
}

/** The manager's line under the Who's in tiles, or null when nothing was closed that day. */
export function autoClosedSummary(count: number | null | undefined): string | null {
  if (!count || count <= 0) return null;
  return count === 1 ? "1 punch-out was closed automatically on this day." : `${count} punch-outs were closed automatically on this day.`;
}

/** `?day=YYYY-MM-DD` (the auto punch-out notification's link) as a real calendar day, or null. */
export function dayParam(search: string): string | null {
  const value = new URLSearchParams(search).get("day");
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const d = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value ? value : null;
}
