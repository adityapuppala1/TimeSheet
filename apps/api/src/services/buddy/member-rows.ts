/** Small questions about the people of a chat, asked by several files. */
import type { Prisma } from "@prisma/client";
import { BUDDY_LIVE } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import type { BuddyCaller } from "./gate.js";
import { gathered, sameMoment } from "./shared-read.js";
import type { BuddyDb } from "./tx.js";

export const countMembers = (db: BuddyDb, chatId: number): Promise<number> => db.buddyChatMember.count({ where: { chatId, leftAt: null } });

/** The same for an answer: every open window of a chat asks for it in the same moment, and those of other chats too. */
const membersNow = gathered<number, number>(200, async (chatIds) => {
  const rows = await prisma.buddyChatMember.groupBy({ by: ["chatId"], where: { chatId: { in: [...new Set(chatIds)] }, leftAt: null }, _count: { _all: true } });
  const found = new Map(rows.map((row) => [row.chatId, row._count._all]));
  return chatIds.map((chatId) => found.get(chatId) ?? 0);
});
export const countMembersNow = ({ orgId }: BuddyCaller, chatId: number): Promise<number> => membersNow(orgId, chatId);

/** Who is in this group, unless there are more than can be shown online at once. */
export async function membersToWatch({ orgId }: BuddyCaller, chatId: number): Promise<string[]> {
  const rows = await sameMoment(`members ${orgId} ${chatId}`, () => prisma.buddyChatMember.findMany({ where: { chatId, leftAt: null }, take: BUDDY_LIVE.viewPeopleMax + 1, select: { userId: true } }));
  return rows.length > BUDDY_LIVE.viewPeopleMax ? [] : rows.map((row) => row.userId);
}

/** The owners who can use Buddy Chat: a group must not be left to somebody who can't open it. `mayUse`: people.ts, mayUseWhere. */
export async function activeOwners(db: BuddyDb, chatId: number, mayUse: Prisma.UserWhereInput): Promise<string[]> {
  const owners = await db.buddyChatMember.findMany({ where: { chatId, leftAt: null, role: "OWNER" }, select: { userId: true } });
  const active = await db.user.findMany({ where: { AND: [{ id: { in: owners.map((o) => o.userId) } }, mayUse] }, select: { id: true } });
  return active.map((user) => user.id);
}
