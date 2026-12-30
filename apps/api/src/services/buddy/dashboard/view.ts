/**
 * GET /api/buddy/dashboard. Everything comes from the totals that were counted before (daily.ts) and a few small rows; no chat, member or message is read here.
 *
 * FEWER THAN 5 PEOPLE (`figure`): such a number is replaced here, on the server. So that it can't be worked out either:
 *   - a share is hidden together with its number;
 *   - what was sent, failed or reconnected is hidden for a day on which fewer than 5 people can be behind it (PEOPLE_BEHIND), and left out of every total.
 *     How many were active does not say so: four who only read hide nobody who wrote alone. Which days are left out does not depend on the range that is
 *     asked for, so two ranges subtracted give nothing new;
 *   - a number of chats or connections is hidden when fewer than 5 people are in them;
 *   - storage is given in whole megabytes, or two days subtracted would tell how much one person wrote.
 * Two numbers of people may differ by fewer than 5 (7 active this week, 9 this month): that says how many came back, not who, nor what they did.
 * FULL DAYS ONLY are compared: every total, and the 7 and 30 days of who was active, end yesterday, on both sides. Today is not over, so it stands by itself:
 * in `use.today` and as the last day of `series`, hidden by the same rule. It is in no total, so nothing can be subtracted from one.
 *
 * Not a legal hold either: that chats were held, or how many messages a night deleted, is not in the answer.
 */
import {
  BUDDY_FEW_PEOPLE,
  buddyProblemCodes,
  type BuddyDashboard,
  type BuddyDashboardDay,
  type BuddyDashboardDays,
  type BuddyDelivery,
  type BuddyDuration,
  type BuddyFigure,
  type BuddyHealthState,
  type BuddyKeysState,
  type BuddyPeopleFigure,
  type BuddyProblem,
  type BuddyProblemCode,
  type BuddySettings,
  type BuddyTotal
} from "@timesheet/shared";
import { requireTenantContext } from "../../../config/tenant-context.js";
import { platformDayKey, shiftDayKey } from "../../../utils/platform-time.js";
import { DELIVERY_STEPS } from "../live/health.js";
import { getBuddyPlan, NOT_IN_PLAN_MESSAGE, readBuddyStored } from "../settings.js";
import { workspaceKeysState } from "../workspace-key.js";
import { filesHealth } from "../files/health.js";
import { knownTo, openReports, WAITS_LONG_MS } from "../reports/who.js";
import { ABOUT_REPORTS, openProblems } from "./alerts.js";
import { readTotals, type DayTotals } from "./daily.js";
import { connectionsIn, deliveriesOf, DELIVERY_COLUMNS, recentRows, type DeliveryCounts } from "./health-rows.js";
import { alertIsOn, problemWords } from "./problem-words.js";
import { readState, type BuddyState } from "./state.js";
import { storagePercent } from "./verdicts.js";

const FEW = "FEW" as const;
const MINUTE_MS = 60_000;
/** Longer without a check, and nobody knows whether it works. */
const CHECKED_WITHIN_MS = 5 * MINUTE_MS;

const peopleFigure = (count: number | undefined): BuddyFigure => {
  if (count === undefined) return null;
  return count < BUDDY_FEW_PEOPLE ? FEW : count;
};
/** A number that tells of `people` people. Nothing at all tells of nobody. */
const figure = (value: number | undefined, people: number | undefined): BuddyFigure => {
  if (value === undefined) return null;
  return value > 0 && (people ?? 0) < BUDDY_FEW_PEOPLE ? FEW : value;
};

/* ---------- Delivery ---------- */

function durationAt(counts: DeliveryCounts, share: number): BuddyDuration {
  const all = counts.reduce((a, b) => a + b, 0);
  let reached = 0;
  const step = counts.findIndex((count) => (reached += count) >= share * all);
  const underMs = DELIVERY_STEPS[step];
  return underMs === null ? { overMs: DELIVERY_STEPS.at(-2) as number } : { underMs };
}
const deliveryFrom = (counts: DeliveryCounts): BuddyDelivery | null => (counts.some((n) => n > 0) ? { half: durationAt(counts, 0.5), most: durationAt(counts, 0.95) } : null);
const countsOfDays = (days: readonly (DayTotals | undefined)[]): number[] => DELIVERY_COLUMNS.map((c) => days.reduce((sum, d) => sum + (d?.[c] ?? 0), 0));

/* ---------- Days ---------- */

