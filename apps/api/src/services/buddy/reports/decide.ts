/**
 * The four decisions. Each is made once, under the lock of the report, and stands with its note in the report's own log.
 *
 * REMOVE works also in a chat on legal hold (hold.ts), and is the only thing that does: the text goes for everybody in the chat at once, and the copy in the
 * report stays as the record. When it was edited since the report, the text as it is removed is copied as well. Nobody is told who removed it.
 *
 * NOT IN A PRIVATE CHAT: the text is only on the devices of the two people, and the server can't take it from there.
 *
 * NOTHING WRONG and DEALT WITH only close the report. The second one says that there was something, and its note says where it is looked after.
 *
 * PASS TO HR makes the case and the decision in one transaction: a server that stops at any point leaves both or neither, so there is never a second case. Of two
 * reviewers one waits for the other and is told that it was decided.
 */
import { buddyDecisionSchema, type BuddyReportDecision, type BuddyReportView } from "@timesheet/shared";
import { prisma } from "../../../config/prisma.js";
import { AppError } from "../../../middleware/error.js";
import { runInBackground } from "../../../utils/run-in-background.js";
import { CHAT_SELECT } from "../access.js";
import { cleanLine } from "../body.js";
import type { BuddyUser } from "../gate.js";
import { chatCipher } from "../keys.js";
import { emptyMessage } from "../message-write.js";
import { sweepSoon } from "../files/rows.js";
import { MESSAGE_SELECT, openMessage } from "../message-view.js";
import { forgetOldWords } from "../search/forget.js";
import { buddyTx, chatTx, type BuddyDb } from "../tx.js";
import { raiseHrCase } from "./hr.js";
import { findReport, note, viewReport, type ReportRow } from "./read.js";
import { tellReporter } from "./tell.js";
import { AS_REMOVED, copyItem, reportCipher } from "./texts.js";
import { reportersOf, reviewerOf, type Reviewer } from "./who.js";

const decided = () => new AppError(409, "This report was already decided.", { code: "BUDDY_REPORT_DECIDED" });

async function lockReport(tx: BuddyDb, reviewer: Reviewer, id: string): Promise<ReportRow> {
  await tx.$queryRaw`SELECT id FROM \`BuddyReport\` WHERE id = ${id} FOR UPDATE`;
  const report = await findReport(tx, reviewer, id);
  if (report.state !== "OPEN") throw decided();
  return report;
}

async function decide(tx: BuddyDb, reviewer: Reviewer, report: ReportRow, decision: BuddyReportDecision, why: string | null): Promise<void> {
  await tx.buddyReport.update({ where: { id: report.id }, data: { state: "DECIDED", decision, decidedAt: new Date(), openKey: null }, select: { id: true } });
  await note(tx, reviewer, report, reportCipher(reviewer, report), "DECIDED", why);
}

/** The chat first, then the report, as everywhere (tx.ts). */
async function remove(reviewer: Reviewer, { id, chatId, seq }: ReportRow, why: string): Promise<void> {
  const old = await chatTx(chatId, async (tx) => {
    await tx.$queryRaw`SELECT id FROM \`BuddyChat\` WHERE id = ${chatId} FOR UPDATE`;
    const report = await lockReport(tx, reviewer, id);
    const chat = await tx.buddyChat.findUnique({ where: { id: chatId }, select: CHAT_SELECT });
    const row = await tx.buddyMessage.findUnique({ where: { chatId_seq: { chatId, seq } }, select: MESSAGE_SELECT });
    if (chat && row && row.deletedAt === null) {
      const words = reportCipher(reviewer, report);
      const { html } = chat.wrappedKey === null ? { html: null } : openMessage(chatCipher(reviewer, chat), row);
      const first = await tx.buddyReportCopy.findUnique({ where: { reportId_n: { reportId: id, n: 0 } }, select: { bodyEnc: true } });
      if (html !== null && html !== words.open(first?.bodyEnc ?? null, copyItem(0))) {
        await tx.buddyReportCopy.create({ data: { reportId: id, n: AS_REMOVED, seq, messageId: row.id, senderId: row.senderId, sentAt: row.sentAt, editedAt: row.editedAt, bodyEnc: words.seal(html, copyItem(AS_REMOVED)) }, select: { n: true } });
      }
    }
    await decide(tx, reviewer, report, "REMOVE", why);
    if (!chat || !row || row.deletedAt !== null) return null;
    await emptyMessage(tx, chat, row, null);
    return { chat, row };
  });
  if (!old) return;
  forgetOldWords(reviewer, old.chat, old.row);
  sweepSoon(reviewer.orgId);
}

/** The report is locked after the committee's row (raisePrivateReportWith). Nothing locks the two the other way round. */
async function passToHr(reviewer: Reviewer, { id }: ReportRow, why: string, kind: "POSH" | "GRIEVANCE"): Promise<void> {
  await raiseHrCase(reviewer, await viewReport(reviewer, id), kind, why, async (tx) => {
    const report = await lockReport(tx, reviewer, id);
    await decide(tx, reviewer, report, "PASS_TO_HR", why);
    return reportersOf(tx, report);
  });
}

export async function decideReport(user: BuddyUser & { ip?: string }, id: string, input: unknown): Promise<BuddyReportView> {
  const body = buddyDecisionSchema.parse(input);
  const reviewer = await reviewerOf(user);
  const report = await findReport(prisma, reviewer, id);
  if (report.state !== "OPEN") throw decided();
  if (body.decision === "REMOVE" && report.chatKind === "PRIVATE") throw new AppError(409, "A private message can't be removed from here.", { code: "BUDDY_REPORT_NOT_POSSIBLE" });
  const why = cleanLine(body.note ?? "", true);
  if (body.decision !== "NOTHING_WRONG" && why === "") throw new AppError(422, "Write a short note.", { code: "BUDDY_REPORT_NOTE_NEEDED" });
  if (body.decision === "REMOVE") await remove(reviewer, report, why);
  else if (body.decision === "PASS_TO_HR") await passToHr(reviewer, report, why, body.kind);
  else await buddyTx(async (tx) => decide(tx, reviewer, await lockReport(tx, reviewer, id), body.decision, why === "" ? null : why), true);
  runInBackground(tellReporter(id), "buddy-reports");
  return viewReport(reviewer, id);
}
