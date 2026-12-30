/**
 * The totals of a day, counted in the background every ten minutes and kept for 13 months. This is the only part of the dashboard that reads
 * chats and messages, and only numbers leave it: who the counted people are is known in memory for as long as one count takes.
 *
 * WHO IS ACTIVE: see packages/shared/src/buddy-dashboard.ts. Reading has no time of its own in the database. What is stored is how far
 * somebody has read, so the message they read last says it: when it was sent in the period and after they joined, they were here in the period.
 *
 * A DAY ONLY GROWS. Its totals are stored as the largest number seen, so a message that is erased later, or a read mark that has moved on to the next day, does not
 * make a day that is over smaller. The numbers that describe a moment (how many chats there are) are the last ones of the day.
 *
 * ONE COUNT AT A TIME, and ten minutes between two, however long it takes and whether it worked or not: whoever counts keeps the turn (state.ts,
 * keepCounting). Only the first count of a new day comes sooner, once.
 *
 * A day on which nothing ran has no rows: it is not known, and nothing is made up for it.
 */
import { Prisma } from "@prisma/client";
import { prisma } from "../../../config/prisma.js";
import { platformDayKey, platformDayStart, shiftDayKey } from "../../../utils/platform-time.js";
import { mayUseWhere } from "../people.js";
import { DELIVERY_COLUMNS, sumMinutes } from "./health-rows.js";
import { estimateStorage } from "./storage.js";
import { COUNTING_SIGN_MS, ensureState, keepCounting, takeTurn, updateState, type BuddyState } from "./state.js";

const DAY_MS = 86_400_000;
const COUNT_EVERY_MS = 10 * 60_000;
const STORAGE_EVERY_MS = 60 * 60_000;
/** 13 months. */
const KEPT_DAYS = 397;
const QUIET_DAYS = 30;

/** `writers`: how many different people wrote the messages. `connectedPeople`: health-rows.ts, sumMinutes. Both decide what of the day is shown (view.ts). */
const GROWING = ["active1", "active7", "active30", "messages", "writers", "sent", "failedSends", "reconnects", "connectedPeople", ...DELIVERY_COLUMNS] as const;
/** `...People`: of how many people a number of chats tells, so that it can be hidden when they are few. */
const MOMENT = ["people", "directChats", "directPeople", "groups", "groupPeople", "quietGroups", "quietPeople", "storageBytes"] as const;
/** Written one by one when it happens (files/counts.ts). */
const COUNTED = ["filesSent", "filesRefused"] as const;
export const BUDDY_MEASURES = [...GROWING, ...MOMENT, ...COUNTED] as const;
export type BuddyMeasure = (typeof BUDDY_MEASURES)[number];
export type DayTotals = Partial<Record<BuddyMeasure, number>>;

/** How many people were active in the day, in the 7 and in the 30 days that end with it. */
async function countActive(day: string, to: Date, reachable: ReadonlySet<string>): Promise<DayTotals> {
  // For each person one step into (senderId, sentAt), and one for each of their chats. Ordered by both columns: by the time alone MySQL reads everything they ever wrote.
  const last = await prisma.$queryRaw<{ id: string; wrote: Date | null; seen: Date | null }[]>`
    SELECT u.id AS id,
      (SELECT w.sentAt FROM \`BuddyMessage\` w WHERE w.senderId = u.id AND w.sentAt < ${to} ORDER BY w.senderId DESC, w.sentAt DESC LIMIT 1) AS wrote,
      (SELECT MAX(r.sentAt) FROM \`BuddyChatMember\` b JOIN \`BuddyMessage\` r ON r.chatId = b.chatId AND r.seq = b.lastReadSeq
        WHERE b.userId = u.id AND b.lastReadSeq > b.fromSeq AND r.sentAt > b.joinedAt AND r.sentAt < ${to}) AS seen
    FROM \`User\` u WHERE u.id IN (SELECT DISTINCT p.userId FROM \`BuddyChatMember\` p)`;
  const times = last.filter((p) => reachable.has(p.id)).map((p) => Math.max(p.wrote?.getTime() ?? 0, p.seen?.getTime() ?? 0));
  const since = (days: number) => {
    const from = platformDayStart(shiftDayKey(day, 1 - days)).getTime();
    return times.filter((at) => at >= from).length;
  };
  return { active1: since(1), active7: since(7), active30: since(30) };
}

/** The index over kind, time and sender holds all of it, so only the entries of that day are read, and no message. */
async function countMessages(from: Date, to: Date): Promise<DayTotals> {
  const [row] = await prisma.$queryRaw<{ messages: bigint | number; writers: bigint | number }[]>`
    SELECT COUNT(*) AS messages, COUNT(DISTINCT m.senderId) AS writers FROM \`BuddyMessage\` m WHERE m.kind = 'TEXT' AND m.sentAt >= ${from} AND m.sentAt < ${to}`;
  return { messages: Number(row.messages), writers: Number(row.writers) };
}

