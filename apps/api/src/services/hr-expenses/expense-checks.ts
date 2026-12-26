/**
 * The fixed checks of an expense claim (programme phase 7 D24). PURE: the form's answer, sending and the approver's view all come from
 * here. BLOCK stops sending, REASON needs a reason on the line, WARN is only shown (HR_EXPENSE_CHECK_LEVELS).
 */
import {
  HR_EXPENSE_CHECK_LEVELS,
  hrConvertMoney,
  hrMoneyFromMinor,
  hrMoneyToMinor,
  hrSumMoney,
  type HrExpenseCategory,
  type HrExpenseCheck,
  type HrExpenseCheckCode,
  type HrExpenseSettingsInput
} from "@timesheet/shared";
import { addDaysKey } from "../leave-calc.js";
import { showMoney } from "./money.js";

export interface CheckedLine {
  id: string;
  date: string;
  categoryId: string;
  amount: string;
  currency: string;
  units: string | null;
  reason: string;
  receipts: number;
}
export interface OtherClaim {
  id: string;
  code: string;
}
/** Another place where the same receipt or expense stands. `claim` null: on this claim, or one the caller may not see. */
export interface SameElsewhere {
  here: boolean;
  claim: OtherClaim | null;
}
export interface ExpenseCheckFacts {
  /** The claim's. While it is not the settings' currency, limits and fixed rates do not apply. */
  currency: string;
  lines: readonly CheckedLine[];
  /** Per foreign currency; missing: no rate yet. */
  rates: ReadonlyMap<string, string>;
  settings: Pick<HrExpenseSettingsInput, "currency" | "categories" | "receiptAbove" | "windowDays" | "lateRule">;
  /** The day it is sent, or was sent. */
  asOf: string;
  /** `date:categoryId` -> what the person's other live claims hold, in `currency`. */
  otherDays: ReadonlyMap<string, string>;
  sameReceipt: ReadonlyMap<string, SameElsewhere>;
  sameExpense: ReadonlyMap<string, SameElsewhere>;
  projectOverBudget: boolean;
}

export const dayKeyOf = (line: Pick<CheckedLine, "date" | "categoryId">) => `${line.date}:${line.categoryId}`;

/** In the claim's currency, or null while its rate is missing. */
export function convertedOf(line: Pick<CheckedLine, "amount" | "currency">, currency: string, rates: ReadonlyMap<string, string>): string | null {
  const rate = line.currency === currency ? "1" : rates.get(line.currency);
  return rate === undefined ? null : hrConvertMoney(line.amount, line.currency, currency, rate);
}

const TEN = BigInt(10);
/** A limit times "2.5" units, rounded half up. */
function timesUnits(limit: string, units: string, currency: string): bigint {
  const [whole, part = "0"] = units.split(".");
  return (hrMoneyToMinor(limit, currency) * BigInt(whole + part) + TEN / BigInt(2)) / TEN;
}

interface Over {
  by: string;
  limit: string;
  per: string;
}

function overLimit(line: CheckedLine, converted: string, category: HrExpenseCategory, f: ExpenseCheckFacts, isLastOfDay: boolean): Over | null {
  const { limit } = category;
  if (!limit) return null;
  const { currency } = f;
  const over = (spent: bigint, allowed: bigint, per: string): Over | null => (spent > allowed ? { by: hrMoneyFromMinor(spent - allowed, currency), limit: limit.amount, per } : null);
  if (limit.per === "LINE") return over(hrMoneyToMinor(converted, currency), hrMoneyToMinor(limit.amount, currency), "for each expense");
  if (limit.per === "UNIT") return line.units === null ? null : over(hrMoneyToMinor(converted, currency), timesUnits(limit.amount, line.units, currency), `a ${category.unit ?? "unit"}`);
  // One day, one answer: on the last line of that day, so the reason is asked for once.
  if (!isLastOfDay) return null;
  const today = f.lines.filter((l) => dayKeyOf(l) === dayKeyOf(line)).flatMap((l) => convertedOf(l, currency, f.rates) ?? []);
  const spent = hrSumMoney([...today, f.otherDays.get(dayKeyOf(line)) ?? "0"], currency);
  return over(hrMoneyToMinor(spent, currency), hrMoneyToMinor(limit.amount, currency), "a day");
}

