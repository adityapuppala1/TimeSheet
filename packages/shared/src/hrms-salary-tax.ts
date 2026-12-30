/**
 * Salary and tax, step 2: the person's own tax page (regime, comparison, declaration, proofs) and the desk where proofs are checked.
 * Under /api/hr/salary/me/tax and /api/hr/salary/declarations. Plan: docs/superpowers/plans/2026-12-28-salary-and-tax.md, Part 2.
 *
 * Every amount is rupee TEXT ("48250.00"). A tax year is named by its first month: "2027-04" is April 2027 to March 2028. No rate, limit or
 * name of a claim is known here: they come from the approved dated entries only.
 */
import { z } from "zod";
import type { HrOrgPerson } from "./hrms-organisation.js";
import type { HrSalaryLine } from "./hrms-salary.js";

const id = z.string().regex(/^[A-Za-z0-9_-]{1,191}$/, "Load the page again.");
const seen = z.number().int().min(1);
const required = (message: string, max: number) => z.string().trim().min(1, message).max(max, `Keep this to ${max} characters or fewer.`);
const optional = (max: number) => z.string().trim().max(max, `Keep this to ${max} characters or fewer.`);
const isRealDay = (text: string) => {
  const at = new Date(`${text}T00:00:00.000Z`);
  return !Number.isNaN(at.getTime()) && at.toISOString().slice(0, 10) === text;
};
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Choose a date.").refine(isRealDay, "Choose a date.");
const amount = z.string().regex(/^\d{1,11}(\.\d{1,2})?$/, "Enter an amount like 25000 or 1250.50.");
const aboveZero = amount.refine((text) => /[1-9]/.test(text), "Enter an amount above zero.");
export const hrSalaryTaxYearSchema = z.string().regex(/^2\d{3}-04$/, "Choose a tax year.");

/* ---------- Words the screens show ---------- */

export const HR_SALARY_TAX_NO_ADVICE = "This is a sum, not advice. It recommends nothing. Ask a tax adviser if you are not sure.";
/** Beside every place where somebody declares something. */
export const HR_SALARY_TAX_CONFIRMED_TEXT = "The program can't work this one out: its official rules are not confirmed yet. It counts only once HR has entered an amount that a payroll professional has confirmed.";
/** `waits` of a line that nobody has decided: why it doesn't count, whatever the month. */
export const HR_SALARY_TAX_REFUSED_BEFORE = "HR didn't accept all of something of the same kind in this tax year, so this counts only once HR has accepted it.";
export const HR_SALARY_TAX_UNLIKELY = "The tax and professional tax deducted there are unusually high for the salary there, so they count only once HR has accepted them.";
export const HR_SALARY_TAX_CHANGE_WAITS = "HR has checked other figures of this employer. Those count until HR has decided about this change.";
export const HR_SALARY_TAX_LEAVING = "This is to be taken out or replaced. HR has checked it, so it counts until HR has decided about that.";
export const HR_SALARY_TAX_FIGURES_OFF = "Figures from your salary are not shown: your company has not opened salary results to employees.";

export const hrSalaryTaxRegimes = ["NEW", "OLD"] as const;
export type HrSalaryTaxRegime = (typeof hrSalaryTaxRegimes)[number];
export const HR_SALARY_TAX_REGIME_LABELS: Record<HrSalaryTaxRegime, string> = { NEW: "New regime", OLD: "Old regime" };

/** WAITING: nobody has checked it since the last change. PARTLY: less than was declared counts. */
export const hrSalaryClaimStates = ["WAITING", "ACCEPTED", "PARTLY", "REFUSED"] as const;
export type HrSalaryClaimState = (typeof hrSalaryClaimStates)[number];
export const HR_SALARY_CLAIM_STATE_LABELS: Record<HrSalaryClaimState, string> = { WAITING: "Not checked yet", ACCEPTED: "Accepted", PARTLY: "Accepted in part", REFUSED: "Refused" };

/** Claims the program itself gives a meaning. Every other code comes from the approved entries alone. */
export const HR_SALARY_HOUSE_RENT_CLAIM = "HOUSE_RENT";
export const HR_SALARY_HOUSE_LOSS_CLAIM = "HOUSE_LOSS";

/* ---------- The person ---------- */

/** `seen`: the version on the screen, 0 while there is no declaration for the year. */
const seenOrNew = z.number().int().min(0);
export const hrSalaryTaxChoiceSchema = z.strictObject({ year: hrSalaryTaxYearSchema, seen: seenOrNew, regime: z.enum(hrSalaryTaxRegimes) });

