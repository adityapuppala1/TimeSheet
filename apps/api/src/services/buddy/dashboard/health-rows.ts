/**
 * What the servers counted in the last minutes, in one table: each server writes its own rows once a minute, and whoever asks adds them up.
 *
 * A ROW IS WRITTEN WHOLE each time (the numbers of that minute so far, not what was added), so a write that is repeated changes nothing. What
 * was counted since the last write is lost when a server stops: at most about a minute.
 */
import { randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
import { prisma } from "../../../config/prisma.js";
import { errorCodeOf } from "../../../utils/error-code.js";
import { buddyHealth, noteNow, type BuddyMinute } from "../live/health.js";

const MINUTE_MS = 60_000;
export const minuteOf = (at: Date | number): number => Math.floor(Number(at) / MINUTE_MS);
const KEPT_MINUTES = 3 * 24 * 60;

/** The columns of DELIVERY_STEPS (live/health.ts), in the same order. */
export const DELIVERY_COLUMNS = ["under100", "under300", "under1000", "under1500", "under5000", "under10000", "over10000"] as const;
const NUMBERS = ["sent", "failedSends", "opened", "openFailed", "reconnects", "slowClosed", "fastPeople", "connections", "people"] as const;
const FLAGS = ["stalled", "keysWrong"] as const;
const COLUMNS = [...NUMBERS, ...FLAGS, ...DELIVERY_COLUMNS];
const named = (columns: readonly string[]) => Prisma.raw(columns.map((c) => `\`${c}\``).join(", "));

/** This start of this server. Says nothing about anybody. */
const SERVER = randomUUID();

const valuesOf = (m: BuddyMinute, server: string) => Prisma.sql`(${Prisma.join([m.minute, server, ...NUMBERS.map((c) => m[c]), ...FLAGS.map((c) => m[c]), ...m.delivered])})`;

export async function storeMinutes(minutes: readonly BuddyMinute[], server = SERVER): Promise<void> {
  if (minutes.length === 0) return;
  const replace = Prisma.raw(COLUMNS.map((c) => `\`${c}\` = VALUES(\`${c}\`)`).join(", "));
  await prisma.$executeRaw`INSERT INTO \`BuddyHealthMinute\` (${named(["minute", "server", ...COLUMNS])}) VALUES ${Prisma.join(minutes.map((m) => valuesOf(m, server)))} ON DUPLICATE KEY UPDATE ${replace}`;
}

/** The newest minute that was written for each workspace, and whether somebody was connected then. */
const written = new Map<string, { upTo: number; connected: boolean }>();

/** Writes what is new since the last time. With nothing counted, nobody connected and the right keys there is nothing to write. */
export async function writeHealth(orgId: string, now: Pick<BuddyMinute, "connections" | "people" | "keysWrong">): Promise<void> {
  const before = written.get(orgId);
  const connected = now.connections > 0;
  if (connected || now.keysWrong || before?.connected) noteNow(orgId, now);
  const minutes = buddyHealth(orgId).minutes.filter((m) => m.minute >= (before?.upTo ?? 0));
  if (minutes.length === 0) return;
  await storeMinutes(minutes);
  written.set(orgId, { upTo: minutes.at(-1)!.minute, connected });
}

export type HealthRow = Prisma.BuddyHealthMinuteGetPayload<object>;
/** The rows of the last minutes, the running one included. */
export const recentRows = (now: Date, minutes: number): Promise<HealthRow[]> => prisma.buddyHealthMinute.findMany({ where: { minute: { gte: minuteOf(now) - minutes } }, orderBy: { minute: "asc" } });

/** Connections at the last look of every server that wrote something within the last minutes. `people`: at least so many different ones; two servers may
 *  have the same person. */
export function connectionsIn(rows: readonly HealthRow[], now: Date): { connections: number; people: number } {
  const last = new Map(rows.filter((r) => r.minute >= minuteOf(now) - 2).map((r) => [r.server, r]));
  const servers = [...last.values()];
  return { connections: servers.reduce((sum, r) => sum + r.connections, 0), people: Math.max(0, ...servers.map((r) => r.people)) };
}

export type DeliveryCounts = readonly number[];
export const deliveriesOf = (rows: readonly HealthRow[]): number[] => DELIVERY_COLUMNS.map((c) => rows.reduce((sum, r) => sum + r[c], 0));

/** The sums of all servers from one moment to another, for the totals of a day. `connectedPeople`: so many different people were connected at the same moment, at
 *  least: the most that one server had. */
export async function sumMinutes(from: Date, to: Date): Promise<Record<"sent" | "failedSends" | "reconnects" | "connectedPeople" | (typeof DELIVERY_COLUMNS)[number], number>> {
  const { _sum, _max } = await prisma.buddyHealthMinute.aggregate({
    where: { minute: { gte: minuteOf(from), lt: minuteOf(to) } },
    _sum: { sent: true, failedSends: true, reconnects: true, under100: true, under300: true, under1000: true, under1500: true, under5000: true, under10000: true, over10000: true },
    _max: { people: true }
  });
  return Object.fromEntries(Object.entries({ ..._sum, connectedPeople: _max.people }).map(([column, sum]) => [column, sum ?? 0])) as Awaited<ReturnType<typeof sumMinutes>>;
}

const FORGET_EVERY_MS = 60 * MINUTE_MS;
const forgotten = new Map<string, number>();
/** Once an hour on each server that writes rows: whoever writes them clears them away, also where nothing is counted or looked for. A failure waits for the next hour. */
export async function forgetOldMinutes(orgId: string, now: Date): Promise<void> {
  if (Math.abs(now.getTime() - (forgotten.get(orgId) ?? 0)) < FORGET_EVERY_MS) return;
  forgotten.set(orgId, now.getTime());
  try {
    await prisma.buddyHealthMinute.deleteMany({ where: { minute: { lt: minuteOf(now) - KEPT_MINUTES } } });
  } catch (error) {
    console.error(`[buddy-watch] clearing old rows failed: ${errorCodeOf(error)}`);
  }
}
