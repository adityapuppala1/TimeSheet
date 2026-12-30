/** The documents of a plan and the insurance cards. Sealed like every HR file (hr-support/files.ts). */
import type { Prisma } from "@prisma/client";
import { hrVersionSchema, type HrBenefitFileView } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { HR_BENEFIT_FILE_ENTITY } from "../hr-documents/document-store.js";
import { hrOrgTransaction } from "../hr-organisation/org-shared.js";
import { readHrSupportFile, STORED_HR_SUPPORT_FILE, withHrSupportFiles, type HeldHrSupportFile, type HrSupportUpload } from "../hr-support/files.js";
import { assertHrKeysReady, openHrText, sealHrText } from "../hr-support/seal.js";
import { assertModule } from "../module-access.service.js";
import { assertBenefitDesk, assertNotOwnBenefit, auditBenefit, benefitNotFound, benefitState, benefitToday, lockBenefitPlan, lockChoice, runsBenefits, type HrBenefitActor, type Tx } from "./core.js";
import { loadBenefitPeople, planOf, ruleProblem } from "./rules.js";

const FILES_PER_PLAN = 10;
const FILE_LIST = { id: true, planId: true, enrolmentId: true, nameEnc: true, mime: true, sizeBytes: true } as const;
type Listed = Prisma.HrBenefitFileGetPayload<{ select: typeof FILE_LIST }>;
const fileView = (f: Listed): HrBenefitFileView => ({ id: f.id, name: openHrText("HrBenefitFile", f.id, "name", f.nameEnc) ?? "file", mime: f.mime, sizeBytes: f.sizeBytes });

export async function planFiles(planIds: readonly string[]): Promise<Map<string, HrBenefitFileView[]>> {
  const rows = await prisma.hrBenefitFile.findMany({ where: { planId: { in: [...planIds] }, shreddedAt: null }, select: FILE_LIST, orderBy: [{ createdAt: "asc" }, { id: "asc" }] });
  const out = new Map<string, HrBenefitFileView[]>();
  for (const f of rows) out.set(f.planId!, [...(out.get(f.planId!) ?? []), fileView(f)]);
  return out;
}
export async function cardFiles(enrolmentIds: readonly string[]): Promise<Map<string, { id: string; name: string }>> {
  const rows = await prisma.hrBenefitFile.findMany({ where: { enrolmentId: { in: [...enrolmentIds] }, shreddedAt: null }, select: FILE_LIST });
  return new Map(rows.map((f) => [f.enrolmentId!, { id: f.id, name: fileView(f).name }]));
}

/** Unreadable at once; the worker removes the bytes. */
export const shredBenefitFilesTx = (tx: Tx, where: Prisma.HrBenefitFileWhereInput, now: Date = new Date()) =>
  tx.hrBenefitFile.updateMany({ where: { AND: [where, { shreddedAt: null }] }, data: { nameEnc: null, sha256: null, dataKeyEnc: null, shreddedAt: now } });

type Owner = { planId: string } | { enrolmentId: string; userId: string };
const rowOf = ({ id, name, mime, sizeBytes, sha256, storageKey, dataKeyEnc }: HeldHrSupportFile, owner: Owner, actor: HrBenefitActor) => ({ id, ...owner, nameEnc: sealHrText("HrBenefitFile", id, "name", name), mime, sizeBytes, sha256, storageKey, dataKeyEnc, uploadedById: actor.id });

