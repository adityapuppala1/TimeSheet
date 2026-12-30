/**
 * Who is mentioned in which message (model BuddyMention): so that mentions can be counted and mailed about without opening a message. Written with
 * the text, in its transaction, by the ids that are really in it.
 */
import { Prisma } from "@prisma/client";
import { BUDDY_EVERYONE } from "@timesheet/shared";
import { prisma } from "../../../config/prisma.js";
import type { BuddyDb } from "../tx.js";

/** `mentioned`: everybody the text names now. Who is named by an edit is mentioned from then on. */
export async function saveMentions(tx: BuddyDb, { chatId, seq, senderId }: { chatId: number; seq: number; senderId: string }, mentioned: Iterable<string>, edited: boolean): Promise<void> {
  const ids = [...new Set(mentioned)].filter((id) => id !== senderId);
  if (edited) await tx.buddyMention.deleteMany({ where: { chatId, seq, userId: { notIn: ids } } });
  if (ids.length > 0) await tx.buddyMention.createMany({ data: ids.map((userId) => ({ chatId, seq, userId, at: new Date() })), skipDuplicates: true });
}

/** Of a message `m` that mentions somebody in `x`: whether it still tells this person anything. */
export const stillCounts = (userId: Prisma.Sql) => Prisma.sql`m.senderId <> ${userId} AND m.deletedAt IS NULL AND NOT EXISTS (SELECT 1 FROM \`BuddyContact\` b WHERE b.userId = ${userId} AND b.otherId = m.senderId AND b.state = 'BLOCKED')`;

/** How many unread messages of this chat mention this person or everyone, as part of the query that counts the unread ones (unread.ts). */
export function mentionCounts(userId: string, { chatId, after }: { chatId: number; after: number }): Prisma.Sql {
  const me = Prisma.sql`${userId}`;
  return Prisma.sql`x.chatId AS chatId, COUNT(DISTINCT x.seq) AS n FROM \`BuddyMention\` x JOIN \`BuddyMessage\` m ON m.chatId = x.chatId AND m.seq = x.seq
    WHERE x.userId IN (${userId}, ${BUDDY_EVERYONE}) AND x.chatId = ${chatId} AND x.seq > ${after} AND ${stillCounts(me)} GROUP BY x.chatId`;
}

/** For the live connection: whom each of these new messages concerns directly. Everybody of a direct chat, and in a group the people it mentions.
 *  `everyone`: all of the group. Never the sender. */
export type Concerned = Map<string, { senderId: string | null; everybody: boolean; people: Set<string> }>;
export const messageKey = (chatId: number, seq: number | null): string => `${chatId} ${seq}`;
export async function whomItConcerns(messages: readonly { chatId: number; seq: number | null }[]): Promise<Concerned> {
  const found: Concerned = new Map();
  const wanted = messages.filter((m) => m.seq !== null).map((m) => Prisma.sql`(${m.chatId}, ${m.seq})`);
  if (wanted.length === 0) return found;
  const rows = await prisma.$queryRaw<{ chatId: number | bigint; seq: number | bigint; senderId: string | null; kind: string; userId: string | null }[]>`
    SELECT m.chatId AS chatId, m.seq AS seq, m.senderId AS senderId, c.kind AS kind, x.userId AS userId FROM \`BuddyMessage\` m JOIN \`BuddyChat\` c ON c.id = m.chatId
    LEFT JOIN \`BuddyMention\` x ON x.chatId = m.chatId AND x.seq = m.seq
    WHERE (m.chatId, m.seq) IN (${Prisma.join(wanted)}) AND m.kind = 'TEXT' AND (c.kind = 'DIRECT' OR x.userId IS NOT NULL)`;
  for (const { chatId, seq, senderId, kind, userId } of rows) {
    const key = messageKey(Number(chatId), Number(seq));
    const entry = found.get(key) ?? { senderId, everybody: false, people: new Set<string>() };
    entry.everybody ||= kind === "DIRECT" || userId === BUDDY_EVERYONE;
    if (userId !== null) entry.people.add(userId);
    found.set(key, entry);
  }
  return found;
}
export const concerns = (found: Concerned, key: string, userId: string): boolean => {
  const entry = found.get(key);
  return entry !== undefined && entry.senderId !== userId && (entry.everybody || entry.people.has(userId));
};
