/**
 * WHAT: the pure helpers of the HR profile (spec 3.4 and C9; plan 2 D1, D2, D3, D10): the AAD every
 * EmployeeProfile ciphertext is bound to, the one display text each sensitive field has, and its mask.
 *
 * ONE DISPLAY PER FIELD. A reveal returns it, a PROFILE_SENSITIVE request stores it sealed as its
 * before and after values (Task 3), and the engine compares two of them to spot a value changed under
 * a pending request (HR_BEFORE_CHANGED). So it must be stable: the same input always gives the same
 * text. A bank change is ONE field (D3): "<account> · <IFSC> · <bank name> · <holder>" (U+00B7 with
 * single spaces; the shared schema refuses a bank name containing "·", and a holder name cannot
 * carry one, so the parts never blur).
 *
 * MASKS (D2). Every view masks every sensitive field for every viewer, the owner included:
 *   - bank: "XXXX" + the account's last 4 digits (never the IFSC, the bank or the holder);
 *   - dateOfBirth: "XXXX-MM-DD" (the year hidden; the birthday itself is on the celebrations card);
 *   - every other field: maskLast4 (at most min(4, half) trailing characters).
 * A mask never contains the whole value (the engine's checkedMask enforces the same rule).
 *
 * AAD (D1): { orgId, "EmployeeProfile", userId, field } with field "pan", "uan" or "bankAccount". The
 * orgId is always the tenant context's, passed in by the caller, never taken from input.
 */
import type { HrBankDetails, HrProfileSensitiveField, HrSensitiveChange } from "@timesheet/shared";
import { hrAadString, type HrAad } from "../../utils/hr-crypto.js";
import { maskLast4 } from "../hr-change/registry.js";

export const EMPLOYEE_PROFILE_ENTITY = "EmployeeProfile";

/** The EmployeeProfile columns stored encrypted, by their AAD field name. */
export type HrProfileCipherField = "pan" | "uan" | "esi" | "bankAccount";

/** The blind-index purpose of the bank account number (D10): hrBlindIndex(BANK_INDEX_PURPOSE, digitsOnly(account), orgId). */
export const BANK_INDEX_PURPOSE = "bankAccount";

const BANK_SEPARATOR = " · ";
const DATE_KEY = /^\d{4}-(\d{2}-\d{2})$/;

/** The AAD of one encrypted EmployeeProfile column. Throws (hrAadString) on an empty part or a "|". */
export function profileAad(orgId: string, userId: string, field: HrProfileCipherField): HrAad {
  const aad: HrAad = { orgId, entity: EMPLOYEE_PROFILE_ENTITY, id: userId, field };
  hrAadString(aad);
  return aad;
}

/** Every non-digit removed: the one normaliser of an account number for its last 4 and its blind index. */
export function digitsOnly(raw: string): string {
  return raw.replace(/\D/g, "");
}

/** "<account> · <IFSC> · <bank name> · <holder>": the display a reveal and a request's after/before use. */
export function bankDisplay(b: HrBankDetails): string {
  return [b.accountNumber, b.ifsc, b.bankName, b.accountHolderName].join(BANK_SEPARATOR);
}

/** The display text of a change's new value: bankDisplay for bank, the normalised value otherwise. */
export function sensitiveDisplay(change: HrSensitiveChange): string {
  return change.field === "bank" ? bankDisplay(change.value) : change.value;
}

/** bank: "XXXX" + the last 4 digits of the account (from a display); dateOfBirth: "XXXX-" + "MM-DD"; any other field: maskLast4. */
export function maskSensitive(field: HrProfileSensitiveField, display: string): string {
  if (field === "bank") {
    const account = digitsOnly(display.split(BANK_SEPARATOR)[0] ?? "");
    return maskLast4(account);
  }
  if (field === "dateOfBirth") {
    const match = DATE_KEY.exec(display);
    return match ? `XXXX-${match[1]}` : "XXXX";
  }
  return maskLast4(display);
}
