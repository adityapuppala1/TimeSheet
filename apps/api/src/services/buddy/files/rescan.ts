/**
 * Looking again at files that were passed, for two reasons:
 *   IN DOUBT        the scanner that passed them turned out not to work (scanner.ts). They are closed, so they come first, however old, and before anything new.
 *   NEW DEFINITIONS the files of the last 30 days: what was unknown yesterday can be known today. Slowly, when nothing new waits, and each file once a day at most.
 * Both only while the scanner is trusted, and a result counts only if it still is at the end.
 *
 * SOMETHING IS FOUND: the bytes are marked, and from that moment nothing opens them, in no chat and in no report (rows.ts, storedBlob). Then every file that shares them is
 * withdrawn, and its key and bytes go. In a chat on legal hold they stay, closed, until the hold is over (clean.ts).
 */
import { prisma } from "../../../config/prisma.js";
import { errorCodeOf } from "../../../utils/error-code.js";
import { CHAT_SELECT, serverMayRead } from "../access.js";
import { holdDay, isChatHeld } from "../hold.js";
import { chatCipher, type KeyHolder } from "../keys.js";
import { fileCopy, reportCipher } from "../reports/texts.js";
import { tell } from "../events.js";
import { buddyTx, chatTx } from "../tx.js";
import type { BuddyKey } from "../../../utils/buddy-crypto.js";
import { blobSource, type ByteSource } from "./blob.js";
import { familyAt } from "./content.js";
import { assertNothingHidden } from "./inside.js";
import { FileRefused } from "./refusal.js";
import { markReleased, storedBlob, sweepSoon } from "./rows.js";
import { assertClean, lockFileState, noteInfected, ScannerTrouble, scannerVersion, stillTrusted, trustNow } from "./scanner.js";

const DAY_MS = 86_400_000;
const YOUNG_MS = 30 * DAY_MS;
const AGAIN_MS = 20 * 3_600_000;
/** Longer than one check can take: a file in doubt is not begun by two servers. */
const DOUBT_AGAIN_MS = 20 * 60_000;
const TROUBLE_AGAIN_MS = 5 * 60_000;

/** The next one in doubt, taken by this server: its time moves first. */
async function nextInDoubt(now: Date): Promise<string | null> {
  for (let turn = 0; turn < 5; turn += 1) {
    const next = await prisma.buddyBlob.findFirst({ where: { doubtAt: { lte: now }, releasedAt: null, infectedAt: null }, orderBy: { doubtAt: "asc" }, select: { id: true, doubtAt: true } });
    if (!next) return null;
    if ((await prisma.buddyBlob.updateMany({ where: { id: next.id, doubtAt: next.doubtAt }, data: { doubtAt: new Date(now.getTime() + DOUBT_AGAIN_MS) } })).count === 1) return next.id;
  }
  return null;
}

/** The next one whose definitions are old, taken by this server: `scannedAt` moves first, so no other server takes it as well. */
async function nextBlob(version: string, now: Date): Promise<string | null> {
  for (let turn = 0; turn < 5; turn += 1) {
    const next = await prisma.buddyBlob.findFirst({
      where: { createdAt: { gt: new Date(now.getTime() - YOUNG_MS) }, scannedAt: { lt: new Date(now.getTime() - AGAIN_MS) }, scannedBy: { not: version }, releasedAt: null, infectedAt: null, doubtAt: null },
      orderBy: { createdAt: "desc" },
      select: { id: true, scannedAt: true }
    });
    if (!next) return null;
    if ((await prisma.buddyBlob.updateMany({ where: { id: next.id, scannedAt: next.scannedAt }, data: { scannedAt: now } })).count === 1) return next.id;
  }
  return null;
}

const names = (blobId: string) => ({ OR: [{ blobId }, { thumbId: blobId }] });
/**
 * From any file that names it, in a chat or in a report; the small preview of a picture has the key of its file. null: nobody has one that this server may use. One that
 * does not open says nothing about the others, and nothing about the file when it is the only one.
 */
