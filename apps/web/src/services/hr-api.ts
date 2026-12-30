/**
 * Client for the 7.6 HR policies: work from home (/api/attendance/wfh) and probation
 * (/api/attendance/probation). The status read (`hrPolicyApi.status`) lives in attendance-api.ts.
 * Shapes mirror apps/api/src/services/work-from-home.service.ts and probation.service.ts.
 */
import type { HrDocumentChangeView, HrDocumentExpiringWithin, HrDocumentStorageView, HrExpiringDocumentsView, HrMyPoliciesView, HrMyPolicyItem, HrPolicyAdminView, HrPolicyDetailView, HrPolicyInput, HrPolicyPeoplePage, HrPolicyScopeOptions, HrPolicyVersionView, HrDocumentQueuePage, HrDocumentTypeInput, HrDocumentTypeView, HrDocumentView, HrDocumentVersionView, HrApprovalScope, HrApprovalsList, HrChangeRequestView, HrDirectoryPage, HrProfileRevealed, HrProfileSensitiveField, HrProfileUpdate, HrProfileView, HrRevealedValues, HrSensitiveChange, HrSubjectChangeView, HrmsSettingsInput, HrmsSettingsView, HrmsStatusView } from "@timesheet/shared";
import type { HrChecklistKind, HrChecklistRunStatus, HrChecklistRunSummary, HrChecklistRunView, HrChecklistRunsPage, HrChecklistTaskView, HrChecklistTemplateDetailView, HrChecklistTemplateInput, HrChecklistTemplateView, HrMyChecklistRunsView, HrMyChecklistTasksView, HrUnassignedChecklistPage } from "@timesheet/shared";
import type { HrPreJoinerConvertInput, HrPreJoinerConvertResult, HrPreJoinerInput, HrPreJoinerListStatus, HrPreJoinerView, HrPreJoinerWithdrawReason, HrPreJoinersPage, HrSeatHeadroomView } from "@timesheet/shared";
import type { HrMyProbationReviews, HrProbationExtensionInput, HrProbationListExtras, HrProbationPersonView, HrProbationReviewInput } from "@timesheet/shared";
import type {
  HrExitAcceptInput,
  HrExitInitiateInput,
  HrExitInterviewAnswers,
  HrExitLastDayRequestInput,
  HrExitListView,
  HrExitRecordInput,
  HrExitsPage,
  HrExitSummary,
  HrExitView,
  HrExportFormat,
  HrMyExitState,
  HrMyExitView,
  HrProbationTerminationInput,
  HrResignInput,
  HrRetentionCaseView,
  HrRetentionExitDateResult,
  HrRetentionNeedsExitDate,
  HrRetentionPreview,
  HrRetentionQueue,
  HrRetentionHoldReason,
  HrTeamExitItem
} from "@timesheet/shared";
import type { HrAccessLogCategory, HrAccessLogPage } from "@timesheet/shared";
import type { HrPolicyDraftResult, HrPolicyDraftSections } from "@timesheet/shared";
import type { HrMyPayrollView, HrPayrollChangesView, HrPayrollLockRequestInput, HrPayrollMonthSummary, HrPayrollMonthView, HrPayrollProfile } from "@timesheet/shared";
import type { PayrollReportDto } from "../lib/payroll";
import { saveBlob } from "../lib/download";
import { onlyReads } from "../lib/upload-progress";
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
  /** Your own request, and nobody else could decide it. */
  soleDecider?: boolean;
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
  /** People (HR) core on only (phase 5); absent otherwise. */
  hrms?: HrProbationListExtras | null;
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
  confirm: async (userId: string, note?: string, overrideReason?: string) => (await api.post(`/attendance/probation/${userId}/confirm`, { ...(note ? { note } : {}), ...(overrideReason ? { overrideReason } : {}) })).data,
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
/** The two documents of a DOCUMENT_CHANGE; the status is in the key because deciding changes what is served. */
export const hrApprovalDocumentKey = (id: string, status: string) => ["hr", "approvals", "document", id, status] as const;

/** HR maker-checker inbox. Responses are no-store. Revealed values are returned to a component handler and held in its useState only: never a query or mutation (both caches retain data). */
export const hrApprovalsApi = {
  list: async (scope: HrApprovalScope, cursor?: string) => (await api.get<HrApprovalsList>("/hr/approvals", { params: { scope, ...(cursor ? { cursor } : {}) } })).data,
  get: async (id: string) => (await api.get<HrChangeRequestView>(`/hr/approvals/${id}`)).data,
  approve: async (id: string, payloadHash: string, note?: string) => (await api.post<HrChangeRequestView>(`/hr/approvals/${id}/approve`, { payloadHash, ...(note ? { note } : {}) })).data,
  reject: async (id: string, note: string) => (await api.post<HrChangeRequestView>(`/hr/approvals/${id}/reject`, { note })).data,
  cancel: async (id: string, reason?: string) => (await api.post<HrChangeRequestView>(`/hr/approvals/${id}/cancel`, reason ? { reason } : {})).data,
  reveal: async (id: string) => (await api.post<HrRevealedValues>(`/hr/approvals/${id}/reveal`, {})).data,
  /** A DOCUMENT_CHANGE request's current and proposed documents (metadata only). */
  document: async (id: string) => (await api.get<HrDocumentChangeView>(`/hr/approvals/${encodeURIComponent(id)}/document`)).data
};

