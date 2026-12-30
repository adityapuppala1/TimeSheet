/**
 * Private reports as stored (programme phase 7 D13). Everything that says who or what is one sealed JSON per row; people are looked up
 * by a keyed index. Only this folder may name these tables (tests/unit/hr-private-cases-boundary.test.ts). Nothing here logs an id.
 */
import { randomInt, randomUUID } from "node:crypto";
import type { Prisma } from "@prisma/client";
import type { HrPoshDateKey, HrPrivateCaseKind, HrPrivateCaseStatus, HrPrivateEventKind, HrPrivateOutcome } from "@timesheet/shared";
import { requireTenantContext } from "../../config/tenant-context.js";
import { AppError } from "../../middleware/error.js";
import { hrBlindIndex, hrBlindIndexCandidates } from "../../utils/hr-crypto.js";
import { openHrText, sealHrText, type HrSealedEntity } from "../hr-support/seal.js";

export type Tx = Prisma.TransactionClient;

/** The hrBlindIndex purpose of a person on a private report. The same in HR_CIPHER_COLUMNS (hr-rekey.service.ts). */
const PERSON_INDEX = "privateCasePerson";

/* Fixed texts, stable codes; none quotes anything. */
export const privateNotFound = () => new AppError(404, "This report was not found.", { code: "HR_PRIVATE_NOT_FOUND" });
export const privateChanged = () => new AppError(409, "This report has changed. Load it again, then try once more.", { code: "HR_PRIVATE_CHANGED" });
export const privateState = (message: string) => new AppError(409, message, { code: "HR_PRIVATE_STATE" });
export const privateLocked = () => new AppError(403, "Somebody else reset your sign-in. Ask a committee member to unlock private pages for you.", { code: "HR_PRIVATE_LOCKED" });
export const privateBusy = () => new AppError(503, "This cannot be opened right now, so nothing was shown. Try again in a moment.", { code: "HR_PRIVATE_BUSY" });
export const privatePersonInvalid = (message = "Choose an active person.") => new AppError(422, message, { code: "HR_PRIVATE_PERSON_INVALID" });
export const privateForbidden = () => new AppError(403, "Forbidden");

export interface PrivateBody {
  kind: HrPrivateCaseKind;
  details: string;
  happenedOn: string;
  aboutIds: string[];
  aboutText: string;
  /** Everyone ever named, by the sender or later by a reader: none of them may read it, ever. Read it with private-rules.ts#everNamed. */
  namedEver?: string[];
  /** The names the sender gave: they stay on the list. Read it with private-rules.ts#senderNamed. */
  namedBySender?: string[];
  /** Who may not read it for a reason that is nowhere shown: whoever reported the chat message it is about (services/buddy/reports/hr.ts). Set by the server only,
   *  when the report is made. No answer has it, not even the committee's. */
  keptOut?: string[];
  outcome: HrPrivateOutcome | null;
  /** Dates (D19): copied from the settings when the report was sent. null for a grievance. */
  dates: {
    days: Record<HrPoshDateKey, number | null>;
    remindBeforeDays: number;
    inquiryEndedOn: string | null;
    done: HrPoshDateKey[];
    /** Reminders already sent, "KEY:day:BEFORE" or "KEY:day:DAY". */
    reminded: string[];
  } | null;
  /** The person who raised it was told that nobody can read it any more. */
  toldNobodyReads: boolean;
}
export interface PrivateEventBody {
  kind: HrPrivateEventKind;
  by: string | null;
  text: string | null;
}
export interface PrivateFileMeta {
  name: string;
  mime: string;
  sha256: string;
  /** null = sent with the report itself. */
  eventId: string | null;
  internal: boolean;
}
export interface PrivateAccessBody {
  by: string;
  what: "OPENED" | "FILE_OPENED";
}

const seal = (entity: HrSealedEntity, id: string, field: string, value: unknown) => sealHrText(entity, id, field, JSON.stringify(value));
/** Only what this file sealed, so its shape is known. */
const open = <T>(entity: HrSealedEntity, id: string, field: string, sealed: string | null): T => {
  const text = openHrText(entity, id, field, sealed);
  if (text === null) throw privateNotFound();
  return JSON.parse(text) as T;
};

const personIndex = (personId: string) => hrBlindIndex(PERSON_INDEX, personId, requireTenantContext().orgId);
export const personIndexes = (personId: string) => hrBlindIndexCandidates(PERSON_INDEX, personId, requireTenantContext().orgId);

/* ---------- Reports ---------- */

