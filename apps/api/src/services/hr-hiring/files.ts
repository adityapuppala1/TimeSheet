/**
 * Résumés (programme phase 3 D9): checked by content, scanned, then encrypted in the HR document store under their own AAD entity
 * and inside the same storage quota. One current file per application: a new one shreds the old, whose bytes go right after the
 * commit or with the daily sweep.
 *
 * STORING: checkHrResume, holdHrResume (reserves the bytes, writes the sealed file), then attachHrResumeTx in the caller's
 * transaction, then settle(). Every other way out is discard(). The order is the one of hr-documents/document.service.ts.
 */
import type { Prisma } from "@prisma/client";
import { randomUUID } from "node:crypto";
import { promisify } from "node:util";
import { inflateRaw } from "node:zlib";
import { HR_RESUME_MAX_BYTES, type HrResumeBatchReason } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { AppError } from "../../middleware/error.js";
import { errorCodeOf } from "../../utils/error-code.js";
import { HR_CANDIDATE_FILE_ENTITY, readHrDocumentFile, removeHrDocumentFile, writeHrDocumentFile, type SealedHrFile } from "../hr-documents/document-store.js";
import { assertHrStorageRoom, consumeHrStorageReservation, holdWorkspaceStorageForHr, releaseHrStorageReservation, reserveHrStorage } from "../hr-documents/document-quota.js";
import { getHrmsStatus } from "../hrms-settings.service.js";
import { docxZipProblem } from "../requirements-doc-import.service.js";
import { assertUploadIsClean } from "../virus-scan.service.js";

type Tx = Prisma.TransactionClient;

export const HR_RESUME_PDF = "application/pdf";
export const HR_RESUME_DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
/** Never the uploader's file name: the scanner's refusals quote it. */
const SCAN_LABEL = "Résumé";
const SWEEP_BATCH = 100;

/** Why a file is not kept, for the bulk upload's list (hr-hiring/bulk/). */
export class HrResumeRefusal extends AppError {
  constructor(status: number, message: string, code: string, public readonly reason: HrResumeBatchReason) {
    super(status, message, { code });
  }
}
const invalid = (message: string, reason: HrResumeBatchReason) => new HrResumeRefusal(422, message, "HR_RESUME_INVALID", reason);
const wrongType = () => invalid("Upload a PDF or a Word file (.docx).", "WRONG_TYPE");
const hasMacros = () => invalid("This Word file contains macros. Save it as a PDF or as a plain .docx file, then upload that.", "UNSAFE");
const damaged = () => invalid("This Word file is damaged. Save it again, or upload a PDF.", "DAMAGED");
export const hrResumeTooLarge = () => new HrResumeRefusal(413, "A résumé can be at most 5 MB.", "HR_RESUME_TOO_LARGE", "TOO_LARGE");

/* ---------- Checking ---------- */

const extensionOf = (name: string) => /\.([a-z0-9]{1,8})$/i.exec(name.trim())?.[1].toLowerCase() ?? "";
const inflate = promisify<Buffer, { maxOutputLength: number }, Buffer>(inflateRaw);
const CONTENT_TYPES_MAX = 1024 * 1024;
const LOCAL_HEADER = 0x04034b50;
const ACTIVE_PART = /vbaproject|vbadata|activex|macrosheet|oleobject/i;
const ACTIVE_CONTENT = /macroenabled|vbaproject|activex|oleobject/i;

interface ZipEntry {
  name: string;
  method: number;
  compressed: number;
  localAt: number;
}

/** The archive's entries. Only after docxZipProblem has found its directory well formed. */
function zipEntries(buf: Buffer): ZipEntry[] {
  let eocd = buf.length - 22;
  while (buf.readUInt32LE(eocd) !== 0x06054b50) eocd -= 1;
  let at = buf.readUInt32LE(eocd + 16);
  return Array.from({ length: buf.readUInt16LE(eocd + 10) }, () => {
    const nameLength = buf.readUInt16LE(at + 28);
    const entry = { name: buf.toString("utf8", at + 46, at + 46 + nameLength), method: buf.readUInt16LE(at + 10), compressed: buf.readUInt32LE(at + 20), localAt: buf.readUInt32LE(at + 42) };
    at += 46 + nameLength + buf.readUInt16LE(at + 30) + buf.readUInt16LE(at + 32);
    return entry;
  });
}

