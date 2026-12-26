/**
 * The pay and the letter of an offer version, and the pay range of a requisition, as they are stored: AES with the HR field key, never a
 * plain column (programme phase 4 D15). Nothing else encrypts or reads them. Without keys every door here is 503 HR_KEYS_MISSING.
 */
import type { Prisma } from "@prisma/client";
import { hrOfferPaySchema, hrPayRangeSchema, type HrLetterPart, type HrOfferPay, type HrPayRange } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { requireTenantContext } from "../../config/tenant-context.js";
import { decryptHrField, encryptHrField } from "../../utils/hr-crypto.js";

type Tx = Prisma.TransactionClient;
/** `parts`: the letter as it was filled when its version was submitted. Meaningless on a draft. */
export interface HrStoredLetter {
  body: string;
  parts?: HrLetterPart[];
}

const aad = (entity: "HrOfferVersion" | "HrRequisition", id: string, field: "pay" | "letter" | "budget") => ({ orgId: requireTenantContext().orgId, entity, id, field });
const seal = (value: unknown, at: ReturnType<typeof aad>) => encryptHrField(JSON.stringify(value), at);

export const sealHrPay = (versionId: string, pay: HrOfferPay) => seal(pay, aad("HrOfferVersion", versionId, "pay"));
export const sealHrLetter = (versionId: string, letter: HrStoredLetter) => seal(letter, aad("HrOfferVersion", versionId, "letter"));
export const sealHrBudget = (requisitionId: string, budget: HrPayRange) => seal(budget, aad("HrRequisition", requisitionId, "budget"));

/** null: erased. */
export async function openHrOfferVersion(versionId: string, db: Tx = prisma): Promise<{ pay: HrOfferPay; letter: HrStoredLetter } | null> {
  const row = await db.hrOfferVersion.findUnique({ where: { id: versionId }, select: { payEnc: true, letterEnc: true } });
  if (!row?.payEnc || !row.letterEnc) return null;
  const pay = hrOfferPaySchema.parse(JSON.parse(decryptHrField(row.payEnc, aad("HrOfferVersion", versionId, "pay"))));
  return { pay, letter: JSON.parse(decryptHrField(row.letterEnc, aad("HrOfferVersion", versionId, "letter"))) as HrStoredLetter };
}

export async function openHrBudget(requisitionId: string, db: Tx = prisma): Promise<HrPayRange | null> {
  const row = await db.hrRequisition.findUnique({ where: { id: requisitionId }, select: { budgetEnc: true } });
  if (!row?.budgetEnc) return null;
  return hrPayRangeSchema.parse(JSON.parse(decryptHrField(row.budgetEnc, aad("HrRequisition", requisitionId, "budget"))));
}
