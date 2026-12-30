/**
 * How long reports are kept, and what the erase of a person does with them.
 *
 * KEPT until one year after the decision, also while Buddy Chat is switched off. A report of a chat on legal hold stays for as long as the hold (hold.ts), and a
 * private one while either of its two people is on hold.
 *
 * ERASING a person (subject-record.ts; not while one of their chats is held): reports about their messages go with everything in them. In other reports the copies of
 * their messages are emptied. Reports they made stay for the reviewers, without them: neither their name nor their note.
 */
import { Prisma } from "@prisma/client";
import { BUDDY_REPORT_REASON_LABELS } from "@timesheet/shared";
import { prisma } from "../../../config/prisma.js";
import { isHeld, isPairHeld } from "../hold.js";
import type { KeyHolder } from "../keys.js";
import { releaseReportFiles } from "./files.js";
import { buddyTx, type BuddyDb } from "../tx.js";
import { DETAILS, NOTE, readDetails, reportCipher } from "./texts.js";

const KEPT_MS = 365 * 24 * 3_600_000;
const AT_ONCE = 200;

/** How many went. */
export async function clearOldReports(now: Date, today: string): Promise<number> {
  const before = new Date(now.getTime() - KEPT_MS);
  // The two of a private chat are the author and the reporter. Of one who was erased the id is gone, and the other one still counts.
  const [chat, pair] = [isHeld(Prisma.sql`\`BuddyReport\`.chatId`, today), isPairHeld(Prisma.sql`authorId`, Prisma.sql`reporterId`, today)];
  const held = Prisma.sql`(${chat} OR (chatKind = 'PRIVATE' AND ${pair}))`;
  for (let all = 0; ; ) {
    const gone = await buddyTx(async (tx) => {
      const ids = (await tx.$queryRaw<{ id: string }[]>`SELECT id FROM \`BuddyReport\` WHERE state = 'DECIDED' AND decidedAt < ${before} AND NOT ${held} LIMIT ${AT_ONCE} FOR UPDATE`).map((row) => row.id);
      await releaseReportFiles(tx, ids);
      // Copies and the log go with it.
      await tx.buddyReport.deleteMany({ where: { id: { in: ids } } });
      return ids.length;
    }, true);
    all += gone;
    if (gone < AT_ONCE) return all;
  }
}

/** Is there anything about this person in reports? */
export async function hasReportTraces(db: BuddyDb, userId: string): Promise<boolean> {
  if (await db.buddyReport.findFirst({ where: { OR: [{ authorId: userId }, { reporterId: userId }] }, select: { id: true } })) return true;
  return (await db.buddyReportCopy.findFirst({ where: { senderId: userId, bodyEnc: { not: null } }, select: { n: true } })) !== null;
}
/** Open reports about this person's messages: an erase takes them away undecided, so HR sees how many before it agrees (hr-retention/anonymiser.ts). A new or a decided one
 *  changes the plan, and HR looks at it again. */
export const openReportsAbout = async (db: BuddyDb, userId: string): Promise<string[]> => (await db.buddyReport.findMany({ where: { authorId: userId, state: "OPEN" }, orderBy: { id: "asc" }, select: { id: true } })).map((row) => row.id);
export async function eraseFromReports(tx: BuddyDb, userId: string): Promise<void> {
  const about = (await tx.buddyReport.findMany({ where: { authorId: userId }, select: { id: true } })).map((row) => row.id);
  await releaseReportFiles(tx, about);
  await tx.buddyReport.deleteMany({ where: { authorId: userId } });
  await tx.buddyReportCopy.updateMany({ where: { senderId: userId }, data: { bodyEnc: null } });
  await tx.buddyReport.updateMany({ where: { reporterId: userId }, data: { reporterId: null, noteEnc: null, openKey: null } });
}

/** For "Download my data": the reports a person made, in their own words. That there is a report ABOUT them is not said there: it would tell them that somebody
 *  reported them. HR answers that question, as for any private case. */
export async function reportsForExport(holder: KeyHolder, userId: string): Promise<{ chatId: number; isPrivate: boolean; at: Date; text: string }[]> {
  const rows = await prisma.buddyReport.findMany({ where: { reporterId: userId }, orderBy: { createdAt: "asc" }, select: { id: true, chatId: true, chatKind: true, createdAt: true, wrappedKey: true, detailsEnc: true, noteEnc: true } });
  return rows.map((row) => {
    const cipher = reportCipher(holder, row);
    const note = cipher.open(row.noteEnc, NOTE);
    const reason = BUDDY_REPORT_REASON_LABELS[readDetails(cipher.open(row.detailsEnc, DETAILS)).reason];
    return { chatId: row.chatId, isPrivate: row.chatKind === "PRIVATE", at: row.createdAt, text: note === null ? reason : `${reason}: ${note}` };
  });
}
