/**
 * WHAT: the encrypted HR document file store (plan 3a D1, D2, D15; spec C8). The only module that
 * reads or writes the bytes under `<STORAGE_HR_DIR>/<orgId>/<documentId>.bin`. Callers (the document
 * service, the purge sweep) hold the row; this holds the files and the cipher plumbing.
 *
 * FORMAT (D2): each file is encrypted with its own random 32-byte data key (utils/hr-crypto.ts
 * encryptHrFile, AAD `orgId|HrDocument|<id>|file`). The data key is wrapped by the HR key ring
 * (wrapHrDataKey, AAD `orgId|HrDocument|<id>|dataKey`, the HR_CIPHER_COLUMNS entry for
 * HrDocument.dataKeyEnc) and stored on the row, so rotation re-wraps keys and never touches a file,
 * and a purge that nulls the wrapped key makes the file unreadable everywhere, backups included.
 * Download decrypts the WHOLE file in memory: nothing leaves before the GCM tag over every byte is
 * checked, and the plaintext sha256 recorded at upload is checked after that.
 *
 * WHERE: `orgId` comes only from requireTenantContext(), never from input, in every AAD and path.
 * A storage key is generated here from two UUIDs (`<orgId>/<documentId>.bin`); a stored key is
 * only trusted when it equals the key this org and id would generate AND resolves inside the tree.
 * The org directory must be a real directory (never a symlink or junction), and files are opened
 * without following a final symlink where the platform supports it. The org directory is created
 * 0700 and files 0600 (POSIX; Windows has no mode bits, ACLs are the operator's).
 *
 * WRITES (D15): temp file (0600, exclusive create) -> fsync -> hard-link onto `<id>.bin` (fails if
 * the target exists, so nothing is ever overwritten; a filesystem without hard links falls back to an
 * existence check + rename) -> unlink the temp -> fsync the org directory (POSIX, best-effort) so the
 * new name survives a crash. The caller inserts the row AFTER this returns and unlinks the file
 * (removeHrDocumentFile) if the insert fails.
 *
 * READS refuse a file larger than the largest one a write can produce (HR_DOCUMENT_MAX_BYTES plus the
 * cipher overhead) before reading it into memory.
 *
 * D3/D4/C8: the bytes given here are already checked and normalised (document-file.ts) and came from
 * multer memoryStorage, so plaintext never touches disk. Nothing here knows a file name. Log lines
 * carry the document id and errorCodeOf(error) only; errors are fixed texts with stable codes. A raw
 * fs error is never rethrown: its message carries the absolute path ("EACCES: ... open '/app/hr-private/
 * <org>/<id>.bin.tmp-...'"), and the error middleware sends a 500's message to the client.
 */
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";

import { HR_DOCUMENT_MAX_BYTES } from "@timesheet/shared";

import { env } from "../../config/env.js";
import { hrDocumentsDir, isOrgSegment, resolveWithin } from "../../config/storage-paths.js";
import { requireTenantContext } from "../../config/tenant-context.js";
import { AppError } from "../../middleware/error.js";
import { errorCodeOf } from "../../utils/error-code.js";
import { ConditionalWriteUnsupportedError, ObjectTooLargeError, remoteFileStore, type WorkspaceFiles } from "../file-store/file-store.js";
import {
  decryptHrFile,
  encryptHrFile,
  getHrKeyRing,
  HR_FILE_OVERHEAD_BYTES,
  newHrDataKey,
  unwrapHrDataKey,
  wrapHrDataKey,
  type HrAad
} from "../../utils/hr-crypto.js";

