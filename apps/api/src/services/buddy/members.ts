/**
 * The people of a group: who is in it, adding, removing, roles and leaving.
 *
 * A GROUP ALWAYS HAS AN OWNER who can use Buddy Chat: the last one names the next before going. Only when nobody else is left may they
 * simply leave; the group is then archived.
 *
 * WHO LEAVES keeps what they could see (`toSeq`, `toChangeSeq`) and the name the group had. Who comes back starts afresh from then: one stretch of
 * messages per person, so what was written in between stays closed.
 */
import type { Prisma } from "@prisma/client";
import { buddyLeaveSchema, buddyMemberRoleSchema, buddyMembersAddSchema, buddyMembersQuery, BUDDY_CHAT_LIMITS, type BuddyChatView, type BuddyMemberPage, type BuddyRole } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { AppError } from "../../middleware/error.js";
import { assertActive, assertGroup, assertMayAdd, assertMayManage, isOwner, lockChat, openChat, roleOf, type BuddyAccess } from "./access.js";
import { viewChat } from "./chats.js";
import { tell } from "./events.js";
import type { BuddyCaller } from "./gate.js";
import { groupFull } from "./groups.js";
import { CHAT_ITEM, chatCipher, memberItem } from "./keys.js";
import { activeOwners, countMembers } from "./member-rows.js";
import { appendNote } from "./message-write.js";
import { assertNoneBlocked, assertReachable, mayUseWhere, namePeople } from "./people.js";
import { chatTx, type BuddyDb } from "./tx.js";

const RANK: Record<BuddyRole, number> = { OWNER: 0, ADMIN: 1, MEMBER: 2 };

export async function listMembers(caller: BuddyCaller, chatId: number, query: unknown): Promise<BuddyMemberPage> {
  const { q, page } = buddyMembersQuery.parse(query);
  const access = await openChat(prisma, caller, chatId);
  assertActive(access);
  // At most BUDDY_LIMITS.groupPeopleMax rows. Sorted here: names live in another table, which these rows do not refer to.
  const rows = await prisma.buddyChatMember.findMany({ where: { chatId, leftAt: null }, select: { userId: true, role: true, joinedAt: true } });
  const people = new Map((await namePeople(caller.orgId, rows.map((row) => row.userId))).map((p) => [p.id, p]));
  const wanted = q.toLowerCase();
  const found = rows
    .map((row) => ({ person: people.get(row.userId)!, role: row.role as BuddyRole, joinedAt: row.joinedAt.toISOString() }))
    .filter((m) => m.person.name.toLowerCase().includes(wanted))
    .sort((a, b) => RANK[a.role] - RANK[b.role] || a.person.name.localeCompare(b.person.name) || (a.person.id < b.person.id ? -1 : 1));
  const from = (page - 1) * BUDDY_CHAT_LIMITS.membersPage;
  return { members: found.slice(from, from + BUDDY_CHAT_LIMITS.membersPage), total: found.length, more: found.length > from + BUDDY_CHAT_LIMITS.membersPage };
}