export async function uploadPlanFile(actor: HrBenefitActor, planId: string, body: unknown, upload: HrSupportUpload): Promise<void> {
  assertBenefitDesk(actor);
  const { version } = hrVersionSchema.parse(body);
  assertHrKeysReady();
  const check = async (tx: Tx) => {
    const plan = await lockBenefitPlan(tx, planId, version);
    if ((await tx.hrBenefitFile.count({ where: { planId, shreddedAt: null } })) >= FILES_PER_PLAN) throw benefitState(`A plan can have ${FILES_PER_PLAN} documents. Remove one first.`);
    return plan;
  };
  // Refused before the file is stored, and once more with it.
  await hrOrgTransaction(check);
  await withHrSupportFiles([upload], HR_BENEFIT_FILE_ENTITY, (held) =>
    hrOrgTransaction(async (tx) => {
      const plan = await check(tx);
      await held.attachTx(tx);
      const [file] = held.files;
      await tx.hrBenefitFile.create({ data: rowOf(file!, { planId }, actor), select: { id: true } });
      await tx.hrBenefitPlan.update({ where: { id: planId }, data: { version: plan.version + 1, updatedById: actor.id }, select: { id: true } });
      await auditBenefit(tx, actor, "plan_file_added", "HrBenefitPlan", planId, { fileId: file!.id });
    })
  );
}
/** A new card takes the place of the one before. */
export async function uploadCard(actor: HrBenefitActor, choiceId: string, body: unknown, upload: HrSupportUpload): Promise<string> {
  assertBenefitDesk(actor);
  const { version } = hrVersionSchema.parse(body);
  assertHrKeysReady();
  const check = async (tx: Tx) => {
    const row = await lockChoice(tx, choiceId, version);
    assertNotOwnBenefit(actor, row.userId);
    if (row.status !== "APPROVED" || row.choice !== "ENROL") throw benefitState("A card belongs to an approved cover.");
    return row;
  };
  await hrOrgTransaction(check);
  return withHrSupportFiles([upload], HR_BENEFIT_FILE_ENTITY, (held) =>
    hrOrgTransaction(async (tx) => {
      const { userId, version: seen } = await check(tx);
      await held.attachTx(tx);
      await shredBenefitFilesTx(tx, { enrolmentId: choiceId });
      const [file] = held.files;
      await tx.hrBenefitFile.create({ data: rowOf(file!, { enrolmentId: choiceId, userId }, actor), select: { id: true } });
      await tx.hrBenefitEnrolment.update({ where: { id: choiceId }, data: { version: seen + 1 }, select: { id: true } });
      await auditBenefit(tx, actor, "card_added", "HrBenefitEnrolment", choiceId, { subjectUserId: userId, fileId: file!.id });
      return userId;
    })
  );
}
export async function removeBenefitFile(actor: HrBenefitActor, fileId: string): Promise<void> {
  assertBenefitDesk(actor);
  await hrOrgTransaction(async (tx) => {
    const file = await tx.hrBenefitFile.findFirst({ where: { id: fileId, shreddedAt: null }, select: { planId: true, enrolmentId: true, userId: true } });
    if (!file) throw benefitNotFound();
    if (file.userId !== null) assertNotOwnBenefit(actor, file.userId);
    await shredBenefitFilesTx(tx, { id: fileId });
    const [entity, id] = file.planId === null ? ["HrBenefitEnrolment", file.enrolmentId!] : ["HrBenefitPlan", file.planId];
    await auditBenefit(tx, actor, "file_removed", entity, id, { fileId, ...(file.userId === null ? {} : { subjectUserId: file.userId }) });
  });
}

/** A plan's document is for whoever has chosen the plan or may choose it, whatever their length of service. */
async function maySeePlan(actor: HrBenefitActor, planId: string): Promise<boolean> {
  if ((await prisma.hrBenefitEnrolment.count({ where: { userId: actor.id, planId } })) > 0) return true;
  const [row, { people, under }] = await Promise.all([prisma.hrBenefitPlan.findUnique({ where: { id: planId } }), loadBenefitPeople(prisma, actor.id)]);
  const [person] = people;
  if (!row || !person || row.archivedAt !== null) return false;
  return ruleProblem({ ...planOf(row).rules, minServiceMonths: 0 }, person, under, benefitToday()) === null;
}

/** A card: its person, and the desk. The desk's opening is on record before anything is sent. */
export async function openBenefitFile(actor: HrBenefitActor, fileId: string): Promise<{ bytes: Buffer; mime: string; name: string }> {
  const file = await prisma.hrBenefitFile.findFirst({ where: { id: fileId, shreddedAt: null }, select: { ...STORED_HR_SUPPORT_FILE, planId: true, enrolmentId: true, userId: true } });
  if (!file) throw benefitNotFound();
  const own = file.planId === null ? file.userId === actor.id : !runsBenefits(actor);
  if (own ? file.planId !== null && !(await maySeePlan(actor, file.planId)) : !runsBenefits(actor)) throw benefitNotFound();
  assertModule(actor, own ? "benefits.mine" : "benefits.desk");
  if (file.enrolmentId !== null && !own) await auditBenefit(prisma, actor, "card_opened", "HrBenefitEnrolment", file.enrolmentId, { subjectUserId: file.userId, fileId });
  const opened = await readHrSupportFile(file, HR_BENEFIT_FILE_ENTITY);
  if (!opened) throw benefitNotFound();
  return opened;
}
