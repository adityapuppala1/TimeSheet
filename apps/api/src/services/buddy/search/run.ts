/**
 * Fills the search tables in the background (workers/buddy-search.worker.ts, every minute). Only for workspaces that have Buddy Chat switched on:
 * where nobody uses it, nothing is asked of any database.
 *
 * SMALL ON PURPOSE. One workspace has one connection at work, two workspaces at once at most on one server, and after each piece of work comes a
 * rest as long as the work took. So a server spends at most half of one connection's time on it, also on the first evening with a hundred
 * thousand old messages. The search reads what is not in the table yet by itself, so nobody has to wait for this.
 */
import { Prisma } from "@prisma/client";
import { prisma } from "../../../config/prisma.js";
import { errorCodeOf } from "../../../utils/error-code.js";
import { SERVER_READABLE_KINDS } from "../access.js";
import type { KeyHolder } from "../keys.js";
import { inWorkspace, lookUpWorkspace } from "../live/workspace.js";
import { readBuddyStored } from "../settings.js";
import { inTurns } from "../shared-read.js";
import { switchedOn } from "../switched-on.js";
import { usualWorkspaceKey } from "../workspace-key.js";
import { fillChat, type Pace } from "./fill.js";

const CHATS_AT_ONCE = 100;
/** Of one run for one workspace. The next one begins a moment later and goes on. */
const LONGEST_MS = 50_000;
const LEAST_REST_MS = 5;

/** A rest as long as the work before it. */
function gently(longestMs: number): Pace {
  const until = Date.now() + longestMs;
  let since = performance.now();
  return {
    rest: async () => {
      await new Promise((resolve) => setTimeout(resolve, Math.max(LEAST_REST_MS, performance.now() - since)));
      since = performance.now();
    },
    over: () => Date.now() > until
  };
}

/** Chats with something new, the ones people write in now first, without those another server is at. A kind the server may not read would take a
 *  place here at every turn, so it is left out already; fill.ts refuses it by itself too. */
const chatsToFill = () => prisma.$queryRaw<{ id: number | bigint }[]>`
  SELECT id FROM \`BuddyChat\` WHERE wrappedKey IS NOT NULL AND kind IN (${Prisma.join([...SERVER_READABLE_KINDS])}) AND (indexedSeq < lastSeq OR (indexedSeq > 0 AND indexedChangeSeq < lastChangeSeq)) AND (indexingUntil IS NULL OR indexingUntil < UTC_TIMESTAMP(3))
  ORDER BY lastMessageAt DESC LIMIT ${CHATS_AT_ONCE}`;

/** Inside the workspace. How many messages were indexed, and whether everything is. */
export async function fillWorkspace(orgId: string, longestMs = LONGEST_MS, pace: Pace = gently(longestMs)): Promise<{ indexed: number; finished: boolean }> {
  if (!(await readBuddyStored()).settings.enabled) return { indexed: 0, finished: true };
  const workspaceKey = await usualWorkspaceKey(orgId);
  // A server without the right keys: another one does it, and the dashboard tells of it.
  if (!workspaceKey) return { indexed: 0, finished: true };
  const holder: KeyHolder = { orgId, workspaceKey };
  let indexed = 0;
  let failed = 0;
  let whole = true;
  for (;;) {
    const chats = await chatsToFill();
    let moved = false;
    for (const { id } of chats) {
      if (pace.over()) return { indexed, finished: false };
      try {
        const done = await fillChat(holder, Number(id), pace);
        indexed += done?.indexed ?? 0;
        moved ||= done !== null;
        whole &&= done?.finished !== false;
      } catch (error) {
        failed += 1;
        console.error(`[buddy-search] a chat could not be indexed: ${errorCodeOf(error)}`);
      }
      await pace.rest();
    }
    if (chats.length < CHATS_AT_ONCE || !moved || failed > 0) return { indexed, finished: whole && failed === 0 };
  }
}

const turns = inTurns(1, 2);
/** Every workspace this server knows with Buddy Chat switched on. One that fails does not keep the others waiting. */
export async function fillAll(): Promise<void> {
  await Promise.all(
    switchedOn().map((orgId) =>
      turns(orgId, async () => {
        const workspace = await lookUpWorkspace(orgId);
        if (workspace) await inWorkspace(workspace, () => fillWorkspace(orgId));
      }).catch((error: unknown) => console.error(`[buddy-search] a workspace could not be indexed: ${errorCodeOf(error)}`))
    )
  );
}