type Counted = "messages" | "failedSends" | "reconnects";
/** Whose the failed sends and the reconnects are is not stored. So they are shown when at least 5 people are known who can have had them: who wrote that day, and
 *  who was connected at the same moment. A day that was counted before these numbers existed has none, and is hidden. */
const PEOPLE_BEHIND = { messages: "writers", failedSends: "writers", reconnects: "connectedPeople" } as const satisfies Record<Counted, keyof DayTotals>;

const ofDay = (totals: DayTotals | undefined, what: Counted): BuddyFigure => figure(totals?.[what], totals?.[PEOPLE_BEHIND[what]]);

function totalOf(days: readonly (DayTotals | undefined)[], what: Counted): BuddyTotal {
  const figures = days.map((d) => ofDay(d, what));
  const shown = figures.filter((f) => typeof f === "number");
  return { total: shown.length === 0 ? null : shown.reduce((a, b) => a + b, 0), hiddenDays: figures.filter((f) => f === FEW).length, unknownDays: figures.filter((f) => f === null).length };
}

const MB = 1024 * 1024;
const wholeMegabytes = (bytes: number | undefined): number | null => (bytes === undefined ? null : Math.ceil(bytes / MB) * MB);

const dayView = (day: string, totals: DayTotals | undefined): BuddyDashboardDay => ({
  day,
  active: peopleFigure(totals?.active1),
  messages: ofDay(totals, "messages"),
  failedSends: ofDay(totals, "failedSends"),
  reconnects: ofDay(totals, "reconnects"),
  delivery: deliveryFrom(countsOfDays([totals])),
  storageBytes: wholeMegabytes(totals?.storageBytes)
});

function shareOf(count: BuddyFigure, people: BuddyFigure): BuddyFigure {
  if (count === null || people === null) return null;
  if (count === FEW || people === FEW) return FEW;
  return Math.min(100, Math.round((count / people) * 100));
}

/* ---------- Problems ---------- */

const NOT_WORKING: readonly BuddyProblemCode[] = ["KEYS", "SENDS"];

type ProblemRow = Awaited<ReturnType<typeof openProblems>>[number];
/** The problems about reported messages as this super admin may know them: with their own number, and since when there is one for them. A report that concerns them shows in
 *  neither, so that the page looks as it would without it. The look that opened the problem may be a little ahead of this server's clock. */
async function forViewer(rows: readonly ProblemRow[], viewerId: string, checkedAt: Date | null, now: Date): Promise<ProblemRow[]> {
  if (!rows.some((row) => ABOUT_REPORTS.has(row.code))) return [...rows];
  const known = knownTo(viewerId, await openReports(), checkedAt !== null && checkedAt > now ? checkedAt : now);
  const later = (row: ProblemRow, since: number) => new Date(Math.max(row.since.getTime(), since));
  return rows.flatMap((row) => {
    if (row.code === "REPORTS") return known.long.length === 0 ? [] : [{ ...row, amount: known.long.length, since: later(row, known.long[0].at.getTime() + WAITS_LONG_MS) }];
    if (row.code !== "REVIEWERS") return [row];
    if (known.noReviewers) return [{ ...row, amount: known.nobodyFor.length }];
    return known.nobodyFor.length === 0 ? [] : [{ ...row, amount: known.nobodyFor.length, since: later(row, known.nobodyFor[0].at.getTime()) }];
  });
}

function problemsOf(rows: readonly ProblemRow[], keys: BuddyKeysState | null, settings: BuddySettings): BuddyProblem[] {
  const open = new Map(rows.map((row) => [row.code, row]));
  const keysNow = keys !== null && keys !== "OPEN";
  return buddyProblemCodes
    .filter((code) => open.has(code) || (code === "KEYS" && keysNow))
    .map((code) => {
      const { text, todo } = problemWords(code, open.get(code)?.amount ?? null);
      return { code, text, todo, since: open.get(code)?.since.toISOString() ?? null, alertOn: alertIsOn(code, settings) };
    });
}
function healthState(problems: readonly BuddyProblem[], checkedAt: Date | null, now: Date): BuddyHealthState {
  if (problems.some((p) => NOT_WORKING.includes(p.code))) return "NOT_WORKING";
  if (problems.length > 0) return "ATTENTION";
  return checkedAt !== null && now.getTime() - checkedAt.getTime() <= CHECKED_WITHIN_MS ? "WORKING" : "UNKNOWN";
}
function offBecause(enabled: boolean, inPlan: boolean): BuddyDashboard["off"] {
  if (!inPlan) return { reason: "NOT_IN_PLAN", message: NOT_IN_PLAN_MESSAGE };
  return enabled ? null : { reason: "OFF", message: "Buddy Chat is switched off for this workspace." };
}
const cleanUpOf = (state: BuddyState | null): BuddyDashboard["health"]["cleanUp"] =>
  state?.nightAt ? { finishedAt: state.nightAt.toISOString(), ok: state.nightOk === true, unfinished: state.nightUnfinished === true } : null;

