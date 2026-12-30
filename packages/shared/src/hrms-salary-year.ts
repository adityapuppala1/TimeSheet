/**
 * What a year's salary certificate needs, from approved results only. It is data, not the certificate: that one comes from the tax
 * department. Tax due and tax taken stand side by side, and a difference is always shown.
 */
import { z } from "zod";
import { hrSalaryTaxYearSchema, type HrSalaryTaxRegime } from "./hrms-salary-tax.js";

export const HR_SALARY_YEAR_TEXT = "This is not the certificate. The official one comes from the tax department's site, after the tax returns of the company were filed. Compare these figures with it before anybody gets it.";
/** Where `rulesChanged` is true. */
export const HR_SALARY_YEAR_RULES_CHANGED_TEXT = "The tax rules have changed since the months of this year were worked out. The tax due is worked out with the rules approved now.";
/** Less tax taken than due, more than due, or due and taken the same. NOT_KNOWN: the tax can't be worked out, and `problem` says why. */
export const hrSalaryYearStates = ["EVEN", "LESS_TAKEN", "MORE_TAKEN", "NOT_KNOWN"] as const;
export type HrSalaryYearState = (typeof hrSalaryYearStates)[number];
export const HR_SALARY_YEAR_STATE_LABELS: Record<HrSalaryYearState, string> = {
  EVEN: "Tax due and tax taken are the same",
  LESS_TAKEN: "Less tax was taken than is due",
  MORE_TAKEN: "More tax was taken than is due",
  NOT_KNOWN: "The tax due can't be worked out"
};
export const hrSalaryYearQuerySchema = z.strictObject({ year: hrSalaryTaxYearSchema.optional() });
export const hrSalaryYearPeopleQuerySchema = z.strictObject({ year: hrSalaryTaxYearSchema.optional(), q: z.string().trim().max(80).optional(), state: z.enum(hrSalaryYearStates).optional(), page: z.string().regex(/^\d{1,4}$/).optional() });

/** null everywhere: the reader's own line, or `state` NOT_KNOWN for what depends on the tax due. */
export interface HrSalaryYearFigures {
  state: HrSalaryYearState | null;
  regime: HrSalaryTaxRegime | null;
  /** Taxable salary and tax taken with this company, and with an earlier employer of the year as far as it counted. */
  salary: string | null;
  taxTaken: string | null;
  earlierSalary: string | null;
  earlierTaxTaken: string | null;
  /** Worked out again on what was really paid, with the rules approved now. */
  taxDue: string | null;
  /** Taken less due, both employers together: below zero is too little. */
  difference: string | null;
  /** What makes the year not final yet, in sentences. Empty: final. */
  open: string[];
  /** The tax of a month of this year was worked out with another rule than the one approved now, which `taxDue` uses. */
  rulesChanged?: boolean;
}
export interface HrSalaryYearPerson extends HrSalaryYearFigures {
  userId: string;
  name: string;
  employeeCode: string | null;
  own: boolean;
}
export interface HrSalaryYearList {
  /** The first month of the tax year. */
  year: string;
  text: string;
  notChecked: string | null;
  approvalEnded: string | null;
  items: HrSalaryYearPerson[];
  total: number;
  page: number;
  /** Of everybody but the reader, whatever is searched for. `open`: whose year isn't final. */
  counts: Record<HrSalaryYearState, number> & { open: number };
}
export interface HrSalaryYearMonth {
  month: string;
  /** Paid by the person's final settlement, not by the month's run. */
  settlement: boolean;
  paidOn: string | null;
  salary: string;
  professionalTax: string;
  taxTaken: string;
}
export interface HrSalaryYearView extends HrSalaryYearFigures {
  year: string;
  text: string;
  notChecked: string | null;
  approvalEnded: string | null;
  person: { id: string; name: string; employeeCode: string | null; panLast4: string | null };
  months: HrSalaryYearMonth[];
  /** What counts beside these months: figures of the set-up from before this program, or months whose amounts were destroyed. */
  before: { salary: string; professionalTax: string; taxTaken: string } | null;
  professionalTax: string;
  earlierProfessionalTax: string;
  /** From the salary of the year to its tax, step by step. */
  steps: Array<{ code: string; label: string; amount: string; how: string }>;
  problem: string | null;
}