export const hrProfileKey = (userId: "me" | string) => ["hr", "profile", userId] as const;
export const hrProfileChangesKey = (userId: "me" | string) => ["hr", "profile", userId, "changes"] as const;
export const hrDirectoryKey = (search: string, includeInactive: boolean, includeNonEmployees = false) => ["hr", "people", search, includeInactive, includeNonEmployees] as const;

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
  /** Employees; `includeNonEmployees` adds external and system accounts. */
  directory: async (q: { search?: string; cursor?: string; includeInactive?: boolean; includeNonEmployees?: boolean }) =>
    (await api.get<HrDirectoryPage>("/hr/people", { params: { ...(q.search ? { search: q.search } : {}), ...(q.cursor ? { cursor: q.cursor } : {}), ...(q.includeInactive ? { includeInactive: true } : {}), ...(q.includeNonEmployees ? { includeNonEmployees: true } : {}) } })).data
};

export const hrDocumentsKey = (userId: "me" | string, includeDeleted: boolean) => ["hr", "documents", userId, includeDeleted] as const;
export const hrDocumentVersionsKey = (documentId: string) => ["hr", "documents", "versions", documentId] as const;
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
  upload: async (userId: "me" | string, file: File, fields: { typeId: string; label?: string; expiresOn?: string; maskedCopyConfirmed?: boolean }) => {
    const body = new FormData();
    body.append("typeId", fields.typeId);
    if (fields.label) body.append("label", fields.label);
    if (fields.expiresOn) body.append("expiresOn", fields.expiresOn);
    if (fields.maskedCopyConfirmed) body.append("maskedCopyConfirmed", "true");
    // A neutral name: the user's disk name (often "PAN_ABCDE1234F.pdf") must not leave the browser. The server
    // still needs the extension, because it checks that the sniffed type agrees with it.
    const dot = file.name.lastIndexOf(".");
    body.append("file", file, `upload${dot < 0 ? "" : file.name.slice(dot).toLowerCase()}`);
    return (await api.post<HrDocumentView>(documentsBase(userId), body, { headers: { "Content-Type": "multipart/form-data" } })).data;
  },
  download: async (doc: Pick<HrDocumentView, "id" | "fileName">): Promise<void> => {
    const res = await api.get<Blob>(`/hr/documents/${encodeURIComponent(doc.id)}/download`, { responseType: "blob" }).catch(unwrapBlobError);
    saveBlob(res.data, dispositionName((res.headers as Record<string, unknown> | undefined)?.["content-disposition"]) ?? doc.fileName);
  },
  /** Round 3, the in-page viewer: the bytes as a Blob for an object URL (never a cache, never navigated to). The served type is
   *  the server's sniffed one. Same route, audit and rate limit as a download. */
  fetchBlob: async (id: string): Promise<Blob> => {
    const res = await api.get<Blob>(`/hr/documents/${encodeURIComponent(id)}/download`, { responseType: "blob" }).catch(unwrapBlobError);
    return res.data;
  },
  /** Round 3: a new version of a document (the type is the document's own; never sent). */
  uploadVersion: async (id: string, file: File, fields: { expiresOn?: string; maskedCopyConfirmed?: boolean }) => {
    const body = new FormData();
    if (fields.expiresOn) body.append("expiresOn", fields.expiresOn);
    if (fields.maskedCopyConfirmed) body.append("maskedCopyConfirmed", "true");
    const dot = file.name.lastIndexOf(".");
    body.append("file", file, `upload${dot < 0 ? "" : file.name.slice(dot).toLowerCase()}`);
    return (await api.post<HrDocumentView>(`/hr/documents/${encodeURIComponent(id)}/versions`, body, { headers: { "Content-Type": "multipart/form-data" } })).data;
  },
  /** The owner asks HR to replace a document; it stays as it is until HR decides. */
  requestReplace: async (id: string, file: File, fields: { reason: string; expiresOn?: string; maskedCopyConfirmed?: boolean }): Promise<void> => {
    const body = new FormData();
    body.append("reason", fields.reason);
    if (fields.expiresOn) body.append("expiresOn", fields.expiresOn);
    if (fields.maskedCopyConfirmed) body.append("maskedCopyConfirmed", "true");
    // A neutral name, as every upload: the disk name must not leave the browser.
    const dot = file.name.lastIndexOf(".");
    body.append("file", file, `upload${dot < 0 ? "" : file.name.slice(dot).toLowerCase()}`);
    await api.post(`/hr/documents/${encodeURIComponent(id)}/change-requests/replace`, body, { headers: { "Content-Type": "multipart/form-data" } });
  },
  requestRemoval: async (id: string, reason: string): Promise<void> => {
    await api.post(`/hr/documents/${encodeURIComponent(id)}/change-requests/remove`, { reason });
  },
  versions: async (id: string) => (await api.get<HrDocumentVersionView[]>(`/hr/documents/${encodeURIComponent(id)}/versions`)).data,
  restoreVersion: async (versionId: string) => (await api.post<HrDocumentView>(`/hr/documents/${encodeURIComponent(versionId)}/restore-version`, {})).data,
  undelete: async (id: string) => (await api.post<HrDocumentView>(`/hr/documents/${encodeURIComponent(id)}/undelete`, {})).data,
  verify: async (id: string) => (await api.post<HrDocumentView>(`/hr/documents/${encodeURIComponent(id)}/verify`, {})).data,
  reject: async (id: string, reason: string) => (await api.post<HrDocumentView>(`/hr/documents/${encodeURIComponent(id)}/reject`, { reason })).data,
  remove: async (id: string): Promise<void> => {
    await api.delete(`/hr/documents/${encodeURIComponent(id)}`);
  },
  requestPurge: async (id: string, reason: string) => (await api.post<HrChangeRequestView>(`/hr/documents/${encodeURIComponent(id)}/purge`, { reason })).data,
  storage: async () => (await api.get<HrDocumentStorageView>("/hr/documents/storage")).data,
  expiring: async (within: HrDocumentExpiringWithin) => (await api.get<HrExpiringDocumentsView>("/hr/documents/expiring", { params: { within } })).data
};

