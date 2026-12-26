/**
 * WHAT: the contract of the weekly roster: plan a week for a team, publish it, swap days, and warnings about cover (programme phase 9).
 * Served under /api/attendance/roster. Plan: docs/superpowers/plans/2026-12-26-hrms-insights-roster.md.
 *
 * A roster uses the shifts of Settings > Attendance; it never makes its own. Only a published day counts: it goes before the person's
 * usual shift everywhere attendance asks "which shift". A week runs from Monday to Sunday. Days are yyyy-mm-dd, times are minutes after
 * midnight, and an end at or before the start is the next morning.
 */
import { z } from "zod";
import { hrStrictObject } from "./hrms-documents.js";

const id = z.string().min(1).max(191);
const version = z.number().int().min(0);
const isRealDay = (text: string) => {
  const at = new Date(`${text}T00:00:00.000Z`);
  return !Number.isNaN(at.getTime()) && at.toISOString().slice(0, 10) === text;
};
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Choose a date.").refine(isRealDay, "Choose a date.");

/* ---------- Days ---------- */

/** Pure: 0 = Sunday to 6 = Saturday, as the shifts store it. */
export const rosterWeekday = (key: string) => new Date(`${key}T00:00:00.000Z`).getUTCDay();
export function rosterAddDays(key: string, days: number): string {
  const at = new Date(`${key}T00:00:00.000Z`);
  at.setUTCDate(at.getUTCDate() + days);
  return at.toISOString().slice(0, 10);
}
/** Pure: the Monday of the week `key` is in. */
export const rosterWeekStart = (key: string) => rosterAddDays(key, -((rosterWeekday(key) + 6) % 7));
export const rosterWeekDays = (weekStart: string) => [0, 1, 2, 3, 4, 5, 6].map((n) => rosterAddDays(weekStart, n));

const monday = day.refine((key) => rosterWeekday(key) === 1, "Choose a week that starts on a Monday.");

/* ---------- Shapes ---------- */

export const ROSTER_MAX_PEOPLE = 100;
/** How far ahead a week can be planned. */
export const ROSTER_WEEKS_AHEAD = 12;
/** Less time than this between two shifts gets a warning. */
export const ROSTER_MIN_REST_MINUTES = 11 * 60;

export interface RosterShift {
  id: string;
  name: string;
  startMinute: number;
  endMinute: number;
  breakMinutes: number;
}
export interface RosterPerson {
  id: string;
  name: string;
  avatarUrl: string | null;
  /** Shown under the name. */
  jobTitle?: string | null;
}

/** USUAL: no roster for this day, so the person's usual shift counts. OFF: a day off. */
export const rosterCellKinds = ["SHIFT", "OFF", "USUAL"] as const;
export type RosterCellKind = (typeof rosterCellKinds)[number];
export const ROSTER_CELL_LABELS: Record<Exclude<RosterCellKind, "SHIFT">, string> = { OFF: "Day off", USUAL: "Usual" };

/** What a published day says. The times are those of the moment it was published. */
export type RosterPublishedCell = { kind: "SHIFT"; shift: RosterShift } | { kind: "OFF" };

export const rosterAwayKinds = ["PENDING", "HALF", "FULL"] as const;
/** PENDING: asked for, not approved yet. HALF and FULL: approved. Never says which kind of leave, or why. */
export type RosterAway = (typeof rosterAwayKinds)[number];

export interface RosterBoardDay {
  date: string;
  /** null = USUAL. */
  published: RosterPublishedCell | null;
  /** The draft, or null when this day has no change waiting to be published. */
  draft: { kind: RosterCellKind; shiftId: string | null } | null;
  /** Without a roster. shift null: the normal working hours of the workspace. */
  usual: { working: boolean; shift: RosterShift | null };
  away: RosterAway | null;
  holiday: boolean;
  /** Today and earlier, in the workspace's day or the person's own. */
  locked: boolean;
}
export interface RosterBoardPerson extends RosterPerson {
  /** Monday to Sunday. */
  days: RosterBoardDay[];
  /** The shift of the Sunday before, for the rest before Monday. Left out: not known, or nothing worked. */
  before?: RosterShift | null;
}

/** People wanted on a shift, per weekday (0 = Sunday). */
export interface RosterNeed {
  shiftId: string;
  weekday: number;
  people: number;
}

