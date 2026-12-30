/**
 * WHO MAY READ AND WRITE IN ONE CHAT. Every route comes through `openChat` (reading) or `lockChat` (changing), and so must the live
 * stream. No role, a super admin's included, opens a chat its person is not in.
 * THE ONE EXCEPTION is an approved investigation (investigations/): two people agreed, the chats and dates are fixed, it ends by itself and
 * every view is logged. It has a type of its own that nothing else takes, and only the files named in tests/unit/buddy-investigations.test.ts
 * may import that folder.
 *
 *   in the chat       the messages after `fromSeq`
 *   no longer in it   the messages after `fromSeq` up to `toSeq`, as they were when they left: no text that was edited later, no later
 *                     reaction (`toChangeSeq`). That a message was deleted later is shown. No members, no later name, no writing
 *   everybody else    404 BUDDY_NOT_FOUND, the same as for a chat that does not exist
 */
import { Prisma } from "@prisma/client";
import { buddyAdders, type BuddyAdders, type BuddyRole, type BuddySendBlock, type BuddySenders } from "@timesheet/shared";
import { AppError } from "../../middleware/error.js";
import type { BuddyCaller } from "./gate.js";
import { columnsOf, rowOf } from "./stored-rows.js";
import type { BuddyDb } from "./tx.js";

/** Named column by column: the client leaves the sealed ones out of every other read (TENANT_CLIENT_OMIT). */
export const CHAT_SELECT = {
  id: true,
  kind: true,
  directKey: true,
  titleEnc: true,
  descriptionEnc: true,
  whoCanSend: true,
  whoCanAdd: true,
  pictureId: true,
  pictureAt: true,
  wrappedKey: true,
  lastSeq: true,
  lastChangeSeq: true,
  lastMessageAt: true,
  createdById: true,
  archivedAt: true
} as const satisfies Prisma.BuddyChatSelect;
export const MEMBER_SELECT = {
  chatId: true,
  userId: true,
  role: true,
  leftAt: true,
  fromSeq: true,
  toSeq: true,
  toChangeSeq: true,
  leftTitleEnc: true,
  lastReadSeq: true,
  mutedUntil: true,
  favourite: true
} as const satisfies Prisma.BuddyChatMemberSelect;
export type ChatRow = Prisma.BuddyChatGetPayload<{ select: typeof CHAT_SELECT }>;
export type MemberRow = Prisma.BuddyChatMemberGetPayload<{ select: typeof MEMBER_SELECT }>;

/**
 * The kinds of chats whose text the server may open for a purpose of its own: filling and cleaning the search table, checking files, and later AI help and investigations.
 * An allow-list: a kind that is not in it, known or not, is refused until somebody opens it on purpose. Never for people reading their chats.
 */
export const SERVER_READABLE_KINDS: readonly string[] = ["DIRECT", "GROUP"];
export const serverMayRead = <T extends { kind: string; wrappedKey: string | null }>(chat: T): chat is T & { wrappedKey: string } => SERVER_READABLE_KINDS.includes(chat.kind) && chat.wrappedKey !== null;

export interface BuddyAccess {
  chat: ChatRow;
  member: MemberRow;
  /** In the chat now. */
  active: boolean;
}

export const chatNotFound = () => new AppError(404, "This chat was not found.", { code: "BUDDY_NOT_FOUND" });
export const messageNotFound = () => new AppError(404, "This message was not found.", { code: "BUDDY_MESSAGE_NOT_FOUND" });

/** The rule itself, over rows that were read. null: this person has nothing here. */
export function accessOf(chat: ChatRow | null, member: MemberRow | null): BuddyAccess | null {
  if (!chat || !member || chat.wrappedKey === null || member.chatId !== chat.id) return null;
  const active = member.leftAt === null;
  return active || member.toSeq !== null ? { chat, member, active } : null;
}

async function readAccess(db: BuddyDb, userId: string, chatId: number): Promise<BuddyAccess> {
  // The chat first: whoever reads messages next sees at least everything up to the numbers in it.
  const chat = await db.buddyChat.findUnique({ where: { id: chatId }, select: CHAT_SELECT });
  const member = chat && (await db.buddyChatMember.findUnique({ where: { chatId_userId: { chatId, userId } }, select: MEMBER_SELECT }));
  const access = accessOf(chat, member);
  if (!access) throw chatNotFound();
  return access;
}

