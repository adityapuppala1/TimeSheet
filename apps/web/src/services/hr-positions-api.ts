/**
 * Client for HRMS programme phase 2: positions, the headcount plan, requisitions and approval requests.
 * Contract: packages/shared/src/hrms-positions.ts; routes: docs/superpowers/plans/2026-12-25-hrms-positions.md.
 */
import type { QueryClient } from "@tanstack/react-query";
import type {
  HrApprovalDecisionInput,
  HrApprovalInboxItem,
  HrApprovalReassignInput,
  HrApprovalRequestView,
  HrHeadcountPlanInput,
  HrHeadcountPlanView,
  HrHiringAccess,
  HrJobDraft,
  HrJobDraftInput,
  HrOrgChartNode,
  HrOrgPerson,
  HrPositionAction,
  HrPositionBackfillPreview,
  HrPositionBackfillResult,
  HrPositionInput,
  HrPositionList,
  HrPositionListState,
  HrPositionRecordInput,
  HrPositionSummary,
  HrPositionView,
  HrRequisitionInput,
  HrRequisitionList,
  HrRequisitionOptions,
  HrRequisitionPath,
  HrRequisitionPathInput,
  HrRequisitionStatus,
  HrRequisitionView
} from "@timesheet/shared";
import { runInBackground } from "../lib/run-in-background";
import { api } from "./api";

export const HR_POSITIONS_KEY = ["hr", "positions"] as const;
export const HR_PLAN_KEY = ["hr", "headcount-plan"] as const;
export const HR_REQUISITIONS_KEY = ["hr", "requisitions"] as const;
export const HR_HIRING_ACCESS_KEY = ["hr", "requisitions", "access"] as const;
export const HR_APPROVAL_INBOX_KEY = ["hr", "approval-inbox"] as const;

/** A position, plan, requisition or approval write changes what the others show. */
export function refreshHiring(qc: QueryClient): void {
  for (const queryKey of [HR_POSITIONS_KEY, HR_PLAN_KEY, HR_REQUISITIONS_KEY, HR_APPROVAL_INBOX_KEY]) runInBackground(qc.invalidateQueries({ queryKey }));
}

const position = (id: string) => `/hr/positions/${encodeURIComponent(id)}`;
const requisition = (id: string) => `/hr/requisitions/${encodeURIComponent(id)}`;
const approval = (id: string) => `/hr/approval-requests/${encodeURIComponent(id)}`;

export const hrPositionsApi = {
  list: async (params: { state: HrPositionListState; departmentId?: string; q?: string; page: number }) => (await api.get<HrPositionList>("/hr/positions", { params })).data,
  summary: async () => (await api.get<HrPositionSummary>("/hr/positions/summary")).data,
  chart: async () => (await api.get<{ items: HrOrgChartNode[] }>("/hr/positions/chart")).data.items,
  get: async (id: string) => (await api.get<HrPositionView>(position(id))).data,
  create: async (input: HrPositionInput) => (await api.post<HrPositionView>("/hr/positions", input)).data,
  update: async (id: string, input: HrPositionInput) => (await api.put<HrPositionView>(position(id), input)).data,
  record: async (input: HrPositionRecordInput) => (await api.post<HrPositionView>("/hr/positions/record", input)).data,
  backfillPreview: async () => (await api.get<HrPositionBackfillPreview>("/hr/positions/backfill")).data,
  backfill: async () => (await api.post<HrPositionBackfillResult>("/hr/positions/backfill", {})).data,
  submit: async (id: string) => (await api.post<HrPositionView>(`${position(id)}/submit`, {})).data,
  withdraw: async (id: string) => (await api.post<HrPositionView>(`${position(id)}/withdraw`, {})).data,
  setHolder: async (id: string, holderId: string | null) => (await api.put<HrPositionView>(`${position(id)}/holder`, { holderId })).data,
  act: async (id: string, action: HrPositionAction) => (await api.post<HrPositionView>(`${position(id)}/${action}`, {})).data
};

export const hrHeadcountApi = {
  get: async (year: number) => (await api.get<HrHeadcountPlanView>("/hr/headcount-plan", { params: { year } })).data,
  save: async (input: HrHeadcountPlanInput) => (await api.put<HrHeadcountPlanView>("/hr/headcount-plan", input)).data
};

export const hrRequisitionsApi = {
  access: async () => (await api.get<HrHiringAccess>("/hr/requisitions/access")).data,
  options: async () => (await api.get<HrRequisitionOptions>("/hr/requisitions/options")).data,
  people: async (q: string) => (await api.get<{ items: HrOrgPerson[] }>("/hr/requisitions/people", { params: { q } })).data.items,
  path: async (input: HrRequisitionPathInput) => (await api.post<HrRequisitionPath>("/hr/requisitions/path", input)).data,
  draftDescription: async (input: HrJobDraftInput) => (await api.post<HrJobDraft>("/hr/requisitions/draft-description", input)).data,
  list: async (params: { status?: HrRequisitionStatus; q?: string; page: number }) => (await api.get<HrRequisitionList>("/hr/requisitions", { params })).data,
  get: async (id: string) => (await api.get<HrRequisitionView>(requisition(id))).data,
  create: async (input: HrRequisitionInput) => (await api.post<HrRequisitionView>("/hr/requisitions", input)).data,
  update: async (id: string, input: HrRequisitionInput) => (await api.put<HrRequisitionView>(requisition(id), input)).data,
  submit: async (id: string) => (await api.post<HrRequisitionView>(`${requisition(id)}/submit`, {})).data,
  withdraw: async (id: string) => (await api.post<HrRequisitionView>(`${requisition(id)}/withdraw`, {})).data,
  cancel: async (id: string) => (await api.post<HrRequisitionView>(`${requisition(id)}/cancel`, {})).data
};

export const hrApprovalRequestsApi = {
  inbox: async () => (await api.get<{ items: HrApprovalInboxItem[]; total: number }>("/hr/approval-requests/inbox")).data,
  decide: async (requestId: string, input: HrApprovalDecisionInput) => (await api.post<HrApprovalRequestView>(`${approval(requestId)}/decision`, input)).data,
  reassign: async (requestId: string, input: HrApprovalReassignInput) => (await api.post<HrApprovalRequestView>(`${approval(requestId)}/reassign`, input)).data
};
