/**
 * The pure parts of the phone Home: the greeting, the sentence of the day, the status word, what the day bar shows and which sections
 * a person may see. No React, so each rule is unit-tested (tests/unit/phone-home.test.ts).
 */
import { permissions } from "@timesheet/shared";
import { minuteText } from "../../../lib/attendance-analytics";
import { TEAM_VIEW_ROLES } from "../../../lib/attendance-team";
import { homeModules } from "../../../lib/home-modules";
import { localDateKey } from "../../../lib/local-day";
import { moduleAllowed, pageAllowed, type AccessViewer } from "../../../lib/module-access";
import { servesApprovals } from "../../../lib/my-approvals";
import type { MyToday } from "../../../services/attendance-api";
import type { DayPart, Tone } from "../kit";

export function greeting(now: Date, name: string | undefined): string {
  const h = now.getHours();
  let part = "evening";
  if (h < 12) part = "morning";
  else if (h < 17) part = "afternoon";
  return `Good ${part}, ${name?.trim().split(" ")[0] || "there"}`;
}

/** "HH:MM" of an instant, on the viewer's clock. */
export const clockOf = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

/** "0:00", "7:39". */
export function hourMinutes(minutes: number): string {
  const m = Math.max(0, Math.floor(minutes));
  return `${Math.floor(m / 60)}:${String(m % 60).padStart(2, "0")}`;
}

/**
 * Whether there is a punch day to show. Not with attendance off, and not for somebody nobody expects a punch from (an external or
 * system account: no working day although the calendar says it is one).
 */
export function hasPunchDay(today: MyToday | null | undefined): today is MyToday {
  if (!today?.enabled) return false;
  if (today.record) return true;
  const calendarOff = today.status === "WEEKEND" || today.status === "HOLIDAY" || today.status === "LEAVE";
  return !(today.punchInMode === "OFF" && today.isWorkingDay === false && !calendarOff);
}

/** The same rule as My attendance: a leave day keeps the button, the steps ask about the leave first. */
export function canPunchIn(today: MyToday): boolean {
  return !today.record && Boolean(today.isWorkingDay || today.status === "LEAVE") && Boolean(today.punchInMode) && today.punchInMode !== "OFF";
}

/** Only a web punch can be punched out here (PunchedInPanel). */
export function canPunchOut(today: MyToday): boolean {
  return Boolean(today.record && !today.record.punchOutAt && today.record.source === "WEB");
}

/**
 * The same instant as a clock in `zone` shows it, for code that reads the parts of a Date. The server counts the work date and the shift in
 * the person's own zone, and the device may stand in another one.
 */
