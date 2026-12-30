/** Pure: the rows of a file from the approved results, the check of their sums against the run, and writing them down. */
import { HR_SALARY_AMOUNT_STYLES, HR_SALARY_FILE_CHECK_TEXT, type HrSalaryFileField, type HrSalaryFileFormatValues, type HrSalaryFileKind, type HrSalaryTotals } from "@timesheet/shared";
import { CSV_EOL, csvCell, neutraliseFormula, UTF8_BOM } from "../../utils/csv.js";
import { lastDay, type AmountLine, type MonthInput, type Paise } from "../salary-tax/engine/index.js";
import { FIELD_STYLES, NOT_ASCII } from "../salary-tax/file-formats.js";
import { amountOf, amountText, salaryInvalid, salaryState } from "./core.js";
import type { JournalLine } from "./journal.js";
import { NOT_WHAT_WAS_APPROVED, type PaidPerson } from "./outputs.js";

/** An amount is a bigint; everything else is a text. null: this row has none. */
export type FileRow = Partial<Record<HrSalaryFileField, Paise | string | null>>;
export interface AboutPerson {
  name: string;
  code: string;
  /** Whole, or the last four characters when the file is made without whole numbers. */
  uan: string | null;
  esi: string | null;
  pan: string | null;
  account: string | null;
  ifsc: string | null;
  bank: string | null;
  holder: string | null;
}

/** The lines of a result each amount is made of, by the beginning of their code. A correction ends in the month it is for. */
const CODES: Partial<Record<HrSalaryFileField, string>> = {
  PF_OWN: "PF_EMPLOYEE", PF_EMPLOYER_FUND: "PF_EMPLOYER_FUND", PF_PENSION: "PF_PENSION", PF_INSURANCE: "PF_INSURANCE", PF_ADMIN: "PF_ADMIN",
  ESI_OWN: "ESI_EMPLOYEE", ESI_EMPLOYER: "ESI_EMPLOYER", PROFESSIONAL_TAX: "PROFESSIONAL_TAX", INCOME_TAX: "INCOME_TAX"
};
type AmountsKind = Exclude<HrSalaryFileKind, "BANK" | "JOURNAL">;
const AMOUNTS: Record<AmountsKind, readonly HrSalaryFileField[]> = {
  PF: ["PF_OWN", "PF_EMPLOYER_FUND", "PF_PENSION", "PF_INSURANCE", "PF_ADMIN"],
  ESI: ["ESI_OWN", "ESI_EMPLOYER"],
  PROFESSIONAL_TAX: ["PROFESSIONAL_TAX"],
  INCOME_TAX: ["INCOME_TAX"]
};
/** null: another line. "": of the month itself. */
const monthIn = (code: string, base: string): string | null => {
  if (code === base) return "";
  return code.startsWith(`${base}_`) && /^\d{4}-\d{2}$/.test(code.slice(base.length + 1)) ? code.slice(base.length + 1) : null;
};

const halves = (input: MonthInput): string => {
  const n = input.unpaid.reduce((t, u) => t + (u.part === "FULL" ? 2 : 1), 0);
  return `${Math.floor(n / 2)}${n % 2 === 1 ? ".5" : ""}`;
};
/** Listed also with nothing to pay: an authority wants to see every member. */
const isListed: Record<AmountsKind, (p: PaidPerson) => boolean> = {
  PF: ({ input }) => !input.afterLeaving && input.providentFund.memberFrom !== null && input.providentFund.memberFrom <= lastDay(input.month),
  ESI: ({ result }) => result.explanation.some((e) => e.code === "ESI_EMPLOYER"),
  PROFESSIONAL_TAX: () => false,
  INCOME_TAX: ({ result }) => result.taxable !== 0n
};

