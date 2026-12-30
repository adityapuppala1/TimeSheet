/**
 * The bank list pays today's account of a person. The approver saw the one of the day the month was worked out, as a keyed mark. When they
 * differ, or it can't be told, nothing is made until somebody else than the person confirms it with a reason.
 */
import type { EmployeeProfile } from "@prisma/client";
import type { HrSalaryFileMake } from "@timesheet/shared";
import { requireTenantContext } from "../../config/tenant-context.js";
import { AppError } from "../../middleware/error.js";
import { decryptHrField, getHrKeyRing, hrBlindIndexCandidates, type HrKeyRing } from "../../utils/hr-crypto.js";
import { sameUserId } from "../hr-change/eligibility.js";
import { BANK_INDEX_PURPOSE, digitsOnly, profileAad, type HrProfileCipherField } from "../hr-profile/profile-fields.js";
import { markOf, salaryChanged, salaryOwn, type SalaryActor } from "./core.js";
import type { PaidPerson } from "./outputs.js";

/** A number that can't be read refuses the whole file: an empty place would go unnoticed. */
export function wholeNumber(payload: string | null, userId: string, field: HrProfileCipherField, ring: HrKeyRing): string | null {
  if (payload === null) return null;
  try {
    return decryptHrField(payload, profileAad(requireTenantContext().orgId, userId, field), ring);
  } catch {
    throw new AppError(503, "The numbers of some people can't be read right now. Try again later.", { code: "HR_SALARY_NUMBERS_UNREADABLE" });
  }
}

type Account = Pick<EmployeeProfile, "bankAccountEnc" | "bankIfsc">;
interface Now {
  userId: string;
  digits: string | null;
  ifsc: string | null;
}
/** Every version of the key is tried, so a move to a new key changes nothing. An approved mark of a key that is gone can't be compared, and that is not "the same". */
function isApproved({ digits, ifsc }: Now, approved: PaidPerson["paidTo"], ring: HrKeyRing): boolean {
  // Results from before the IFSC was kept have none: that is not "the same" either.
  if (approved.ifsc === undefined || approved.ifsc !== ifsc) return false;
  if (approved.bank === null || digits === null) return approved.bank === digits;
  return hrBlindIndexCandidates(BANK_INDEX_PURPOSE, digits, requireTenantContext().orgId, ring).includes(approved.bank);
}

/** Whose account has to be confirmed. `confirmed`: what the actor says about it; it counts for the very accounts they were told about. */
export function changedAccounts(actor: SalaryActor, salt: string, people: readonly PaidPerson[], profiles: ReadonlyMap<string, Account>, names: (userId: string) => string, confirmed: HrSalaryFileMake["accounts"], ring: HrKeyRing = getHrKeyRing()): string[] {
  const changed = people.flatMap((p): Now[] => {
    if (p.result.netPay <= 0n) return [];
    const profile = profiles.get(p.userId);
    const number = wholeNumber(profile?.bankAccountEnc ?? null, p.userId, "bankAccount", ring);
    const now: Now = { userId: p.userId, digits: number === null || digitsOnly(number) === "" ? null : digitsOnly(number), ifsc: profile?.bankIfsc ?? null };
    return isApproved(now, p.paidTo, ring) ? [] : [now];
  });
  if (changed.length === 0) return [];
  changed.sort((a, b) => a.userId.localeCompare(b.userId));
  const seen = markOf(salt, changed.map((c) => [c.userId, c.digits, c.ifsc]));
  if (confirmed === null) {
    throw new AppError(409, "The bank account of some people is not the one the approver saw, or that can't be told. Check each of them with the person, then confirm it with a reason. Nobody confirms their own.", {
      code: "HR_SALARY_ACCOUNTS_CHANGED",
      details: { seen, people: changed.map((c) => ({ userId: c.userId, name: names(c.userId) })) }
    });
  }
  if (changed.some((c) => sameUserId(c.userId, actor.id))) throw salaryOwn("Your own bank account is one of those that changed. Another person has to make this file.");
  if (confirmed.seen !== seen) throw salaryChanged();
  return changed.map((c) => c.userId);
}
