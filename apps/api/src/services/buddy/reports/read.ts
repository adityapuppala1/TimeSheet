/** The reviewers' list, one report, and the reporter's name. Every opening is written down BEFORE anything is shown: without the record there is no answer. */
import type { Prisma } from "@prisma/client";
import { BUDDY_EVERYONE, buddyReporterSchema, buddyReportsQuery, type BuddyReportCopy, type BuddyReportDecision, type BuddyReporterName, type BuddyReportEvent, type BuddyReportItem, type BuddyReportList, type BuddyReportsWaiting, type BuddyReportView } from "@timesheet/shared";
import { prisma } from "../../../config/prisma.js";
import { AppError } from "../../../middleware/error.js";
import { cleanLine, withOthersUnnamed } from "../body.js";
import type { BuddyUser } from "../gate.js";
import { namePeople } from "../people.js";
import { viewReportFiles } from "./files.js";
import { hrKindsFor } from "./hr.js";
import { AS_REMOVED, copyItem, DETAILS, eventItem, isEarlier, NOTE, readDetails, readPrivateCopy, reportCipher, type ReportCipher } from "./texts.js";
import { currentReviewers, knownTo, noConflict, openReports, reviewerOf, type Reviewer } from "./who.js";

const EVENTS_SHOWN = 100;
/** What the log shows. The table also holds who was told of the report, when somebody could not be (tell.ts). */
const LOGGED = ["OPENED", "NAME_ASKED", "DECIDED"] as const satisfies readonly BuddyReportEvent["what"][];
export const reportNotFound = () => new AppError(404, "This report was not found.", { code: "BUDDY_REPORT_NOT_FOUND" });

export const REPORT = { id: true, chatId: true, seq: true, chatKind: true, proof: true, authorId: true, wrappedKey: true, detailsEnc: true, state: true, decision: true, decidedAt: true, createdAt: true } as const satisfies Prisma.BuddyReportSelect;
export type ReportRow = Prisma.BuddyReportGetPayload<{ select: typeof REPORT }>;

/** Three kinds: what is not a group is not always a direct chat. */
const kindOf = ({ chatKind }: Pick<ReportRow, "chatKind">): BuddyReportItem["chatKind"] => {
  if (chatKind === "GROUP" || chatKind === "PRIVATE") return chatKind;
  return "DIRECT";
};
const itemOf = (row: ReportRow, cipher: ReportCipher): BuddyReportItem => ({
  id: row.id,
  at: row.createdAt.toISOString(),
  reason: readDetails(cipher.open(row.detailsEnc, DETAILS)).reason,
  decision: row.decision as BuddyReportDecision | null,
  decidedAt: row.decidedAt?.toISOString() ?? null,
  chatKind: kindOf(row)
});

/** Everybody may ask. Super admins are reviewers, except with an External account: then they learn that reports wait, and nothing about them. Of a report that
 *  concerns them they learn nothing at all (who.ts, knownTo). */
export async function reportsWaiting(user: BuddyUser): Promise<BuddyReportsWaiting> {
  const mayReview = (await currentReviewers()).includes(user.id);
  if (user.role !== "SUPER_ADMIN") return { mayReview, waiting: mayReview ? await prisma.buddyReport.count({ where: { state: "OPEN", ...(await noConflict(user.id)) } }) : null, needsReviewer: false };
  const known = knownTo(user.id, await openReports());
  return { mayReview, waiting: known.waiting.length, needsReviewer: known.nobodyFor.length > 0 };
}

