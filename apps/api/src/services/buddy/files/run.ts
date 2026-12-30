/**
 * What happens to files every minute (workers/buddy-files.worker.ts), for each workspace this server knows with Buddy Chat switched on. In two parts:
 *   FIRST what is quick, for every workspace: deleting what is over, sending what is ready, asking after the scanner, and beginning to check what waits.
 *   THEN, beside the next minutes, files that are checked again: one of each workspace in turn, for RESCAN_MS altogether. So a workspace with many files takes nothing from the
 *   others, and no large file keeps the quick part of the next minute waiting.
 */
import { prisma } from "../../../config/prisma.js";
import { errorCodeOf } from "../../../utils/error-code.js";
import { inWorkspace, lookUpWorkspace } from "../live/workspace.js";
import { getBuddyPlan, readBuddyStored } from "../settings.js";
import { inTurns } from "../shared-read.js";
import { switchedOn } from "../switched-on.js";
import { usualWorkspaceKey } from "../workspace-key.js";
import { checkSoon } from "./check.js";
import { dropPaused } from "./clean.js";
import { putUpReady } from "./group-picture.js";
import { rescanNext } from "./rescan.js";
import { sweepReleased } from "./rows.js";
import { checkScanner, closeDoubted } from "./scanner.js";
import { sendReady } from "./send.js";
import { dropTemps } from "./store.js";

const RESCAN_MS = 30_000;

/** Inside the workspace. True: the scanner is trusted, so files can be checked again. */
export async function mindFiles(orgId: string): Promise<boolean> {
  await dropPaused(new Date());
  await sweepReleased(orgId);
  await dropTemps(orgId);
  const { settings } = await readBuddyStored();
  if (!settings.enabled) return false;
  await sendReady();
  await putUpReady();
  // Also with files switched off: those that were sent can still be opened.
  await closeDoubted();
  if (!settings.filesEnabled) return false;
  const plan = await getBuddyPlan(orgId);
  if (!plan.files) return false;
  // Before anything is checked: a scanner that was away or never tested is trusted only after its test.
  const { scanner } = await checkScanner(Math.min(settings.maxFileMb, plan.maxFileMb));
  if (scanner !== "OK") return false;
  // Not waited for: one large file must not keep the others from being looked after.
  checkSoon(orgId);
  return true;
}

/** One file of this workspace. False: there is nothing more to do in it now. */
async function rescanOne(orgId: string, until: number): Promise<boolean> {
  const workspace = await lookUpWorkspace(orgId);
  if (!workspace) return false;
  return inWorkspace(workspace, async () => {
    const workspaceKey = await usualWorkspaceKey(orgId);
    if (!workspaceKey) return false;
    const waits = await prisma.buddyFile.findFirst({ where: { state: "WAITING" }, select: { id: true } });
    const began = Date.now();
    if (!(await rescanNext({ orgId, workspaceKey }, waits !== null))) return false;
    // A rest as long as the work: the scanner is there for others as well.
    await new Promise((resolve) => setTimeout(resolve, Math.max(0, Math.min(Date.now() - began, until - Date.now()))));
    return true;
  });
}
/** Where the last run stopped: the next one begins there. */
let nextUp: string | null = null;
/** One file of each in turn, until nothing is left or the time is over. A file that was begun is finished. */
export async function rescanAll(orgIds: readonly string[], longestMs = RESCAN_MS): Promise<void> {
  const until = Date.now() + longestMs;
  const from = Math.max(0, orgIds.indexOf(nextUp ?? ""));
  const line = [...orgIds.slice(from), ...orgIds.slice(0, from)];
  while (line.length > 0 && Date.now() < until) {
    const orgId = line.shift()!;
    try {
      if (await rescanOne(orgId, until)) line.push(orgId);
    } catch (error) {
      console.error(`[buddy-files] files of a workspace could not be checked again: ${errorCodeOf(error)}`);
    }
  }
  nextUp = line[0] ?? null;
}

const turns = inTurns(1, 2);
let rescanning: Promise<void> | null = null;
/** One that fails does not keep the others waiting. Ends with the quick part. */
export async function mindAll(): Promise<void> {
  const trusted = await Promise.all(
    switchedOn().map(async (orgId) => {
      try {
        const workspace = await lookUpWorkspace(orgId);
        return workspace && (await turns(orgId, () => inWorkspace(workspace, () => mindFiles(orgId)))) ? [orgId] : [];
      } catch (error) {
        console.error(`[buddy-files] a workspace could not be looked after: ${errorCodeOf(error)}`);
        return [];
      }
    })
  );
  rescanning ??= rescanAll(trusted.flat()).finally(() => {
    rescanning = null;
  });
}
/** Ends when nothing is being checked again. For tests. */
export const rescansFinished = (): Promise<unknown> => Promise.resolve(rescanning);
