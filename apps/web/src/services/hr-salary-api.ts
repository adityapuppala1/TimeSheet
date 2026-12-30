/**
 * Every call of the salary screens: /hr/salary/*. Amounts arrive ready as rupee text; nothing here or in the screens works out pay.
 * Queries that may hold pay use SALARY_QUERY, so nothing is kept after leaving, and nothing is written to browser storage.
 */
import type {
  HrSalaryAccessInput,
  HrSalaryAccessView,
  HrSalaryComparison,
  HrSalaryCorrectionCheck,
  HrSalaryCorrectionView,
  HrSalaryEntryInput,
  HrSalaryEntryView,
  HrSalaryItemView,
  HrSalaryMine,
  HrSalaryMyAccess,
  HrSalaryPage,
  HrSalaryPayLine,
  HrSalaryPick,
  HrSalaryResultState,
  HrSalaryResultView,
  HrSalaryRightPick,
  HrSalaryRulesView,
  HrSalaryRunPerson,
  HrSalaryRunRow,
  HrSalaryRunView,
  HrSalarySetupView,
  HrSalarySite
} from "@timesheet/shared";
import { api } from "./api";

export const HR_SALARY_KEY = ["hr", "salary"] as const;
export const HR_SALARY_ACCESS_KEY = ["hr", "salary-access"] as const;
export const SALARY_QUERY = { gcTime: 0, staleTime: 0, retry: false, refetchOnWindowFocus: false } as const;

const base = "/hr/salary";
const run = (id: string) => `${base}/runs/${encodeURIComponent(id)}`;
/** The paths of the three lists. */
export const SALARY_ITEM_PATHS = { LOAN: "loans", RECOVERY: "recoveries", ONE_OFF: "one-offs" } as const;
export type SalaryItemPath = (typeof SALARY_ITEM_PATHS)[keyof typeof SALARY_ITEM_PATHS];

