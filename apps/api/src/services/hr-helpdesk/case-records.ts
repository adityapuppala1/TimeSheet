/** Rows of an HR case (programme phase 7 D12): the timeline and files, with their text sealed. Call the writers with the case locked. */
import type { Prisma } from "@prisma/client";
import type { HrCaseEventKind, HrCaseFileView } from "@timesheet/shared";
import { randomUUID } from "node:crypto";
import { forEachInOrder } from "../../utils/in-order.js";
import type { HeldHrSupportFiles } from "../hr-support/files.js";
import { openHrText, sealHrText } from "../hr-support/seal.js";

type Tx = Prisma.TransactionClient;

export interface NewCaseEvent {
  kind: HrCaseEventKind;
  /** null = the system. */
  byId: string | null;
  text?: string;
  from?: string | null;
  to?: string | null;
}

export async function addCaseEvent(tx: Tx, caseId: string, { kind, byId, text, from = null, to = null }: NewCaseEvent, at: Date): Promise<string> {
  const id = randomUUID();
  const last = await tx.hrCaseEvent.findFirst({ where: { caseId }, orderBy: { seq: "desc" }, select: { seq: true } });
  const textEnc = text === undefined ? null : sealHrText("HrCaseEvent", id, "text", text);
  await tx.hrCaseEvent.create({ data: { id, caseId, seq: (last?.seq ?? 0) + 1, kind, at, byId, textEnc, fromText: from, toText: to }, select: { id: true } });
  return id;
}

export async function attachCaseFiles(tx: Tx, caseId: string, held: HeldHrSupportFiles, eventId: string | null, uploadedById: string): Promise<void> {
  await held.attachTx(tx);
  await forEachInOrder(held.files, async ({ id, name, mime, sizeBytes, sha256, storageKey, dataKeyEnc }) => {
    await tx.hrCaseFile.create({ data: { id, caseId, eventId, nameEnc: sealHrText("HrCaseFile", id, "name", name), mime, sizeBytes, sha256, storageKey, dataKeyEnc, uploadedById }, select: { id: true } });
  });
}

export async function readCaseEvents(db: Tx, caseId: string) {
  const rows = await db.hrCaseEvent.findMany({ where: { caseId }, orderBy: { seq: "asc" }, select: { id: true, kind: true, at: true, byId: true, textEnc: true, fromText: true, toText: true } });
  return rows.map(({ textEnc, kind, ...e }) => ({ ...e, kind: kind as HrCaseEventKind, text: openHrText("HrCaseEvent", e.id, "text", textEnc) }));
}

export async function readCaseFiles(db: Tx, caseId: string): Promise<Array<HrCaseFileView & { eventId: string | null }>> {
  const rows = await db.hrCaseFile.findMany({ where: { caseId, shreddedAt: null }, orderBy: [{ createdAt: "asc" }, { id: "asc" }], select: { id: true, eventId: true, nameEnc: true, mime: true, sizeBytes: true } });
  return rows.map(({ nameEnc, ...f }) => ({ ...f, name: openHrText("HrCaseFile", f.id, "name", nameEnc) ?? "file" }));
}

export async function markCaseSeen(db: Tx, caseId: string, personId: string, seenAt: Date): Promise<void> {
  await db.hrCaseSeen.createMany({ data: [{ caseId, personId, seenAt }], skipDuplicates: true });
  await db.hrCaseSeen.updateMany({ where: { caseId, personId, seenAt: { lt: seenAt } }, data: { seenAt } });
}
