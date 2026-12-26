/**
 * Client for /api/leave (V17 Phase B) — balances, requests, the approver inbox, the team calendar and
 * the super-admin configuration. Days are computed by the server (the preview endpoint mirrors the
 * apply rules), so no screen ever sends or trusts a `days` figure from the client.
 */
import { api } from "./api";

export type LeaveHalf = "FULL" | "FIRST_HALF" | "SECOND_HALF";
export type LeaveStatus = "PENDING" | "APPROVED" | "REJECTED" | "CANCELLED";
export type LeaveAccrual = "YEARLY_UPFRONT" | "MONTHLY_PRORATA";

export interface LeaveTypeRow {
  id: string;
  code: string;
  name: string;
  colour: string | null;
  annualQuota: number;
  accrual: LeaveAccrual;
  carryForwardMax: number;
  allowHalfDay: boolean;
  isPaid: boolean;
  requiresApproval: boolean;
  requiresDocumentAfterDays: number | null;
  allowNegative: boolean;
  enabled: boolean;
  sortOrder: number;
  /** 7.0.0 policy scope: empty = everyone on that axis. */
  scopeEmploymentTypes?: string[];
  scopeSiteIds?: string[];
  /** 7.6: genders the type applies to (maternity ["FEMALE"], paternity ["MALE"]); empty = everyone. */
  scopeGenders?: string[];
  /** 7.0.0: count weekends and holidays enclosed by one request's leave days. */
  sandwichRule?: boolean;
  /** 7.x absence insights: approved leave of this type counts toward the absence score and pattern. */
  countsTowardAbsenceScore?: boolean;
  /** 7.6 HR policies: weekends and holidays count (maternity). */
  countCalendarDays?: boolean;
  /** Minimum notice in working days; null = none. */
  minNoticeWorkingDays?: number | null;
  shortNoticeRule?: "WARN" | "BLOCK";
  /** Reasons the person picks from; null/empty = no purpose asked. */
  purposes?: LeavePurpose[] | null;
  encashableOnExit?: boolean;
  /** 7.6: maternity, paternity, bereavement: left out of the lapse forecast and the liability. */
  grantedPerEvent?: boolean;
}

export interface LeavePurpose {
  label: string;
  /** Unplanned purposes are exempt from the notice rule. */
  unplanned: boolean;
}

/** 7.x coverage warning (api leave-coverage.service.ts). Advisory only. */
export interface CoverageDay {
  date: string;
  portion: number;
  approvedOff: number;
  pendingOff: number;
  wouldBeOff: number;
  size: number;
  over: boolean;
  overWithPending: boolean;
  /** Approvers only: names of the people off who are in their own Team scope. */
  names?: { approved: string[]; pending: string[] };
}

export interface CoverageResult {
  evaluated: boolean;
  reason?: "NO_GROUP" | "GROUP_TOO_SMALL";
  group: { kind: "DEPARTMENT" | "MANAGER"; label: string; size: number } | null;
  threshold: { percent: number | null; people: number | null };
  days: CoverageDay[];
  message: string | null;
}

export interface CalendarCoverageDay {
  date: string;
  groups: Array<{ label: string; size: number; approvedOff: number; pendingOff: number; over: boolean; overWithPending: boolean }>;
}

export interface LeaveBalance {
  leaveType: LeaveTypeRow;
  balance: number;
  accrued: number;
  carriedForward: number;
  used: number;
  adjusted: number;
  expired: number;
  pending: number;
  available: number;
  projectedYearEnd: number;
  expiringAtYearEnd: number;
}

/** One line of a person's leave balance history. `label` names what posted it (a comp-off credit is not a manual adjustment). */
export interface LeaveLedgerRow {
  id: string;
  leaveType: { code: string; name: string };
  leaveYear: number;
  delta: number;
  kind: string;
  label: string;
  reason: string | null;
  createdAt: string;
}