export const hrSalaryApi = {
  access: async () => (await api.get<HrSalaryMyAccess>(`${base}/access`)).data,
  named: async () => (await api.get<HrSalaryAccessView>(`${base}/setup/access`)).data,
  saveNamed: async (body: HrSalaryAccessInput) => (await api.put<HrSalaryAccessView>(`${base}/setup/access`, body)).data,

  /** The reader's own approved results. The server takes the person from the sign-in. */
  mine: async () => (await api.get<HrSalaryMine>(`${base}/me`)).data,
  myMonth: async (month: string) => (await api.get<HrSalaryResultView>(`${base}/me/${encodeURIComponent(month)}`)).data,

  /** For the names in the settings, an External account marked. Super admin only. */
  findRightHolders: async (q: string) => (await api.get<HrSalaryPage<HrSalaryRightPick>>(`${base}/setup/access/people`, { params: { q } })).data,
  /** For every right, also without the People directory. */
  findPeople: async (q: string) => (await api.get<HrSalaryPage<HrSalaryPick>>(`${base}/people`, { params: { q } })).data,
  payLines: async (month?: string) => (await api.get<{ month: string; items: HrSalaryPayLine[] }>(`${base}/pay-lines`, { params: month ? { month } : {} })).data,
  sites: async (month: string) => (await api.get<{ month: string; items: HrSalarySite[] }>(`${base}/setup/sites`, { params: { month } })).data,
  personEntries: async (params: { all?: "1"; page: number }) => (await api.get<HrSalaryPage<HrSalaryEntryView>>(`${base}/setup/people`, { params: { ...params, page: String(params.page) } })).data,

  setup: async (params: { month?: string; userId?: string }) => (await api.get<HrSalarySetupView>(`${base}/setup`, { params })).data,
  propose: async (entries: HrSalaryEntryInput[]) => (await api.post<{ added: number }>(`${base}/setup/entries`, { entries })).data,
  decide: async (ids: string[], decision: "APPROVE" | "REJECT", note: string) => (await api.post<{ decided: number }>(`${base}/setup/entries/decide`, { ids, decision, note })).data,
  withdraw: async (id: string) => (await api.post<{ ok: true }>(`${base}/setup/entries/${encodeURIComponent(id)}/withdraw`, {})).data,
  rules: async () => (await api.get<HrSalaryRulesView>(`${base}/rules`)).data,

  items: async (path: SalaryItemPath, params: { userId?: string; all?: "1"; page: number }) => (await api.get<HrSalaryPage<HrSalaryItemView>>(`${base}/${path}`, { params: { ...params, page: String(params.page) } })).data,
  addItem: async (path: SalaryItemPath, item: unknown) => (await api.post<HrSalaryItemView>(`${base}/${path}`, item)).data,
  changeItem: async (path: SalaryItemPath, id: string, version: number, item: unknown) => (await api.put<HrSalaryItemView>(`${base}/${path}/${encodeURIComponent(id)}`, { version, item })).data,
  closeItem: async (path: SalaryItemPath, id: string, version: number, reason: string) => (await api.post<HrSalaryItemView>(`${base}/${path}/${encodeURIComponent(id)}/close`, { version, reason })).data,

  runs: async () => (await api.get<{ items: HrSalaryRunRow[] }>(`${base}/runs`)).data,
  start: async (month: string) => (await api.post<HrSalaryRunView>(`${base}/runs`, { month })).data,
  run: async (id: string) => (await api.get<HrSalaryRunView>(run(id))).data,
  people: async (id: string, params: { q?: string; state?: HrSalaryResultState; page: number }) =>
    (await api.get<{ items: HrSalaryRunPerson[]; total: number; page: number }>(`${run(id)}/people`, { params: { ...params, page: String(params.page) } })).data,
  result: async (id: string, userId: string) => (await api.get<HrSalaryResultView>(`${run(id)}/people/${encodeURIComponent(userId)}`)).data,
  calculate: async (id: string, seen: number) => (await api.post<HrSalaryRunView>(`${run(id)}/calculate`, { seen })).data,
  note: async (id: string, userId: string, body: { seen: number; code: string; note: string; provider?: string }) => (await api.post<HrSalaryRunView>(`${run(id)}/people/${encodeURIComponent(userId)}/note`, body)).data,
  leaveOut: async (id: string, seen: number, userIds: string[], note: string) => (await api.post<HrSalaryRunView>(`${run(id)}/leave-out`, { seen, userIds, note })).data,
  compare: async (id: string, rows: ReadonlyArray<{ person: string; values: Record<string, string> }>) => (await api.post<HrSalaryComparison>(`${run(id)}/compare`, { rows })).data,
  send: async (id: string, seen: number, fingerprint: string) => (await api.post<HrSalaryRunView>(`${run(id)}/send`, { seen, fingerprint })).data,
  approve: async (id: string, seen: number, fingerprint: string) => (await api.post<HrSalaryRunView>(`${run(id)}/approve`, { seen, fingerprint })).data,
  sendBack: async (id: string, seen: number, reason: string) => (await api.post<HrSalaryRunView>(`${run(id)}/send-back`, { seen, reason })).data,
  markPaid: async (id: string, seen: number, paidOn: string, reference: string) => (await api.post<HrSalaryRunView>(`${run(id)}/mark-paid`, { seen, paidOn, reference })).data,
  discard: async (id: string, seen: number) => (await api.post<HrSalaryRunView>(`${run(id)}/discard`, { seen })).data,

  corrections: async (page: number) => (await api.get<HrSalaryPage<HrSalaryCorrectionView> & { toCheck?: string[] }>(`${base}/corrections`, { params: { page: String(page) } })).data,
  checkMonth: async (month: string) => (await api.post<HrSalaryCorrectionCheck>(`${base}/corrections/check`, { month })).data,
  recordReturned: async (id: string, body: { version: number; lines: Array<{ code: string; amount: string }>; note: string }) =>
    (await api.post<HrSalaryCorrectionView>(`${base}/corrections/${encodeURIComponent(id)}/returned`, body)).data,
  reopenCorrection: async (id: string, version: number) => (await api.post<HrSalaryCorrectionView>(`${base}/corrections/${encodeURIComponent(id)}/reopen`, { version })).data,
  decideCorrection: async (id: string, version: number, decision: "ACCEPT" | "REJECT", note: string) =>
    (await api.post<HrSalaryCorrectionView>(`${base}/corrections/${encodeURIComponent(id)}/decide`, { version, decision, note })).data
};
