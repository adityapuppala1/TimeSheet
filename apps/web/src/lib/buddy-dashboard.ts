/**
 * WHAT: "Usage and health" of Buddy Chat in words, with no React in it. The rules come from packages/shared/src/buddy-dashboard.ts:
 * null is "Not known" and never 0, "FEW" is "Fewer than 5", and a total says how many days it leaves out.
 */
import { BUDDY_FEW_PEOPLE, type BuddyCompared, type BuddyDashboard, type BuddyDashboardDay, type BuddyDelivery, type BuddyDuration, type BuddyFigure, type BuddyHealthState, type BuddyKeysState, type BuddyPeopleFigure, type BuddyTotal } from "@timesheet/shared";
import { computeTrend, type Trend } from "./trend";

export const NOT_KNOWN = "Not known";
const FEWER = `Fewer than ${BUDDY_FEW_PEOPLE}`;
const count = (n: number) => n.toLocaleString("en-US");
const days = (n: number) => `${n} ${n === 1 ? "day" : "days"}`;

export function figureText(value: BuddyFigure): string {
  if (value === null) return NOT_KNOWN;
  return value === "FEW" ? FEWER : count(value);
}

/** "12% of the people who may use it. 7 days before: 41." */
export function peopleHint(figure: BuddyPeopleFigure, before: string): string {
  // Nothing of this period was counted yet, so there is nothing before it either.
  if (figure.count === null) return "Counted after one full day.";
  const share = typeof figure.percent === "number" ? `${figure.percent}% of the people who may use it. ` : "";
  return `${share}${before}: ${figureText(figure.before).toLowerCase()}.`;
}
export const peopleTrend = (figure: BuddyPeopleFigure): Trend | null => (typeof figure.count === "number" && typeof figure.before === "number" ? computeTrend(figure.count, figure.before, null) : null);

/** Which days a total leaves out, or "" when it has them all. */
export function leftOut(total: BuddyTotal): string {
  const parts = [];
  if (total.hiddenDays) parts.push(`${days(total.hiddenDays)} hidden for fewer than ${BUDDY_FEW_PEOPLE} people`);
  if (total.unknownDays) parts.push(`${days(total.unknownDays)} not known`);
  return parts.join("; ");
}
export const totalText = (total: BuddyTotal) => (total.total === null ? NOT_KNOWN : count(total.total));
export function comparedHint({ now, before }: BuddyCompared): string {
  const missing = before.total === null ? "" : leftOut(before);
  const aside = missing && ` (${missing})`;
  const here = leftOut(now);
  return [here && `${here}.`, `Period before: ${totalText(before).toLowerCase()}${aside}.`].filter(Boolean).join(" ");
}
/** Only for two periods with all their days: otherwise the missing days would look like a change. */
export function comparedTrend({ now, before }: BuddyCompared, higherIsBetter: boolean | null): Trend | null {
  const whole = (t: BuddyTotal) => t.total !== null && !t.hiddenDays && !t.unknownDays;
  return whole(now) && whole(before) ? computeTrend(now.total!, before.total!, higherIsBetter) : null;
}

const lengthText = (ms: number) => {
  if (ms < 1000) return `${ms} ms`;
  const seconds = Number((ms / 1000).toFixed(1));
  return seconds === 1 ? "1 second" : `${seconds} seconds`;
};
export const durationText = (duration: BuddyDuration) => ("overMs" in duration ? `over ${lengthText(duration.overMs)}` : `under ${lengthText(duration.underMs)}`);
export const deliveryText = (delivery: BuddyDelivery | null) => (delivery ? `95 of 100 ${durationText(delivery.most)}, half ${durationText(delivery.half)}` : NOT_KNOWN);

export function sizeText(bytes: number): string {
  const units = ["bytes", "KB", "MB", "GB", "TB"];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return `${unit && value < 10 ? value.toFixed(1) : Math.round(value)} ${units[unit]}`;
}
export function storageText({ usedBytes, planBytes, percent }: BuddyDashboard["storage"]): string {
  if (usedBytes === null) return NOT_KNOWN;
  if (planBytes === null) return `About ${sizeText(usedBytes)}`;
  const share = percent === null ? "" : ` (${percent}%)`;
  return `About ${sizeText(usedBytes)} of ${sizeText(planBytes)}${share}`;
}