export interface LeaveBalances {
  leaveYear: number;
  from: string;
  to: string;
  yearStartMonth: number;
  balances: LeaveBalance[];
}

export interface LeaveRequestRow {
  id: string;
  user?: { id: string; name: string; email: string; avatarUrl: string | null };
  leaveType: { id: string; code: string; name: string; colour: string | null; isPaid: boolean };
  startDate: string;
  endDate: string;
  startHalf: LeaveHalf;
  endHalf: LeaveHalf;
  days: number;
  leaveYear: number;
  /** Present on the requester's own rows and in the approver inbox payload; no screen shows it to a manager. */
  reason?: string | null;
  /** 7.6: the purpose picked; on the person's own rows only. */
  purpose?: string | null;
  /** 7.6: made with less than the type's notice. */
  shortNotice?: boolean;
  noticeWorkingDays?: number | null;
  status: LeaveStatus;
  attachment: { name: string | null; mimeType: string | null; size: number | null; url: string } | null;
  approverId: string | null;
  decidedAt: string | null;
  decisionNote?: string | null;
  overriddenBySuperAdmin: boolean;
  cancelledAt: string | null;
  /** Set when an administrator (not the requester) cancelled it. */
  cancelledById?: string | null;
  /** Their reason; only on the person's own rows and for deciders. */
  cancelReason?: string | null;
  /** The person's own history only: who cancelled it. */
  cancelledByName?: string | null;
  source: string;
  createdAt: string;
  /** Inbox only: what the requester has left of this type if the request is approved. */
  balanceAfter?: number | null;
  /** Inbox only: on how many of these days the person already has a punch. */
  punchDays?: number;
  /** Inbox only: your own request, and nobody else could decide it. */
  soleDecider?: boolean;
  /** Inbox only, while the coverage warning is on: how many of the group would be off. */
  coverage?: CoverageResult;
}

/** A team-calendar entry: no reason, note or document by design. */
export type TeamLeaveItem = Omit<LeaveRequestRow, "reason" | "decisionNote" | "attachment"> & { user: NonNullable<LeaveRequestRow["user"]> };

export interface LeavePreview {
  ok: boolean;
  problems: Array<{ code: string; message: string }>;
  days: number;
  excluded: Array<{ date: string; reason: "WEEKEND" | "HOLIDAY"; label: string }>;
  /** 7.0.0: weekends / holidays counted by the type's sandwich rule. */
  sandwiched?: string[];
  balanceBefore: number | null;
  balanceAfter: number | null;
  allowNegative: boolean;
  overlap: { requestId: string; startDate: string; endDate: string } | null;
  documentRequired: boolean;
  requiresApproval: boolean;
  approver: { id: string; name: string; avatarUrl: string | null } | null;
  /** 7.x, while the coverage warning is on: counts only, never names. */
  coverage?: CoverageResult;
  /** 7.6: the type's notice rule for this start date (null when the type has none). */
  notice?: { requiredDays: number; givenDays: number; short: boolean; rule: "WARN" | "BLOCK"; exempt: boolean } | null;
}

export interface PreviewParams {
  typeId: string;
  start: string;
  end: string;
  startHalf?: LeaveHalf;
  endHalf?: LeaveHalf;
  /** 7.6: one of the type's purposes, by label. */
  purpose?: string;
}

export interface ApplyPayload {
  leaveTypeId: string;
  startDate: string;
  endDate: string;
  startHalf?: LeaveHalf;
  endHalf?: LeaveHalf;
  reason?: string;
  purpose?: string;
  document?: File | null;
}

export interface BulkResult {
  id: string;
  ok: boolean;
  status?: LeaveStatus;
  error?: string;
  httpStatus?: number;
}

export interface ExpectedHours {
  from: string;
  to: string;
  workingDays: number;
  holidays: number;
  leaveDays: number;
  expectedDays: number;
  dailyHours: number;
  expectedHours: number;
}

