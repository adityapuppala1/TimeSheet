/**
 * Puts one file with a person's documents (programme phase 5 D9, D16, D19): a joiner's upload, a background report, an issued letter.
 * Room is reserved, the bytes are written encrypted, and the caller's transaction adds the row. Whatever goes wrong, or when the
 * transaction finds that there is nothing to do, neither the file nor its reservation stays.
 */
import { randomUUID } from "node:crypto";
import type { HrDocumentStatus, Prisma } from "@prisma/client";
import { errorCodeOf } from "../../utils/error-code.js";
import { assertHrStorageRoom, consumeHrStorageReservation, holdWorkspaceStorageForHr, releaseHrStorageReservation, reserveHrStorage } from "../hr-documents/document-quota.js";
import { removeHrDocumentFile, writeHrDocumentFile, type SealedHrFile } from "../hr-documents/document-store.js";
import { getHrmsStatus } from "../hrms-settings.service.js";

type Tx = Prisma.TransactionClient;

export interface HrStoredFile {
  documentId: string;
  sealed: SealedHrFile;
  storageMb: number;
}

/** `attach` runs its own transaction and adds the row with addHrFileTx. null: nothing was added, so the file goes. */
export async function storeHrFile<T>(bytes: Buffer, attach: (file: HrStoredFile) => Promise<T | null>): Promise<T | null> {
  const { documentStorageMb: storageMb } = await getHrmsStatus();
  const documentId = randomUUID();
  await reserveHrStorage({ documentId, quotaMb: storageMb, bytes: bytes.length, selfUploaderId: null });
  let workspace: Awaited<ReturnType<typeof holdWorkspaceStorageForHr>> | null = null;
  let sealed: SealedHrFile | null = null;
  let kept: T | null = null;
  try {
    workspace = await holdWorkspaceStorageForHr(documentId, bytes.length);
    sealed = await writeHrDocumentFile(documentId, bytes);
    kept = await attach({ documentId, sealed, storageMb });
  } finally {
    if (kept === null) {
      if (sealed) await removeHrDocumentFile(sealed.storageKey, documentId).catch((error: unknown) => console.error(`[hr-joining] the file of ${documentId} was not removed: ${errorCodeOf(error)}`));
      await releaseHrStorageReservation(documentId);
      await workspace?.release();
    }
  }
  if (sealed !== null) await workspace?.settle(sealed.sizeBytes);
  return kept;
}

export type HrFileOwner = { userId: string } | { preJoinerId: string };
const ownedBy = (owner: HrFileOwner): Prisma.HrDocumentWhereInput => ("userId" in owner ? { userId: owner.userId } : { preJoinerId: owner.preJoinerId, userId: null });

/** The document a new file of this type replaces: the owner's current one, or null. `uploadedById`: only one that this person sent. */
export const hrCurrentDocument = (db: Tx, owner: HrFileOwner, typeId: string, uploadedById?: string) =>
  db.hrDocument.findFirst({
    where: { ...ownedBy(owner), typeId, isCurrent: true, deletedAt: null, purgedAt: null, ...(uploadedById === undefined ? {} : { uploadedById }) },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    select: { id: true, status: true, versionGroupId: true, uploadedById: true }
  });

export interface HrNewFile {
  owner: HrFileOwner;
  typeId: string;
  fileName: string;
  mime: string;
  uploadedBytes: number;
  status: HrDocumentStatus;
  uploadedById: string;
  expiresOn?: Date | null;
  /** The present document of the same owner and type: the file becomes its next version. */
  replaces: { id: string; versionGroupId: string | null } | null;
}

/** With the owner's row locked, so two files of one type make two versions with one current. */
export async function addHrFileTx(tx: Tx, { documentId, sealed, storageMb }: HrStoredFile, file: HrNewFile): Promise<void> {
  await assertHrStorageRoom(tx, storageMb, sealed.sizeBytes, null);
  await consumeHrStorageReservation(tx, documentId);
  const versionGroupId = file.replaces === null ? documentId : (file.replaces.versionGroupId ?? file.replaces.id);
  let version = 1;
  let label: string | null = null;
  if (file.replaces !== null) {
    const group: Prisma.HrDocumentWhereInput = { AND: [ownedBy(file.owner), { OR: [{ versionGroupId }, { id: versionGroupId }] }] };
    // A new version keeps the label of the document it replaces.
    label = (await tx.hrDocument.findUnique({ where: { id: file.replaces.id }, select: { label: true } }))?.label ?? null;
    const top = await tx.hrDocument.aggregate({ where: group, _max: { version: true } });
    version = (top._max.version ?? 1) + 1;
    await tx.hrDocument.updateMany({ where: group, data: { isCurrent: false, versionGroupId } });
  }
  await tx.hrDocument.create({
    data: {
      id: documentId,
      versionGroupId,
      version,
      label,
      isCurrent: true,
      ...file.owner,
      typeId: file.typeId,
      fileName: file.fileName,
      mime: file.mime,
      sizeBytes: sealed.sizeBytes,
      uploadedSizeBytes: file.uploadedBytes,
      sha256: sealed.sha256,
      storageKey: sealed.storageKey,
      dataKeyEnc: sealed.dataKeyEnc,
      status: file.status,
      uploadedById: file.uploadedById,
      expiresOn: file.expiresOn ?? null
    },
    select: { id: true }
  });
}
