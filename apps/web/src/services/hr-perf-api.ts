/**
 * Client for HRMS programme phase 6: /hr/performance/*. Contract: packages/shared/src/hrms-performance.ts;
 * routes: docs/superpowers/plans/2026-12-25-hrms-performance.md.
 */
import type { QueryClient } from "@tanstack/react-query";
import type {
  HrImprovementPlanCreateInput,
  HrImprovementPlanInput,
  HrImprovementPlanList,
  HrImprovementPlanStatus,
  HrImprovementPlanView,
  HrOrgPerson,
  HrPerfAccess,
  HrPerfCalibrationView,
  HrPerfCommentDraft,
  HrPerfCycleInput,
  HrPerfCycleList,
  HrPerfCycleOptions,
  HrPerfCyclePreview,
  HrPerfCycleStatus,
  HrPerfCycleView,
  HrPerfEntryFilter,
  HrPerfEntryList,
  HrPerfEntryView,
  HrPerfExportKind,
  HrPerfGapList,
  HrPerfGoalWording,
  HrPerfGoalWordingRequest,
  HrPerfInboxItem,
  HrPerfLinkOptions,
  HrPerfMine,
  HrPerfPeerContent,
  HrPerfPeerRequestView,
  HrPerfSaved,
  HrPerfSettingsInput,
  HrPerfSettingsView,
  HrPerfSpread
} from "@timesheet/shared";
import { runInBackground } from "../lib/run-in-background";
import { api } from "./api";

export const HR_PERF_KEY = ["hr", "performance"] as const;
export const HR_PERF_ACCESS_KEY = [...HR_PERF_KEY, "access"] as const;
export const HR_PERF_SETTINGS_KEY = ["hr", "performance-settings"] as const;
export const HR_PERF_INBOX_KEY = [...HR_PERF_KEY, "inbox"] as const;
export const hrPerfEntryKey = (id: string) => [...HR_PERF_KEY, "entry", id] as const;

/** An action changes lists, counts and menus. */
export function refreshPerf(qc: QueryClient): void {
  runInBackground(qc.invalidateQueries({ queryKey: HR_PERF_KEY }));
}

/**
 * After answering or declining a feedback request: everything is marked stale and nothing is fetched now. Such a call
 * would be recorded with a name and a time, which would tell when this person acted on an anonymous request.
 */
export function refreshPerfQuietly(qc: QueryClient): void {
  runInBackground(qc.invalidateQueries({ queryKey: HR_PERF_KEY, refetchType: "none" }));
}

const BASE = "/hr/performance";
const enc = encodeURIComponent;
const entry = (id: string) => `${BASE}/entries/${enc(id)}`;
const cycle = (id: string) => `${BASE}/cycles/${enc(id)}`;
const plan = (id: string) => `${BASE}/plans/${enc(id)}`;
const request = (id: string) => `${BASE}/peer-requests/${enc(id)}`;

const get = async <T>(url: string, params?: object) => (await api.get<T>(url, params ? { params } : undefined)).data;
const post = async <T>(url: string, body: unknown = {}) => (await api.post<T>(url, body)).data;
const put = async <T>(url: string, body: unknown) => (await api.put<T>(url, body)).data;

export interface EntryFilters {
  cycleId?: string;
  filter: HrPerfEntryFilter;
  q?: string;
  page: number;
}