export interface LeaveSettings {
  leaveEnabled: boolean;
  leaveYearStartMonth: number;
  trustExternalApprovals: boolean;
  leaveApprovalFallback: "ADMINS" | "SUPER_ADMINS";
  /** 7.x leave liability and lapse forecast: read-only, OFF by default. */
  leaveLiabilityEnabled: boolean;
  /** Days before the leave-year end the lapse notices go out (60 and 30 by default; null = one notice). */
  leaveLapseNoticeFirstDays: number;
  leaveLapseNoticeSecondDays: number | null;
}

export type LeaveTypeInput = Omit<LeaveTypeRow, "id" | "sortOrder"> & { sortOrder?: number };

export const LEAVE_STATUS_KEY = ["leave", "status"] as const;

/* ---- 7.0.0 comp-off ---- */
export interface CompOffRow {
  id: string;
  user?: { id: string; name: string; email: string; avatarUrl: string | null };
  workDate: string;
  dayKind: "WEEKEND" | "HOLIDAY";
  hoursLogged: number;
  days: number;
  reason: string | null;
  status: LeaveStatus;
  decidedAt: string | null;
  decisionNote: string | null;
  onBehalfOfId?: string | null;
  onBehalfOf?: string | null;
  /** Your own request, and nobody else could decide it. */
  soleDecider?: boolean;
  expiresOn: string | null;
  expiredAt: string | null;
  createdAt: string;
}

export interface CompOffEligibility {
  workDate: string;
  eligible: boolean;
  dayKind: "WEEKEND" | "HOLIDAY" | null;
  holidayName: string | null;
  hoursLogged: number;
  days: 0 | 0.5 | 1;
  problem: string | null;
  thresholds: { halfDayHours: number; fullDayHours: number };
}

export interface DelegationRow {
  id: string;
  delegator: { id: string; name: string };
  delegate: { id: string; name: string };
  startDate: string;
  endDate: string;
  revoked: boolean;
  active: boolean;
  createdAt: string;
}

export const delegationApi = {
  list: async (scope: "mine" | "all" = "mine") => (await api.get<{ items: DelegationRow[] }>("/leave/delegations", { params: { scope } })).data.items,
  candidates: async (q?: string) => (await api.get<{ items: Array<{ id: string; name: string }> }>("/leave/delegations/candidates", { params: q ? { q } : {} })).data.items,
  create: async (payload: { delegateId: string; delegatorId?: string; startDate: string; endDate: string }) => (await api.post<DelegationRow>("/leave/delegations", payload)).data,
  revoke: async (id: string) => (await api.post<DelegationRow>(`/leave/delegations/${id}/revoke`)).data
};

export interface CompOffSettings {
  compOffEnabled: boolean;
  compOffHalfDayHours: number;
  compOffFullDayHours: number;
  compOffLeaveTypeCode: string;
  compOffExpiryDays: number | null;
}

export const compOffApi = {
  eligibility: async (date: string) => (await api.get<CompOffEligibility>("/leave/me/comp-off/eligibility", { params: { date } })).data,
  mine: async () => (await api.get<{ items: CompOffRow[] }>("/leave/me/comp-off")).data.items,
  request: async (workDate: string, reason?: string) => (await api.post<CompOffRow>("/leave/me/comp-off", reason ? { workDate, reason } : { workDate })).data,
  cancel: async (id: string) => (await api.post<CompOffRow>(`/leave/me/comp-off/${id}/cancel`)).data,
  inbox: async () => (await api.get<{ total: number; items: CompOffRow[] }>("/leave/comp-off/inbox")).data,
  decide: async (id: string, decision: "APPROVE" | "REJECT", note?: string) =>
    (await api.post<CompOffRow>(`/leave/comp-off/inbox/${id}/decision`, note ? { decision, note } : { decision })).data,
  settings: async () => (await api.get<{ settings: CompOffSettings; entitled: boolean }>("/leave/admin/comp-off")).data,
  updateSettings: async (payload: Partial<CompOffSettings>) => (await api.put<CompOffSettings>("/leave/admin/comp-off", payload)).data
};