/** React Query keys for policies. */
export const hrMyPoliciesKey = ["hr", "policies", "me"] as const;
export const hrPersonPoliciesKey = (userId: string) => ["hr", "policies", "person", userId] as const;
export const hrPoliciesKey = (includeArchived: boolean) => ["hr", "policies", "list", includeArchived] as const;
export const hrPolicyKey = (policyId: string) => ["hr", "policies", "detail", policyId] as const;
export const hrPolicyPeopleKey = (policyId: string, status: "pending" | "acknowledged") => ["hr", "policies", "people", policyId, status] as const;
export const hrPrivacyNoticeKey = ["hr", "privacy-notice"] as const;
export const hrDocumentStorageKey = ["hr", "document-storage"] as const;
export const hrExpiringDocumentsKey = (within: HrDocumentExpiringWithin) => ["hr", "documents-expiring", within] as const;

const policyBase = (policyId: string) => `/hr/policies/${encodeURIComponent(policyId)}`;

/** HR policies. Metadata and text only in caches; `download` is plain async straight to saveBlob (3a D17). */
export const hrPoliciesApi = {
  mine: async () => (await api.get<HrMyPoliciesView>("/hr/profile/me/policies")).data,
  person: async (userId: string) => (await api.get<HrMyPolicyItem[]>(`/hr/people/${encodeURIComponent(userId)}/policies`)).data,
  accept: async (policyId: string, versionId: string) => (await api.post<HrMyPolicyItem>(`${policyBase(policyId)}/acknowledge`, { versionId })).data,
  download: async (policyId: string, version: Pick<HrPolicyVersionView, "id" | "file">): Promise<void> => {
    const res = await api.get<Blob>(`${policyBase(policyId)}/versions/${encodeURIComponent(version.id)}/download`, { responseType: "blob" }).catch(unwrapBlobError);
    saveBlob(res.data, dispositionName((res.headers as Record<string, unknown> | undefined)?.["content-disposition"]) ?? version.file?.fileName ?? "policy");
  },
  list: async (includeArchived = false) => (await api.get<HrPolicyAdminView[]>("/hr/policies", { params: { includeArchived } })).data,
  get: async (policyId: string) => (await api.get<HrPolicyDetailView>(policyBase(policyId))).data,
  create: async (body: HrPolicyInput) => (await api.post<HrPolicyAdminView>("/hr/policies", body)).data,
  update: async (policyId: string, body: HrPolicyInput) => (await api.patch<HrPolicyAdminView>(policyBase(policyId), body)).data,
  setArchived: async (policyId: string, archived: boolean) => (await api.post<HrPolicyAdminView>(`${policyBase(policyId)}/archive`, { archived })).data,
  publishVersion: async (policyId: string, file: File, changeNote: string) => {
    const body = new FormData();
    if (changeNote.trim()) body.append("changeNote", changeNote.trim());
    const dot = file.name.lastIndexOf(".");
    body.append("file", file, `policy${dot < 0 ? "" : file.name.slice(dot).toLowerCase()}`);
    return (await api.post<HrPolicyDetailView>(`${policyBase(policyId)}/versions`, body, { headers: { "Content-Type": "multipart/form-data" } })).data;
  },
  /** New policy > Draft with AI: one PDF or .docx; the server reads its text and never stores it. */
  draftFromFile: async (file: File) => {
    const body = new FormData();
    const dot = file.name.lastIndexOf(".");
    body.append("file", file, `policy${dot < 0 ? "" : file.name.slice(dot).toLowerCase()}`);
    return (await api.post<HrPolicyDraftResult>("/hr/policies/draft", onlyReads(body), { headers: { "Content-Type": "multipart/form-data" } })).data;
  },
  /** A reviewed draft becomes the next version (rendered to a PDF server side). */
  publishDraftVersion: async (policyId: string, sections: HrPolicyDraftSections, changeNote?: string) =>
    (await api.post<HrPolicyDetailView>(`${policyBase(policyId)}/versions/draft`, changeNote ? { sections, changeNote } : { sections })).data,
  people: async (policyId: string, status: "pending" | "acknowledged", cursor?: string) =>
    (await api.get<HrPolicyPeoplePage>(`${policyBase(policyId)}/people`, { params: cursor ? { status, cursor } : { status } })).data,
  scopeOptions: async () => (await api.get<HrPolicyScopeOptions>("/hr/policies/scope-options")).data,
  privacyNotice: async () => (await api.get<{ notice: HrPolicyDetailView | null; starter: string }>("/hr/privacy-notice")).data,
  publishPrivacyNotice: async (body: string, changeNote: string | null) => (await api.post<HrPolicyDetailView>("/hr/privacy-notice/versions", { body, changeNote })).data
};

