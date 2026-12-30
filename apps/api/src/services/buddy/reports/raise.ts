/**
 * Reporting a message, and what the reporter learns afterwards.
 *
 * THE COPIES ARE TAKEN UNDER THE CHAT'S LOCK, with the person's access read again under it: what is copied is what they can read at that moment,
 * and an edit or a deletion comes either before (then it is refused, or the new text is copied) or after. Nobody in the chat is told, and no live
 * event is written.
 *
 * PRIVATE CHAT: the server has no text to copy, so the reporter's device sends it (private/report.ts, which checks it and holds the chat). It is stored here like any other, with
 * `chatId` and `seq` 0, because the numbers of a private chat are its own and say nothing to a reviewer. Whether it was proven stands sealed in it, too (texts.ts).
 */
import { createHash, randomUUID } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { BUDDY_REPORT_LIMITS, buddyReportSchema, type BuddyMyReport, type BuddyMyReports, type BuddyReportProof, type BuddyReportReason } from "@timesheet/shared";
import { prisma } from "../../../config/prisma.js";
import { AppError } from "../../../middleware/error.js";
import { runInBackground } from "../../../utils/run-in-background.js";
import { isGroup, knowsChange, lockChat, openChat, visibleSeqs, type BuddyAccess } from "../access.js";
import { cleanLine } from "../body.js";
import { groupName } from "../chats.js";
import type { BuddyCaller } from "../gate.js";
import { chatCipher, type KeyHolder } from "../keys.js";
import { countReport } from "../limits.js";
import { findMessage } from "../message-read.js";
import { MESSAGE_SELECT, openFor, type MessageRow } from "../message-view.js";
import { chatTx, type BuddyDb } from "../tx.js";
import { copyItem, DETAILS, newReportCipher, NOTE, readDetails, reportCipher, writePrivateCopy } from "./texts.js";
import { copyFiles } from "./files.js";
import { rememberOpenReports } from "./open-in.js";
import { tellReviewers } from "./tell.js";

const MINE_SHOWN = 50;
const MINE = { id: true, chatId: true, seq: true, wrappedKey: true, detailsEnc: true, createdAt: true, decidedAt: true } as const satisfies Prisma.BuddyReportSelect;
type MineRow = Prisma.BuddyReportGetPayload<{ select: typeof MINE }>;

/** One open report for a person and message. */
const openKeyOf = (message: string, reporterId: string): string => createHash("sha256").update(`${message} ${reporterId}`).digest("hex");
/** Their row has no chat and no number (both 0), so what the message is called has to be in here: otherwise all private messages would be one. */
export const privateOpenKey = (chatId: number, messageId: string, reporterId: string): string => openKeyOf(`private ${chatId} ${messageId}`, reporterId);

function viewMine(caller: BuddyCaller, row: MineRow): BuddyMyReport {
  const { reason } = readDetails(reportCipher(caller, row).open(row.detailsEnc, DETAILS));
  return { chatId: row.chatId, seq: row.seq, reason, at: row.createdAt.toISOString(), lookedAt: row.decidedAt?.toISOString() ?? null };
}

const refuse = (message: string, code = "BUDDY_REPORT_NOT_POSSIBLE") => new AppError(409, message, { code });
function assertReportable(caller: BuddyCaller, access: BuddyAccess, row: MessageRow): string {
  if (row.kind !== "TEXT" || row.senderId === null) throw refuse("This line can't be reported.");
  if (row.senderId === caller.id) throw refuse("You can't report your own message.");
  if (row.deletedAt !== null) throw refuse("This message was deleted.", "BUDDY_MESSAGE_DELETED");
  const { html } = openFor(access, chatCipher(caller, access.chat), row);
  if (html === null) throw refuse("You can't see the text of this message, so it can't be reported.");
  return row.senderId;
}

/** Up to five messages before it, the nearest first: of the same thread, or of the conversation as this person sees it. */
async function earlier(tx: BuddyDb, access: BuddyAccess, row: MessageRow): Promise<MessageRow[]> {
  const inThread = row.threadSeq !== null && row.threadSeq > access.member.fromSeq;
  const same: Prisma.BuddyMessageWhereInput = inThread ? { OR: [{ threadSeq: row.threadSeq }, { seq: row.threadSeq! }] } : { OR: [{ threadSeq: null }, { threadSeq: { lte: access.member.fromSeq } }] };
  const known = access.active ? {} : { editChangeSeq: { lte: access.member.toChangeSeq ?? 0 } };
  const rows = await tx.buddyMessage.findMany({ where: { chatId: access.chat.id, kind: "TEXT", bodyEnc: { not: null }, deletedAt: null, ...known, AND: [same, { seq: visibleSeqs(access) }, { seq: { lt: row.seq } }] }, orderBy: { seq: "desc" }, take: BUDDY_REPORT_LIMITS.earlier, select: MESSAGE_SELECT });
  return rows.filter((r) => knowsChange(access, r.editChangeSeq));
}

