/**
 * Is there a problem? One answer for each kind, from the numbers alone. The limits are those of the plan (docs/superpowers/plans/2026-12-27-buddy-chat-messaging.md, "Alerts").
 *
 *   BAD      it is there
 *   GOOD     it is not there, and something shows so
 *   DOUBT    something is wrong, but too little to call it a problem. An open one stays open, and its quiet time begins again
 *   UNKNOWN  nothing shows either: nobody sends, nobody is connected. An open problem stays open then, and nobody is told again
 */
import type { BuddyKeysState, BuddyProblemCode } from "@timesheet/shared";
import { connectionsIn, deliveriesOf, minuteOf, type HealthRow } from "./health-rows.js";
import { knownTo, nobodyFor, waitLong, type OpenReports } from "../reports/who.js";
import type { BuddyState } from "./state.js";

export interface Verdict {
  is: "BAD" | "GOOD" | "DOUBT" | "UNKNOWN";
  amount?: number;
  /** Of a BAD about live updates: deliveries were slow, not only stopped. */
  slow?: boolean;
  /** Of a GOOD about live updates: people are connected and nothing had to be delivered. That ends "stopped", but does not show that deliveries are fast again. */
  quiet?: boolean;
  /** Who may know of a BAD about reported messages, and the amount for each of them. Without it every super admin is told. Nobody is told that such a one is solved:
   *  that would come to people who heard nothing of it before. */
  only?: ReadonlyMap<string, number>;
}
const BAD: Verdict = { is: "BAD" };
const GOOD: Verdict = { is: "GOOD" };
const DOUBT: Verdict = { is: "DOUBT" };
const UNKNOWN: Verdict = { is: "UNKNOWN" };

const WINDOW = 5;
const SLOW_SHARE = 0.05;
const FAILED_SHARE = 0.05;
const KEYS_MINUTES = 3;
const DAY_MS = 86_400_000;
/** Two nights and some time for the job itself. */
const NIGHTS_MISSED_MS = 2 * DAY_MS + 3 * 3_600_000;
/** An estimate moves a little: below the limit by this much counts as solved. */
const STORAGE_MARGIN = 2;

const sum = (rows: readonly HealthRow[], column: "sent" | "failedSends" | "opened" | "openFailed" | "fastPeople") => rows.reduce((n, r) => n + r[column], 0);

/** One server that can't open them is enough: people are sent to it by chance. */
export function keysVerdict(own: BuddyKeysState, rows: readonly HealthRow[], now: Date): Verdict {
  const elsewhere = rows.some((r) => r.keysWrong && r.minute >= minuteOf(now) - KEYS_MINUTES);
  return own !== "OPEN" || elsewhere ? BAD : GOOD;
}

/** More than 5 failures and over 5% of all sends, in the last 5 minutes. With fewer failures but over 5%, messages are not "saved again" either. */
export function sendsVerdict(rows: readonly HealthRow[], now: Date): Verdict {
  const recent = rows.filter((r) => r.minute >= minuteOf(now) - WINDOW);
  const [sent, failed] = [sum(recent, "sent"), sum(recent, "failedSends")];
  if (failed > FAILED_SHARE * (sent + failed)) return failed > 5 ? BAD : DOUBT;
  return sent > 0 ? GOOD : UNKNOWN;
}

/** One minute of all servers together. */
function liveMinute(rows: readonly HealthRow[]): "SLOW" | "STOPPED" | "GOOD" | "IDLE" | null {
  const counts = deliveriesOf(rows);
  const all = counts.reduce((a, b) => a + b, 0);
  if (counts.at(-1)! > SLOW_SHARE * all) return "SLOW";
  if (rows.some((r) => r.stalled) || (sum(rows, "openFailed") > 0 && sum(rows, "opened") === 0)) return "STOPPED";
  if (all > 0) return "GOOD";
  return connectionsIn(rows, new Date(rows[0].minute * 60_000)).connections > 0 ? "IDLE" : null;
}
/** Over the last 5 whole minutes: at least 3 of them bad, from the beginning to the end, and none in which it worked. A minute is bad when more than 1 in 20
 *  deliveries took over 10 seconds, new events were not read for 10 seconds, or no live connection could be opened. */
