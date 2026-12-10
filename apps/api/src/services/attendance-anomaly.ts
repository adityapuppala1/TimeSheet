/**
 * Attendance anomaly rules — PURE and deterministic (no AI). attendance-anomaly.service.ts loads the
 * facts, claims and notifies. Each rule compares a person with THEIR OWN recent history, never with
 * anyone else:
 *
 *   LOCATION     the latest punch (today or yesterday) is more than N km (default 5) from the median of
 *                their own punch points over the 30 days before it (at least 5 points). Coordinates are
 *                only ever used here, on the server; the alert carries the distance, never a point.
 *   PUNCH_TIME   their average punch-in over the last 7 days moved more than N minutes (default 60)
 *                from their average over the 4 weeks before (at least 3 and 8 punches).
 *   UNEXPLAINED  3 or more unexplained working days in the last 7 days, after none in the 4 weeks before.
 *   SOURCE       a punch today or yesterday through a source (web, kiosk, API ...) they did not use in
 *                the 4 weeks before (at least 5 punches then). Corrections do not count as a source.
 */
import { addDaysKey, shortDate } from "./attendance-ai-summary.js";

export type AnomalyRule = "LOCATION" | "PUNCH_TIME" | "UNEXPLAINED" | "SOURCE";
export const ANOMALY_RULES: readonly AnomalyRule[] = ["LOCATION", "PUNCH_TIME", "UNEXPLAINED", "SOURCE"];

/** One alert per person per rule in this many days (AttendanceAnomalyAlert claims). */
export const ANOMALY_COOLDOWN_DAYS = 14;
export const LOCATION_BASELINE_DAYS = 30;
export const MIN_LOCATION_POINTS = 5;
export const RECENT_DAYS = 7;
export const BASELINE_DAYS = 28;
export const MIN_RECENT_PUNCHES = 3;
export const MIN_BASELINE_PUNCHES = 8;
export const UNEXPLAINED_MIN_RECENT = 3;
export const MIN_SOURCE_BASELINE = 5;
/** Days of history the sweep loads: the recent week plus the 4-week baseline, with a day of slack. */
export const HISTORY_DAYS = RECENT_DAYS + BASELINE_DAYS + 2;

export interface GeoPunch {
  date: string;
  lat: number;
  lng: number;
}

export interface DayPoint {
  date: string;
  /** Punch-in, minutes after the person's local midnight; null when they did not punch. */
  punchMinute: number | null;
  unexplained?: boolean;
  source: string | null;
}

const EARTH_KM = 6371;
const rad = (deg: number) => (deg * Math.PI) / 180;

/** Great-circle distance in km. Pure. */
export function haversineKm(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_KM * Math.asin(Math.min(1, Math.sqrt(h)));
}