export function onClockOf(at: Date, zone: string | null | undefined): Date {
  if (!zone || zone === Intl.DateTimeFormat().resolvedOptions().timeZone) return at;
  try {
    const parts = new Intl.DateTimeFormat("en-CA", { timeZone: zone, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric" }).formatToParts(at);
    const get = (type: string) => Number(parts.find((p) => p.type === type)?.value);
    return new Date(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"), get("second"));
  } catch {
    return at;
  }
}

/** Today with its punches on the clock of the person's zone. */
export function todayOnClockOf(today: MyToday, zone: string | null | undefined): MyToday {
  const { record } = today;
  if (!record) return today;
  const moved = (iso: string) => onClockOf(new Date(iso), zone).toISOString();
  return { ...today, record: { ...record, punchInAt: moved(record.punchInAt), punchOutAt: record.punchOutAt && moved(record.punchOutAt) } };
}

/** Minutes after the work date's local midnight; beyond 1440 on the morning after a night shift. */
export function minuteOfWorkDay(at: Date, dateKey: string | undefined): number {
  const [y, m, d] = (dateKey ?? localDateKey(at)).split("-").map(Number);
  return Math.round((at.getTime() - new Date(y, m - 1, d).getTime()) / 60_000);
}

function shiftSpan(today: MyToday): { from: number; to: number } | null {
  const s = today.shift;
  if (!s) return null;
  return { from: s.startMinute, to: s.endMinute <= s.startMinute ? s.endMinute + 1440 : s.endMinute };
}

function punchedSentence(today: MyToday, record: NonNullable<MyToday["record"]>, now: Date): string {
  const span = shiftSpan(today);
  if (record.punchOutAt) {
    const closed = record.autoClosed ? " Your punch-out was set to the shift end by the system. Ask for a correction if it is wrong." : "";
    return `You finished at ${clockOf(record.punchOutAt)}.${closed}`;
  }
  if (span && minuteOfWorkDay(now, today.dateKey) > span.to + 30) return `Your shift ended at ${minuteText(span.to)}. Punch out when you are done.`;
  const yesterday = localDateKey(new Date(record.punchInAt)) === localDateKey(now) ? "" : " yesterday";
  const elsewhere = record.source === "WEB" ? "" : ` Punched in by ${record.sourceLabel}.`;
  return `Working since ${clockOf(record.punchInAt)}${yesterday}.${elsewhere}`;
}

/** Why there is nothing to punch in for today, or null when there is. */
function noPunchSentence(today: MyToday): string | null {
  if (today.status === "HOLIDAY") return today.holidayName ? `Today is a holiday: ${today.holidayName}.` : "Today is a holiday.";
  if (today.status === "WEEKEND") return "Today is not a working day.";
  if (today.status === "LEAVE") return "You are on approved leave today.";
  if (today.isWorkingDay === false) return "Today is not a working day.";
  if (today.leaveToday?.kind === "SOFT") return "Your leave for today is waiting for approval.";
  if (today.punchInMode === "OFF") return "Punching in from the web is off. Your punch arrives from a connected source.";
  return null;
}

/** Whether the sentence of the day names the holiday already, so "Enjoy your holiday" under it would say it twice. */
export function saysHoliday(today: MyToday | null): boolean {
  return today?.status === "HOLIDAY" && !today.record && Boolean(today.holidayName);
}

/** The sentence under the date: what today is, or where the person stands in it. */
export function daySentence(today: MyToday, now: Date): string {
  if (today.record) return punchedSentence(today, today.record, now);
  const none = noPunchSentence(today);
  if (none) return none;
  const span = shiftSpan(today);
  const minute = minuteOfWorkDay(now, today.dateKey);
  if (span) {
    if (minute < span.from) return `Your shift starts at ${minuteText(span.from)}.`;
    if (minute <= span.to) return `Your shift started at ${minuteText(span.from)}. You have not punched in.`;
    return `Your shift was ${minuteText(span.from)} to ${minuteText(span.to)}. You did not punch in.`;
  }
  return "You have not punched in yet.";
}

export function dayStatusWord(today: MyToday): { label: string; tone: Tone } {
  if (today.record) return today.record.punchOutAt ? { label: "Punched out", tone: "plain" } : { label: "Working", tone: "good" };
  if (today.status === "HOLIDAY") return { label: "Holiday", tone: "info" };
  if (today.status === "LEAVE") return { label: "On leave", tone: "info" };
  if (today.status === "WEEKEND" || today.isWorkingDay === false) return { label: "Day off", tone: "plain" };
  return { label: "Not punched in", tone: "plain" };
}

export interface HomeDay {
  shift: { from: number; to: number } | null;
  parts: DayPart[];
  now: number;
  /** Minutes at work, from the punch-in to the punch-out or to now. */
  worked: number;
  expected: number | null;
  /** The bar in words. */
  label: string;
}

/** From the punch-in to the punch-out, or to now while it is open. */
function workedParts(today: MyToday, at: number): DayPart[] {
  const record = today.record;
  if (!record) return [];
  const minute = (iso: string) => Math.max(0, minuteOfWorkDay(new Date(iso), today.dateKey));
  const from = minute(record.punchInAt);
  return [{ from, to: record.punchOutAt ? minute(record.punchOutAt) : Math.max(from, at), kind: "work" }];
}

function dayInWords(shift: HomeDay["shift"], record: MyToday["record"], at: number): string {
  const words = shift ? [`Shift ${minuteText(shift.from)} to ${minuteText(shift.to)}.`] : [];
  if (record) {
    const until = record.punchOutAt ? clockOf(record.punchOutAt) : "now";
    words.push(`At work from ${clockOf(record.punchInAt)} to ${until}.`);
  } else words.push("No time at work yet.");
  words.push(`It is ${minuteText(at % 1440)}.`);
  return words.join(" ");
}

export function homeDay(today: MyToday, now: Date): HomeDay {
  const at = minuteOfWorkDay(now, today.dateKey);
  const record = today.record;
  const offDay = today.status === "WEEKEND" || today.status === "HOLIDAY" || today.status === "LEAVE" || today.isWorkingDay === false;
  const shift = offDay && !record ? null : shiftSpan(today);
  let worked = 0;
  if (record) {
    const until = record.punchOutAt ? Date.parse(record.punchOutAt) : now.getTime();
    worked = Math.max(0, Math.floor((until - Date.parse(record.punchInAt)) / 60_000));
  }
  return { shift, parts: workedParts(today, at), now: at, worked, expected: shift ? today.shift!.expectedMinutes : null, label: dayInWords(shift, record, at) };
}

export type HomeViewer = AccessViewer & { id?: string; role?: string; permissions: readonly string[] };

/** Which parts of Home a person may see, from the checks the pages behind them use. Whether a part has anything in it is its own business. */
export function homeSections(user: HomeViewer | null | undefined) {
  const home = homeModules(user);
  const held = user?.permissions ?? [];
  const may = (page: string) => pageAllowed(user, page);
  return {
    log: home.log && may("/app/timesheet"),
    dailyStatus: home.dailyStatus,
    week: home.hours,
    dayGrid: home.dayGrid,
    tickets: home.tickets && held.includes("tickets:view") && may("/app/tickets"),
    team: TEAM_VIEW_ROLES.has(user?.role ?? "") && moduleAllowed(user, "attendance.team") && may("/app/attendance/team"),
    approvals: Boolean(user) && servesApprovals({ role: user?.role ?? "", permissions: held }) && may("/app/my-approvals"),
    people: held.includes(permissions.HR_VIEW) && may("/app/people/dashboard"),
    workspace: home.summary && held.includes(permissions.USERS_MANAGE),
    security: home.securityFigures && home.security
  };
}