/** Mirrors the API's cap on one bulk decision (leave.service.ts#BULK_DECISION_MAX). */
export const BULK_DECISION_MAX = 50;

export function chunkIds(ids: readonly string[], size: number): string[][] {
  const out: string[][] = [];
  for (let i = 0; i < ids.length; i += size) out.push(ids.slice(i, i + size));
  return out;
}

/** The Apply body: the optional reason trimmed, and left out entirely when empty. */
export function applyPayload(fields: Omit<ApplyPayload, "reason">, reason: string): ApplyPayload {
  const trimmed = reason.trim();
  return trimmed ? { ...fields, reason: trimmed } : { ...fields };
}

export const leaveApi = {
  status: async () => (await api.get<{ enabled: boolean; leaveYearStartMonth: number; compOffEnabled?: boolean }>("/leave/status")).data,
  types: async () => (await api.get<{ items: LeaveTypeRow[] }>("/leave/types")).data.items,
  balances: async (year?: number) => (await api.get<LeaveBalances>("/leave/me/balances", { params: year ? { year } : {} })).data,
  ledger: async (year?: number) => (await api.get<{ leaveYear: number; items: LeaveLedgerRow[] }>("/leave/me/ledger", { params: year ? { year } : {} })).data,
  requests: async (status?: LeaveStatus) => (await api.get<{ items: LeaveRequestRow[] }>("/leave/me/requests", { params: status ? { status } : {} })).data.items,
  preview: async (params: PreviewParams) => (await api.get<LeavePreview>("/leave/me/preview", { params })).data,
  /** Punch/leave guard: my own punches inside the span I am about to ask leave for. */
  punchOverlap: async (params: { start: string; end: string; startHalf: LeaveHalf; endHalf: LeaveHalf }) =>
    (await api.get<{ days: Array<{ date: string; punchInAt: string; punchOutAt: string | null; leaveHalf: LeaveHalf; suggestHalf: "FIRST_HALF" | "SECOND_HALF" }> }>("/leave/me/punch-overlap", { params })).data,
  apply: async (payload: ApplyPayload) => {
    const { document, ...fields } = payload;
    if (document) {
      const form = new FormData();
      for (const [k, v] of Object.entries(fields)) if (v !== undefined && v !== "") form.append(k, String(v));
      form.append("document", document);
      return (await api.post<{ request: LeaveRequestRow; autoApproved: boolean }>("/leave/me/requests", form)).data;
    }
    return (await api.post<{ request: LeaveRequestRow; autoApproved: boolean }>("/leave/me/requests", fields)).data;
  },
  /** The requester's own cancel. `comment` is required (5–500) for approved leave that starts today. */
  cancel: async (id: string, comment?: string) =>
    (await api.post<LeaveRequestRow>(`/leave/me/requests/${id}/cancel`, comment ? { comment } : undefined)).data,
  /** An administrator cancelling someone else's leave: a reason of 5–500 characters is required (422 LEAVE_CANCEL_COMMENT_REQUIRED otherwise), audited, and the person is told. */
  cancelAsAdmin: async (id: string, comment: string) => (await api.post<LeaveRequestRow>(`/leave/me/requests/${id}/cancel`, { comment })).data,
  /** SUPER_ADMIN only: cancel APPROVED leave with a reason (5–500); the balance is restored and the person told. */
  superAdminCancel: async (id: string, reason: string) =>
    (await api.post<LeaveRequestRow>(`/leave/requests/${encodeURIComponent(id)}/admin-cancel`, { reason })).data,
  /** Every approved request an administrator can see (scope=all). */
  approvedAll: async () =>
    (await api.get<{ total: number; items: LeaveRequestRow[] }>("/leave/inbox", { params: { scope: "all", status: "APPROVED", pageSize: 200 } })).data,
  expectedHours: async (from: string, to: string) => (await api.get<ExpectedHours>("/leave/me/expected-hours", { params: { from, to } })).data,
  /** One request from my decision inbox by id; 404 when I could not decide it. */
  inboxItem: async (id: string) => (await api.get<LeaveRequestRow>(`/leave/inbox/${encodeURIComponent(id)}`)).data,
  inbox: async (status: LeaveStatus | "ALL" = "PENDING") =>
    (await api.get<{ total: number; items: LeaveRequestRow[]; compOffPending?: number }>("/leave/inbox", { params: { status, pageSize: 100 } })).data,
  decide: async (id: string, decision: "APPROVE" | "REJECT", note?: string) =>
    (await api.post<LeaveRequestRow>(`/leave/inbox/${id}/decision`, { decision, note })).data,
  // validateStatus lets the 207 body through whatever the per-item outcome was.
  // The server decides at most BULK_DECISION_MAX per call; a bigger selection goes in chunks, in order.
  bulkDecide: async (ids: string[], decision: "APPROVE" | "REJECT", note?: string) => {
    const results: BulkResult[] = [];
    for (const chunk of chunkIds(ids, BULK_DECISION_MAX)) {
      results.push(...(await api.post<{ results: BulkResult[] }>("/leave/inbox/bulk-decision", { ids: chunk, decision, note })).data.results);
    }
    return results;
  },
  team: async (from: string, to: string) => (await api.get<{ from: string; to: string; items: TeamLeaveItem[] }>("/leave/team", { params: { from, to } })).data.items,
  /** 7.x: the days a group in my scope is over the coverage threshold. Counts only. */
  teamCoverage: async (from: string, to: string) => (await api.get<{ enabled: boolean; days: CalendarCoverageDay[] }>("/leave/team/coverage", { params: { from, to } })).data
};