export const HR_DOCUMENT_ENTITY = "HrDocument";
/** Programme phase 3 D9: a candidate's resume, in the same tree and format under its own AAD entity. */
export const HR_CANDIDATE_FILE_ENTITY = "HrCandidateFile";
/** Programme phase 7 D4: files on HR cases, on private reports, and receipts. */
export const HR_CASE_FILE_ENTITY = "HrCaseFile";
export const HR_PRIVATE_CASE_FILE_ENTITY = "HrPrivateCaseFile";
export const HR_RECEIPT_FILE_ENTITY = "HrReceiptFile";
/** The certificate of a training. */
export const HR_TRAINING_FILE_ENTITY = "HrTrainingCertificate";
/** A block of a lesson's video, document or package. */
export const HR_LEARNING_FILE_ENTITY = "HrLearningFilePart";
/** The report of a background check, or a signed letter. */
export const HR_SERVICE_FILE_ENTITY = "HrServiceFile";
/** A document of a benefit plan, or somebody's insurance card. */
export const HR_BENEFIT_FILE_ENTITY = "HrBenefitFile";
/** The proof of a tax claim or of an earlier employer. */
export const HR_SALARY_FILE_ENTITY = "HrSalaryProof";
export type HrFileEntity =
  | typeof HR_DOCUMENT_ENTITY
  | typeof HR_CANDIDATE_FILE_ENTITY
  | typeof HR_CASE_FILE_ENTITY
  | typeof HR_PRIVATE_CASE_FILE_ENTITY
  | typeof HR_RECEIPT_FILE_ENTITY
  | typeof HR_TRAINING_FILE_ENTITY
  | typeof HR_LEARNING_FILE_ENTITY
  | typeof HR_SERVICE_FILE_ENTITY
  | typeof HR_BENEFIT_FILE_ENTITY
  | typeof HR_SALARY_FILE_ENTITY;

const FILE_MODE = 0o600;
const DIR_MODE = 0o700;
const SHA256_HEX = /^[0-9a-f]{64}$/;
/** O_NOFOLLOW where the platform has it (POSIX); Windows relies on the org-directory check alone. */
const NO_FOLLOW = fs.constants.O_NOFOLLOW ?? 0;
/** link() errors that mean "this filesystem has no hard links", not "the target exists". */
const NO_HARD_LINKS = new Set(["EPERM", "ENOTSUP", "EOPNOTSUPP", "ENOSYS", "EXDEV", "EACCES"]);
/** The largest file a write can produce; anything bigger on disk is not one of ours. */
const MAX_STORED_BYTES = HR_DOCUMENT_MAX_BYTES + HR_FILE_OVERHEAD_BYTES;

let dirOverride: string | null = null;

/** NODE_ENV=test only (else throws): point the store at a temp directory; null restores hrDocumentsDir(). */
export function setHrDocumentsDirForTests(dir: string | null): void {
  if (env.NODE_ENV !== "test") throw new Error("setHrDocumentsDirForTests is for tests only.");
  dirOverride = dir === null ? null : path.resolve(dir);
}

function storeDir(): string {
  return dirOverride ?? hrDocumentsDir();
}

export function hrDocumentAad(orgId: string, documentId: string, field: "file" | "dataKey", entity: HrFileEntity = HR_DOCUMENT_ENTITY): HrAad {
  return { orgId, entity, id: documentId, field };
}

/** "<orgId>/<documentId>.bin"; throws Error unless both are UUIDs (isOrgSegment shape). */
export function hrDocumentStorageKey(orgId: string, documentId: string): string {
  if (typeof orgId !== "string" || !isOrgSegment(orgId) || typeof documentId !== "string" || !isOrgSegment(documentId)) {
    throw new Error("An HR document storage key needs a UUID org id and a UUID document id.");
  }
  return `${orgId}/${documentId}.bin`;
}

/** A document id for a log line: the id when it is UUID-shaped, else a placeholder (never echo arbitrary input). */
function logId(documentId: string): string {
  return typeof documentId === "string" && isOrgSegment(documentId) ? documentId : "(invalid id)";
}

function storageMismatch(documentId: string, why: string): AppError {
  console.error(`[hr-documents] storage record for document ${logId(documentId)} refused (${why})`);
  return new AppError(500, "This document's storage record is invalid.", { code: "HR_DOCUMENT_STORAGE_MISMATCH" });
}