async function entryText(buf: Buffer, entry: ZipEntry): Promise<string> {
  if (entry.localAt + 30 > buf.length || buf.readUInt32LE(entry.localAt) !== LOCAL_HEADER) throw damaged();
  const from = entry.localAt + 30 + buf.readUInt16LE(entry.localAt + 26) + buf.readUInt16LE(entry.localAt + 28);
  const bytes = buf.subarray(from, from + entry.compressed);
  if (entry.method === 0) return bytes.toString("utf8", 0, CONTENT_TYPES_MAX);
  try {
    return (await inflate(bytes, { maxOutputLength: CONTENT_TYPES_MAX })).toString("utf8");
  } catch {
    throw damaged();
  }
}

/** A Word document without macros, ActiveX or embedded objects: by part name, and by the content types, which cannot be renamed away. */
async function assertPlainDocx(buffer: Buffer): Promise<void> {
  if (docxZipProblem(buffer) !== null) throw damaged();
  const entries = zipEntries(buffer);
  if (!entries.some((e) => e.name === "word/document.xml")) throw wrongType();
  if (entries.some((e) => ACTIVE_PART.test(e.name))) throw hasMacros();
  const types = entries.filter((e) => e.name.toLowerCase() === "[content_types].xml");
  if (types.length !== 1) throw damaged();
  if (ACTIVE_CONTENT.test(await entryText(buffer, types[0]))) throw hasMacros();
}

/** Size, type by content (the extension must agree), no macros. Without the virus scan. */
export async function checkHrResumeFormat(buffer: Buffer, originalName: string): Promise<{ mime: string }> {
  if (buffer.length === 0) throw invalid("This file is empty. Choose another one.", "EMPTY");
  if (buffer.length > HR_RESUME_MAX_BYTES) throw hrResumeTooLarge();
  const isPdf = buffer.subarray(0, 5).toString("latin1") === "%PDF-";
  const isZip = buffer.length > 22 && buffer.readUInt32LE(0) === LOCAL_HEADER;
  if (!isPdf && !isZip) throw wrongType();
  if (extensionOf(originalName) !== (isPdf ? "pdf" : "docx")) throw wrongType();
  if (isZip) await assertPlainDocx(buffer);
  return { mime: isPdf ? HR_RESUME_PDF : HR_RESUME_DOCX };
}

/** The checks before anything is read or stored: the format, then the virus scan. */
export async function checkHrResume(buffer: Buffer, originalName: string): Promise<{ mime: string }> {
  const checked = await checkHrResumeFormat(buffer, originalName);
  await assertUploadIsClean(buffer, SCAN_LABEL);
  return checked;
}

/* ---------- Storing ---------- */

export interface HeldHrResume {
  id: string;
  mime: string;
  storageMb: number;
  sealed: SealedHrFile;
  /** After the commit that attached it. Never throws. */
  settle: () => Promise<void>;
  /** When it was not attached: the file and the reservations go. Never throws. */
  discard: () => Promise<void>;
}

/** A résumé already kept (bulk/): `takeOver` makes it the application's, in the transaction that creates that. */
export interface KeptHrResume {
  takeOver: (tx: Tx, applicationId: string) => Promise<void>;
}

/** Checks the file, reserves its bytes and writes it, sealed. Nothing points at it until attachHrResumeTx commits. */
export async function holdHrResume(resume: { buffer: Buffer; originalName: string }, id: string = randomUUID()): Promise<HeldHrResume> {
  const { mime } = await checkHrResume(resume.buffer, resume.originalName);
  const { documentStorageMb: storageMb } = await getHrmsStatus();
  await reserveHrStorage({ documentId: id, quotaMb: storageMb, bytes: resume.buffer.length, selfUploaderId: null });
  const workspace = await holdWorkspaceStorageForHr(id, resume.buffer.length);
  const release = async () => {
    await releaseHrStorageReservation(id);
    await workspace.release();
  };
  let sealed: SealedHrFile;
  try {
    sealed = await writeHrDocumentFile(id, resume.buffer, HR_CANDIDATE_FILE_ENTITY);
  } catch (error) {
    await release();
    throw error;
  }
  return {
    id,
    mime,
    storageMb,
    sealed,
    settle: async () => {
      await workspace.settle(sealed.sizeBytes);
    },
    discard: async () => {
      await removeHrDocumentFile(sealed.storageKey, id).catch((error: unknown) => console.error(`[hr-hiring] could not remove the file of a failed upload ${id}: ${errorCodeOf(error)}`));
      await release();
    }
  };
}

/** Makes a résumé unreadable for good: its data key goes with this commit. The bytes follow (removeShreddedHrResumes). */
export async function shredHrResumesTx(tx: Tx, applicationIds: readonly string[], now: Date): Promise<number> {
  const { count } = await tx.hrCandidateFile.updateMany({
    where: { applicationId: { in: [...applicationIds] }, shreddedAt: null },
    data: { currentKey: null, dataKeyEnc: null, sha256: null, shreddedAt: now }
  });
  return count;
}

