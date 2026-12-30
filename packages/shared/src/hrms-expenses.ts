/**
 * HRMS programme phase 7, Support: expense claims (Enterprise). Served under /api/hr/expenses/*. Approval runs on the one engine
 * (hrms-positions.ts, chain kind EXPENSE). Plan: docs/superpowers/plans/2026-12-25-hrms-support.md.
 *
 * MONEY is a decimal string in every request and answer ("4850.00"), never a number. The sums below work on whole minor units with
 * BigInt, in the browser and on the server, so both always show the same total.
 */
import { z } from "zod";
import type { HrOrgPerson } from "./hrms-organisation.js";
import type { HrApprovalRequestView, HrNamed } from "./hrms-positions.js";

const id = z.string().min(1).max(191);
const itemId = z.string().regex(/^[A-Za-z0-9_-]{1,40}$/);
const isRealDay = (text: string) => {
  const at = new Date(`${text}T00:00:00.000Z`);
  return !Number.isNaN(at.getTime()) && at.toISOString().slice(0, 10) === text;
};
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Choose a date.").refine(isRealDay, "Choose a date.");
const required = (message: string, max: number) => z.string().trim().min(1, message).max(max, `Keep this to ${max} characters or fewer.`);
const optional = (max: number) => z.string().trim().max(max, `Keep this to ${max} characters or fewer.`);
const uniqueBy = <T>(items: readonly T[], key: (item: T) => string) => new Set(items.map(key)).size === items.length;
const nameKey = (text: string) => text.trim().toLocaleLowerCase("en");
const version = z.number().int().min(0);

/* ---------- Money ---------- */

/** Currencies without two decimals. Any other three-letter code has two. */
const CURRENCY_DIGITS: Readonly<Record<string, number>> = { BIF: 0, CLP: 0, DJF: 0, GNF: 0, ISK: 0, JPY: 0, KMF: 0, KRW: 0, PYG: 0, RWF: 0, UGX: 0, VND: 0, VUV: 0, XAF: 0, XOF: 0, XPF: 0, BHD: 3, IQD: 3, JOD: 3, KWD: 3, LYD: 3, OMR: 3, TND: 3 };
export const hrCurrencyDigits = (currency: string): number => (Object.hasOwn(CURRENCY_DIGITS, currency) ? CURRENCY_DIGITS[currency] : 2);

const MONEY = /^\d{1,9}(?:\.\d{1,3})?$/;
const RATE = /^\d{1,7}(?:\.\d{1,8})?$/;
const digitsAfter = (text: string) => text.split(".")[1]?.length ?? 0;
const scaled = (text: string, digits: number): bigint => {
  const [whole, part = ""] = text.split(".");
  return BigInt(whole + part.padEnd(digits, "0"));
};
const power = (digits: number): bigint => BigInt(10) ** BigInt(digits);

/** "4850.5", INR -> 485050. The text must have passed the schemas below. */
export const hrMoneyToMinor = (amount: string, currency: string): bigint => scaled(amount, hrCurrencyDigits(currency));
/** 485050, INR -> "4850.50". */
export function hrMoneyFromMinor(minor: bigint, currency: string): string {
  const digits = hrCurrencyDigits(currency);
  const text = minor.toString().padStart(digits + 1, "0");
  return digits === 0 ? text : `${text.slice(0, -digits)}.${text.slice(-digits)}`;
}
/** One amount in the claim's currency, rounded half up to its smallest unit. `rate`: how much of `to` one unit of `from` is worth. */
export function hrConvertMoney(amount: string, from: string, to: string, rate: string): string {
  if (from === to) return hrMoneyFromMinor(hrMoneyToMinor(amount, from), to);
  const top = hrMoneyToMinor(amount, from) * scaled(rate, 8) * power(hrCurrencyDigits(to));
  const bottom = power(hrCurrencyDigits(from) + 8);
  return hrMoneyFromMinor((top + bottom / BigInt(2)) / bottom, to);
}
/** Amounts of ONE currency. Lines are rounded first and added after, so a total always equals the lines shown. */
export const hrSumMoney = (amounts: readonly string[], currency: string): string => hrMoneyFromMinor(amounts.reduce((sum, a) => sum + hrMoneyToMinor(a, currency), BigInt(0)), currency);