// ---------------------------------------------------------------------------------------------
// HR checklists (phase 4a). Text and metadata only: a task carries the document STATE in words, never a link.
// ---------------------------------------------------------------------------------------------
export const hrMyChecklistTasksKey = ["hr", "checklist-tasks", "me"] as const;
export const hrMyChecklistRunsKey = ["hr", "checklists", "me"] as const;
export const hrChecklistTemplatesKey = (kind: HrChecklistKind | "all", includeArchived: boolean) => ["hr", "checklist-templates", kind, includeArchived] as const;
export const hrChecklistTemplateKey = (id: string) => ["hr", "checklist-templates", "detail", id] as const;
export const hrChecklistRunsKey = (status: "open" | "done" | "cancelled") => ["hr", "checklists", "list", status] as const;
export const hrChecklistUnassignedKey = ["hr", "checklists", "unassigned"] as const;
export const hrChecklistRunKey = (runId: string) => ["hr", "checklists", "detail", runId] as const;
export const hrPersonChecklistsKey = (userId: string) => ["hr", "checklists", "person", userId] as const;

export interface HrChecklistTaskResult {
  task: HrChecklistTaskView;
  runStatus: HrChecklistRunStatus;
}

const taskBase = (taskId: string) => `/hr/checklist-tasks/${encodeURIComponent(taskId)}`;
const runBase = (runId: string) => `/hr/checklists/${encodeURIComponent(runId)}`;
const templateBase = (id: string) => `/hr/checklist-templates/${encodeURIComponent(id)}`;

