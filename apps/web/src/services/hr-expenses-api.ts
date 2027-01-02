/** Client for HRMS phase 7, expense claims: /hr/expenses/*. Contract: packages/shared/src/hrms-expenses.ts. */
import type { QueryClient } from "@tanstack/react-query";
import type {
  HrChainTestResult,
  HrExpenseAccess,
  HrExpenseBatchCreateInput,
  HrExpenseBatchPaidInput,
  HrExpenseBatchRow,
  HrExpenseBatchView,
  HrExpenseClaimInput,
  HrExpenseClaimView,
  HrExpenseList,
  HrExpenseNumbers,
  HrExpenseOptions,
  HrExpenseScope,
  HrExpenseSettingsInput,
  HrExpenseSettingsView,
  HrExpenseStatus,
  HrReceiptFill
} from "@timesheet/shared";
import { runInBackground } from "../lib/run-in-background";
import { onlyReads } from "../lib/upload-progress";
import { api } from "./api";
import { HR_APPROVAL_INBOX_KEY } from "./hr-positions-api";

export const HR_EXPENSES_KEY = ["hr", "expenses"] as const;
export const HR_EXPENSE_ACCESS_KEY = ["hr", "expense-access"] as const;
export const HR_EXPENSE_SETTINGS_KEY = ["hr", "expense-settings"] as const;

/** `leaving`: a claim the caller can no longer open. It is marked stale, not asked for. */
export function refreshExpenses(qc: QueryClient, leaving?: string): void {
  for (const queryKey of [HR_EXPENSE_ACCESS_KEY, HR_APPROVAL_INBOX_KEY]) runInBackground(qc.invalidateQueries({ queryKey }));
  // Not "who will approve": its key holds the claim's version, and asking again for a claim just sent is refused (409).
  const [kind, claimId] = [HR_EXPENSES_KEY.length, HR_EXPENSES_KEY.length + 1];
  const isLeft = (key: readonly unknown[]) => key[kind] === "claim" && key[claimId] === leaving;
  if (leaving) runInBackground(qc.invalidateQueries({ queryKey: [...HR_EXPENSES_KEY, "claim", leaving], refetchType: "none" }));
  runInBackground(qc.invalidateQueries({ queryKey: HR_EXPENSES_KEY, predicate: (q) => q.queryKey[kind] !== "path" && !(leaving && isLeft(q.queryKey)) }));
}

const claim = (id: string) => `/hr/expenses/${encodeURIComponent(id)}`;
const batch = (id: string) => `/hr/expenses/batches/${encodeURIComponent(id)}`;
const receipts = (id: string, lineId: string) => `${claim(id)}/lines/${encodeURIComponent(lineId)}/receipts`;

export interface ExpenseFilters {
  scope: HrExpenseScope;
  status?: HrExpenseStatus;
  q?: string;
  page: number;
}

export const hrExpensesApi = {
  access: async () => (await api.get<HrExpenseAccess>("/hr/expenses/access")).data,
  options: async () => (await api.get<HrExpenseOptions>("/hr/expenses/options")).data,
  settings: async () => (await api.get<HrExpenseSettingsView>("/hr/expenses/settings")).data,
  saveSettings: async (input: HrExpenseSettingsInput) => (await api.put<HrExpenseSettingsView>("/hr/expenses/settings", input)).data,
  list: async (params: ExpenseFilters) => (await api.get<HrExpenseList>("/hr/expenses", { params })).data,
  numbers: async (days: number) => (await api.get<HrExpenseNumbers>("/hr/expenses/numbers", { params: { days } })).data,
  claim: async (id: string) => (await api.get<HrExpenseClaimView>(claim(id))).data,
  create: async (input: HrExpenseClaimInput) => (await api.post<HrExpenseClaimView>("/hr/expenses", input)).data,
  save: async (id: string, input: HrExpenseClaimInput) => (await api.put<HrExpenseClaimView>(claim(id), input)).data,
  remove: async (id: string) => {
    await api.delete(claim(id));
  },
  submit: async (id: string, version: number) => (await api.post<HrExpenseClaimView>(`${claim(id)}/submit`, { version })).data,
  withdraw: async (id: string, version: number) => (await api.post<HrExpenseClaimView>(`${claim(id)}/withdraw`, { version })).data,
  addReceipt: async (id: string, lineId: string, file: File) => {
    const form = new FormData();
    form.append("file", file);
    return (await api.post<HrExpenseClaimView>(receipts(id, lineId), form, { headers: { "Content-Type": "multipart/form-data" } })).data;
  },
  /** Adding goes through the line; removing and opening name only the receipt. */
  removeReceipt: async (id: string, receiptId: string) => (await api.delete<HrExpenseClaimView>(`${claim(id)}/receipts/${encodeURIComponent(receiptId)}`)).data,
  /** A file the browser still holds, before its line exists. Nothing is stored. `data` first, then `file`. */
  readFile: async (id: string, categoryId: string | null, file: File) => {
    const form = new FormData();
    form.append("data", JSON.stringify({ categoryId }));
    form.append("file", file);
    return (await api.post<HrReceiptFill>(`${claim(id)}/read-file`, onlyReads(form), { headers: { "Content-Type": "multipart/form-data" } })).data;
  },
  /** "Scan a receipt": the same before there is a claim. The category has to be chosen. */
  scanFile: async (categoryId: string, file: File) => {
    const form = new FormData();
    form.append("data", JSON.stringify({ categoryId }));
    form.append("file", file);
    return (await api.post<HrReceiptFill>("/hr/expenses/read-file", onlyReads(form), { headers: { "Content-Type": "multipart/form-data" } })).data;
  },
  receipt: async (id: string, receiptId: string) => (await api.get<Blob>(`${claim(id)}/receipts/${encodeURIComponent(receiptId)}`, { responseType: "blob" })).data,
  path: async (id: string) => (await api.post<HrChainTestResult>(`${claim(id)}/path`, {})).data,
  readReceipt: async (id: string, lineId: string, receiptId: string) => (await api.post<HrReceiptFill>(`${claim(id)}/read-receipt`, { lineId, receiptId })).data,
  sendBack: async (id: string, version: number, note: string) => (await api.post<HrExpenseClaimView>(`${claim(id)}/return`, { version, note })).data,
  batches: async () => (await api.get<{ items: HrExpenseBatchRow[] }>("/hr/expenses/batches")).data.items,
  createBatch: async (input: HrExpenseBatchCreateInput) => (await api.post<HrExpenseBatchView>("/hr/expenses/batches", input)).data,
  batch: async (id: string) => (await api.get<HrExpenseBatchView>(batch(id))).data,
  batchCsv: async (id: string) => (await api.get<Blob>(`${batch(id)}.csv`, { responseType: "blob" })).data,
  markPaid: async (id: string, input: HrExpenseBatchPaidInput) => (await api.post<HrExpenseBatchView>(`${batch(id)}/paid`, input)).data,
  cancelBatch: async (id: string) => (await api.post<HrExpenseBatchView>(`${batch(id)}/cancel`, {})).data
};