/** For reading. */
export const openChat = (db: BuddyDb, caller: BuddyCaller, chatId: number): Promise<BuddyAccess> => readAccess(db, caller.id, chatId);

/** For a query over BuddyChat c and BuddyChatMember m, and what is in a row of it. The member is null when there is none. */
export const ACCESS_COLUMNS = Prisma.sql`${columnsOf("c", CHAT_SELECT)}, ${columnsOf("m", MEMBER_SELECT)}`;
export function accessIn(row: Readonly<Record<string, unknown>>): BuddyAccess | null {
  const member = row.m_userId === null ? null : rowOf<MemberRow>(row, "m", MEMBER_SELECT);
  return accessOf(rowOf<ChatRow>(row, "c", CHAT_SELECT), member && { ...member, favourite: Boolean(member.favourite) });
}

/** For changing: the chat's row is locked and read again, and with it, after it, the person's own row in the chat. One question and not
 *  three, because everybody else who writes in this chat waits until it is done. */
export async function lockChat(tx: BuddyDb, caller: BuddyCaller, chatId: number): Promise<BuddyAccess> {
  const [row] = await tx.$queryRaw<Record<string, unknown>[]>`
    SELECT ${ACCESS_COLUMNS} FROM \`BuddyChat\` c LEFT JOIN \`BuddyChatMember\` m ON m.chatId = c.id AND m.userId = ${caller.id} WHERE c.id = ${chatId} FOR UPDATE`;
  const access = row ? accessIn(row) : null;
  if (!access) throw chatNotFound();
  return access;
}

/** For what is only the person's own (a read mark, a draft, mute): their own row is locked, and only while they are in the chat. */
export async function lockOwnView(tx: BuddyDb, caller: BuddyCaller, chatId: number): Promise<BuddyAccess> {
  await tx.$queryRaw`SELECT chatId FROM \`BuddyChatMember\` WHERE chatId = ${chatId} AND userId = ${caller.id} FOR UPDATE`;
  const access = await readAccess(tx, caller.id, chatId);
  assertActive(access);
  return access;
}

/** The same rule for many people at once, for the live stream: who is in each of these chats now, and what they see of it. Somebody who
 *  left has only what they already had, so there is nothing to tell them. `among`: look only for these people. */
export async function peopleInChats(db: BuddyDb, chatIds: readonly number[], among?: readonly string[]): Promise<Map<number, Map<string, { fromSeq: number }>>> {
  const found = new Map<number, Map<string, { fromSeq: number }>>();
  if (chatIds.length === 0) return found;
  const rows = await db.buddyChatMember.findMany({
    where: { chatId: { in: [...chatIds] }, leftAt: null, chat: { wrappedKey: { not: null } }, ...(among === undefined ? {} : { userId: { in: [...among] } }) },
    select: { chatId: true, userId: true, fromSeq: true }
  });
  for (const { chatId, userId, fromSeq } of rows) found.set(chatId, (found.get(chatId) ?? new Map<string, { fromSeq: number }>()).set(userId, { fromSeq }));
  return found;
}

/* ---------- Which messages ---------- */

export const maySee = ({ member, active }: BuddyAccess, seq: number): boolean => seq > member.fromSeq && (active || seq <= member.toSeq!);
/** The same as a filter. Somebody in the chat has no upper end: a message that arrives in between is theirs too. */
export const visibleSeqs = ({ member, active }: BuddyAccess): { gt: number; lte?: number } => (active ? { gt: member.fromSeq } : { gt: member.fromSeq, lte: member.toSeq! });
/** The newest number this person may know of. */
export const newestSeq = ({ chat, member, active }: BuddyAccess): number => (active ? chat.lastSeq : member.toSeq!);