/* ---------- The answer ---------- */

/** `viewerId`: the super admin who asks. */
export async function getBuddyDashboard(days: BuddyDashboardDays, viewerId: string, now = new Date()): Promise<BuddyDashboard> {
  const { orgId } = requireTenantContext();
  const today = platformDayKey(now);
  const yesterday = shiftDayKey(today, -1);
  /** So many full days, the oldest first; the last one is `skip` days before yesterday. */
  const fullDays = (count: number, skip: number) => Array.from({ length: count }, (_, i) => shiftDayKey(yesterday, i + 1 - count - skip));
  const [range, rangeBefore] = [fullDays(days, 0), fullDays(days, days)];
  const monthAgo = shiftDayKey(yesterday, -30);
  const [{ settings }, plan, keys, state, totals, minutes, rows] = await Promise.all([
    readBuddyStored(),
    getBuddyPlan(orgId),
    workspaceKeysState(orgId, now.getTime()).catch(() => null),
    readState(),
    readTotals(rangeBefore[0] < monthAgo ? rangeBefore[0] : monthAgo, today),
    recentRows(now, 60),
    openProblems()
  ]);
  const off = offBecause(settings.enabled, plan.chat);
  const problems = off === null ? problemsOf(await forViewer(rows, viewerId, state?.checkedAt ?? null, now), keys, settings) : [];
  const [inRange, inRangeBefore] = [range, rangeBefore].map((list) => list.map((day) => totals.get(day)));
  const compared = (what: Counted) => ({ now: totalOf(inRange, what), before: totalOf(inRangeBefore, what) });
  const nowTotals = totals.get(today);
  const people = peopleFigure(nowTotals?.people);
  /** The people of the period that ends with `last`, and of the one before it. */
  const active = (what: "active1" | "active7" | "active30", last: string, period: number): BuddyPeopleFigure => {
    const count = peopleFigure(totals.get(last)?.[what]);
    return { count, percent: shareOf(count, people), before: peopleFigure(totals.get(shiftDayKey(last, -period))?.[what]) };
  };
  const status = off === null ? healthState(problems, state?.checkedAt ?? null, now) : "OFF";
  const live = connectionsIn(minutes, now);
  const files = off === null && settings.filesEnabled && plan.files ? await filesHealth(plan, nowTotals) : null;
  const usedBytes = state?.storageBytes == null ? null : Number(state.storageBytes);
  return {
    days,
    off,
    status,
    problems,
    checkedAt: state?.checkedAt?.toISOString() ?? null,
    countedAt: state?.countedAt?.toISOString() ?? null,
    use: {
      people,
      today: active("active1", today, 1),
      week: active("active7", yesterday, 7),
      month: active("active30", yesterday, 30),
      messages: compared("messages"),
      directChats: figure(nowTotals?.directChats, nowTotals?.directPeople),
      groups: figure(nowTotals?.groups, nowTotals?.groupPeople),
      quietGroups: figure(nowTotals?.quietGroups, nowTotals?.quietPeople)
    },
    health: {
      // Without a recent check nobody wrote down that there is no connection.
      connections: status === "OFF" || status === "UNKNOWN" ? null : figure(live.connections, live.people),
      deliveryNow: deliveryFrom(deliveriesOf(minutes)),
      delivery: { now: deliveryFrom(countsOfDays(inRange)), before: deliveryFrom(countsOfDays(inRangeBefore)) },
      failedSends: compared("failedSends"),
      reconnects: compared("reconnects"),
      cleanUp: cleanUpOf(state),
      keys
    },
    storage: {
      usedBytes: wholeMegabytes(usedBytes ?? undefined),
      planBytes: plan.storageMb > 0 ? plan.storageMb * MB : null,
      percent: storagePercent(usedBytes, plan.storageMb),
      warnPercent: settings.storageAlertPercent,
      measuredAt: state?.storageAt?.toISOString() ?? null
    },
    files,
    series: [...range, today].map((day) => dayView(day, totals.get(day)))
  };
}