export async function reportMessage(caller: BuddyCaller, chatId: number, seq: number, input: unknown): Promise<{ created: boolean; report: BuddyMyReport }> {
  const { reason, note } = buddyReportSchema.parse(input);
  // Refused before it counts: a chat this person is not in, and a message they can't report.
  const before = await openChat(prisma, caller, chatId);
  assertReportable(caller, before, await findMessage(prisma, before, seq));
  const openKey = openKeyOf(`${chatId} ${seq}`, caller.id);
  const known = await prisma.buddyReport.findUnique({ where: { openKey }, select: MINE });
  if (known) return { created: false, report: viewMine(caller, known) };
  await countReport(caller);
  const stored = await chatTx(chatId, async (tx) => {
    const access = await lockChat(tx, caller, chatId);
    const repeated = await tx.buddyReport.findUnique({ where: { openKey }, select: MINE });
    if (repeated) return { created: false, row: repeated };
    const row = await findMessage(tx, access, seq);
    const authorId = assertReportable(caller, access, row);
    const id = randomUUID();
    const { wrappedKey, cipher } = newReportCipher(caller, id);
    const words = chatCipher(caller, access.chat);
    const copies = [row, ...(await earlier(tx, access, row))].flatMap((m, n) => {
      const { html } = openFor(access, words, m);
      return html === null ? [] : [{ n, seq: m.seq, messageId: m.id, senderId: m.senderId, sentAt: m.sentAt, editedAt: m.editedAt, bodyEnc: cipher.seal(html, copyItem(n)) }];
    });
    const files = await copyFiles(tx, caller, access, seq, cipher);
    const said = cleanLine(note ?? "", true);
    const made = await tx.buddyReport.create({
      data: {
        id,
        chatId,
        seq,
        chatKind: access.chat.kind,
        authorId,
        reporterId: caller.id,
        openKey,
        wrappedKey,
        detailsEnc: cipher.seal(JSON.stringify({ reason, chatName: isGroup(access) ? groupName(caller, access) : null }), DETAILS),
        noteEnc: said === "" ? null : cipher.seal(said, NOTE),
        createdAt: new Date(),
        copies: { create: copies },
        files: { create: files }
      },
      select: MINE
    });
    return { created: true, row: made };
  }, true);
  if (stored.created) reportWasStored(caller.orgId);
  return { created: stored.created, report: viewMine(caller, stored.row) };
}
/** After the commit. */
export function reportWasStored(orgId: string): void {
  rememberOpenReports(orgId);
  runInBackground(tellReviewers(), "buddy-reports");
}

export interface PrivateReportCopy {
  senderId: string;
  messageId: string;
  text: string;
  proof: BuddyReportProof;
  /** By the server's clock when it is proven. Otherwise only what the text says: nobody checked it, and wherever it is shown, that is said. */
  sentAt: Date;
}
interface PrivateReport {
  chatId: number;
  authorId: string;
  reason: BuddyReportReason;
  note: string;
  /** Oldest first. The last one is reported. */
  copies: readonly PrivateReportCopy[];
}
/** The private chat is locked, and everything in it was checked. */
export function storePrivateReport(tx: BuddyDb, reporter: KeyHolder & { id: string }, { chatId, authorId, reason, note, copies }: PrivateReport): Promise<{ createdAt: Date; proof: string | null }> {
  const id = randomUUID();
  const { wrappedKey, cipher } = newReportCipher(reporter, id);
  const said = cleanLine(note, true);
  const { messageId, proof } = copies.at(-1)!;
  const rows = [...copies].reverse().map((copy, n) => ({ n, seq: 0, messageId: copy.messageId, senderId: copy.senderId, sentAt: copy.sentAt, bodyEnc: cipher.seal(writePrivateCopy({ text: copy.text, proof: copy.proof, byAuthor: copy.senderId === authorId }), copyItem(n)) }));
  return tx.buddyReport.create({
    data: {
      id,
      chatId: 0,
      seq: 0,
      chatKind: "PRIVATE",
      proof,
      authorId,
      reporterId: reporter.id,
      openKey: privateOpenKey(chatId, messageId, reporter.id),
      wrappedKey,
      detailsEnc: cipher.seal(JSON.stringify({ reason, chatName: null, authorId }), DETAILS),
      noteEnc: said === "" ? null : cipher.seal(said, NOTE),
      createdAt: new Date(),
      copies: { create: rows }
    },
    select: { createdAt: true, proof: true }
  });
}

/** Without those of private messages: they have no number here to be found by. */
export async function myReports(caller: BuddyCaller): Promise<BuddyMyReports> {
  const rows = await prisma.buddyReport.findMany({ where: { reporterId: caller.id, chatKind: { not: "PRIVATE" } }, orderBy: { createdAt: "desc" }, take: MINE_SHOWN, select: MINE });
  return { reports: rows.map((row) => viewMine(caller, row)) };
}
