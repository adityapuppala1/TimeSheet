/**
 * Client for the 7.6 HR policies: work from home (/api/attendance/wfh) and probation
 * (/api/attendance/probation). The status read (`hrPolicyApi.status`) lives in attendance-api.ts.
 * Shapes mirror apps/api/src/services/work-from-home.service.ts and probation.service.ts.
 */
import type { HrDocumentQueuePage, HrDocumentTypeInput, HrDocumentTypeView, HrDocumentView, HrApprovalScope, HrApprovalsList, HrChangeRequestView, HrDirectoryPage, HrProfileRevealed, HrProfileSensitiveField, HrProfileUpdate, HrProfileView, HrRevealedValues, HrSensitiveChange, HrSubjectChangeView, HrmsSettingsInput, HrmsSettingsView, HrmsStatusView } from "@timesheet/shared";
import { saveBlob } from "../lib/download";
import { api } from "./api";

export type WfhStatus = "PENDING" | "APPROVED" | "REJECTED" | "CANCELLED";

export interface WfhRequest {
  id: string;
  user?: { id: string; name: string; email: string; avatarUrl: string | null };
  startDate: string;
  endDate: string;
  days: number;
  dayKeys: string[];
  quarter: string;
  /** Null for anyone who is neither the requester nor an approver. */
  reason: string | null;
  status: WfhStatus;
  overQuota: boolean;
  source: string;
  decidedAt: string | null;
  decisionNote: string | null;
  cancelledAt: string | null;
  cancelReason: string | null;
  createdAt: string;
}

export interface MyWfh {
  eligible: boolean;
  workMode: string | null;
  eligibleModes: string[];
  quarter: string;
  quarterFrom: string;
  quarterTo: string;
  quota: number;
  approved: number;
  pending: number;
  remaining: number;
  requiresApproval: boolean;
  overQuotaRule: "BLOCK" | "ALLOW_FLAGGED";
  requests: WfhRequest[];
}

export interface WfhInboxItem extends WfhRequest {
  onBehalfOf: string | null;
  quarterUsed: number;
  quota: number;
}

export interface WfhTeamDay {
  userId: string;
  date: string;
  status: string;
}

export interface WfhReportPerson {
  userId: string;
  name: string;
  email: string;
  employeeCode: string | null;
  department: string | null;
  workMode: string | null;
  eligible: boolean;
  approved: number;
  pending: number;
  remaining: number | null;
  overQuota: boolean;
}

export interface WfhReport {
  quarter: string;
  quota: number;
  eligibleModes: string[];
  people: WfhReportPerson[];
}

export const wfhApi = {
  me: async () => (await api.get<MyWfh>("/attendance/wfh/me")).data,
  request: async (body: { startDate: string; endDate: string; reason?: string }) => (await api.post<WfhRequest>("/attendance/wfh/me", body)).data,
  cancel: async (id: string) => (await api.post(`/attendance/wfh/me/${id}/cancel`)).data,
  /** Administrators only: cancels a pending or approved request and emails the person. Reason is 3 to 500 characters. */
  adminCancel: async (id: string, reason: string) => (await api.post<{ id: string; status: "CANCELLED" }>(`/attendance/wfh/${id}/admin-cancel`, { reason })).data,
  inbox: async () => (await api.get<{ total: number; items: WfhInboxItem[] }>("/attendance/wfh/inbox")).data,
  decide: async (id: string, decision: "APPROVE" | "REJECT", note?: string) => (await api.post(`/attendance/wfh/inbox/${id}/decision`, { decision, ...(note ? { note } : {}) })).data,
  team: async (from: string, to: string) => (await api.get<{ enabled: boolean; items: WfhTeamDay[] }>("/attendance/wfh/team", { params: { from, to } })).data,
  report: async (quarter: string) => (await api.get<WfhReport>("/attendance/wfh/report", { params: { quarter } })).data,
  /** Admins: the open (pending or approved) requests of one quarter, so one can be cancelled. */
  requests: async (quarter: string) => (await api.get<{ quarter: string; items: WfhRequest[] }>("/attendance/wfh/requests", { params: { quarter } })).data
};

export type ProbationState = "CONFIRMED" | "ON_PROBATION" | "DUE" | "OVERDUE" | "UNKNOWN";

export interface ProbationPerson {
  userId: string;
  name: string;
  email: string;
  employeeCode: string | null;
  designation: string | null;
  department: string | null;
  employmentType: string | null;
  managerName: string | null;
  joinDate: string | null;
  confirmedAt: string | null;
  endDate: string | null;
  defaultEnd: string | null;
  extended: boolean;
  status: ProbationState;
}