/** GET /board?managerId=&week= */
export interface RosterBoard {
  /** The team: everybody who reports to this manager. */
  team: { managerId: string; name: string };
  weekStart: string;
  /** The server's day. */
  day: string;
  /** The version of this week's plan. 0 before the first save. */
  version: number;
  published: { at: string; by: string } | null;
  hasDraft: boolean;
  shifts: RosterShift[];
  needs: RosterNeed[];
  needsVersion: number;
  people: RosterBoardPerson[];
  /** Swaps of this team that wait for a decision. */
  swapsWaiting: number;
  /** More than ROSTER_MAX_PEOPLE people: the week can be read and cleared, not planned. */
  tooLarge?: boolean;
  /** clear: POST /board/clear would take something away. */
  can: { edit: boolean; publish: boolean; clear?: boolean };
}

/** GET /status, for the menu and the tab. */
export interface RosterStatus {
  /** Switched on, attendance on, and in the plan. Off: old rosters can still be read. */
  on: boolean;
  /** The caller has published days, or a team with one. */
  hasRoster: boolean;
  /** The caller may plan at least one team. */
  plans: boolean;
  /** The server's day, so no page needs the browser's clock. */
  today?: string;
}
/** GET /teams: teams the caller may plan. Their own first, then by name. */
export interface RosterTeams {
  items: Array<{ managerId: string; name: string; people: number; swapsWaiting: number }>;
}

/* ---------- Writing ---------- */

/** GET /my; without a week: the current one. */
export const rosterMyQuerySchema = hrStrictObject({ week: monday.optional() });
/** GET /swap-options. */
export const rosterDayQuerySchema = hrStrictObject({ date: day });
export const rosterBoardQuerySchema = hrStrictObject({ managerId: id, week: monday });
const team = { managerId: id, weekStart: monday };

/** PUT /board: changed days only. The server keeps the other days of the draft. A day equal to what is published leaves the draft. */
export const rosterDraftInputSchema = z.strictObject({
  ...team,
  version,
  cells: z
    .array(
      z
        .strictObject({ personId: id, date: day, kind: z.enum(rosterCellKinds), shiftId: id.nullable() })
        .refine((c) => (c.shiftId !== null) === (c.kind === "SHIFT"), { path: ["shiftId"], message: "Choose a shift." })
    )
    .min(1)
    .max(ROSTER_MAX_PEOPLE * 7)
    .refine((all) => new Set(all.map((c) => `${c.personId}|${c.date}`)).size === all.length, "Each day of a person can be there once.")
});
export type RosterDraftInput = z.infer<typeof rosterDraftInputSchema>;
/**
 * POST /board/publish, POST /board/discard and POST /board/clear. Clear takes the published days of the week that have not started, and
 * their drafts, away for the whole team, so the usual shifts count again. It works for a team of any size.
 */
export const rosterWeekActionSchema = z.strictObject({ ...team, version });
export type RosterWeekAction = z.infer<typeof rosterWeekActionSchema>;
/** PUT /needs: the whole list of the team. */
export const rosterNeedsInputSchema = z.strictObject({
  managerId: id,
  version,
  needs: z
    .array(z.strictObject({ shiftId: id, weekday: z.number().int().min(0).max(6), people: z.number().int().min(1, "Use 1 or more.").max(ROSTER_MAX_PEOPLE) }))
    .max(140)
    .refine((all) => new Set(all.map((n) => `${n.shiftId}|${n.weekday}`)).size === all.length, "Each shift can be there once per weekday.")
});
export type RosterNeedsInput = z.infer<typeof rosterNeedsInputSchema>;

/* ---------- My roster ---------- */

export interface RosterMyDay {
  date: string;
  cell: RosterPublishedCell | null;
  /** Shown while there is no published day. */
  usual: { working: boolean; shift: RosterShift | null };
  away: RosterAway | null;
  holiday: boolean;
  /** Its name, on a holiday. */
  holidayName?: string | null;
  /** A published shift, not on a holiday or a full day of approved leave, not started, not in a waiting swap, and somebody else is in the team. */
  canSwap: boolean;
}
/** GET /my?week= ; without a week, the current one. */
export interface RosterMyWeek {
  weekStart: string;
  day: string;
  /** When the week of the caller's team was last published, or null. */
  publishedAt?: string | null;
  days: RosterMyDay[];
  /** Published days of the others in my team, without leave or holidays. */
  team: Array<RosterPerson & { days: Array<{ date: string; cell: RosterPublishedCell | null }> }>;
}

