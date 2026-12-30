/**
 * Files of HR cases, private reports and expense claims (programme phase 7 D4): checked by content, scanned, images re-encoded, then
 * sealed in the HR document store under their own AAD entity and inside its quota. Names no table: the caller writes the row.
 *
 * STORING: holdHrSupportFiles (reserves the bytes, writes the sealed files), then attachTx in the caller's transaction, then settle().
 * Every other way out is discard(). A reservation never says who uploaded.
 */
import type { Prisma } from "@prisma/client";
import { createHash, randomUUID } from "node:crypto";
import { AppError } from "../../middleware/error.js";
import { errorCodeOf } from "../../utils/error-code.js";
import { forEachInOrder } from "../../utils/in-order.js";
import { checkHrUpload, normaliseHrUpload } from "../hr-documents/document-file.js";
import { assertHrStorageRoom, consumeHrStorageReservation, holdWorkspaceStorageForHr, releaseHrStorageReservation, reserveHrStorage } from "../hr-documents/document-quota.js";
import { readHrDocumentFile, removeHrDocumentFile, writeHrDocumentFile, type HrFileEntity, type SealedHrFile } from "../hr-documents/document-store.js";
import { getHrmsStatus } from "../hrms-settings.service.js";
import type { StorageHold } from "../storage-quota.service.js";
import { assertUploadIsClean } from "../virus-scan.service.js";
import { openHrText } from "./seal.js";

type Tx = Prisma.TransactionClient;

export interface HrSupportUpload {
  buffer: Buffer;
  originalName: string;
}
export interface HeldHrSupportFile extends SealedHrFile {
  id: string;
  /** As uploaded, one line. The caller seals it. */
  name: string;
  mime: string;
  /** Of the bytes as they were uploaded: an image is stored re-encoded. */
  sourceSha256: string;
}
export interface HeldHrSupportFiles {
  files: HeldHrSupportFile[];
  /** Before the caller's rows, in the same transaction: the quota once more, and the reservations go. */
  attachTx: (tx: Tx) => Promise<void>;
  /** After the commit. Never throws. */
  settle: () => Promise<void>;
  /** When nothing was attached. Never throws. */
  discard: () => Promise<void>;
}

/** Never the uploader's file name: the scanner's refusals quote it. */
const SCAN_LABEL = "This file";
const NAME_MAX = 150;
const LOG = "[hr-support]";

export const hrSupportFileInvalid = (message: string) => new AppError(422, message, { code: "HR_SUPPORT_FILE_INVALID" });
export const hrSupportFileTooLarge = () => new AppError(413, "Files can be at most 10 MB each and 25 MB together.", { code: "HR_SUPPORT_FILE_TOO_LARGE" });

/** The last part of the path, without control and direction characters, so a name cannot pretend to be another. */
export function hrSupportFileName(original: string): string {
  const base = original.split(/[\\/]/).pop() ?? "";
  const name = base.normalize("NFKC").replaceAll(/[\p{C}\u2028\u2029]+/gu, "").trim();
  if (name.length <= NAME_MAX) return name === "" ? "file" : name;
  const dot = name.lastIndexOf(".");
  const extension = dot > 0 ? name.slice(dot).slice(0, 10) : "";
  return name.slice(0, NAME_MAX - extension.length) + extension;
}

/** The document checks answer with document codes; here they are the support ones. The words are the same. */
async function asSupportFile<T>(work: () => T | Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (!(error instanceof AppError) || !error.code?.startsWith("HR_DOCUMENT_")) throw error;
    if (error.statusCode === 413) throw hrSupportFileTooLarge();
    throw error.statusCode === 422 ? hrSupportFileInvalid(error.message) : error;
  }
}

/** By content, scanned, images re-encoded: what is stored, or read once and forgotten. */
export async function checkHrSupportFile({ buffer, originalName }: HrSupportUpload): Promise<{ name: string; mime: string; bytes: Buffer; sourceSha256: string }> {
  return asSupportFile(async () => {
    const { mime } = checkHrUpload(buffer, originalName);
    await assertUploadIsClean(buffer, SCAN_LABEL);
    return { name: hrSupportFileName(originalName), mime, bytes: await normaliseHrUpload(buffer, mime), sourceSha256: createHash("sha256").update(buffer).digest("hex") };
  });
}