async function keyOf(holder: KeyHolder, blobId: string): Promise<BuddyKey | null> {
  const named = { ...names(blobId), wrappedKey: { not: null } };
  const files = await prisma.buddyFile.findMany({ where: named, select: { id: true, chatId: true, wrappedKey: true } });
  const copies = await prisma.buddyReportFile.findMany({ where: named, select: { place: true, wrappedKey: true, report: { select: { id: true, wrappedKey: true } } } });
  const chats = new Map((await prisma.buddyChat.findMany({ where: { id: { in: files.map((file) => file.chatId) } }, select: CHAT_SELECT })).map((chat) => [chat.id, chat]));
  const ways = [
    ...files.flatMap((file) => {
      const chat = chats.get(file.chatId);
      return chat && serverMayRead(chat) ? [() => chatCipher(holder, chat).openFile(file.wrappedKey!, file.id)] : [];
    }),
    ...copies.map((copy) => () => reportCipher(holder, copy.report).openFile(copy.wrappedKey!, fileCopy(copy.place)))
  ];
  let trouble: unknown = null;
  for (const open of ways) {
    try {
      return open();
    } catch (error) {
      trouble ??= error;
    }
  }
  if (trouble !== null) throw trouble;
  return null;
}

/** The scanner, and what it can't see: an archive whose headers lie is given to it once more as programs read it. */
async function lookAgain(source: ByteSource): Promise<void> {
  await assertClean(source.all());
  // Macros and the name were judged when it was sent; neither has to do with the scanner.
  await assertNothingHidden(source, await familyAt(source), "", { allowMacros: true, scanAgain: assertClean });
}
/** It is good, if the scanner is trusted as it was at the beginning. */
const pass = (blobId: string, version: string, began: number): Promise<unknown> =>
  buddyTx(async (tx) => {
    if (await stillTrusted(tx, began)) await tx.buddyBlob.updateMany({ where: { id: blobId }, data: { scannedBy: version, scannedAt: new Date(), doubtAt: null } });
  }, true);

async function laterAgain(inDoubt: string | null, now: Date): Promise<void> {
  if (inDoubt !== null) await prisma.buddyBlob.updateMany({ where: { id: inDoubt, doubtAt: { not: null } }, data: { doubtAt: new Date(now.getTime() + TROUBLE_AGAIN_MS) } });
}

/** True: there may be another one. `onlyDoubts`: something new waits, and goes before the files that are only looked at again. */
export async function rescanNext(holder: KeyHolder, onlyDoubts = false, now = new Date()): Promise<boolean> {
  const began = await trustNow();
  if (began === null) return false;
  const inDoubt = await nextInDoubt(now);
  if (inDoubt === null && onlyDoubts) return false;
  let blobId = inDoubt;
  try {
    const version = await scannerVersion();
    blobId ??= await nextBlob(version, now);
    if (blobId === null) return false;
    const key = await keyOf(holder, blobId);
    // Nobody can look into it any more. One in doubt was never really checked, so it is closed for good, as a file is refused that can't be checked (check.ts).
    if (!key) {
      if (inDoubt !== null) await withdraw(holder.orgId, blobId, false);
      return true;
    }
    const { ref, stored } = await storedBlob(holder.orgId, blobId, true);
    await lookAgain(blobSource(ref, stored, key)).catch((error: unknown) => {
      // Only what is harmful: that newer settings of the scanner can't look into something is no reason to take it away. One in doubt was never really checked.
      if (!(error instanceof FileRefused) || error.problem === "INFECTED" || inDoubt !== null) throw error;
    });
    await pass(blobId, version, began);
  } catch (error) {
    if (error instanceof ScannerTrouble) {
      await laterAgain(inDoubt, now);
      return false;
    }
    if (error instanceof FileRefused) await withdraw(holder.orgId, blobId!, error.problem === "INFECTED");
    // Damaged or gone: later again. The others must not wait for it.
    else console.error(`[buddy-files] a file could not be checked again: ${errorCodeOf(error)}`);
  }
  return true;
}