const currency = z.string().regex(/^[A-Z]{3}$/, "Choose a currency.");
const isPositive = (text: string) => /[1-9]/.test(text);
const money = z.string().trim().regex(MONEY, "Enter an amount, for example 1250.50.").refine(isPositive, "Enter an amount above zero.");
/** The highest rate typed is far above any real one; 0 is refused. */
const rate = z.string().trim().regex(RATE, "Enter the rate, for example 83.25.").refine(isPositive, "Enter a rate above zero.");
const fits = (amount: string, code: string) => digitsAfter(amount) <= hrCurrencyDigits(code);

/* ---------- Settings (saved by a super admin) ---------- */

/** LINE: each expense. DAY: all of a day's expenses of this category. UNIT: per night, kilometre and so on, times the number on the line. */
export const hrExpenseLimitTypes = ["LINE", "DAY", "UNIT"] as const;
export type HrExpenseLimitType = (typeof hrExpenseLimitTypes)[number];
export const HR_EXPENSE_LIMIT_LABELS: Record<HrExpenseLimitType, string> = { LINE: "For each expense", DAY: "For each day", UNIT: "For each unit" };

export const hrExpenseCategorySchema = z
  .strictObject({
    id: itemId,
    name: required("Name the category.", 60),
    /** In the workspace's expense currency. null = no limit. Going over needs a reason; it is never refused by itself. */
    limit: z.strictObject({ per: z.enum(hrExpenseLimitTypes), amount: money }).nullable(),
    /** "night", "km". Then each line says how many. null = lines have no number of units. */
    unit: required("Name the unit.", 20).nullable(),
    /** Receipts here can show health details: "Read from receipt" is never offered. */
    health: z.boolean(),
    archived: z.boolean()
  })
  .refine((c) => c.limit?.per !== "UNIT" || c.unit !== null, { path: ["unit"], message: "Name the unit, for example night." });
export type HrExpenseCategory = z.infer<typeof hrExpenseCategorySchema>;

export const hrExpenseSettingsInputSchema = z
  .strictObject({
    /** 409 HR_EXPENSE_SETTINGS_CHANGED. */
    version,
    /** Claims are added up and paid in this currency. A claim keeps the one it was started with. */
    currency,
    categories: z
      .array(hrExpenseCategorySchema)
      .min(1)
      .max(40, "Use 40 categories or fewer.")
      .refine((all) => uniqueBy(all, (c) => c.id) && uniqueBy(all, (c) => nameKey(c.name)), "Each category needs its own name.")
      .refine((all) => all.some((c) => !c.archived), "Keep at least one category in use."),
    /** An expense above this needs a receipt. "0" = every expense. null = never. */
    receiptAbove: z.string().trim().regex(MONEY, "Enter an amount, for example 500.").nullable(),
    /** An expense older than this when it is sent is late. null = no window. */
    windowDays: z.number("Enter 1 to 365 days.").int("Enter 1 to 365 days.").min(1, "Enter 1 to 365 days.").max(365, "Enter 1 to 365 days.").nullable(),
    /** WARN: a late expense needs a reason, and the approver sees it. REFUSE: it cannot be sent. */
    lateRule: z.enum(["WARN", "REFUSE"]),
    /** Rates set by the company, to `currency`. A currency listed here cannot be typed on a claim. */
    fixedRates: z.array(z.strictObject({ currency, rate })).max(40, "Use 40 rates or fewer.").refine((all) => uniqueBy(all, (r) => r.currency), "Each currency can have one rate."),
    /** Finance people who pay approved claims. They need no HR role. Empty = everyone with hr:config. */
    payerIds: z.array(id).max(20, "Use 20 people or fewer.").refine((all) => uniqueBy(all, (p) => p), "Each person can be listed once.")
  })
  .refine((s) => s.categories.every((c) => c.limit === null || fits(c.limit.amount, s.currency)), { path: ["categories"], message: "A limit has more decimals than the currency allows." })
  .refine((s) => s.receiptAbove === null || fits(s.receiptAbove, s.currency), { path: ["receiptAbove"], message: "The amount has more decimals than the currency allows." })
  .refine((s) => s.fixedRates.every((r) => r.currency !== s.currency), { path: ["fixedRates"], message: "The company's own currency needs no rate." });