/* ---------- Swaps ---------- */

/** ASKED: waits for the colleague. AGREED: waits for the manager. The others are final. */
export const rosterSwapStatuses = ["ASKED", "AGREED", "APPROVED", "DECLINED", "REJECTED", "WITHDRAWN", "EXPIRED"] as const;
export type RosterSwapStatus = (typeof rosterSwapStatuses)[number];
export const ROSTER_SWAP_STATUS_LABELS: Record<RosterSwapStatus, string> = {
  ASKED: "Waiting for your colleague",
  AGREED: "Waiting for the manager",
  APPROVED: "Swapped",
  DECLINED: "Your colleague said no",
  REJECTED: "Not approved",
  WITHDRAWN: "Withdrawn",
  EXPIRED: "Ended: the day started or the roster changed"
};
export const ROSTER_SWAP_NOTE_MAX = 300;
const note = z.string().trim().max(ROSTER_SWAP_NOTE_MAX, `Keep this to ${ROSTER_SWAP_NOTE_MAX} characters or fewer.`).nullable();

/**
 * One rule for every swap: the two people exchange what the roster says for them, on `date` and, when given, also on `otherDate`.
 * "Take my Monday" is a colleague who is off on Monday; "my Monday for your Friday" has both dates.
 */
export const rosterSwapInputSchema = z
  .strictObject({ colleagueId: id, date: day, otherDate: day.nullable(), note })
  .refine((s) => s.otherDate !== s.date, { path: ["otherDate"], message: "Choose another day, or none." });
export type RosterSwapInput = z.infer<typeof rosterSwapInputSchema>;
export const rosterSwapAnswerSchema = z.strictObject({ version, agree: z.boolean() });
export const rosterSwapDecisionSchema = z.strictObject({ version, approve: z.boolean(), note }).refine((d) => d.approve || Boolean(d.note), { path: ["note"], message: "Say why not." });
export const rosterSwapWithdrawSchema = z.strictObject({ version });

/** GET /swap-options?date= : colleagues whose day is published, with the days that could be given back. */
export interface RosterSwapOptions {
  date: string;
  mine: RosterPublishedCell;
  colleagues: Array<RosterPerson & { cell: RosterPublishedCell; /** The same and the next week: their shifts on days I am off. */ backOn: Array<{ date: string; shift: RosterShift }> }>;
}
export interface RosterSwap {
  id: string;
  version: number;
  status: RosterSwapStatus;
  asker: RosterPerson;
  colleague: RosterPerson;
  /** Before the swap, as it was when it was asked for. */
  days: Array<{ date: string; asker: RosterPublishedCell; colleague: RosterPublishedCell }>;
  note: string | null;
  /** To the two people and to whoever decides. */
  decisionNote: string | null;
  decidedBy: string | null;
  createdAt: string;
  /** What the board would warn about after this swap. Only for who decides. */
  warnings: RosterWarning[];
  can: { answer: boolean; decide: boolean; withdraw: boolean };
}
/** GET /swaps?scope=mine|decide : waiting ones first, then the newest; at most 100. */
export const rosterSwapScopes = ["mine", "decide"] as const;
export const rosterSwapQuerySchema = hrStrictObject({ scope: z.enum(rosterSwapScopes) });
export interface RosterSwapList {
  items: RosterSwap[];
}

/* ---------- Warnings: rules only, they never stop anybody ---------- */

export const rosterWarningCodes = ["TOO_FEW", "ON_LEAVE", "HOLIDAY", "SHORT_REST", "NO_DAY_OFF", "SHIFT_CHANGED"] as const;
export type RosterWarningCode = (typeof rosterWarningCodes)[number];
export const ROSTER_WARNING_LABELS: Record<RosterWarningCode, string> = {
  TOO_FEW: "Too few people",
  ON_LEAVE: "On leave that day",
  HOLIDAY: "Holiday that day",
  SHORT_REST: "Less than 11 hours of rest before this shift",
  NO_DAY_OFF: "No day off this week",
  SHIFT_CHANGED: "The shift has new times. Publish again to use them."
};
export interface RosterWarning {
  code: RosterWarningCode;
  date: string;
  personId: string | null;
  shiftId: string | null;
  /** Only for TOO_FEW. */
  have: number | null;
  need: number | null;
}