function amountsOf(kind: AmountsKind, lines: readonly AmountLine[]): Map<string, FileRow> {
  const months = new Map<string, FileRow>();
  for (const line of lines) {
    for (const field of AMOUNTS[kind]) {
      const month = monthIn(line.code, CODES[field]!);
      if (month === null) continue;
      const row = months.get(month) ?? {};
      row[field] = ((row[field] as Paise | undefined) ?? 0n) + line.amount;
      months.set(month, row);
    }
  }
  return months;
}
/** Of the month itself. Left out for a result that was approved before they were kept: they are not worked out again. */
const fundWages = (w: PaidPerson["result"]["fundWages"]): FileRow => (w === undefined ? {} : { PF_WAGES_OWN: w.own, PF_WAGES_EMPLOYER: w.employer, PF_WAGES_PENSION: w.pension, PF_WAGES_INSURANCE: w.insurance });
const NO_FUND_WAGES_OF_THEN: FileRow = { PF_WAGES_OWN: null, PF_WAGES_EMPLOYER: null, PF_WAGES_PENSION: null, PF_WAGES_INSURANCE: null };
const FUND_WAGES = new Set(Object.keys(NO_FUND_WAGES_OF_THEN));
/** One row for the month itself, and one for each earlier month that is corrected in it. */
function peopleRows(kind: AmountsKind, p: PaidPerson, who: AboutPerson, stateIn: (userId: string, month: string) => string): FileRow[] {
  const { input, result } = p;
  const months = amountsOf(kind, [...result.deductions, ...result.employerCosts]);
  if (isListed[kind](p) && !months.has("")) months.set("", {});
  const nothing = Object.fromEntries(AMOUNTS[kind].map((f) => [f, 0n]));
  return [...months].sort(([a], [b]) => a.localeCompare(b)).map(([month, amounts]) => ({
    ...nothing,
    ...amounts,
    EMPLOYEE_CODE: who.code,
    NAME: who.name,
    FOR_MONTH: month === "" ? input.month : month,
    // What an earlier month was worked out on is in that month's own file.
    ...(month === "" ? { UNPAID_DAYS: halves(input), GROSS: result.gross, WAGES: result.wages.socialSecurity, TAXABLE: result.taxable, ...fundWages(result.fundWages) } : { UNPAID_DAYS: null, GROSS: null, WAGES: null, TAXABLE: null, ...NO_FUND_WAGES_OF_THEN }),
    UAN: who.uan,
    ESI_NUMBER: who.esi,
    PAN: who.pan,
    STATE: month === "" ? input.state.state : stateIn(p.userId, month)
  }));
}
const bankRow = ({ input, result }: PaidPerson, who: AboutPerson): FileRow => ({ EMPLOYEE_CODE: who.code, NAME: who.name, FOR_MONTH: input.month, BANK_ACCOUNT: who.account, BANK_IFSC: who.ifsc, BANK_NAME: who.bank, ACCOUNT_HOLDER: who.holder, NET_PAY: result.netPay });

export function personRows(kind: Exclude<HrSalaryFileKind, "JOURNAL">, people: readonly PaidPerson[], about: ReadonlyMap<string, AboutPerson>, stateIn: (userId: string, month: string) => string): FileRow[] {
  const named = people.map((p) => ({ p, who: about.get(p.userId)! }));
  // By name and then by id, so that the same month always gives the same bytes.
  named.sort((a, b) => a.who.name.localeCompare(b.who.name) || a.p.userId.localeCompare(b.p.userId));
  if (kind === "BANK") return named.filter(({ p }) => p.result.netPay > 0n).map(({ p, who }) => bankRow(p, who));
  return named.flatMap(({ p, who }) => peopleRows(kind, p, who, stateIn));
}
export const journalRows = (month: string, lines: readonly JournalLine[]): FileRow[] => lines.map((l) => ({ JOURNAL_DAY: l.day, FOR_MONTH: month, ACCOUNT: l.account, TEXT: l.text, DEBIT: l.debit, CREDIT: l.credit }));

/* ---------- The sums ---------- */