function corrupt(documentId: string, why: string): AppError {
  console.error(`[hr-documents] integrity check failed for document ${logId(documentId)} (${why})`);
  return new AppError(500, "This document's file failed its integrity check.", { code: "HR_DOCUMENT_CORRUPT" });
}

/** An AppError passes through (503 HR_KEYS_MISSING, HR_DOCUMENT_STORAGE_MISMATCH, ...); anything else is logged by
 *  id + code only and replaced by the fixed 500, because a raw fs error's message carries the absolute path. */
function storageFailure(error: unknown, documentId: string, action: "write" | "remove"): AppError {
  if (error instanceof AppError) return error;
  console.error(`[hr-documents] could not ${action} the file for document ${logId(documentId)}: ${errorCodeOf(error)}`);
  return action === "write"
    ? new AppError(500, "This document's file could not be stored.", { code: "HR_DOCUMENT_WRITE_FAILED" })
    : new AppError(500, "This document's file could not be removed.", { code: "HR_DOCUMENT_REMOVE_FAILED" });
}

function fileMissing(): AppError {
  return new AppError(500, "This document's file is missing from storage. Ask whoever runs the server to restore the HR storage backup.", {
    code: "HR_DOCUMENT_FILE_MISSING"
  });
}

/** The absolute path for a stored row. 500 HR_DOCUMENT_STORAGE_MISMATCH "This document's storage record is invalid." (logged by id)
 *  unless storageKey === hrDocumentStorageKey(current orgId, documentId) AND resolveWithin(hrDocumentsDir(), storageKey) succeeds. */
export function hrDocumentPath(storageKey: string, documentId: string): string {
  const { orgId } = requireTenantContext();
  let expected: string;
  try {
    expected = hrDocumentStorageKey(orgId, documentId);
  } catch {
    throw storageMismatch(documentId, "bad id");
  }
  if (storageKey !== expected) throw storageMismatch(documentId, "key does not match");
  const resolved = resolveWithin(storeDir(), storageKey);
  if (!resolved) throw storageMismatch(documentId, "outside the store");
  return resolved;
}

/** The org directory must be a real directory inside the store, never a symlink or junction out of it. */
async function assertRealDirectory(dir: string, documentId: string): Promise<void> {
  const stat = await fsp.lstat(dir);
  if (stat.isSymbolicLink() || !stat.isDirectory()) throw storageMismatch(documentId, "org directory is not a plain directory");
}

/** mkdir <store>/<orgId> 0700 (tightening a looser existing one on POSIX), then the plain-directory check. */
async function ensureOrgDirectory(orgDir: string, documentId: string): Promise<void> {
  await fsp.mkdir(orgDir, { recursive: true, mode: DIR_MODE });
  await assertRealDirectory(orgDir, documentId);
  if (process.platform === "win32") return;
  const stat = await fsp.stat(orgDir);
  if ((stat.mode & 0o077) !== 0) {
    try {
      await fsp.chmod(orgDir, DIR_MODE);
    } catch (error) {
      // Best-effort like ensureStorageDirectories: a mount that refuses chmod must not stop uploads.
      console.error(`[hr-documents] could not restrict an HR org directory to owner-only: ${errorCodeOf(error)}`);
    }
  }
}

/** Writes `blob` to a fresh temp file beside `target` and moves it into place without ever replacing `target`. */
async function placeFile(target: string, blob: Buffer): Promise<void> {
  const temp = `${target}.tmp-${randomBytes(8).toString("hex")}`;
  try {
    const handle = await fsp.open(temp, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | NO_FOLLOW, FILE_MODE);
    try {
      await handle.writeFile(blob);
      await handle.sync();
    } finally {
      await handle.close();
    }
    try {
      await fsp.link(temp, target); // EEXIST when the target exists: never overwritten
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code ?? "";
      if (!NO_HARD_LINKS.has(code)) throw error;
      // No hard links on this filesystem: check, then rename (ids are fresh UUIDs, so the window is moot).
      if (await exists(target)) throw Object.assign(new Error("An HR document file already exists for this id."), { code: "EEXIST" });
      await fsp.rename(temp, target);
    }
  } finally {
    await fsp.rm(temp, { force: true });
  }
  await syncDirectory(path.dirname(target));
}

