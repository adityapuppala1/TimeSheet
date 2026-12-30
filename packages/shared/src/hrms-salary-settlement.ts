/**
 * Salary and tax, step 3: the final settlement of somebody who leaves. Under /api/hr/salary/settlements; working out, sending, approving,
 * sending back and throwing away go through /runs/:id, because a settlement is a run about one person.
 * Plan: docs/superpowers/plans/2026-12-28-salary-and-tax.md, Part 3.
 *
 * It begins from the exit record. What the law leaves to people is entered here with a written reason and is sealed. Wages and gratuity have
 * different last days, so there are two amounts and two payments.
 */
import { z } from "zod";
import type { HrOrgPerson } from "./hrms-organisation.js";
import { hrSalaryRecoveryGrounds, type HrSalaryAttendanceGap, type HrSalaryRunView } from "./hrms-salary.js";

const required = (message: string, max: number) => z.string().trim().min(1, message).max(max, `Keep this to ${max} characters or fewer.`);
const optional = (max: number) => z.string().trim().max(max, `Keep this to ${max} characters or fewer.`);
const seen = z.number().int().min(1);
const amount = z.string().regex(/^\d{1,11}(\.\d{1,2})?$/, "Enter an amount like 25000 or 1250.50.");
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Choose a date.").refine((text) => !Number.isNaN(Date.parse(`${text}T00:00:00Z`)) && new Date(`${text}T00:00:00Z`).toISOString().slice(0, 10) === text, "Choose a date.");
const wholeBetween = (min: number, max: number) => {
  const error = `Enter a whole number from ${min} to ${max}.`;
  return z.number({ error }).int(error).min(min, error).max(max, error);
};
const HALF_DAYS = "Enter the days as a whole or a half number, from 0 to 500, for example 12.5.";
const isZero = (text: string) => /^0*(\.0*)?$/.test(text);

/** The pay line whose approved class pay instead of notice gets. Without that class in the set-up, a settlement with it is refused. */
export const HR_SALARY_NOTICE_PART = "Notice pay";
export const hrSalaryLeavingReasons = ["RESIGNATION", "RETIREMENT", "TERMINATION", "FIXED_TERM_ENDED", "DEATH", "DISABLEMENT"] as const;
export type HrSalaryLeavingReason = (typeof hrSalaryLeavingReasons)[number];
export const HR_SALARY_LEAVING_LABELS: Record<HrSalaryLeavingReason, string> = { RESIGNATION: "Resigned", RETIREMENT: "Retired", TERMINATION: "Employment ended by the company", FIXED_TERM_ENDED: "The fixed term ended", DEATH: "Death", DISABLEMENT: "Disablement" };

/** What people decide. Nothing has a silent default: every part has its written reason, because the approver and an authority ask for it. */
export const hrSalarySettlementDecisionsSchema = z.strictObject({
  service: z.strictObject({
    reason: z.enum(hrSalaryLeavingReasons),
    fixedTerm: z.boolean(),
    /** Somebody has checked for breaks in service. Without it there is no settlement: breaks are not worked out by the program. */
    noBreaks: z.boolean(),
    /** Paid by the piece or hour, or only for a season: not supported, and refused. */
    pieceRatedOrSeasonal: z.boolean(),
    note: required("Say how the reason for leaving and the service were checked.", 500)
  }),
  gratuityHeldBack: z
    .strictObject({ kind: z.enum(["NONE", "ALL", "PART"]), amount: amount.nullable(), note: optional(500) })
    .refine((g) => (g.kind === "PART") === (g.amount !== null) && (g.amount === null || !isZero(g.amount)), { path: ["amount"], message: "Enter the amount that is held back." })
    .refine((g) => g.kind === "NONE" || g.note !== "", { path: ["note"], message: "Say why gratuity is held back, and which decision it rests on." }),
  notice: z
    .strictObject({
      /** PAY: the company pays for days of notice. TAKE: the person did not serve them. */
      kind: z.enum(["NONE", "PAY", "TAKE"]),
      days: wholeBetween(0, 366),
      /** Of TAKE: the ground in the law for taking it from the pay. */
      ground: z.enum(hrSalaryRecoveryGrounds).nullable(),
      note: required("Say why notice is paid, taken or neither.", 500)
    })
    .refine((n) => (n.kind === "NONE") === (n.days === 0), { path: ["days"], message: "Enter the days of notice, or 0 for none." })
    .refine((n) => (n.kind === "TAKE") === (n.ground !== null), { path: ["ground"], message: "Choose the ground for taking it from the pay." }),
  leave: z.strictObject({ /** Days to pay, counted in halves: 25 is twelve and a half days. */ halfDays: z.number({ error: HALF_DAYS }).int(HALF_DAYS).min(0, HALF_DAYS).max(1000, HALF_DAYS), note: required("Say how the unused leave was found.", 500) }),
  /** For the parts that are free of tax. The average salary in the sense of the exemption is worked out by a person. */
  taxFree: z.strictObject({ averageSalary: amount, gratuityUsedBefore: amount, leaveUsedBefore: amount, note: required("Say where these amounts come from.", 500) })
});
export type HrSalarySettlementDecisions = z.infer<typeof hrSalarySettlementDecisionsSchema>;