const CURSOR = /^(\d{1,15})\.([0-9a-f-]{36})$/;
export async function listReports(user: BuddyUser, query: unknown): Promise<BuddyReportList> {
  const { state, cursor, limit } = buddyReportsQuery.parse(query);
  const reviewer = await reviewerOf(user);
  const [column, order] = state === "OPEN" ? (["createdAt", "asc"] as const) : (["decidedAt", "desc"] as const);
  const at = CURSOR.exec(cursor ?? "");
  const beyond = order === "asc" ? "gt" : "lt";
  const after: Prisma.BuddyReportWhereInput = at ? { OR: [{ [column]: { [beyond]: new Date(Number(at[1])) } }, { [column]: new Date(Number(at[1])), id: { [beyond]: at[2] } }] } : {};
  const rows = await prisma.buddyReport.findMany({ where: { state, AND: [await noConflict(user.id), after] }, orderBy: [{ [column]: order }, { id: order }], take: limit + 1, select: REPORT });
  const page = rows.slice(0, limit);
  const last = page.at(-1);
  return { reports: page.map((row) => itemOf(row, reportCipher(reviewer, row))), cursor: rows.length > limit && last ? `${last[column]!.getTime()}.${last.id}` : null };
}

/** The report, unless it concerns this person. */
export async function findReport(db: Prisma.TransactionClient, reviewer: Pick<Reviewer, "id">, id: string): Promise<ReportRow> {
  const row = await db.buddyReport.findFirst({ where: { id, ...(await noConflict(reviewer.id, db)) }, select: REPORT });
  if (!row) throw reportNotFound();
  return row;
}

type CopyRow = Prisma.BuddyReportCopyGetPayload<{ select: typeof COPY }>;
const COPY = { n: true, seq: true, senderId: true, sentAt: true, editedAt: true, bodyEnc: true } as const satisfies Prisma.BuddyReportCopySelect;

/** Others than the author are numbered and not named: one of them can be the reporter. In a chat of two the other one always is, so there a mention does not
 *  name them either. */
function viewCopies(report: ReportRow, cipher: ReportCipher, rows: readonly CopyRow[]): { n: number; copy: BuddyReportCopy }[] {
  const others = [...new Set([...rows].sort((a, b) => a.seq - b.seq).map((row) => row.senderId ?? "").filter((id) => id !== report.authorId))];
  return rows.map((row) => {
    const html = cipher.open(row.bodyEnc, copyItem(row.n));
    const copy: BuddyReportCopy = {
      seq: row.seq,
      from: row.senderId === report.authorId ? "AUTHOR" : others.indexOf(row.senderId ?? "") + 1,
      sentAt: row.sentAt.toISOString(),
      editedAt: row.editedAt?.toISOString() ?? null,
      html: html !== null && report.chatKind === "DIRECT" ? withOthersUnnamed(html, [report.authorId, BUDDY_EVERYONE]) : html
    };
    return { n: row.n, copy };
  });
}

/** Of a private report. Nobody is named by it but the author. `proof` counts only when the sealed text and the columns of both rows say the same. */
function viewPrivateCopies(report: ReportRow, cipher: ReportCipher, rows: readonly CopyRow[]): { n: number; copy: BuddyReportCopy }[] {
  const untouched = readDetails(cipher.open(report.detailsEnc, DETAILS)).authorId === report.authorId;
  return rows.map((row) => {
    const held = readPrivateCopy(cipher.open(row.bodyEnc, copyItem(row.n)));
    const byAuthor = held?.byAuthor ?? row.senderId === report.authorId;
    const proven = untouched && held?.proof === "PROVEN" && byAuthor === (row.senderId === report.authorId) && (row.n !== 0 || report.proof === "PROVEN");
    const unproven = held?.proof === "NO_TRACE" ? "NO_TRACE" : "NOT_PROVEN";
    // Its place among the ones that were sent in, not its number in the chat.
    return { n: row.n, copy: { seq: rows.length - row.n, from: byAuthor ? "AUTHOR" : 1, sentAt: row.sentAt.toISOString(), editedAt: null, html: null, text: held?.text ?? null, ...(held ? { proof: proven ? "PROVEN" : unproven } : {}) } };
  });
}

