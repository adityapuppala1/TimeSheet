/**
 * WHAT: "Usage and health" of Buddy Chat, for super admins: GET /api/buddy/dashboard (server: apps/api/src/services/buddy/dashboard/,
 * docs/API.md).
 *
 * TOTALS ONLY. No names, no ids, no group titles, no ranking of people. A figure that stands for fewer than BUDDY_FEW_PEOPLE people
 * arrives as "FEW", so the server never sends what must not be shown. What people did on a day is "FEW" when fewer than 5 people can have
 * done it, also when more were active: messages and failed sends by who wrote, reconnects by who was connected. Every total leaves the hidden days out, so a hidden day can't be
 * worked out by subtracting.
 *
 * FULL DAYS ONLY are compared. Every `now` and `before` of a total, and `week` and `month`, end yesterday and cover the same number of days on both sides.
 * Today is not over: it stands by itself in `use.today` and as the last entry of `series`, and is in no total.
 *
 * null = NOT KNOWN (nothing was counted then). Never show it as 0.
 *
 * WHO IS ACTIVE: somebody who may use Buddy Chat, and in that time wrote a message or read one that was sent in it. When a message is read is
 * not stored, so somebody who today only reads older messages is not counted for today. Reactions and drafts alone do not count.
 */
import { z } from "zod";
import type { BuddyFilesHealth } from "./buddy-files.js";

export const BUDDY_FEW_PEOPLE = 5;
export const BUDDY_DASHBOARD_DAYS = [7, 30, 90] as const;
export type BuddyDashboardDays = (typeof BUDDY_DASHBOARD_DAYS)[number];

/** GET /buddy/dashboard?days=7|30|90. 30 when it is left out. */
export const buddyDashboardQuery = z.object({
  days: z
    .enum(["7", "30", "90"], "Choose 7, 30 or 90 days.")
    .default("30")
    .transform((days) => Number(days) as BuddyDashboardDays)
});
export type BuddyDashboardQuery = z.input<typeof buddyDashboardQuery>;

/** "FEW": it stands for fewer than 5 people ("Fewer than 5 people"). null: not known. */
export type BuddyFigure = number | "FEW" | null;

/** WORKING: no open problem. ATTENTION: something to look at. NOT_WORKING: people can't use it, or messages are lost. OFF: switched off, or not in
 *  the plan. UNKNOWN: not checked in the last minutes, for example just after a restart. */
export const buddyHealthStates = ["WORKING", "ATTENTION", "NOT_WORKING", "OFF", "UNKNOWN"] as const;
export type BuddyHealthState = (typeof buddyHealthStates)[number];

export const buddyProblemCodes = [
  /** A server can't open the workspace's chats with its keys. */
  "KEYS",
  /** Messages fail to save. */
  "SENDS",
  /** Live updates are slow or stopped. */
  "LIVE",
  /** The nightly clean-up failed, or did not run, two nights in a row. */
  "CLEANUP",
  "STORAGE_HIGH",
  "STORAGE_FULL",
  /** Somebody reaches the sending limit again and again. */
  "SENDING",
  /** No reviewer is left for reported messages, or for one of them. This alert and the next one have no switch: they are always told. */
  "REVIEWERS",
  /** A reported message waits for more than two days. */
  "REPORTS",
  /** Files can't be checked: the virus scanner is away, or does not find what it must. This alert and the next two have no switch either. */
  "SCANNER",
  /** The virus definitions are more than three days old. */
  "DEFINITIONS",
  /** Something harmful was found in a file in the last day. */
  "INFECTED"
] as const;
export type BuddyProblemCode = (typeof buddyProblemCodes)[number];

export interface BuddyProblem {
  code: BuddyProblemCode;
  /** Plain sentences, to be shown as they are. */
  text: string;
  todo: string;
  /** null: found just now. */
  since: string | null;
  /** The switch of this alert is on, or it has none. When it is off, nobody is told, but the problem is still shown here. */
  alertOn: boolean;
}

/** A number of people, and their share of `use.people` in whole percent. Both are "FEW" together. */
export interface BuddyPeopleFigure {
  count: BuddyFigure;
  percent: BuddyFigure;
  /** The same count one period earlier. Of `today` it is all of yesterday, while today is not over: show it, but don't call the difference a change. */
  before: BuddyFigure;
}