const summed = (rows: readonly FileRow[], field: HrSalaryFileField): Paise => rows.reduce((t, r) => t + ((r[field] as Paise | null | undefined) ?? 0n), 0n);
/** What the sealed totals of the run say about each amount of a file. */
export function expectedSums(kind: HrSalaryFileKind, totals: HrSalaryTotals): Map<HrSalaryFileField, Paise> {
  if (kind === "BANK") return new Map([["NET_PAY", amountOf(totals.netPay)]]);
  if (kind === "JOURNAL") return new Map();
  return new Map(AMOUNTS[kind].map((field) => [field, totals.byCode.filter((l) => monthIn(l.code, CODES[field]!) !== null).reduce((t, l) => t + amountOf(l.amount), 0n)]));
}
export const totalOf = (kind: HrSalaryFileKind, totals: HrSalaryTotals): Paise => [...expectedSums(kind, totals).values()].reduce((t, a) => t + a, 0n);
/** Before anything is left out or written: every amount of the file, against the approved run. */
export function assertSums(kind: HrSalaryFileKind, rows: readonly FileRow[], totals: HrSalaryTotals): void {
  const wrong = [...expectedSums(kind, totals)].some(([field, amount]) => summed(rows, field) !== amount);
  if (wrong || (kind === "JOURNAL" && summed(rows, "DEBIT") !== summed(rows, "CREDIT"))) throw salaryState(NOT_WHAT_WAS_APPROVED);
}

/* ---------- Writing ---------- */

const HEADERS: Record<HrSalaryFileField, string> = {
  EMPLOYEE_CODE: "Employee code", NAME: "Name", FOR_MONTH: "For month", UNPAID_DAYS: "Unpaid days", GROSS: "Gross pay", WAGES: "Wages for social security",
  UAN: "UAN", PF_WAGES_OWN: "Wages for provident fund, own share", PF_WAGES_EMPLOYER: "Wages for provident fund, employer", PF_WAGES_PENSION: "Wages for pension", PF_WAGES_INSURANCE: "Wages for insurance", PF_OWN: "Provident fund, own share", PF_EMPLOYER_FUND: "Provident fund, employer", PF_PENSION: "Pension, employer", PF_INSURANCE: "Insurance, employer", PF_ADMIN: "Charges, employer",
  ESI_NUMBER: "State Insurance number", ESI_OWN: "State Insurance, own share", ESI_EMPLOYER: "State Insurance, employer",
  STATE: "State", PROFESSIONAL_TAX: "Professional tax",
  PAN: "PAN", TAXABLE: "Taxable pay", INCOME_TAX: "Income tax",
  BANK_ACCOUNT: "Bank account", BANK_IFSC: "IFSC", BANK_NAME: "Bank", ACCOUNT_HOLDER: "Account holder", NET_PAY: "Net pay",
  JOURNAL_DAY: "Day", ACCOUNT: "Account", TEXT: "Text", DEBIT: "Debit", CREDIT: "Credit"
};
const CHECK_COLUMNS: Record<HrSalaryFileKind, readonly HrSalaryFileField[]> = {
  PF: ["EMPLOYEE_CODE", "NAME", "UAN", "FOR_MONTH", "UNPAID_DAYS", "GROSS", "WAGES", "PF_WAGES_OWN", "PF_WAGES_EMPLOYER", "PF_WAGES_PENSION", "PF_WAGES_INSURANCE", "PF_OWN", "PF_EMPLOYER_FUND", "PF_PENSION", "PF_INSURANCE", "PF_ADMIN"],
  ESI: ["EMPLOYEE_CODE", "NAME", "ESI_NUMBER", "FOR_MONTH", "UNPAID_DAYS", "GROSS", "WAGES", "ESI_OWN", "ESI_EMPLOYER"],
  PROFESSIONAL_TAX: ["EMPLOYEE_CODE", "NAME", "STATE", "FOR_MONTH", "GROSS", "PROFESSIONAL_TAX"],
  INCOME_TAX: ["EMPLOYEE_CODE", "NAME", "PAN", "FOR_MONTH", "GROSS", "TAXABLE", "INCOME_TAX"],
  BANK: ["EMPLOYEE_CODE", "NAME", "ACCOUNT_HOLDER", "BANK_ACCOUNT", "BANK_IFSC", "BANK_NAME", "NET_PAY"],
  JOURNAL: ["JOURNAL_DAY", "ACCOUNT", "TEXT", "DEBIT", "CREDIT"]
};
/** The sums a list for checking ends with. */
const SUMMED: Record<HrSalaryFileKind, readonly HrSalaryFileField[]> = { ...AMOUNTS, BANK: ["NET_PAY"], JOURNAL: ["DEBIT", "CREDIT"] };
/** The number each list is about. A list for checking says where it is not recorded: an approved format refuses such a row. */
const NUMBER_OF: Partial<Record<HrSalaryFileKind, { field: HrSalaryFileField; cell: string; what: string }>> = {
  PF: { field: "UAN", cell: "NO NUMBER RECORDED", what: "provident fund number (UAN)" },
  ESI: { field: "ESI_NUMBER", cell: "NO NUMBER RECORDED", what: "State Insurance number" },
  INCOME_TAX: { field: "PAN", cell: "NO NUMBER RECORDED", what: "PAN" },
  BANK: { field: "BANK_ACCOUNT", cell: "NO ACCOUNT RECORDED", what: "bank account" }
};
/** Whose number is missing, with what they are to be paid when it is the account. */
function missingNumbers(kind: HrSalaryFileKind, rows: readonly FileRow[]): string[] {
  const number = NUMBER_OF[kind];
  const without = number ? rows.filter((r) => !r[number.field]) : [];
  if (!number || without.length === 0) return [];
  const names = [...new Set(without.map((r) => [r.NAME, r.EMPLOYEE_CODE].filter(Boolean).join(" ")))];
  const pay = kind === "BANK" ? ` This list can't pay them ${amountText(summed(without, "NET_PAY"))} in all.` : "";
  const what = `No ${number.what} is recorded for ${names.length} ${names.length === 1 ? "person" : "people"}`;
  return [`${missingText([what, new Set(names)])}${pay} Each is marked "${number.cell}" below.`];
}
/** Only the program writes an amount, so it can't hold a formula: "-2.50" stays a number. */
const plain = (value: Paise | string | null | undefined): string => (typeof value === "bigint" ? amountText(value) : csvCell(value ?? ""));

