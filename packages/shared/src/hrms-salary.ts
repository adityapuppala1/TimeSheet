/**
 * Salary and tax, step 1a: set-up, the monthly run, approval and corrections (module `salary`). Served under /api/hr/salary/*, and the
 * legal rules under /api/platform-admin/payroll-rules. Plan: docs/superpowers/plans/2026-12-28-salary-and-tax.md.
 *
 * Every amount here is rupee TEXT ("48250.00"), never a number. The program moves no money, files nothing and gives no tax advice.
 */
import { z } from "zod";
import type { HrOrgPerson } from "./hrms-organisation.js";
import { hrSalaryAccountsSchema } from "./hrms-salary-outputs.js";
import type { HrSalarySettlementPart } from "./hrms-salary-settlement.js";

const id = z.string().min(1).max(191);
const seen = z.number().int().min(1);
const seenOrNew = z.number().int().min(0);
const required = (message: string, max: number) => z.string().trim().min(1, message).max(max, `Keep this to ${max} characters or fewer.`);
const optional = (max: number) => z.string().trim().max(max, `Keep this to ${max} characters or fewer.`);
const isRealDay = (text: string) => {
  const at = new Date(`${text}T00:00:00.000Z`);
  return !Number.isNaN(at.getTime()) && at.toISOString().slice(0, 10) === text;
};
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Choose a date.").refine(isRealDay, "Choose a date.");
const month = z.string().regex(/^2\d{3}-(0[1-9]|1[0-2])$/, "Choose a month.");
const amount = z.string().regex(/^\d{1,11}(\.\d{1,2})?$/, "Enter an amount like 25000 or 1250.50.");
const aboveZero = amount.refine((text) => /[1-9]/.test(text), "Enter an amount above zero.");
const rate = z.string().regex(/^\d{1,2}(\.\d{1,4})?$/, "Enter a percent like 9 or 9.25.");
/** An empty or half typed field arrives as text or NaN: it reads the same as a number out of range. */
const wholeBetween = (min: number, max: number) => {
  const error = `Enter a whole number from ${min} to ${max}.`;
  return z.number({ error }).int(error).min(min, error).max(max, error);
};

/* ---------- The notice ---------- */

/** On every run, result and answer until the platform owner has recorded the overall approval of a professional. */
export const HR_SALARY_NOT_CHECKED = "Not checked by a payroll professional.";
export const HR_SALARY_TRIAL_TEXT = "This is a trial. It can be worked out and compared, but it can't be approved for payment.";
/** A trial from before the approval. */
export const HR_SALARY_OLD_TRIAL_TEXT = "This was worked out as a trial. A payroll professional's approval has been recorded since: work it out again to make it a run that can be paid.";
/** Beside an approved month whose approval of a professional doesn't stand any more. Never the word "trial": it was none. */
export const HR_SALARY_APPROVAL_ENDED = "A payroll professional had approved the rules when this was approved. That approval has ended since. The figures stay as they were approved.";
/** The legal rules belong to the installation, so nobody in a workspace can do it. */
export const HR_SALARY_LEGAL_WHO = "The owner of the platform has to approve them; nobody in this workspace can.";

/* ---------- Access ---------- */

/** Permission keys. NONE belongs to a role, not even the super admin's, and hr:pay doesn't include them. The usual way in is to be named. */
export const hrSalaryRights = ["prepare", "approve", "setup", "view", "proofs", "files"] as const;
export type HrSalaryRight = (typeof hrSalaryRights)[number];
export const HR_SALARY_PERMISSIONS: Record<HrSalaryRight, string> = { prepare: "hr:salary:prepare", approve: "hr:salary:approve", setup: "hr:salary:setup", view: "hr:salary:view", proofs: "hr:salary:proofs", files: "hr:salary:files" };
export const HR_SALARY_RIGHT_LABELS: Record<HrSalaryRight, string> = { prepare: "Prepare salary", approve: "Approve salary", setup: "Salary set-up", view: "See salary results", proofs: "Check tax proofs", files: "Make files for upload" };

/** Only a super admin saves this, and nobody can add themselves. */
const named = z.array(id).max(50, "Name up to 50 people.").refine((ids) => new Set(ids.map((i) => i.toLowerCase())).size === ids.length, "Each person can be named once.");
export const hrSalaryAccessInputSchema = z.strictObject({
  version: seenOrNew,
  prepareIds: named,
  approveIds: named,
  setupIds: named,
  viewIds: named,
  /** Tax claims and their proofs, and nothing else: no run and no result. */
  proofIds: named,
  /** The files of an approved month, with everybody's amounts. No run and no single result. */
  fileIds: named,
  /** Least time results are kept, in years. null: not decided, so nothing is ever deleted. */
  keepYears: wholeBetween(1, 50).nullable(),
  /** "People can see their own results": off until a super admin switches it on. */
  peopleSeeOwn: z.boolean()
});
export type HrSalaryAccessInput = z.infer<typeof hrSalaryAccessInputSchema>;
export interface HrSalaryAccessView extends HrSalaryAccessInput {
  /** `external`: an External account, for example an outside payroll accountant. It may hold a right, and never has results of its own. */
  people: Array<HrOrgPerson & { external: boolean }>;
}
/** For the menu. */
export interface HrSalaryMyAccess {
  prepare: boolean;
  approve: boolean;
  setup: boolean;
  view: boolean;
  proofs: boolean;
  files: boolean;
  /** This employee has a tax page: the days for declarations are set, or there is a declaration already. */
  tax: boolean;
  /** People can see their own results, and this employee has an approved one. */
  own: boolean;
  /** What to show above the figures. The words of the notice too while the module is off or the caller has nothing to do with salary. */
  notChecked: string | null;
}

/* ---------- Choosing somebody ---------- */

/** For everybody with a salary right, whether or not they may open the People directory. */
export const hrSalaryPickQuerySchema = z.strictObject({ q: z.string().trim().min(2, "Type at least 2 letters.").max(100), page: z.string().regex(/^\d{1,4}$/).optional() });
export const HR_SALARY_PICK_PAGE = 20;
/** Employees, also those who have left. Never the reader, and nobody whose HR data was erased. */
export interface HrSalaryPick {
  id: string;
  name: string;
  employeeCode: string | null;
  jobTitle: string | null;
}
export interface HrSalaryPage<T> {
  items: T[];
  total: number;
  page: number;
}

