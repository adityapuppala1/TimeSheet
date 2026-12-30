/** Making a group and changing it: name, description, who can send, who can add people, archived. Its people are in members.ts, its picture in
 *  files/group-picture.ts. */
import { buddyGroupChangeSchema, buddyGroupCreateSchema, type BuddyAdders, type BuddyChatView, type BuddySenders, type BuddySystemNote } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { AppError } from "../../middleware/error.js";
import { addersOf, assertMayManage, type BuddyAccess, CHAT_SELECT, lockChat, sendersOf } from "./access.js";
import { assertLineAllowed, cleanLine, cleanName } from "./body.js";
import { viewChat } from "./chats.js";
import { tell } from "./events.js";
import type { BuddyCaller } from "./gate.js";
import { CHAT_ITEM, chatCipher, newChatCipher } from "./keys.js";
import { countNewGroup } from "./limits.js";
import { appendNote } from "./message-write.js";
import { assertNoneBlocked, assertReachable } from "./people.js";
import { buddyTx, chatTx } from "./tx.js";

export const groupFull = (max: number) => new AppError(409, `A group can have up to ${max} people.`, { code: "BUDDY_GROUP_FULL", details: { max } });

export async function createGroup(caller: BuddyCaller, input: unknown): Promise<BuddyChatView> {
  const parsed = buddyGroupCreateSchema.parse(input);
  if (!caller.mayCreateGroups) throw new AppError(403, "You can't create groups in this workspace.", { code: "BUDDY_NOT_ALLOWED" });
  const name = cleanName(parsed.name);
  const description = cleanLine(parsed.description ?? "", true);
  for (const text of [name, description]) assertLineAllowed(caller.settings, text);
  const others = [...new Set(parsed.userIds)].filter((id) => id !== caller.id);
  if (others.length === 0) throw new AppError(422, "Choose at least one other person.", { code: "BUDDY_PERSON_INVALID" });
  if (others.length + 1 > caller.settings.maxGroupSize) throw groupFull(caller.settings.maxGroupSize);
  await assertReachable(others);
  // The limit first: after it, every try to learn who blocked one costs a group of the day, and none can be made once they are used up.
  await countNewGroup(caller);
  await assertNoneBlocked(prisma, caller.id, others);

  const id = await buddyTx(async (tx) => {
    const { id: chatId } = await tx.buddyChat.create({ data: { kind: "GROUP", createdById: caller.id, whoCanSend: parsed.whoCanSend ?? "EVERYONE", whoCanAdd: parsed.whoCanAdd ?? "ADMINS" }, select: { id: true } });
    const { wrappedKey, cipher } = newChatCipher(caller, chatId);
    const descriptionEnc = description === "" ? null : cipher.seal(description, CHAT_ITEM, "description");
    const chat = await tx.buddyChat.update({ where: { id: chatId }, data: { wrappedKey, titleEnc: cipher.seal(name, CHAT_ITEM, "title"), descriptionEnc }, select: CHAT_SELECT });
    await tx.buddyChatMember.createMany({ data: [{ chatId, userId: caller.id, role: "OWNER" }, ...others.map((userId) => ({ chatId, userId, role: "MEMBER" }))] });
    const seq = await appendNote(tx, cipher, chat, { event: "CREATED", byId: caller.id, name });
    await tell(tx, [...[caller.id, ...others].map((userId) => ({ chatId, kind: "added" as const, userId })), { chatId, kind: "message", seq }]);
    return chatId;
  });
  return viewChat(caller, id);
}

/** The two choices about who may do what, and what the group is told of them. */
function changeRules(access: BuddyAccess, byId: string, { whoCanSend, whoCanAdd }: { whoCanSend?: BuddySenders; whoCanAdd?: BuddyAdders }) {
  const data: { whoCanSend?: string; whoCanAdd?: string } = {};
  const notes: BuddySystemNote[] = [];
  if (whoCanSend !== undefined && whoCanSend !== sendersOf(access)) {
    data.whoCanSend = whoCanSend;
    notes.push({ event: "SENDERS", byId, whoCanSend });
  }
  if (whoCanAdd !== undefined && whoCanAdd !== addersOf(access)) {
    data.whoCanAdd = whoCanAdd;
    notes.push({ event: "ADDERS", byId, whoCanAdd });
  }
  return { data, notes };
}

export async function changeGroup(caller: BuddyCaller, chatId: number, input: unknown): Promise<BuddyChatView> {
  const { whoCanSend, whoCanAdd, archived, ...texts } = buddyGroupChangeSchema.parse(input);
  const name = texts.name === undefined ? undefined : cleanName(texts.name);
  const description = texts.description === undefined ? undefined : cleanLine(texts.description, true);
  for (const text of [name ?? "", description ?? ""]) assertLineAllowed(caller.settings, text);

  await chatTx(chatId, async (tx) => {
    const access = await lockChat(tx, caller, chatId);
    // Archiving is the owner's, and so is who adds people: an admin could give that right back to themselves. An archived group takes one change: opening it again, alone or with others in the same request.
    assertMayManage(access, archived === undefined && whoCanAdd === undefined ? "MANAGER" : "OWNER", archived === false);
    const { chat } = access;
    const cipher = chatCipher(caller, chat);
    const notes: BuddySystemNote[] = [];
    const by = { byId: caller.id };
    const data: { titleEnc?: Uint8Array<ArrayBuffer>; descriptionEnc?: Uint8Array<ArrayBuffer> | null; whoCanSend?: string; whoCanAdd?: string; archivedAt?: Date | null } = {};
    if (archived === false && chat.archivedAt !== null) {
      data.archivedAt = null;
      notes.push({ event: "REOPENED", ...by });
    }
    if (name !== undefined && name !== cipher.tryOpen(chat.titleEnc, CHAT_ITEM, "title")) {
      data.titleEnc = cipher.seal(name, CHAT_ITEM, "title");
      notes.push({ event: "RENAMED", ...by, name });
    }
    if (description !== undefined && description !== (cipher.tryOpen(chat.descriptionEnc, CHAT_ITEM, "description") ?? "")) {
      data.descriptionEnc = description === "" ? null : cipher.seal(description, CHAT_ITEM, "description");
      notes.push({ event: "DESCRIBED", ...by });
    }
    const rules = changeRules(access, caller.id, { whoCanSend, whoCanAdd });
    Object.assign(data, rules.data);
    notes.push(...rules.notes);
    if (archived === true && chat.archivedAt === null) {
      data.archivedAt = new Date();
      notes.push({ event: "ARCHIVED", ...by });
    }
    if (notes.length === 0) return;
    await tx.buddyChat.update({ where: { id: chatId }, data, select: { id: true } });
    const seqs: number[] = [];
    for (const note of notes) seqs.push(await appendNote(tx, cipher, chat, note));
    await tell(tx, [...seqs.map((seq) => ({ chatId, kind: "message" as const, seq })), { chatId, kind: "chat" }]);
  });
  return viewChat(caller, chatId);
}