export const hrChecklistsApi = {
  myTasks: async () => (await api.get<HrMyChecklistTasksView>("/hr/profile/me/checklist-tasks")).data,
  /** My profile: the caller's own joining/exit checklists, counts only. */
  myRuns: async () => (await api.get<HrMyChecklistRunsView>("/hr/profile/me/checklists")).data,
  complete: async (taskId: string, note?: string) => (await api.post<HrChecklistTaskResult>(`${taskBase(taskId)}/complete`, note ? { note } : {})).data,
  block: async (taskId: string, note: string) => (await api.post<HrChecklistTaskResult>(`${taskBase(taskId)}/block`, { note })).data,
  reopen: async (taskId: string) => (await api.post<HrChecklistTaskResult>(`${taskBase(taskId)}/reopen`, {})).data,
  skip: async (taskId: string, note: string) => (await api.post<HrChecklistTaskResult>(`${taskBase(taskId)}/skip`, { note })).data,
  edit: async (taskId: string, body: { assigneeId?: string | null; dueDate?: string }) => (await api.patch<HrChecklistTaskResult>(taskBase(taskId), body)).data,
  runs: async (status: "open" | "done" | "cancelled", cursor?: string) =>
    (await api.get<HrChecklistRunsPage>("/hr/checklists", { params: cursor ? { status, cursor } : { status } })).data,
  unassigned: async (cursor?: string) => (await api.get<HrUnassignedChecklistPage>("/hr/checklists/unassigned", { params: cursor ? { cursor } : {} })).data,
  run: async (runId: string) => (await api.get<HrChecklistRunView>(runBase(runId))).data,
  person: async (userId: string) => (await api.get<HrChecklistRunSummary[]>(`/hr/people/${encodeURIComponent(userId)}/checklists`)).data,
  /** Two forms (4b D10): a user subject (positional, as 4a), or a pre-joiner subject ({ templateId, preJoinerId }). */
  start: async (first: string | { templateId: string; preJoinerId: string }, subjectUserId?: string) =>
    (await api.post<HrChecklistRunView>("/hr/checklists", typeof first === "string" ? { templateId: first, subjectUserId } : first)).data,
  cancel: async (runId: string, reason: string) => (await api.post<HrChecklistRunView>(`${runBase(runId)}/cancel`, { reason })).data,
  templates: async (kind?: HrChecklistKind, includeArchived = false) =>
    (await api.get<HrChecklistTemplateView[]>("/hr/checklist-templates", { params: kind ? { kind, includeArchived } : { includeArchived } })).data,
  template: async (id: string) => (await api.get<HrChecklistTemplateDetailView>(templateBase(id))).data,
  createTemplate: async (body: HrChecklistTemplateInput) => (await api.post<HrChecklistTemplateDetailView>("/hr/checklist-templates", body)).data,
  updateTemplate: async (id: string, body: HrChecklistTemplateInput) => (await api.put<HrChecklistTemplateDetailView>(templateBase(id), body)).data,
  setTemplateArchived: async (id: string, archived: boolean) => (await api.post<HrChecklistTemplateView>(`${templateBase(id)}/archive`, { archived })).data
};

// ---- Phase 4b: pre-joiners (People > Onboarding) ----
export const hrPreJoinersKey = (status: HrPreJoinerListStatus) => ["hr", "pre-joiners", "list", status] as const;
export const hrPreJoinerKey = (id: string) => ["hr", "pre-joiners", "detail", id] as const;
export const hrPreJoinerDocumentsKey = (id: string, includeDeleted: boolean) => ["hr", "pre-joiners", "documents", id, includeDeleted] as const;
export const hrSeatHeadroomKey = ["hr", "pre-joiners", "seats"] as const;

const preJoinerBase = (id: string) => `/hr/pre-joiners/${encodeURIComponent(id)}`;

export const hrPreJoinersApi = {
  list: async (status: HrPreJoinerListStatus, cursor?: string) =>
    (await api.get<HrPreJoinersPage>("/hr/pre-joiners", { params: cursor ? { status, cursor } : { status } })).data,
  get: async (id: string) => (await api.get<HrPreJoinerView>(preJoinerBase(id))).data,
  seats: async () => (await api.get<HrSeatHeadroomView>("/hr/pre-joiners/seats")).data,
  create: async (body: HrPreJoinerInput) => (await api.post<HrPreJoinerView>("/hr/pre-joiners", body)).data,
  update: async (id: string, body: Partial<HrPreJoinerInput>) => (await api.patch<HrPreJoinerView>(preJoinerBase(id), body)).data,
  accept: async (id: string) => (await api.post<HrPreJoinerView>(`${preJoinerBase(id)}/accept`, {})).data,
  withdraw: async (id: string, reason: HrPreJoinerWithdrawReason) => (await api.post<HrPreJoinerView>(`${preJoinerBase(id)}/withdraw`, { reason })).data,
  convert: async (id: string, body: HrPreJoinerConvertInput) => (await api.post<HrPreJoinerConvertResult>(`${preJoinerBase(id)}/convert`, body)).data,
  documents: async (id: string, includeDeleted = false) =>
    (await api.get<HrDocumentView[]>(`${preJoinerBase(id)}/documents`, { params: includeDeleted ? { includeDeleted: true } : {} })).data,
  upload: async (id: string, file: File, fields: { typeId: string; label?: string; expiresOn?: string; maskedCopyConfirmed?: boolean }) => {
    const body = new FormData();
    body.append("typeId", fields.typeId);
    if (fields.label) body.append("label", fields.label);
    if (fields.expiresOn) body.append("expiresOn", fields.expiresOn);
    if (fields.maskedCopyConfirmed) body.append("maskedCopyConfirmed", "true");
    // A neutral name, as the 3a upload does: the disk name must not leave the browser.
    const dot = file.name.lastIndexOf(".");
    body.append("file", file, `upload${dot < 0 ? "" : file.name.slice(dot).toLowerCase()}`);
    return (await api.post<HrDocumentView>(`${preJoinerBase(id)}/documents`, body, { headers: { "Content-Type": "multipart/form-data" } })).data;
  }
};

