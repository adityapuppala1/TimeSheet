/**
 * Salary and tax, step 3: what comes out of an approved month. Payslips, files for a person to check and upload, and the accounting journal.
 * Under /api/hr/salary/me/payslips, /runs/:id/files and /runs/:id/people/:userId/payslip.
 * Plan: docs/superpowers/plans/2026-12-28-salary-and-tax.md, Part 3.
 *
 * The program sends nothing to a bank, an authority or an accounting system, and stores no file: only that one was made.
 */
import { z } from "zod";
import type { HrOrgPerson } from "./hrms-organisation.js";

const required = (message: string, max: number) => z.string().trim().min(1, message).max(max, `Keep this to ${max} characters or fewer.`);

/* ---------- Payslips ---------- */

export interface HrSalaryPayslipRow {
  month: string;
  /** The payslip of a final settlement. */
  settlement: boolean;
  /** null: approved, and the payment is not recorded yet. */
  paidOn: string | null;
  approvedAt: string | null;
  /** On the payslip itself. It names the very figures that were approved. */
  number: string;
  /** Later months that paid or took a difference for this one. The payslip of this month stays as it was approved. */
  correctedIn: string[];
  notChecked: string | null;
  approvalEnded: string | null;
}
export interface HrSalaryPayslips {
  items: HrSalaryPayslipRow[];
}

/* ---------- Files ---------- */

export const hrSalaryFileKinds = ["PF", "ESI", "PROFESSIONAL_TAX", "INCOME_TAX", "BANK", "JOURNAL"] as const;
export type HrSalaryFileKind = (typeof hrSalaryFileKinds)[number];
export const HR_SALARY_FILE_LABELS: Record<HrSalaryFileKind, string> = {
  PF: "Provident fund",
  ESI: "State Insurance",
  PROFESSIONAL_TAX: "Professional tax",
  INCOME_TAX: "Income tax for the statement",
  BANK: "Bank payment list",
  JOURNAL: "Accounting journal"
};
/** The number of the person each of them needs. Without `numbers` its last four characters stand there. */
export const HR_SALARY_FILE_NUMBERS: Record<HrSalaryFileKind, string | null> = {
  PF: "Provident fund number (UAN)",
  ESI: "State Insurance number",
  PROFESSIONAL_TAX: null,
  INCOME_TAX: "PAN",
  BANK: "Bank account",
  JOURNAL: null
};
/** The first line of every file for checking. It is no authority's and no bank's layout. */
export const HR_SALARY_FILE_CHECK_TEXT = "For checking by a person. This is not an official format: don't upload it.";
export const HR_SALARY_FILE_NO_FORMAT = "No official format is approved for this file, so only the list for checking is offered. The owner of the platform has to enter the format with its official description, and a second person has to approve it.";
export const HR_SALARY_FILE_WARNING = "Check every file before you upload it. The program sends nothing and doesn't know whether an authority or a bank accepts it.";

/** What may stand in a column of an approved format. */
export const hrSalaryFileFields = [
  "EMPLOYEE_CODE", "NAME", "FOR_MONTH", "UNPAID_DAYS", "GROSS", "WAGES",
  "UAN", "PF_WAGES_OWN", "PF_WAGES_EMPLOYER", "PF_WAGES_PENSION", "PF_WAGES_INSURANCE", "PF_OWN", "PF_EMPLOYER_FUND", "PF_PENSION", "PF_INSURANCE", "PF_ADMIN",
  "ESI_NUMBER", "ESI_OWN", "ESI_EMPLOYER",
  "STATE", "PROFESSIONAL_TAX",
  "PAN", "TAXABLE", "INCOME_TAX",
  "BANK_ACCOUNT", "BANK_IFSC", "BANK_NAME", "ACCOUNT_HOLDER", "NET_PAY",
  "JOURNAL_DAY", "ACCOUNT", "TEXT", "DEBIT", "CREDIT"
] as const;
export type HrSalaryFileField = (typeof hrSalaryFileFields)[number];

/** `format`: null is the list for checking. `numbers`: whole bank and identity numbers, with a reason. */
export const hrSalaryFileMakeSchema = z
  .strictObject({
    format: z.string().regex(/^[A-Za-z0-9_-]{1,191}$/, "Load the page again.").nullable(),
    numbers: z.boolean(),
    reason: z.string().trim().max(500, "Keep this to 500 characters or fewer."),
    /** Bank list only, after HR_SALARY_ACCOUNTS_CHANGED: the `seen` of that answer, and why the other accounts are right. */
    accounts: z.strictObject({ seen: z.string().regex(/^[0-9a-f]{64}$/, "Load the page again."), reason: required("Say how these accounts were checked.", 500) }).nullable().default(null),
    /** Bank list only: the month is recorded as paid, and the list is wanted all the same. */
    afterPayment: z.boolean().default(false),
    /** Bank list of a final settlement: which of its two payments. */
    part: z.enum(["WAGES", "GRATUITY"]).nullable().default(null)
  })
  .refine((f) => !f.numbers || f.reason !== "", { path: ["reason"], message: "Say why the whole numbers are needed." });
