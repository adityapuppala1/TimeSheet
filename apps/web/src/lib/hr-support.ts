/** Pure rules and words for HR help, private reports and expenses (HRMS phase 7). */
import {
  HR_CASE_STATUS_LABELS,
  HR_DOCUMENT_MAX_BYTES,
  hrSumMoney,
  type HrCaseRow,
  type HrCaseStatus,
  type HrExpenseAccess,
  type HrExpenseCheck,
  type HrExpenseClaimView,
  type HrExpenseLineInput,
  type HrExpenseStatus,
  type HrHelpAccess,
  type HrPrivateCaseStatus
} from "@timesheet/shared";
import { formatMoney, NO_VALUE } from "./format";
import { uploadFileProblem } from "./hr-documents";

export type Tone = "muted" | "info" | "success" | "warning" | "destructive" | "secondary";
export const CASE_TONES: Record<HrCaseStatus, Tone> = { NEW: "info", ASSIGNED: "info", WAITING: "warning", RESOLVED: "success", CLOSED: "muted" };
export const PRIVATE_TONES: Record<HrPrivateCaseStatus, Tone> = { RECEIVED: "info", IN_PROGRESS: "warning", CLOSED: "muted" };
export const EXPENSE_TONES: Record<HrExpenseStatus, Tone> = { DRAFT: "secondary", PENDING: "info", APPROVED: "warning", REJECTED: "destructive", PAID: "success" };
export const caseStatusLabel = (s: HrCaseStatus) => HR_CASE_STATUS_LABELS[s];

export const errorCode = (error: unknown): string | undefined => (error as { response?: { data?: { code?: string } } } | null)?.response?.data?.code;
export const errorStatus = (error: unknown): number | undefined => (error as { response?: { status?: number } } | null)?.response?.status;

/** "8 Dec 2026". Days ("2026-12-08") are read as that calendar day. */
export function shortDate(iso: string): string {
  const at = /^\d{4}-\d{2}-\d{2}$/.test(iso) ? new Date(`${iso}T12:00:00`) : new Date(iso);
  return at.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
}
export const dateTime = (iso: string) => new Date(iso).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

/** "Closed 8 Dec 2026" or "Resolved 8 Dec 2026"; null while the request is still open. */
export function finishedLine(row: Pick<HrCaseRow, "status" | "resolvedAt" | "closedAt">): string | null {
  if (row.status === "CLOSED" && row.closedAt) return `Closed ${shortDate(row.closedAt)}`;
  if (row.status === "RESOLVED" && row.resolvedAt) return `Resolved ${shortDate(row.resolvedAt)}`;
  return null;
}

const dayKey = (d: Date) => `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;

/** The "Reply by" column of a person's own requests. */
export function replyByLine(row: Pick<HrCaseRow, "status" | "dueAt" | "overdue" | "updatedAt" | "resolvedAt" | "closedAt">, now = new Date()): string {
  if (row.status === "WAITING") return "Your reply needed";
  if (row.status === "RESOLVED" || row.status === "CLOSED") return finishedLine(row) ?? `Updated ${shortDate(row.updatedAt)}`;
  if (row.overdue) return "Overdue";
  if (!row.dueAt) return NO_VALUE;
  const due = new Date(row.dueAt);
  if (dayKey(due) === dayKey(now)) return "Today";
  if (dayKey(due) === dayKey(new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1))) return "Tomorrow";
  return shortDate(row.dueAt);
}

/** An amount from the API's decimal string, for showing only. Sums use the shared BigInt helpers. */
export const money = (amount: string | null | undefined, currency: string): string => formatMoney(amount === null || amount === undefined || amount === "" ? null : Number(amount), currency);

export const todayKey = (now = new Date()) => `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;

/** Which of the support menu entries a person gets. */
export function supportMenus(help: HrHelpAccess | undefined, expense: HrExpenseAccess | undefined, expensesInPlan: boolean) {
  return {
    help: Boolean(help && (help.helpdesk || help.hasCases || help.committee || help.privateKinds.length > 0)),
    desk: Boolean(help?.desk),
    committee: Boolean(help?.committee),
    expenses: Boolean(expense && (expense.expenses || expense.hasClaims || (expensesInPlan && (expense.pays || expense.seesAll))))
  };
}

export const isHeicName = (name: string) => /\.hei[cf]$/i.test(name);
export const HEIC_HELP = "This is an iPhone HEIC photo, which cannot be used. Send it as JPEG, or set the camera's Formats to Most Compatible.";

/** What is wrong with a photo of a receipt before it is sent, in words; null when nothing is seen. The server looks at the content itself. */
export function receiptPhotoProblem(photo: { name: string; size: number }): string | null {
  if (isHeicName(photo.name)) return HEIC_HELP;
  if (photo.size > HR_DOCUMENT_MAX_BYTES) return `This photo is ${(photo.size / 1024 / 1024).toFixed(1)} MB. A receipt can be at most 10 MB: take it again at a lower resolution.`;
  return uploadFileProblem(photo);
}

/** "Hotel, 1 night". */
export function lineLabel(name: string, units: string | null, unit: string | null): string {
  if (!units || !unit) return name;
  const plural = units === "1" || unit === "km" || unit.endsWith("s") ? unit : `${unit}s`;
  return `${name}, ${units} ${plural}`;
}

/** The short tag in the Check column. */
export function checkTag(checks: readonly HrExpenseCheck[]): { label: string; tone: Tone } {
  const words: Record<HrExpenseCheck["code"], string> = {
    RECEIPT_MISSING: "Receipt needed",
    RATE_MISSING: "Rate needed",
    CATEGORY_ARCHIVED: "Category closed",
    FUTURE_DATE: "Date in the future",
    TOO_LATE: "Too old to claim",
    UNITS_MISSING: "Number needed",
    LATE: "Late",
    OVER_LIMIT: "Over limit",
    SAME_RECEIPT: "Receipt used before",
    SAME_EXPENSE: "Possible duplicate",
    PROJECT_OVER_BUDGET: "Project over budget"
  };
  const first = checks[0];
  if (!first) return { label: "OK", tone: "success" };
  const more = checks.length > 1 ? ` +${checks.length - 1}` : "";
  return { label: `${words[first.code]}${more}`, tone: "warning" };
}

/** The label of the reason box for a line that needs one. */
export function reasonQuestion(checks: readonly HrExpenseCheck[], category: string): string {
  const what = category.toLocaleLowerCase("en");
  if (checks.some((c) => c.code === "OVER_LIMIT")) return `Why was the ${what} over the limit?`;
  return `Why is the ${what} claim late?`;
}

/** A saved line as the save route takes it back. */
export const toLineInput = (l: HrExpenseClaimView["items"][number]): HrExpenseLineInput => ({
  id: l.id,
  date: l.date,
  categoryId: l.categoryId,
  amount: l.amount,
  currency: l.currency,
  units: l.units,
  note: l.note,
  reason: l.reason,
  billable: l.billable
});

/** A total per currency of the chosen claims: amounts of two currencies are never added. */
export function totalsByCurrency(rows: ReadonlyArray<{ currency: string; total: string | null }>): Array<{ currency: string; total: string }> {
  const byCurrency = new Map<string, string[]>();
  for (const r of rows) if (r.total !== null) byCurrency.set(r.currency, [...(byCurrency.get(r.currency) ?? []), r.total]);
  return [...byCurrency].map(([currency, amounts]) => ({ currency, total: hrSumMoney(amounts, currency) }));
}
