/**
 * How stored lines read on the screen: whose share a contribution is, and months and days in words. The calculation keeps short labels and
 * its own dates, and a result is sealed under a mark, so nothing stored is rewritten: it happens when a view is made, for old results too.
 */
import type { HrSalaryLine } from "@timesheet/shared";
import { payrollMonthLabel } from "../payroll-month-guard.service.js";
import type { Paise } from "../salary-tax/engine/index.js";
import { amountText, dayInWords } from "./core.js";

const OWN: ReadonlySet<string> = new Set(["PF_EMPLOYEE", "ESI_EMPLOYEE", "WELFARE_FUND_EMPLOYEE", "PROFESSIONAL_TAX"]);
const EMPLOYER: ReadonlySet<string> = new Set(["PF_EMPLOYER_ALL", "PF_EMPLOYER_FUND", "PF_PENSION", "PF_INSURANCE", "PF_ADMIN", "ESI_EMPLOYER", "WELFARE_FUND_EMPLOYER"]);

/** Of a contribution, also in a correction of an earlier month. undefined: a line that has no two shares. */
export function shareOf(code: string): HrSalaryLine["share"] {
  const base = code.replace(/^(?:USED_UP|TOO_HIGH)_/, "").replace(/_\d{4}-\d{2}$/, "");
  if (OWN.has(base)) return "OWN";
  return EMPLOYER.has(base) ? "EMPLOYER" : undefined;
}

const MONTH = "\\d{4}-(?:0[1-9]|1[0-2])";
const PROGRAM_LABEL = new RegExp(`^(Correction for|Paid too much for|Owed from the salary of|Carried forward from the salary of) (${MONTH})(\\.?)$`);
/** The names the program itself gives: "Paid too much for 2026-09". What a person typed stays as it is. */
export const labelInWords = (label: string): string => label.replace(PROGRAM_LABEL, (_all, what: string, month: string, end: string) => `${what} ${payrollMonthLabel(month)}${end}`);

/** "Provident fund, own share, September 2026". Professional tax has no other half, so its name says enough. */
export function lineLabel(code: string, label: string): string {
  const share = shareOf(code);
  // Only of the program's own names: a loan may be called "Advance, employer". The totals of a run put it after the month.
  const bare = (text: string) => (share === "EMPLOYER" ? text.replace(/, employer$/, "") : text);
  const month = /_(\d{4}-(?:0[1-9]|1[0-2]))$/.exec(code)?.[1];
  const inMonth = month !== undefined && bare(label).endsWith(`, ${month}`);
  const name = bare(labelInWords(inMonth ? bare(label).slice(0, -month.length - 2) : label));
  const parts = [name];
  if (share === "EMPLOYER" && !name.includes("employer's")) parts.push("employer's share");
  if (share === "OWN" && !code.includes("PROFESSIONAL_TAX") && !name.includes("own share")) parts.push("own share");
  if (inMonth) parts.push(payrollMonthLabel(month));
  return parts.join(", ");
}

export const daysInWords = (text: string): string => text.replaceAll(new RegExp(`\\b${MONTH}-(?:0[1-9]|[12]\\d|3[01])\\b`, "g"), dayInWords);
/** Months too. For texts the program wrote as a whole, such as why somebody can't be worked out. */
export const datesInWords = (text: string): string => daysInWords(text).replaceAll(new RegExp(`\\b(?<!-)${MONTH}\\b(?!-)`, "g"), payrollMonthLabel);

/** One line for a screen. */
export function shownLine({ code, label, amount }: { code: string; label: string; amount: Paise }): HrSalaryLine {
  const share = shareOf(code);
  return { code, label: lineLabel(code, label), amount: amountText(amount), ...(share === undefined ? {} : { share }) };
}
