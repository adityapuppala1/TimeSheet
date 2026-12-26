/**
 * The background check of a joiner or an employee (programme phase 5 D16). Status, provider, note and report are for hr:manage with
 * hr:documents:sensitive; others with hr:view learn only that a check is kept. Never one's own: that is the 404 of an unknown person.
 * The note is sealed. CONCERN by itself changes nothing.
 */
import { randomUUID } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { hrBackgroundCheckSchema, permissions, type HrBackgroundCheckInput, type HrBackgroundCheckView, type HrBackgroundStatus, type HrChecklistAction, type HrJoiningSubject } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { AppError } from "../../middleware/error.js";
import { auditTx } from "../audit.service.js";
import type { HrHiringActor } from "../hr-approval-requests/approval-requests.service.js";
import { recordHrRecordView } from "../hr-access-report/record-views.js";
import { may, type HrViewer } from "../hr-approval-requests/views.js";
import { tickHrChecklistActions } from "../hr-checklists/checklist-actions.js";
import { hrChecklistToday } from "../hr-checklists/run-views.js";
import { checkHrUpload, hrDocumentFileName, normaliseHrUpload } from "../hr-documents/document-file.js";
import { lockHrDocumentTypeForUpload } from "../hr-documents/document-type.service.js";
import { hrOrgPersonOf, hrOrgTransaction, ipOf, loadHrOrgPeople } from "../hr-organisation/org-shared.js";
import { assertHrmsModuleEnabled } from "../hrms-settings.service.js";
import { assertUploadIsClean } from "../virus-scan.service.js";
import { addHrFileTx, hrCurrentDocument, storeHrFile, type HrFileOwner } from "./file-store.js";
import { openHrCheckNote, sealHrCheckNote } from "./secrets.js";
import { assertHrReads, hrJoiningChanged, hrJoiningNotFound, hrJoiningOwner, hrJoiningSubjectMeta, hrManages, loadHrJoiningPerson, lockHrJoiningPerson, type HrJoiningPerson } from "./shared.js";

type Tx = Prisma.TransactionClient;
const ENTITY = "HrBackgroundCheck";
export const HR_BACKGROUND_REPORT_CODE = "BACKGROUND_REPORT";
const FINISHED: readonly HrBackgroundStatus[] = ["CLEAR", "CONCERN", "NOT_NEEDED"];

const forbidden = () => new AppError(403, "A check is kept for this person. Only people who may see sensitive HR documents can open it.", { code: "HR_BACKGROUND_FORBIDDEN" });
const invalid = (message: string) => new AppError(422, message, { code: "HR_BACKGROUND_INVALID" });

export const seesHrBackgroundCheck = (viewer: HrViewer) => hrManages(viewer) && may(viewer, permissions.HR_DOCUMENTS_SENSITIVE);
const checkWhere = (p: HrJoiningPerson): Prisma.HrBackgroundCheckWhereInput => (p.userId === null ? { preJoinerId: p.preJoinerId } : { userId: p.userId });
const documentOwner = (p: HrJoiningPerson): HrFileOwner => (p.userId === null ? { preJoinerId: p.preJoinerId! } : { userId: p.userId });

async function personOf(viewer: HrHiringActor, kind: HrJoiningSubject, id: string): Promise<HrJoiningPerson> {
  assertHrReads(viewer);
  const person = await loadHrJoiningPerson(kind, id);
  if (person.userId === viewer.id) throw hrJoiningNotFound();
  return person;
}

const EMPTY: Omit<HrBackgroundCheckView, "can"> = { seen: 0, status: "NOT_STARTED", provider: "", agreed: false, note: "", report: null, updatedAt: null, updatedBy: null };

export async function getHrBackgroundCheck(viewer: HrHiringActor, kind: HrJoiningSubject, id: string): Promise<HrBackgroundCheckView> {
  const person = await personOf(viewer, kind, id);
  const row = await prisma.hrBackgroundCheck.findFirst({ where: checkWhere(person), select: { id: true, version: true, status: true, provider: true, agreedAt: true, noteEnc: true, reportDocumentId: true, updatedAt: true, updatedById: true } });
  if (!seesHrBackgroundCheck(viewer)) {
    if (!row) throw new AppError(404, "No background check is kept for this person.", { code: "HR_BACKGROUND_NOT_FOUND" });
    return { ...EMPTY, can: { see: false, edit: false } };
  }
  const can = { see: true, edit: person.open };
  if (!row) return { ...EMPTY, can };
  await recordHrRecordView(viewer, { area: "background", checkId: row.id, preJoinerId: person.preJoinerId, subjectUserId: person.userId });
  const [report, people] = await Promise.all([
    row.reportDocumentId === null ? null : prisma.hrDocument.findFirst({ where: { id: row.reportDocumentId, deletedAt: null, purgedAt: null }, select: { id: true, createdAt: true } }),
    loadHrOrgPeople(prisma, [row.updatedById])
  ]);
  return {
    seen: row.version,
    status: row.status as HrBackgroundStatus,
    provider: row.provider,
    agreed: row.agreedAt !== null,
    note: row.noteEnc === null ? "" : openHrCheckNote(row.id, row.noteEnc),
    report: report && { documentId: report.id, uploadedAt: report.createdAt.toISOString() },
    updatedAt: row.updatedAt.toISOString(),
    updatedBy: hrOrgPersonOf(people, row.updatedById),
    can
  };
}