// Phase 5: probation reviews and extension requests (/hr/probation).
export const hrMyProbationReviewsKey = ["hr", "probation", "my-reviews"] as const;
export const hrProbationPersonKey = (userId: string) => ["hr", "probation", "person", userId] as const;
const probationBase = (userId: string) => `/hr/probation/people/${encodeURIComponent(userId)}`;
export const hrProbationApi = {
  myReviews: async () => (await api.get<HrMyProbationReviews>("/hr/probation/my-reviews")).data,
  person: async (userId: string) => (await api.get<HrProbationPersonView>(probationBase(userId))).data,
  submitReview: async (userId: string, body: HrProbationReviewInput) => (await api.post<HrProbationPersonView>(`${probationBase(userId)}/reviews`, body)).data,
  requestExtension: async (userId: string, body: HrProbationExtensionInput) => (await api.post<HrChangeRequestView>(`${probationBase(userId)}/extension-requests`, body)).data,
  /** Phase 6: "End employment" (PROBATION_TERMINATE). A request: an HR admin decides it in HR approvals. */
  requestTermination: async (userId: string, body: HrProbationTerminationInput) => (await api.post<HrChangeRequestView>(`${probationBase(userId)}/termination-requests`, body)).data
};

// ---------------------------------------------------------------------------------------------
// Phase 6: exits, retention and Download my data. Free text (reasons, interview answers) is returned to a component
// and shown; it is never put in a cache the plan keeps beyond the query. Downloads are fetch + blob, never a link.
// ---------------------------------------------------------------------------------------------
export const hrMyExitKey = ["hr", "exits", "me"] as const;
export const hrTeamExitsKey = ["hr", "exits", "team"] as const;
export const hrExitsKey = (view: HrExitListView) => ["hr", "exits", "list", view] as const;
export const hrExitKey = (id: string) => ["hr", "exits", "detail", id] as const;
/** Plan 8 R1: one person's exit for their HR page (under ["hr","exits"], so every exit write's refresh covers it). */
export const hrExitByPersonKey = (userId: string) => ["hr", "exits", "by-person", userId] as const;
export const hrRetentionKey = (view: "due" | "coming_up" | "held") => ["hr", "retention", "queue", view] as const;
export const hrRetentionPreviewKey = (caseId: string) => ["hr", "retention", "preview", caseId] as const;

const exitBase = (id: string) => `/hr/exits/${encodeURIComponent(id)}`;

export const hrExitsApi = {
  // Everyone
  mine: async () => (await api.get<HrMyExitState>("/hr/exits/me")).data,
  resign: async (body: HrResignInput) => (await api.post<HrMyExitView>("/hr/exits/me", body)).data,
  withdrawMine: async () => (await api.post<HrMyExitView>("/hr/exits/me/withdraw", {})).data,
  // The current manager
  team: async () => (await api.get<{ items: HrTeamExitItem[] }>("/hr/exits/team")).data,
  managerAccept: async (exitId: string) => (await api.post<HrTeamExitItem>(`${exitBase(exitId)}/manager-accept`, {})).data,
  // HR
  list: async (view: HrExitListView, cursor?: string) => (await api.get<HrExitsPage>("/hr/exits", { params: cursor ? { view, cursor } : { view } })).data,
  get: async (exitId: string) => (await api.get<HrExitView>(exitBase(exitId))).data,
  /** Plan 8 R1: the person's open exit, else their newest completed one; null for none (and for your own id). */
  byPerson: async (userId: string) => (await api.get<{ exit: HrExitSummary | null }>(`/hr/exits/by-person/${encodeURIComponent(userId)}`)).data,
  record: async (userId: string, body: HrExitRecordInput) => (await api.post<HrExitView>(`/hr/exits/people/${encodeURIComponent(userId)}`, body)).data,
  accept: async (exitId: string, body: HrExitAcceptInput) => (await api.post<HrExitView>(`${exitBase(exitId)}/accept`, body)).data,
  withdraw: async (exitId: string) => (await api.post<HrExitView>(`${exitBase(exitId)}/withdraw`, {})).data,
  rescind: async (exitId: string) => (await api.post<HrExitView>(`${exitBase(exitId)}/rescind`, {})).data,
  saveInterview: async (exitId: string, body: HrExitInterviewAnswers) => (await api.post<HrExitView>(`${exitBase(exitId)}/interview`, body)).data,
  handOffFnf: async (exitId: string) => (await api.post<HrExitView>(`${exitBase(exitId)}/fnf-handoff`, {})).data,
  // Maker-checker requests (an HR admin decides them in HR approvals)
  requestInitiate: async (userId: string, body: HrExitInitiateInput) => (await api.post<HrChangeRequestView>(`/hr/exits/people/${encodeURIComponent(userId)}/initiate-requests`, body)).data,
  requestNoticeWaiver: async (exitId: string, body: HrExitLastDayRequestInput) => (await api.post<HrChangeRequestView>(`${exitBase(exitId)}/notice-waiver-requests`, body)).data,
  requestLastDayChange: async (exitId: string, body: HrExitLastDayRequestInput) => (await api.post<HrChangeRequestView>(`${exitBase(exitId)}/last-day-requests`, body)).data,
  requestFnfSignoff: async (exitId: string, reason: string) => (await api.post<HrChangeRequestView>(`${exitBase(exitId)}/fnf-signoff-requests`, { reason })).data
};

