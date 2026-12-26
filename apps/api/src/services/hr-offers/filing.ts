/**
 * The accepted letter, filed as a document of the pre-joiner, or of the employee they became meanwhile (programme phase 4 D26). Tried
 * right after the answer and then hourly, so that a full store or a missing key delays it and nothing else. The offer row is claimed in
 * the transaction that adds the document, so two at once file one.
 *
 * LOCKS: the pre-joiner, then the offer, as conversion does (hr-offers/position.ts).
 */
import { randomUUID } from "node:crypto";
import { prisma } from "../../config/prisma.js";
import { errorCodeOf } from "../../utils/error-code.js";
import { auditTx } from "../audit.service.js";
import { assertHrStorageRoom, consumeHrStorageReservation, holdWorkspaceStorageForHr, releaseHrStorageReservation, reserveHrStorage } from "../hr-documents/document-quota.js";
import { removeHrDocumentFile, writeHrDocumentFile, type SealedHrFile } from "../hr-documents/document-store.js";
import { hrCompanyName } from "../hr-hiring/company.js";
import { hrOrgTransaction } from "../hr-organisation/org-shared.js";
import { lockHrPreJoiner } from "../hr-pre-joiners/pre-joiner-lock.js";
import { getHrmsStatus } from "../hrms-settings.service.js";
import { HR_DAY_MS } from "../hr-hiring/job-shared.js";
import { hrOfferVersionOf, lockHrOffer } from "./access.js";
import { addHrOfferEvent } from "./approval.js";
import { renderHrOfferLetter } from "./letter-pdf.js";
import { tellHrLetterNotFiled } from "./notices.js";
import { openHrOfferVersion } from "./secrets.js";

export const HR_ACCEPTED_OFFER_TYPE = "ACCEPTED_OFFER";
const LOG = "[hr-offers]";
const MIME = "application/pdf";
const UNFILED = { status: "ACCEPTED", letterFiledAt: null, erasedAt: null, preJoinerId: { not: null } } as const;

/** false: another run filed it, or the person was erased, between the read and the lock. */
async function attach(offer: { id: string; preJoinerId: string }, by: string, documentId: string, sealed: SealedHrFile, storageMb: number): Promise<boolean> {
  return hrOrgTransaction(async (tx) => {
    const joiner = await lockHrPreJoiner(tx, offer.preJoinerId, "update");
    if (joiner.erasedAt !== null) return false;
    const now = new Date();
    const { count } = await tx.hrOffer.updateMany({ where: { id: offer.id, ...UNFILED }, data: { letterFiledAt: now, letterDocumentId: documentId } });
    if (count === 0) return false;
    const type = await tx.hrDocumentType.findUniqueOrThrow({ where: { code: HR_ACCEPTED_OFFER_TYPE }, select: { id: true } });
    await assertHrStorageRoom(tx, storageMb, sealed.sizeBytes, null);
    await consumeHrStorageReservation(tx, documentId);
    const owner = joiner.userId === null ? { preJoinerId: joiner.id } : { userId: joiner.userId };
    await tx.hrDocument.create({
      data: {
        id: documentId,
        versionGroupId: documentId,
        version: 1,
        isCurrent: true,
        ...owner,
        typeId: type.id,
        fileName: `accepted-offer-letter-${now.toISOString().slice(0, 10)}.pdf`,
        mime: MIME,
        sizeBytes: sealed.sizeBytes,
        uploadedSizeBytes: sealed.sizeBytes,
        sha256: sealed.sha256,
        storageKey: sealed.storageKey,
        dataKeyEnc: sealed.dataKeyEnc,
        status: "NOT_REQUIRED",
        uploadedById: by
      },
      select: { id: true }
    });
    await auditTx(tx, undefined, "hr.offer_letter_filed", "HrOffer", offer.id, { offerId: offer.id, preJoinerId: joiner.id, documentId }, { actorType: "SYSTEM", actorLabel: "Hiring" });
    return true;
  });
}

