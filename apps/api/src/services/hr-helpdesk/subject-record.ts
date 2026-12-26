/**
 * What the anonymiser and Download my data do with somebody's HR cases (programme phase 7 D32). Only ordinary cases: private reports
 * are not read here, keep their own clock, and every export says the same fixed sentence about them.
 */
import type { Prisma } from "@prisma/client";
import { HR_CASE_PRIORITY_LABELS, HR_CASE_STATUS_LABELS, type HrCasePriority, type HrCaseStatus, type HrExportEdition } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { forEachInOrder } from "../../utils/in-order.js";
import type { HrViewer } from "../hr-approval-requests/views.js";
import { loadHrOrgPeople } from "../hr-organisation/org-shared.js";
import { openHrText } from "../hr-support/seal.js";
import { deskCasesWhere } from "./access.js";
import { readCaseEvents, readCaseFiles } from "./case-records.js";
import { getHrHelpdeskSettings, hrCaseCategoryNamed } from "./settings.js";

type Tx = Prisma.TransactionClient;

/** Requests about them that still hold text. */
export const caseEraseItems = async (db: Tx, userId: string): Promise<string[]> => (await db.hrCase.findMany({ where: { personId: userId, erasedAt: null }, select: { id: true } })).map((c) => c.id);

/** Subject, text, names, rating comment and files go. Dates, category, priority and the rating stay, for the numbers. */
export async function eraseCasesTx(tx: Tx, ids: readonly string[], erasedText: string, now: Date): Promise<void> {
  const caseId = { in: [...ids] };
  await tx.hrCase.updateMany({ where: { id: caseId }, data: { subject: erasedText, detailsEnc: null, ratingCommentEnc: null, erasedAt: now, version: { increment: 1 } } });
  await tx.hrCaseEvent.updateMany({ where: { caseId }, data: { textEnc: null, fromText: null, toText: null } });
  // Without its key a file cannot be read again. The daily sweep removes the bytes.
  await tx.hrCaseFile.updateMany({ where: { caseId, shreddedAt: null }, data: { nameEnc: null, sha256: null, dataKeyEnc: null, shreddedAt: now } });
}

export const CASE_EXPORT_KEYS = ["code", "subject", "category", "priority", "status", "sentOn", "raisedBy", "resolvedOn", "closedOn", "details", "messages", "files", "rating", "ratingComment"] as const;
type CaseExportRow = Record<(typeof CASE_EXPORT_KEYS)[number], string | number | null>;

export const CASE_EXPORT_HR_NOTE = "Only the requests this reader works on are listed.";

const day = (at: Date | null) => at?.toISOString().slice(0, 10) ?? null;

/**
 * Their HR help requests, as the reader of the file could open them now: everything of their own, or, in HR's edition, what the reader
 * works on. Internal notes are in neither edition: they are colleagues' working notes, and the person never learns that there are any.
 */
export async function casesForExport(edition: HrExportEdition, reader: HrViewer, userId: string): Promise<{ rows: CaseExportRow[]; note: string | null }> {
  const settings = await getHrHelpdeskSettings();
  const own: Prisma.HrCaseWhereInput = { personId: userId, erasedAt: null };
  const where = edition === "self" ? own : { AND: [own, deskCasesWhere(reader, settings)] };
  const cases = await prisma.hrCase.findMany({ where, orderBy: { createdAt: "asc" } });
  const rows: CaseExportRow[] = [];
  await forEachInOrder(cases, async (c) => {
    const [sealed, events, files] = await Promise.all([
      prisma.hrCase.findUniqueOrThrow({ where: { id: c.id }, select: { detailsEnc: true, ratingCommentEnc: true } }),
      readCaseEvents(prisma, c.id),
      readCaseFiles(prisma, c.id)
    ]);
    const shown = events.filter((e) => e.kind !== "NOTE" && e.text !== null);
    const shownIds = new Set<string | null>([null, ...shown.map((e) => e.id)]);
    const people = await loadHrOrgPeople(prisma, [c.raisedById]);
    // The person's copy names nobody else (D12 of phase 6).
    const sayer = (byId: string | null) => (byId === c.personId ? "Employee" : "HR");
    rows.push({
      code: c.code,
      subject: c.subject,
      category: hrCaseCategoryNamed(settings, c.categoryId).name,
      priority: HR_CASE_PRIORITY_LABELS[c.priority as HrCasePriority],
      status: HR_CASE_STATUS_LABELS[c.status as HrCaseStatus],
      sentOn: day(c.createdAt),
      raisedBy: c.raisedById === c.personId ? "Employee" : (edition === "hr" && people.get(c.raisedById)?.name) || "HR",
      resolvedOn: day(c.resolvedAt),
      closedOn: day(c.closedAt),
      details: openHrText("HrCase", c.id, "details", sealed.detailsEnc),
      messages: shown.map((e) => `${day(e.at)}, ${sayer(e.byId)}: ${e.text}`).join("\n") || null,
      files: files.filter((f) => shownIds.has(f.eventId)).map((f) => f.name).join("; ") || null,
      rating: c.rating,
      ratingComment: openHrText("HrCase", c.id, "ratingComment", sealed.ratingCommentEnc)
    });
  });
  return { rows, note: edition === "hr" ? CASE_EXPORT_HR_NOTE : null };
}