export const hrSalarySettlementCreateSchema = z.strictObject({ exitId: z.string().min(1).max(191) });
export const hrSalarySettlementDecideSchema = z.strictObject({ seen, decisions: hrSalarySettlementDecisionsSchema });
export const hrSalarySettlementParts = ["WAGES", "GRATUITY"] as const;
export type HrSalarySettlementPart = (typeof hrSalarySettlementParts)[number];
export const HR_SALARY_SETTLEMENT_PART_LABELS: Record<HrSalarySettlementPart, string> = { WAGES: "Wages and everything but gratuity", GRATUITY: "Gratuity" };
export const hrSalarySettlementPaidSchema = z.strictObject({ seen, part: z.enum(hrSalarySettlementParts), paidOn: day, reference: required("Enter the reference of the payment.", 80) });

export interface HrSalarySettlementPayment {
  part: HrSalarySettlementPart;
  /** null: not worked out yet. "0.00": nothing to pay. */
  amount: string | null;
  dueOn: string | null;
  paidOn: string | null;
  reference: string;
}
export interface HrSalarySettlementRow {
  id: string;
  exitId?: string;
  person: HrOrgPerson | null;
  lastDay: string;
  month: string;
  state: HrSalaryRunView["state"];
  trial: boolean;
  /** The last days. null: not worked out yet. */
  wagesDueOn: string | null;
  gratuityDueOn: string | null;
  wagesPaidOn: string | null;
  gratuityPaidOn: string | null;
}
export interface HrSalarySettlements {
  items: HrSalarySettlementRow[];
  /** Accepted exits whose last working day has come and that have no settlement yet. */
  waiting: Array<{ exitId: string; person: HrOrgPerson | null; lastDay: string }>;
}
export interface HrSalarySettlementView {
  /** State, totals, what is in the way and what the reader can do, as for a month. */
  run: HrSalaryRunView;
  person: HrOrgPerson | null;
  exitId: string;
  lastDay: string;
  decisions: HrSalarySettlementDecisions | null;
  decidedBy: HrOrgPerson | null;
  /** What the records say, to fill the form. Never used by itself. null: they don't say it. */
  suggested: { reason: HrSalaryLeavingReason | null; noticeDaysShort: number | null; leaveDays: number | null };
  /**
   * Approved settlements of an earlier employment, and how much unused leave each has paid. `leaveDays` null: not kept any more.
   * `taxFreeUsed`: gratuity and unused leave free of tax, up to and with that settlement. The decisions of a later one can't say less. null: not
   * known here any more.
   */
  earlier?: Array<{ id: string; lastDay: string; leaveDays: number | null; taxFreeUsed?: { gratuity: string; leave: string } | null }>;
  /** Of an approved one: what the month says otherwise as it is locked now. null: the same, or not locked. */
  attendance?: HrSalaryAttendanceGap | null;
  payments: HrSalarySettlementPayment[];
  can: { decide: boolean; pay: boolean };
}