/** The held file becomes the application's résumé. The application row is locked, or new in this transaction. */
export async function attachHrResumeTx(tx: Tx, held: HeldHrResume, applicationId: string, uploadedById: string | null, now: Date): Promise<void> {
  await shredHrResumesTx(tx, [applicationId], now);
  await keepHrResumeTx(tx, held, { applicationId, currentKey: applicationId }, uploadedById);
}

/** The held file becomes a row. `currentKey` null: no application's résumé, or not yet (bulk/). */
export async function keepHrResumeTx(tx: Tx, held: HeldHrResume, owner: { applicationId: string; currentKey: string | null }, uploadedById: string | null): Promise<void> {
  await assertHrStorageRoom(tx, held.storageMb, held.sealed.sizeBytes, null);
  await consumeHrStorageReservation(tx, held.id);
  const { storageKey, dataKeyEnc, sha256, sizeBytes } = held.sealed;
  await tx.hrCandidateFile.create({ data: { id: held.id, ...owner, mime: held.mime, sizeBytes, sha256, storageKey, dataKeyEnc, uploadedById }, select: { id: true } });
}

/** Removes the bytes of shredded résumés, of these applications or of all. Row-driven and repeatable; one failure is logged by id. */
export async function sweepShreddedHrCandidateFiles(applicationIds?: readonly string[]): Promise<number> {
  let removed = 0;
  let afterId = "";
  for (;;) {
    const rows = await prisma.hrCandidateFile.findMany({
      where: { id: { gt: afterId }, shreddedAt: { not: null }, storageKey: { not: null }, ...(applicationIds ? { applicationId: { in: [...applicationIds] } } : {}) },
      orderBy: { id: "asc" },
      take: SWEEP_BATCH,
      select: { id: true, storageKey: true }
    });
    for (const row of rows) {
      try {
        await removeHrDocumentFile(row.storageKey ?? "", row.id);
        await prisma.hrCandidateFile.updateMany({ where: { id: row.id, shreddedAt: { not: null } }, data: { storageKey: null } });
        removed += 1;
      } catch (error) {
        console.error(`[hr-hiring] could not remove a shredded file ${row.id}: ${errorCodeOf(error)}`);
      }
    }
    if (rows.length < SWEEP_BATCH) return removed;
    afterId = rows[rows.length - 1].id;
  }
}

/** After the commit. The bytes are unreadable already, so a failure waits for the daily sweep. */
export async function removeShreddedHrResumes(applicationIds: readonly string[]): Promise<void> {
  await sweepShreddedHrCandidateFiles(applicationIds).catch((error: unknown) => console.error(`[hr-hiring] removing shredded files failed: ${errorCodeOf(error)}`));
}

/* ---------- Reading ---------- */

const currentRow = (applicationId: string) => prisma.hrCandidateFile.findUnique({ where: { currentKey: applicationId }, select: { id: true, mime: true, storageKey: true, dataKeyEnc: true, sha256: true } });

/** A file by its own id: one that is no application's résumé yet (bulk/). */
export const readHrResumeFile = async (id: string) => openResume(await prisma.hrCandidateFile.findUnique({ where: { id }, select: { id: true, mime: true, storageKey: true, dataKeyEnc: true, sha256: true } }));

async function openResume(row: Awaited<ReturnType<typeof currentRow>>): Promise<{ id: string; buffer: Buffer; mime: string } | null> {
  if (!row?.storageKey || !row.dataKeyEnc || !row.sha256) return null;
  const buffer = await readHrDocumentFile({ id: row.id, storageKey: row.storageKey, dataKeyEnc: row.dataKeyEnc, sha256: row.sha256 }, HR_CANDIDATE_FILE_ENTITY);
  return { id: row.id, buffer, mime: row.mime };
}

/** The current résumé, or null. No access check: the caller has done it. */
export async function readHrApplicationResume(applicationId: string): Promise<{ id: string; buffer: Buffer; mime: string } | null> {
  const row = await currentRow(applicationId);
  try {
    return await openResume(row);
  } catch (error) {
    // Replaced or erased between the row and its bytes: the file went, the application has another one or none.
    const now = await currentRow(applicationId);
    if (now?.id === row?.id) throw error;
    return openResume(now);
  }
}

/** What the file is called when it is shown or downloaded: from the person's name, never the name it was uploaded with. */
export function hrResumeFileName(name: string, mime: string): string {
  const person = name
    .normalize("NFKC")
    .replaceAll(/[^\p{L}\p{M}\p{N}]+/gu, " ")
    .trim()
    .slice(0, 60);
  return `Résumé ${person === "" ? "candidate" : person}.${mime === HR_RESUME_PDF ? "pdf" : "docx"}`;
}