/** `harmful`: or only impossible to check. Closed either way; administrators are told of the first. Bytes that no file names go at once. */
export async function withdraw(orgId: string, blobId: string, harmful = true): Promise<void> {
  await buddyTx(async (tx) => {
    if (harmful) await lockFileState(tx);
    await tx.$queryRaw`SELECT id FROM \`BuddyBlob\` WHERE id = ${blobId} FOR UPDATE`;
    await tx.buddyBlob.updateMany({ where: { id: blobId }, data: { infectedAt: new Date(), releasedAt: new Date() } });
    if (harmful) await noteInfected(tx);
  }, true);
  await finishWithdrawing(orgId, blobId);
}

/** Every file of a closed blob, or of a closed preview, chat by chat. Can be repeated: what is left of it is done by the next night. */
export async function finishWithdrawing(orgId: string, blobId: string): Promise<void> {
  const files = await prisma.buddyFile.findMany({ where: names(blobId), orderBy: [{ chatId: "asc" }, { id: "asc" }], select: { id: true, chatId: true } });
  for (const { id, chatId } of files) {
    await chatTx(chatId, async (tx) => {
      const chat = await tx.$queryRaw<{ change: number | bigint }[]>`SELECT lastChangeSeq AS \`change\` FROM \`BuddyChat\` WHERE id = ${chatId} FOR UPDATE`;
      const file = await tx.buddyFile.findUnique({ where: { id }, select: { state: true, seq: true, ownerId: true, blobId: true, thumbId: true } });
      if (chat.length === 0 || !file || (file.blobId !== blobId && file.thumbId !== blobId)) return;
      const held = await isChatHeld(tx, chatId, holdDay());
      if (held && file.state === "WITHDRAWN") return;
      await tx.buddyFile.update({ where: { id }, data: { state: "WITHDRAWN", ...(held ? {} : { wrappedKey: null, blobId: null, thumbId: null }) }, select: { id: true } });
      if (!held) await markReleased(tx, [file.blobId, file.thumbId]);
      if (file.state === "WITHDRAWN") return;
      // The group is back to its initials. Its owner sees in the group that the picture is gone.
      const shown = await tx.buddyChat.updateMany({ where: { id: chatId, pictureId: id }, data: { pictureId: null } });
      if (shown.count > 0) return tell(tx, [{ chatId, kind: "chat" }]);
      if (file.seq === null) return tell(tx, [{ chatId, kind: "files", userId: file.ownerId }]);
      // Open windows ask for the message again, and show that the file is gone.
      const next = Number(chat[0].change) + 1;
      await tx.buddyChat.update({ where: { id: chatId }, data: { lastChangeSeq: next }, select: { id: true } });
      await tx.buddyMessage.updateMany({ where: { chatId, seq: file.seq }, data: { changeSeq: next } });
      await tell(tx, [{ chatId, kind: "change", seq: file.seq }]);
    });
  }
  const copies = await prisma.buddyReportFile.findMany({ where: names(blobId), select: { reportId: true, place: true, report: { select: { chatId: true } } } });
  for (const { reportId, place, report } of copies) {
    await buddyTx(async (tx) => {
      if (await isChatHeld(tx, report.chatId, holdDay())) return;
      const copy = await tx.buddyReportFile.findUnique({ where: { reportId_place: { reportId, place } }, select: { blobId: true, thumbId: true } });
      if (!copy || (copy.blobId !== blobId && copy.thumbId !== blobId)) return;
      await tx.buddyReportFile.update({ where: { reportId_place: { reportId, place } }, data: { wrappedKey: null, blobId: null, thumbId: null }, select: { place: true } });
      await markReleased(tx, [copy.blobId, copy.thumbId]);
    }, true);
  }
  sweepSoon(orgId);
}
