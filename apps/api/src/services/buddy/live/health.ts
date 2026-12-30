/**
 * Simple counters of Buddy Chat on this server, for the usage and health dashboard. In memory: they begin again when the server starts,
 * and each server counts its own. Numbers only. dashboard/health-rows.ts writes them down once a minute, for all servers together.
 */

/** Deliveries by how long they took from being stored to being sent on. `until` in milliseconds; null: longer. */
export const DELIVERY_STEPS = [100, 300, 1_000, 1_500, 5_000, 10_000, null] as const;
const MINUTES = 60;

export interface BuddyMinute {
  /** Minutes since 1970. */
  minute: number;
  /** One count for each step of DELIVERY_STEPS. */
  delivered: number[];
  sent: number;
  /** Messages that could not be saved because of the server or its database, not because they were refused. */
  failedSends: number;
  opened: number;
  /** Connections that could not be opened because of the server. */
  openFailed: number;
  reconnects: number;
  /** Connections closed because the browser did not read fast enough. */
  slowClosed: number;
  /** People who reached the sending limit in their tenth minute of an hour (limits.ts). */
  fastPeople: number;
  /** Open when last looked in this minute, and of how many people. */
  connections: number;
  people: number;
  /** New events were not read for longer than STALLED_MS. */
  stalled: boolean;
  /** This server can't open the workspace's chats. */
  keysWrong: boolean;
}
export const STALLED_MS = 10_000;
export interface BuddyNightlyResult {
  finishedAt: string;
  ok: boolean;
  /** Not everything was deleted in the time there is; the next night goes on. */
  unfinished: boolean;
  messagesDeleted: number;
  chatsHeld: number;
  ownersChosen: number;
}
export interface BuddyHealth {
  since: string;
  openStreams: number;
  minutes: BuddyMinute[];
  nightly: BuddyNightlyResult | null;
}

interface Counted {
  streams: number;
  minutes: BuddyMinute[];
  nightly: BuddyNightlyResult | null;
}
const started = new Date().toISOString();
const workspaces = new Map<string, Counted>();

function counted(orgId: string): Counted {
  const entry = workspaces.get(orgId) ?? { streams: 0, minutes: [], nightly: null };
  workspaces.set(orgId, entry);
  return entry;
}
function thisMinute(orgId: string): BuddyMinute {
  const { minutes } = counted(orgId);
  const minute = Math.floor(Date.now() / 60_000);
  const last = minutes.at(-1);
  if (last?.minute === minute) return last;
  const fresh: BuddyMinute = { minute, delivered: DELIVERY_STEPS.map(() => 0), sent: 0, failedSends: 0, opened: 0, openFailed: 0, reconnects: 0, slowClosed: 0, fastPeople: 0, connections: 0, people: 0, stalled: false, keysWrong: false };
  minutes.push(fresh);
  if (minutes.length > MINUTES) minutes.splice(0, minutes.length - MINUTES);
  return fresh;
}

export function countOpened(orgId: string, again: boolean): void {
  counted(orgId).streams += 1;
  const now = thisMinute(orgId);
  now.opened += 1;
  if (again) now.reconnects += 1;
}
export function countOpenFailed(orgId: string): void {
  thisMinute(orgId).openFailed += 1;
}
export function countClosed(orgId: string): void {
  counted(orgId).streams -= 1;
}
export function countSlow(orgId: string): void {
  thisMinute(orgId).slowClosed += 1;
}
export function countDelivered(orgId: string, tookMs: number, connections: number): void {
  if (connections === 0) return;
  const step = DELIVERY_STEPS.findIndex((until) => until === null || tookMs < until);
  thisMinute(orgId).delivered[step] += connections;
}
export function countSend(orgId: string, failed: boolean): void {
  thisMinute(orgId)[failed ? "failedSends" : "sent"] += 1;
}
export function countFastPerson(orgId: string): void {
  thisMinute(orgId).fastPeople += 1;
}
export function noteStalled(orgId: string): void {
  thisMinute(orgId).stalled = true;
}
export function noteNow(orgId: string, now: Pick<BuddyMinute, "connections" | "people" | "keysWrong">): void {
  Object.assign(thisMinute(orgId), now);
}
export function rememberNightly(orgId: string, result: BuddyNightlyResult): void {
  counted(orgId).nightly = result;
}

/** The last hour of one workspace, as this server saw it. */
export function buddyHealth(orgId: string): BuddyHealth {
  const entry = workspaces.get(orgId);
  const from = Math.floor(Date.now() / 60_000) - MINUTES;
  return { since: started, openStreams: entry?.streams ?? 0, minutes: (entry?.minutes ?? []).filter((m) => m.minute > from).map((m) => ({ ...m, delivered: [...m.delivered] })), nightly: entry?.nightly ?? null };
}