export function liveVerdict(rows: readonly HealthRow[], now: Date): Verdict {
  const first = minuteOf(now) - WINDOW;
  const minutes = Array.from({ length: WINDOW }, (_, i) => rows.filter((r) => r.minute === first + i)).map((of) => (of.length === 0 ? null : liveMinute(of)));
  const bad = minutes.map((m) => m === "SLOW" || m === "STOPPED");
  if (bad.filter(Boolean).length >= 3 && (bad[0] || bad[1]) && (bad[3] || bad[4]) && !minutes.includes("GOOD")) return { is: "BAD", slow: minutes.includes("SLOW") };
  if (bad.includes(true)) return DOUBT;
  if (minutes.includes("GOOD")) return GOOD;
  return minutes.includes("IDLE") ? { is: "GOOD", quiet: true } : UNKNOWN;
}

/** It failed two nights in a row, or did not run for so long. */
export function cleanUpVerdict(state: BuddyState, now: Date): Verdict {
  if (state.nightsFailed >= 2) return BAD;
  const since = Math.max(state.nightAt?.getTime() ?? 0, state.onSince?.getTime() ?? now.getTime());
  if (now.getTime() - since > NIGHTS_MISSED_MS) return BAD;
  return state.nightOk ? GOOD : UNKNOWN;
}

export function storagePercent(usedBytes: number | null, planMb: number): number | null {
  if (usedBytes === null || planMb <= 0) return null;
  return Math.floor((usedBytes / (planMb * 1024 * 1024)) * 100);
}
export function storageVerdicts(percent: number | null, warnAt: number): Pick<Record<BuddyProblemCode, Verdict>, "STORAGE_HIGH" | "STORAGE_FULL"> {
  if (percent === null) return { STORAGE_HIGH: UNKNOWN, STORAGE_FULL: UNKNOWN };
  const of = (from: number, to: number): Verdict => {
    if (percent >= to) return UNKNOWN;
    if (percent >= from) return { is: "BAD", amount: percent };
    return percent < from - STORAGE_MARGIN ? GOOD : UNKNOWN;
  };
  // Full is not "high" any more: one message for it, not two.
  return { STORAGE_HIGH: of(warnAt, 100), STORAGE_FULL: of(100, Number.POSITIVE_INFINITY) };
}

/** There are no reviewers, or open reports none of them may decide. The super admins who may know of it can choose another one. */
export function reviewersVerdict(all: OpenReports, now: Date): Verdict {
  const { length } = nobodyFor(all);
  if (all.reviewers.length > 0 && length === 0) return GOOD;
  const known = all.superAdmins.map((id) => ({ id, ...knownTo(id, all, now) })).filter((k) => k.noReviewers || k.nobodyFor.length > 0);
  return { is: "BAD", amount: length, only: new Map(known.map((k) => [k.id, k.nobodyFor.length])) };
}
/** Only super admins who can decide one of them are told. */
export function reportsVerdict(all: OpenReports, now: Date): Verdict {
  const { length } = waitLong(all.open, now);
  if (length === 0) return GOOD;
  const able = all.superAdmins.filter((id) => all.reviewers.includes(id)).map((id): [string, number] => [id, knownTo(id, all, now).long.length]);
  return { is: "BAD", amount: length, only: new Map(able.filter(([, count]) => count > 0)) };
}

/** People counted by limits.ts in the last hour. */
export function sendingVerdict(rows: readonly HealthRow[], now: Date): Verdict {
  const people = sum(rows.filter((r) => r.minute > minuteOf(now) - 60), "fastPeople");
  return people > 0 ? { is: "BAD", amount: people } : GOOD;
}