function median(values: readonly number[]): number {
  const s = [...values].sort((x, y) => x - y);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

/** The component-wise median of a person's punch points (robust to the odd trip). Null when none. Pure. */
export function medianPoint(points: ReadonlyArray<{ lat: number; lng: number }>): { lat: number; lng: number } | null {
  if (points.length === 0) return null;
  return { lat: median(points.map((p) => p.lat)), lng: median(points.map((p) => p.lng)) };
}

/** LOCATION: the latest punch today or yesterday, far from the median of the 30 days before it. Pure. */
export function locationAnomaly(punches: readonly GeoPunch[], today: string, thresholdKm: number): { date: string; km: number } | null {
  const recent = punches.filter((p) => p.date >= addDaysKey(today, -1) && p.date <= today).sort((a, b) => b.date.localeCompare(a.date))[0];
  if (!recent) return null;
  const from = addDaysKey(recent.date, -LOCATION_BASELINE_DAYS);
  const baseline = punches.filter((p) => p.date >= from && p.date < recent.date);
  if (baseline.length < MIN_LOCATION_POINTS) return null;
  const centre = medianPoint(baseline)!;
  const km = haversineKm(centre, recent);
  return km > thresholdKm ? { date: recent.date, km: Math.round(km * 10) / 10 } : null;
}

const between = (d: { date: string }, from: string, to: string) => d.date >= from && d.date <= to;
const recentWindow = (today: string) => ({ from: addDaysKey(today, -RECENT_DAYS), to: addDaysKey(today, -1) });
const baselineWindow = (today: string) => ({ from: addDaysKey(today, -(RECENT_DAYS + BASELINE_DAYS)), to: addDaysKey(today, -(RECENT_DAYS + 1)) });
const mean = (xs: readonly number[]) => xs.reduce((s, x) => s + x, 0) / xs.length;

/** PUNCH_TIME: last week's average punch-in moved more than `thresholdMin` from the 4 weeks before. Pure. */
export function punchTimeAnomaly(days: readonly DayPoint[], today: string, thresholdMin: number): { recentMinute: number; baselineMinute: number; deltaMin: number } | null {
  const r = recentWindow(today);
  const b = baselineWindow(today);
  const recent = days.filter((d) => between(d, r.from, r.to) && d.punchMinute != null).map((d) => d.punchMinute!);
  const base = days.filter((d) => between(d, b.from, b.to) && d.punchMinute != null).map((d) => d.punchMinute!);
  if (recent.length < MIN_RECENT_PUNCHES || base.length < MIN_BASELINE_PUNCHES) return null;
  const recentMinute = Math.round(mean(recent));
  const baselineMinute = Math.round(mean(base));
  const deltaMin = recentMinute - baselineMinute;
  return Math.abs(deltaMin) > thresholdMin ? { recentMinute, baselineMinute, deltaMin } : null;
}

/** UNEXPLAINED: 3+ unexplained days in the last week after none in the 4 weeks before. Pure. */
export function unexplainedAnomaly(days: readonly DayPoint[], today: string): { recent: number } | null {
  const r = recentWindow(today);
  const b = baselineWindow(today);
  const recent = days.filter((d) => between(d, r.from, r.to) && d.unexplained).length;
  const before = days.filter((d) => between(d, b.from, b.to) && d.unexplained).length;
  return recent >= UNEXPLAINED_MIN_RECENT && before === 0 ? { recent } : null;
}

/** Sources that say how someone punched. A correction is an approval, not a device. */
const IGNORED_SOURCES = new Set(["REGULARIZATION"]);

/** SOURCE: a punch today or yesterday through a source not used in the 4 weeks before. Pure. */
export function sourceAnomaly(days: readonly DayPoint[], today: string): { date: string; source: string } | null {
  const counted = days.filter((d) => d.source && !IGNORED_SOURCES.has(d.source));
  const recent = counted.filter((d) => between(d, addDaysKey(today, -1), today)).sort((a, b) => b.date.localeCompare(a.date));
  if (recent.length === 0) return null;
  const base = counted.filter((d) => between(d, addDaysKey(today, -(BASELINE_DAYS + 2)), addDaysKey(today, -2)));
  if (base.length < MIN_SOURCE_BASELINE) return null;
  const seen = new Set(base.map((d) => d.source));
  const fresh = recent.find((d) => !seen.has(d.source));
  return fresh ? { date: fresh.date, source: fresh.source! } : null;
}

const SOURCE_LABELS: Record<string, string> = {
  WEB: "the web app",
  API: "the API",
  WEBHOOK: "an integration",
  MCP: "the AI assistant",
  CSV: "an import",
  KIOSK: "a kiosk"
};

const hhmm = (minute: number) => `${String(Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`;

export type AnomalyFinding =
  | { rule: "LOCATION"; date: string; km: number }
  | { rule: "PUNCH_TIME"; recentMinute: number; baselineMinute: number; deltaMin: number }
  | { rule: "UNEXPLAINED"; recent: number }
  | { rule: "SOURCE"; date: string; source: string };

/** One factual sentence for the alert. Distances, times and counts only: never a coordinate. Pure. */
export function anomalyDetail(finding: AnomalyFinding, name: string): string {
  switch (finding.rule) {
    case "LOCATION":
      return `Punch-in ${finding.km} km from ${name}'s usual location on ${shortDate(finding.date)}.`;
    case "PUNCH_TIME": {
      const later = finding.deltaMin > 0;
      return `${name}'s punch-in averaged ${hhmm(finding.recentMinute)} over the last week, ${Math.abs(finding.deltaMin)} min ${later ? "later" : "earlier"} than the usual ${hhmm(finding.baselineMinute)}.`;
    }
    case "UNEXPLAINED":
      return `${name} has ${finding.recent} working days with nothing recorded in the last week, after none in the 4 weeks before.`;
    case "SOURCE":
      return `${name} punched in through ${SOURCE_LABELS[finding.source] ?? "a new source"} on ${shortDate(finding.date)}, a source not used in the 4 weeks before.`;
  }
}

/** Every rule that fires for one person today. `geo` is empty when location capture is off. Pure. */
export function findAnomalies(
  input: { days: readonly DayPoint[]; geo: readonly GeoPunch[]; today: string },
  cfg: { locationOn: boolean; locationKm: number; punchShiftMinutes: number }
): AnomalyFinding[] {
  const out: AnomalyFinding[] = [];
  if (cfg.locationOn) {
    const loc = locationAnomaly(input.geo, input.today, cfg.locationKm);
    if (loc) out.push({ rule: "LOCATION", ...loc });
  }
  const time = punchTimeAnomaly(input.days, input.today, cfg.punchShiftMinutes);
  if (time) out.push({ rule: "PUNCH_TIME", ...time });
  const unexplained = unexplainedAnomaly(input.days, input.today);
  if (unexplained) out.push({ rule: "UNEXPLAINED", ...unexplained });
  const source = sourceAnomaly(input.days, input.today);
  if (source) out.push({ rule: "SOURCE", ...source });
  return out;
}