/** Pure: what a day will be once the draft is published. null: nobody works. */
export function rosterPlannedShift(cell: RosterBoardDay, shifts: readonly RosterShift[]): RosterShift | "WORKSPACE" | null {
  const usual = cell.usual.working ? (cell.usual.shift ?? "WORKSPACE") : null;
  if (cell.draft !== null) {
    if (cell.draft.kind === "OFF") return null;
    if (cell.draft.kind === "USUAL") return usual;
    const shiftId = cell.draft.shiftId;
    return shifts.find((s) => s.id === shiftId) ?? null;
  }
  if (cell.published === null) return usual;
  return cell.published.kind === "SHIFT" ? cell.published.shift : null;
}

const endOf = (s: RosterShift) => (s.endMinute <= s.startMinute ? s.endMinute + 1440 : s.endMinute);
const sameTimes = (a: RosterShift, b: RosterShift) => a.startMinute === b.startMinute && a.endMinute === b.endMinute && a.breakMinutes === b.breakMinutes;

/** Pure: what is worth a second look on one day with a rostered shift. */
function shiftWarnings(cell: RosterBoardDay, shift: RosterShift, before: RosterShift | null, shifts: readonly RosterShift[]): RosterWarningCode[] {
  const codes: RosterWarningCode[] = [];
  if (cell.away === "FULL" || cell.away === "HALF") codes.push("ON_LEAVE");
  if (cell.holiday) codes.push("HOLIDAY");
  const now = shifts.find((s) => s.id === shift.id);
  if (cell.draft === null && !cell.locked && now && !sameTimes(now, shift)) codes.push("SHIFT_CHANGED");
  if (before !== null && shift.startMinute + 1440 - endOf(before) < ROSTER_MIN_REST_MINUTES) codes.push("SHORT_REST");
  return codes;
}

/** Pure: the warnings of one person's week. Clock times of the person's own zone. */
function personWarnings(person: RosterBoardPerson, shifts: readonly RosterShift[]): RosterWarning[] {
  const out: RosterWarning[] = [];
  const add = (code: RosterWarningCode, date: string, shiftId: string | null) => out.push({ code, date, personId: person.id, shiftId, have: null, need: null });
  let before: RosterShift | null = person.before ?? null;
  let worked = 0;
  for (const cell of person.days) {
    const planned = rosterPlannedShift(cell, shifts);
    if (planned !== null) worked += 1;
    const shift = planned === "WORKSPACE" ? null : planned;
    const rostered = cell.draft !== null ? cell.draft.kind === "SHIFT" : cell.published?.kind === "SHIFT";
    if (rostered && shift !== null) for (const code of shiftWarnings(cell, shift, before, shifts)) add(code, cell.date, shift.id);
    before = shift;
  }
  const last = person.days.at(-1);
  if (worked === 7 && last) add("NO_DAY_OFF", last.date, null);
  return out;
}

/** Pure: a person counts for the shift they are planned on, unless they are away the whole day or it is their holiday. */
export function rosterWarnings(board: Pick<RosterBoard, "people" | "shifts" | "needs" | "weekStart">): RosterWarning[] {
  const have = new Map<string, number>();
  for (const person of board.people)
    for (const cell of person.days) {
      const planned = rosterPlannedShift(cell, board.shifts);
      if (planned === null || planned === "WORKSPACE" || cell.away === "FULL" || cell.holiday) continue;
      const key = `${planned.id}|${cell.date}`;
      have.set(key, (have.get(key) ?? 0) + 1);
    }
  const tooFew = rosterWeekDays(board.weekStart).flatMap((date) =>
    board.needs
      .filter((n) => n.weekday === rosterWeekday(date))
      .map((n): RosterWarning => ({ code: "TOO_FEW", date, personId: null, shiftId: n.shiftId, have: have.get(`${n.shiftId}|${date}`) ?? 0, need: n.people }))
      .filter((w) => (w.have ?? 0) < (w.need ?? 0))
  );
  return [...tooFew, ...board.people.flatMap((p) => personWarnings(p, board.shifts))].sort((a, b) => a.date.localeCompare(b.date));
}

/** GET /attendance/admin/roster-impact: what switching the roster off would take away. */
export interface RosterImpact {
  /** Published days from tomorrow on. */
  days: number;
  /** Swaps that wait for an answer. */
  swaps: number;
}

/** Settings > Attendance > Roster. Part of the existing attendance settings, off at first. */
export interface RosterSettings {
  rosterEnabled: boolean;
  /** People may ask to swap. On at first. */
  rosterSwapsEnabled: boolean;
}
