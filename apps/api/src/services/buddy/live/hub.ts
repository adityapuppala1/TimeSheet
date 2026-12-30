/**
 * Every open connection of this server, by workspace. One timer for all of them, and only while there is one: with nobody connected
 * nothing here runs, and nothing is asked of any database.
 *
 * NOT MORE THAN SO MANY WORKSPACES. Each one with an open connection is asked every second, so its database client is always in use. The
 * app keeps a fixed number of clients and closes the one that was used longest ago (config/prisma.ts): with more live workspaces than
 * that, every second would open and close connections for all of them, and stop whatever the others were doing. So live workspaces get
 * at most half of the clients. Whoever comes after that is refused, and their browser asks for news now and then instead.
 */
import type { Response } from "express";
import { BUDDY_LIVE, buddyTypingSchema, buddyViewSchema } from "@timesheet/shared";
import { setAccountChangeListener, type AccountChange } from "../../../config/account-change-hook.js";
import { MAX_CACHED_CLIENTS, prisma } from "../../../config/prisma.js";
import { tenantContext } from "../../../config/tenant-context.js";
import { AppError } from "../../../middleware/error.js";
import { assertActive, openChat } from "../access.js";
import type { BuddyCaller } from "../gate.js";
import { chooseOwnersAfter } from "../owners.js";
import { listenForCommits } from "./bus.js";
import { Connection, type ConnectionPerson } from "./connection.js";
import { countClosed, countOpened, countOpenFailed } from "./health.js";
import { Room } from "./room.js";

/** `rooms`: workspaces with a connection, on this server. An object, so that a test can use a small number. */
export const buddyLiveMost = { rooms: Math.floor(MAX_CACHED_CLIENTS / 2) };
const FULL_RETRY_SECONDS = 60;

const rooms = new Map<string, { room: Room; begun: Promise<void> }>();
let timer: NodeJS.Timeout | null = null;
let closing = false;

const stopping = () => new AppError(503, "The server is restarting. Try again in a moment.", { code: "BUDDY_LIVE_UNAVAILABLE" });

const full = () => new AppError(503, "Live updates are not available right now. New messages still arrive, a little later.", { code: "BUDDY_LIVE_UNAVAILABLE", details: { retryAfterSeconds: FULL_RETRY_SECONDS } });

function everySecond(): void {
  const now = Date.now();
  for (const [orgId, { room }] of rooms) {
    room.tick(now);
    for (const connection of room.connections) {
      if (now < connection.beatAt) continue;
      connection.beatAt = now + BUDDY_LIVE.heartbeatSeconds * 1_000;
      connection.write(":\n\n");
    }
    forgetIfEmpty(orgId, room);
  }
  if (rooms.size === 0) stopTimer();
}
function forgetIfEmpty(orgId: string, room: Room): void {
  if (room.connections.size === 0 && room.expected === 0 && rooms.get(orgId)?.room === room) rooms.delete(orgId);
}
function stopTimer(): void {
  if (timer) clearInterval(timer);
  timer = null;
}

function roomOf(orgId: string): { room: Room; begun: Promise<void> } {
  const known = rooms.get(orgId);
  if (known) return known;
  const room = new Room(orgId);
  const begun = room.begin();
  const entry = { room, begun };
  rooms.set(orgId, entry);
  begun.catch(() => {
    if (rooms.get(orgId) === entry) rooms.delete(orgId);
  });
  // Outside the request that happens to be the first: its workspace must not be the one this timer runs in.
  timer ??= tenantContext.exit(() => setInterval(everySecond, 1_000));
  return entry;
}

const HEADERS = {
  "Content-Type": "text/event-stream; charset=utf-8",
  // no-transform also keeps the compression of app.ts away, which would hold events back.
  "Cache-Control": "no-store, no-transform",
  Connection: "keep-alive",
  // For nginx, which otherwise collects an answer before it passes it on.
  "X-Accel-Buffering": "no"
};

/** Account changes of the last moments. A connection that is just being opened was not in its room when they were told. */
const recentChanges: { at: number; change: AccountChange }[] = [];
const RECENT_MS = 15_000;
const RECENT_MOST = 1_000;
const isAbout = (change: AccountChange, { userId, sessionId }: Connection): boolean => change.anybody || change.userIds.includes(userId) || (sessionId !== null && change.sessionIds.includes(sessionId));