export type HrSalaryFileMake = z.infer<typeof hrSalaryFileMakeSchema>;

/**
 * The charge of the provident fund has a least amount for the whole company and a month. What the people's charges fall short of it belongs to
 * nobody's pay: it is in no result, no file and no journal, and stands here only.
 */
export const HR_SALARY_FUND_CHARGE_TEXT = "This is for the whole company. It is in nobody's result, in no file and not in the journal: whoever pays the provident fund adds it, and books it by hand. A final settlement of this month that is approved later changes it.";
export const hrSalaryFundChargeQuerySchema = z.strictObject({ month: z.string().regex(/^2\d{3}-(0[1-9]|1[0-2])$/, "Choose a month.") });
export interface HrSalaryFundCharge {
  month: string;
  /** The month's run and the final settlements in it. */
  members: number;
  /** The charges of all members for this month, without those a correction brought for earlier months. */
  charges: string;
  /** null: nobody was a member, and whether the least charge is due then is for a professional. */
  shortfall: string | null;
  rule: { id: string; title: string; reference: string } | null;
  text: string;
  notChecked: string | null;
  approvalEnded: string | null;
}

/** `details` of the refusal HR_SALARY_ACCOUNTS_CHANGED. */
export interface HrSalaryAccountsChanged {
  seen: string;
  people: Array<{ userId: string; name: string }>;
}

export interface HrSalaryFileFormat {
  id: string;
  name: string;
  /** Of a professional tax format: its state. Its file holds the people of that state only. */
  state: string | null;
  from: string;
  source: { title: string; reference: string; issuedOn: string; address: string };
}
export interface HrSalaryFileOffer {
  kind: HrSalaryFileKind;
  label: string;
  /** What the approved run says this file comes to; for the journal, the net pay. The file is refused when it doesn't come to the same. */
  total: string;
  formats: HrSalaryFileFormat[];
  /** Why there is no format to upload. null: there is one. */
  noFormat: string | null;
  /** What the file can hold whole. null: no such number. */
  numbers: string | null;
  /** Why the reader can't have whole numbers. null: they can, or there are none. */
  numbersBarred: string | null;
  /** Why this file can't be made at all now. null: it can. */
  stopped: string | null;
  /** Of the bank list: who is to be paid and has no bank account on record, and what they get together. null: nobody. */
  noAccount?: { people: Array<{ userId: string; name: string }>; total: string } | null;
}
export interface HrSalaryFileMade {
  id: string;
  kind: HrSalaryFileKind;
  /** null: the list for checking. */
  formatName: string | null;
  numbers: boolean;
  reason: string;
  /** Why accounts the approver had not seen were paid. null: there were none. */
  accountsReason: string | null;
  /** Made when the month was recorded as paid already. */
  afterPayment: boolean;
  /** Of a bank list of a final settlement. */
  part: "WAGES" | "GRATUITY" | null;
  /** People, or lines of a journal. */
  rows: number;
  /** Of the approved figures, and of the bytes that were given out. */
  fingerprint: string;
  sha256: string;
  madeBy: HrOrgPerson | null;
  madeAt: string;
}
/** The approved months, the newest first: the way in for whoever makes files and may not open the runs. */
export interface HrSalaryFileMonths {
  /** `person`: whose final settlement it is. null: a month. */
  items: Array<{ runId: string; month: string; state: "APPROVED" | "PAID"; paidOn: string | null; person: string | null }>;
}
export interface HrSalaryFilesView {
  runId: string;
  month: string;
  state: "APPROVED" | "PAID";
  /** The day the payment was recorded for. null: not paid yet. */
  paidOn: string | null;
  /** To be shown with the bank list, and confirmed before it is made. null: the month isn't recorded as paid. Of a settlement it is in `payments`. */
  paidWarning: string | null;
  /** Of a final settlement: its two payments. The bank list is made for one of them. null: a month. */
  payments: Array<{ part: "WAGES" | "GRATUITY"; amount: string; dueOn: string | null; paidOn: string | null; paidWarning: string | null }> | null;
  notChecked: string | null;
  approvalEnded: string | null;
  warning: string;
  offers: HrSalaryFileOffer[];
  /** The newest 100. The content of none is kept. */
  made: HrSalaryFileMade[];
}

/* ---------- Accounts of the journal ---------- */

