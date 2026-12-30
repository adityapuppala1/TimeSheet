/** How much one person may send. Counted in the workspace's database (services/hr-rate-limit-counter.ts), so every copy of the server
 *  counts together. A count that fails stops the request: the database is down then, and nothing could be saved. */
import { BUDDY_AI_LIMITS, BUDDY_CARD_LIMITS, BUDDY_CHAT_LIMITS, BUDDY_FILE_LIMITS, BUDDY_INVESTIGATION_LIMITS, BUDDY_LIMITS, BUDDY_PRIVATE_LIMITS, BUDDY_REPORT_LIMITS, BUDDY_SEARCH_LIMITS } from "@timesheet/shared";
import { AppError } from "../../middleware/error.js";
import { hrRateLimitCounter } from "../hr-rate-limit-counter.js";
import { errorCodeOf } from "../../utils/error-code.js";
import { isHrLockContention } from "../../utils/lock-contention.js";
import type { BuddyCaller } from "./gate.js";
import { buddyBusy } from "./line.js";
import { countFastPerson } from "./live/health.js";

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
/** Minutes of an hour in which somebody reaches the sending limit, until the dashboard calls it unusual. */
const FAST_MINUTES = 10;

type Counted = Pick<BuddyCaller, "id" | "orgId">;
const keyOf = (what: string, { id, orgId }: Counted) => `buddy-${what}:${orgId}:${id}`;
const tooMany = (message: string, resetAt: Date) => new AppError(429, message, { code: "BUDDY_TOO_MANY", details: { retryAfterSeconds: Math.max(1, Math.ceil((resetAt.getTime() - Date.now()) / 1000)) } });
async function count(caller: Counted, what: string, windowMs: number, limit: number, message: string): Promise<number> {
  const counter = hrRateLimitCounter().increment(keyOf(what, caller), windowMs, new Date());
  const { hits, resetAt } = await counter.catch((error: unknown) => {
    throw isHrLockContention(error) ? buddyBusy() : error;
  });
  if (hits > limit) throw tooMany(message, resetAt);
  return hits;
}

/** Of a person who is this fast in one minute only the number of such minutes is kept, for an hour, where the limit itself is counted. The health
 *  counters get "one more person", without who. The hour begins with the first such minute. */
async function countFastMinute(caller: BuddyCaller): Promise<void> {
  try {
    const { hits } = await hrRateLimitCounter().increment(`buddy-fast:${caller.orgId}:${caller.id}`, HOUR_MS, new Date());
    if (hits === FAST_MINUTES) countFastPerson(caller.orgId);
  } catch (error) {
    console.error(`[buddy] counting a fast minute failed: ${errorCodeOf(error)}`);
  }
}

const TOO_FAST = "You are sending very fast. Wait a moment and try again.";
export async function countMessage(caller: BuddyCaller): Promise<void> {
  const limit = caller.settings.messagesPerMinute;
  const hits = await count(caller, "send", MINUTE_MS, limit, TOO_FAST);
  // Exactly one message of a minute is the last one allowed, whichever server it reaches.
  if (hits === limit) await countFastMinute(caller);
}
/** Of their own, so that neither uses up what may be sent. Far more than people do by hand: each one makes every open window of the chat
 *  ask again. */
export const countEdit = (caller: BuddyCaller) => count(caller, "edit", MINUTE_MS, BUDDY_CHAT_LIMITS.editsPerMinute, "You are editing very fast. Wait a moment and try again.");
export const countReaction = (caller: BuddyCaller) => count(caller, "react", MINUTE_MS, BUDDY_CHAT_LIMITS.reactionsPerMinute, "You are reacting very fast. Wait a moment and try again.");
export const countSearch = (caller: BuddyCaller) => count(caller, "find", MINUTE_MS, BUDDY_SEARCH_LIMITS.perMinute, "You are searching very fast. Wait a moment and try again.");
/** All helpers together. A request over the limit of the hour is not counted for the day. */
export async function countAi(caller: BuddyCaller): Promise<void> {
  await count(caller, "ai-hour", HOUR_MS, BUDDY_AI_LIMITS.perHour, `You have reached ${BUDDY_AI_LIMITS.perHour} AI requests this hour.`);
  await count(caller, "ai-day", DAY_MS, BUDDY_AI_LIMITS.perDay, `You have reached ${BUDDY_AI_LIMITS.perDay} AI requests today.`);
}
/** Longer than any answer takes, all providers one after another. After that a place of a server that went away is free again. */
const AI_PLACE_MS = 10 * MINUTE_MS;
/** One AI request of a person at a time, over all copies of the server. The moment a place runs out is its owner's token: the next place of this person
 *  begins after it, so it ends later, and a request that took longer than its place never frees the one of a newer request. */
