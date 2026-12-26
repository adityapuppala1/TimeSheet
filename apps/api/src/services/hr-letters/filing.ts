/**
 * An issued letter becomes a document of the person (programme phase 5 D19), right after it was issued and then hourly until it works. The
 * letter's row is claimed in the transaction that adds the document, so two at once file one. A revision is the next version of the same
 * document. LOCKS: the type, the person, the letter (D3).
 */
import { hrStaffLetterKinds, type HrStaffLetterKind } from "@timesheet/shared";
import type { Prisma } from "@prisma/client";
import { prisma } from "../../config/prisma.js";
import { errorCodeOf } from "../../utils/error-code.js";
import { auditTx } from "../audit.service.js";
import { hrChecklistToday } from "../hr-checklists/run-views.js";
import { lockHrDocumentTypeForUpload } from "../hr-documents/document-type.service.js";
import { hrCompanyName } from "../hr-hiring/company.js";
import { addHrFileTx, storeHrFile, type HrStoredFile } from "../hr-joining/file-store.js";
import { tellLetterReady } from "../hr-joining/notices.js";
import { HR_JOINING_BY, lockHrJoiningPerson } from "../hr-joining/shared.js";
import { renderHrOfferLetter } from "../hr-offers/letter-pdf.js";
import { hrOrgTransaction } from "../hr-organisation/org-shared.js";
import { openHrStaffLetter } from "./secrets.js";

type Tx = Prisma.TransactionClient;
const BATCH = 50;
export const HR_LETTER_WORDS: Record<HrStaffLetterKind, string> = { APPOINTMENT: "Appointment letter", CONFIRMATION: "Confirmation letter", RELIEVING: "Relieving letter", EXPERIENCE: "Experience letter" };
export const hrLetterTypeCode = (kind: string) => `ISSUED_${kind}`;
const UNFILED = { status: "ISSUED", documentId: null, erasedAt: null } satisfies Prisma.HrLetterWhereInput;

/** null: a stored letter that was erased. */
export async function hrLetterPdf(letter: { id: string; code: string; kind: string }): Promise<Buffer | null> {
  const stored = await openHrStaffLetter(letter.id);
  if (!stored?.letter.parts) return null;
  const kind = hrStaffLetterKinds.find((k) => k === letter.kind) ?? "APPOINTMENT";
  return renderHrOfferLetter({ company: await hrCompanyName(), code: letter.code, parts: stored.letter.parts, pay: stored.pay, what: HR_LETTER_WORDS[kind] });
}

/** The document of the version before this one, if it is still there. */
async function previousDocument(tx: Tx, letter: { code: string; version: number }) {
  const before = await tx.hrLetter.findFirst({ where: { code: letter.code, version: { lt: letter.version }, documentId: { not: null } }, orderBy: { version: "desc" }, select: { documentId: true } });
  if (!before?.documentId) return null;
  return tx.hrDocument.findFirst({ where: { id: before.documentId, isCurrent: true, deletedAt: null, purgedAt: null }, select: { id: true, versionGroupId: true } });
}

async function attach(file: HrStoredFile, letter: { id: string; code: string; version: number; kind: string; preJoinerId: string | null; userId: string | null; issuedById: string }, typeId: string, bytes: number): Promise<{ userId: string | null } | null> {
  return hrOrgTransaction(async (tx) => {
    await lockHrDocumentTypeForUpload(tx, typeId);
    // By the joiner while they are one: a conversion meanwhile names the employee.
    const person = letter.preJoinerId === null ? await lockHrJoiningPerson(tx, "people", letter.userId!) : await lockHrJoiningPerson(tx, "joiners", letter.preJoinerId);
    await tx.$queryRaw`SELECT id FROM \`HrLetter\` WHERE id = ${letter.id} FOR UPDATE`;
    const { count } = await tx.hrLetter.updateMany({ where: { id: letter.id, ...UNFILED }, data: { documentId: file.documentId, filedAt: new Date() } });
    if (count === 0) return null;
    await addHrFileTx(tx, file, {
      owner: person.userId === null ? { preJoinerId: person.preJoinerId! } : { userId: person.userId },
      typeId,
      fileName: `${HR_LETTER_WORDS[letter.kind as HrStaffLetterKind].toLowerCase().replaceAll(" ", "-")}-${letter.code.toLowerCase()}-${hrChecklistToday()}.pdf`,
      mime: "application/pdf",
      uploadedBytes: bytes,
      status: "NOT_REQUIRED",
      uploadedById: letter.issuedById,
      replaces: await previousDocument(tx, letter)
    });
    await auditTx(tx, undefined, "hr.letter_filed", "HrLetter", letter.id, { letterId: letter.id, code: letter.code, documentId: file.documentId }, HR_JOINING_BY);
    return { userId: person.userId };
  });
}

/** Never throws: true once the letter is filed by this call. */
export async function fileHrLetter(id: string): Promise<boolean> {
  try {
    await prisma.hrLetter.updateMany({ where: { id, ...UNFILED }, data: { filingTriedAt: new Date() } });
    const letter = await prisma.hrLetter.findFirst({ where: { id, ...UNFILED }, select: { id: true, code: true, version: true, kind: true, preJoinerId: true, userId: true, issuedById: true } });
    if (!letter?.issuedById) return false;
    const type = await prisma.hrDocumentType.findFirst({ where: { code: hrLetterTypeCode(letter.kind) }, select: { id: true } });
    const pdf = type && (await hrLetterPdf(letter));
    if (!type || !pdf) return false;
    const { issuedById } = letter;
    const filed = await storeHrFile(pdf, (file) => attach(file, { ...letter, issuedById }, type.id, pdf.length));
    if (filed?.userId) await tellLetterReady(filed.userId);
    return filed !== null;
  } catch (error) {
    console.error(`[hr-letters] letter ${id} could not be filed yet: ${errorCodeOf(error)}`);
    return false;
  }
}

/** The hourly run's: those never tried, then by their last try, so letters that keep failing hold up no other. */
export async function fileWaitingHrStaffLetters(): Promise<number> {
  const waiting = await prisma.hrLetter.findMany({ where: UNFILED, orderBy: [{ filingTriedAt: "asc" }, { issuedAt: "asc" }, { id: "asc" }], take: BATCH, select: { id: true } });
  let filed = 0;
  for (const { id } of waiting) if (await fileHrLetter(id)) filed += 1;
  return filed;
}
