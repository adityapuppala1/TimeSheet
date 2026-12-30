/** Salary and tax: the refusals, the transaction, the audit line and exact amounts as text. No amount ever goes into an error, an audit line, a log or a notice. */
import { createHmac } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { AppError } from "../../middleware/error.js";
import { auditManyTx, auditTx } from "../audit.service.js";
import { sameUserId } from "../hr-change/eligibility.js";
import type { HrActor } from "../hr-change/registry.js";
import { hrChecklistToday } from "../hr-checklists/run-views.js";
import { hrOrgTransaction, ipOf } from "../hr-organisation/org-shared.js";
import { payrollMonthLabel } from "../payroll-month-guard.service.js";
import { rupees, type Paise } from "../salary-tax/engine/index.js";

export type Tx = Prisma.TransactionClient;
export type SalaryActor = HrActor;

/** An unknown thing and one that may not be seen read the same. */
export const salaryNotFound = () => new AppError(404, "This was not found.", { code: "HR_SALARY_NOT_FOUND" });
export const salaryInvalid = (message: string) => new AppError(422, message, { code: "HR_SALARY_INVALID" });
export const salaryState = (message: string) => new AppError(409, message, { code: "HR_SALARY_STATE" });
export const salaryChanged = () => new AppError(409, "This has changed. Load it again.", { code: "HR_SALARY_CHANGED" });
export const salaryOwn = (message: string) => new AppError(403, message, { code: "HR_SALARY_OWN" });

/** A lost unique key means that somebody else was faster. */
export const salaryTransaction = <T>(work: (tx: Tx) => Promise<T>, onUnique = salaryChanged(), limits?: { maxWait?: number; timeout?: number }) => hrOrgTransaction(work, () => onUnique, limits);

/** For a write about many people: 500 entries, or a run of thousands. */
export const LONG = { maxWait: 10_000, timeout: 180_000 };

/** `subjectUserId` is on every line, null when it is about nobody: the rules for reading the log need it. */
export const salaryAudit = (tx: Tx, actor: SalaryActor, action: string, entity: string, id: string, meta: Record<string, unknown> & { subjectUserId?: string | null }) =>
  auditTx(tx, actor.id, `hr.salary_${action}`, entity, id, { ...meta, subjectUserId: meta.subjectUserId ?? null }, ipOf(actor));

/**
 * One line for each row of a change of many, written together and LAST: a line needs the row of whoever acts, and their sign-in and every
 * other request of theirs would wait for it until the change is stored.
 */
export const salaryAuditMany = <T extends { id: string }>(tx: Tx, actor: SalaryActor, action: string, entity: string, rows: readonly T[], meta: (row: T) => Prisma.InputJsonObject & { subjectUserId: string | null }) => {
  const byId = new Map(rows.map((r) => [r.id, r]));
  return auditManyTx(tx, actor.id, `hr.salary_${action}`, entity, [...byId.keys()], (id) => meta(byId.get(id)!), ipOf(actor));
};

export const among = (ids: readonly string[], id: string): boolean => ids.some((other) => sameUserId(other, id));
export const idList = (value: unknown): string[] => (Array.isArray(value) ? value.map(String) : []);
export const uniqueIds = (ids: Iterable<string>): string[] => [...new Set(ids)].sort((a, b) => a.localeCompare(b));

/** From the text of a query, already checked to be digits. */
export const pageOf = (text: string | undefined): number => Math.max(1, Number(text ?? "1"));

/** "-1250.50". */
export function amountText(paise: Paise): string {
  const size = paise < 0n ? -paise : paise;
  return `${paise < 0n ? "-" : ""}${size / 100n}.${(size % 100n).toString().padStart(2, "0")}`;
}
/** The other way round, for texts the program wrote itself: a correction that takes money back stands below zero. */
export const amountOf = (text: string): Paise => (text.startsWith("-") ? -rupees(text.slice(1)) : rupees(text));
/** Amounts inside a stored record: a bigint is {"paise":"123"}, so that no other text can be taken for one. */
export const pack = (value: unknown): string => JSON.stringify(value, (_key, v: unknown) => (typeof v === "bigint" ? { paise: v.toString() } : v));
export const unpack = <T>(text: string): T =>
  JSON.parse(text, (_key, v: unknown) => {
    if (typeof v !== "object" || v === null || !("paise" in v) || Object.keys(v).length !== 1) return v;
    return BigInt(String(v.paise));
  }) as T;

/** A keyed mark: without the run's own key nobody can test a guess at an amount against it. */
export const markOf = (salt: string, value: unknown): string => createHmac("sha256", salt).update(typeof value === "string" ? value : pack(value)).digest("hex");

/** The day a moment falls on here: in the zone of the server, as "today" is everywhere in HR. */
export const dayHere = (at: Date): string => hrChecklistToday(at);
/** "3 May 2027". */
export const dayInWords = (day: string): string => `${Number(day.slice(8))} ${payrollMonthLabel(day.slice(0, 7))}`;
/** "2027-01" and the month before or after. */
export function monthShift(month: string, by: number): string {
  const at = Number(month.slice(0, 4)) * 12 + Number(month.slice(5)) - 1 + by;
  return `${String(Math.floor(at / 12)).padStart(4, "0")}-${String((at % 12) + 1).padStart(2, "0")}`;
}
export const monthsBetween = (from: string, to: string): string[] => {
  const out: string[] = [];
  for (let m = from; m <= to; m = monthShift(m, 1)) out.push(m);
  return out;
};
/** April of the tax year a month belongs to. */
export const taxYearStart = (month: string): string => `${Number(month.slice(0, 4)) - (month.slice(5) < "04" ? 1 : 0)}-04`;
/** The contribution period of the State Insurance begins in April and October. */
export const insurancePeriodStart = (month: string): string => {
  const m = month.slice(5);
  if (m >= "04" && m <= "09") return `${month.slice(0, 4)}-04`;
  return m >= "10" ? `${month.slice(0, 4)}-10` : `${Number(month.slice(0, 4)) - 1}-10`;
};
