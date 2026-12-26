/** Certificates: uploaded by the person, checked by HR, opened by both. Sealed like every HR file (hr-support/files.ts). */
import type { Prisma } from "@prisma/client";
import { hrTrainingCertificateSchema, hrTrainingCheckSchema, type HrMyTraining } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { runInBackground } from "../../utils/run-in-background.js";
import { auditTx } from "../audit.service.js";
import { HR_TRAINING_FILE_ENTITY } from "../hr-documents/document-store.js";
import { hrOrgTransaction, ipOf } from "../hr-organisation/org-shared.js";
import { readHrSupportFile, STORED_HR_SUPPORT_FILE, withHrSupportFiles, type HrSupportUpload } from "../hr-support/files.js";
import { assertHrKeysReady, sealHrText } from "../hr-support/seal.js";
import { assertTrainingWriter, auditTraining, dateOf, dayOf, HR_TRAINING_RECORD, isOpenRecord, lockRecord, mayKeepTraining, trainingNotFound, trainingState, type HrTrainingActor, type Tx } from "./core.js";
import { assertModule } from "../module-access.service.js";
import { assertDoneDay, closeRecordTx, getMyTraining, lockOwnRecord } from "./mine.js";
import { sendTrainingNotice, trainingEnd } from "./sending.js";

/** Unreadable at once; the worker removes the bytes. */
export const shredCertificatesTx = (tx: Tx, where: Prisma.HrTrainingCertificateWhereInput, now: Date = new Date()) =>
  tx.hrTrainingCertificate.updateMany({ where: { AND: [where, { shreddedAt: null }] }, data: { nameEnc: null, sha256: null, dataKeyEnc: null, shreddedAt: now } });

/** A new one takes the place of the one before, until HR has accepted it. */
export async function uploadMyCertificate(actor: HrTrainingActor, id: string, body: unknown, upload: HrSupportUpload): Promise<HrMyTraining> {
  const { version, completedOn, expiresOn } = hrTrainingCertificateSchema.parse(body);
  assertDoneDay(completedOn);
  assertHrKeysReady();
  const check = async (tx: Tx) => {
    const row = await lockOwnRecord(tx, actor, id, version);
    const course = await tx.hrTrainingCourse.findUniqueOrThrow({ where: { id: row.courseId } });
    if (!isOpenRecord(row) || !course.needsCertificate) throw trainingState("This training takes no certificate now.");
    return { row, course };
  };
  // Refused before the file is stored, and once more with it.
  await hrOrgTransaction(check);
  await withHrSupportFiles([upload], HR_TRAINING_FILE_ENTITY, (held) =>
    hrOrgTransaction(async (tx) => {
      const { row, course } = await check(tx);
      await held.attachTx(tx);
      await shredCertificatesTx(tx, { recordId: id });
      const [file] = held.files;
      const { id: fileId, name, mime, sizeBytes, sha256, storageKey, dataKeyEnc } = file!;
      await tx.hrTrainingCertificate.create({ data: { id: fileId, recordId: id, nameEnc: sealHrText("HrTrainingCertificate", fileId, "name", name), mime, sizeBytes, sha256, storageKey, dataKeyEnc }, select: { id: true } });
      const ends = expiresOn ?? trainingEnd(completedOn, course.validMonths);
      const data = { status: "CHECK", completedOn: dateOf(completedOn), expiresOn: ends === null ? null : dateOf(ends), returnNote: "", version: row.version + 1 };
      await tx.hrTrainingRecord.update({ where: { id }, data, select: { id: true } });
      await auditTraining(tx, actor, "certificate_sent", HR_TRAINING_RECORD, id, { subjectUserId: row.userId, fileId });
    })
  );
  return getMyTraining(actor);
}

export async function checkTrainingCertificate(actor: HrTrainingActor, id: string, body: unknown): Promise<void> {
  assertTrainingWriter(actor);
  const input = hrTrainingCheckSchema.parse(body);
  const { row, course } = await hrOrgTransaction(async (tx) => {
    const found = await lockRecord(tx, id, input.version);
    if (found.status !== "CHECK") throw trainingState("There is no certificate to check here.");
    if (found.userId === actor.id) throw trainingState("Somebody else in HR has to check your own certificate.");
    if (input.decision === "ACCEPT") await closeRecordTx(tx, actor, found, dayOf(found.completedOn)!, dayOf(found.expiresOn));
    else {
      await shredCertificatesTx(tx, { recordId: id });
      await tx.hrTrainingRecord.update({ where: { id }, data: { status: "ASSIGNED", completedOn: null, expiresOn: null, returnNote: input.note, version: found.version + 1 }, select: { id: true } });
      await auditTraining(tx, actor, "certificate_returned", HR_TRAINING_RECORD, id, { subjectUserId: found.userId });
    }
    return { row: found, course: await tx.hrTrainingCourse.findUniqueOrThrow({ where: { id: found.courseId } }) };
  });
  const person = await prisma.user.findUnique({ where: { id: row.userId }, select: { id: true, name: true } });
  if (!person) return;
  const words = {
    ACCEPT: { title: "Certificate accepted", body: `HR accepted your certificate for "${course.title}". The training is done.` },
    SEND_BACK: { title: "Certificate sent back", body: `HR sent your certificate for "${course.title}" back. Open My training to read why, then upload another one.` }
  }[input.decision];
  runInBackground(sendTrainingNotice(person, `${words.title}: ${course.title}`, words.body), "hr-training");
}

/** The person's own, or anybody's for HR; not for a manager. The opening is on record before anything is sent. */
export async function openTrainingCertificate(actor: HrTrainingActor, fileId: string): Promise<{ bytes: Buffer; mime: string; name: string }> {
  const file = await prisma.hrTrainingCertificate.findFirst({ where: { id: fileId, shreddedAt: null }, select: { ...STORED_HR_SUPPORT_FILE, recordId: true } });
  const record = file && (await prisma.hrTrainingRecord.findUnique({ where: { id: file.recordId }, select: { id: true, userId: true } }));
  if (!file || !record) throw trainingNotFound();
  const own = record.userId === actor.id;
  // Nobody else learns that there is one.
  if (!own && !mayKeepTraining(actor)) throw trainingNotFound();
  assertModule(actor, own ? "training.mine" : "training.register");
  await auditTx(prisma, actor.id, "hr.training_certificate_opened", HR_TRAINING_RECORD, record.id, { subjectUserId: record.userId, fileId }, ipOf(actor));
  const opened = await readHrSupportFile(file, HR_TRAINING_FILE_ENTITY);
  if (!opened) throw trainingNotFound();
  return opened;
}