const ADMIN = "/leave/admin";

export const leaveAdminApi = {
  settings: async () =>
    (
      await api.get<{ settings: LeaveSettings; entitled: boolean; effective: boolean; leaveYearLocked?: boolean; leaveYearLockedMessage?: string | null }>(
        `${ADMIN}/settings`
      )
    ).data,
  updateSettings: async (payload: Partial<LeaveSettings>) => (await api.put<LeaveSettings>(`${ADMIN}/settings`, payload)).data,
  types: async () => (await api.get<{ items: LeaveTypeRow[] }>(`${ADMIN}/types`)).data.items,
  createType: async (payload: LeaveTypeInput & { code: string }) => (await api.post<LeaveTypeRow>(`${ADMIN}/types`, payload)).data,
  updateType: async (id: string, payload: Partial<LeaveTypeInput>) => (await api.put<LeaveTypeRow>(`${ADMIN}/types/${id}`, payload)).data,
  /** Super admin only: one person's balances (GET /leave/admin/balances/:userId). */
  balancesFor: async (userId: string) => (await api.get<LeaveBalances>(`${ADMIN}/balances/${userId}`)).data,
  adjust: async (payload: { userId: string; leaveTypeId: string; delta: number; reason: string; leaveYear?: number }) =>
    (await api.post(`${ADMIN}/adjustments`, payload)).data
};

/* ------------------------- 7.x leave liability and lapse forecast ------------------------- */
// Read-only: `{ enabled: false }` while leave or the report is off. Days only (no salary is stored).

export type CarryRule = { kind: "CAP"; max: number } | { kind: "NONE" };

export interface MyLapseType {
  leaveTypeId: string;
  code: string;
  name: string;
  available: number;
  projectedYearEnd: number;
  carryForward: number;
  lapse: number;
  carryRule: CarryRule;
  debt: boolean;
  lastDayToStart: string | null;
  expiringCredits: Array<{ date: string; days: number }>;
}

export type MyLapseForecast =
  | { enabled: false }
  | { enabled: true; leaveYear: number; yearEnd: string; totalLapse: number; lastDayToStart: string | null; types: MyLapseType[] };

export interface MonthForecast {
  month: string;
  accrued: number;
  available: number;
  wouldLapse: number;
}