/** The sum of the days that are known and not hidden. null: no such day. */
export interface BuddyTotal {
  total: number | null;
  /** Days left out because they stand for fewer than 5 people. Say so next to the total. */
  hiddenDays: number;
  /** Days nothing is known of. */
  unknownDays: number;
}
export interface BuddyCompared {
  /** The last 7, 30 or 90 full days, up to yesterday. */
  now: BuddyTotal;
  /** The same number of full days before that. */
  before: BuddyTotal;
}

/** Steps, not exact times: "under 300 ms", or "over 10 seconds". */
export type BuddyDuration = { underMs: number } | { overMs: number };
/** From a message being stored to it being sent on to the connections of the people in the chat. */
export interface BuddyDelivery {
  /** Half of them took less. */
  half: BuddyDuration;
  /** 95 of 100 took less. */
  most: BuddyDuration;
}

export interface BuddyDashboardDay {
  /** YYYY-MM-DD in the server's time zone. */
  day: string;
  active: BuddyFigure;
  /** Written by people. Lines such as "Asha added Ravi" are not counted. */
  messages: BuddyFigure;
  failedSends: BuddyFigure;
  reconnects: BuddyFigure;
  delivery: BuddyDelivery | null;
  storageBytes: number | null;
}

/** OPEN: they open the chats. WRONG: this server has other keys. MISSING: this server has none. NOT_MADE: Buddy Chat was never switched on, so there
 *  is nothing to open. null: not known. */
export const buddyKeysStates = ["OPEN", "WRONG", "MISSING", "NOT_MADE"] as const;
export type BuddyKeysState = (typeof buddyKeysStates)[number];

export interface BuddyDashboard {
  days: BuddyDashboardDays;
  /** Why nothing is counted now, in one sentence, or null while Buddy Chat works. What was counted before is still in the answer. */
  off: { reason: "OFF" | "NOT_IN_PLAN"; message: string } | null;
  status: BuddyHealthState;
  /** The open problems, the worst first. Empty while `off`. */
  problems: BuddyProblem[];
  /** When the problems were last looked for (every minute), and when the figures were last counted (every 10 minutes). null: never. */
  checkedAt: string | null;
  countedAt: string | null;
  use: {
    /** People who may use Buddy Chat. */
    people: BuddyFigure;
    /** So far: today is not over yet. */
    today: BuddyPeopleFigure;
    /** The 7 and the 30 full days up to yesterday. null until one full day was counted. */
    week: BuddyPeopleFigure;
    month: BuddyPeopleFigure;
    messages: BuddyCompared;
    /** Direct chats with at least one message, and groups that are not archived. */
    directChats: BuddyFigure;
    groups: BuddyFigure;
    /** Of these groups, those with nothing new for 30 days. */
    quietGroups: BuddyFigure;
  };
  health: {
    /** Open live connections of all servers, about a minute old. One person can have up to 3 on each. */
    connections: BuddyFigure;
    /** The last hour. */
    deliveryNow: BuddyDelivery | null;
    /** The same full days as the totals. */
    delivery: { now: BuddyDelivery | null; before: BuddyDelivery | null };
    failedSends: BuddyCompared;
    reconnects: BuddyCompared;
    /** The last night. `unfinished`: not everything was done in the time there is, and the next night goes on. null: it did not run yet. */
    cleanUp: { finishedAt: string; ok: boolean; unfinished: boolean } | null;
    keys: BuddyKeysState | null;
  };
  storage: {
    /** AN ESTIMATE of the database, about an hour old, in whole megabytes: say "about". What was deleted can still be in it for a while. */
    usedBytes: number | null;
    /** What the plan includes. null: no plan with Buddy Chat, or not known. */
    planBytes: number | null;
    percent: number | null;
    /** The percentage of the settings, at which an alert is sent. */
    warnPercent: number;
    measuredAt: string | null;
  };
  /** Files. null while file sharing is off. */
  files: BuddyFilesHealth | null;
  /** `days` full days, the oldest first, and then today: one entry more than `days`. The totals are the sums of all but the last one. A day nothing is known of is there too, with null. */
  series: BuddyDashboardDay[];
}