export async function aloneWithAi<T>(caller: BuddyCaller, work: () => Promise<T>): Promise<T> {
  const key = `buddy-ai-now:${caller.orgId}:${caller.id}`;
  const { hits, resetAt } = await hrRateLimitCounter().increment(key, AI_PLACE_MS, new Date());
  if (hits > 1) throw new AppError(409, "Your last AI request is still running. Wait until it is done.", { code: "BUDDY_AI_RUNNING" });
  try {
    return await work();
  } finally {
    await hrRateLimitCounter()
      .resetWindow(key, resetAt)
      .catch((error: unknown) => console.error(`[buddy] freeing the place of an AI request failed: ${errorCodeOf(error)}`));
  }
}
export const countCards = (caller: BuddyCaller) => count(caller, "cards", MINUTE_MS, BUDDY_CARD_LIMITS.perMinute, "Too many links at once. Wait a moment.");
/** Of normal and of private messages together. */
export const countReport = (caller: Counted) => count(caller, "report", DAY_MS, BUDDY_REPORT_LIMITS.perDay, `You can report ${BUDDY_REPORT_LIMITS.perDay} messages a day. Try again tomorrow.`);
export const countInvestigation = (caller: BuddyCaller) => count(caller, "investigation", DAY_MS, BUDDY_INVESTIGATION_LIMITS.perDay, `You can ask for ${BUDDY_INVESTIGATION_LIMITS.perDay} investigations a day. Try again tomorrow.`);
export const countUpload = (caller: BuddyCaller) => count(caller, "file", HOUR_MS, BUDDY_FILE_LIMITS.startsPerHour, `You can upload ${BUDDY_FILE_LIMITS.startsPerHour} files an hour. Try again later.`);
/** Together with all other messages. A fast minute is not noted: the dashboard counts nothing of Private chat. */
export const countPrivateMessage = (caller: Counted & Pick<BuddyCaller, "settings">) => count(caller, "send", MINUTE_MS, caller.settings.messagesPerMinute, TOO_FAST);
/** Setting up, asking to join and starting again, together. */
export const countPrivateStart = (caller: Counted) => count(caller, "private-start", DAY_MS, BUDDY_PRIVATE_LIMITS.startsPerDay, NO_STARTS);
const NO_STARTS = `You can set up Private chat ${BUDDY_PRIVATE_LIMITS.startsPerDay} times a day. Try again tomorrow.`;
/** Is one left? It counts nothing: asked before a code is used up. */
export async function assertPrivateStartLeft(caller: Counted): Promise<void> {
  const held = await hrRateLimitCounter().get(keyOf("private-start", caller), new Date());
  if (held && held.hits >= BUDDY_PRIVATE_LIMITS.startsPerDay) throw tooMany(NO_STARTS, held.resetAt);
}
/** Each password or code that is looked at for it, before it is. */
export const countPrivateProof = (caller: Counted) => count(caller, "private-proof", HOUR_MS, BUDDY_PRIVATE_LIMITS.proofsPerHour, "Too many tries. Try again later.");
/** Each one uses up a key of the other device. */
export const countPrivateClaim = (caller: Counted) => count(caller, "private-claim", HOUR_MS, BUDDY_PRIVATE_LIMITS.claimsPerHour, "You are starting many private chats. Try again later.");
/** Of one device, so that nobody empties the keys of a colleague. Never a refusal: the device is left out of the answer. */
export async function mayClaimAgain({ id, orgId }: Counted, deviceId: string): Promise<boolean> {
  const { hits } = await hrRateLimitCounter()
    .increment(`buddy-private-claim:${orgId}:${id}:${deviceId}`, HOUR_MS, new Date())
    .catch((error: unknown) => {
      throw isHrLockContention(error) ? buddyBusy() : error;
    });
  return hits <= BUDDY_PRIVATE_LIMITS.claimsPerDevicePerHour;
}
export const countNewGroup = (caller: BuddyCaller) => count(caller, "group", DAY_MS, BUDDY_LIMITS.newGroupsPerDay, `You can create ${BUDDY_LIMITS.newGroupsPerDay} groups a day. Try again tomorrow.`);
export const countInvite = (caller: BuddyCaller) => count(caller, "invite", DAY_MS, BUDDY_CHAT_LIMITS.invitesPerDay, `You can send ${BUDDY_CHAT_LIMITS.invitesPerDay} buddy requests a day. Try again tomorrow.`);