/** The last change of the chat this person may know of. null: every one. */
export const lastKnownChange = ({ member, active }: BuddyAccess): number | null => (active ? null : (member.toChangeSeq ?? 0));
/** May they see what was written or put there with this change number? */
export const knowsChange = (access: BuddyAccess, changeSeq: number): boolean => changeSeq <= (lastKnownChange(access) ?? changeSeq);
/** The same as a filter. */
export const knownChanges = (access: BuddyAccess): { lte?: number } => {
  const last = lastKnownChange(access);
  return last === null ? {} : { lte: last };
};

/* ---------- What they may do ---------- */

export const isGroup = (access: BuddyAccess): boolean => access.chat.kind === "GROUP";
export const roleOf = (access: BuddyAccess): BuddyRole => access.member.role as BuddyRole;
export const isManager = (access: BuddyAccess): boolean => isGroup(access) && access.active && access.member.role !== "MEMBER";
export const isOwner = (access: BuddyAccess): boolean => isGroup(access) && access.active && access.member.role === "OWNER";
export const sendersOf = (access: BuddyAccess): BuddySenders => (access.chat.whoCanSend === "EVERYONE" ? "EVERYONE" : "ADMINS");

/** What is stored and not known counts as the strictest. */
export const addersOf = ({ chat }: BuddyAccess): BuddyAdders => buddyAdders.find((who) => who === chat.whoCanAdd) ?? "OWNERS";
const MAY_ADD: Record<BuddyAdders, (access: BuddyAccess) => boolean> = { OWNERS: isOwner, ADMINS: isManager, EVERYONE: (access) => isGroup(access) && access.active };
export const mayAdd = (access: BuddyAccess): boolean => access.chat.archivedAt === null && MAY_ADD[addersOf(access)](access);

/** Why nothing can be written here, as far as the chat itself decides. A direct chat also asks direct.ts about the two people. */
export function chatBlock(access: BuddyAccess): BuddySendBlock | null {
  if (!access.active) return "LEFT";
  if (access.chat.archivedAt) return "ARCHIVED";
  return isGroup(access) && sendersOf(access) === "ADMINS" && !isManager(access) ? "ADMINS_ONLY" : null;
}

export const BLOCK_MESSAGES: Record<BuddySendBlock, string> = {
  READ_ONLY: "Buddy Chat can only be read at the moment.",
  LEFT: "You are no longer in this chat.",
  ARCHIVED: "This group is archived.",
  ADMINS_ONLY: "Only owners and admins can send messages in this group.",
  YOU_BLOCKED: "You blocked this person. Unblock them to write.",
  REQUEST_NEEDED: "You can write once your buddy request is accepted.",
  PERSON_UNAVAILABLE: "This person can't be reached at the moment."
};
export const sendRefused = (block: BuddySendBlock) => new AppError(403, BLOCK_MESSAGES[block], { code: `BUDDY_${block}` });

export function assertActive(access: BuddyAccess): void {
  if (!access.active) throw sendRefused("LEFT");
}
export function assertGroup(access: BuddyAccess): void {
  if (!isGroup(access)) throw new AppError(409, "This is not a group.", { code: "BUDDY_NOT_A_GROUP" });
}
const notAllowed = (who: string) => new AppError(403, `Only ${who} can do this.`, { code: "BUDDY_NOT_ALLOWED" });

const WHO_ADDS: Record<BuddyAdders, string> = { OWNERS: "an owner of the group", ADMINS: "an owner or an admin of the group", EVERYONE: "somebody in the group" };
/** For adding people: the group's own rule. */
export function assertMayAdd(access: BuddyAccess): void {
  assertActive(access);
  assertGroup(access);
  if (access.chat.archivedAt) throw sendRefused("ARCHIVED");
  if (!mayAdd(access)) throw notAllowed(WHO_ADDS[addersOf(access)]);
}

/** For changing a group: `who` it takes. An archived group changes only by being opened again. */
export function assertMayManage(access: BuddyAccess, who: "MANAGER" | "OWNER", archivedToo = false): void {
  assertActive(access);
  assertGroup(access);
  if (who === "OWNER" && !isOwner(access)) throw notAllowed("an owner of the group");
  if (!isManager(access)) throw notAllowed("an owner or an admin of the group");
  if (access.chat.archivedAt && !archivedToo) throw sendRefused("ARCHIVED");
}
