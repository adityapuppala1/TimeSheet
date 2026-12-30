/**
 * Which messages of a chat can be hits, newest first and without reading a message: those that are not in the search table yet, one by one, and then
 * the places all the words have in common.
 */
import { Prisma } from "@prisma/client";
import { prisma } from "../../../config/prisma.js";
import { BUDDY_SEARCH, buddySearchSeqs } from "../../../utils/buddy-crypto.js";
import { breather, type Breathe } from "./breathe.js";

type Bytes = Uint8Array<ArrayBuffer>;
const blockOf = (seq: number) => Math.floor(seq / BUDDY_SEARCH.block);

/** What of a chat is looked at: the messages after `from` up to `to`. */
export interface Range {
  chatId: number;
  from: number;
  to: number;
}
/** Where the search in the table has come to in one chat. */
export interface Lookup extends Range {
  codes: Bytes[];
  /** The next block to read. Below the block of `from` there is nothing more. */
  block: number;
  /** How many blocks at once, doubled with every read. */
  width: number;
}
export const lookupDone = (l: Lookup): boolean => l.codes.length === 0 || l.to <= l.from || l.block < blockOf(l.from + 1);
export const newLookup = (range: Range, codes: Bytes[], width: number): Lookup => ({ ...range, codes, block: blockOf(range.to), width });

/** Questions in one query. */
const RANGES_AT_ONCE = 300;

/** The next blocks of each of these chats, in one go: for each the messages that have all the words, newest first. */
export async function lookFurther(lookups: readonly Lookup[], breathe: Breathe = breather()): Promise<Map<number, number[]>> {
  const asked = lookups.filter((l) => !lookupDone(l)).map((l) => {
    const low = Math.max(blockOf(l.from + 1), l.block - l.width + 1);
    const range = { lookup: l, low, high: l.block };
    l.block = low - 1;
    l.width *= 2;
    return range;
  });
  const wanted = asked.flatMap(({ lookup, low, high }) => lookup.codes.map((code) => Prisma.sql`(chatId = ${lookup.chatId} AND code = ${code} AND block BETWEEN ${low} AND ${high})`));
  /** Chat and block, to the places each word has in it. */
  const places = new Map<string, Set<number>[]>();
  for (let at = 0; at < wanted.length; at += RANGES_AT_ONCE) {
    const rows = await prisma.$queryRaw<{ chatId: number | bigint; block: number | bigint; positions: Bytes }[]>`SELECT chatId, block, positions FROM \`BuddySearchWord\` WHERE ${Prisma.join(wanted.slice(at, at + RANGES_AT_ONCE), " OR ")}`;
    for (const { chatId, block, positions } of rows) {
      await breathe();
      const key = `${chatId} ${block}`;
      places.set(key, [...(places.get(key) ?? []), new Set(buddySearchSeqs(Number(block), positions))]);
    }
  }
  return new Map(
    asked.map(({ lookup: { chatId, codes, from, to }, low, high }) => {
      const found: number[] = [];
      for (let block = high; block >= low; block -= 1) {
        const words = places.get(`${chatId} ${block}`) ?? [];
        // A block without one of the words has no message with all of them.
        if (words.length < codes.length) continue;
        found.push(...[...words[0]].filter((seq) => seq > from && seq <= to && words.every((w) => w.has(seq))));
      }
      return [chatId, found];
    })
  );
}

/** Points asked for in each chat at once: every round leaves an eighth of what is unsure. */
const POINTS = 7;
/** Two servers' clocks can differ a little, so a few newer messages are looked at too. Their own time decides then. */
const MARGIN = 8;

/** For each range the last message sent at `at` or before, or a few more. Numbers and times rise together in a chat; the oldest messages can be gone. */
export async function upToMoment(ranges: readonly Range[], at: Date): Promise<Range[]> {
  const open = ranges.map((range) => ({ range, low: range.from, high: range.to }));
  for (let busy = open.filter((o) => o.high > o.low); busy.length > 0; busy = busy.filter((o) => o.high > o.low)) {
    const points = busy.map((o) => ({ o, seqs: [...new Set(Array.from({ length: POINTS }, (_, i) => o.low + Math.ceil(((o.high - o.low) * (i + 1)) / POINTS)))] }));
    const wanted = points.flatMap(({ o, seqs }) => seqs.map((seq) => Prisma.sql`(${o.range.chatId}, ${seq})`));
    // Told which index: with thousands of pairs both databases would rather read the times of all messages.
    const rows = await prisma.$queryRaw<{ chatId: number | bigint; seq: number | bigint }[]>`SELECT chatId, seq FROM \`BuddyMessage\` FORCE INDEX (PRIMARY) WHERE (chatId, seq) IN (${Prisma.join(wanted)}) AND sentAt > ${at}`;
    const later = new Set(rows.map((row) => `${row.chatId} ${row.seq}`));
    for (const { o, seqs } of points) {
      const first = seqs.find((seq) => later.has(`${o.range.chatId} ${seq}`));
      const before = seqs.filter((seq) => first === undefined || seq < first).at(-1);
      if (first !== undefined) o.high = first - 1;
      if (before !== undefined) o.low = before;
    }
  }
  return open.map(({ range, low }) => ({ ...range, to: Math.min(range.to, low + MARGIN) }));
}
