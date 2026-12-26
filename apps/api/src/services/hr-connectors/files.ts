/** The report of a check and the signed letter: checked, scanned and sealed like every HR file (hr-support/files.ts). One at a time per item. */
import { prisma } from "../../config/prisma.js";
import { errorCodeOf } from "../../utils/error-code.js";
import { auditTx } from "../audit.service.js";
import { HR_SERVICE_FILE_ENTITY } from "../hr-documents/document-store.js";
import { hrCurrentDocument, addHrFileTx, storeHrFile, type HrFileOwner } from "../hr-joining/file-store.js";
import { HR_ACCEPTED_OFFER_TYPE } from "../hr-offers/filing.js";
import { lockHrOffer } from "../hr-offers/access.js";
import { hrOrgTransaction } from "../hr-organisation/org-shared.js";
import { lockHrPreJoiner } from "../hr-pre-joiners/pre-joiner-lock.js";
import { readHrSupportFile, removeShreddedHrSupportFiles, STORED_HR_SUPPORT_FILE, withHrSupportFiles, type HrSupportUpload } from "../hr-support/files.js";
import { sealHrText } from "../hr-support/seal.js";
import { isHrmsModuleOn } from "../hrms-settings.service.js";
import { hrProviderIdOf, hrServiceNotFound, lockHrService, type HrServiceRow, type Tx } from "./core.js";
import { shredHrServiceFilesTx } from "./life.js";
import { HR_TEST_PROVIDER } from "./test-provider.js";

/** Stores the file and runs `work` with the request locked. `work` refuses by throwing; then the file goes again. */
export async function storeHrServiceFile(requestId: string, upload: HrSupportUpload, work: (tx: Tx, row: HrServiceRow, now: Date) => Promise<void>): Promise<void> {
  await withHrSupportFiles([upload], HR_SERVICE_FILE_ENTITY, (held) =>
    hrOrgTransaction(async (tx) => {
      const now = new Date();
      const row = await lockHrService(tx, requestId);
      if (!row) throw hrServiceNotFound();
      await held.attachTx(tx);
      await shredHrServiceFilesTx(tx, { requestId }, now);
      const [file] = held.files;
      const { id, name, mime, sizeBytes, sha256, storageKey, dataKeyEnc } = file!;
      await tx.hrServiceFile.create({ data: { id, requestId, nameEnc: sealHrText(HR_SERVICE_FILE_ENTITY, id, "name", name), mime, sizeBytes, sha256, storageKey, dataKeyEnc }, select: { id: true } });
      await work(tx, row, now);
    })
  );
}

export async function readHrServiceFile(requestId: string): Promise<{ bytes: Buffer; mime: string; name: string } | null> {
  const file = await prisma.hrServiceFile.findFirst({ where: { requestId, shreddedAt: null }, orderBy: { createdAt: "desc" }, select: STORED_HR_SUPPORT_FILE });
  return file && readHrSupportFile(file, HR_SERVICE_FILE_ENTITY);
}

/** The bytes of files whose key is gone. */
export const sweepHrServiceFiles = (): Promise<number> =>
  removeShreddedHrSupportFiles(
    (afterId, take) => prisma.hrServiceFile.findMany({ where: { id: { gt: afterId }, shreddedAt: { not: null }, storageKey: { not: null } }, orderBy: { id: "asc" }, take, select: { id: true, storageKey: true } }),
    (id) => prisma.hrServiceFile.update({ where: { id }, data: { storageKey: null }, select: { id: true } })
  );

/* ---------- The signed letter among the person's documents ---------- */

const BATCH = 50;

interface AcceptedOffer {
  id: string;
  status: string;
  /** Of an accepted offer: the version they accepted. */
  version: number;
  letterFiledAt: Date | null;
  erasedAt: Date | null;
}
/** Only a signature of the very version they accepted, and nothing the test connection made up. */
export const isSignedAcceptedLetter = (request: Pick<HrServiceRow, "kind" | "status" | "offerId" | "offerVersion" | "provider">, offer: AcceptedOffer | null | undefined): boolean =>
  offer?.id === request.offerId && offer.status === "ACCEPTED" && offer.letterFiledAt !== null && offer.erasedAt === null &&
  request.kind === "E_SIGNATURE" && request.status === "DONE" && hrProviderIdOf(request.provider) !== HR_TEST_PROVIDER && request.offerVersion === offer.version;