const sameMessage = (what: "receipt" | "expense", { here, claim }: SameElsewhere): string => {
  if (here) return `The same ${what} is on this claim more than once.`;
  return claim ? `The same ${what} is on claim ${claim.code}.` : `The same ${what} is on another claim.`;
};

const wantsReceipt = (converted: string | null, f: ExpenseCheckFacts): boolean => {
  const { receiptAbove, currency } = f.settings;
  if (receiptAbove === null) return false;
  if (!/[1-9]/.test(receiptAbove)) return true;
  return currency === f.currency && converted !== null && hrMoneyToMinor(converted, currency) > hrMoneyToMinor(receiptAbove, currency);
};

type AddCheck = (code: HrExpenseCheckCode, message: string, other?: OtherClaim | null) => void;

function lateCheck(line: CheckedLine, { settings, asOf }: ExpenseCheckFacts, add: AddCheck): void {
  if (settings.windowDays === null || line.date >= addDaysKey(asOf, -settings.windowDays)) return;
  if (settings.lateRule === "REFUSE") add("TOO_LATE", `This expense is more than ${settings.windowDays} days old, so it cannot be claimed.`);
  else add("LATE", `This expense is more than ${settings.windowDays} days old. Give the reason.`);
}

function lineChecks(line: CheckedLine, f: ExpenseCheckFacts, isLastOfDay: boolean): HrExpenseCheck[] {
  const { settings, currency, asOf } = f;
  const out: HrExpenseCheck[] = [];
  const add: AddCheck = (code, message, other = null) => {
    out.push({ code, lineId: line.id, message, other });
  };
  const category = settings.categories.find((c) => c.id === line.categoryId);
  const converted = convertedOf(line, currency, f.rates);

  if (converted === null) add("RATE_MISSING", `Enter the exchange rate from ${line.currency} to ${currency}.`);
  if (!category || category.archived) add("CATEGORY_ARCHIVED", "This category is no longer used. Choose another one.");
  if (category?.unit && line.units === null) add("UNITS_MISSING", `Say how many: ${category.unit}.`);
  if (line.date > asOf) add("FUTURE_DATE", "The date is in the future.");
  if (wantsReceipt(converted, f) && line.receipts === 0) add("RECEIPT_MISSING", "Add a receipt for this expense.");
  lateCheck(line, f, add);
  const over = category && converted !== null && settings.currency === currency ? overLimit(line, converted, category, f, isLastOfDay) : null;
  if (over) add("OVER_LIMIT", `${showMoney(over.by, currency)} over the limit of ${showMoney(over.limit, currency)} ${over.per}.`);
  const receipt = f.sameReceipt.get(line.id);
  if (receipt) add("SAME_RECEIPT", sameMessage("receipt", receipt), receipt.claim);
  const expense = f.sameExpense.get(line.id);
  if (expense) add("SAME_EXPENSE", sameMessage("expense", expense), expense.claim);
  return out;
}

export function hrExpenseChecks(f: ExpenseCheckFacts): HrExpenseCheck[] {
  const lastOfDay = new Map(f.lines.map((l) => [dayKeyOf(l), l.id]));
  const checks = f.lines.flatMap((l) => lineChecks(l, f, lastOfDay.get(dayKeyOf(l)) === l.id));
  if (f.projectOverBudget) checks.push({ code: "PROJECT_OVER_BUDGET", lineId: null, message: "The project's budget is used up with this claim.", other: null });
  return checks;
}

const levelOf = (c: Pick<HrExpenseCheck, "code">) => HR_EXPENSE_CHECK_LEVELS[c.code];

/** What stops it from being sent: the blocking ones, and those whose reason has not been given. */
export const stopsSending = (checks: readonly HrExpenseCheck[], lines: readonly Pick<CheckedLine, "id" | "reason">[]): HrExpenseCheck[] =>
  checks.filter((c) => levelOf(c) === "BLOCK" || (levelOf(c) === "REASON" && !lines.find((l) => l.id === c.lineId)?.reason));

/** `inBudget` of its approval request: nothing asked for a reason, and the project's budget holds. */
export const isWithinRules = (checks: readonly HrExpenseCheck[]): boolean => checks.every((c) => levelOf(c) !== "REASON" && c.code !== "PROJECT_OVER_BUDGET");

/** Once sent, only what an approver weighs is shown: settings changed later cannot block it any more. */
export const withoutBlocks = (checks: readonly HrExpenseCheck[]): HrExpenseCheck[] => checks.filter((c) => levelOf(c) !== "BLOCK");
