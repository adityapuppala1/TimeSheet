/** Pure words and rules of the tax screens. No tax is worked out here: every figure is shown as the server sent it. No claim, limit or rate is known here. */
import {
  HR_SALARY_TAX_REGIME_LABELS,
  type HrSalaryClaimOffer,
  type HrSalaryClaimState,
  type HrSalaryClaimView,
  type HrSalaryDeclarationInput,
  type HrSalaryPreviousLeaving,
  type HrSalaryPreviousView,
  type HrSalaryTaxRegime
} from "@timesheet/shared";
import { dayName, inr, monthName, paiseText, typedPaise } from "./hr-salary";

/** "2027-04" as "2027-28". */
export const taxYearName = (year: string): string => `${year.slice(0, 4)}-${String((Number(year.slice(0, 4)) + 1) % 100).padStart(2, "0")}`;
export const taxYearStart = (year: string): string => `${year}-01`;
export const taxYearEnd = (year: string): string => `${Number(year.slice(0, 4)) + 1}-03-31`;

export const CLAIM_TONE: Record<HrSalaryClaimState, "muted" | "info" | "warning" | "success" | "destructive"> = { WAITING: "info", ACCEPTED: "success", PARTLY: "warning", REFUSED: "destructive" };

/** The same for everybody who reads it, and true whatever was chosen. */
export const CHANGE_COUNTS_TEXT = "A change counts from the next salary run. Months already approved don't change.";
export const PROOF_PRIVACY_TEXT = "A proof can show health or family details. Upload only what proves the amount.";
export const PROOF_READING_TEXT = "A proof can show health or family details. Read it only to check the amount.";
export const DAYS_WHO_TEXT = "Somebody named under Salary set-up enters the days, and a second person approves them.";
export const RULES_WHO_TEXT = "The owner of the platform enters and approves the legal rules. Ask HR when that will be.";

export function daysText(lastDay: string | null, provenFrom: string | null): string[] {
  return [
    ...(lastDay ? [`Last day for changes: ${dayName(lastDay)}.`] : []),
    ...(provenFrom ? [`From the salary of ${monthName(provenFrom)}, only accepted claims count.`] : [])
  ];
}

/** What a regime says about a claim, in one line. */
export function offerText(offer: HrSalaryClaimOffer | undefined, regime: HrSalaryTaxRegime): string | null {
  const side = offer?.regimes[regime];
  const name = HR_SALARY_TAX_REGIME_LABELS[regime].toLowerCase();
  if (!offer) return null;
  if (!side) return `The rules of the ${name} don't name this.`;
  if (!side.allowed) return `It does not count in the ${name}.`;
  return side.limit === null ? null : `In the ${name} it counts up to ${inr(side.limit)} a year, all lines of this claim together.`;
}

/** What may be declared under a regime: only what its approved entry names. */
export const offersFor = (offers: readonly HrSalaryClaimOffer[], regime: HrSalaryTaxRegime): HrSalaryClaimOffer[] => offers.filter((o) => o.regimes[regime] !== null);

export const sizeText = (bytes: number): string => (bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / (1024 * 1024)).toFixed(1)} MB`);

/** What somebody typed as an amount, as the server takes it. Anything else goes as typed, so the server's rule refuses it. */
export function amountSent(text: string): string {
  const paise = typedPaise(text);
  return paise === null ? text.trim() : paiseText(paise);
}
/** "48250.00" as somebody would type it. */
export const amountTyped = (text: string): string => text.replace(/\.00$/, "");

export type ClaimInput = HrSalaryDeclarationInput["claims"][number];
export type EmployerInput = HrSalaryDeclarationInput["previous"][number];
/** A line as it is stored, to be sent again unchanged: it keeps its decision. */
export const claimSent = (c: HrSalaryClaimView): ClaimInput => ({ id: c.id, code: c.code, amount: c.declared, note: c.note, landlord: c.landlord });
export const employerSent = (p: HrSalaryPreviousView): EmployerInput => ({ id: p.id, employer: p.employer, from: p.from, to: p.to, taxable: p.taxable, professionalTax: p.professionalTax, taxDeducted: p.taxDeducted });
/** What a decision is about: everything sent but the id and the note. */
const decidedPart = (line: ClaimInput | EmployerInput): string =>
  JSON.stringify("code" in line ? [line.code, line.amount, line.landlord && [line.landlord.name, line.landlord.pan, line.landlord.address]] : [line.employer, line.from, line.to, line.taxable, line.professionalTax, line.taxDeducted]);
/** The server keeps a decided line as it is: other figures become a new line. Known here only so that the person is asked first. */
export const becomesNewLine = (line: HrSalaryClaimView | HrSalaryPreviousView, next: ClaimInput | EmployerInput): boolean =>
  line.decidedAt !== null && decidedPart("code" in line ? claimSent(line) : employerSent(line)) !== decidedPart(next);
/**
 * The server's exception: a claim lowered to what HR accepted, or less, with nothing else changed, stays accepted on the new line. Not where
 * only a professional's confirmed amount counts (house rent): that was worked out from what was declared.
 */
export function keepsDecision(line: HrSalaryClaimView | HrSalaryPreviousView, next: ClaimInput | EmployerInput): boolean {
  if (!("code" in line) || !("code" in next) || line.confirmedOnly || line.accepted === null) return false;
  const [now, accepted] = [typedPaise(next.amount), typedPaise(line.accepted)];
  if (now === null || accepted === null || now > accepted) return false;
  return decidedPart({ ...next, amount: "" }) === decidedPart({ ...claimSent(line), amount: "" });
}
/** The ids of the lines that are to take the place of checked ones. */
export const replacementIds = (leaving: readonly HrSalaryPreviousLeaving[]): Set<string> => new Set(leaving.flatMap((l) => l.replacedBy ?? []));
/** The list with one line added or replaced. */
export const withLine = <T extends { id: string | null }>(lines: readonly T[], line: T): T[] => (line.id === null ? [...lines, line] : lines.map((l) => (l.id === line.id ? line : l)));
