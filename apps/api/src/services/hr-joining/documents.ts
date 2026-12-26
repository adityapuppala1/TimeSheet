/**
 * A document from the joiner's page (programme phase 5 D9, D21), into the same store as every other: content check, scan, re-encoding,
 * encryption, quota. `uploadedById` holds the joiner's id until the conversion makes it the user's, so nobody checks their own file. A new
 * file for a type is the next version of the same document; one that HR verified stays.
 */
import { HR_JOINER_FILES_MAX, HR_JOINER_FILES_MAX_MB, hrPublicJoiningDocumentSchema, type HrPublicJoining, type HrPublicJoiningDocumentInput } from "@timesheet/shared";
import { z } from "zod";
import { prisma } from "../../config/prisma.js";
import { AppError } from "../../middleware/error.js";
import { inHrJoiningSlot, spendHrJoiningAllowance } from "../../middleware/hr-joining-rate-limit.js";
import { hrKeyRingConfigured } from "../../utils/hr-crypto.js";
import { auditTx } from "../audit.service.js";
import { hrChecklistToday } from "../hr-checklists/run-views.js";
import { checkHrUpload, hrDocumentFileName, normaliseHrUpload, readHrImageHeader } from "../hr-documents/document-file.js";
import { readHrDocumentFile } from "../hr-documents/document-store.js";
import { lockHrDocumentTypeForUpload } from "../hr-documents/document-type.service.js";
import { checkHrPhoto } from "../hr-joining-ai/index.js";
import { hrOrgTransaction } from "../hr-organisation/org-shared.js";
import { assertHrmsModuleEnabled } from "../hrms-settings.service.js";
import { assertUploadIsClean } from "../virus-scan.service.js";
import { hrJoiningForm } from "./details.js";
import { addHrFileTx, hrCurrentDocument, storeHrFile, type HrStoredFile } from "./file-store.js";
import { ensureHrJoinerPortalTx, holdHrJoinerByToken, hrJoinerOfToken } from "./links.js";
import { hrPhotoHints } from "./photo.js";
import { getHrJoiningSettings, type HrJoiningSettings } from "./settings.js";
import { HR_JOINER_BY } from "./shared.js";
import { hrJoinerDocuments, hrRulesOfJoiner } from "./state.js";
import { getHrPublicJoining, hrPageAfterWrite, mayCheckHrPhoto } from "./portal.js";
import { openHrJoinerData } from "./secrets.js";

export interface HrJoinerUpload {
  buffer: Buffer;
  originalName: string;
}
const MB = 1024 * 1024;
const JOINER = { id: true, name: true, employmentType: true } as const;

const notAsked = () => new AppError(409, "This document is not asked for any more. Reload the page.", { code: "HR_JOINING_DOCUMENT_GONE" });
const verified = () => new AppError(409, "HR has checked this document already. It cannot be replaced.", { code: "HR_JOINING_DOCUMENT_DONE" });
const full = () => new AppError(409, "You have sent as many files as this page takes. Reply to the email we sent you.", { code: "HR_JOINING_FILES_FULL" });

function formOf(raw: unknown): HrPublicJoiningDocumentInput {
  try {
    return hrPublicJoiningDocumentSchema.parse(JSON.parse(String(raw)));
  } catch (error) {
    if (error instanceof z.ZodError) throw error;
    throw hrJoiningForm("The form could not be read. Reload the page and try again.");
  }
}

function assertAnswers(type: { maskedCopyOnly: boolean; needsExpiry: boolean }, form: HrPublicJoiningDocumentInput): void {
  if (type.maskedCopyOnly && !form.maskedCopyConfirmed) throw hrJoiningForm("Confirm that the number is masked on this copy.", "maskedCopyConfirmed");
  if (type.needsExpiry && form.expiresOn === null) throw hrJoiningForm("Enter the expiry date.", "expiresOn");
  if (!type.needsExpiry && form.expiresOn !== null) throw hrJoiningForm("This document has no expiry date.", "expiresOn");
}

interface Prepared {
  form: HrPublicJoiningDocumentInput;
  mime: ReturnType<typeof checkHrUpload>["mime"];
  bytes: Buffer;
  uploadedBytes: number;
  hints: Awaited<ReturnType<typeof hrPhotoHints>>;
}