/** Checks the files, reserves their bytes and writes them, sealed. Nothing points at them until the caller's transaction commits. */
export async function holdHrSupportFiles(uploads: readonly HrSupportUpload[], entity: HrFileEntity): Promise<HeldHrSupportFiles> {
  const files: HeldHrSupportFile[] = [];
  const holds: Array<{ id: string; workspace: StorageHold }> = [];
  const discard = async () => {
    await forEachInOrder(files, async (f) => {
      await removeHrDocumentFile(f.storageKey, f.id).catch((error: unknown) => console.error(`${LOG} a file of a failed upload was not removed: ${errorCodeOf(error)}`));
    });
    await forEachInOrder(holds, async (h) => {
      await releaseHrStorageReservation(h.id);
      await h.workspace.release();
    });
  };
  // Every file is checked before the first one is stored.
  const ready: Array<Awaited<ReturnType<typeof checkHrSupportFile>>> = [];
  await forEachInOrder(uploads, async (u) => {
    ready.push(await checkHrSupportFile(u));
  });
  const { documentStorageMb: quotaMb } = uploads.length > 0 ? await getHrmsStatus() : { documentStorageMb: 0 };
  try {
    await forEachInOrder(ready, async ({ name, mime, bytes, sourceSha256 }) => {
      const id = randomUUID();
      await reserveHrStorage({ documentId: id, quotaMb, bytes: bytes.length, selfUploaderId: null });
      holds.push({ id, workspace: await holdWorkspaceStorageForHr(id, bytes.length) });
      files.push({ ...(await writeHrDocumentFile(id, bytes, entity)), id, name, mime, sourceSha256 });
    });
  } catch (error) {
    await discard();
    throw error;
  }
  return {
    files,
    attachTx: async (tx) => {
      if (files.length === 0) return;
      await assertHrStorageRoom(tx, quotaMb, files.reduce((sum, f) => sum + f.sizeBytes, 0), null);
      await forEachInOrder(files, (f) => consumeHrStorageReservation(tx, f.id));
    },
    settle: async () => {
      await forEachInOrder(holds, async (h) => {
        await h.workspace.settle(files.find((f) => f.id === h.id)?.sizeBytes ?? 0);
      });
    },
    discard
  };
}

/** Stores files around a transaction: kept when it commits, gone when it does not. */
export async function withHrSupportFiles<T>(uploads: readonly HrSupportUpload[], entity: HrFileEntity, work: (held: HeldHrSupportFiles) => Promise<T>): Promise<T> {
  const held = await holdHrSupportFiles(uploads, entity);
  let answer: T;
  try {
    answer = await work(held);
  } catch (error) {
    await held.discard();
    throw error;
  }
  await held.settle();
  return answer;
}

export interface StoredHrSupportFile {
  id: string;
  nameEnc: string | null;
  mime: string;
  sha256: string | null;
  storageKey: string | null;
  dataKeyEnc: string | null;
}
/** What readHrSupportFile needs: the sealed columns are left out of every read that does not name them. */
export const STORED_HR_SUPPORT_FILE = { id: true, nameEnc: true, mime: true, sha256: true, storageKey: true, dataKeyEnc: true } as const;

/** The bytes of a stored file, or null when it was shredded. The caller has checked who asks, and written it down. */
export async function readHrSupportFile({ id, nameEnc, mime, sha256, storageKey, dataKeyEnc }: StoredHrSupportFile, entity: "HrCaseFile" | "HrReceiptFile" | "HrTrainingCertificate" | "HrServiceFile" | "HrBenefitFile" | "HrSalaryProof"): Promise<{ bytes: Buffer; mime: string; name: string } | null> {
  if (storageKey === null || dataKeyEnc === null || sha256 === null) return null;
  return { bytes: await readHrDocumentFile({ id, storageKey, dataKeyEnc, sha256 }, entity), mime, name: openHrText(entity, id, "name", nameEnc) ?? "file" };
}

export interface ShreddedHrFile {
  id: string;
  storageKey: string | null;
}
const SWEEP_BATCH = 100;

/** Removes the bytes of shredded files, page by page. They are unreadable already, so a failure waits for the next run. */
export async function removeShreddedHrSupportFiles(page: (afterId: string, take: number) => Promise<ShreddedHrFile[]>, forget: (id: string) => Promise<unknown>): Promise<number> {
  let removed = 0;
  let afterId = "";
  for (;;) {
    const rows = await page(afterId, SWEEP_BATCH);
    await forEachInOrder(rows, async (row) => {
      try {
        await removeHrDocumentFile(row.storageKey ?? "", row.id);
        await forget(row.id);
        removed += 1;
      } catch (error) {
        console.error(`${LOG} a shredded file was not removed: ${errorCodeOf(error)}`);
      }
    });
    if (rows.length < SWEEP_BATCH) return removed;
    afterId = rows[rows.length - 1].id;
  }
}