export async function addMembers(caller: BuddyCaller, chatId: number, input: unknown): Promise<BuddyChatView> {
  const { userIds, shareHistory } = buddyMembersAddSchema.parse(input);
  assertMayAdd(await openChat(prisma, caller, chatId));
  const wanted = [...new Set(userIds)];
  await assertReachable(wanted);
  await chatTx(chatId, async (tx) => {
    const access = await lockChat(tx, caller, chatId);
    assertMayAdd(access);
    const known = await tx.buddyChatMember.findMany({ where: { chatId, userId: { in: wanted } }, select: { userId: true, leftAt: true } });
    const here = new Set(known.filter((m) => m.leftAt === null).map((m) => m.userId));
    const coming = wanted.filter((id) => !here.has(id));
    if (coming.length === 0) return;
    // Whether there is room first: a full group would otherwise tell who blocked the caller, without anybody being added.
    if ((await countMembers(tx, chatId)) + coming.length > caller.settings.maxGroupSize) throw groupFull(caller.settings.maxGroupSize);
    // Only of people who would be new: whoever is here already shows nothing about a block.
    await assertNoneBlocked(tx, caller.id, coming);
    const { chat, member } = access;
    const history = shareHistory === true;
    // Shared history is what the person adding them can see, never more.
    const start = { fromSeq: history ? member.fromSeq : chat.lastSeq, lastReadSeq: chat.lastSeq };
    const back = known.filter((m) => m.leftAt !== null).map((m) => m.userId);
    await tx.buddyChatMember.updateMany({ where: { chatId, userId: { in: back } }, data: { ...start, role: "MEMBER", joinedAt: new Date(), leftAt: null, toSeq: null, toChangeSeq: null, leftTitleEnc: null } });
    await tx.buddyChatMember.createMany({ data: coming.filter((id) => !back.includes(id)).map((userId) => ({ chatId, userId, ...start })) });
    const seq = await appendNote(tx, chatCipher(caller, chat), chat, { event: "ADDED", byId: caller.id, userIds: coming, history });
    await tell(tx, [...coming.map((userId) => ({ chatId, kind: "added" as const, userId })), { chatId, kind: "message", seq }, { chatId, kind: "chat" }]);
  });
  return viewChat(caller, chatId);
}

const notInGroup = () => new AppError(404, "This person is not in the group.", { code: "BUDDY_PERSON_NOT_FOUND" });
async function memberRole(tx: BuddyDb, chatId: number, userId: string): Promise<BuddyRole> {
  const row = await tx.buddyChatMember.findUnique({ where: { chatId_userId: { chatId, userId } }, select: { userId: true, role: true, leftAt: true } });
  if (!row || row.leftAt !== null || row.userId !== userId) throw notInGroup();
  return row.role as BuddyRole;
}

/** Ends somebody's time in the chat at this message, and drops their draft. */
async function endMembership(tx: BuddyDb, caller: BuddyCaller, access: BuddyAccess, userId: string): Promise<void> {
  const { chat } = access;
  const cipher = chatCipher(caller, chat);
  const name = cipher.tryOpen(chat.titleEnc, CHAT_ITEM, "title");
  const leftTitleEnc = name === null ? null : cipher.seal(name, memberItem(userId), "title");
  await tx.buddyChatMember.update({ where: { chatId_userId: { chatId: chat.id, userId } }, data: { leftAt: new Date(), toSeq: chat.lastSeq, toChangeSeq: chat.lastChangeSeq, role: "MEMBER", leftTitleEnc }, select: { userId: true } });
  await tx.buddyDraft.deleteMany({ where: { chatId: chat.id, userId } });
}

export async function removeMember(caller: BuddyCaller, chatId: number, userId: string): Promise<BuddyChatView> {
  await chatTx(chatId, async (tx) => {
    const access = await lockChat(tx, caller, chatId);
    assertMayManage(access, "MANAGER");
    if (userId === caller.id) throw new AppError(409, "Leave the group instead.", { code: "BUDDY_NOT_ALLOWED" });
    if ((await memberRole(tx, chatId, userId)) !== "MEMBER" && !isOwner(access)) throw new AppError(403, "Only an owner can remove an owner or an admin.", { code: "BUDDY_NOT_ALLOWED" });
    await endMembership(tx, caller, access, userId);
    const seq = await appendNote(tx, chatCipher(caller, access.chat), access.chat, { event: "REMOVED", byId: caller.id, userIds: [userId] });
    await tell(tx, [{ chatId, kind: "removed", userId }, { chatId, kind: "message", seq }, { chatId, kind: "chat" }]);
  });
  return viewChat(caller, chatId);
}

const lastOwner = () => new AppError(409, "You are the last owner. Choose the next owner first.", { code: "BUDDY_LAST_OWNER" });