/* ---------- States ---------- */

/** The states the program starts with. Any other is refused until its rules are entered and approved. */
export const hrSalaryStates = ["IN-TG", "IN-KA", "IN-MH"] as const;
export const HR_SALARY_STATE_LABELS: Record<(typeof hrSalaryStates)[number], string> = { "IN-TG": "Telangana", "IN-KA": "Karnataka", "IN-MH": "Maharashtra" };
/** Every state and union territory by its ISO code, for texts about one whose rules the program doesn't know. */
export const INDIA_STATE_NAMES: Readonly<Record<string, string>> = {
  "IN-AN": "Andaman and Nicobar Islands", "IN-AP": "Andhra Pradesh", "IN-AR": "Arunachal Pradesh", "IN-AS": "Assam", "IN-BR": "Bihar", "IN-CH": "Chandigarh",
  "IN-CG": "Chhattisgarh", "IN-CT": "Chhattisgarh", "IN-DH": "Dadra and Nagar Haveli and Daman and Diu", "IN-DL": "Delhi", "IN-GA": "Goa", "IN-GJ": "Gujarat", "IN-HR": "Haryana",
  "IN-HP": "Himachal Pradesh", "IN-JK": "Jammu and Kashmir", "IN-JH": "Jharkhand", "IN-KL": "Kerala", "IN-LA": "Ladakh", "IN-LD": "Lakshadweep", "IN-MP": "Madhya Pradesh",
  "IN-MN": "Manipur", "IN-ML": "Meghalaya", "IN-MZ": "Mizoram", "IN-NL": "Nagaland", "IN-OD": "Odisha", "IN-OR": "Odisha", "IN-PY": "Puducherry", "IN-PB": "Punjab", "IN-RJ": "Rajasthan",
  "IN-SK": "Sikkim", "IN-TN": "Tamil Nadu", "IN-TR": "Tripura", "IN-UP": "Uttar Pradesh", "IN-UK": "Uttarakhand", "IN-UT": "Uttarakhand", "IN-WB": "West Bengal",
  ...HR_SALARY_STATE_LABELS
};
const state = z.string().regex(/^IN-[A-Z]{2}$/, "Choose a state.");

/* ---------- Set-up: dated entries, each approved by a second person ---------- */

export const hrSalaryRoundingUnits = ["0.01", "1", "10"] as const;
export const hrSalaryRoundingModes = ["HALF_UP", "UP", "DOWN"] as const;
const rounding = z.strictObject({ unit: z.enum(hrSalaryRoundingUnits), mode: z.enum(hrSalaryRoundingModes) });

