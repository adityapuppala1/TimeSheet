/**
 * Client for private reports: /hr/private-cases/*. Contract: packages/shared/src/hrms-helpdesk.ts.
 * Nothing here is kept: every query that reads it uses gcTime 0 (see PRIVATE_QUERY), and no id or name goes in a query string.
 */
import type { HrOrgPerson, HrPrivateAboutInput, HrPrivateCaseView, HrPrivateCloseInput, HrPrivateHome, HrPrivateProgressInput, HrPrivateRaiseInput, HrPrivateReplyInput } from "@timesheet/shared";
import { api } from "./api";
import { caseForm } from "./hr-help-api";

export const HR_PRIVATE_KEY = ["hr", "private"] as const;
/** Dropped from the cache as soon as the page that asked is gone, and read again every time. */
export const PRIVATE_QUERY = { gcTime: 0, staleTime: 0, retry: false, refetchOnReconnect: false } as const;

const MULTIPART = { headers: { "Content-Type": "multipart/form-data" } };
const url = (id: string) => `/hr/private-cases/${encodeURIComponent(id)}`;

export const hrPrivateApi = {
  home: async () => (await api.get<HrPrivateHome>("/hr/private-cases")).data,
  send: async (data: HrPrivateRaiseInput, files: readonly File[]) => (await api.post<HrPrivateCaseView>("/hr/private-cases", caseForm(data, files), MULTIPART)).data,
  people: async (q: string) => (await api.post<{ items: HrOrgPerson[] }>("/hr/private-cases/people", { q })).data.items,
  unlock: async (personId: string) => {
    await api.post("/hr/private-cases/unlock", { personId });
  },
  get: async (id: string) => (await api.get<HrPrivateCaseView>(url(id))).data,
  file: async (id: string, fileId: string) => (await api.get<Blob>(`${url(id)}/files/${encodeURIComponent(fileId)}`, { responseType: "blob" })).data,
  reply: async (id: string, data: HrPrivateReplyInput, files: readonly File[]) => (await api.post<HrPrivateCaseView>(`${url(id)}/replies`, caseForm(data, files), MULTIPART)).data,
  reopen: async (id: string, version: number, text: string) => (await api.post<HrPrivateCaseView>(`${url(id)}/reopen`, { version, text })).data,
  resend: async (id: string, version: number) => (await api.post<HrPrivateCaseView>(`${url(id)}/resend`, { version })).data,
  start: async (id: string, version: number) => (await api.post<HrPrivateCaseView>(`${url(id)}/start`, { version })).data,
  close: async (id: string, input: HrPrivateCloseInput) => (await api.post<HrPrivateCaseView>(`${url(id)}/close`, input)).data,
  letIn: async (id: string, version: number, memberId: string) => (await api.post<HrPrivateCaseView>(`${url(id)}/let-in`, { version, memberId })).data,
  about: async (id: string, input: HrPrivateAboutInput) => (await api.put<HrPrivateCaseView>(`${url(id)}/about`, input)).data,
  progress: async (id: string, input: HrPrivateProgressInput) => (await api.put<HrPrivateCaseView>(`${url(id)}/progress`, input)).data
};