export const PRIVATE_CASE = {
  id: true,
  code: true,
  status: true,
  raisedByEnc: true,
  bodyEnc: true,
  version: true,
  statusVersion: true,
  raiserNewsAt: true,
  raiserSeenAt: true,
  readerNewsAt: true,
  closedAt: true,
  keepUntil: true,
  erasedAt: true,
  createdAt: true
} as const;
type PrivateCaseRow = Prisma.HrPrivateCaseGetPayload<{ select: typeof PRIVATE_CASE }>;
export interface PrivateReport extends Omit<PrivateCaseRow, "raisedByEnc" | "bodyEnc" | "status"> {
  status: HrPrivateCaseStatus;
  raisedById: string;
  body: PrivateBody;
}

export function openReport({ raisedByEnc, bodyEnc, ...row }: PrivateCaseRow): PrivateReport {
  const raisedById = openHrText("HrPrivateCase", row.id, "raisedBy", raisedByEnc);
  if (raisedById === null || row.erasedAt !== null) throw privateNotFound();
  return { ...row, status: row.status as HrPrivateCaseStatus, raisedById, body: open<PrivateBody>("HrPrivateCase", row.id, "body", bodyEnc) };
}

export async function readReport(db: Tx, id: string): Promise<PrivateReport | null> {
  const row = await db.hrPrivateCase.findUnique({ where: { id }, select: PRIVATE_CASE });
  return row === null || row.erasedAt !== null ? null : openReport(row);
}

/** Row lock, then the report as it is now. LOCK ORDER: HrPrivateSettings (committee.ts), the report, its readers. */
export async function lockReport(tx: Tx, id: string): Promise<PrivateReport> {
  await tx.$queryRaw`SELECT id FROM \`HrPrivateCase\` WHERE id = ${id} FOR UPDATE`;
  const report = await readReport(tx, id);
  if (!report) throw privateNotFound();
  return report;
}

/** Without 0, O, 1, I and L. Random, so a number shows neither how many there are nor that one is missing. */
const CODE_LETTERS = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";
const newCode = () => `PR-${Array.from({ length: 6 }, () => CODE_LETTERS[randomInt(CODE_LETTERS.length)]).join("")}`;

export async function createReport(tx: Tx, raisedById: string, body: PrivateBody, now: Date): Promise<string> {
  const id = randomUUID();
  await tx.hrPrivateCase.create({
    data: {
      id,
      code: newCode(),
      status: "RECEIVED",
      raisedByEnc: sealHrText("HrPrivateCase", id, "raisedBy", raisedById),
      raisedByIdx: personIndex(raisedById),
      bodyEnc: seal("HrPrivateCase", id, "body", body),
      raiserSeenAt: now,
      readerNewsAt: now,
      createdAt: now
    },
    select: { id: true }
  });
  return id;
}

export async function writeReport(tx: Tx, id: string, data: Omit<Prisma.HrPrivateCaseUpdateInput, "bodyEnc">, body?: PrivateBody): Promise<void> {
  await tx.hrPrivateCase.update({ where: { id }, data: { ...data, ...(body ? { bodyEnc: seal("HrPrivateCase", id, "body", body) } : {}) }, select: { id: true } });
}

/* ---------- Events ---------- */

export interface PrivateEvent extends PrivateEventBody {
  id: string;
  at: Date;
}

/** The report is locked, so the order numbers of its events cannot collide. */
export async function addEvent(tx: Tx, caseId: string, event: PrivateEventBody, now: Date): Promise<string> {
  const id = randomUUID();
  const seq = (await tx.hrPrivateCaseEvent.count({ where: { caseId } })) + 1;
  await tx.hrPrivateCaseEvent.create({ data: { id, caseId, seq, at: now, bodyEnc: seal("HrPrivateCaseEvent", id, "body", event) }, select: { id: true } });
  return id;
}

export async function readEvents(db: Tx, caseId: string): Promise<PrivateEvent[]> {
  const rows = await db.hrPrivateCaseEvent.findMany({ where: { caseId }, orderBy: { seq: "asc" }, select: { id: true, at: true, bodyEnc: true } });
  return rows.map(({ id, at, bodyEnc }) => ({ id, at, ...open<PrivateEventBody>("HrPrivateCaseEvent", id, "body", bodyEnc) }));
}

/* ---------- Readers ---------- */

export interface PrivateReader {
  id: string;
  personId: string;
  seenAt: Date | null;
}

/** The live reader rows of a report. Whether each of them may read it now is committee.ts#readersNow. */
export async function readReaders(db: Tx, caseId: string): Promise<PrivateReader[]> {
  const rows = await db.hrPrivateCaseReader.findMany({ where: { caseId, endedAt: null }, orderBy: [{ addedAt: "asc" }, { id: "asc" }], select: { id: true, personEnc: true, seenAt: true } });
  return rows.map((r) => ({ id: r.id, seenAt: r.seenAt, personId: openHrText("HrPrivateCaseReader", r.id, "person", r.personEnc)! }));
}