const caseBase = (id: string) => `/hr/retention/cases/${encodeURIComponent(id)}`;

export const hrRetentionNeedsExitDateKey = ["hr", "retention", "needs-exit-date"] as const;
export const hrRetentionApi = {
  needsExitDate: async () => (await api.get<HrRetentionNeedsExitDate>("/hr/retention/needs-exit-date")).data,
  setExitDate: async (userId: string, lastWorkingDate: string) => (await api.post<HrRetentionExitDateResult>(`/hr/retention/people/${encodeURIComponent(userId)}/exit-date`, { lastWorkingDate })).data,
  queue: async (view: "due" | "coming_up" | "held") => (await api.get<HrRetentionQueue>("/hr/retention/cases", { params: { view } })).data,
  preview: async (caseId: string) => (await api.get<HrRetentionPreview>(`${caseBase(caseId)}/preview`)).data,
  hold: async (caseId: string, body: { reason: HrRetentionHoldReason; until: string | null }) => (await api.post<HrRetentionCaseView>(`${caseBase(caseId)}/hold`, body)).data,
  release: async (caseId: string) => (await api.post<HrRetentionCaseView>(`${caseBase(caseId)}/release`, {})).data,
  requestErase: async (caseId: string, body: { previewHash: string; reason: string }) => (await api.post<HrChangeRequestView>(`${caseBase(caseId)}/erase-requests`, body)).data,
  eraseNow: async (caseId: string, body: { previewHash: string; confirm: "ERASE" }) => (await api.post<HrRetentionCaseView>(`${caseBase(caseId)}/erase-now`, body)).data
};

/** Download my data / an HR export: the bytes go straight to saveBlob and are never cached (D12). */
/** A blob request that fails carries its JSON error body as a Blob: read it so the caller sees { code, message } as for any other call. */
async function unwrapBlobError(err: unknown): Promise<never> {
  const response = (err as { response?: { data?: unknown } } | null)?.response;
  if (response?.data instanceof Blob) {
    try {
      response.data = JSON.parse(await response.data.text());
    } catch {
      response.data = {};
    }
  }
  throw err;
}

export const hrExportApi = {
  mine: async (format: HrExportFormat): Promise<void> => {
    const res = await api.get<Blob>("/hr/exports/me", { params: { format }, responseType: "blob" }).catch(unwrapBlobError);
    saveBlob(res.data, dispositionName((res.headers as Record<string, unknown> | undefined)?.["content-disposition"]) ?? `my-hr-data.${format}`);
  },
  candidate: async (preJoinerId: string, format: HrExportFormat): Promise<void> => {
    const res = await api.get<Blob>(`/hr/exports/candidates/${encodeURIComponent(preJoinerId)}`, { params: { format }, responseType: "blob" }).catch(unwrapBlobError);
    saveBlob(res.data, dispositionName((res.headers as Record<string, unknown> | undefined)?.["content-disposition"]) ?? `candidate-data.${format}`);
  },
  person: async (userId: string, format: HrExportFormat): Promise<void> => {
    const res = await api.get<Blob>(`/hr/exports/people/${encodeURIComponent(userId)}`, { params: { format }, responseType: "blob" }).catch(unwrapBlobError);
    saveBlob(res.data, dispositionName((res.headers as Record<string, unknown> | undefined)?.["content-disposition"]) ?? `hr-record.${format}`);
  }
};

// ---------------------------------------------------------------------------------------------
// Phase 7: People > Payroll. The month's state, the two-person lock, the re-open request and the provider files.
// A note or a reason is sent in the body only and never kept in a cache key. Files are fetch + blob (never a link).
// ---------------------------------------------------------------------------------------------
export const hrPayrollMonthsKey = ["hr", "payroll", "months"] as const;
export const hrPayrollMonthKey = (month: string) => ["hr", "payroll", "month", month] as const;
export const hrPayrollPreviewKey = (month: string) => ["hr", "payroll", "preview", month] as const;
export const hrPayrollChangesKey = (month: string) => ["hr", "payroll", "changes", month] as const;

const payrollBase = (month: string) => `/hr/payroll/${encodeURIComponent(month)}`;

