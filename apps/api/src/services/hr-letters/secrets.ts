/** The text and the pay of a staff letter as they are stored: AES with the HR field key, never a plain column (programme phase 5 D18). */
import type { Prisma } from "@prisma/client";
import { hrOfferPaySchema, type HrLetterPart, type HrOfferPay } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { requireTenantContext } from "../../config/tenant-context.js";
import { decryptHrField, encryptHrField } from "../../utils/hr-crypto.js";

type Tx = Prisma.TransactionClient;
/** `parts`: the letter as it was filled when it was issued. Not there on a draft. */
export interface HrStoredStaffLetter {
  body: string;
  parts?: HrLetterPart[];
}
const aad = (id: string, field: "letter" | "pay") => ({ orgId: requireTenantContext().orgId, entity: "HrLetter", id, field });

export const sealHrStaffLetter = (id: string, letter: HrStoredStaffLetter) => encryptHrField(JSON.stringify(letter), aad(id, "letter"));
export const sealHrStaffLetterPay = (id: string, pay: HrOfferPay | null) => (pay === null ? null : encryptHrField(JSON.stringify(pay), aad(id, "pay")));

/** null: erased. */
export async function openHrStaffLetter(id: string, db: Tx = prisma): Promise<{ letter: HrStoredStaffLetter; pay: HrOfferPay | null } | null> {
  const row = await db.hrLetter.findUnique({ where: { id }, select: { letterEnc: true, payEnc: true } });
  if (!row?.letterEnc) return null;
  const letter = JSON.parse(decryptHrField(row.letterEnc, aad(id, "letter"))) as HrStoredStaffLetter;
  return { letter, pay: row.payEnc === null ? null : hrOfferPaySchema.parse(JSON.parse(decryptHrField(row.payEnc, aad(id, "pay")))) };
}