export const STATE_TEXT: Record<BuddyHealthState, string> = {
  WORKING: "Working",
  ATTENTION: "Needs attention",
  NOT_WORKING: "Not working",
  OFF: "Off",
  UNKNOWN: "Not known: nobody has checked in the last minutes"
};
export const KEYS_TEXT: Record<BuddyKeysState, string> = { OPEN: "Working", WRONG: "Don't open the chats", MISSING: "Not on this server", NOT_MADE: "Not needed yet" };
export function cleanUpText(cleanUp: BuddyDashboard["health"]["cleanUp"]): { value: string; hint: string } {
  if (!cleanUp) return { value: "Not run yet", hint: "It deletes old messages every night." };
  const at = momentText(cleanUp.finishedAt);
  if (!cleanUp.ok) return { value: "Failed", hint: `Last night: ${at}.` };
  return cleanUp.unfinished ? { value: "Partly done", hint: `${at}. The next night goes on.` } : { value: "Done", hint: `${at}.` };
}

export const momentText = (iso: string) => new Date(iso).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
export const sinceText = (since: string | null) => (since ? `Since ${momentText(since)}` : "Just found");
/** `day` is a calendar day of the server, not a moment: it must not move with this browser's time zone. */
export const dayText = (day: string) => new Date(`${day}T00:00:00Z`).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });

/* ---------- By day ---------- */

export const MEASURES = [
  { id: "active", label: "People active" },
  { id: "messages", label: "Messages" },
  { id: "failedSends", label: "Failed sends" },
  { id: "reconnects", label: "Reconnects" },
  { id: "storageBytes", label: "Storage" },
  { id: "delivery", label: "Delivery time" }
] as const;
export type MeasureId = (typeof MEASURES)[number]["id"];

export interface DayPoint {
  day: string;
  label: string;
  /** null: hidden or not known. `text` says which. */
  value: number | null;
  few: boolean;
  text: string;
  /** The last entry of the series: today, which is not over and is in no total. */
  today: boolean;
}
export function pointsOf(series: readonly BuddyDashboardDay[], measure: MeasureId): DayPoint[] {
  return series.map((d, i) => {
    const today = i === series.length - 1;
    const at = { day: d.day, label: today ? `${dayText(d.day)} (today, so far)` : dayText(d.day), today };
    if (measure === "delivery") return { ...at, value: null, few: false, text: deliveryText(d.delivery) };
    if (measure === "storageBytes") return { ...at, value: d.storageBytes, few: false, text: d.storageBytes === null ? NOT_KNOWN : `About ${sizeText(d.storageBytes)}` };
    const figure = d[measure];
    return { ...at, value: typeof figure === "number" ? figure : null, few: figure === "FEW", text: figure === "FEW" ? `${FEWER} people` : figureText(figure) };
  });
}
/** One sentence for the whole chart. */
export function chartSummary(points: readonly DayPoint[], label: string): string {
  const known = points.filter((p) => p.value !== null);
  if (!known.length) return `${label}: no day can be shown.`;
  const most = known.reduce((a, b) => (b.value! > a.value! ? b : a));
  const missing = points.length - known.length;
  const without = missing ? ` ${days(missing)} not shown.` : "";
  return `${label}: highest on ${most.label}, ${most.text.toLowerCase()}.${without}`;
}
/** Nothing was ever counted. */
export const nothingCounted = (d: BuddyDashboard) => d.countedAt === null && d.series.every((s) => s.active === null && s.messages === null && s.storageBytes === null);

/** Four even steps up to a round number at or above `highest`; sizes in round KB, MB or GB. */
export function axisTicks(highest: number, inBytes: boolean): number[] {
  const unit = inBytes && highest > 1 ? 1024 ** Math.floor(Math.log(highest) / Math.log(1024)) : 1;
  const need = highest / unit / 4;
  const power = 10 ** Math.floor(Math.log10(need));
  const round = power * [1, 2, 2.5, 5, 10].find((n) => n * power >= need)!;
  const step = (inBytes ? round : Math.max(1, Math.ceil(round))) * unit;
  return [0, 1, 2, 3, 4].map((n) => n * step);
}
