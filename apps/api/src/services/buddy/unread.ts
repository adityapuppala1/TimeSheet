/**
 * How much is unread: for each chat of a list, and all together for the badge. Other people's messages after a read mark that are not deleted, and
 * not from somebody this person blocked; `mentions` are those of them that mention this person or everyone.
 */
import { Prisma } from "@prisma/client";
import { BUDDY_CHAT_LIMITS, type BuddyUnread } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import type { BuddyAccess } from "./access.js";
import { countRequests } from "./contacts.js";
import type { BuddyCaller } from "./gate.js";
import { mentionCounts } from "./notices/mentions.js";
import { gathered } from "./shared-read.js";

/** Chats looked at for the badge. */
const BADGE_CHATS = 100;

/** Counted from `after` on, which the caller has read from this person's own row in the chat. */
export interface UnreadChat {
  chatId: number;
  after: number;
}
export interface UnreadCount {
  unread: number;
  mentions: number;
}
export type UnreadCounts = ReadonlyMap<number, UnreadCount>;

interface Question {
  userId: string;
  chats: readonly UnreadChat[];
}
/** Chats counted in one query, of everybody who asks at this moment together. */
export const UNREAD_CHATS_MOST = 200;
/** A query is filled up to one of these sizes with a chat that does not exist: its text depends only on the size, and a database connection keeps few
 *  prepared statements. */
const SIZES = [1, 2, 5, 10, 25, 50, 100, UNREAD_CHATS_MOST];
const filledTo = (chats: number): number => SIZES.find((size) => size >= chats) ?? Math.ceil(chats / UNREAD_CHATS_MOST) * UNREAD_CHATS_MOST;
const NOBODY = { place: -1, userId: "", chat: { chatId: 0, after: 0 } };
/** Each count stops at unreadMax. */
const unreadIn = (userId: string, { chatId, after }: UnreadChat) => Prisma.sql`${chatId} AS chatId, COUNT(*) AS n FROM (
      SELECT m.seq FROM \`BuddyMessage\` m WHERE m.chatId = ${chatId} AND m.seq > ${after} AND m.senderId <> ${userId} AND m.deletedAt IS NULL
        AND NOT EXISTS (SELECT 1 FROM \`BuddyContact\` c WHERE c.userId = ${userId} AND c.otherId = m.senderId AND c.state = 'BLOCKED')
      LIMIT ${BUDDY_CHAT_LIMITS.unreadMax}) t`;

/** One query for everybody who asks at this moment. `place`: whose question a row answers. */
const counts = gathered<Question, UnreadCounts>(50, async (questions) => {
  const asked = questions.flatMap(({ userId, chats }, place) => chats.map((chat) => ({ place, userId, chat })));
  const filled = [...asked, ...Array.from({ length: filledTo(asked.length) - asked.length }, () => NOBODY)];
  const parts = filled.flatMap(({ place, userId, chat }) => [
    Prisma.sql`SELECT ${place} AS place, 0 AS mentions, ${unreadIn(userId, chat)}`,
    Prisma.sql`SELECT ${place} AS place, 1 AS mentions, ${mentionCounts(userId, chat)}`
  ]);
  const rows = await prisma.$queryRaw<{ place: number | bigint; mentions: number | bigint; chatId: number | bigint; n: number | bigint }[]>`${Prisma.join(parts, " UNION ALL ")}`;
  const answers = questions.map(({ chats }) => new Map(chats.map(({ chatId }) => [chatId, { unread: 0, mentions: 0 }])));
  for (const { place, mentions, chatId, n } of rows) if (Number(place) >= 0) answers[Number(place)].get(Number(chatId))![Number(mentions) === 1 ? "mentions" : "unread"] = Math.min(Number(n), BUDDY_CHAT_LIMITS.unreadMax);
  return answers;
}, { of: ({ chats }) => chats.length, most: UNREAD_CHATS_MOST });
/** While Buddy Chat can only be read nothing can be marked as read, so nothing is called unread. */
export const countUnread = async (caller: BuddyCaller, chats: readonly UnreadChat[]): Promise<UnreadCounts> => (chats.length === 0 || caller.readOnly ? new Map() : counts(caller.orgId, { userId: caller.id, chats }));

export const isBehind = ({ chat, member, active }: BuddyAccess): boolean => active && chat.lastSeq > member.lastReadSeq;
export const readTo = ({ chat, member }: BuddyAccess): UnreadChat => ({ chatId: chat.id, after: Math.max(member.lastReadSeq, member.fromSeq) });

/** What the list of the same answer has read and counted, when it held every chat of this person: the badge adds up the same. */
export interface CountedList {
  accesses: readonly BuddyAccess[];
  counts: UnreadCounts;
}

export async function getUnread(caller: BuddyCaller, list?: CountedList | null): Promise<BuddyUnread> {
  if (caller.readOnly) return { messages: 0, requests: 0 };
  const chats = list ? badgeChatsOf(list.accesses) : await badgeChats(caller);
  const [found, requests] = await Promise.all([list ? list.counts : countUnread(caller, chats), countRequests(caller)]);
  const total = (what: keyof UnreadCount) => Math.min(chats.reduce((sum, { chatId }) => sum + (found.get(chatId)?.[what] ?? 0), 0), BUDDY_CHAT_LIMITS.unreadMax);
  const mentions = total("mentions");
  return { messages: total("unread"), ...(mentions > 0 ? { mentions } : {}), requests };
}
/** The chats with something unread that are not muted, the newest first. */
async function badgeChats(caller: BuddyCaller): Promise<UnreadChat[]> {
  const rows = await prisma.$queryRaw<{ chatId: number; readTo: number }[]>`
    SELECT m.chatId AS chatId, GREATEST(m.lastReadSeq, m.fromSeq) AS readTo FROM \`BuddyChatMember\` m JOIN \`BuddyChat\` c ON c.id = m.chatId
    WHERE m.userId = ${caller.id} AND m.leftAt IS NULL AND c.lastSeq > m.lastReadSeq AND (m.mutedUntil IS NULL OR m.mutedUntil <= ${new Date()})
    ORDER BY c.lastMessageAt DESC LIMIT ${BADGE_CHATS}`;
  return rows.map((row) => ({ chatId: Number(row.chatId), after: Number(row.readTo) }));
}
/** The same of rows that were just read. */
function badgeChatsOf(accesses: readonly BuddyAccess[]): UnreadChat[] {
  const now = new Date();
  return accesses
    .filter((access) => isBehind(access) && (access.member.mutedUntil === null || access.member.mutedUntil <= now))
    .sort((a, b) => (b.chat.lastMessageAt?.getTime() ?? 0) - (a.chat.lastMessageAt?.getTime() ?? 0))
    .slice(0, BADGE_CHATS)
    .map(readTo);
}