/** Everything of one day that is not over, or was not over when it was last counted. */
async function countGrowing(day: string, reachable: ReadonlySet<string>): Promise<DayTotals> {
  const [from, to] = [platformDayStart(day), platformDayStart(shiftDayKey(day, 1))];
  // One after the other: a count that takes long holds one connection of the workspace, not three.
  return { ...(await countActive(day, to, reachable)), ...(await countMessages(from, to)), ...(await sumMinutes(from, to)) };
}

/** Chats of one kind, and how many different people are in them now. */
async function countChats(which: Prisma.Sql): Promise<[chats: number, people: number]> {
  const [row] = await prisma.$queryRaw<{ chats: bigint | number; people: bigint | number }[]>`
    SELECT COUNT(DISTINCT c.id) AS chats, COUNT(DISTINCT m.userId) AS people
    FROM \`BuddyChat\` c LEFT JOIN \`BuddyChatMember\` m ON m.chatId = c.id AND m.leftAt IS NULL WHERE c.wrappedKey IS NOT NULL AND ${which}`;
  return [Number(row.chats), Number(row.people)];
}
async function countMoment(now: Date): Promise<DayTotals> {
  const quietBefore = new Date(now.getTime() - QUIET_DAYS * DAY_MS);
  const [directChats, directPeople] = await countChats(Prisma.sql`c.kind = 'DIRECT' AND c.lastSeq > 0`);
  const [groups, groupPeople] = await countChats(Prisma.sql`c.kind = 'GROUP' AND c.archivedAt IS NULL`);
  const [quietGroups, quietPeople] = await countChats(Prisma.sql`c.kind = 'GROUP' AND c.archivedAt IS NULL AND COALESCE(c.lastMessageAt, c.createdAt) < ${quietBefore}`);
  return { directChats, directPeople, groups, groupPeople, quietGroups, quietPeople };
}

async function store(day: string, totals: DayTotals, grows: boolean, now: Date): Promise<void> {
  const rows = Object.entries(totals).map(([measure, value]) => Prisma.sql`(${day}, ${measure}, ${value}, ${now})`);
  const value = grows ? Prisma.sql`GREATEST(\`value\`, VALUES(\`value\`))` : Prisma.sql`VALUES(\`value\`)`;
  await prisma.$executeRaw`INSERT INTO \`BuddyDailyTotal\` (\`day\`, \`measure\`, \`value\`, \`updatedAt\`) VALUES ${Prisma.join(rows)} ON DUPLICATE KEY UPDATE \`value\` = ${value}, \`updatedAt\` = VALUES(\`updatedAt\`)`;
}

/** It is time to count when the last count began, or gave its last sign, then or earlier: ten minutes ago; or before today and is not running any more. */
function dueSince(now: Date): Date {
  const beforeToday = platformDayStart(platformDayKey(now)).getTime() - 1;
  return new Date(Math.max(now.getTime() - COUNT_EVERY_MS, Math.min(beforeToday, now.getTime() - 4 * COUNTING_SIGN_MS)));
}
export const countIsDue = ({ countingAt }: Pick<BuddyState, "countingAt">, now: Date): boolean => countingAt === null || countingAt <= dueSince(now);

/** Counts when it is time to, on one server. */
export async function countIfDue(now: Date): Promise<void> {
  await ensureState();
  if (await takeTurn("countingAt", now, dueSince(now))) await keepCounting(now, () => count(now));
}

async function count(now: Date): Promise<void> {
  // Read after the turn was taken: another server may have counted since it was looked at.
  const state = await ensureState();
  const today = platformDayKey(now);
  const newDay = state.countedAt !== null && platformDayKey(state.countedAt) < today;
  const reachable = new Set((await prisma.user.findMany({ where: await mayUseWhere(), select: { id: true } })).map((u) => u.id));
  // The day that was running at the last count is finished first.
  if (newDay) {
    const finished = platformDayKey(state.countedAt!);
    await store(finished, await countGrowing(finished, reachable), true, now);
  }
  await store(today, await countGrowing(today, reachable), true, now);
  const moment: DayTotals = { people: reachable.size, ...(await countMoment(now)) };
  if (state.storageAt === null || now.getTime() - state.storageAt.getTime() >= STORAGE_EVERY_MS) {
    const storageBytes = await estimateStorage();
    await updateState({ storageBytes, storageAt: now });
    moment.storageBytes = storageBytes;
  } else if (newDay && state.storageBytes !== null) moment.storageBytes = Number(state.storageBytes);
  await store(today, moment, false, now);
  await prisma.buddyDailyTotal.deleteMany({ where: { day: { lt: shiftDayKey(today, -KEPT_DAYS) } } });
  await updateState({ countedAt: now });
}

/** The totals of these days. A day without rows is not in the answer. */
export async function readTotals(from: string, to: string): Promise<Map<string, DayTotals>> {
  const days = new Map<string, DayTotals>();
  for (const { day, measure, value } of await prisma.buddyDailyTotal.findMany({ where: { day: { gte: from, lte: to } }, select: { day: true, measure: true, value: true } })) {
    days.set(day, { ...days.get(day), [measure]: Number(value) });
  }
  return days;
}
