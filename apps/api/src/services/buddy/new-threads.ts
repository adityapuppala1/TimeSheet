/**
 * WHICH THREADS HAVE REPLIES I HAVE NOT READ, for the moment a chat is opened: the first message of such a thread is often far above
 * the page the screen loads, so the page can't tell. Only for one chat, never for the list of chats.
 *
 * Counted: replies this person may see, after their read mark, not deleted, not their own and not from somebody they blocked. A thread
 * whose first message they may not see is left out: its replies stand in the main conversation (message-read.ts).
 *
 * Somebody who left has none: they can't mark anything as read, so theirs would stay for ever.
 *
 * BOUNDED: only the newest LOOKED_AT numbers of the chat are looked at, by the table's own key. `more` says that there may be others.
 */
import { Prisma } from "@prisma/client";
import type { BuddyChatView } from "@timesheet/shared";
import { BUDDY_CHAT_LIMITS } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { newestSeq, type BuddyAccess } from "./access.js";
import type { BuddyCaller } from "./gate.js";
import { gathered } from "./shared-read.js";

const LOOKED_AT = 5_000;

interface Question {
  userId: string;
  chatId: number;
  after: number;
  newest: number;
  fromSeq: number;
}
/** Everybody who opens a chat, or looks at it again, asks at the same moment. */
const repliesOf = gathered<Question, { rootSeq: number | bigint; lastSeq: number | bigint }[]>(50, async (questions) => {
  const parts = questions.map(
    ({ userId, chatId, after, newest, fromSeq }, i) => Prisma.sql`(SELECT ${i} AS place, m.threadSeq AS rootSeq, MAX(m.seq) AS lastSeq FROM \`BuddyMessage\` m FORCE INDEX (PRIMARY)
    WHERE m.chatId = ${chatId} AND m.seq > ${after} AND m.seq <= ${newest} AND m.threadSeq > ${fromSeq} AND m.deletedAt IS NULL AND m.senderId <> ${userId}
      AND NOT EXISTS (SELECT 1 FROM \`BuddyContact\` c WHERE c.userId = ${userId} AND c.otherId = m.senderId AND c.state = 'BLOCKED')
    GROUP BY m.threadSeq ORDER BY lastSeq DESC LIMIT ${BUDDY_CHAT_LIMITS.newThreadsMax + 1})`
  );
  const rows = await prisma.$queryRaw<{ place: number | bigint; rootSeq: number | bigint; lastSeq: number | bigint }[]>`${Prisma.join(parts, " UNION ALL ")}`;
  return questions.map((_question, i) => rows.filter((row) => Number(row.place) === i).sort((a, b) => Number(b.lastSeq) - Number(a.lastSeq)));
});

export async function newThreads(caller: BuddyCaller, access: BuddyAccess): Promise<Pick<BuddyChatView, "newThreads" | "newThreadsMore">> {
  const { chat, member } = access;
  const newest = newestSeq(access);
  const readTo = Math.max(member.lastReadSeq, member.fromSeq);
  // Nothing can be marked as read while Buddy Chat is read-only, so nothing is called new (the same as for the unread counts).
  if (caller.readOnly || !access.active || newest <= readTo) return { newThreads: [], newThreadsMore: false };
  const after = Math.max(readTo, newest - LOOKED_AT);
  const limit = BUDDY_CHAT_LIMITS.newThreadsMax;
  const rows = await repliesOf(caller.orgId, { userId: caller.id, chatId: chat.id, after, newest, fromSeq: member.fromSeq });
  return { newThreads: rows.slice(0, limit).map((row) => ({ rootSeq: Number(row.rootSeq), lastSeq: Number(row.lastSeq) })), newThreadsMore: rows.length > limit || after > readTo };
}
