/**
 * Once after a server has started: in which workspaces is Buddy Chat switched on? Without it a server would look after a workspace only when somebody uses it
 * there, so a server with wrong keys could stay unseen, and an open alert about them be called solved.
 *
 * One small read for each workspace, one after the other with a pause, so that a start is no burst. A workspace that was read meanwhile is left out, and one that
 * can't be read is tried again a few minutes later, a few times. After that nothing is asked any more: where it is off, the next one to switch it on says so.
 */
import { controlPrisma } from "../../../config/control-prisma.js";
import { errorCodeOf } from "../../../utils/error-code.js";
import { inWorkspace, lookUpWorkspace } from "../live/workspace.js";
import { areReportsOpen, rememberOpenReports } from "../reports/open-in.js";
import { readBuddyStored } from "../settings.js";
import { rememberSwitch, switchIsKnown } from "../switched-on.js";

export interface LearnPace {
  /** Before the first one: a server that starts has other work. */
  firstMs: number;
  /** All of them together. Well under the 30 quiet minutes after which a problem counts as solved (alerts.ts). */
  spreadMs: number;
  longestPauseMs: number;
  /** One that does not answer is left behind after this. */
  longestReadMs: number;
  againMs: number;
  rounds: number;
}
const PACE: LearnPace = { firstMs: 20_000, spreadMs: 8 * 60_000, longestPauseMs: 1_000, longestReadMs: 10_000, againMs: 5 * 60_000, rounds: 3 };

const wait = (ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms).unref(); });

async function learnOne(orgId: string, longestMs: number): Promise<void> {
  const read = async () => {
    const workspace = await lookUpWorkspace(orgId);
    if (workspace) await inWorkspace(workspace, async () => {
      // Switched off, people may still wait for an answer to a report (reports/open-in.ts).
      if (!(await readBuddyStored()).settings.enabled && (await areReportsOpen())) rememberOpenReports(orgId);
    });
    else rememberSwitch(orgId, false);
  };
  await Promise.race([read(), wait(longestMs).then(() => Promise.reject(Object.assign(new Error("No answer."), { code: "BUDDY_NO_ANSWER" })))]);
}

/** How many could not be read. */
async function learnRound(pace: LearnPace): Promise<number> {
  const all = await controlPrisma.organization.findMany({ where: { status: { in: ["ACTIVE", "GRACE"] }, database: { isNot: null } }, select: { id: true } });
  const pauseMs = Math.min(pace.longestPauseMs, pace.spreadMs / Math.max(1, all.length));
  let failed = 0;
  for (const { id } of all) {
    if (switchIsKnown(id)) continue;
    try {
      await learnOne(id, pace.longestReadMs);
    } catch (error) {
      failed += 1;
      console.warn(`[buddy-watch] a workspace could not be asked whether Buddy Chat is on: ${errorCodeOf(error)}`);
    }
    await wait(pauseMs);
  }
  return failed;
}

export async function learnSwitchedOn(over: Partial<LearnPace> = {}): Promise<void> {
  const pace = { ...PACE, ...over };
  await wait(pace.firstMs);
  for (let round = 1; round <= pace.rounds; round++) {
    if (round > 1) await wait(pace.againMs);
    const failed = await learnRound(pace).catch((error: unknown) => {
      console.warn(`[buddy-watch] the workspaces could not be read: ${errorCodeOf(error)}`);
      return 1;
    });
    if (failed === 0) return;
  }
}