async function assertEditor(actor: HrHiringActor, kind: HrJoiningSubject, id: string): Promise<HrJoiningPerson> {
  const person = await personOf(actor, kind, id);
  if (!seesHrBackgroundCheck(actor)) throw forbidden();
  await assertHrmsModuleEnabled("onboarding");
  if (!person.open) throw invalid("This is possible for a joiner who has accepted, or an active employee.");
  return person;
}

const ROW = { id: true, version: true, agreedAt: true, reportDocumentId: true } as const;
async function lockCheck(tx: Tx, person: HrJoiningPerson) {
  const found = await tx.hrBackgroundCheck.findFirst({ where: checkWhere(person), select: { id: true } });
  if (!found) return null;
  await tx.$queryRaw`SELECT id FROM \`HrBackgroundCheck\` WHERE id = ${found.id} FOR UPDATE`;
  return tx.hrBackgroundCheck.findUnique({ where: { id: found.id }, select: ROW });
}

export async function saveHrBackgroundCheck(actor: HrHiringActor, kind: HrJoiningSubject, id: string, body: unknown): Promise<HrBackgroundCheckView> {
  await assertEditor(actor, kind, id);
  const input: HrBackgroundCheckInput = hrBackgroundCheckSchema.parse(body);
  const person = await hrOrgTransaction(
    async (tx) => {
      const held = await lockHrJoiningPerson(tx, kind, id);
      const before = await lockCheck(tx, held);
      if ((before?.version ?? 0) !== input.seen) throw hrJoiningChanged();
      const checkId = before?.id ?? randomUUID();
      const data = {
        status: input.status,
        provider: input.provider,
        agreedAt: input.agreed ? (before?.agreedAt ?? new Date()) : null,
        noteEnc: input.note === "" ? null : sealHrCheckNote(checkId, input.note),
        updatedById: actor.id
      };
      if (before) await tx.hrBackgroundCheck.update({ where: { id: checkId }, data: { ...data, version: { increment: 1 } }, select: { id: true } });
      else await tx.hrBackgroundCheck.create({ data: { id: checkId, ...hrJoiningOwner(held), ...data }, select: { id: true } });
      await auditTx(tx, actor.id, "hr.background_check_updated", ENTITY, checkId, { ...hrJoiningSubjectMeta(held), fields: ["status", "provider", "agreed", "note"] }, ipOf(actor));
      return held;
    },
    // Two first saves at once.
    () => hrJoiningChanged()
  );
  const done: HrChecklistAction[] = FINISHED.includes(input.status) ? ["BACKGROUND_CHECK"] : [];
  await tickHrChecklistActions(person.userId === null ? { preJoinerId: person.preJoinerId! } : { userId: person.userId }, done);
  return getHrBackgroundCheck(actor, kind, id);
}

/** One report: a later one is the next version of the same document. The person does not see it (the type's hiddenFromPerson). */
export async function addHrBackgroundReport(actor: HrHiringActor, kind: HrJoiningSubject, id: string, upload: { buffer: Buffer; originalName: string }): Promise<HrBackgroundCheckView> {
  await assertEditor(actor, kind, id);
  await assertHrmsModuleEnabled("documents");
  const type = await prisma.hrDocumentType.findFirst({ where: { code: HR_BACKGROUND_REPORT_CODE, archivedAt: null }, select: { id: true } });
  if (!type) throw invalid("The document type for background reports is archived. Restore it in the document settings.");
  const { mime } = checkHrUpload(upload.buffer, upload.originalName);
  await assertUploadIsClean(upload.buffer, "HR document");
  const bytes = await normaliseHrUpload(upload.buffer, mime);
  try {
    await storeHrFile(bytes, (file) =>
      hrOrgTransaction(async (tx) => {
        const { name } = await lockHrDocumentTypeForUpload(tx, type.id);
        const person = await lockHrJoiningPerson(tx, kind, id);
        const check = await lockCheck(tx, person);
        if (!check?.agreedAt) throw invalid("Save the check with the person's agreement first.");
        const owner = documentOwner(person);
        await addHrFileTx(tx, file, {
          owner,
          typeId: type.id,
          fileName: hrDocumentFileName(name, hrChecklistToday(), mime),
          mime,
          uploadedBytes: upload.buffer.length,
          status: "NOT_REQUIRED",
          uploadedById: actor.id,
          replaces: await hrCurrentDocument(tx, owner, type.id)
        });
        await tx.hrBackgroundCheck.update({ where: { id: check.id }, data: { reportDocumentId: file.documentId, updatedById: actor.id, version: { increment: 1 } }, select: { id: true } });
        await auditTx(tx, actor.id, "hr.background_report_added", ENTITY, check.id, { ...hrJoiningSubjectMeta(person), documentId: file.documentId }, ipOf(actor));
        return true as const;
      })
    );
  } finally {
    bytes.fill(0);
  }
  return getHrBackgroundCheck(actor, kind, id);
}