export interface HrPayrollFileOptions {
  profile: HrPayrollProfile;
  bank: boolean;
  corrections: boolean;
  version: number | null;
  /** Phase 8: pay columns. Left out unless asked, so the file without pay is unchanged. */
  pay?: boolean;
  /** Approved benefit amounts, after the pay columns. */
  benefits?: boolean;
}

export async function saveFile(url: string, params: Record<string, string> | undefined, fallbackName: string): Promise<void> {
  const res = await api.get<Blob>(url, { params, responseType: "blob" }).catch(unwrapBlobError);
  saveBlob(res.data, dispositionName((res.headers as Record<string, unknown> | undefined)?.["content-disposition"]) ?? fallbackName);
}

export const hrPayrollApi = {
  months: async () => (await api.get<HrPayrollMonthSummary[]>("/hr/payroll/months")).data,
  month: async (month: string) => (await api.get<HrPayrollMonthView>(payrollBase(month))).data,
  /** The preview rows come from the existing, now HR-gated, JSON report. */
  preview: async (month: string) => (await api.get<PayrollReportDto>("/leave/payroll", { params: { month } })).data,
  requestLock: async (month: string, body: HrPayrollLockRequestInput) => (await api.post<HrPayrollMonthView>(`${payrollBase(month)}/lock-request`, body)).data,
  resendLock: async (month: string) => (await api.post<HrPayrollMonthView>(`${payrollBase(month)}/lock-request/resend`, {})).data,
  cancelLock: async (month: string) => (await api.delete<HrPayrollMonthView>(`${payrollBase(month)}/lock-request`)).data,
  approveLock: async (month: string, body: { reviewHash: string }) => (await api.post<HrPayrollMonthView>(`${payrollBase(month)}/lock-approval`, body)).data,
  sendBack: async (month: string, reason: string) => (await api.post<HrPayrollMonthView>(`${payrollBase(month)}/lock-sent-back`, { reason })).data,
  requestReopen: async (month: string, body: { version: number; reason: string }) => (await api.post<HrChangeRequestView>(`${payrollBase(month)}/reopen-requests`, body)).data,
  changes: async (month: string) => (await api.get<HrPayrollChangesView>(`${payrollBase(month)}/changes`)).data,
  downloadExport: async (month: string, o: HrPayrollFileOptions): Promise<void> => {
    const params: Record<string, string> = { profile: o.profile.toLowerCase(), bank: o.bank ? "1" : "0", corrections: o.corrections ? "1" : "0" };
    if (o.version !== null) params.version = String(o.version);
    if (o.pay) params.pay = "1";
    if (o.benefits) params.benefits = "1";
    await saveFile(`${payrollBase(month)}/export.csv`, params, `payroll-${month}.csv`);
  },
  downloadFnf: (month: string) => saveFile(`${payrollBase(month)}/fnf.csv`, undefined, `payroll-${month}-fnf.csv`),
  downloadRegister: (month: string) => saveFile(`${payrollBase(month)}/register.csv`, undefined, `payroll-${month}-register.csv`)
};

/** D13: the caller's own locked months (never live, never bank or PAN). `{ enabled: false }` with payroll off. */
export const hrMyPayrollKey = ["hr", "payroll", "mine"] as const;
export const hrMyPayrollApi = {
  mine: async () => (await api.get<HrMyPayrollView>("/hr/profile/me/payroll", { params: { months: 24 } })).data
};

// ---------------------------------------------------------------------------------------------
// Plan 8: People > Data access log (hr:config + hr:view). Rows are labels only, never values. The CSV is fetch + blob.
// ---------------------------------------------------------------------------------------------
export interface HrAccessLogFilters {
  from: string;
  to: string;
  actorId: string;
  subjectUserId: string;
  category: HrAccessLogCategory | "";
  includeOwn: boolean;
}
export const hrAccessLogKey = (filters: HrAccessLogFilters) => ["hr", "access-log", filters] as const;

/** Blank values are left out, so the server's defaults (last 30 days, own data excluded) apply. */
export function accessLogParams(f: HrAccessLogFilters, cursor?: string): Record<string, string> {
  const params: Record<string, string> = {};
  if (f.from) params.from = f.from;
  if (f.to) params.to = f.to;
  if (f.actorId) params.actorId = f.actorId;
  if (f.subjectUserId) params.subjectUserId = f.subjectUserId;
  if (f.category) params.category = f.category;
  params.own = f.includeOwn ? "include" : "exclude";
  if (cursor) params.cursor = cursor;
  return params;
}

export const hrAccessLogApi = {
  page: async (f: HrAccessLogFilters, cursor?: string) => (await api.get<HrAccessLogPage>("/hr/access-report", { params: accessLogParams(f, cursor) })).data,
  exportCsv: (f: HrAccessLogFilters) => saveFile("/hr/access-report/export.csv", accessLogParams(f), "data-access-log.csv")
};