/** Holds the bytes, then hands them to the document. Whatever goes wrong, nothing is left behind. */
async function store(offer: { id: string; preJoinerId: string }, by: string, pdf: Buffer): Promise<boolean> {
  const { documentStorageMb } = await getHrmsStatus();
  const documentId = randomUUID();
  await reserveHrStorage({ documentId, quotaMb: documentStorageMb, bytes: pdf.length, selfUploaderId: null });
  const workspace = await holdWorkspaceStorageForHr(documentId, pdf.length);
  let sealed: SealedHrFile | null = null;
  let filed = false;
  try {
    sealed = await writeHrDocumentFile(documentId, pdf);
    filed = await attach(offer, by, documentId, sealed, documentStorageMb);
  } finally {
    if (!filed) {
      if (sealed) await removeHrDocumentFile(sealed.storageKey, documentId).catch((error: unknown) => console.error(`${LOG} the file of ${documentId} was not removed: ${errorCodeOf(error)}`));
      await releaseHrStorageReservation(documentId);
      await workspace.release();
    }
  }
  if (filed) await workspace.settle(sealed.sizeBytes);
  return filed;
}

/** Never throws: true once the letter is filed by this call. */
export async function fileHrOfferLetter(offerId: string): Promise<boolean> {
  try {
    const offer = await prisma.hrOffer.findFirst({ where: { id: offerId, ...UNFILED }, select: { id: true, code: true, version: true, preJoinerId: true, preparedById: true } });
    if (!offer?.preJoinerId) return false;
    const version = await hrOfferVersionOf(prisma, offer);
    const stored = await openHrOfferVersion(version.id);
    if (!stored?.letter.parts) return false;
    const pdf = await renderHrOfferLetter({ company: await hrCompanyName(), code: offer.code, parts: stored.letter.parts, pay: stored.pay });
    return await store({ id: offer.id, preJoinerId: offer.preJoinerId }, version.submittedById ?? offer.preparedById, pdf);
  } catch (error) {
    console.error(`${LOG} the letter of offer ${offerId} could not be filed yet: ${errorCodeOf(error)}`);
    return false;
  }
}

const BATCH = 50;

/** Once per offer: the event is the mark, written under the offer's lock. From then on it holds nobody for ever (erase.ts, hrHeldByOffer). */
async function reportUnfiled(id: string, now: Date): Promise<void> {
  const first = await hrOrgTransaction(async (tx) => {
    const offer = await lockHrOffer(tx, id);
    if (!offer || offer.letterFiledAt !== null || offer.erasedAt !== null) return false;
    if ((await tx.hrOfferEvent.count({ where: { offerId: id, kind: "LETTER_NOT_FILED" } })) > 0) return false;
    await addHrOfferEvent(tx, offer, "LETTER_NOT_FILED", null, now);
    return true;
  });
  if (first) await tellHrLetterNotFiled(id);
}

/** The hourly run's. An accepted offer changes no more, so `updatedAt` is its last attempt: letters that keep failing go behind the others. */
export async function fileWaitingHrLetters(now: Date = new Date()): Promise<number> {
  const waiting = await prisma.hrOffer.findMany({ where: UNFILED, orderBy: [{ updatedAt: "asc" }, { id: "asc" }], take: BATCH, select: { id: true, answeredAt: true } });
  let filed = 0;
  for (const { id, answeredAt } of waiting) {
    try {
      await prisma.hrOffer.updateMany({ where: { id, ...UNFILED }, data: { updatedAt: now } });
      if (await fileHrOfferLetter(id)) filed += 1;
      else if (answeredAt !== null && now.getTime() - answeredAt.getTime() >= HR_DAY_MS) await reportUnfiled(id, now);
    } catch (error) {
      console.error(`${LOG} the attempt to file the letter of offer ${id} failed: ${errorCodeOf(error)}`);
    }
  }
  return filed;
}