export type HrExpenseSettingsInput = z.infer<typeof hrExpenseSettingsInputSchema>;
export interface HrExpenseSettingsView extends HrExpenseSettingsInput {
  people: HrOrgPerson[];
  /** Category ids on a claim: rename or archive, not remove. */
  used: string[];
  keysReady: boolean;
  /** false until someone saved an EXPENSE approval chain: the default is manager, then an HR approver. */
  chainConfigured: boolean;
  canEdit: boolean;
}

const expenseCategory = (key: string, name: string, unit: string | null = null): HrExpenseCategory => ({ id: key, name, limit: null, unit, health: false, archived: false });
/** `currency` is replaced by the workspace's own default currency while nothing has been saved. No limits until someone sets them. */
export const HR_DEFAULT_EXPENSE_SETTINGS: HrExpenseSettingsInput = {
  version: 0,
  currency: "INR",
  categories: [
    expenseCategory("hotel", "Hotel", "night"),
    expenseCategory("travel", "Train, bus and flight"),
    expenseCategory("taxi", "Taxi and local travel"),
    expenseCategory("own-vehicle", "Own vehicle", "km"),
    expenseCategory("meals", "Meals"),
    expenseCategory("phone", "Phone and internet"),
    expenseCategory("supplies", "Office supplies"),
    expenseCategory("other", "Other")
  ],
  receiptAbove: "500",
  windowDays: 60,
  lateRule: "WARN",
  fixedRates: [],
  payerIds: []
};

/** The words for a chain condition on an EXPENSE chain, where NOT_IN_BUDGET means that a fixed check found something. */
export const HR_EXPENSE_CONDITION_LABELS = { ALWAYS: "Always", NOT_IN_BUDGET: "Only when over a limit, late or over the project budget" } as const;
/** The same for a request: `inBudget` true and false. */
export const HR_EXPENSE_IN_BUDGET_LABELS = { yes: "Within the rules", no: "Needs a closer look" } as const;

/* ---------- Claims ---------- */

export const hrExpenseStatuses = ["DRAFT", "PENDING", "APPROVED", "REJECTED", "PAID"] as const;
export type HrExpenseStatus = (typeof hrExpenseStatuses)[number];
export const HR_EXPENSE_STATUS_LABELS: Record<HrExpenseStatus, string> = { DRAFT: "Draft", PENDING: "Waiting for approval", APPROVED: "Approved, not paid yet", REJECTED: "Sent back", PAID: "Paid" };

export const HR_EXPENSE_MAX_LINES = 50;
export const HR_RECEIPT_MAX_BYTES = 10 * 1024 * 1024;
export const HR_RECEIPT_ACCEPT = ".pdf,.png,.jpg,.jpeg,.webp";
export const HR_RECEIPTS_PER_LINE = 3;

export const hrExpenseLineSchema = z
  .strictObject({
    /** Made by the browser (a UUID), kept for good: a receipt is attached to it. */
    id: z.uuid(),
    date: day,
    categoryId: z.string().min(1, "Choose a category.").max(40),
    amount: money,
    currency,
    /** Nights, kilometres: only for a category with a unit. Whole or one decimal. */
    units: z.string().regex(/^\d{1,6}(?:\.\d)?$/, "Enter a number.").refine(isPositive, "Enter a number above zero.").nullable(),
    note: optional(300),
    /** Why it is over the limit, or late. Asked for by the checks. */
    reason: optional(500),
    /** Only on a claim with a project. */
    billable: z.boolean()
  })
  .refine((l) => fits(l.amount, l.currency), { path: ["amount"], message: "The amount has more decimals than the currency allows." });
export type HrExpenseLineInput = z.infer<typeof hrExpenseLineSchema>;

/** A draft may be saved with no lines. Sending it checks the rest. */
export const hrExpenseClaimSchema = z
  .strictObject({
    version,
    title: required("Enter a title.", 120),
    projectId: id.nullable(),
    lines: z.array(hrExpenseLineSchema).max(HR_EXPENSE_MAX_LINES, `Use ${HR_EXPENSE_MAX_LINES} expenses or fewer.`).refine((all) => uniqueBy(all, (l) => l.id)),
    /** One rate per foreign currency on the claim, for all its lines. A currency with a company rate is not listed. */
    rates: z.array(z.strictObject({ currency, rate })).max(10, "Use 10 currencies or fewer.").refine((all) => uniqueBy(all, (r) => r.currency), "Each currency can have one rate.")
  })
  .refine((c) => c.projectId !== null || c.lines.every((l) => !l.billable), { path: ["projectId"], message: "Choose the project to bill, or untick “Bill to client”." });
