/** Proofs of tax claims: opened by the person or by whoever checks them, and by nobody else, also not by whoever prepares or approves salary. */
import { prisma } from "../../config/prisma.js";
import { HR_SALARY_FILE_ENTITY } from "../hr-documents/document-store.js";
import { readHrSupportFile, removeShreddedHrSupportFiles, STORED_HR_SUPPORT_FILE } from "../hr-support/files.js";
import { sameUserId } from "../hr-change/eligibility.js";
import { assertEmployeeById } from "../people-visibility.service.js";
import { requireRight } from "./access.js";
import { salaryAudit, salaryNotFound, type SalaryActor } from "./core.js";

type OpenedFile = { bytes: Buffer; mime: string; name: string };
/** `allowed` is asked before anything is read or written down, and the opening is on record before a byte is sent. */
async function openProof(actor: SalaryActor, id: string, allowed: (declaration: { id: string; userId: string }) => boolean, action: string): Promise<OpenedFile> {
  const file = await prisma.hrSalaryProof.findFirst({ where: { id, shreddedAt: null }, select: { ...STORED_HR_SUPPORT_FILE, declarationId: true } });
  const declaration = file && (await prisma.hrSalaryDeclaration.findFirst({ where: { id: file.declarationId, erasedAt: null }, select: { id: true, userId: true, taxYear: true } }));
  if (!file || !declaration || !allowed(declaration)) throw salaryNotFound();
  await salaryAudit(prisma, actor, action, "HrSalaryDeclaration", declaration.id, { subjectUserId: declaration.userId, year: declaration.taxYear, fileId: file.id });
  const opened = await readHrSupportFile(file, HR_SALARY_FILE_ENTITY);
  if (opened === null) throw salaryNotFound();
  return opened;
}
export async function openMyTaxProof(actor: SalaryActor, id: string): Promise<OpenedFile> {
  await assertEmployeeById(actor.id);
  return openProof(actor, id, (d) => sameUserId(d.userId, actor.id), "own_proof_opened");
}
/** Never the reader's own: that is under "My tax". */
export async function openTaxProof(actor: SalaryActor, declarationId: string, id: string): Promise<OpenedFile> {
  await requireRight(actor, "proofs");
  return openProof(actor, id, (d) => d.id === declarationId && !sameUserId(d.userId, actor.id), "proof_opened");
}

/** The bytes first, then the row. */
export const sweepShreddedSalaryProofs = () =>
  removeShreddedHrSupportFiles(
    (afterId, take) => prisma.hrSalaryProof.findMany({ where: { id: { gt: afterId }, shreddedAt: { not: null }, storageKey: { not: null } }, orderBy: { id: "asc" }, take, select: { id: true, storageKey: true } }),
    (id) => prisma.hrSalaryProof.deleteMany({ where: { id, shreddedAt: { not: null } } })
  );