/** How many lines and files one declaration may hold. A limit of the program, not of the law. */
export const HR_SALARY_TAX_MOST = { claims: 40, employers: 10, proofs: 10 } as const;

const claimInput = z.strictObject({
  /** null: a new one. */
  id: id.nullable(),
  code: z.string().regex(/^[A-Z0-9_]{1,40}$/, "Choose a claim."),
  /** For the whole tax year. */
  amount: aboveZero,
  note: optional(300),
  /** For house rent, and only there. */
  landlord: z.strictObject({ name: required("Name the landlord.", 120), pan: z.string().trim().toUpperCase().regex(/^[A-Z]{5}\d{4}[A-Z]$/, "A PAN has five letters, four digits and a letter.").nullable(), address: required("Enter the address of the home.", 300) }).nullable()
});
const employerInput = z
  .strictObject({
    id: id.nullable(),
    employer: required("Name the employer.", 120),
    from: day,
    to: day,
    /** Taxable salary there in this tax year, before the standard deduction, and what was deducted. */
    taxable: amount,
    professionalTax: amount,
    taxDeducted: amount
  })
  .refine((e) => e.from <= e.to, { path: ["to"], message: "The last day is before the first day." });
/**
 * Always the whole declaration: a line that is not in it is withdrawn. A line that is sent unchanged keeps what was decided about it. A
 * decided line that is sent with other figures is withdrawn as it stands, with its proofs, and a new line with another id takes its place.
 */
export const hrSalaryDeclarationSchema = z.strictObject({
  year: hrSalaryTaxYearSchema,
  seen: seenOrNew,
  claims: z.array(claimInput).max(HR_SALARY_TAX_MOST.claims, `List up to ${HR_SALARY_TAX_MOST.claims} claims.`),
  previous: z.array(employerInput).max(HR_SALARY_TAX_MOST.employers, `List up to ${HR_SALARY_TAX_MOST.employers} employers.`)
});
export type HrSalaryDeclarationInput = z.infer<typeof hrSalaryDeclarationSchema>;
export type HrSalaryLandlord = NonNullable<z.infer<typeof claimInput>["landlord"]>;

/** The form beside the file: which line it proves. */
export const hrSalaryProofSchema = z.strictObject({ year: hrSalaryTaxYearSchema, seen, itemId: id });
export const hrSalaryProofRemoveSchema = z.strictObject({ seen });

export interface HrSalaryProofView {
  id: string;
  name: string;
  mime: string;
  sizeBytes: number;
  addedAt: string;
}
interface LineView {
  id: string;
  state: HrSalaryClaimState;
  /** Why it was refused or accepted in part. */
  reason: string;
  /** The payroll professional who confirmed the amount of a claim with `confirmedOnly`. */
  confirmedBy: string | null;
  decidedAt: string | null;
  /** Not decided, and it can't count before it is: the sentence to show. null: nothing special holds it back. */
  waits: string | null;
  proofs: HrSalaryProofView[];
}
export interface HrSalaryClaimView extends LineView {
  code: string;
  label: string;
  declared: string;
  /** null: not decided. With a decision from before the last proof it stays until the next one. */
  accepted: string | null;
  note: string;
  landlord: HrSalaryLandlord | null;
  /** Counts only as an amount a professional has confirmed: show HR_SALARY_TAX_CONFIRMED_TEXT. */
  confirmedOnly: boolean;
}
export interface HrSalaryPreviousView extends LineView {
  employer: string;
  from: string;
  to: string;
  taxable: string;
  professionalTax: string;
  taxDeducted: string;
  /** Why HR didn't accept the last wish to take this out or change it. null: there was none. */
  changeRefused: string | null;
}
/** HR has decided about it, and the person wants it out. Its figures count until HR accepts that. */
export interface HrSalaryPreviousLeaving extends HrSalaryPreviousView {
  /** The line in `previous` that takes its place. null: it is to be taken out. */
  replacedBy: string | null;
}
/** A claim the approved entries name, with what each regime says. null: that regime's entry doesn't name it, so it can't be declared there. */
export interface HrSalaryClaimOffer {
  code: string;
  label: string;
  confirmedOnly: boolean;
  regimes: Record<HrSalaryTaxRegime, { allowed: boolean; limit: string | null } | null>;
}
interface YearView {
  year: string;
  /** The version to send back. 0: there is no declaration yet. */
  seen: number;
  /** The last day for changes, and the first salary month in which only accepted claims count. null: not set. */
  lastDay: string | null;
  provenFrom: string | null;
  regime: HrSalaryTaxRegime;
  /** null: nobody chose, so the new regime applies. */
  chosenOn: string | null;
  claims: HrSalaryClaimView[];
  previous: HrSalaryPreviousView[];
  /** Not part of what is sent. To take the wish back, send the line in `previous` again as it is. */
  previousLeaving: HrSalaryPreviousLeaving[];
}
export interface HrSalaryMyTax extends YearView {
  notChecked: string | null;
  /** The last day for this person, when their declaration is open beyond `lastDay`. null or absent: `lastDay` holds. */
  openUntil?: string | null;
  /** This year's, and earlier ones with a declaration. */
  years: string[];
  /** Can the person still change something, and why not. */
  open: boolean;
  closedReason: string | null;
  /** Regimes whose rules are approved for this year. */
  regimes: HrSalaryTaxRegime[];
  offers: HrSalaryClaimOffer[];
  /** The tax so far, from the approved months of the year. null with `figuresHidden` when the company has not opened results to employees. */
  figures: {
    months: number;
    /** The last approved month. */
    upTo: string | null;
    /** Deducted here, and by earlier employers as far as it counts. */
    taxDeducted: string;
    /** For the whole year, as the last approved month estimated it. null: no approved month yet. */
    yearTax: string | null;
  } | null;
  figuresHidden: string | null;
}

