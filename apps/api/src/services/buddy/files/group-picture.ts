/**
 * The picture of a group. An owner uploads it like any file (upload.ts), and it is checked like any file (check.ts): the space it takes, the virus scan, and drawing it anew
 * without what was hidden in it, here as a still square. Without a scanner it waits, as every file does.
 *
 * IT IS SHOWN ONLY WHEN IT PASSED. Then `putUp` names it in the chat's row, and everything is asked again as if the owner chose it at that moment: their account and role, the
 * settings, that they still own the group, and that it is still open. Whoever leaves or is no owner any more puts up nothing.
 *
 * TWO OWNERS AT ONCE: the one who chose last counts (`touchedAt`, when the upload was finished), whichever check ends first. Taking the picture away is a choice as well.
 *
 * WHO SEES IT: whoever is in the group now. The file has no message, so no route of files opens it, and nothing here opens a file the chat's row does not name.
 *
 * IT GOES with the next one, at once. In a chat on legal hold nothing may be deleted, so there it stays, closed, until the hold is over (clean.ts). It also goes with the owner who
 * is erased, and once nobody has been in the group for as long as messages are kept.
 */
import { Prisma } from "@prisma/client";
import type { BuddyChatView, BuddyGroupPictureWaiting } from "@timesheet/shared";
import { prisma } from "../../../config/prisma.js";
import { requireTenantContext } from "../../../config/tenant-context.js";
import { AppError } from "../../../middleware/error.js";
import { loadRequestUser } from "../../principal.service.js";
import { assertMayManage, lockChat, openChat } from "../access.js";
import { viewChat } from "../chats.js";
import { tell } from "../events.js";
import { buddyWriter, type BuddyCaller } from "../gate.js";
import { holdDay, isChatHeld, isHeld, lockUnlessHeld } from "../hold.js";
import { chatCipher } from "../keys.js";
import { appendNote } from "../message-write.js";
import { buddyTx, chatTx, type BuddyDb } from "../tx.js";
import { openPiece, type FilePiece, type OpenFile } from "./download.js";
import { assertMayFiles, problemNow } from "./may.js";
import { FILE_SELECT, fileNotFound, nameOf, PICTURE_ON_ITS_WAY, releaseFiles, sweepSoon, viewUploads } from "./rows.js";
import { fileRefused } from "./upload.js";

const AT_ONCE = 50;

/** Lets go of the picture that was there. Under the chat's lock. */
async function takeDown(tx: BuddyDb, chatId: number, pictureId: string | null): Promise<void> {
  if (pictureId !== null && !(await isChatHeld(tx, chatId))) await releaseFiles(tx, { id: pictureId });
}

/** Shows a picture that was checked. Safe to call at any time, and by two servers at once. */
export async function putUp(fileId: string): Promise<void> {
  const row = await prisma.buddyFile.findFirst({ where: { id: fileId, state: "CLEAN", ...PICTURE_ON_ITS_WAY }, select: { chatId: true, ownerId: true } });
  if (!row) return;
  const { chatId, ownerId } = row;
  try {
    const user = await loadRequestUser(ownerId);
    if (!user) throw fileNotFound();
    const caller = await buddyWriter(user);
    assertMayFiles(user, caller);
    await chatTx(chatId, (tx) => putUpLocked(tx, caller, chatId, fileId));
    sweepSoon(caller.orgId);
  } catch (error) {
    // A fault, or a busy moment: it is tried again every minute.
    if (!(error instanceof AppError) || error.statusCode >= 500) throw error;
    // They may not any more, or the group is gone or archived.
    await buddyTx(async (tx) => {
      if ((await releaseFiles(tx, { id: fileId, ...PICTURE_ON_ITS_WAY })) > 0) await tell(tx, [{ chatId, kind: "files", userId: ownerId }]);
    });
    sweepSoon(requireTenantContext().orgId);
  }
}
async function putUpLocked(tx: BuddyDb, caller: BuddyCaller, chatId: number, fileId: string): Promise<void> {
  const access = await lockChat(tx, caller, chatId);
  assertMayManage(access, "OWNER");
  const { chat } = access;
  await tx.$queryRaw`SELECT id FROM \`BuddyFile\` WHERE id = ${fileId} FOR UPDATE`;
  const file = await tx.buddyFile.findFirst({ where: { id: fileId, state: "CLEAN", ...PICTURE_ON_ITS_WAY }, select: { ...FILE_SELECT, touchedAt: true } });
  if (!file) return;
  const cipher = chatCipher(caller, chat);
  const problem = problemNow(caller.settings, nameOf(cipher, file) ?? "");
  if (problem !== null) throw fileRefused(problem);
  const mine = { chatId, kind: "files" as const, userId: caller.id };
  if (chat.pictureAt !== null && file.touchedAt < chat.pictureAt) {
    await releaseFiles(tx, { id: fileId });
    return tell(tx, [mine]);
  }
  await tx.buddyChat.update({ where: { id: chatId }, data: { pictureId: fileId, pictureAt: file.touchedAt }, select: { id: true } });
  await tx.buddyFile.update({ where: { id: fileId }, data: { sentAt: new Date() }, select: { id: true } });
  await takeDown(tx, chatId, chat.pictureId);
  const seq = await appendNote(tx, cipher, chat, { event: "PICTURE", byId: caller.id, removed: false });
  await tell(tx, [{ chatId, kind: "message", seq }, { chatId, kind: "chat" }, mine]);
}
/** Those that a server which stopped left between the check and here. */
export async function putUpReady(): Promise<void> {
  const rows = await prisma.buddyFile.findMany({ where: { state: "CLEAN", ...PICTURE_ON_ITS_WAY }, orderBy: { touchedAt: "asc" }, take: AT_ONCE, select: { id: true } });
  for (const { id } of rows) await putUp(id).catch(() => undefined);
}