/** fsync the directory so the new name is durable (POSIX; Windows cannot open a directory). Best-effort: never throws. */
async function syncDirectory(dir: string): Promise<void> {
  if (process.platform === "win32") return;
  let handle: fsp.FileHandle | undefined;
  try {
    handle = await fsp.open(dir, fs.constants.O_RDONLY);
    await handle.sync();
  } catch (error) {
    console.error(`[hr-documents] could not fsync an HR org directory: ${errorCodeOf(error)}`);
  } finally {
    await handle?.close().catch(() => undefined);
  }
}

async function exists(file: string): Promise<boolean> {
  try {
    await fsp.lstat(file);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

export interface SealedHrFile {
  storageKey: string;
  dataKeyEnc: string;
  sha256: string;
  sizeBytes: number;
}

/** Ring first (503 HR_KEYS_MISSING before anything is written). New DEK; encryptHrFile; wrapHrDataKey; mkdir <dir>/<orgId> 0o700;
 *  write "<id>.bin.tmp-<random>" 0o600, fsync, link onto "<id>.bin" (never overwritten), fsync the directory; zero the DEK.
 *  Any filesystem failure, an existing target included, is 500 HR_DOCUMENT_WRITE_FAILED "This document's file could not be stored." */
export async function writeHrDocumentFile(documentId: string, plaintext: Buffer, entity: HrFileEntity = HR_DOCUMENT_ENTITY): Promise<SealedHrFile> {
  const ring = getHrKeyRing();
  const { orgId } = requireTenantContext();
  const storageKey = hrDocumentStorageKey(orgId, documentId);
  const target = hrDocumentPath(storageKey, documentId);

  const dek = newHrDataKey();
  let blob: Buffer;
  let dataKeyEnc: string;
  try {
    blob = encryptHrFile(plaintext, dek, hrDocumentAad(orgId, documentId, "file", entity));
    dataKeyEnc = wrapHrDataKey(dek, hrDocumentAad(orgId, documentId, "dataKey", entity), ring);
  } finally {
    dek.fill(0);
  }

  try {
    // STORAGE PHASE C: with a remote driver only this ciphertext blob leaves the host, create-only so
    // nothing is ever overwritten. The data key stays wrapped on the row; the key ring never moves.
    const remote = remoteFileStore();
    if (remote) await putSealedBlob(remote, orgId, documentId, blob);
    else {
      await ensureOrgDirectory(path.dirname(target), documentId);
      await placeFile(target, blob);
    }
  } catch (error) {
    throw storageFailure(error, documentId, "write");
  }
  return {
    storageKey,
    dataKeyEnc,
    sha256: createHash("sha256").update(plaintext).digest("hex"),
    sizeBytes: plaintext.length
  };
}

/**
 * Create-only, so an existing object is never replaced. A store that does not implement conditional
 * writes (a 501 from some S3-compatible gateways) gets exactly one retry without the header: the name
 * is this document's own freshly generated UUID, so there is no other document's file to replace.
 * Only HR writes do this; the console's "Test connection" reports such a store (docs/DEPLOYMENT.md).
 */
async function putSealedBlob(remote: WorkspaceFiles, orgId: string, documentId: string, blob: Buffer): Promise<void> {
  const name = `${documentId}.bin`;
  try {
    await remote.put(orgId, "hr", name, blob, { contentType: "application/octet-stream", createOnly: true });
  } catch (error) {
    if (!(error instanceof ConditionalWriteUnsupportedError)) throw error;
    await remote.put(orgId, "hr", name, blob, { contentType: "application/octet-stream" });
  }
}

async function readBlob(file: string, documentId: string): Promise<Buffer> {
  try {
    await assertRealDirectory(path.dirname(file), documentId);
    const handle = await fsp.open(file, fs.constants.O_RDONLY | NO_FOLLOW);
    try {
      // Before anything is read into memory: a file bigger than any write can make is not ours.
      if ((await handle.stat()).size > MAX_STORED_BYTES) throw corrupt(documentId, "larger than any stored file");
      return await handle.readFile();
    } finally {
      await handle.close();
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      console.error(`[hr-documents] file missing for document ${logId(documentId)}`);
      throw fileMissing();
    }
    if (error instanceof AppError) throw error;
    console.error(`[hr-documents] could not read the file for document ${logId(documentId)}: ${errorCodeOf(error)}`);
    throw new AppError(500, "This document's file could not be read.", { code: "HR_DOCUMENT_READ_FAILED" });
  }
}

/**
 * The sealed blob from the remote store (storage phase C), or null on the local driver or when the
 * object is not there (a document written before the switch: the caller then reads the disk). The
 * size is checked before anything is buffered, like readBlob; a store outage is the 503.
 */
async function readRemoteBlob(orgId: string, documentId: string): Promise<Buffer | null> {
  const remote = remoteFileStore();
  if (!remote) return null;
  try {
    return await remote.read(orgId, "hr", `${documentId}.bin`, MAX_STORED_BYTES);
  } catch (error) {
    if (error instanceof ObjectTooLargeError) throw corrupt(documentId, "larger than any stored file");
    throw error;
  }
}

/** unwrap -> read -> decrypt -> sha256 must equal row.sha256 (500 HR_DOCUMENT_CORRUPT). A missing file is 500 HR_DOCUMENT_FILE_MISSING
 *  "This document's file is missing from storage. Ask whoever runs the server to restore the HR storage backup." */
export async function readHrDocumentFile(row: { id: string; storageKey: string; dataKeyEnc: string; sha256: string }, entity: HrFileEntity = HR_DOCUMENT_ENTITY): Promise<Buffer> {
  const ring = getHrKeyRing();
  const { orgId } = requireTenantContext();
  const file = hrDocumentPath(row.storageKey, row.id);
  const dek = unwrapHrDataKey(row.dataKeyEnc, hrDocumentAad(orgId, row.id, "dataKey", entity), ring);
  let plaintext: Buffer;
  try {
    const blob = (await readRemoteBlob(orgId, row.id)) ?? (await readBlob(file, row.id));
    plaintext = decryptHrFile(blob, dek, hrDocumentAad(orgId, row.id, "file", entity));
  } finally {
    dek.fill(0);
  }
  const actual = createHash("sha256").update(plaintext).digest();
  const expected = typeof row.sha256 === "string" && SHA256_HEX.test(row.sha256) ? Buffer.from(row.sha256, "hex") : null;
  if (!expected || !timingSafeEqual(actual, expected)) {
    plaintext.fill(0);
    throw corrupt(row.id, "sha256 mismatch");
  }
  return plaintext;
}

/** Unlink; ENOENT is success. Uses hrDocumentPath (same checks). Any other failure is
 *  500 HR_DOCUMENT_REMOVE_FAILED "This document's file could not be removed." */
export async function removeHrDocumentFile(storageKey: string, documentId: string): Promise<void> {
  const file = hrDocumentPath(storageKey, documentId);
  // STORAGE PHASE C: the remote object goes first (a failure is the 503, and the caller retries); the
  // disk copy, if one was ever written there, is removed below as before.
  const remote = remoteFileStore();
  if (remote) await remote.remove(requireTenantContext().orgId, "hr", `${documentId}.bin`);
  try {
    // Never unlink through a symlinked org directory (that would delete outside the store).
    await assertRealDirectory(path.dirname(file), documentId);
    await fsp.unlink(file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw storageFailure(error, documentId, "remove");
  }
}