async function stateNow(report: ReportRow): Promise<BuddyReportView["now"]> {
  // It is only on the devices of the two people. "Gone" would be a guess.
  if (report.chatKind === "PRIVATE") return null;
  const row = await prisma.buddyMessage.findUnique({ where: { chatId_seq: { chatId: report.chatId, seq: report.seq } }, select: { deletedAt: true, editedAt: true } });
  if (!row || row.deletedAt !== null) return "GONE";
  return row.editedAt !== null && row.editedAt > report.createdAt ? "EDITED" : "THERE";
}

export async function viewReport(reviewer: Reviewer, id: string): Promise<BuddyReportView> {
  const report = await findReport(prisma, reviewer, id);
  const cipher = reportCipher(reviewer, report);
  const [copies, files, events, more, now, hrKinds] = await Promise.all([
    prisma.buddyReportCopy.findMany({ where: { reportId: id }, orderBy: { seq: "asc" }, select: COPY }),
    viewReportFiles(cipher, id),
    prisma.buddyReportEvent.findMany({ where: { reportId: id, what: { in: [...LOGGED] } }, orderBy: { id: "desc" }, take: EVENTS_SHOWN, select: { what: true, byId: true, at: true, noteEnc: true } }),
    prisma.buddyReport.findUniqueOrThrow({ where: { id }, select: { noteEnc: true } }),
    stateNow(report),
    report.state === "OPEN" ? hrKindsFor(reviewer) : []
  ]);
  const people = new Map((await namePeople(reviewer.orgId, [report.authorId, ...events.map((e) => e.byId)])).map((p) => [p.id, p]));
  const isPrivate = report.chatKind === "PRIVATE";
  const seen = isPrivate ? viewPrivateCopies(report, cipher, copies).sort((a, b) => b.n - a.n) : viewCopies(report, cipher, copies);
  const copyOf = (n: number): BuddyReportCopy | null => seen.find((c) => c.n === n)?.copy ?? null;
  return {
    ...itemOf(report, cipher),
    note: cipher.open(more.noteEnc, NOTE),
    author: people.get(report.authorId)!,
    chatName: readDetails(cipher.open(report.detailsEnc, DETAILS)).chatName,
    proof: isPrivate ? (copyOf(0)!.proof ?? "NOT_PROVEN") : null,
    message: { ...copyOf(0)!, ...(files.length > 0 ? { files } : {}) },
    earlier: seen.filter((c) => isEarlier(c.n)).map((c) => c.copy),
    asRemoved: copyOf(AS_REMOVED),
    now,
    hrKinds,
    events: events.map((e): BuddyReportEvent => ({ what: e.what as BuddyReportEvent["what"], at: e.at.toISOString(), by: people.get(e.byId)!, note: cipher.open(e.noteEnc, eventItem(e.what, e.at)) }))
  };
}

export async function note(db: Prisma.TransactionClient, reviewer: Pick<Reviewer, "id">, report: ReportRow, cipher: ReportCipher, what: BuddyReportEvent["what"], text: string | null): Promise<void> {
  const at = new Date();
  await db.buddyReportEvent.create({ data: { reportId: report.id, what, byId: reviewer.id, at, noteEnc: text === null ? null : cipher.seal(text, eventItem(what, at)) }, select: { id: true } });
}

export async function openReport(user: BuddyUser, id: string): Promise<BuddyReportView> {
  const reviewer = await reviewerOf(user);
  const report = await findReport(prisma, reviewer, id);
  await note(prisma, reviewer, report, reportCipher(reviewer, report), "OPENED", null);
  return viewReport(reviewer, id);
}

export async function askForReporter(user: BuddyUser, id: string, input: unknown): Promise<BuddyReporterName> {
  const { why } = buddyReporterSchema.parse(input);
  const reviewer = await reviewerOf(user);
  const report = await findReport(prisma, reviewer, id);
  await note(prisma, reviewer, report, reportCipher(reviewer, report), "NAME_ASKED", cleanLine(why, true));
  const { reporterId } = await prisma.buddyReport.findUniqueOrThrow({ where: { id }, select: { reporterId: true } });
  return { reporter: reporterId === null ? null : (await namePeople(reviewer.orgId, [reporterId]))[0] };
}
