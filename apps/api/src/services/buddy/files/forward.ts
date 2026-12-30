/**
 * Forwarding: a new message in another chat, by the person who forwards. Its files are new rows with keys of the new chat, over the same stored bytes, so nothing is uploaded or
 * checked again, and either message can be deleted without touching the other.
 *
 * ASKED: that they can read the message where it is, again inside the transaction, and everything that sending in the other chat asks.
 */
import { randomUUID } from "node:crypto";
import { buddyForwardSchema, type BuddyFileNote, type BuddyMessageAnswer } from "@timesheet/shared";
import { prisma } from "../../../config/prisma.js";
import { AppError } from "../../../middleware/error.js";
import { maySee, openChat, type BuddyAccess } from "../access.js";
import { plainMentions } from "../body.js";
import { otherReachable } from "../direct.js";
import type { BuddyCaller, BuddyUser } from "../gate.js";
import { chatCipher, fileItem, type ChatCipher } from "../keys.js";
import { countMessage } from "../limits.js";
import { answerWith, findMessage } from "../message-read.js";
import { openFor } from "../message-view.js";
import { checkedBody, sentAnswer, sentBefore, stickerBody, storeMessage, type MessageFiles } from "../message-write.js";
import type { BuddyDb } from "../tx.js";
import { countFiles } from "./counts.js";
import { assertMayFiles, problemNow } from "./may.js";
import { FILE_SELECT, fileNotFound, lockBlobs, nameOf, type FileRow } from "./rows.js";
import { fileRefused } from "./upload.js";

const nothing = () => new AppError(409, "There is nothing here that can be forwarded.", { code: "BUDDY_NOTHING_TO_FORWARD" });

/** What of the message is forwarded: its files that can be opened, or some of them. */
async function chosen(db: BuddyDb, chatId: number, seq: number, ids: readonly string[] | undefined): Promise<FileRow[]> {
  const rows = await db.buddyFile.findMany({ where: { chatId, seq, state: "CLEAN", wrappedKey: { not: null } }, orderBy: { place: "asc" }, select: FILE_SELECT });
  if (ids === undefined) return rows;
  const wanted = new Set(ids.map((id) => id.toLowerCase()));
  const found = rows.filter((row) => wanted.has(row.id));
  if (found.length !== wanted.size) throw fileNotFound();
  return found;
}

function copied(caller: BuddyCaller, from: BuddyAccess, seq: number, ids: readonly string[]): MessageFiles {
  const chatId = from.chat.id;
  const old = chatCipher(caller, from.chat);
  let rows: FileRow[] = [];
  let into: { cipher: ChatCipher; chatId: number } | null = null;
  return {
    take: async (tx, { chat }) => {
      if (!maySee(await openChat(tx, caller, chatId), seq)) throw fileNotFound();
      const before = await chosen(tx, chatId, seq, ids);
      // Read again under the lock: a file that was deleted or withdrawn in between is not brought back.
      if (!(await lockBlobs(tx, before.flatMap((row) => [row.blobId, row.thumbId])))) throw fileNotFound();
      rows = await chosen(tx, chatId, seq, ids);
      into = { cipher: chatCipher(caller, chat), chatId: chat.id };
      return { notes: rows.map((row): BuddyFileNote => ({ kind: row.kind as BuddyFileNote["kind"], name: nameOf(old, row) ?? "File" })) };
    },
    place: async (tx, newSeq, sentAt) => {
      const { cipher, chatId: toChatId } = into!;
      for (const [place, row] of rows.entries()) {
        const id = randomUUID();
        const { kind, contentType, blobId, thumbId, bytes, width, height } = row;
        await tx.buddyFile.create({
          data: { id, chatId: toChatId, ownerId: caller.id, state: "CLEAN", seq: newSeq, place, kind, contentType, nameEnc: cipher.seal(nameOf(old, row) ?? "File", fileItem(id), "name"), wrappedKey: cipher.sealFile(old.openFile(row.wrappedKey!, row.id), id), blobId, thumbId, bytes, width, height, createdAt: sentAt, touchedAt: sentAt, sentAt },
          select: { id: true }
        });
      }
    }
  };
}

export async function forwardMessage(user: BuddyUser, caller: BuddyCaller, chatId: number, seq: number, input: unknown): Promise<{ created: boolean; answer: BuddyMessageAnswer }> {
  const { toChatId, withText, fileIds, clientId: given } = buddyForwardSchema.parse(input);
  const clientId = given.toLowerCase();
  const from = await openChat(prisma, caller, chatId);
  const row = await findMessage(prisma, from, seq);
  const to = await openChat(prisma, caller, toChatId);
  const first = await sentBefore(prisma, caller, toChatId, clientId);
  if (first) return { created: false, answer: await answerWith(caller, toChatId, first.seq) };
  const { html, sticker } = openFor(from, chatCipher(caller, from.chat), row);
  if (row.kind !== "TEXT" || row.deletedAt !== null || html === null) throw nothing();
  const files = await chosen(prisma, chatId, seq, fileIds);
  if (files.length > 0) {
    assertMayFiles(user, caller);
    const cipher = chatCipher(caller, from.chat);
    for (const file of files) {
      const problem = problemNow(caller.settings, nameOf(cipher, file) ?? "");
      if (problem !== null) throw fileRefused(problem);
    }
  }
  // Nobody of the other chat is told that they were mentioned: the name stays as text.
  const text = withText || sticker !== undefined ? plainMentions(html) : "";
  if (text === "" && files.length === 0) throw nothing();
  const body = sticker === undefined ? checkedBody(caller, text, files.length > 0) : stickerBody(caller, sticker);
  await countMessage(caller);
  const message = { clientId, body, sticker, ...(files.length > 0 ? { files: copied(caller, from, seq, files.map((file) => file.id)) } : {}) };
  const stored = await storeMessage(caller, toChatId, message, await otherReachable(caller, to));
  if ("waits" in stored) throw new Error("Files that were checked have nothing to wait for.");
  if ("row" in stored) await countFiles("filesSent", files.length);
  return sentAnswer(caller, toChatId, stored);
}
