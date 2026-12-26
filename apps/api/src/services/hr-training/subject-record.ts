/** Download my data and the anonymiser, for training: every course somebody was given. All of it goes with the person, certificates at once. */
import type { Prisma } from "@prisma/client";
import { HR_TRAINING_STATE_LABELS } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { openHrText } from "../hr-support/seal.js";
import { shredCertificatesTx } from "./certificates.js";
import { dayOf } from "./core.js";
import { recordState, trainingClock } from "./views.js";

export const TRAINING_EXPORT_KEYS = ["course", "status", "givenOn", "dueOn", "doneOn", "validUntil", "certificate", "sentBackNote"] as const;

export async function trainingForExport(userId: string): Promise<Record<(typeof TRAINING_EXPORT_KEYS)[number], string | null>[]> {
  const rows = await prisma.hrTrainingRecord.findMany({ where: { userId }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] });
  if (rows.length === 0) return [];
  const [clock, courses, files] = await Promise.all([
    trainingClock(),
    prisma.hrTrainingCourse.findMany({ where: { id: { in: rows.map((r) => r.courseId) } }, select: { id: true, title: true } }),
    prisma.hrTrainingCertificate.findMany({ where: { recordId: { in: rows.map((r) => r.id) }, shreddedAt: null }, select: { id: true, recordId: true, nameEnc: true } })
  ]);
  return rows.map((r) => {
    const file = files.find((f) => f.recordId === r.id);
    return {
      course: courses.find((c) => c.id === r.courseId)?.title ?? null,
      status: HR_TRAINING_STATE_LABELS[recordState(r, clock)],
      givenOn: dayOf(r.createdAt),
      dueOn: dayOf(r.dueOn),
      doneOn: dayOf(r.completedOn),
      validUntil: dayOf(r.expiresOn),
      certificate: file ? openHrText("HrTrainingCertificate", file.id, "name", file.nameEnc) : null,
      sentBackNote: r.returnNote || null
    };
  });
}

export const trainingEraseItems = async (db: Prisma.TransactionClient, userId: string): Promise<string[]> => (await db.hrTrainingRecord.findMany({ where: { userId }, select: { id: true } })).map((r) => r.id);

export async function eraseTrainingTx(tx: Prisma.TransactionClient, rowIds: readonly string[], now: Date): Promise<void> {
  const ids = { in: [...rowIds] };
  await shredCertificatesTx(tx, { recordId: ids }, now);
  await tx.hrTrainingRecord.deleteMany({ where: { id: ids } });
}