export type HrExpenseClaimInput = z.infer<typeof hrExpenseClaimSchema>;
export const hrExpenseVersionSchema = z.strictObject({ version });

/**
 * Fixed checks, the same answer every time. BLOCK stops sending; REASON needs `reason` on the line; WARN is only shown.
 * PROJECT_OVER_BUDGET is shown to approvers, payers and hr:view, not to the person who claims.
 */
export const hrExpenseCheckCodes = ["RECEIPT_MISSING", "RATE_MISSING", "CATEGORY_ARCHIVED", "FUTURE_DATE", "TOO_LATE", "LATE", "OVER_LIMIT", "UNITS_MISSING", "SAME_RECEIPT", "SAME_EXPENSE", "PROJECT_OVER_BUDGET"] as const;
export type HrExpenseCheckCode = (typeof hrExpenseCheckCodes)[number];
export const HR_EXPENSE_CHECK_LEVELS: Record<HrExpenseCheckCode, "BLOCK" | "REASON" | "WARN"> = {
  RECEIPT_MISSING: "BLOCK",
  RATE_MISSING: "BLOCK",
  CATEGORY_ARCHIVED: "BLOCK",
  FUTURE_DATE: "BLOCK",
  TOO_LATE: "BLOCK",
  UNITS_MISSING: "BLOCK",
  LATE: "REASON",
  OVER_LIMIT: "REASON",
  SAME_RECEIPT: "WARN",
  SAME_EXPENSE: "WARN",
  PROJECT_OVER_BUDGET: "WARN"
};
export interface HrExpenseCheck {
  code: HrExpenseCheckCode;
  /** null = the whole claim. */
  lineId: string | null;
  /** One plain sentence, for example "₹350.00 over the limit of ₹4,500.00 a night." */
  message: string;
  /** SAME_RECEIPT and SAME_EXPENSE: the other claim, only when the caller may see it. */
  other: { id: string; code: string } | null;
}

export interface HrReceiptView {
  id: string;
  name: string;
  sizeBytes: number;
  mime: string;
}
export interface HrExpenseLineView extends HrExpenseLineInput {
  category: HrNamed;
  /** In the claim's currency. null while the rate is missing. */
  converted: string | null;
  receipts: HrReceiptView[];
}
export interface HrExpenseRow {
  id: string;
  code: string;
  title: string;
  person: HrOrgPerson | null;
  project: HrNamed | null;
  status: HrExpenseStatus;
  currency: string;
  /** null while a rate is missing. */
  total: string | null;
  lines: number;
  createdAt: string;
  submittedAt: string | null;
  waitingFor: HrOrgPerson | null;
}
export interface HrExpenseList {
  items: HrExpenseRow[];
  total: number;
  page: number;
}
export const HR_EXPENSE_PAGE_SIZE = 50;
/** mine: the caller's own. pay: approved, for payers. all: hr:view. */
export const hrExpenseScopes = ["mine", "pay", "all"] as const;
export type HrExpenseScope = (typeof hrExpenseScopes)[number];

export interface HrExpenseClaimView extends HrExpenseRow {
  version: number;
  items: HrExpenseLineView[];
  /** `fixed`: the company's rate. Copied to the claim when it is sent. */
  rates: Array<{ currency: string; rate: string | null; fixed: boolean }>;
  checks: HrExpenseCheck[];
  /** The part to bill to the client, in the claim's currency. */
  billableTotal: string | null;
  approval: HrApprovalRequestView | null;
  /** Finance sent an approved claim back. */
  returned: { at: string; by: HrOrgPerson | null; note: string } | null;
  payment: { batchId: string; code: string; paidOn: string | null; reference: string | null } | null;
  can: { edit: boolean; submit: boolean; withdraw: boolean; remove: boolean; returnToPerson: boolean };
}

export interface HrExpenseAccess {
  /** The expenses module is on: claims can be sent. */
  expenses: boolean;
  hasClaims: boolean;
  /** May pay: named in the settings, or hr:config when nobody is named. */
  pays: boolean;
  /** hr:view: every claim. */
  seesAll: boolean;
  configure: boolean;
}
export interface HrExpenseOptions {
  currency: string;
  categories: HrExpenseCategory[];
  /** Active projects the caller may log time on. */
  projects: Array<HrNamed & { client: string | null }>;
  fixedRates: Array<{ currency: string; rate: string }>;
  receiptAbove: string | null;
  windowDays: number | null;
  lateRule: "WARN" | "REFUSE";
  readReceipt: boolean;
}