export interface ProbationList {
  months: number;
  reminderDays: number;
  counts: { overdue: number; due: number; onProbation: number; unknown: number; settled?: number };
  people: ProbationPerson[];
}

export const probationApi = {
  me: async () => (await api.get<{ probation: ProbationPerson | null }>("/attendance/probation/me")).data.probation,
  list: async () => (await api.get<ProbationList>("/attendance/probation")).data,
  confirm: async (userId: string, note?: string) => (await api.post(`/attendance/probation/${userId}/confirm`, note ? { note } : {})).data,
  extend: async (userId: string, endDate: string, reason: string) => (await api.post(`/attendance/probation/${userId}/extend`, { endDate, reason })).data
};

/* ------------------------------------------------------------------ *
 * HRMS (People) module: status for the nav, settings for the HR tab
 * ------------------------------------------------------------------ */

export const HR_STATUS_KEY = ["hr", "status"] as const;
export const HR_SETTINGS_KEY = ["hr", "settings"] as const;

export const hrApi = {
  /** Any signed-in user: only booleans (entitled / enabled), so the nav can decide what to show. */
  status: async () => (await api.get<HrmsStatusView>("/hr/status")).data,
  /** hr:view. */
  settings: async () => (await api.get<HrmsSettingsView>("/hr/settings")).data,
  /** hr:config. */
  saveSettings: async (input: HrmsSettingsInput) => (await api.put<HrmsSettingsView>("/hr/settings", input)).data
};

export const hrApprovalsKey = (scope: HrApprovalScope) => ["hr", "approvals", scope] as const;
/** One request (deep link). Stays under the ["hr","approvals"] prefix so a refresh invalidates it too. */
export const hrApprovalKey = (id: string | null) => ["hr", "approvals", "one", id] as const;

/** HR maker-checker inbox. Responses are no-store. Revealed values are returned to a component handler and held in its useState only: never a query or mutation (both caches retain data). */
export const hrApprovalsApi = {
  list: async (scope: HrApprovalScope, cursor?: string) => (await api.get<HrApprovalsList>("/hr/approvals", { params: { scope, ...(cursor ? { cursor } : {}) } })).data,
  get: async (id: string) => (await api.get<HrChangeRequestView>(`/hr/approvals/${id}`)).data,
  approve: async (id: string, payloadHash: string, note?: string) => (await api.post<HrChangeRequestView>(`/hr/approvals/${id}/approve`, { payloadHash, ...(note ? { note } : {}) })).data,
  reject: async (id: string, note: string) => (await api.post<HrChangeRequestView>(`/hr/approvals/${id}/reject`, { note })).data,
  cancel: async (id: string, reason?: string) => (await api.post<HrChangeRequestView>(`/hr/approvals/${id}/cancel`, reason ? { reason } : {})).data,
  reveal: async (id: string) => (await api.post<HrRevealedValues>(`/hr/approvals/${id}/reveal`, {})).data
};

export const hrProfileKey = (userId: "me" | string) => ["hr", "profile", userId] as const;
export const hrProfileChangesKey = (userId: "me" | string) => ["hr", "profile", userId, "changes"] as const;
export const hrDirectoryKey = (search: string, includeInactive: boolean) => ["hr", "people", search, includeInactive] as const;

const profileBase = (userId: "me" | string) => (userId === "me" ? "/hr/profile/me" : `/hr/people/${encodeURIComponent(userId)}/profile`);

/**
 * The HR profile (own record: "me"; HR: a person id). Every view is masked. `reveal` returns the value to the
 * caller's handler and nothing else: NEVER wrap it in useQuery or useMutation (both caches retain data).
 * The subject's own request list is masked too and safe to cache.
 */
export const hrProfileApi = {
  get: async (userId: "me" | string) => (await api.get<HrProfileView>(profileBase(userId))).data,
  update: async (userId: "me" | string, body: HrProfileUpdate) => (await api.patch<HrProfileView>(profileBase(userId), body)).data,
  reveal: async (userId: "me" | string, field: HrProfileSensitiveField) => (await api.post<HrProfileRevealed>(`${profileBase(userId)}/reveal`, { field })).data,
  requestChange: async (userId: "me" | string, change: HrSensitiveChange, reason: string) =>
    (await api.post<HrSubjectChangeView>(`${profileBase(userId)}/requests`, { ...change, reason })).data,
  changes: async (userId: "me" | string) => (await api.get<HrSubjectChangeView[]>(`${profileBase(userId)}/requests`)).data,
  directory: async (q: { search?: string; cursor?: string; includeInactive?: boolean }) =>
    (await api.get<HrDirectoryPage>("/hr/people", { params: { ...(q.search ? { search: q.search } : {}), ...(q.cursor ? { cursor: q.cursor } : {}), ...(q.includeInactive ? { includeInactive: true } : {}) } })).data
};