/** Back to the initials. One of one's own that is still on its way goes too. */
export async function removePicture(caller: BuddyCaller, chatId: number): Promise<BuddyChatView> {
  await chatTx(chatId, async (tx) => {
    const access = await lockChat(tx, caller, chatId);
    assertMayManage(access, "OWNER");
    const { chat } = access;
    await releaseFiles(tx, { chatId, ownerId: caller.id, ...PICTURE_ON_ITS_WAY });
    await tx.buddyChat.update({ where: { id: chatId }, data: { pictureId: null, pictureAt: new Date() }, select: { id: true } });
    if (chat.pictureId === null) return;
    await takeDown(tx, chatId, chat.pictureId);
    const seq = await appendNote(tx, chatCipher(caller, chat), chat, { event: "PICTURE", byId: caller.id, removed: true });
    await tell(tx, [{ chatId, kind: "message", seq }, { chatId, kind: "chat" }]);
  });
  sweepSoon(caller.orgId);
  return viewChat(caller, chatId);
}

/* ---------- Every night ---------- */

/** Pictures that were replaced or taken away while the chat was on legal hold. */
export async function dropReplaced(): Promise<void> {
  const held = isHeld(Prisma.sql`c.id`, holdDay());
  const rows = await prisma.$queryRaw<{ id: string; chatId: number | bigint }[]>`
    SELECT f.id AS id, f.chatId AS chatId FROM \`BuddyFile\` f JOIN \`BuddyChat\` c ON c.id = f.chatId
    WHERE f.purpose = 'GROUP_PICTURE' AND f.sentAt IS NOT NULL AND (c.pictureId IS NULL OR c.pictureId <> f.id) AND NOT ${held}`;
  for (const { id, chatId } of rows) {
    await buddyTx(async (tx) => {
      if (!(await lockUnlessHeld(tx, Number(chatId), holdDay()))) return;
      const chat = await tx.buddyChat.findUnique({ where: { id: Number(chatId) }, select: { pictureId: true } });
      if (chat?.pictureId !== id) await releaseFiles(tx, { id });
    }, true);
  }
}
/** A group nobody has been in since `before` keeps nothing that is older than its messages may be, so its picture goes as well. */
export async function dropOfEmptyGroups(before: Date, today: string): Promise<void> {
  const nobody = { pictureId: { not: null }, members: { none: { OR: [{ leftAt: null }, { leftAt: { gte: before } }] } } } satisfies Prisma.BuddyChatWhereInput;
  const chats = await prisma.buddyChat.findMany({ where: nobody, select: { id: true } });
  for (const { id } of chats) {
    await buddyTx(async (tx) => {
      if (!(await lockUnlessHeld(tx, id, today))) return;
      const chat = await tx.buddyChat.findFirst({ where: { id, ...nobody }, select: { pictureId: true } });
      if (!chat) return;
      await tx.buddyChat.update({ where: { id }, data: { pictureId: null }, select: { id: true } });
      await releaseFiles(tx, { id: chat.pictureId! });
    }, true);
  }
}

/* ---------- Looking ---------- */

/** What became of the picture this person chose last, until it is put up. */
export async function pictureWaiting(caller: BuddyCaller, chatId: number): Promise<BuddyGroupPictureWaiting> {
  const access = await openChat(prisma, caller, chatId);
  const row = await prisma.buddyFile.findFirst({ where: { chatId, ownerId: caller.id, ...PICTURE_ON_ITS_WAY }, orderBy: { createdAt: "desc" }, select: FILE_SELECT });
  return { upload: row && (await viewUploads(chatCipher(caller, access.chat), [row]))[0] };
}

export async function openPicture(caller: BuddyCaller, chatId: number, pictureId: string, piece: FilePiece): Promise<OpenFile> {
  const access = await openChat(prisma, caller, chatId);
  if (!access.active || access.chat.pictureId !== pictureId) throw fileNotFound();
  const row = await prisma.buddyFile.findUnique({ where: { id: pictureId }, select: FILE_SELECT });
  if (row?.chatId !== chatId || row.state !== "CLEAN" || row.wrappedKey === null) throw fileNotFound();
  const { wrappedKey } = row;
  return openPiece(caller.orgId, row.id, "Group picture.webp", row, () => chatCipher(caller, access.chat).openFile(wrappedKey, row.id), piece);
}