/** Read by AI for the person to check. "" or null when it is not clear. Nothing is stored by the reading. */
export const hrReceiptReadSchema = z.strictObject({ lineId: z.uuid(), receiptId: id });
/**
 * The same before the line exists: POST /expenses/:id/read-file, multipart, `data` (this) then `file`, by the person on a claim they
 * may edit. The file is checked and scanned like any receipt, and not stored: the browser keeps it, saves the line, then uploads it.
 * `categoryId`: the one chosen on the form so far, or null. One that can show health details is refused (409 HR_AI_NOT_FOR_THIS).
 */
export const hrReceiptReadFileSchema = z.strictObject({ categoryId: itemId.nullable() });
export interface HrReceiptFill {
  merchant: string;
  date: string | null;
  amount: string | null;
  currency: string | null;
  /** Fields the model was not sure about: show "Unclear, please check". */
  unclear: Array<"merchant" | "date" | "amount" | "currency">;
}

/* ---------- Paying ---------- */

/** A batch holds approved claims of one currency while finance pays them in the bank. Marked paid as a whole; a paid batch is final. */
export const hrExpenseBatchStatuses = ["OPEN", "PAID", "CANCELLED"] as const;
export type HrExpenseBatchStatus = (typeof hrExpenseBatchStatuses)[number];
export const HR_EXPENSE_BATCH_STATUS_LABELS: Record<HrExpenseBatchStatus, string> = { OPEN: "Being paid", PAID: "Paid", CANCELLED: "Cancelled" };
export const HR_EXPENSE_BATCH_MAX = 200;
export const hrExpenseBatchCreateSchema = z.strictObject({
  claimIds: z.array(id).min(1, "Choose at least one claim.").max(HR_EXPENSE_BATCH_MAX, `Pay up to ${HR_EXPENSE_BATCH_MAX} claims at a time.`).refine((all) => uniqueBy(all, (c) => c)),
  /** Paid with the salary of this month instead of by hand: never both. Needs Salary and tax, and rupees. */
  salaryMonth: z.string().regex(/^2\d{3}-(0[1-9]|1[0-2])$/, "Choose a month.").optional()
});
export type HrExpenseBatchCreateInput = z.infer<typeof hrExpenseBatchCreateSchema>;
export const hrExpenseBatchPaidSchema = z.strictObject({ paidOn: day, reference: optional(80) });
export type HrExpenseBatchPaidInput = z.infer<typeof hrExpenseBatchPaidSchema>;
/** Finance sends an approved claim back: it becomes REJECTED and can be corrected and sent again. */
export const hrExpenseReturnSchema = z.strictObject({ version, note: required("Say what needs to be corrected.", 500) });
export interface HrExpenseBatchRow {
  id: string;
  code: string;
  status: HrExpenseBatchStatus;
  currency: string;
  total: string;
  claims: number;
  createdAt: string;
  createdBy: HrOrgPerson | null;
  paidOn: string | null;
  reference: string | null;
  /** The salary of this month pays it. null: it is paid by hand. */
  salaryMonth: string | null;
}
export interface HrExpenseBatchView extends HrExpenseBatchRow {
  items: HrExpenseRow[];
  can: { markPaid: boolean; cancel: boolean; download: boolean };
}
/** GET /batches/:id.csv. No bank details: those stay in the payroll hand-off. */
export const HR_EXPENSE_CSV_COLUMNS = ["Batch", "Employee code", "Name", "Claim", "Title", "Project", "Currency", "Total", "Billable", "Approved on"] as const;

/** Per currency: amounts of two currencies are never added. */
export interface HrExpenseNumbers {
  days: number;
  waiting: number;
  approvedNotPaid: Array<{ currency: string; amount: string; claims: number }>;
  /** Approved and paid lines, by the day of the expense, largest first. */
  byCategory: Array<{ category: HrNamed; currency: string; amount: string }>;
  byProject: Array<{ project: HrNamed | null; currency: string; amount: string }>;
  byDepartment: Array<{ department: string | null; currency: string; amount: string }>;
}
