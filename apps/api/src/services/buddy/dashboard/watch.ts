/**
 * Once a minute, for each workspace with Buddy Chat switched on (workers/buddy-watch.worker.ts):
 *   1. every server writes down what it counted itself, and whether its keys open the chats;
 *   2. one server looks for problems and tells of them (alerts.ts);
 *   3. every ten minutes one server counts the totals of the day (daily.ts);
 *   4. the server of step 2 also tells the reviewers of reports nobody was told of yet (reports/tell.ts), and sends the emails about missed mentions
 *      (notices/mention-mail.ts), and looks after requests for investigations (investigations/upkeep.ts). That goes on next to the looks, because a mail server can be slow.
 *      The emails are a round of their own: it can take many minutes at the limit of mails a minute, and the reviewers must not wait for it.
 *
 * ONE SLOW WORKSPACE KEEPS NOBODY WAITING. A few are looked at together, and one that takes longer than LONGEST_LOOK_MS gives its place to the next; it is not
 * looked at a second time while the first look goes on. Counting is a queue of its own next to the looks.
 *
 * WHO TAKES THE TURN is decided in the workspace's own database (state.ts, takeTurn) and not by runOncePerTick: each server knows only the workspaces it was asked
 * about, so one turn for all workspaces could go to a server that does not know them all. The steps after it are safe with two servers anyway.
 *
 * SWITCHED OFF, or not in the plan: nothing is counted, no super admin is told, and what was open is neither open nor solved. Only the reviewers are still told of the
 * reports that wait (reports/open-in.ts): somebody asked for help, and a switch does not answer them. Requests for investigations end as they would have.
 */
import { prisma } from "../../../config/prisma.js";
import { errorCodeOf } from "../../../utils/error-code.js";
import { runInBackground } from "../../../utils/run-in-background.js";
import { buddyLiveNow } from "../live/hub.js";
import { inWorkspace, lookUpWorkspace } from "../live/workspace.js";
import { getBuddyPlan, readBuddyStored } from "../settings.js";
import { rememberSwitch, switchedOn, whenSwitchedOff } from "../switched-on.js";
import { inTurns } from "../shared-read.js";
import { mailMissedMentions } from "../notices/mention-mail.js";
import { openReportsIn, forgetOpenReports, rememberOpenReports, tellWhileOff } from "../reports/open-in.js";
import { keepInvestigations } from "../investigations/upkeep.js";
import { tellReviewers } from "../reports/tell.js";
import { openReports } from "../reports/who.js";
import { filesVerdicts } from "../files/health.js";
import { readFileState } from "../files/scanner.js";
import { workspaceKeysState } from "../workspace-key.js";
import { applyVerdicts } from "./alerts.js";
import { countIfDue, countIsDue } from "./daily.js";
import { forgetOldMinutes, recentRows, writeHealth } from "./health-rows.js";
import { ensureState, pauseAlerts, takeTurn, updateState } from "./state.js";
import { cleanUpVerdict, keysVerdict, liveVerdict, reportsVerdict, reviewersVerdict, sendingVerdict, sendsVerdict, storagePercent, storageVerdicts } from "./verdicts.js";

/** A little less than the minute between two looks. */
const CHECK_EVERY_MS = 50_000;
const LOOKS_AT_ONCE = 5;
const LONGEST_LOOK_MS = 15_000;
const COUNTS_AT_ONCE = 2;

const off = async (): Promise<false> => {
  await pauseAlerts(prisma);
  return false;
};

/** One of them that fails does not keep the other from it. */
async function tellAndKeep(now: Date): Promise<void> {
  try {
    await tellReviewers(now);
  } finally {
    await keepInvestigations(now);
  }
}