/** As the next version of the accepted letter, so it stays with the person when the candidate is erased. false: not yet, or not any more. */
async function fileSigned(file: { id: string; requestId: string }, offer: { id: string; preJoinerId: string }): Promise<boolean> {
  const opened = await readHrServiceFile(file.requestId);
  if (!opened) return false;
  const filed = await storeHrFile(opened.bytes, (stored) =>
    hrOrgTransaction(async (tx) => {
      // As it is now, under the lock: revised, erased or sent for a signature again since the list was read.
      // LOCKS: the pre-joiner, then the offer, as hr-offers/filing.ts does; the request last (life.ts).
      const joiner = await lockHrPreJoiner(tx, offer.preJoinerId, "update");
      const now = await lockHrOffer(tx, offer.id);
      const row = await lockHrService(tx, file.requestId);
      if (!row || !isSignedAcceptedLetter(row, now)) return null;
      if (joiner.erasedAt !== null) return null;
      const { count } = await tx.hrServiceFile.updateMany({ where: { id: file.id, filedDocumentId: null, shreddedAt: null }, data: { filedDocumentId: stored.documentId } });
      if (count === 0) return null;
      const type = await tx.hrDocumentType.findUniqueOrThrow({ where: { code: HR_ACCEPTED_OFFER_TYPE }, select: { id: true } });
      const owner: HrFileOwner = joiner.userId === null ? { preJoinerId: joiner.id } : { userId: joiner.userId };
      await addHrFileTx(tx, stored, {
        owner,
        typeId: type.id,
        fileName: `signed-offer-letter-${new Date().toISOString().slice(0, 10)}${extensionOf(opened.mime)}`,
        mime: opened.mime,
        uploadedBytes: opened.bytes.length,
        status: "NOT_REQUIRED",
        uploadedById: row.createdById,
        replaces: await hrCurrentDocument(tx, owner, type.id)
      });
      await auditTx(tx, undefined, "hr.service_letter_filed", "HrServiceRequest", file.requestId, { offerId: offer.id, preJoinerId: joiner.id, documentId: stored.documentId }, { actorType: "SYSTEM", actorLabel: "Outside services" });
      return true;
    })
  );
  return filed === true;
}
const extensionOf = (mime: string) => ({ "application/pdf": ".pdf", "image/png": ".png", "image/jpeg": ".jpg" })[mime] ?? "";

/** After the letter the offer files itself (hr-offers/filing.ts): this one comes on top. */
export async function fileSignedHrLetters(): Promise<number> {
  if (!(await isHrmsModuleOn("documents"))) return 0;
  const files = await prisma.hrServiceFile.findMany({ where: { shreddedAt: null, filedDocumentId: null }, orderBy: { createdAt: "asc" }, select: { id: true, requestId: true } });
  const requests = await prisma.hrServiceRequest.findMany({ where: { id: { in: files.map((f) => f.requestId) }, kind: "E_SIGNATURE", status: "DONE" } });
  const offers = await prisma.hrOffer.findMany({ where: { id: { in: requests.flatMap((r) => r.offerId ?? []) }, status: "ACCEPTED", letterFiledAt: { not: null }, erasedAt: null }, select: { id: true, preJoinerId: true, status: true, version: true, letterFiledAt: true, erasedAt: true } });
  let [filed, tried] = [0, 0];
  for (const offer of offers) {
    const theirs = requests.filter((r) => isSignedAcceptedLetter(r, offer)).map((r) => r.id);
    if (theirs.length === 0) continue;
    if (tried === BATCH) break;
    tried += 1;
    for (const file of files.filter((f) => theirs.includes(f.requestId))) {
      try {
        if (offer.preJoinerId !== null && (await fileSigned(file, { id: offer.id, preJoinerId: offer.preJoinerId }))) filed += 1;
      } catch (error) {
        console.error(`[hr-services] the signed letter of offer ${offer.id} was not filed yet: ${errorCodeOf(error)}`);
      }
    }
  }
  return filed;
}