export interface HrSalaryTaxSide {
  regime: HrSalaryTaxRegime;
  /** Why this side can't be worked out. The others below are empty then. */
  problem: string | null;
  steps: Array<HrSalaryLine & { how: string }>;
  tax: string | null;
}
/** Both regimes on the person's own figures. It never says which is better. */
export interface HrSalaryTaxCompare {
  year: string;
  notChecked: string | null;
  noAdvice: string;
  /** What the sums rest on, in sentences. */
  basis: string[];
  sides: HrSalaryTaxSide[];
}

/* ---------- The desk where proofs are checked ---------- */

export const hrSalaryDeclarationsQuerySchema = z.strictObject({
  year: hrSalaryTaxYearSchema.optional(),
  /** Default: only declarations with something that waits. */
  all: z.literal("1").optional(),
  q: z.string().trim().max(100).optional(),
  page: z.string().regex(/^\d{1,4}$/, "Choose a page.").optional()
});
export interface HrSalaryDeclarationRow {
  id: string;
  person: HrOrgPerson | null;
  employeeCode: string | null;
  /** Lines nobody has decided, and how many of them have a proof. */
  waiting: number;
  waitingWithProof: number;
  /** The person asked to take out or change an earlier employer HR has decided about. */
  changeWaits: boolean;
  /** Something nobody has checked counts in the next salary. */
  countsUnchecked: boolean;
  submittedAt: string | null;
}
export interface HrSalaryDeclarationList {
  year: string;
  /** Tax years in which somebody other than the reader has a declaration, and always the present one. The newest first. */
  years: string[];
  lastDay: string | null;
  provenFrom: string | null;
  items: HrSalaryDeclarationRow[];
  total: number;
  page: number;
}
/** No result, no agreed pay and no tax: only what the person declared. */
export interface HrSalaryDeclarationView extends YearView {
  id: string;
  notChecked: string | null;
  person: HrOrgPerson | null;
  /** Open for this person beyond the last day. */
  openUntil: string | null;
  submittedAt: string | null;
  can: { decide: boolean };
  /** Why nothing can be decided any more. */
  closedReason: string | null;
}

/**
 * One line at a time. ACCEPT: as declared. PART: a lower amount, with the reason. REFUSE: with the reason. CONFIRM: only for a line with
 * `confirmedOnly`, and the only way to accept one: the amount a payroll professional has confirmed, and who that was.
 */
export const hrSalaryDeclarationDecideSchema = z.discriminatedUnion("decision", [
  z.strictObject({ decision: z.literal("ACCEPT"), seen, itemId: id }),
  z.strictObject({ decision: z.literal("PART"), seen, itemId: id, amount: aboveZero, reason: required("Say why less counts.", 500) }),
  z.strictObject({ decision: z.literal("REFUSE"), seen, itemId: id, reason: required("Say why it doesn't count.", 500) }),
  z.strictObject({ decision: z.literal("CONFIRM"), seen, itemId: id, amount: aboveZero, confirmedBy: required("Name the payroll professional who confirmed the amount.", 120), reason: optional(500) })
]);
export type HrSalaryDeclarationDecision = z.infer<typeof hrSalaryDeclarationDecideSchema>;
/** Lets one person change their declaration beyond the last day, for example after a proof was refused or somebody joined late. */
export const hrSalaryDeclarationOpenSchema = z.strictObject({ userId: id, year: hrSalaryTaxYearSchema, until: day });