/** What a journal books, each on an account of the company. DEBIT and CREDIT: the usual side. An amount below zero stands on the other one. */
export const hrSalaryJournalGroups = {
  PAY: { label: "Agreed pay", side: "DEBIT" },
  ONCE: { label: "Paid once", side: "DEBIT" },
  BENEFIT_ALLOWANCE: { label: "Benefit allowances", side: "DEBIT" },
  ARREARS: { label: "Corrections of earlier months", side: "DEBIT" },
  GRATUITY: { label: "Gratuity", side: "DEBIT" },
  LEAVE_ENCASHMENT: { label: "Payment for unused leave", side: "DEBIT" },
  NOTICE_PAY: { label: "Pay instead of notice", side: "DEBIT" },
  EXPENSES: { label: "Repaid expenses", side: "DEBIT" },
  RETURNED: { label: "Contributions returned by the authority", side: "DEBIT" },
  EMPLOYER_PF: { label: "Provident fund, employer's share", side: "DEBIT" },
  EMPLOYER_ESI: { label: "State Insurance, employer's share", side: "DEBIT" },
  EMPLOYER_WELFARE: { label: "Welfare fund, employer's share", side: "DEBIT" },
  OWED: { label: "Owed by people whose pay did not cover the deductions", side: "DEBIT" },
  ROUNDING: { label: "Rounding of net pay", side: "DEBIT" },
  PF_PAYABLE: { label: "Provident fund to pay", side: "CREDIT" },
  ESI_PAYABLE: { label: "State Insurance to pay", side: "CREDIT" },
  PROFESSIONAL_TAX_PAYABLE: { label: "Professional tax to pay", side: "CREDIT" },
  WELFARE_PAYABLE: { label: "Welfare fund to pay", side: "CREDIT" },
  INCOME_TAX_PAYABLE: { label: "Income tax to pay", side: "CREDIT" },
  LOANS: { label: "Loans, instalments", side: "CREDIT" },
  LOAN_INTEREST: { label: "Loans, interest", side: "CREDIT" },
  RECOVERIES: { label: "Recoveries", side: "CREDIT" },
  /** Without an account of its own it goes to the one of OWED, so what was owed is gone once it is taken back. */
  OWED_BACK: { label: "Owed by people, taken back from a later pay", side: "CREDIT" },
  NOTICE_SHORT: { label: "Notice not served", side: "CREDIT" },
  OVERPAID: { label: "Paid too much before", side: "CREDIT" },
  BENEFIT_SHARES: { label: "Shares of benefits", side: "CREDIT" },
  NET_PAY: { label: "Net pay to pay", side: "CREDIT" }
} as const satisfies Record<string, { label: string; side: "DEBIT" | "CREDIT" }>;
export type HrSalaryJournalGroup = keyof typeof hrSalaryJournalGroups;
const accountName = z.string().trim().max(80, "Keep this to 80 characters or fewer.");
const groupNames = Object.keys(hrSalaryJournalGroups) as HrSalaryJournalGroup[];
/** Number or name of the account, as the accounting system knows it. Empty: none; a journal that needs it is refused and names it. */
export const hrSalaryAccountsSchema = z
  .strictObject(Object.fromEntries(groupNames.map((g) => [g, accountName])) as Record<HrSalaryJournalGroup, typeof accountName>)
  .refine((a) => Object.values(a).some((name) => name !== ""), "Enter at least one account.");
export type HrSalaryAccounts = Record<HrSalaryJournalGroup, string>;

/** Amounts with paise, or whole rupees. */
export const HR_SALARY_AMOUNT_STYLES = ["0.00", "0"] as const;
export const hrSalaryFormatStyles = ["0.00", "0", "YYYY-MM-DD", "DD/MM/YYYY", "DD-MM-YYYY", "YYYY-MM", "MM/YYYY", "MMYYYY"] as const;
/** What an approved file format holds. The platform owner enters it from the official description; nothing in the program knows one. */
export const hrSalaryFileFormatSchema = z.strictObject({
  name: required("Name the format.", 80),
  file: z.enum(hrSalaryFileKinds),
  extension: z.enum(["csv", "txt"]),
  /** Between two fields. A comma makes a CSV with quotes; with any other, a value that holds it refuses the file. */
  separator: z.string().min(1, "Enter what stands between two fields.").max(5),
  headerRow: z.boolean(),
  byteOrderMark: z.boolean(),
  /** Letters without accents, digits and signs only. Anything else refuses the file and names the row. Otherwise UTF-8. */
  ascii: z.boolean().default(false),
  lineEnd: z.enum(["CRLF", "LF"]),
  /** `text`: the same in every row. Either a field or a text. `style`: how an amount, a day or a month is written. */
  columns: z
    .array(z.strictObject({ header: z.string().max(80), field: z.enum(hrSalaryFileFields).nullable(), text: z.string().max(80), style: z.enum(hrSalaryFormatStyles).nullable(), mayBeEmpty: z.boolean() }))
    .min(1, "Enter at least one column.")
    .max(60)
});
export type HrSalaryFileFormatValues = z.infer<typeof hrSalaryFileFormatSchema>;