export async function changeRole(caller: BuddyCaller, chatId: number, userId: string, input: unknown): Promise<BuddyChatView> {
  const { role } = buddyMemberRoleSchema.parse(input);
  const mayUse = await mayUseWhere();
  await chatTx(chatId, async (tx) => {
    const access = await lockChat(tx, caller, chatId);
    assertMayManage(access, "OWNER");
    const before = await memberRole(tx, chatId, userId);
    if (before === role) return;
    if (before === "OWNER" && !(await activeOwners(tx, chatId, mayUse)).some((id) => id !== userId)) throw lastOwner();
    await tx.buddyChatMember.update({ where: { chatId_userId: { chatId, userId } }, data: { role }, select: { userId: true } });
    const seq = await appendNote(tx, chatCipher(caller, access.chat), access.chat, { event: "ROLE", byId: caller.id, userIds: [userId], role });
    await tell(tx, [{ chatId, kind: "message", seq }, { chatId, kind: "chat" }]);
  });
  return viewChat(caller, chatId);
}

/** Before the last owner goes: the next one, or an archived group when nobody else is in it. Answers what to do besides leaving. */
async function handOver(tx: BuddyDb, caller: BuddyCaller, access: BuddyAccess, newOwnerId: string | undefined, mayUse: Prisma.UserWhereInput): Promise<{ promote?: string; archive?: true }> {
  const chatId = access.chat.id;
  if (newOwnerId !== undefined) {
    if (!isOwner(access)) throw new AppError(403, "Only an owner can choose the next owner.", { code: "BUDDY_NOT_ALLOWED" });
    if (newOwnerId === caller.id) throw notInGroup();
    const role = await memberRole(tx, chatId, newOwnerId);
    if ((await tx.user.count({ where: { AND: [{ id: newOwnerId }, mayUse] } })) === 0) throw new AppError(422, "Choose somebody who can use Buddy Chat.", { code: "BUDDY_PERSON_INVALID" });
    return role === "OWNER" ? {} : { promote: newOwnerId };
  }
  if (roleOf(access) !== "OWNER" || (await activeOwners(tx, chatId, mayUse)).some((id) => id !== caller.id)) return {};
  if ((await countMembers(tx, chatId)) > 1) throw lastOwner();
  return { archive: true };
}

/** Leaving is possible in an archived group too. */
export async function leaveGroup(caller: BuddyCaller, chatId: number, input: unknown): Promise<BuddyChatView> {
  const { newOwnerId } = buddyLeaveSchema.parse(input);
  const mayUse = await mayUseWhere();
  await chatTx(chatId, async (tx) => {
    const access = await lockChat(tx, caller, chatId);
    assertActive(access);
    assertGroup(access);
    const { chat } = access;
    const cipher = chatCipher(caller, chat);
    const { promote, archive } = await handOver(tx, caller, access, newOwnerId, mayUse);
    const seqs: number[] = [];
    if (promote !== undefined) {
      await tx.buddyChatMember.update({ where: { chatId_userId: { chatId, userId: promote } }, data: { role: "OWNER" }, select: { userId: true } });
      seqs.push(await appendNote(tx, cipher, chat, { event: "ROLE", byId: caller.id, userIds: [promote], role: "OWNER" }));
    }
    await endMembership(tx, caller, access, caller.id);
    if (archive) await tx.buddyChat.update({ where: { id: chatId }, data: { archivedAt: chat.archivedAt ?? new Date() }, select: { id: true } });
    seqs.push(await appendNote(tx, cipher, chat, { event: "LEFT", byId: caller.id }));
    await tell(tx, [{ chatId, kind: "removed", userId: caller.id }, ...seqs.map((seq) => ({ chatId, kind: "message" as const, seq })), { chatId, kind: "chat" }]);
  });
  return viewChat(caller, chatId);
}