export const hrDocumentsKey = (userId: "me" | string, includeDeleted: boolean) => ["hr", "documents", userId, includeDeleted] as const;
export const hrDocumentTypesKey = (includeArchived: boolean) => ["hr", "document-types", includeArchived] as const;

export const hrDocumentQueueKey = ["hr", "documents", "queue"] as const;

const documentsBase = (userId: "me" | string) => (userId === "me" ? "/hr/profile/me/documents" : `/hr/people/${encodeURIComponent(userId)}/documents`);

/** `Content-Disposition: attachment; filename="x.pdf"` -> x.pdf; null when absent or odd. */
function dispositionName(header: unknown): string | null {
  if (typeof header !== "string") return null;
  const m = /filename\*?=(?:UTF-8'')?"?([^";]+)"?/i.exec(header);
  if (!m) return null;
  try {
    return decodeURIComponent(m[1]).replace(/[\\/]/g, "_");
  } catch {
    return null;
  }
}

/**
 * HR documents. Lists carry metadata only (safe to cache). `download` is plain async: the bytes go straight
 * to saveBlob and are NEVER stored in a query or mutation cache, and no blob URL is navigated to (D17).
 */
export const hrDocumentsApi = {
  list: async (userId: "me" | string, includeDeleted = false) =>
    (await api.get<HrDocumentView[]>(documentsBase(userId), { params: includeDeleted ? { includeDeleted: true } : {} })).data,
  types: async (includeArchived = false) => (await api.get<HrDocumentTypeView[]>("/hr/documents/types", { params: { includeArchived } })).data,
  queue: async (cursor?: string) => (await api.get<HrDocumentQueuePage>("/hr/documents/queue", { params: cursor ? { cursor } : {} })).data,
  createType: async (body: HrDocumentTypeInput) => (await api.post<HrDocumentTypeView>("/hr/documents/types", body)).data,
  updateType: async (id: string, body: HrDocumentTypeInput) => (await api.patch<HrDocumentTypeView>(`/hr/documents/types/${encodeURIComponent(id)}`, body)).data,
  archiveType: async (id: string, archived: boolean) => (await api.post<HrDocumentTypeView>(`/hr/documents/types/${encodeURIComponent(id)}/archive`, { archived })).data,
  upload: async (userId: "me" | string, file: File, fields: { typeId: string; expiresOn?: string; maskedCopyConfirmed?: boolean }) => {
    const body = new FormData();
    body.append("typeId", fields.typeId);
    if (fields.expiresOn) body.append("expiresOn", fields.expiresOn);
    if (fields.maskedCopyConfirmed) body.append("maskedCopyConfirmed", "true");
    // A neutral name: the user's disk name (often "PAN_ABCDE1234F.pdf") must not leave the browser. The server
    // still needs the extension, because it checks that the sniffed type agrees with it.
    const dot = file.name.lastIndexOf(".");
    body.append("file", file, `upload${dot < 0 ? "" : file.name.slice(dot).toLowerCase()}`);
    return (await api.post<HrDocumentView>(documentsBase(userId), body, { headers: { "Content-Type": "multipart/form-data" } })).data;
  },
  download: async (doc: Pick<HrDocumentView, "id" | "fileName">): Promise<void> => {
    const res = await api.get<Blob>(`/hr/documents/${encodeURIComponent(doc.id)}/download`, { responseType: "blob" });
    saveBlob(res.data, dispositionName((res.headers as Record<string, unknown> | undefined)?.["content-disposition"]) ?? doc.fileName);
  },
  verify: async (id: string) => (await api.post<HrDocumentView>(`/hr/documents/${encodeURIComponent(id)}/verify`, {})).data,
  reject: async (id: string, reason: string) => (await api.post<HrDocumentView>(`/hr/documents/${encodeURIComponent(id)}/reject`, { reason })).data,
  remove: async (id: string): Promise<void> => {
    await api.delete(`/hr/documents/${encodeURIComponent(id)}`);
  },
  requestPurge: async (id: string, reason: string) => (await api.post<HrChangeRequestView>(`/hr/documents/${encodeURIComponent(id)}/purge`, { reason })).data
};
