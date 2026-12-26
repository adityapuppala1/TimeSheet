/** Client for HRMS phase 7, HR help and its settings: /hr/help/*. Contract: packages/shared/src/hrms-helpdesk.ts. */
import type {
  HrCaseList,
  HrCaseListState,
  HrCaseNumbers,
  HrCaseRaiseInput,
  HrCaseRatingInput,
  HrCaseReplyDraft,
  HrCaseReplyInput,
  HrCaseSuggestion,
  HrCaseUpdateInput,
  HrCaseView,
  HrCommitteeAddInput,
  HrCommitteeSettingsView,
  HrCommitteeUpdateInput,
  HrHelpAccess,
  HrHelpdeskSettingsInput,
  HrHelpdeskSettingsView,
  HrHelpOptions,
  HrPolicyAnswer,
  HrPrivateSettingsInput
} from "@timesheet/shared";
import { api } from "./api";

export const HR_HELP_KEY = ["hr", "help"] as const;
export const HR_HELP_ACCESS_KEY = ["hr", "help-access"] as const;
export const HR_HELP_SETTINGS_KEY = ["hr", "help-settings"] as const;
export const HR_COMMITTEE_KEY = ["hr", "committee"] as const;

const MULTIPART = { headers: { "Content-Type": "multipart/form-data" } };
const caseUrl = (id: string) => `/hr/help/cases/${encodeURIComponent(id)}`;
const member = (id: string) => `/hr/help/committee/${encodeURIComponent(id)}`;

/** `data` then `files`, so the server has read the fields before it starts on a file. */
export function caseForm(data: unknown, files: readonly File[]): FormData {
  const out = new FormData();
  out.append("data", JSON.stringify(data));
  for (const file of files) out.append("files", file);
  return out;
}

export interface CaseFilters {
  state: HrCaseListState;
  categoryId?: string;
  q?: string;
  page: number;
}

export const hrHelpApi = {
  access: async () => (await api.get<HrHelpAccess>("/hr/help/access")).data,
  options: async () => (await api.get<HrHelpOptions>("/hr/help/options")).data,
  settings: async () => (await api.get<HrHelpdeskSettingsView>("/hr/help/settings")).data,
  saveSettings: async (input: HrHelpdeskSettingsInput) => (await api.put<HrHelpdeskSettingsView>("/hr/help/settings", input)).data,
  ask: async (question: string) => (await api.post<HrPolicyAnswer>("/hr/help/ask", { question })).data,
  suggestCategory: async (subject: string, details: string) => (await api.post<HrCaseSuggestion>("/hr/help/suggest-category", { subject, details })).data,
  myCases: async (page: number) => (await api.get<HrCaseList>("/hr/help/my-cases", { params: { page } })).data,
  raise: async (data: HrCaseRaiseInput, files: readonly File[]) => (await api.post<HrCaseView>("/hr/help/cases", caseForm(data, files), MULTIPART)).data,
  cases: async (params: CaseFilters) => (await api.get<HrCaseList>("/hr/help/cases", { params })).data,
  numbers: async (days: number) => (await api.get<HrCaseNumbers>("/hr/help/numbers", { params: { days } })).data,
  case: async (id: string) => (await api.get<HrCaseView>(caseUrl(id))).data,
  file: async (id: string, fileId: string) => (await api.get<Blob>(`${caseUrl(id)}/files/${encodeURIComponent(fileId)}`, { responseType: "blob" })).data,
  reply: async (id: string, data: HrCaseReplyInput, files: readonly File[]) => (await api.post<HrCaseView>(`${caseUrl(id)}/replies`, caseForm(data, files), MULTIPART)).data,
  update: async (id: string, input: HrCaseUpdateInput) => (await api.patch<HrCaseView>(caseUrl(id), input)).data,
  resolve: async (id: string, version: number, text: string) => (await api.post<HrCaseView>(`${caseUrl(id)}/resolve`, { version, text })).data,
  close: async (id: string, version: number) => (await api.post<HrCaseView>(`${caseUrl(id)}/close`, { version })).data,
  reopen: async (id: string, version: number, text: string) => (await api.post<HrCaseView>(`${caseUrl(id)}/reopen`, { version, text })).data,
  rate: async (id: string, input: HrCaseRatingInput) => (await api.put<HrCaseView>(`${caseUrl(id)}/rating`, input)).data,
  draftReply: async (id: string) => (await api.post<HrCaseReplyDraft>(`${caseUrl(id)}/draft-reply`, {})).data,
  committee: async () => (await api.get<HrCommitteeSettingsView>("/hr/help/committee")).data,
  addMember: async (input: HrCommitteeAddInput) => (await api.post<HrCommitteeSettingsView>("/hr/help/committee", input)).data,
  updateMember: async (id: string, input: HrCommitteeUpdateInput) => (await api.patch<HrCommitteeSettingsView>(member(id), input)).data,
  removeMember: async (id: string) => (await api.delete<HrCommitteeSettingsView>(member(id))).data,
  saveCommitteeSettings: async (input: HrPrivateSettingsInput) => (await api.put<HrCommitteeSettingsView>("/hr/help/committee/settings", input)).data
};