/** Answers with a stream that stays open. `allowedAt`: when the check of this request began. */
export async function openConnection(caller: BuddyCaller, person: Omit<ConnectionPerson, "userId" | "presence">, res: Response, options: { allowedAt: number; again: boolean }): Promise<void> {
  if (closing) throw stopping();
  if (!rooms.has(caller.orgId) && rooms.size >= buddyLiveMost.rooms) {
    res.set("Retry-After", String(FULL_RETRY_SECONDS));
    countOpenFailed(caller.orgId);
    throw full();
  }
  const { room, begun } = roomOf(caller.orgId);
  // Until it has joined, so that an empty room is not forgotten under it.
  room.expected += 1;
  try {
    await begun;
  } catch (error) {
    countOpenFailed(caller.orgId);
    throw error;
  } finally {
    room.expected -= 1;
  }
  if (closing) throw stopping();
  // The room was begun for nobody, and must not keep its place.
  if (res.destroyed) return forgetIfEmpty(caller.orgId, room);
  const connection = new Connection(caller.orgId, res, { ...person, userId: caller.id, presence: caller.settings.onlineStatus }, options.allowedAt);
  res.on("close", () => {
    connection.open = false;
    room.leave(connection);
    countClosed(caller.orgId);
    // Not left to the timer: whoever comes next must not be told what happened while nobody was here.
    forgetIfEmpty(caller.orgId, room);
  });
  res.on("error", () => undefined);
  res.status(200).set(HEADERS);
  res.flushHeaders();
  countOpened(caller.orgId, options.again);
  connection.beatAt = Date.now() + BUDDY_LIVE.heartbeatSeconds * 1_000;
  connection.tell({ kind: "ready", streamId: connection.id, presence: connection.presence });
  room.join(connection, recentChanges.some(({ at, change }) => at >= options.allowedAt - RECENT_MS && change.orgId === caller.orgId && isAbout(change, connection)));
  room.keepNewest(caller.id, BUDDY_LIVE.streamsPerPerson);
}

/** What this server has open for a workspace now. */
export const buddyLiveNow = (orgId: string): { connections: number; people: number } => rooms.get(orgId)?.room.count() ?? { connections: 0, people: 0 };

/** For a server that is about to stop. No new ones after this. */
export function closeBuddyStreams(): void {
  closing = true;
  stopTimer();
  for (const { room } of rooms.values()) room.closeAll("SERVER");
  rooms.clear();
}
/** Tests only: one file closes everything, the next one goes on. */
export function reopenBuddyStreamsForTests(): void {
  closing = false;
  recentChanges.length = 0;
}

/** After the workspace's settings were saved on this server. Others follow with their next check. */
export function checkBuddyStreams(orgId: string): void {
  rooms.get(orgId)?.room.doubt(() => true);
}

/* ---------- What a window shows, and typing ---------- */

export async function setView(caller: BuddyCaller, input: unknown): Promise<void> {
  const { streamId, chatIds, userIds, idle } = buddyViewSchema.parse(input);
  const room = rooms.get(caller.orgId)?.room;
  const connection = [...(room?.connections ?? [])].find((c) => c.id === streamId && c.userId === caller.id);
  // On another server, or closed since. The browser says it again after its next "ready".
  if (!room || !connection) throw new AppError(409, "This connection is no longer open.", { code: "BUDDY_STREAM_GONE" });
  room.presence.watch(connection, chatIds, userIds, idle);
}

/** This person now hides whether they are there, or no longer. */
export function doubtPerson(orgId: string, userId: string): void {
  const room = rooms.get(orgId)?.room;
  room?.presence.doubt(userId, room.connections);
}

/** When somebody was last told that this person types in this chat. */
const typedAt = new Map<string, number>();
const TYPING_KEPT = 2_000;

export async function sayTyping(caller: BuddyCaller, input: unknown): Promise<void> {
  const { chatId } = buddyTypingSchema.parse(input);
  const key = `${caller.orgId}:${caller.id}:${chatId}`;
  const now = Date.now();
  // A little less than what browsers keep to, for one that was early.
  if (now - (typedAt.get(key) ?? 0) < BUDDY_LIVE.typingEverySeconds * 900) return;
  const access = await openChat(prisma, caller, chatId);
  assertActive(access);
  typedAt.delete(key);
  typedAt.set(key, now);
  for (const [old, at] of typedAt) {
    if (typedAt.size <= TYPING_KEPT && now - at < BUDDY_LIVE.typingShownSeconds * 1_000) break;
    typedAt.delete(old);
  }
  const room = rooms.get(caller.orgId)?.room;
  if (room) await room.presence.typing(prisma, caller, access, room.connections);
}

/* ---------- What happens elsewhere on this server ---------- */

/** Exported for tests: a server that does not hear a commit is another server. */
export const hearCommits = (): void => listenForCommits((orgId) => rooms.get(orgId)?.room.committed());
hearCommits();

setAccountChangeListener((change: AccountChange) => {
  const now = Date.now();
  while (recentChanges.length > 0 && (recentChanges[0].at < now - RECENT_MS || recentChanges.length >= RECENT_MOST)) recentChanges.shift();
  recentChanges.push({ at: now, change });
  rooms.get(change.orgId)?.room.doubt((c) => isAbout(change, c));
  chooseOwnersAfter(change);
});