/** For a person to check: it says so in its first line, and ends with the sums. `also`: what else the reader has to know. */
export function checkList(kind: HrSalaryFileKind, rows: readonly FileRow[], also: readonly string[]): string {
  const columns = CHECK_COLUMNS[kind];
  const number = NUMBER_OF[kind];
  const cell = (row: FileRow, c: HrSalaryFileField) => (c === number?.field && !row[c] ? number.cell : plain(row[c]));
  const sums = columns.map((c, i) => {
    if (SUMMED[kind].includes(c)) return amountText(summed(rows, c));
    return csvCell(i === 0 ? "Total" : "");
  });
  return UTF8_BOM + [[HR_SALARY_FILE_CHECK_TEXT, ...also, ...missingNumbers(kind, rows)].map(csvCell).join(","), columns.map((c) => csvCell(HEADERS[c])).join(","), ...rows.map((r) => columns.map((c) => cell(r, c)).join(",")), sums.join(",")].join(CSV_EOL) + CSV_EOL;
}

type Column = HrSalaryFileFormatValues["columns"][number];
function styled(value: Paise | string, { style }: Column): string {
  if (typeof value === "bigint") {
    if (style !== "0") return amountText(value);
    if (value % 100n !== 0n) throw salaryState("The approved format takes whole rupees only, and an amount of this month has paise. Nothing is rounded here.");
    return (value / 100n).toString();
  }
  const [y, m, d] = value.split("-");
  switch (style) {
    case "DD/MM/YYYY":
      return `${d}/${m}/${y}`;
    case "DD-MM-YYYY":
      return `${d}-${m}-${y}`;
    case "MM/YYYY":
      return `${m}/${y}`;
    case "MMYYYY":
      return `${m}${y}`;
    default:
      return value;
  }
}
/** What stands between two fields can't be part of one. A CSV puts such a text in quotes. */
function fieldText(text: string, { separator, extension }: HrSalaryFileFormatValues): string {
  if (separator === ",") return csvCell(text);
  const clean = neutraliseFormula(text.replaceAll(/[\r\n]+/g, " ").trim());
  if (clean.includes(separator)) throw salaryInvalid(`"${clean}" holds the sign that stands between two fields in this format. Write it differently first.`);
  if (extension === "csv" && clean.includes('"')) throw salaryInvalid(`${clean} holds a double quote, and a program that reads this file would take it for the beginning of a field. Write it differently first.`);
  return clean;
}
/** A header or a fixed text of the approved format: exactly as it was approved. Only a comma or a quote puts it in quotes, as a CSV asks for. */
const approvedText = (text: string, { separator }: HrSalaryFileFormatValues): string => (separator === "," && /[",]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text);
/**
 * One line, read again the way its reader will: a separator of several signs can begin in the field before it, as in "Asha|" and "||". With
 * commas the quotes keep the fields apart.
 */
function joined(cells: readonly string[], format: HrSalaryFileFormatValues, where: string): string {
  if (format.ascii && cells.some((c) => NOT_ASCII.test(c))) throw salaryInvalid(`${where} has a letter or a sign the approved format doesn't allow: ASCII only. Write it differently first.`);
  const line = cells.join(format.separator);
  const again = line.split(format.separator);
  if (format.separator !== "," && (again.length !== cells.length || again.some((c, i) => c !== cells[i]))) throw salaryInvalid(`${where} can't be written in this format: a field ends or begins with a part of the sign that stands between two fields. Write it differently first.`);
  return line;
}
const isAmount = (c: Column) => c.field !== null && FIELD_STYLES[c.field] === HR_SALARY_AMOUNT_STYLES;

const missingText = ([what, names]: [string, ReadonlySet<string>]): string => {
  const more = names.size > 5 ? ` and ${names.size - 5} more` : "";
  return `${what}: ${[...names].slice(0, 5).join(", ")}${more}.`;
};

/** Exactly what the approved format says, and nothing else: no notice and no sums. */
export function formatted(format: HrSalaryFileFormatValues, rows: readonly FileRow[]): string {
  if (format.columns.some((c) => c.field !== null && FUND_WAGES.has(c.field)) && rows.some((r) => r.PF_WAGES_OWN === undefined)) throw salaryState("This month was approved before the wages for provident fund, pension and insurance were kept apart, so a file in this format can't be made for it. An approved month is not worked out again: use the list for checking.");
  const missing = new Map<string, Set<string>>();
  const cell = (row: FileRow, c: Column): string => {
    if (c.field === null) return approvedText(c.text, format);
    const value = row[c.field] ?? null;
    if (value === null || value === "") {
      if (!c.mayBeEmpty) missing.set(HEADERS[c.field], (missing.get(HEADERS[c.field]) ?? new Set()).add(String(row.NAME ?? row.TEXT ?? "")));
      return "";
    }
    const text = styled(value, c);
    return isAmount(c) ? text : fieldText(text, format);
  };
  const lines = rows.map((r, i) => joined(format.columns.map((c) => cell(r, c)), format, `Row ${i + 1} (${String(r.NAME ?? r.TEXT ?? "")})`));
  if (missing.size > 0) throw salaryState(["The format needs something that is not recorded.", ...[...missing].map(missingText)].join(" "));
  const head = format.headerRow ? [joined(format.columns.map((c) => approvedText(c.header, format)), format, "The line of the headers")] : [];
  const end = format.lineEnd === "CRLF" ? CSV_EOL : "\n";
  return (format.byteOrderMark ? UTF8_BOM : "") + [...head, ...lines].map((l) => l + end).join("");
}