/** NOTICES are quick. MAILS go one after the other, each when the mail server takes it. */
type Afterwards = (work: () => Promise<void>, what: "NOTICES" | "MAILS") => void;
/** Inside the workspace. True: this server may count its totals now. `afterwards` gets what the server with this minute's turn has to send. */
export async function watchWorkspace(orgId: string, now = new Date(), afterwards: Afterwards = () => undefined): Promise<boolean> {
  const { settings } = await readBuddyStored();
  if (!settings.enabled) return off();
  const keys = await workspaceKeysState(orgId, now.getTime());
  await writeHealth(orgId, { ...buddyLiveNow(orgId), keysWrong: keys !== "OPEN" });
  await forgetOldMinutes(orgId, now);
  const before = await ensureState();
  if (!(await takeTurn("checkedAt", now, new Date(now.getTime() - CHECK_EVERY_MS)))) return false;
  const plan = await getBuddyPlan(orgId);
  if (!plan.chat) {
    afterwards(() => tellAndKeep(now), "NOTICES");
    return off();
  }
  if (before.onSince === null) await updateState({ onSince: now });
  const state = { ...before, onSince: before.onSince ?? now };
  const [rows, reports, files] = await Promise.all([recentRows(now, 60), openReports(), readFileState()]);
  const keysAre = keysVerdict(keys, rows, now);
  await applyVerdicts(
    {
      KEYS: keysAre,
      SENDS: sendsVerdict(rows, now),
      LIVE: liveVerdict(rows, now),
      // A server without keys does not run the night: that is the other problem.
      CLEANUP: keysAre.is === "BAD" ? { is: "UNKNOWN" } : cleanUpVerdict(state, now),
      ...storageVerdicts(storagePercent(state.storageBytes === null ? null : Number(state.storageBytes), plan.storageMb), settings.storageAlertPercent),
      SENDING: sendingVerdict(rows, now),
      REVIEWERS: reviewersVerdict(reports, now),
      REPORTS: reportsVerdict(reports, now),
      ...filesVerdicts(files, settings.filesEnabled && plan.files, now)
    },
    settings,
    now
  );
  afterwards(() => tellAndKeep(now), "NOTICES");
  afterwards(async () => {
    await mailMissedMentions(settings, now);
  }, "MAILS");
  return countIsDue(state, now);
}

/* ---------- All workspaces of this server ---------- */

/** What goes on now, by workspace. None of them ever fails. */
const looking = new Map<string, Promise<void>>();
const counting = new Map<string, Promise<void>>();
const sending = new Map<string, Promise<void>>();
/** One round of emails at a time. Who already got one is decided in the database (mention-mail.ts), so another server's round sends none twice either. */
const mailing = new Map<string, Promise<void>>();
const lookTurns = inTurns(1, LOOKS_AT_ONCE);
const countTurns = inTurns(1, COUNTS_AT_ONCE);

/** Starts it, unless the same is still going on for this workspace. */
function once(running: Map<string, Promise<void>>, orgId: string, what: string, work: () => Promise<void>): Promise<void> {
  const known = running.get(orgId);
  if (known) return known;
  const all = work()
    .catch((error: unknown) => console.error(`[buddy-watch] a workspace could not be ${what}: ${errorCodeOf(error)}`))
    .finally(() => running.delete(orgId));
  running.set(orgId, all);
  return all;
}

/** Ends with `work`, or when the time is over; the work goes on then. */
async function atMost(ms: number, work: Promise<void>): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  const over = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, ms);
  });
  await Promise.race([work, over]);
  clearTimeout(timer);
}

async function look(orgId: string, now: Date): Promise<void> {
  const began = Date.now();
  const workspace = await lookUpWorkspace(orgId);
  if (!workspace) return rememberSwitch(orgId, false);
  const afterwards: Afterwards = (work, what) => {
    const [running, failed] = what === "MAILS" ? ([mailing, "mailed about mentions"] as const) : ([sending, "told about reports"] as const);
    runInBackground(once(running, orgId, failed, () => inWorkspace(workspace, work)), "buddy-watch");
  };
  if (!(await inWorkspace(workspace, () => watchWorkspace(orgId, now, afterwards)))) return;
  // It may have waited in the queue: the time is that of its beginning.
  const count = () => countTurns(orgId, () => inWorkspace(workspace, () => countIfDue(new Date(now.getTime() + Date.now() - began))));
  runInBackground(once(counting, orgId, "counted", count), "buddy-watch");
}

async function lookWhileOff(orgId: string, now: Date): Promise<void> {
  const workspace = await lookUpWorkspace(orgId);
  if (!workspace) return forgetOpenReports(orgId);
  await inWorkspace(workspace, () => tellWhileOff(orgId, now));
}
whenSwitchedOff(rememberOpenReports);

/** Is there anything to look at? */
export const somethingToWatch = (): boolean => switchedOn().length > 0 || openReportsIn().length > 0;

/** Every workspace this server knows of. One that fails or is slow does not keep the others waiting. */
export async function watchAll(now = new Date(), longestMs = LONGEST_LOOK_MS): Promise<void> {
  const on = new Set(switchedOn());
  const all = [...on, ...openReportsIn().filter((orgId) => !on.has(orgId))];
  await Promise.all(
    all.filter((orgId) => !looking.has(orgId)).map((orgId) => lookTurns(orgId, () => atMost(longestMs, once(looking, orgId, "checked", () => (on.has(orgId) ? look(orgId, now) : lookWhileOff(orgId, now))))))
  );
}

/** Ends when nothing is being counted or sent. For tests, and only useful where nothing new begins. */
export const countsFinished = (): Promise<unknown> => Promise.all([...counting.values(), ...sending.values(), ...mailing.values()]);