export interface TypeForecastRow {
  leaveTypeId: string;
  code: string;
  name: string;
  isPaid: boolean;
  leaveYear: number;
  yearEnd: string;
  opening: number;
  accruedToDate: number;
  taken: number;
  scheduled: number;
  adjusted: number;
  pending: number;
  balance: number;
  available: number;
  projectedAccrual: number;
  projectedYearEnd: number;
  carryForward: number;
  lapse: number;
  carryRule: CarryRule;
  carriedExpiry: "NO_RULE";
  debt: boolean;
  settled: boolean;
  lastDayToStart: string | null;
  expiringCredits: Array<{ date: string; days: number }>;
  monthly?: MonthForecast[];
  /** 7.6 exit encashment: days paid out if the person left today; null when the type is not encashable or it is not set up. */
  encashable?: number | null;
}

export interface PersonForecastRow {
  userId: string;
  name: string;
  department: string | null;
  manager: { id: string; name: string } | null;
  site: { id: string; name: string } | null;
  asOf: string;
  today: string;
  leaveYear: number;
  yearEnd: string;
  types: TypeForecastRow[];
  totalLapse: number;
  lastDayToStart: string | null;
  /** 7.6: total exit encashment in days (null when not set up). */
  encashable?: number | null;
  lastWorkingDate?: string | null;
}

export interface LiabilityFiguresDto {
  people: number;
  balance: number;
  projectedYearEnd: number;
  carryForward: number;
  lapse: number;
}

export interface LiabilityGroupDto extends Partial<LiabilityFiguresDto> {
  key: string;
  label: string;
  suppressed: boolean;
}

export interface LiabilityTypeDto extends Partial<LiabilityFiguresDto> {
  leaveTypeId: string;
  code: string;
  name: string;
  isPaid: boolean;
  suppressed: boolean;
  peopleLapsing?: number;
}

export interface AtRiskDto {
  userId: string;
  name: string;
  department: string | null;
  totalLapse: number;
  lastDayToStart: string | null;
  yearEnd: string;
  types: Array<{ code: string; name: string; lapse: number }>;
}

export interface LeaverDto {
  userId: string;
  name: string;
  department: string | null;
  lastWorkingDate: string;
  encashable: number | null;
}

export type LiabilityReportDto =
  | { enabled: false }
  | {
      enabled: true;
      asOf: string | null;
      minGroupSize: number;
      payrollMonthLocked: boolean;
      notes: string[];
      people: PersonForecastRow[];
      atRisk: AtRiskDto[];
      /** 7.6: exit encashment cap in days, or null when it is not set up. */
      encashCap?: number | null;
      leavers?: LeaverDto[];
      totals: (LiabilityFiguresDto & { suppressed: false }) | { suppressed: true };
      byType: LiabilityTypeDto[];
      byDepartment: LiabilityGroupDto[];
      byManager: LiabilityGroupDto[];
      byLocation: LiabilityGroupDto[];
    };

export const leaveLiabilityApi = {
  /** The caller's own forecast per type. */
  mine: async () => (await api.get<MyLapseForecast>("/leave/me/lapse-forecast")).data,
  /** Managers: their team; admins: everyone. `asOf` empty = each person's today. */
  report: async (asOf: string | null, filters: object) =>
    (await api.get<LiabilityReportDto>("/leave/liability", { params: { ...(asOf ? { asOf } : {}), ...filters } })).data,
  person: async (userId: string, asOf: string | null) =>
    (await api.get<{ enabled: false } | { enabled: true; notes: string[]; person: PersonForecastRow }>(`/leave/liability/people/${encodeURIComponent(userId)}`, { params: asOf ? { asOf } : {} })).data,
  /** Admins only: the per-person CSV, as an authenticated blob request. */
  exportCsv: async (asOf: string | null, filters: object) =>
    (await api.get("/leave/liability/export", { params: { ...(asOf ? { asOf } : {}), ...filters }, responseType: "blob" })).data as Blob
};