/**
 * Client for HRMS programme phase 1: organisation, employee code numbering, approval chains and People AI switches.
 * Contract: packages/shared/src/hrms-organisation.ts.
 */
import type {
  HrApprovalChainInput,
  HrApprovalChainKind,
  HrApprovalChainView,
  HrChainTestInput,
  HrChainTestResult,
  HrDepartmentInput,
  HrDepartmentView,
  HrDesignationInput,
  HrDesignationView,
  HrGradeInput,
  HrGradeView,
  HrNextEmployeeCode,
  HrNumberSeriesInput,
  HrNumberSeriesView,
  HrOrgAliasInput,
  HrOrgAliasKind,
  HrOrganisationView,
  HrSeriesScope,
  HrUnmatchedText
} from "@timesheet/shared";
import { api } from "./api";

export const HR_ORG_KEY = ["hr", "org"] as const;
export const HR_NUMBER_SERIES_KEY = ["hr", "number-series"] as const;
export const HR_APPROVAL_CHAINS_KEY = ["hr", "approval-chains"] as const;
export const hrNextCodeKey = (preJoinerId: string, joinDate: string) => ["hr", "next-code", preJoinerId, joinDate] as const;

const item = (kind: string, id?: string) => ["/hr/org", kind, ...(id ? [encodeURIComponent(id)] : [])].join("/");

function orgResource<Input, View>(kind: "departments" | "designations" | "grades") {
  return {
    /** Create without an id, update with one. */
    save: async (input: Input, id?: string) => (id ? (await api.put<View>(item(kind, id), input)).data : (await api.post<View>(item(kind), input)).data),
    archive: async (id: string) => (await api.post<View>(`${item(kind, id)}/archive`, {})).data,
    restore: async (id: string) => (await api.post<View>(`${item(kind, id)}/restore`, {})).data
  };
}

export const hrOrgApi = {
  get: async () => (await api.get<HrOrganisationView>("/hr/org")).data,
  departments: orgResource<HrDepartmentInput, HrDepartmentView>("departments"),
  designations: orgResource<HrDesignationInput, HrDesignationView>("designations"),
  grades: orgResource<HrGradeInput, HrGradeView>("grades"),
  addAlias: async (body: HrOrgAliasInput) => {
    await api.post("/hr/org/aliases", body);
  },
  removeAlias: async (body: { kind: HrOrgAliasKind; text: string }) => {
    await api.post("/hr/org/aliases/remove", body);
  },
  suggest: async () => (await api.post<{ items: HrUnmatchedText[] }>("/hr/org/suggestions", {})).data.items
};

export const hrNumberSeriesApi = {
  list: async () => (await api.get<{ items: HrNumberSeriesView[] }>("/hr/number-series")).data.items,
  save: async (scope: HrSeriesScope, input: HrNumberSeriesInput) => (await api.put<HrNumberSeriesView>(`/hr/number-series/${scope}`, input)).data,
  next: async (preJoinerId: string, joinDate: string) =>
    (await api.get<HrNextEmployeeCode>(`/hr/pre-joiners/${encodeURIComponent(preJoinerId)}/next-code`, { params: { joinDate } })).data
};

export const hrApprovalChainsApi = {
  list: async () => (await api.get<{ items: HrApprovalChainView[] }>("/hr/approval-chains")).data.items,
  save: async (kind: HrApprovalChainKind, input: HrApprovalChainInput) => (await api.put<HrApprovalChainView>(`/hr/approval-chains/${kind}`, input)).data,
  test: async (kind: HrApprovalChainKind, input: HrChainTestInput) => (await api.post<HrChainTestResult>(`/hr/approval-chains/${kind}/test`, input)).data
};