/** The type, then the joiner, both locked. null: this very file is there already. */
async function attach(token: unknown, preJoinerId: string, settings: HrJoiningSettings, file: HrStoredFile, ready: Prepared): Promise<true | null> {
  const { form, mime } = ready;
  const { typeId } = form;
  return hrOrgTransaction(async (tx) => {
    const type = await lockHrDocumentTypeForUpload(tx, typeId);
    const joiner = await holdHrJoinerByToken(tx, preJoinerId, token);
    await ensureHrJoinerPortalTx(tx, joiner, settings);
    const { rules } = await hrRulesOfJoiner(tx, joiner, settings);
    const asked = (await hrJoinerDocuments(tx, preJoinerId, rules)).find((d) => d.typeId === typeId);
    if (!asked) throw notAsked();
    assertAnswers(asked, form);
    const newest = await hrCurrentDocument(tx, { preJoinerId }, typeId);
    if (newest?.status === "VERIFIED") throw verified();
    // Where a person may hold several of a type, each has its own label: the joiner's file only ever follows one they sent themselves,
    // never one that HR filed and named.
    const before = type.allowSeveral ? await hrCurrentDocument(tx, { preJoinerId }, typeId, preJoinerId) : newest;
    // The same file again (a second tap) is done already; one that HR sent back is not.
    const same = before === null || before.status === "REJECTED" ? 0 : await tx.hrDocument.count({ where: { id: before.id, sha256: file.sealed.sha256 } });
    if (same > 0) return null;
    const sent = await tx.hrDocument.aggregate({ where: { preJoinerId, uploadedById: preJoinerId }, _count: true, _sum: { sizeBytes: true } });
    if (sent._count >= HR_JOINER_FILES_MAX || (sent._sum.sizeBytes ?? 0) + file.sealed.sizeBytes > HR_JOINER_FILES_MAX_MB * MB) throw full();
    await addHrFileTx(tx, file, {
      owner: { preJoinerId },
      typeId,
      fileName: hrDocumentFileName(type.name, hrChecklistToday(), mime),
      mime,
      uploadedBytes: ready.uploadedBytes,
      status: type.requiresVerification ? "PENDING" : "NOT_REQUIRED",
      uploadedById: preJoinerId,
      expiresOn: form.expiresOn === null ? null : new Date(`${form.expiresOn}T00:00:00.000Z`),
      replaces: before
    });
    if (mime.startsWith("image/")) await tx.hrDocumentHint.create({ data: { documentId: file.documentId, photo: ready.hints }, select: { documentId: true } });
    await auditTx(tx, undefined, before === null ? "hr.document_uploaded" : "hr.document_version_uploaded", "HrDocument", file.documentId, { preJoinerId, documentId: file.documentId }, HR_JOINER_BY);
    return true as const;
  });
}

export async function addHrPublicDocument(token: unknown, preJoinerId: string, rawForm: unknown, upload: HrJoinerUpload): Promise<HrPublicJoining> {
  const form = formOf(rawForm);
  if (!hrKeyRingConfigured()) throw new AppError(503, "We could not do this just now. Try again in a few minutes.", { code: "HR_KEYS_MISSING" });
  await assertHrmsModuleEnabled("documents");
  const settings = await getHrJoiningSettings();
  const joiner = await prisma.hrPreJoiner.findUniqueOrThrow({ where: { id: preJoinerId }, select: JOINER });
  const { rules } = await hrRulesOfJoiner(prisma, joiner, settings);
  const asked = (await hrJoinerDocuments(prisma, preJoinerId, rules)).find((d) => d.typeId === form.typeId);
  if (!asked) throw notAsked();
  assertAnswers(asked, form);
  if (asked.file?.status === "VERIFIED") throw verified();
  const { mime } = checkHrUpload(upload.buffer, upload.originalName);
  await spendHrJoiningAllowance("file", preJoinerId);
  await inHrJoiningSlot(async () => {
    await assertUploadIsClean(upload.buffer, "HR document");
    // Over the pixel limit: refused from its header, before the hints decode it.
    if (mime.startsWith("image/")) await readHrImageHeader(upload.buffer);
    // Before the re-encoding, which may shrink the photo.
    const hints = await hrPhotoHints(upload.buffer, mime);
    const bytes = await normaliseHrUpload(upload.buffer, mime);
    try {
      await storeHrFile(bytes, (file) => attach(token, preJoinerId, settings, file, { form, mime, bytes, uploadedBytes: upload.buffer.length, hints }));
    } finally {
      bytes.fill(0);
    }
  });
  return hrPageAfterWrite(preJoinerId, token);
}

/** The AI's look at one education photo: hints by code, beside the plain ones. It never refuses the file. */
export async function checkHrPublicDocument(token: unknown, documentId: string): Promise<HrPublicJoining> {
  const preJoinerId = await hrJoinerOfToken(token);
  const settings = await getHrJoiningSettings();
  const joiner = await prisma.hrPreJoiner.findUniqueOrThrow({ where: { id: preJoinerId }, select: JOINER });
  const { rules } = await hrRulesOfJoiner(prisma, joiner, settings);
  const doc = (await hrJoinerDocuments(prisma, preJoinerId, rules)).find((d) => d.file?.id === documentId);
  if (!doc || !mayCheckHrPhoto(doc)) throw notAsked();
  const hint = await prisma.hrDocumentHint.findUnique({ where: { documentId }, select: { checkedAt: true } });
  if (hint?.checkedAt) return getHrPublicJoining(token);
  await spendHrJoiningAllowance("check", preJoinerId);
  const row = await prisma.hrDocument.findUniqueOrThrow({ where: { id: documentId }, select: { id: true, mime: true, storageKey: true, dataKeyEnc: true, sha256: true } });
  if (!row.storageKey || !row.dataKeyEnc || !row.sha256) throw notAsked();
  const details = await prisma.hrJoinerDetails.findUnique({ where: { preJoinerId }, select: { preJoinerId: true, dataEnc: true } });
  const legalName = details ? openHrJoinerData(details).legalName : undefined;
  const bytes = await readHrDocumentFile({ id: row.id, storageKey: row.storageKey, dataKeyEnc: row.dataKeyEnc, sha256: row.sha256 });
  try {
    const ai = await checkHrPhoto({ bytes, mime: row.mime }, [joiner.name, ...(legalName === undefined ? [] : [legalName])]);
    await hrOrgTransaction(async (tx) => {
      await holdHrJoinerByToken(tx, preJoinerId, token);
      await tx.hrDocumentHint.upsert({ where: { documentId }, create: { documentId, photo: [], ai, checkedAt: new Date() }, update: { ai, checkedAt: new Date() }, select: { documentId: true } });
      await auditTx(tx, undefined, "hr.joining_photo_checked", "HrDocument", documentId, { preJoinerId, documentId }, HR_JOINER_BY);
    });
  } finally {
    bytes.fill(0);
  }
  return getHrPublicJoining(token);
}