/** The reports this person has a live reader row for. */
export async function readerRowsOf(db: Tx, personId: string, caseId?: string): Promise<Array<{ id: string; caseId: string; seenAt: Date | null }>> {
  return db.hrPrivateCaseReader.findMany({ where: { personIdx: { in: personIndexes(personId) }, endedAt: null, ...(caseId ? { caseId } : {}) }, select: { id: true, caseId: true, seenAt: true } });
}

/** Lets a person read a report from now: a new row, or their ended one opened again. */
export async function addReader(tx: Tx, caseId: string, personId: string, now: Date): Promise<void> {
  const before = await tx.hrPrivateCaseReader.findFirst({ where: { caseId, personIdx: { in: personIndexes(personId) } }, select: { id: true } });
  if (before) {
    await tx.hrPrivateCaseReader.update({ where: { id: before.id }, data: { endedAt: null, addedAt: now, seenAt: null }, select: { id: true } });
    return;
  }
  const id = randomUUID();
  await tx.hrPrivateCaseReader.create({ data: { id, caseId, personEnc: sealHrText("HrPrivateCaseReader", id, "person", personId), personIdx: personIndex(personId), addedAt: now }, select: { id: true } });
}

/** Ends a person's reading of one report, or of all of them. */
export async function endReader(tx: Tx, personId: string, now: Date, caseId?: string): Promise<number> {
  const { count } = await tx.hrPrivateCaseReader.updateMany({ where: { personIdx: { in: personIndexes(personId) }, endedAt: null, ...(caseId ? { caseId } : {}) }, data: { endedAt: now } });
  return count;
}

/* ---------- Files ---------- */

export interface PrivateFile extends PrivateFileMeta {
  id: string;
  sizeBytes: number;
}
const openMeta = (id: string, metaEnc: string | null) => open<PrivateFileMeta>("HrPrivateCaseFile", id, "meta", metaEnc);

export async function addFile(tx: Tx, caseId: string, file: { id: string; sizeBytes: number; storageKey: string; dataKeyEnc: string }, meta: PrivateFileMeta): Promise<void> {
  const { id, sizeBytes, storageKey, dataKeyEnc } = file;
  await tx.hrPrivateCaseFile.create({ data: { id, caseId, sizeBytes, storageKey, dataKeyEnc, metaEnc: seal("HrPrivateCaseFile", id, "meta", meta) }, select: { id: true } });
}

export async function readFiles(db: Tx, caseId: string): Promise<PrivateFile[]> {
  const rows = await db.hrPrivateCaseFile.findMany({ where: { caseId, shreddedAt: null }, orderBy: [{ createdAt: "asc" }, { id: "asc" }], select: { id: true, sizeBytes: true, metaEnc: true } });
  return rows.map(({ id, sizeBytes, metaEnc }) => ({ id, sizeBytes, ...openMeta(id, metaEnc) }));
}

/** One file with what is needed to decrypt it, or null. */
export async function readStoredFile(db: Tx, caseId: string, fileId: string) {
  const row = await db.hrPrivateCaseFile.findUnique({ where: { id: fileId }, select: { id: true, caseId: true, metaEnc: true, storageKey: true, dataKeyEnc: true } });
  if (row?.caseId !== caseId || !row.storageKey || !row.dataKeyEnc || row.metaEnc === null) return null;
  return { id: row.id, storageKey: row.storageKey, dataKeyEnc: row.dataKeyEnc, ...openMeta(row.id, row.metaEnc) };
}

/* ---------- The report's own log ---------- */

/** Written before anything is shown. Never throws anything but 503 HR_PRIVATE_BUSY. */
export async function logOpening(db: Tx, caseId: string, entry: PrivateAccessBody, now = new Date()): Promise<void> {
  const id = randomUUID();
  try {
    await db.hrPrivateCaseAccess.create({ data: { id, caseId, at: now, entryEnc: seal("HrPrivateCaseAccess", id, "entry", entry) }, select: { id: true } });
  } catch {
    throw privateBusy();
  }
}

const LOG_SHOWN = 500;
/** Newest first. */
export async function readOpenings(db: Tx, caseId: string): Promise<Array<PrivateAccessBody & { at: Date }>> {
  const rows = await db.hrPrivateCaseAccess.findMany({ where: { caseId }, orderBy: [{ at: "desc" }, { id: "desc" }], take: LOG_SHOWN, select: { id: true, at: true, entryEnc: true } });
  return rows.map((r) => ({ at: r.at, ...open<PrivateAccessBody>("HrPrivateCaseAccess", r.id, "entry", r.entryEnc) }));
}
