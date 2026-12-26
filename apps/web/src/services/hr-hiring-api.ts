/**
 * Client for HRMS programme phase 3, signed in: /hr/hiring/*. Contract: packages/shared/src/hrms-hiring.ts;
 * routes: docs/superpowers/plans/2026-12-25-hrms-hiring.md. The public careers client is careers-api.ts.
 */
import type { QueryClient } from "@tanstack/react-query";
import type {
  HrApplicationList,
  HrApplicationListState,
  HrApplicationMoveInput,
  HrApplicationRejectInput,
  HrApplicationView,
  HrBoardView,
  HrCandidateAddInput,
  HrCandidateEmailInput,
  HrCandidateImportInput,
  HrCandidateImportResult,
  HrCandidateUpdateDraft,
  HrCandidateUpdateInput,
  HrHiringDashboard,
  HrHiringSettingsInput,
  HrHiringSettingsView,
  HrJobAction,
  HrJobCloseReason,
  HrJobCreateInput,
  HrJobInput,
  HrJobList,
  HrJobOptions,
  HrJobRow,
  HrJobStatus,
  HrJobView,
  HrReferralInput,
  HrReferralsView,
  HrResumeFill
} from "@timesheet/shared";
import { runInBackground } from "../lib/run-in-background";
import { api } from "./api";
import { HR_HIRING_ACCESS_KEY, HR_REQUISITIONS_KEY } from "./hr-positions-api";

export const HR_HIRING_KEY = ["hr", "hiring"] as const;
export const HR_HIRING_SETTINGS_KEY = ["hr", "hiring-settings"] as const;

/** A job or application write changes boards, lists, counts, requisitions and the menu. */
export function refreshRecruiting(qc: QueryClient): void {
  for (const queryKey of [HR_HIRING_KEY, HR_REQUISITIONS_KEY, HR_HIRING_ACCESS_KEY]) runInBackground(qc.invalidateQueries({ queryKey }));
}

const job = (id: string) => `/hr/hiring/jobs/${encodeURIComponent(id)}`;
const application = (id: string) => `/hr/hiring/applications/${encodeURIComponent(id)}`;
const candidate = (id: string) => `/hr/hiring/candidates/${encodeURIComponent(id)}`;
const MULTIPART = { headers: { "Content-Type": "multipart/form-data" } };

function form(fields: { data?: unknown; jobId?: string; resume?: File | null }): FormData {
  const out = new FormData();
  if (fields.data !== undefined) out.append("data", JSON.stringify(fields.data));
  if (fields.jobId) out.append("jobId", fields.jobId);
  // The file goes last, so the server has read the fields before it starts on the file.
  if (fields.resume) out.append("resume", fields.resume);
  return out;
}

export interface ApplicationFilters {
  state: HrApplicationListState;
  jobId?: string;
  stageId?: string;
  source?: string;
  q?: string;
  page: number;
}

export const hrHiringApi = {
  dashboard: async (timeZone?: string) => (await api.get<HrHiringDashboard>("/hr/hiring/dashboard", { params: { timeZone } })).data,
  settings: async () => (await api.get<HrHiringSettingsView>("/hr/hiring/settings")).data,
  saveSettings: async (input: HrHiringSettingsInput) => (await api.put<HrHiringSettingsView>("/hr/hiring/settings", input)).data,
  jobs: async (params: { status?: HrJobStatus; q?: string; page: number }) => (await api.get<HrJobList>("/hr/hiring/jobs", { params })).data,
  options: async () => (await api.get<HrJobOptions>("/hr/hiring/jobs/options")).data,
  job: async (id: string) => (await api.get<HrJobView>(job(id))).data,
  createJob: async (input: HrJobCreateInput) => (await api.post<HrJobView>("/hr/hiring/jobs", input)).data,
  updateJob: async (id: string, input: HrJobInput) => (await api.put<HrJobView>(job(id), input)).data,
  jobAction: async (id: string, action: HrJobAction, reason?: HrJobCloseReason) => (await api.post<HrJobView>(`${job(id)}/${action}`, reason ? { reason } : {})).data,
  board: async (id: string, params: { q?: string; source?: string }) => (await api.get<HrBoardView>(`${job(id)}/board`, { params })).data,
  applications: async (params: ApplicationFilters) => (await api.get<HrApplicationList>("/hr/hiring/applications", { params })).data,
  application: async (id: string) => (await api.get<HrApplicationView>(application(id))).data,
  add: async (data: HrCandidateAddInput, resume: File | null) => (await api.post<HrApplicationView>("/hr/hiring/applications", form({ data, resume }), MULTIPART)).data,
  readResume: async (jobId: string, resume: File) => (await api.post<HrResumeFill>("/hr/hiring/applications/read-resume", form({ jobId, resume }), MULTIPART)).data,
  importRows: async (input: HrCandidateImportInput) => (await api.post<HrCandidateImportResult>("/hr/hiring/applications/import", input)).data,
  move: async (id: string, input: HrApplicationMoveInput) => (await api.post<HrApplicationView>(`${application(id)}/move`, input)).data,
  note: async (id: string, text: string) => (await api.post<HrApplicationView>(`${application(id)}/notes`, { text })).data,
  reject: async (id: string, input: HrApplicationRejectInput) => (await api.post<HrApplicationView>(`${application(id)}/reject`, input)).data,
  withdraw: async (id: string, fromStageId: string) => (await api.post<HrApplicationView>(`${application(id)}/withdraw`, { fromStageId })).data,
  reopen: async (id: string) => (await api.post<HrApplicationView>(`${application(id)}/reopen`, {})).data,
  email: async (id: string, input: HrCandidateEmailInput) => (await api.post<HrApplicationView>(`${application(id)}/email`, input)).data,
  draftUpdate: async (id: string) => (await api.post<HrCandidateUpdateDraft>(`${application(id)}/update-draft`, {})).data,
  details: async (id: string, input: HrCandidateUpdateInput) => (await api.put<HrApplicationView>(`${application(id)}/details`, input)).data,
  replaceResume: async (id: string, resume: File) => (await api.put<HrApplicationView>(`${application(id)}/resume`, form({ resume }), MULTIPART)).data,
  resume: async (id: string) => (await api.get<Blob>(`${application(id)}/resume`, { responseType: "blob" })).data,
  evidence: async (id: string) => (await api.post<HrApplicationView>(`${application(id)}/evidence`, {})).data,
  merge: async (candidateId: string, duplicateId: string) => {
    await api.post(`${candidate(candidateId)}/merge`, { duplicateId });
  },
  erase: async (candidateId: string) => {
    await api.post(`${candidate(candidateId)}/erase`, {});
  },
  exportData: async (candidateId: string) => (await api.get<Blob>(`${candidate(candidateId)}/export`, { responseType: "blob" })).data,
  referrals: async () => (await api.get<HrReferralsView>("/hr/hiring/referrals")).data,
  refer: async (data: HrReferralInput, resume: File) => (await api.post<HrReferralsView>("/hr/hiring/referrals", form({ data, resume }), MULTIPART)).data
};

/** Every job this person sees (with one status, or any), for pickers: the list itself is served a page at a time. */
export async function allHiringJobs(status?: HrJobStatus): Promise<HrJobRow[]> {
  const all: HrJobRow[] = [];
  for (let page = 1; ; page++) {
    const next = await hrHiringApi.jobs({ status, page });
    all.push(...next.items);
    if (next.items.length === 0 || all.length >= next.total) return all;
  }
}
