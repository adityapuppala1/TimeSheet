/**
 * Pure: what an approved format of a file for upload may say. The platform owner copies it from the official description; the program knows no
 * layout of its own. A column is a figure of the approved month or a fixed text, and nothing can be worked out in one.
 */
import { HR_SALARY_AMOUNT_STYLES, type HrSalaryFileField, type HrSalaryFileFormatValues, type HrSalaryFileKind } from "@timesheet/shared";

type Style = NonNullable<HrSalaryFileFormatValues["columns"][number]["style"]>;
const AMOUNT: readonly Style[] = HR_SALARY_AMOUNT_STYLES;
const DAY: readonly Style[] = ["YYYY-MM-DD", "DD/MM/YYYY", "DD-MM-YYYY"];
const MONTH: readonly Style[] = ["YYYY-MM", "MM/YYYY", "MMYYYY"];

/** The styles a field needs one of. null: it is a text. */
export const FIELD_STYLES: Record<HrSalaryFileField, readonly Style[] | null> = {
  EMPLOYEE_CODE: null, NAME: null, FOR_MONTH: MONTH, UNPAID_DAYS: null, GROSS: AMOUNT, WAGES: AMOUNT,
  UAN: null, PF_WAGES_OWN: AMOUNT, PF_WAGES_EMPLOYER: AMOUNT, PF_WAGES_PENSION: AMOUNT, PF_WAGES_INSURANCE: AMOUNT, PF_OWN: AMOUNT, PF_EMPLOYER_FUND: AMOUNT, PF_PENSION: AMOUNT, PF_INSURANCE: AMOUNT, PF_ADMIN: AMOUNT,
  ESI_NUMBER: null, ESI_OWN: AMOUNT, ESI_EMPLOYER: AMOUNT,
  STATE: null, PROFESSIONAL_TAX: AMOUNT,
  PAN: null, TAXABLE: AMOUNT, INCOME_TAX: AMOUNT,
  BANK_ACCOUNT: null, BANK_IFSC: null, BANK_NAME: null, ACCOUNT_HOLDER: null, NET_PAY: AMOUNT,
  JOURNAL_DAY: DAY, ACCOUNT: null, TEXT: null, DEBIT: AMOUNT, CREDIT: AMOUNT
};
const PERSON = ["EMPLOYEE_CODE", "NAME", "FOR_MONTH"] as const;
/** The figures each file has. The first of `must` is what is added up against the approved run. */
export const FILE_FIELDS: Record<HrSalaryFileKind, { all: readonly HrSalaryFileField[]; must: readonly HrSalaryFileField[] }> = {
  PF: { all: [...PERSON, "UNPAID_DAYS", "GROSS", "WAGES", "UAN", "PF_WAGES_OWN", "PF_WAGES_EMPLOYER", "PF_WAGES_PENSION", "PF_WAGES_INSURANCE", "PF_OWN", "PF_EMPLOYER_FUND", "PF_PENSION", "PF_INSURANCE", "PF_ADMIN"], must: ["PF_OWN"] },
  ESI: { all: [...PERSON, "UNPAID_DAYS", "GROSS", "WAGES", "ESI_NUMBER", "ESI_OWN", "ESI_EMPLOYER"], must: ["ESI_OWN"] },
  PROFESSIONAL_TAX: { all: [...PERSON, "GROSS", "STATE", "PROFESSIONAL_TAX"], must: ["PROFESSIONAL_TAX"] },
  INCOME_TAX: { all: [...PERSON, "GROSS", "PAN", "TAXABLE", "INCOME_TAX"], must: ["INCOME_TAX"] },
  BANK: { all: [...PERSON, "BANK_ACCOUNT", "BANK_IFSC", "BANK_NAME", "ACCOUNT_HOLDER", "NET_PAY"], must: ["NET_PAY"] },
  JOURNAL: { all: ["JOURNAL_DAY", "FOR_MONTH", "ACCOUNT", "TEXT", "DEBIT", "CREDIT"], must: ["DEBIT", "CREDIT"] }
};

/** Which file a scope is for. A bank may have a short name: IN/BANK-ABCD. */
export function fileOfScope(scope: string): HrSalaryFileKind {
  if (scope.startsWith("IN-")) return "PROFESSIONAL_TAX";
  const name = scope.replace(/^IN\//, "");
  if (name === "TAX") return "INCOME_TAX";
  return name.startsWith("BANK") ? "BANK" : (name as HrSalaryFileKind);
}

type Column = HrSalaryFileFormatValues["columns"][number];
function columnProblem(c: Column, all: readonly HrSalaryFileField[]): string | null {
  if (c.field === null) return c.style === null ? null : "a fixed text has no style.";
  if (c.text !== "") return "a column is a field or a fixed text, not both.";
  if (!all.includes(c.field)) return `this file has no ${c.field}.`;
  const styles = FIELD_STYLES[c.field];
  if (styles === null) return c.style === null ? null : `${c.field} is a text and has no style.`;
  return c.style !== null && styles.includes(c.style) ? null : `${c.field} needs one of these styles: ${styles.join(", ")}.`;
}
/** Not a letter without an accent, a digit or a common sign. */
export const NOT_ASCII = /[^\x20-\x7e]/;
/** A header or a fixed text is written into the file as it stands, so what would break a line is refused here. */
function textProblem(text: string, { separator, extension, ascii }: HrSalaryFileFormatValues): string | null {
  if (/\p{Cc}/u.test(text)) return "a line end or another control sign can't stand in a text.";
  if (ascii && NOT_ASCII.test(text)) return "the format allows ASCII only, and a text has another sign.";
  if (separator === ",") return null;
  if (text.includes(separator)) return "a text holds the sign that stands between two fields.";
  return extension === "csv" && text.includes('"') ? "a double quote can't stand in a CSV without commas: a reader would take it for the beginning of a field." : null;
}
/** What is wrong with a format, or null. */
export function formatProblem(scope: string, format: HrSalaryFileFormatValues): string | null {
  if (fileOfScope(scope) !== format.file) return "The scope belongs to another file: IN/PF, IN/ESI, IN/TAX, IN/BANK, IN/JOURNAL, or the state of a professional tax.";
  if (/["\r\n0-9A-Za-z.]/.test(format.separator)) return "separator: a letter, a digit, a dot, a quote or a line end can't stand between two fields.";
  if (format.ascii && (format.byteOrderMark || /[^\t\x20-\x7e]/.test(format.separator))) return "ascii: a byte order mark, or a separator with another sign, is not ASCII.";
  const { all, must } = FILE_FIELDS[format.file];
  for (const [i, c] of format.columns.entries()) {
    const wrong = columnProblem(c, all) ?? textProblem(c.text, format) ?? (format.headerRow ? textProblem(c.header, format) : null);
    if (wrong !== null) return `columns.${i}: ${wrong}`;
  }
  const missing = must.find((f) => !format.columns.some((c) => c.field === f));
  return missing === undefined ? null : `The format has no ${missing}, so nobody could compare it with the approved month.`;
}