export const hrPerfApi = {
  access: () => get<HrPerfAccess>(`${BASE}/access`),
  mine: () => get<HrPerfMine>(`${BASE}/mine`),
  inbox: () => get<{ items: HrPerfInboxItem[]; total: number }>(`${BASE}/inbox`),
  team: (params: EntryFilters) => get<HrPerfEntryList>(`${BASE}/team`, params),
  entries: (cycleId: string, params: EntryFilters) => get<HrPerfEntryList>(`${cycle(cycleId)}/entries`, params),
  linkOptions: (q?: string) => get<HrPerfLinkOptions>(`${BASE}/link-options`, q ? { q } : undefined),
  people: async (q: string) => (await get<{ items: HrOrgPerson[] }>(`${BASE}/people`, { q })).items,

  settings: () => get<HrPerfSettingsView>(`${BASE}/settings`),
  saveSettings: (input: HrPerfSettingsInput) => put<HrPerfSettingsView>(`${BASE}/settings`, input),

  cycles: (params: { status?: HrPerfCycleStatus; page: number }) => get<HrPerfCycleList>(`${BASE}/cycles`, params),
  cycle: (id: string) => get<HrPerfCycleView>(cycle(id)),
  cycleOptions: () => get<HrPerfCycleOptions>(`${BASE}/cycles/options`),
  preview: (input: HrPerfCycleInput) => post<HrPerfCyclePreview>(`${BASE}/cycles/preview`, input),
  createCycle: (input: HrPerfCycleInput) => post<HrPerfCycleView>(`${BASE}/cycles`, input),
  saveCycle: (id: string, version: number, input: HrPerfCycleInput) => put<HrPerfCycleView>(cycle(id), { version, cycle: input }),
  openCycle: (id: string, version: number, people: number) => post<HrPerfCycleView>(`${cycle(id)}/open`, { version, people }),
  closeCycle: (id: string, version: number, unfinished: number) => post<HrPerfCycleView>(`${cycle(id)}/close`, { version, unfinished }),
  saveDates: (id: string, body: unknown) => put<HrPerfCycleView>(`${cycle(id)}/dates`, body),
  removeCycle: async (id: string, version: number) => {
    await api.delete(cycle(id), { params: { version } });
  },
  addPeople: (id: string, people: Array<{ personId: string; reviewerId: string | null }>) => post<HrPerfCycleView>(`${cycle(id)}/people`, { people }),
  handOver: (id: string, items: Array<{ entryId: string; version: number; reviewerId: string | null }>) => post<HrPerfCycleView>(`${cycle(id)}/hand-over`, { items }),
  publish: (id: string, ready: number, missing: number) => post<HrPerfCycleView>(`${cycle(id)}/publish`, { ready, missing }),
  remind: (id: string, step: "GOALS" | "SELF" | "PEER" | "REVIEW") => post<{ told: number }>(`${cycle(id)}/remind`, { step }),
  calibration: (id: string) => get<HrPerfCalibrationView>(`${cycle(id)}/calibration`),
  finishCalibration: (id: string, ready: number, missing: number) => post<HrPerfCalibrationView>(`${cycle(id)}/calibration/finish`, { ready, missing }),
  reopenCalibration: (id: string, reason: string) => post<HrPerfCalibrationView>(`${cycle(id)}/calibration/reopen`, { reason }),
  finalRating: (entryId: string, body: { from: number; to: number; reason: string }) => post<HrPerfCalibrationView>(`${entry(entryId)}/final-rating`, body),
  spread: (id: string) => get<HrPerfSpread>(`${cycle(id)}/spread`),
  exportCsv: async (id: string, kind: HrPerfExportKind) => (await api.get(`${cycle(id)}/export.csv`, { params: { kind }, responseType: "blob" })).data as Blob,

  entry: (id: string) => get<HrPerfEntryView>(entry(id)),
  saveGoals: (id: string, version: number, goals: unknown) => put<HrPerfSaved>(`${entry(id)}/goals`, { version, goals }),
  saveSelf: (id: string, version: number, content: unknown) => put<HrPerfSaved>(`${entry(id)}/self`, { version, content }),
  saveReview: (id: string, version: number, content: unknown) => put<HrPerfSaved>(`${entry(id)}/review`, { version, content }),
  /** Every POST on an entry that answers with the whole entry: goals/submit, self/submit, reopen and so on. */
  act: (id: string, path: string, body: unknown) => post<HrPerfEntryView>(`${entry(id)}/${path}`, body),
  peers: (id: string, version: number, peerIds: string[]) => put<HrPerfEntryView>(`${entry(id)}/peers`, { version, peerIds }),
  goalWording: (id: string, body: HrPerfGoalWordingRequest) => post<HrPerfGoalWording>(`${entry(id)}/ai/goal-wording`, body),
  commentDraft: (id: string) => post<HrPerfCommentDraft>(`${entry(id)}/ai/comment`),
  gaps: (id: string) => post<HrPerfGapList>(`${entry(id)}/ai/gaps`),

  peerRequest: (id: string) => get<HrPerfPeerRequestView>(request(id)),
  savePeer: (id: string, version: number, content: HrPerfPeerContent) => put<HrPerfSaved>(request(id), { version, content }),
  submitPeer: (id: string, version: number) => post<HrPerfPeerRequestView>(`${request(id)}/submit`, { version }),
  declinePeer: (id: string, version: number) => post<HrPerfPeerRequestView>(`${request(id)}/decline`, { version }),

  plans: (params: { status?: HrImprovementPlanStatus; page: number }) => get<HrImprovementPlanList>(`${BASE}/plans`, params),
  plan: (id: string) => get<HrImprovementPlanView>(plan(id)),
  createPlan: (input: HrImprovementPlanCreateInput) => post<HrImprovementPlanView>(`${BASE}/plans`, input),
  savePlan: (id: string, version: number, input: HrImprovementPlanInput) => put<HrImprovementPlanView>(plan(id), { version, plan: input }),
  removePlan: async (id: string, version: number) => {
    await api.delete(plan(id), { params: { version } });
  },
  planAct: (id: string, path: "start" | "extend" | "close" | "read" | "notes", body: unknown) => post<HrImprovementPlanView>(`${plan(id)}/${path}`, body)
};