/** Company rules. A run stops while one of them is missing or waits for approval. */
export const hrSalaryPolicies = {
  /** Provider or own calculation. Never both for one month. */
  WORKED_OUT_BY: z.strictObject({ by: z.enum(["OWN", "PROVIDER"]) }),
  /** How each part of the pay, and the monthly interest of a loan, is rounded. */
  PAY_POLICY: z.strictObject({ earningRounding: rounding, loanInterestRounding: rounding }),
  NET_PAY: z.strictObject({ rounding }),
  /** Day of the next month. `states`: a shorter day in a state. */
  /** `paidIn`: the month the day falls in. Without it: the next month. */
  PAY_DAY: z.strictObject({ day: wholeBetween(1, 28), paidIn: z.enum(["SAME_MONTH", "NEXT_MONTH"]).optional(), states: z.array(z.strictObject({ state, day: wholeBetween(1, 28) })).max(40).refine((s) => new Set(s.map((x) => x.state)).size === s.length, "Each state can be listed once.") }),
  /** `basis`: what a day of unused leave is worth. Entries from before final settlements have none, and a settlement with leave to pay then stops. */
  LEAVE_ENCASHMENT: z.strictObject({ monthCountsAs: wholeBetween(1, 31), rounding, basis: z.enum(["BASIC_AND_DEARNESS", "GROSS"]).optional() }),
  NOTICE_PAY: z.strictObject({ basis: z.enum(["BASIC_AND_DEARNESS", "GROSS"]), monthCountsAs: wholeBetween(1, 31) }),
  /** The highest yearly interest a loan may carry. 0: loans without interest only. */
  LOAN_INTEREST: z.strictObject({ mostYearlyPercent: rate }),
  /** `changePercent`: net pay up or down by more than this is on the list of unusual changes. `restPart`: the pay line that takes the paise left over when a year is divided by twelve. */
  RUN_CHECKS: z.strictObject({ changePercent: wholeBetween(1, 100), restPart: required("Name the pay line.", 60) }),
  /**
   * Opens "My tax". The only one that may be missing: then nobody can declare anything, and everybody is taxed in the new regime without claims.
   * `lastChangeDay`: the last day of each tax year for changes, "MM-DD". `provenFrom`: from the salary of this calendar month to March only accepted claims count.
   */
  TAX_DECLARATIONS: z.strictObject({
    lastChangeDay: z.string().regex(/^(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/, "Choose a day.").refine((text) => isRealDay(`2027-${text}`), "Choose a day that every year has."),
    provenFrom: z.string().regex(/^(0[1-9]|1[0-2])$/, "Choose a month.")
  })
} as const;
export type HrSalaryPolicy = keyof typeof hrSalaryPolicies;
export type HrSalaryPolicyValues<P extends HrSalaryPolicy> = z.infer<(typeof hrSalaryPolicies)[P]>;
export const HR_SALARY_POLICY_LABELS: Record<HrSalaryPolicy, string> = {
  WORKED_OUT_BY: "Who works out the salary",
  PAY_POLICY: "Rounding of pay and loan interest",
  NET_PAY: "Rounding of net pay",
  PAY_DAY: "Day of payment",
  LEAVE_ENCASHMENT: "Payment for unused leave",
  NOTICE_PAY: "Pay instead of notice",
  LOAN_INTEREST: "Interest on loans",
  RUN_CHECKS: "Checks of a run",
  TAX_DECLARATIONS: "Tax declarations"
};
/** A run stops while one of the others is missing. */
export const HR_SALARY_OPTIONAL_POLICIES: ReadonlySet<HrSalaryPolicy> = new Set(["TAX_DECLARATIONS"]);
/** Offered in the form. Never used unless somebody enters it and a second person approves it. */
export const HR_SALARY_SUGGESTED: { readonly [P in HrSalaryPolicy]?: HrSalaryPolicyValues<P> } = {
  NET_PAY: { rounding: { unit: "1", mode: "HALF_UP" } },
  PAY_DAY: { day: 7, states: [{ state: "IN-TG", day: 5 }] }
};

export const hrSalaryWageClasses = ["BASIC", "DEARNESS", "RETAINING", "COUNTED", "BONUS_BY_LAW", "AMENITY", "CONVEYANCE", "SPECIAL_EXPENSES", "HOUSE_RENT", "AWARD", "OVERTIME", "COMMISSION", "EXIT_PAYMENT", "IN_KIND", "OUTSIDE"] as const;
export type HrSalaryWageClass = (typeof hrSalaryWageClasses)[number];
/** What a form offers. Pay in kind is refused, in the set-up and in a run, until a professional has decided how it counts. */
export const hrSalaryWageClassesOffered = hrSalaryWageClasses.filter((c) => c !== "IN_KIND");
export const HR_SALARY_IN_KIND_TEXT = "Pay in kind can't be used yet: a payroll professional must first decide how it counts. It is never paid out as money.";
export const hrSalaryRegistrations = ["PF", "ESI", "PROFESSIONAL_TAX", "WELFARE_FUND", "PAN", "TAN"] as const;
export type HrSalaryRegistrationKind = (typeof hrSalaryRegistrations)[number];

/** What is stated about one person. Nothing in it has a silent default: a person without an entry is refused in a run. */
export const hrSalaryPersonSchema = z.strictObject({
  /** The person's own state. null: the state of the work site. */
  state: state.nullable(),
  /** ANY, or a group the state's professional tax names, for example WOMEN. */
  taxGroup: required("Enter ANY or a group.", 30),
  professionalTaxExemptReason: optional(200),
  welfareFundExemptReason: optional(200),
  providentFund: z.strictObject({
    memberFrom: day.nullable(),
    pensionFrom: day.nullable(),
    notMemberReason: optional(200),
    notInPensionReason: optional(200),
    employeeOnFullWages: z.boolean(),
    employerOnFullWages: z.boolean(),
    higherPension: z.boolean()
  }).refine((pf) => pf.memberFrom !== null || pf.notMemberReason !== "", { path: ["notMemberReason"], message: "Enter the first day of membership, or say why the person is not a member of the provident fund." }),
  stateInsurance: z.strictObject({ covered: z.enum(["BY_SITE", "YES", "NO"]), disabled: z.boolean(), employerShareWaived: z.boolean() }),
  /** Lives in India in the sense of the tax law. */
  resident: z.boolean(),
  /** What was paid in this tax year by the company before the program worked it out, from the provider's last statement. */
  opening: z.strictObject({ upTo: month, taxable: amount, professionalTax: amount, taxDeducted: amount, stateInsuranceInPeriod: z.boolean() }).nullable()
});
export type HrSalaryPersonFacts = z.infer<typeof hrSalaryPersonSchema>;

const policyInput = <P extends HrSalaryPolicy>(policy: P) => z.strictObject({ kind: z.literal("POLICY"), policy: z.literal(policy), fromMonth: month, values: hrSalaryPolicies[policy] });
/** `fromMonth`: in force from the first day of that month until a later entry of the same thing begins. */
export const hrSalaryEntryInputSchema = z.union([
  z.discriminatedUnion("policy", [policyInput("WORKED_OUT_BY"), policyInput("PAY_POLICY"), policyInput("NET_PAY"), policyInput("PAY_DAY"), policyInput("LEAVE_ENCASHMENT"), policyInput("NOTICE_PAY"), policyInput("LOAN_INTEREST"), policyInput("RUN_CHECKS"), policyInput("TAX_DECLARATIONS")]),
  z.discriminatedUnion("kind", [
    /** The class of a pay line, or of a payment made once, by its name. */
    z.strictObject({ kind: z.literal("PART"), label: required("Name the pay line.", 60), fromMonth: month, values: z.strictObject({ wageClass: z.enum(hrSalaryWageClasses), taxable: z.boolean(), professionalTax: z.boolean() }) }),
    z.strictObject({ kind: z.literal("SITE"), siteId: id, fromMonth: month, values: z.strictObject({ state, stateInsuranceCovered: z.boolean() }) }),
    z.strictObject({ kind: z.literal("REGISTRATION"), registration: z.enum(hrSalaryRegistrations), state: state.nullable(), fromMonth: month, values: z.strictObject({ company: required("Name the company.", 120), number: required("Enter the number.", 40) }) }),
    z.strictObject({ kind: z.literal("PERSON"), userId: id, fromMonth: month, values: hrSalaryPersonSchema }),
    /** The accounts of the journal, all together. No run needs them and none becomes out of date by them. */
    z.strictObject({ kind: z.literal("ACCOUNTS"), fromMonth: month, values: hrSalaryAccountsSchema })
  ])
]);
export type HrSalaryEntryInput = z.infer<typeof hrSalaryEntryInputSchema>;
export type HrSalaryEntryKind = HrSalaryEntryInput["kind"];
export const HR_SALARY_ENTRIES_AT_ONCE = 500;
/** All or nothing. */
export const hrSalaryEntriesSchema = z.strictObject({ entries: z.array(z.unknown()).min(1).max(HR_SALARY_ENTRIES_AT_ONCE) });
/** By another person than the one who entered them. All or nothing. */
export const hrSalaryDecideEntriesSchema = z
  .strictObject({ ids: z.array(id).min(1).max(HR_SALARY_ENTRIES_AT_ONCE), decision: z.enum(["APPROVE", "REJECT"]), note: optional(500) })
  .refine((d) => d.decision === "APPROVE" || d.note !== "", { path: ["note"], message: "Say why it is not right." });
export const hrSalaryEntryStates = ["WAITING", "APPROVED", "REJECTED", "WITHDRAWN", "REPLACED"] as const;
export type HrSalaryEntryState = (typeof hrSalaryEntryStates)[number];
export interface HrSalaryEntryView {
  id: string;
  kind: HrSalaryEntryKind;
  /** The policy, the pay line, the site, the registration, or the person's name. */
  subject: string;
  name: string;
  userId: string | null;
  fromMonth: string;
  state: HrSalaryEntryState;
  /** A registration shows the last four characters of its number only, and the whole number to whoever can decide about it now. */
  values: unknown;
  proposedBy: HrOrgPerson | null;
  proposedAt: string;
  decidedBy: HrOrgPerson | null;
  decidedAt: string | null;
  note: string;
  /** `withdraw`: by the person who entered it. Another person rejects it. */
  can: { decide: boolean; withdraw: boolean };
}
export interface HrSalarySetupView {
  month: string;
  notChecked: string | null;
  /** What stops a run of this month, in the order to do it. Empty: a run can start once the attendance month is locked. */
  missing: string[];
  /** Legal rules every run of this month needs that are not approved, named, with who can approve them. A run is refused with these words. null: none. */
  legal: string | null;
  /** Legal rules of single states that are not approved: people of that state can't be worked out. One sentence for each state. */
  legalStates: string[];
  /** While fewer than three people set up: what they can't do. null: nothing to say. */
  setupHint: string | null;
  suggested: typeof HR_SALARY_SUGGESTED;
  entries: HrSalaryEntryView[];
  /** Employees without an entry. */
  peopleWithout: HrOrgPerson[];
  peopleWithoutTotal: number;
}

/** A work site, for giving it a state. Nothing else of it. */
export interface HrSalarySite {
  id: string;
  name: string;
  /** The approved state in the month asked for. null: none. */
  state: string | null;
}
/** A name pay is recorded under, with the class the set-up gives it in the month asked for. */
export interface HrSalaryPayLine {
  name: string;
  /** null: no approved class, so a run refuses whoever is paid under it. */
  wageClass: HrSalaryWageClass | null;
  /** A class waits for a second person. Until then a run refuses whoever is paid under it. */
  waits: boolean;
}

/* ---------- Loans, recoveries and payments made once ---------- */

export const hrSalaryRecoveryGrounds = ["ABSENCE", "DAMAGE_OR_LOSS", "ACCOMMODATION", "AMENITY", "ADVANCE", "OVERPAYMENT", "LOAN", "COURT_ORDER", "COOPERATIVE_SOCIETY", "UNION_FEE", "AUTHORISED_IN_WRITING"] as const;
export const hrSalaryItemKinds = ["LOAN", "RECOVERY", "ONE_OFF"] as const;
export type HrSalaryItemKind = (typeof hrSalaryItemKinds)[number];
const itemFrame = { userId: id, month, label: required("Name it.", 60), amount: aboveZero, agreement: required("Say what it is based on: the written agreement, order or decision.", 500) };
export const hrSalaryItemSchemas = {
  LOAN: z.strictObject({ ...itemFrame, instalment: aboveZero, yearlyInterestPercent: rate.nullable() }),
  RECOVERY: z.strictObject({ ...itemFrame, ground: z.enum(hrSalaryRecoveryGrounds) }),
  /** `label` is the name of an approved pay part: it gives the class. */
  ONE_OFF: z.strictObject(itemFrame)
} as const;
export type HrSalaryItemInput<K extends HrSalaryItemKind> = z.infer<(typeof hrSalaryItemSchemas)[K]>;
export const hrSalaryItemCloseSchema = z.strictObject({ version: seen, reason: required("Say why.", 500) });
/** Before its first use everything can change; of a loan in use, the instalment only. */
export const hrSalaryItemChangeSchema = z.strictObject({ version: seen, item: z.unknown() });
export type HrSalaryItemState = "ACTIVE" | "DONE" | "CLOSED";
export interface HrSalaryItemView {
  id: string;
  kind: HrSalaryItemKind;
  person: HrOrgPerson | null;
  /** The first month it counts in. */
  month: string;
  state: HrSalaryItemState;
  version: number;
  label: string;
  amount: string;
  /** Still to be taken or paid. */
  open: string;
  instalment: string | null;
  yearlyInterestPercent: string | null;
  ground: string | null;
  agreement: string;
  /** Why it was closed, for those who work with salary. null: it wasn't closed by hand. */
  closedReason: string | null;
  /** Of a payment made once: the class of its pay line in its first month. null: none, or another kind. */
  wageClass: HrSalaryWageClass | null;
  /** Of a payment made once that pays an approved statutory bonus: the year of that bonus (`HrSalaryBonusView.id`). null: it pays none. */
  bonusYearId?: string | null;
  history: Array<{ month: string; taken: string; interest: string; open: string }>;
  enteredBy: HrOrgPerson | null;
}

/* ---------- The run ---------- */

/** NEW: never worked out. READY: worked out, can be sent. */
export const hrSalaryRunStates = ["NEW", "CALCULATING", "READY", "SENT", "APPROVED", "PAID", "DISCARDED"] as const;
export type HrSalaryRunState = (typeof hrSalaryRunStates)[number];
export const HR_SALARY_RUN_STATE_LABELS: Record<HrSalaryRunState, string> = { NEW: "Not worked out", CALCULATING: "Being worked out", READY: "Worked out", SENT: "Waiting for approval", APPROVED: "Approved", PAID: "Paid", DISCARDED: "Thrown away" };
export const hrSalaryResultStates = ["OK", "REFUSED", "LEFT_OUT"] as const;
export type HrSalaryResultState = (typeof hrSalaryResultStates)[number];

export const hrSalaryRunCreateSchema = z.strictObject({ month });
export const hrSalarySeenSchema = z.strictObject({ seen });
/** `fingerprint`: of the figures the caller has on the screen. */
export const hrSalaryRunDecideSchema = z.strictObject({ seen, fingerprint: z.string().regex(/^[0-9a-f]{64}$/, "Load the run again.") });
export const hrSalaryRunSendBackSchema = z.strictObject({ seen, reason: required("Say what has to change.", 500) });
export const hrSalaryRunPaidSchema = z.strictObject({ seen, paidOn: day, reference: required("Enter the reference of the payment.", 80) });

export const hrSalaryFlags = ["NET_UP", "NET_DOWN", "FIRST_PAY", "LAST_PAY", "ZERO_PAY", "NEW_BANK", "PAY_CHANGED", "RULE_CHANGED", "ABOVE_LIMIT", "OWED", "TAX_LEFT", "TOO_HIGH", "NO_EARLIER_PAY", "LEAVER_REST", "CLAIMS_WAIT", "CLAIMS_UNCHECKED", "OTHER_TAX_YEAR", "NOT_SETTLED", "SETTLED_BY_HAND", "PAID_AFTER_SETTLEMENT", "LEAVE_PAID_BEFORE", "EARLIER_NOT_SETTLED"] as const;
export type HrSalaryFlag = (typeof hrSalaryFlags)[number];
export const HR_SALARY_FLAG_LABELS: Record<HrSalaryFlag, string> = {
  NET_UP: "Net pay is much higher than last month",
  NET_DOWN: "Net pay is much lower than last month",
  FIRST_PAY: "First pay",
  LAST_PAY: "Last pay",
  ZERO_PAY: "Nothing to pay",
  NEW_BANK: "The bank account is new or different",
  PAY_CHANGED: "The agreed pay changed",
  RULE_CHANGED: "Another rule applies than last month",
  ABOVE_LIMIT: "Deductions are above the limit",
  OWED: "The person owes money",
  TAX_LEFT: "Income tax did not fit in the pay",
  TOO_HIGH: "Contributions of an earlier month were too high",
  NO_EARLIER_PAY: "Joined during the tax year, without figures of an earlier employer",
  LEAVER_REST: "Something is still open of a person who has left",
  CLAIMS_WAIT: "Tax claims don't count before they are proven",
  CLAIMS_UNCHECKED: "Tax claims count that nobody has checked",
  /** Of a settlement. The figures are not changed for it: a payroll professional has to say how it is taxed. */
  OTHER_TAX_YEAR: "Something is due in another tax year than the one it is taxed in. Ask a payroll professional",
  /** Of a month. Always needs a note. */
  NOT_SETTLED: "Leaves without a final settlement. Once this run is approved there can be none",
  /** Of a month. Always needs a note. `detail` names the day. */
  SETTLED_BY_HAND: "The final settlement is recorded as paid by hand, and this run pays days of work as well",
  /** Of a month, once. Always needs a note. `detail` says up to when they were settled, and which days nobody has paid. */
  PAID_AFTER_SETTLEMENT: "Paid again after a final settlement, without a new joining day",
  /** Of a settlement. Always needs a note. `detail` has the days of both. */
  LEAVE_PAID_BEFORE: "Pays unused leave, and an earlier final settlement did as well",
  /** Of whoever joined again. Always needs a note. `detail` names the last working day, `exitId` the exit whose day of payment is missing. */
  EARLIER_NOT_SETTLED: "An earlier employment in this tax year is not settled, so its last pay is not in the tax of this run"
};
/** LEAVE_OUT: not paid by this run, with a written reason. A flag: why an unusual change without a known reason is right. */
export const hrSalaryNoteSchema = z
  .strictObject({
    seen,
    code: z.union([z.literal("LEAVE_OUT"), z.enum(hrSalaryFlags), z.string().regex(/^COMPARE_[A-Z_]{3,30}$/)]),
    note: optional(500),
    /** With `COMPARE_<field>`: the provider's amount this explains. It is not stored; without it, or with another amount later, the difference counts as unexplained. */
    provider: amount.optional()
  })
  .refine((n) => n.provider === undefined || hrSalaryCompareFields.some((f) => n.code === `COMPARE_${f}`), { path: ["provider"], message: "Only a difference to the provider's figure has their amount." });

/** Several people left out of a run at once, with one reason. */
export const HR_SALARY_LEAVE_OUT_AT_ONCE = 500;
export const hrSalaryLeaveOutSchema = z.strictObject({
  seen,
  userIds: z.array(id).min(1, "Choose somebody.").max(HR_SALARY_LEAVE_OUT_AT_ONCE).refine((ids) => new Set(ids.map((i) => i.toLowerCase())).size === ids.length, "Each person can be named once."),
  note: required("Say why.", 500)
});

export interface HrSalaryUnusual {
  userId: string;
  name: string;
  flag: HrSalaryFlag;
  /** What was found. Empty: "no reason found", and a note is needed before sending. */
  reasons: string[];
  /** What the note has to answer, in words. Not a reason. */
  detail?: string;
  /** Of NOT_SETTLED: the accepted exit a settlement can begin for, null when there is none. Of EARLIER_NOT_SETTLED: the exit; nothing can begin for it any more. */
  exitId?: string | null;
  note: string | null;
}
/** A loan or recovery that was closed, or an overpayment that was rejected, since the last approved run. Whoever did it can't approve this one. */
/** CLOSED, put off to a LATER month or made LOWER: a loan or recovery. REJECTED: a correction. */
export const hrSalaryClosedHows = ["CLOSED", "LATER", "LOWER", "REJECTED"] as const;
export type HrSalaryClosedHow = (typeof hrSalaryClosedHows)[number];
export const HR_SALARY_CLOSED_LABELS: Record<HrSalaryClosedHow, string> = { CLOSED: "Closed", LATER: "Put off to a later month", LOWER: "Made lower", REJECTED: "Rejected" };
/** CONTRIBUTIONS: contributions of an earlier month that were missing. */
export type HrSalaryClosedKind = "LOAN" | "RECOVERY" | "OVERPAYMENT" | "CONTRIBUTIONS";
/** A correction that nobody has decided yet and that would take something back or make missed contributions. Not in this run. */
export interface HrSalaryUndecided {
  userId: string;
  name: string;
  kind: "OVERPAYMENT" | "CONTRIBUTIONS";
  forMonth: string;
}
export interface HrSalaryClosed {
  userId: string;
  name: string;
  kind: HrSalaryClosedKind;
  how: HrSalaryClosedHow;
  /** The name of the loan or recovery, or the month of the correction. */
  label: string;
  by: string;
  at: string;
}
/** A statutory bonus that two people had approved, and that one person closed or put off to a later month since the last approved run. */
export interface HrSalaryClosedBonus {
  userId: string;
  name: string;
  how: HrSalaryClosedHow;
  label: string;
  /** Why it was closed. Empty: it was put off, which asks for no reason. */
  reason: string;
  by: string;
  at: string;
}
export type HrSalaryDayPart = "NONE" | "HALF" | "FULL";
/** A final settlement used other attendance than the locked month. `text` says what differs and what to do. It is in the way of nothing. */
export interface HrSalaryAttendanceGap {
  text: string;
  /** How much of the day is paid. Empty: the two can't be compared by day, and `text` says why. */
  days: Array<{ day: string; settled: HrSalaryDayPart; locked: HrSalaryDayPart }>;
}
/** MONTH: everybody. SETTLEMENT: one person who leaves (hrms-salary-settlement.ts). The list of runs holds months only. */
export const hrSalaryRunKinds = ["MONTH", "SETTLEMENT"] as const;
export type HrSalaryRunKind = (typeof hrSalaryRunKinds)[number];
export interface HrSalaryRunRow {
  id: string;
  kind: HrSalaryRunKind;
  month: string;
  state: HrSalaryRunState;
  trial: boolean;
  /** Of an approved or paid run: as it was when it was approved, whatever holds today. */
  notChecked: string | null;
  /** An approved run whose approval of a professional has ended since. Never of a trial. null: nothing to say. */
  approvalEnded: string | null;
  /** The version of this row. Send it back with every change. */
  seen: number;
  done: number;
  total: number;
  startedBy: HrOrgPerson | null;
  sentBy: HrOrgPerson | null;
  approvedBy: HrOrgPerson | null;
  approvedAt: string | null;
  paidOn: string | null;
  payBy: Array<{ state: string; day: string }>;
}
export interface HrSalaryTotals {
  gross: string;
  expenses: string;
  /** Own contributions of people that an authority gave back. */
  returned: string;
  deductions: string;
  netPay: string;
  employerCosts: string;
  owed: string;
  byCode: Array<{ code: string; label: string; amount: string }>;
}
export interface HrSalaryRunView extends HrSalaryRunRow {
  /** People by state, with everybody left out or put back since the last calculation counted as they will be. Somebody put back is counted with nobody. */
  counts: Record<HrSalaryResultState, number>;
  /** null while there is no complete result. */
  totals: HrSalaryTotals | null;
  /** What to send with "send" and "approve". */
  fingerprint: string | null;
  attendanceVersion: number | null;
  /** Something the run was worked out with has changed since. Work it out again. */
  outOfDate: boolean;
  /** Without those who are left out since. */
  refused: Array<{ userId: string; name: string; code: string; reason: string }>;
  /** `waits`: the figures don't know it yet. OUT: left out since they were worked out. BACK: put back since. */
  leftOut: Array<{ userId: string; name: string; reason: string; waits: "OUT" | "BACK" | null }>;
  /** Of a month: people whose approved final settlement holds this month, so this run doesn't pay them. `attendance`: what the locked month says otherwise. */
  settled: Array<{ userId: string; name: string; attendance?: HrSalaryAttendanceGap | null }>;
  /**
   * Of a month: runs of it that were thrown away with people left out, and each decision to leave somebody out that was changed or taken back
   * (`replacedBy` and `replacedAt`, and nothing under `discardedBy`). Never what concerns the reader.
   */
  earlier?: Array<{ id: string; discardedBy: string | null; discardedAt: string | null; replacedBy?: string | null; replacedAt?: string | null; leftOut: Array<{ userId: string; name: string; reason: string; by: string }> }>;
  unusual: HrSalaryUnusual[];
  /** Never the reader's own. */
  closed: HrSalaryClosed[];
  /** Never the reader's own. Whoever did it can't approve this run. */
  closedBonuses?: HrSalaryClosedBonus[];
  /** While the run can still change. Never the reader's own. */
  undecided: HrSalaryUndecided[];
  /** Why it can't be sent now. Names people, never an amount. */
  blockers: string[];
  /** The last calculation stopped as a whole, and why. */
  stopped: string | null;
  /** While the run can still be worked out: legal rules of its month that are not approved, as in the set-up. It can't be worked out. */
  legal: string | null;
  sentBackReason: string;
  reference: string;
  rules: Array<{ id: string; title: string; scope: string; from: string; withdrawn: boolean }>;
  /** For an approver who can't approve this run: why, and what to do. */
  approveBarred: string | null;
  can: { calculate: boolean; send: boolean; approve: boolean; sendBack: boolean; markPaid: boolean; discard: boolean };
}
export interface HrSalaryRunPerson {
  userId: string;
  name: string;
  employeeCode: string | null;
  state: HrSalaryResultState;
  /** true: the reader's own line. It carries no amounts. */
  own: boolean;
  gross: string | null;
  deductions: string | null;
  netPay: string | null;
  flags: HrSalaryFlag[];
}
export const hrSalaryPeopleQuerySchema = z.strictObject({ q: z.string().trim().max(100).optional(), state: z.enum(hrSalaryResultStates).optional(), page: z.string().regex(/^\d{1,4}$/).optional() });
export const HR_SALARY_PAGE = 50;

/** Somebody a super admin can give a right to. */
export interface HrSalaryRightPick extends HrSalaryPick {
  external: boolean;
}
export interface HrSalaryLine {
  code: string;
  label: string;
  amount: string;
  /** Of a contribution or a tax on work: taken from the pay of the person, or paid by the company on top of it. The label says it too. */
  share?: "OWN" | "EMPLOYER";
  /** Of agreed pay, a payment made once and a benefit allowance: the class it was worked out with. */
  wageClass?: HrSalaryWageClass;
}
export interface HrSalaryResultView {
  month: string;
  person: HrOrgPerson | null;
  state: HrSalaryResultState;
  trial: boolean;
  notChecked: string | null;
  approvalEnded: string | null;
  refusal: { code: string; reason: string } | null;
  /** Only in one's own result: of a final settlement, when it is paid. null: a usual month. */
  settlement?: HrSalaryOwnSettlement | null;
  /** false: the person was not employed in this month and nothing was paid, so there is no payslip of it. Only for staff. */
  payslip?: boolean;
  figures: {
    earnings: HrSalaryLine[];
    expenses: HrSalaryLine[];
    /** Own contributions that an authority gave back: paid like an expense, not pay and not taxed. */
    returned: HrSalaryLine[];
    deductions: HrSalaryLine[];
    employerCosts: HrSalaryLine[];
    gross: string;
    expensesTotal: string;
    returnedTotal: string;
    deductionsTotal: string;
    rounding: string;
    netPay: string;
    owed: string;
    owedReason: string | null;
    employerCostsTotal: string;
    /** Income tax that is due but did not fit in the pay. Later months of the tax year catch up. */
    taxNotTaken: string;
    /** Contributions of earlier months that were too high. To put right with the authority. Nothing is paid back before it is recorded that the authority returned it. */
    tooHigh: HrSalaryLine[];
    /** The regime, and whether claims and an earlier employer are in it. */
    taxBasis: string;
    remarks: string[];
    explanation: Array<HrSalaryLine & { how: string; ruleIds: string[] }>;
  } | null;
  /** Rules used, with their source. */
  rules: Array<{ id: string; title: string; reference: string; address: string }>;
  engineVersion: number;
}

/** Own results: approved ones only. */
export interface HrSalaryMine {
  notChecked: string | null;
  approvalEnded: string | null;
  /** `settlement`: this one is the final settlement. null: a usual month. */
  months: Array<{ month: string; netPay: string; paidOn: string | null; settlement?: HrSalaryOwnSettlement | null }>;
}
/** Of the person's own approved settlement: the two amounts with their days. Together they are the net pay. */
export interface HrSalaryOwnSettlement {
  lastDay: string;
  payments: Array<{ part: HrSalarySettlementPart; amount: string; dueOn: string | null; paidOn: string | null }>;
}

/* ---------- Corrections ---------- */

export const hrSalaryCorrectionStates = ["PROPOSED", "ACCEPTED", "REJECTED", "PAID"] as const;
export type HrSalaryCorrectionState = (typeof hrSalaryCorrectionStates)[number];
export const hrSalaryCorrectionCheckSchema = z.strictObject({ month });
/** Opens a rejected difference again, if working the month out now still gives the same one. */
export const hrSalaryCorrectionReopenSchema = z.strictObject({ version: seen });
/** An authority has given back what was too high. From then on a correction upwards takes and pays it again, and the next run pays the person their own part. */
export const hrSalaryCorrectionReturnedSchema = z.strictObject({
  version: seen,
  lines: z
    .array(z.strictObject({ code: z.string().min(1).max(100), amount: aboveZero }))
    .min(1, "Enter what was given back.")
    .max(50)
    .refine((lines) => new Set(lines.map((l) => l.code)).size === lines.length, "Each line can be named once."),
  note: required("Say how you know, for example the reference of the refund.", 500)
});
export interface HrSalaryReturned {
  lines: HrSalaryLine[];
  note: string;
  by: string;
  at: string;
}
export const hrSalaryCorrectionDecideSchema = z.strictObject({ version: seen, decision: z.enum(["ACCEPT", "REJECT"]), note: required("Give a reason.", 500) });
export interface HrSalaryCorrectionView {
  id: string;
  person: HrOrgPerson | null;
  forMonth: string;
  state: HrSalaryCorrectionState;
  version: number;
  /** What the person gets more, or less if below zero: `earnings` less the missed own contributions. */
  net: string;
  /** The difference in pay. Above zero it is paid; below zero it is taken back within the limit for deductions. */
  earnings: string;
  /** Contributions of the person and the company that were missing. They are made with the next run, whatever `earnings` is. */
  lines: HrSalaryLine[];
  /** Contributions that were too high, as amounts above zero. To put right with the authority. Nothing is paid back before it is recorded that the authority returned it. */
  tooHigh: HrSalaryLine[];
  /** Contributed before and too high until now: right again with this correction. Nothing is taken or paid for them a second time. */
  usedUp: HrSalaryLine[];
  /** What lies too high with the authorities for this month today. Only on the last paid correction of the person and month. */
  stillTooHigh: HrSalaryLine[];
  /** What an authority has given back, as recorded here. */
  returned: HrSalaryReturned[];
  /** A return can be recorded here now: something lies too high and no other correction for the person and month is open. */
  canRecordReturn: boolean;
  note: string;
  decidedBy: HrOrgPerson | null;
  /** The month whose run paid it. */
  paidIn: string | null;
  /** Rejected, and nothing newer is open for this person and month. */
  canReopen: boolean;
}
export interface HrSalaryCorrectionCheck {
  month: string;
  checked: number;
  proposed: number;
  /** People whose month can't be worked out again now, with the reason. */
  refused: Array<{ userId: string; name: string; reason: string }>;
}

/* ---------- Side by side with the provider ---------- */

export const hrSalaryCompareFields = ["GROSS", "NET_PAY", "PF_EMPLOYEE", "ESI_EMPLOYEE", "PROFESSIONAL_TAX", "WELFARE_FUND_EMPLOYEE", "INCOME_TAX"] as const;
export type HrSalaryCompareField = (typeof hrSalaryCompareFields)[number];
/** The rows of the provider's file, read in the browser. Nothing of it is stored. */
export const hrSalaryCompareSchema = z.strictObject({
  rows: z.array(z.strictObject({ person: required("The person is missing.", 254), values: z.partialRecord(z.enum(hrSalaryCompareFields), amount) })).min(1).max(5000)
});
/** The note of somebody who is in the run and not in the file. */
export const HR_SALARY_NOT_IN_FILE_NOTE = "COMPARE_NOT_IN_FILE";
export interface HrSalaryComparison {
  people: number;
  same: number;
  /** `explained`: the note was written for this result and this amount of the provider. A note for another amount is shown and doesn't count. */
  differences: Array<{ userId: string; name: string; field: HrSalaryCompareField; here: string; provider: string; note: string | null; explained: boolean }>;
  /** In the file and not in the run, twice in the file, or without any figure, by row number. */
  unknownRows: number[];
  /** In the run and not in the file. The note is `HR_SALARY_NOT_IN_FILE_NOTE`. */
  missing: Array<{ userId: string; name: string; note: string | null }>;
  /** Rows of people whom a final settlement of this month pays: not compared. */
  settled: Array<{ row: number; name: string }>;
  /** The reader's own row: not compared. Another person has to do it. */
  ownRow: number | null;
  /** Differences and missing people together. `notCompared`: the rows of the file that were not compared, for whatever reason. */
  counts: { explained: number; unexplained: number; notCompared: number };
}

/* ---------- Legal rules (platform admin) ---------- */

export const payrollRuleStates = ["DRAFT", "APPROVED", "WITHDRAWN"] as const;
export type PayrollRuleState = (typeof payrollRuleStates)[number];
/** What the source is worth. It never replaces the approval. */
export const payrollRuleStandings = ["CONFIRMED", "EXPLAINED_ONLY", "NOT_CONFIRMED"] as const;
export type PayrollRuleStanding = (typeof payrollRuleStandings)[number];
export const PAYROLL_RULE_STANDING_LABELS: Record<PayrollRuleStanding, string> = { CONFIRMED: "Read in the official text", EXPLAINED_ONLY: "Explained officially, the text was not read", NOT_CONFIRMED: "Not confirmed" };
export const payrollRuleKinds = ["WAGE_DEFINITION", "PROVIDENT_FUND", "STATE_INSURANCE", "PROFESSIONAL_TAX", "LABOUR_WELFARE_FUND", "INCOME_TAX", "TAX_YEAR_OF_PAY", "DEDUCTION_LIMIT", "BONUS", "GRATUITY", "LEAVING_PAY_DAYS", "EXIT_EXEMPTIONS", "FILE_FORMAT"] as const;
export type PayrollRuleKind = (typeof payrollRuleKinds)[number];
const source = z.strictObject({ title: required("Name the source.", 200), reference: required("Enter the number or paragraph.", 300), issuedOn: day, address: required("Enter where it can be read.", 500) });
const SCOPES = new Set(["IN", "IN/NEW", "IN/OLD", "IN/PF", "IN/ESI", "IN/TAX", "IN/JOURNAL", "IN/BANK"]);
export const payrollRuleInputSchema = z
  .strictObject({
    kind: z.enum(payrollRuleKinds),
    scope: z.string().refine((s) => SCOPES.has(s) || /^IN-[A-Z]{2}$/.test(s) || /^IN\/BANK-[A-Z0-9]{1,4}$/.test(s), "Write IN, a state like IN-KA, or IN/NEW. A file format: IN/PF, IN/ESI, IN/TAX, IN/BANK, IN/BANK-ABCD, IN/JOURNAL, or a state."),
    from: day,
    to: day.nullable(),
    values: z.unknown(),
    source,
    standing: z.enum(payrollRuleStandings),
    note: optional(1000)
  })
  .refine((r) => r.to === null || r.to >= r.from, { path: ["to"], message: "The last day is before the first." });
export type PayrollRuleInput = z.infer<typeof payrollRuleInputSchema>;
export const payrollRuleSaveSchema = z.strictObject({ version: seen, rule: payrollRuleInputSchema });
const professional = z.strictObject({ name: required("Name the professional.", 120), qualification: required("Enter the qualification.", 120), confirmedOn: day });
export type PayrollProfessional = z.infer<typeof professional>;
export const payrollRuleApproveSchema = z.strictObject({ version: seen, professional });
export const payrollRuleEndSchema = z.strictObject({ version: seen, to: day });
export const payrollRuleWithdrawSchema = z.strictObject({ version: seen, reason: required("Say why.", 500) });
export const payrollPlatformSaveSchema = z.strictObject({ version: seenOrNew, enabled: z.boolean(), lastCheckOn: day.nullable() });
/** A professional has approved the rules and the worked examples as a whole. Another owner must agree before it counts (202, the approvals of the console). */
export const payrollPlatformApproveSchema = z.strictObject({ version: seenOrNew, professional });
/** Takes it back, at once. */
export const payrollPlatformWithdrawSchema = z.strictObject({ version: seenOrNew });
export interface PayrollRuleView extends PayrollRuleInput {
  id: string;
  state: PayrollRuleState;
  version: number;
  enteredBy: string;
  approvedBy: string | null;
  approvedAt: string | null;
  professional: PayrollProfessional | null;
  withdrawnReason: string;
  can: { edit: boolean; approve: boolean };
}
export interface PayrollPlatformView {
  version: number;
  /** Off: no workspace has the module, whatever its plan says. */
  enabled: boolean;
  lastCheckOn: string | null;
  approval: PayrollProfessional | null;
  /** The approval was given for an earlier version of the calculation, so it doesn't count any more. */
  approvalOutdated: boolean;
  /** Asked for, and waiting for another owner. */
  approvalWaits: { professional: PayrollProfessional; requestedBy: string; requestedAt: string; expiresAt: string } | null;
}
export interface PayrollRulesView {
  platform: PayrollPlatformView;
  rules: PayrollRuleView[];
  /** What a run of this month in the first states would miss. */
  gaps: string[];
  /** Active owners of the platform. Whoever wrote a rule can't approve it, so with one owner nothing can be approved. */
  owners: number;
  /** How many researched drafts are not loaded yet. */
  draftsToLoad: number;
}

/** What a workspace sees of the rules. It can't change them. */
export interface HrSalaryRulesView {
  lastCheckOn: string | null;
  approval: PayrollProfessional | null;
  /** `usedInMonths`: approved months of this workspace that used a rule withdrawn since. Nothing is changed by itself. */
  rules: Array<Omit<PayrollRuleView, "enteredBy" | "approvedBy" | "can" | "version"> & { usedInMonths: string[] }>;
}

/* ---------- Words that offers, pay records and salary share ---------- */

/** The one sentence about a small share of basic pay. The law doesn't ask for 50% basic pay: it adds the excess back. */
export function hrBasicShareText(percent: number, ok: boolean, minPercent: number): string {
  if (ok) return `Basic pay is ${percent}% of the total, which meets your setting.`;
  if (percent >= 50) return `Basic pay is ${percent}% of the total, which is less than the ${minPercent}% in your settings.`;
  return `Basic pay is ${percent}% of the total. ${HR_EXCLUDED_PARTS_TEXT}`;
}
export const HR_EXCLUDED_PARTS_TEXT = "Excluded parts are more than half. The part above half counts as wages for PF, ESI and gratuity.";

/** Two spellings of one pay line are one. */
export const hrSalaryPartKey = (label: string): string => label.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
