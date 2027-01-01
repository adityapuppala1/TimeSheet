/**
 * Client for /api/attendance/admin (V17 A1) — workspace configuration of Attendance & Leave.
 * Its own file rather than another block in api.ts: the module grows a punch-in, ingest and
 * analytics client in later steps, and they belong together.
 */
import { orOff } from "../lib/approver-queue";
import { onlyReads } from "../lib/upload-progress";
import { api } from "./api";
import type { MissedReasonOption } from "../lib/missed-day-reason";
import type { PolicyAiDraftResponse } from "../lib/policy-ai-draft";

export type PunchInMode = "OFF" | "OPTIONAL" | "MANDATORY";
export type AttendanceLocationMode = "OFF" | "OPTIONAL" | "REQUIRED";
export type AttendanceFaceFailureRule = "BLOCK" | "ALLOW_FLAGGED";

export interface AttendanceSettings {
  /** Phase 9. Absent until the server has the roster. */
  rosterEnabled?: boolean;
  rosterSwapsEnabled?: boolean;
  attendanceEnabled: boolean;
  punchInMode: PunchInMode;
  locationMode: AttendanceLocationMode;
  punchInFaceRequired: boolean;
  faceFailureRule: AttendanceFaceFailureRule;
  punchInReminderHour: number;
  punchInReminderEnabled: boolean;
  missedDayReasonEnabled: boolean;
  /** Punch/leave guards: the next-day "no punch and no leave" card (default on). */
  unexplainedDayNudgeEnabled: boolean;
  unexplainedDayNudgeNotifyEnabled: boolean;
  /** Punch/leave guards: one in-app weekly digest per manager (default on; never email). */
  unexplainedDayDigestEnabled: boolean;
  aiInsightsSelf: boolean;
  aiInsightsManager: boolean;
  aiInsightsOrg: boolean;
  minGroupSize: number;
  /** V17 A6: how long AI suggestions are reused. */
  aiInsightsFrequency: "DAILY" | "WEEKLY";
  /** Off by default: no on-time % unless an admin sets an expected start. */
  latenessEnabled: boolean;
  /** Minutes after local midnight, 300-840. */
  expectedStartMinute: number;
  locationConsentText: string | null;
  locationRetentionDays: number;
  /** A3 conflict priorities for punches without a source row. Higher wins; webhooks rank 1000+. */
  apiPriority: number;
  webPriority: number;
  mcpPriority: number;
  csvPriority: number;
  /** 7.0.0 regularisation: corrections to a past day's punch, decided by the manager. OFF by default. */
  regularizationEnabled: boolean;
  regularizationMaxDaysBack: number;
  regularizationMonthlyCap: number;
  /** 7.0.0 work sites: what a web punch-in outside every site does. */
  requireSite: "OFF" | "BLOCK" | "ALLOW_FLAGGED";
  /** Punch map: the opt-in street map (tiles from OpenStreetMap or the URL below). OFF by default. */
  streetMapEnabled: boolean;
  /** https template with {z}/{x}/{y}; null = OpenStreetMap. */
  streetMapTileUrl: string | null;
  /** Plain text; null = "© OpenStreetMap contributors". */
  streetMapAttribution: string | null;
  /** 7.0.0 kiosk / QR punch. OFF by default. */
  kioskEnabled: boolean;
  /** 7.0.0 birthday / work-anniversary strip. OFF by default. */
  celebrationsEnabled: boolean;
  /** Welcome moments on the phone Home: a person's own day, and the holidays. */
  ownDayWelcomeEnabled: boolean;
  holidayWelcomeEnabled: boolean;
  /** 7.0.0 overtime: hours above the expected day and week. OFF by default. */
  overtimeEnabled: boolean;
  overtimeDailyThresholdHours: number;
  overtimeWeeklyThresholdHours: number;
  overtimeRequireApproval: boolean;
  /** 7.x: one in-app reminder this many minutes after the shift end while still punched in. OFF by default. */
  punchOutReminderEnabled: boolean;
  punchOutReminderAfterMinutes: number;
  /** 7.x: close a forgotten punch-out at the shift end this many minutes after it. OFF by default. */
  autoPunchOutEnabled: boolean;
  autoPunchOutAfterMinutes: number;
  /** 7.x: worked hours from punches (overtime and short days). Informational only. OFF by default. */
  workHoursEnabled: boolean;
  workHoursOvertimeAfterMinutes: number;
  workHoursShortAfterMinutes: number;
  /** Work on a weekly off / holiday / leave counts whole as overtime (else shown apart). */
  workHoursDayOffAsOvertime: boolean;
  /** 7.x late marks: N late punch-ins in a month PROPOSE a leave deduction for a super admin to confirm. OFF by default. */
  lateMarkEnabled: boolean;
  /** Late punch-ins per proposal, 2-10. */
  lateMarkThreshold: number;
  /** Days proposed per crossing: 0.5 or 1. */
  lateMarkDeductionDays: number;
  /** Every further block of N lates in the month is another proposal. */
  lateMarkRepeat: boolean;
  /** The leave type deducted from; null = recorded as unpaid days for payroll. */
  lateMarkLeaveTypeId: string | null;
  /** 7.x payroll export: count unapproved absences as loss of pay. OFF by default (payroll decides). */
  payrollAbsentIsUnpaid: boolean;
  /** 7.x payroll month lock: lock a reviewed month and refuse changes to it. OFF by default. */
  payrollLockEnabled: boolean;
  /** 7.x absence insights, all OFF by default. Bradford factor: S x S x D over 52 weeks. */
  bradfordEnabled: boolean;
  bradfordCountUnapproved: boolean;
  bradfordVisibleToEmployee: boolean;
  bradfordReviewThreshold: number;
  bradfordConcernThreshold: number;
  bradfordSeriousThreshold: number;
  bradfordReviewLabel: string;
  bradfordConcernLabel: string;
  bradfordSeriousLabel: string;
  /** Absence pattern: around weekends / holidays. */
  absencePatternEnabled: boolean;
  absencePatternWindowDays: number;
  absencePatternSharePercent: number;
  absencePatternMinDays: number;
  /** Coverage warning on leave requests and the Team calendar (advisory). */
  coverageWarningEnabled: boolean;
  coverageThresholdPercent: number | null;
  coverageThresholdPeople: number | null;
  coverageGroupBy: "DEPARTMENT" | "MANAGER";
  coverageMinGroupSize: number;
  /** Weekly team summary for managers (AI-written when AI is on, else a template). OFF by default. */
  aiAttendanceSummaryEnabled: boolean;
  /** Anomaly alerts to the manager and admins (deterministic rules). OFF by default. */
  attendanceAnomalyAlertsEnabled: boolean;
  anomalyLocationKm: number;
  anomalyPunchShiftMinutes: number;
  /** 7.6 HR policies (plan capability hrPoliciesEnabled). All OFF by default. */
  wfhEnabled: boolean;
  wfhDaysPerQuarter: number;
  wfhWorkModes: WorkMode[];
  wfhRequiresApproval: boolean;
  wfhOverQuotaRule: "BLOCK" | "ALLOW_FLAGGED";
  probationEnabled: boolean;
  probationMonths: number;
  probationReminderDays: number;
  /** Exit encashment cap in days; null = off. A decimal, so it may arrive as text ("30"). */
  exitEncashmentMaxDays: number | string | null;
}

export type WorkMode = "OFFICE" | "REMOTE" | "HYBRID";

/** One day's worked hours from punches (attendance-work-hours.ts). Present only while the feature is on. */
export interface WorkDay {
  /** MEASURED / DAY_OFF are counted; ESTIMATE (auto-closed) is shown but never counted; OPEN and NONE are not measured. */
  state: "MEASURED" | "DAY_OFF" | "ESTIMATE" | "OPEN" | "NONE";
  workedMinutes: number | null;
  expectedMinutes: number;
  overtimeMinutes: number;
  shortMinutes: number;
  dayOffMinutes: number;
}

export interface WorkTotals {
  workedMinutes: number;
  expectedMinutes: number;
  overtimeMinutes: number;
  shortMinutes: number;
  dayOffMinutes: number;
  measuredDays: number;
  overtimeDays: number;
  shortDays: number;
  estimateDays: number;
  openDays: number;
}

export interface WorkWeek extends WorkTotals {
  weekStart: string;
}

/** Insights figures (hours, 1 decimal). */
export interface WorkFigures {
  workedHours: number;
  expectedHours: number;
  overtimeHours: number;
  shortDays: number;
  dayOffHours: number;
  estimateDays: number;
}

export interface AttendanceEntitlements {
  attendanceEnabled: boolean;
  leaveManagementEnabled: boolean;
  attendanceIntegrationsEnabled: boolean;
  attendanceAiInsightsEnabled: boolean;
  hrPoliciesEnabled: boolean;
}

export interface AttendanceSettingsResponse {
  settings: AttendanceSettings;
  entitlements: AttendanceEntitlements;
  /** Workspace toggle AND plan entitlement, computed server-side. */
  effective: boolean;
}

export interface HolidayRow {
  id: string;
  calendarId: string;
  /** YYYY-MM-DD — a calendar day, never an instant. */
  date: string;
  name: string;
  isOptional: boolean;
}

export interface HolidayCalendarRow {
  id: string;
  name: string;
  description: string | null;
  isDefault: boolean;
  /** 7.0.0: optional holidays one person may take per calendar year; null = no limit. */
  maxOptionalPerYear?: number | null;
  /** 7.0.0 scope: who the calendar applies to when they have none of their own. Empty = not scoped. */
  scopeEmploymentTypes?: string[] | null;
  scopeSiteIds?: string[] | null;
  holidays: HolidayRow[];
  _count: { users: number };
}

export interface MissedReasonOptionRow {
  id: string;
  code: string;
  label: string;
  enabled: boolean;
  order: number;
  requiresNote: boolean;
}

const BASE = "/attendance/admin";

export const attendanceAdminApi = {
  settings: {
    get: async () => (await api.get<AttendanceSettingsResponse>(`${BASE}/settings`)).data,
    update: async (payload: Partial<AttendanceSettings>) => (await api.put<AttendanceSettings>(`${BASE}/settings`, payload)).data,
    /** How many people a workspace-wide change reaches. */
    impact: async () => (await api.get<{ people: number }>(`${BASE}/impact`)).data
  },
  /** Names for this tab's person pickers. An HR Admin may not list accounts through /users. */
  people: async () => (await api.get<{ items: Array<{ id: string; name: string }> }>(`${BASE}/people`)).data.items,
  calendars: {
    list: async () => (await api.get<HolidayCalendarRow[]>(`${BASE}/calendars`)).data,
    create: async (payload: { name: string; description?: string | null; isDefault?: boolean; maxOptionalPerYear?: number | null }) =>
      (await api.post<HolidayCalendarRow>(`${BASE}/calendars`, payload)).data,
    update: async (
      id: string,
      payload: { name?: string; description?: string | null; isDefault?: boolean; maxOptionalPerYear?: number | null; scopeEmploymentTypes?: string[]; scopeSiteIds?: string[] }
    ) =>
      (await api.put<HolidayCalendarRow>(`${BASE}/calendars/${id}`, payload)).data,
    remove: async (id: string) => {
      await api.delete(`${BASE}/calendars/${id}`);
    }
  },
  holidays: {
    create: async (calendarId: string, payload: { date: string; name: string; isOptional?: boolean }) =>
      (await api.post<HolidayRow>(`${BASE}/calendars/${calendarId}/holidays`, payload)).data,
    update: async (calendarId: string, id: string, payload: { date?: string; name?: string; isOptional?: boolean }) =>
      (await api.put<HolidayRow>(`${BASE}/calendars/${calendarId}/holidays/${id}`, payload)).data,
    remove: async (calendarId: string, id: string) => {
      await api.delete(`${BASE}/calendars/${calendarId}/holidays/${id}`);
    }
  },
  reasons: {
    list: async () => (await api.get<MissedReasonOptionRow[]>(`${BASE}/missed-reasons`)).data,
    create: async (payload: { code: string; label: string; requiresNote?: boolean; order?: number }) =>
      (await api.post<MissedReasonOptionRow>(`${BASE}/missed-reasons`, payload)).data,
    update: async (id: string, payload: { label?: string; enabled?: boolean; order?: number; requiresNote?: boolean }) =>
      (await api.put<MissedReasonOptionRow>(`${BASE}/missed-reasons/${id}`, payload)).data,
    remove: async (id: string) => {
      await api.delete(`${BASE}/missed-reasons/${id}`);
    }
  }
};

/* ------------------------------------------------------------------ *
 * Employee routes (V17 A2) — /api/attendance/me/today and /punch-in. Any signed-in person.
 * ------------------------------------------------------------------ */

export type AttendanceDayStatus = "WEEKEND" | "HOLIDAY" | "LEAVE" | "PRESENT" | "ABSENT" | "PENDING";
export type PunchStep = "LOCATION" | "FACE";

export interface AttendancePunchRecord {
  id: string;
  workDate: string;
  punchInAt: string;
  punchOutAt: string | null;
  /** 7.x: the punch-out was closed automatically at the shift end; its hours are an estimate. */
  autoClosed?: boolean;
  source: "WEB" | "API" | "WEBHOOK" | "MCP" | "CSV" | "REGULARIZATION" | "KIOSK";
  /** The integration's own name when it has one ("Front door biometric"), else the kind. */
  sourceLabel: string;
  flagged: boolean;
  faceVerified: boolean;
  hasLocation: boolean;
  /** 7.0.0: "At <site>" / "Outside work sites"; null without sites or a location. */
  siteLabel?: string | null;
}

/** Only what the pop-up needs; admin configuration never reaches a non-admin. */
export interface MyToday {
  enabled: boolean;
  punchInMode?: PunchInMode;
  locationMode?: AttendanceLocationMode;
  faceRequired?: boolean;
  faceFailureRule?: AttendanceFaceFailureRule;
  consentText?: string;
  consentNeeded?: boolean;
  dateKey?: string;
  status?: AttendanceDayStatus;
  isWorkingDay?: boolean;
  holidayName?: string | null;
  /** Present only when the admin switched lateness on. */
  latenessEnabled?: boolean;
  expectedStartMinute?: number;
  /** Minutes after the start before a punch-in is late (the shift's grace). Absent = 0. */
  latenessGraceMinutes?: number;
  /** 7.0.0: the person's shift for this work date; null = the workspace day. */
  shift?: { id: string; name: string; startMinute: number; endMinute: number; breakMinutes: number; graceMinutes?: number; workingDays: number[]; crossesMidnight: boolean; expectedMinutes: number } | null;
  record?: AttendancePunchRecord | null;
  steps?: PunchStep[];
  /** 7.0.0: corrections can be asked for, and how far back. Absent while they are off. */
  regularization?: { enabled: true; maxDaysBack: number };
  /** 7.0.0: overtime is counted, and whether weeks are claimed. Absent while it is off. */
  overtime?: { enabled: true; requireApproval: boolean };
  /** Punch/leave guard: leave covering the half being punched into. BLOCKING = approved, SOFT = pending. */
  leaveToday?: LeaveTodayPrompt | null;
}

/** A leave portion of one day. */
export type DayHalf = "FULL" | "FIRST_HALF" | "SECOND_HALF";

export interface LeaveTodayPrompt {
  kind: "BLOCKING" | "SOFT";
  requestId: string;
  leaveTypeName: string;
  half: DayHalf;
  status: "APPROVED" | "PENDING";
  canCancel: boolean;
  /** The cancel needs a reason (5 to 500 characters): approved leave that starts today. The server enforces it. */
  cancelNeedsReason?: boolean;
}

/** Punch/leave guards: the caller's own nudges (GET /attendance/me/guards). */
export interface MyGuards {
  nudgeEnabled: boolean;
  /** Past working days with no punch, leave, holiday, reason or correction; newest first. */
  unexplained: string[];
  shortDays: Array<{ date: string; workedMinutes: number; expectedMinutes: number }>;
}

export interface TeamUnexplained {
  windowDays: number;
  items: Array<{ user: { id: string; name: string; avatarUrl: string | null }; days: string[] }>;
}

export type RegularizationStatus = "PENDING" | "APPROVED" | "REJECTED" | "CANCELLED";

export interface RegularizationRow {
  id: string;
  user?: { id: string; name: string; email: string; avatarUrl: string | null };
  workDate: string;
  punchInAt: string;
  punchOutAt: string | null;
  originalPunchInAt: string | null;
  originalPunchOutAt: string | null;
  /** Only the requester and the people who may decide ever receive it. */
  reason: string | null;
  status: RegularizationStatus;
  decisionNote: string | null;
  decidedAt: string | null;
  /** Set when a super admin revoked the approved correction. */
  cancelledAt?: string | null;
  cancelReason?: string | null;
  createdAt: string;
  onBehalfOf?: string | null;
  /** Your own request, and nobody else could decide it. */
  soleDecider?: boolean;
}

export const regularizationApi = {
  mine: async () => (await api.get<{ items: RegularizationRow[] }>("/attendance/regularizations/me")).data.items,
  request: async (body: { workDate: string; punchInAt: string; punchOutAt: string | null; reason: string }) =>
    (await api.post<RegularizationRow>("/attendance/regularizations", body)).data,
  cancel: async (id: string) => (await api.post<RegularizationRow>(`/attendance/regularizations/${id}/cancel`)).data,
  inbox: () => orOff(api.get<{ total: number; items: RegularizationRow[] }>("/attendance/regularizations/inbox")),
  decide: async (id: string, decision: "APPROVE" | "REJECT", note?: string) =>
    (await api.post<RegularizationRow>(`/attendance/regularizations/${id}/decision`, note ? { decision, note } : { decision })).data,
  /** SUPER_ADMIN only: approved corrections of the last 90 days, newest day first. */
  approved: async () => (await api.get<{ total: number; items: RegularizationRow[] }>("/attendance/regularizations/approved")).data,
  /** SUPER_ADMIN only: revoke an APPROVED correction (its punch is voided too), with a reason. */
  revoke: async (id: string, reason: string) =>
    (await api.post<RegularizationRow>(`/attendance/regularizations/${encodeURIComponent(id)}/revoke`, { reason })).data
};

export interface OvertimeClaimRow {
  id: string;
  user?: { id: string; name: string; email: string; avatarUrl: string | null };
  weekStart: string;
  hours: number;
  workedHours: number;
  expectedHours: number;
  status: RegularizationStatus;
  decisionNote: string | null;
  decidedAt: string | null;
  createdAt: string;
  onBehalfOf?: string | null;
  /** Your own request, and nobody else could decide it. */
  soleDecider?: boolean;
}

export interface OvertimeWeekRow {
  weekStart: string;
  workedHours: number;
  expectedHours: number;
  dailyOvertime: number;
  weeklyOvertime: number;
  overtimeHours: number;
  claim: OvertimeClaimRow | null;
}

export interface MyOvertime {
  requireApproval: boolean;
  thresholds: { dailyThresholdHours: number; weeklyThresholdHours: number };
  totalHours: number;
  weeks: OvertimeWeekRow[];
}

export const overtimeApi = {
  mine: async (from: string, to: string) => (await api.get<MyOvertime>("/attendance/overtime/me", { params: { from, to } })).data,
  claim: async (weekStart: string) => (await api.post<OvertimeClaimRow>("/attendance/overtime/claims", { weekStart })).data,
  cancel: async (id: string) => (await api.post<OvertimeClaimRow>(`/attendance/overtime/claims/${id}/cancel`)).data,
  inbox: () => orOff(api.get<{ total: number; items: OvertimeClaimRow[] }>("/attendance/overtime/claims/inbox")),
  decide: async (id: string, decision: "APPROVE" | "REJECT", note?: string) =>
    (await api.post<OvertimeClaimRow>(`/attendance/overtime/claims/${id}/decision`, note ? { decision, note } : { decision })).data
};

/* ----------------------------- Late marks (7.x) ----------------------------- */

export type LateMarkStatus = "PROPOSED" | "CONFIRMED" | "WAIVED" | "VOID" | "REVERSED";

export interface LateMarkRow {
  id: string;
  userId: string;
  /** YYYY-MM */
  month: string;
  /** 1 = the first N lates of the month, 2 = the next N, ... */
  sequence: number;
  lateDates: string[];
  threshold: number;
  proposedDays: number;
  leaveType: { id: string; name: string } | null;
  status: LateMarkStatus;
  /** Confirmed, but the late days behind it changed since: an administrator should look again. */
  needsReview: boolean;
  deductedDays: number;
  unpaidDays: number;
  decidedAt: string | null;
  decisionNote: string | null;
  reversedAt: string | null;
  reverseReason: string | null;
  /** "Keep as is" on a needs-review flag: when, and the super admin's reason. */
  reviewKeptAt?: string | null;
  reviewKeptReason?: string | null;
  createdAt: string;
  user?: { id: string; name: string; avatarUrl: string | null };
}

export type MyLateMarks =
  | { enabled: false }
  | { enabled: true; month: string; threshold: number; deductionDays: number; repeat: boolean; lateCount: number; lateDates: string[]; proposals: LateMarkRow[] };

export interface LateMarkRecalcResult {
  people: number;
  created: number;
  revived: number;
  refreshed: number;
  voided: number;
  flagged: number;
  unflagged: number;
}

export const lateMarksApi = {
  mine: async () => (await api.get<MyLateMarks>("/attendance/late-marks/me")).data,
  /** Team scope: managers see their reports, admins everyone. `canDecide` = super admin. */
  list: async (view: "open" | "all" = "open", month?: string) =>
    (await api.get<{ canDecide: boolean; items: LateMarkRow[] }>("/attendance/late-marks", { params: { view, ...(month ? { month } : {}) } })).data,
  confirm: async (id: string, note?: string) => (await api.post<LateMarkRow>(`/attendance/late-marks/${encodeURIComponent(id)}/confirm`, note ? { note } : {})).data,
  waive: async (id: string, reason: string) => (await api.post<LateMarkRow>(`/attendance/late-marks/${encodeURIComponent(id)}/waive`, { reason })).data,
  reverse: async (id: string, reason: string) => (await api.post<LateMarkRow>(`/attendance/late-marks/${encodeURIComponent(id)}/reverse`, { reason })).data,
  /** Keep a confirmed deduction flagged for review as it is (super admin, reason, no ledger change). */
  keep: async (id: string, reason: string) => (await api.post<LateMarkRow>(`/attendance/late-marks/${encodeURIComponent(id)}/keep`, { reason })).data,
  recalculate: async (month?: string) => (await api.post<LateMarkRecalcResult>("/attendance/late-marks/recalculate", month ? { month } : {})).data
};

/** The weekly team summary as stored (attendance-ai-summary.service.ts#getMyWeeklySummary). Plain text: render escaped. */
export interface WeeklySummaryView {
  weekStart: string;
  weekLabel: string;
  isCurrentWeek: boolean;
  pending: boolean;
  lines: string[];
  actions: Array<{ label: string; href: string }>;
  source: "AI" | "TEMPLATE";
  model: string | null;
  generatedAt: string | null;
  factsUsed: string[];
}

export type MyWeeklySummary =
  | { enabled: false }
  | {
      enabled: true;
      /** False for a manager-role user nobody reports to: the card is not shown. Older servers omit it. */
      hasReports?: boolean;
      summary: WeeklySummaryView | null;
      canRegenerate: boolean;
      nextRegenerateAt: string | null;
    };

export const weeklySummaryApi = {
  mine: async () => (await api.get<MyWeeklySummary>("/attendance/ai-summary/me")).data,
  regenerate: async () => (await api.post<MyWeeklySummary>("/attendance/ai-summary/me/regenerate")).data
};

export interface PunchInPayload {
  lat?: number | null;
  lng?: number | null;
  accuracyM?: number | null;
  consentAccepted?: boolean;
  verificationId?: string | null;
  /** "Punch in anyway" on a day of approved leave: recorded for the manager. */
  onLeaveAcknowledged?: boolean;
}

export const MY_TODAY_QUERY_KEY = ["attendance", "me", "today"] as const;

/** 7.0.0: one person's day on the dashboard grid / Reports summary (GET /attendance/day-grid). */
export interface DayGridDay {
  status: "WEEKEND" | "HOLIDAY" | "LEAVE" | "PRESENT" | "ABSENT" | "PENDING";
  holidayName?: string;
  leaveTypeCode?: string;
  leaveTypeName?: string;
  halfDay?: "FIRST_HALF" | "SECOND_HALF";
  /** Only when asked for with `punches` (the team calendar). Instants, never a location. */
  punchInAt?: string;
  punchOutAt?: string | null;
  /** 7.x, with `punches`: the punch-out was closed automatically at the shift end. */
  autoClosed?: boolean;
  /** With `punches` while lateness is on: late against that day's own window (shift start + grace). */
  late?: boolean;
  /** With `punches` while worked hours are on. */
  work?: WorkDay;
}

export interface DayGridSummary {
  workingDays: number;
  holidays: number;
  leaveDays: Record<string, number>;
  presentDays: number;
  absentDays: number;
  loggedHours: number;
}

export type DayGridResponse =
  | { enabled: false }
  | {
      enabled: true;
      attendanceEnabled: boolean;
      leaveEnabled: boolean;
      from: string;
      to: string;
      leaveTypes: Array<{ code: string; name: string }>;
      people: Array<{ userId: string; name: string; days: Record<string, DayGridDay>; summary: DayGridSummary; org?: OrgFacts; avatarUrl?: string | null; work?: WorkTotals }>;
      /** Only for the Team calendar read (teamGrid). */
      team?: TeamGridPage;
    };

/* ----------------------------- Team filters (Department / Manager / Location) ----------------------------- */

/** The "No department / No manager / No site" bucket's value. */
export const NONE_KEY = "__none__";

export interface TeamFilterParams {
  departments?: string[];
  managerIds?: string[];
  siteIds?: string[];
}

export type TeamSortKey = "name" | "department" | "manager" | "site" | "punch" | "status";
export type TeamGroupKey = "none" | "department" | "manager" | "site";

export interface TeamListParams {
  sort?: TeamSortKey;
  dir?: "asc" | "desc";
  group?: TeamGroupKey;
}

export interface OrgFacts {
  department: string | null;
  manager: { id: string; name: string } | null;
  site: { id: string; name: string } | null;
}

export interface FilterOption {
  value: string;
  label: string;
  count: number;
}

export interface TeamFilterOptions {
  departments: FilterOption[];
  managers: FilterOption[];
  sites: FilterOption[];
  total: number;
}

export interface TeamGroupTotal {
  key: string;
  label: string;
  people: number;
  present: number;
  late: number | null;
  absent: number;
  leave: number;
  pct: number | null;
}

export interface GridTotals {
  people: number;
  present: number;
  late: number | null;
  absent: number;
  leaveDays: number;
  pct: number | null;
}

export interface TeamGridPage {
  total: number;
  page: number;
  pageSize: number;
  totals: GridTotals;
  groups: Array<GridTotals & { key: string; label: string }> | null;
  perDay: Record<string, { present: number; absent: number; leave: number }>;
}

export interface TeamGridParams extends TeamFilterParams, TeamListParams {
  from: string;
  to: string;
  page?: number;
  pageSize?: number;
}

export const attendanceApi = {
  /** 7.0.0: never 403s for "module off" — answers { enabled: false }. */
  dayGrid: async (from: string, to: string, punches = false) =>
    (await api.get<DayGridResponse>("/attendance/day-grid", { params: { from, to, ...(punches ? { punches: 1 } : {}) } })).data,
  /** The Team calendar: Team's scope, the filter bar, sort, group and pages (punch times included). */
  teamGrid: async (params: TeamGridParams) =>
    (await api.get<DayGridResponse>("/attendance/day-grid", { params: { ...params, punches: 1, scope: "team" } })).data,
  myToday: async () => (await api.get<MyToday>("/attendance/me/today")).data,
  /** V17 A4: does logging the first entry on `date` need a "why was this day missed?" reason? */
  missedDayCheck: async (date: string) =>
    (await api.get<{ date: string; required: boolean; options: MissedReasonOption[] }>("/attendance/missed-reasons/check", { params: { date } })).data,
  punchIn: async (payload: PunchInPayload) =>
    (await api.post<{ created: boolean; record: AttendancePunchRecord }>("/attendance/punch-in", payload)).data,
  /** V17 UI v2: stamps today's web punch with the server clock; no body. */
  punchOut: async () => (await api.post<{ updated: boolean; record: AttendancePunchRecord }>("/attendance/punch-out")).data,
  myGuards: async () => (await api.get<MyGuards>("/attendance/me/guards")).data,
  dismissGuard: async (kind: "short-day" | "unexplained-day", date: string) => {
    await api.post("/attendance/me/guards/dismiss", { kind, date });
  },
  /** `days` (7 | 14 | 30 | 90): a period ending today; omitted = the fixed last 14 days. */
  teamUnexplained: async (filters?: TeamFilterParams, days?: 7 | 14 | 30 | 90) => (await api.get<TeamUnexplained>("/attendance/team/unexplained", { params: { ...filters, ...(days ? { days } : {}) } })).data,
  myHolidays: async (from: string, to: string) => (await api.get<MyHolidays>("/attendance/me/holidays", { params: { from, to } })).data,
  /** 7.0.0: take an optional holiday (409 OPTIONAL_HOLIDAY_LIMIT at the calendar's yearly cap). */
  optInHoliday: async (holidayId: string) => (await api.put<{ holidayId: string; optedIn: boolean }>(`/attendance/me/optional-holidays/${holidayId}`)).data,
  optOutHoliday: async (holidayId: string) => (await api.delete<{ holidayId: string; optedIn: boolean }>(`/attendance/me/optional-holidays/${holidayId}`)).data
};

export interface MyHolidays {
  calendar: { id: string; name: string } | null;
  from: string;
  to: string;
  holidays: Array<{ id: string; date: string; name: string; isOptional: boolean; optedIn?: boolean }>;
  /** 7.0.0: the calendar's yearly cap on optional holidays (null = no limit) and how many this person took per year. */
  maxOptionalPerYear?: number | null;
  optionalTakenByYear?: Record<string, number>;
}

/* ------------------------------------------------------------------ *
 * Sources & integrations (V17 A3) — /api/attendance/admin/integrations
 * ------------------------------------------------------------------ */

export type AttendanceSourceKind = "WEBHOOK" | "API" | "CSV";
export type AttendanceMatchField = "EMAIL" | "EMPLOYEE_CODE" | "EXTERNAL_ID";
export type AttendanceEventStatus = "ACCEPTED" | "DUPLICATE" | "SUPERSEDED" | "UNMATCHED" | "REJECTED";

export interface AttendanceSourceRow {
  id: string;
  name: string;
  kind: AttendanceSourceKind;
  matchField: AttendanceMatchField;
  priority: number;
  enabled: boolean;
  lastEventAt: string | null;
  createdAt: string;
  hasSecret: boolean;
  /** Relative; prefix with the API origin. Null for non-webhook sources. */
  webhookPath: string | null;
}

export interface AttendanceEventRow {
  id: string;
  source: string;
  status: AttendanceEventStatus;
  reason: string | null;
  externalRef: string | null;
  identifier: string | null;
  workDate: string | null;
  punchInAt: string | null;
  punchOutAt: string | null;
  isTest: boolean;
  createdAt: string;
  rawPayload: unknown;
  sourceRef: { id: string; name: string } | null;
  person: { id: string; name: string; email: string } | null;
}

export interface CsvPreviewRow {
  line: number;
  identifier: string;
  date: string;
  punchIn: string;
  punchOut: string | null;
  errors: string[];
  person: { id: string; name: string } | null;
}

export interface CsvPreview {
  headerErrors: string[];
  total: number;
  valid: number;
  rows: CsvPreviewRow[];
}

export type CsvCommitSummary = { total: number; skipped: number } & Record<AttendanceEventStatus, number>;

const INT = "/attendance/admin/integrations";

export const attendanceIntegrationsApi = {
  listSources: async () => (await api.get<AttendanceSourceRow[]>(`${INT}/sources`)).data,
  createSource: async (payload: { name: string; kind: AttendanceSourceKind; matchField: AttendanceMatchField; priority?: number; enabled?: boolean }) =>
    (await api.post<AttendanceSourceRow & { secret: string | null }>(`${INT}/sources`, payload)).data,
  updateSource: async (id: string, payload: Partial<Pick<AttendanceSourceRow, "name" | "matchField" | "priority" | "enabled">>) =>
    (await api.patch<AttendanceSourceRow>(`${INT}/sources/${id}`, payload)).data,
  deleteSource: async (id: string) => api.delete(`${INT}/sources/${id}`),
  rotateSecret: async (id: string) => (await api.post<{ secret: string }>(`${INT}/sources/${id}/rotate-secret`)).data,
  sendTestEvent: async (id: string) => (await api.post<{ results: Array<{ status: string; eventId: string | null }> }>(`${INT}/sources/${id}/test`)).data,
  listEvents: async (params: { status?: AttendanceEventStatus; sourceId?: string; cursor?: string }) =>
    (await api.get<{ events: AttendanceEventRow[]; nextCursor: string | null }>(`${INT}/events`, { params })).data,
  replayEvent: async (id: string) => (await api.post<{ status: AttendanceEventStatus; reason: string | null }>(`${INT}/events/${id}/replay`)).data,
  previewCsv: async (payload: { csv: string; matchField: AttendanceMatchField; sourceId?: string | null }) =>
    (await api.post<CsvPreview>(`${INT}/import/preview`, payload)).data,
  commitCsv: async (payload: { csv: string; matchField: AttendanceMatchField; sourceId?: string | null }) =>
    (await api.post<CsvCommitSummary>(`${INT}/import/commit`, payload)).data
};

/* ------------------------------------------------------------------ *
 * Team Activity + my history (V17 A5) — /api/attendance/team, /me/history
 * ------------------------------------------------------------------ */

export type TeamDayStatus = "WEEKEND" | "HOLIDAY" | "LEAVE" | "PRESENT" | "ABSENT" | "PENDING";
export type PunchSourceKind = "WEB" | "API" | "WEBHOOK" | "MCP" | "CSV";

export interface TeamDayRow {
  user: { id: string; name: string; email: string; avatarUrl: string | null; title: string } & Partial<OrgFacts>;
  status: TeamDayStatus;
  holidayName: string | null;
  /** Approved leave on the day: the type code and the portion taken. No reason, ever. */
  leave?: { type: string; half: "FULL" | "FIRST_HALF" | "SECOND_HALF" } | null;
  /** Never a coordinate: `location` is a coarse label decided server-side. */
  punch: {
    punchInAt: string;
    punchOutAt?: string | null;
    /** 7.x: the punch-out was closed automatically at the shift end. */
    autoClosed?: boolean;
    source: PunchSourceKind;
    sourceLabel: string;
    location: "Location shared" | "Network only" | "Not captured";
    face: "PASSED" | "FLAGGED" | "NONE";
  } | null;
  timesheet: { state: "SUBMITTED" | "DRAFT" | "NONE"; hours: number };
  missedReason: { code: string; note: string | null } | null;
  reminderSent: boolean;
  /** Punched in on a day of full approved leave (the status stays LEAVE). */
  punchedOnLeave?: boolean;
  /** While lateness is on: late against the person's own window (shift start + grace). */
  late?: boolean;
  /** While worked hours are on. */
  work?: WorkDay;
}

export interface TeamDayResponse {
  date: string;
  summary: Record<TeamDayStatus, number>;
  /** Late over everyone in scope (server-side); null when lateness is off. */
  late?: number | null;
  /** 7.x: punch-outs closed automatically on this day, over everyone in scope. */
  autoClosed?: number;
  total: number;
  page: number;
  pageSize: number;
  /** Group subtotals over every filtered person (null without a group-by). */
  groups?: TeamGroupTotal[] | null;
  rows: TeamDayRow[];
}

export type TimelineKind =
  | "LOGIN"
  | "PUNCH_IN"
  | "TIMESHEET_CREATED"
  | "TIMESHEET_SUBMITTED"
  | "TIMESHEET_UPDATED"
  | "MISSED_REASON"
  | "REMINDER_EMAIL"
  | "LEAVE";

export interface TimelineEvent {
  kind: TimelineKind;
  at: string;
  label: string;
  detail: string | null;
}

export interface MyHistoryDay {
  date: string;
  status: TeamDayStatus;
  holidayName: string | null;
  punchInAt: string | null;
  punchOutAt: string | null;
  /** 7.x: the punch-out was closed automatically at the shift end. */
  autoClosed?: boolean;
  sourceLabel: string | null;
  face: "PASSED" | "FLAGGED" | "NONE" | null;
  /** 7.0.0: the matched work site, never a coordinate. */
  siteLabel?: string | null;
  isWorkingDay: boolean;
  /** Approved leave on the day: the type code and the portion taken. */
  leave: { type: string; half: "FULL" | "FIRST_HALF" | "SECOND_HALF" } | null;
  /** Timesheet hours logged that day, null when none. */
  hours: number | null;
  reasonCode: string | null;
  /** A super admin revoked this day's punch: who, when and why. The day counts as not punched. */
  revoked?: { at: string; byName: string; reason: string } | null;
  /** While lateness is on: late against that day's window (shift start + grace). */
  late?: boolean;
  /** While worked hours are on. */
  work?: WorkDay;
}

export interface MyHistoryResponse {
  from: string;
  to: string;
  days: MyHistoryDay[];
  /** Only while worked hours are on. */
  workHours?: { rules: { overtimeAfterMinutes: number; shortAfterMinutes: number; dayOffAsOvertime: boolean }; totals: WorkTotals; weeks: WorkWeek[] };
}

export interface TeamDayParams extends TeamFilterParams, TeamListParams {
  date?: string;
  search?: string;
  status?: TeamDayStatus;
  source?: PunchSourceKind;
  /** The Late tile, decided by the server. */
  late?: 1;
  page?: number;
  pageSize?: number;
}

/* ----------------------------- Team → Map ----------------------------- */

export type PunchMapStatus = "INSIDE" | "NEAR" | "OUTSIDE" | "NO_LOCATION" | "NO_SITE";

export interface PunchMapSite {
  id: string;
  name: string;
  latitude: number;
  longitude: number;
  radiusM: number;
}

export interface PunchMapPerson {
  /** `jobTitle`: the person's designation, display-only; null when unset. */
  user: { id: string; name: string; avatarUrl: string | null; jobTitle?: string | null };
  punch: { punchInAt: string; source: PunchSourceKind | "REGULARIZATION" | "KIOSK"; sourceLabel: string } | null;
  status: PunchMapStatus;
  site: { id: string; name: string } | null;
  /** Metres from the reference site's centre, rounded to 5 m. */
  distanceM: number | null;
  outsideByM: number | null;
  accuracyM: number | null;
  homeSite: { id: string; name: string; distanceM: number | null } | null;
  /** Super admins only. Everyone else gets distance without direction. */
  position?: { lat: number; lng: number };
}

export interface TeamMapResponse {
  date: string;
  /** Whether this viewer receives coordinates (super admin). */
  coordinates: boolean;
  sites: PunchMapSite[];
  summary: Record<PunchMapStatus, number>;
  /** Set only when the street map is switched on AND this viewer receives coordinates. */
  streetMap: { tileUrl: string; attribution: string } | null;
  people: PunchMapPerson[];
}

export interface TeamMapParams extends TeamFilterParams {
  date?: string;
  search?: string;
  source?: PunchSourceKind;
  userId?: string;
}

export const attendanceTeamApi = {
  teamMap: async (params: TeamMapParams) => (await api.get<TeamMapResponse>("/attendance/team/map", { params })).data,
  teamDay: async (params: TeamDayParams) => (await api.get<TeamDayResponse>("/attendance/team/today", { params })).data,
  filterOptions: async () => (await api.get<TeamFilterOptions>("/attendance/team/filter-options")).data,
  timeline: async (userId: string, from: string, to: string) =>
    (
      await api.get<{ user: { id: string; name: string; timezone: string | null }; events: TimelineEvent[] }>(
        `/attendance/team/${encodeURIComponent(userId)}/timeline`,
        { params: { from, to } }
      )
    ).data,
  /** SUPER_ADMIN only: revoke a person's punch for one day (kept, voided), with a reason. */
  revokeDay: async (userId: string, workDate: string, reason: string) =>
    (await api.post<{ id: string; workDate: string; correctionsCancelled: number }>(`/attendance/team/${encodeURIComponent(userId)}/revoke`, { workDate, reason })).data,
  myHistory: async (from: string, to: string) =>
    (await api.get<MyHistoryResponse>("/attendance/me/history", { params: { from, to } })).data
};

/* ----------------------------- Analytics (V17 A6) ----------------------------- */

export type AnalyticsAudience = "me" | "team" | "org";

export interface AnalyticsRangeOut {
  from: string;
  to: string;
  days: number;
  workingDays: number;
}

export interface SelfSummary {
  statusCounts: Record<TeamDayStatus, number>;
  presenceRate: number | null;
  onTimeRate: number | null;
  medianPunchMinute: number | null;
  driftMinutesPerWeek: number | null;
  punchTrend: Array<{ date: string; minute: number }>;
  hours: { logged: number; expected: number };
  missedReasons: Record<string, number>;
  sources: Partial<Record<PunchSourceKind, number>>;
  absencesByWeekday: number[];
  presentNoTimesheetDays: number;
  closedPresentDays: number;
}

export interface GroupSummary {
  people: number;
  suppressed: boolean;
  aggregates: {
    presenceRate: number | null;
    absenceRate: number | null;
    punchHistogram: Array<{ bucket: string; count: number }>;
    presentNoTimesheet: { days: number; rate: number | null };
    missedReasons: Record<string, number>;
    absencesByWeekday: number[];
  } | null;
}

export interface UpcomingHoliday {
  date: string;
  name: string;
}

export interface Lateness {
  enabled: boolean;
  expectedStartMinute: number;
}

/** 7.0.0: present only while overtime is on. Group figures are suppressed below minGroupSize. */
export type OvertimeAnalytics =
  | { audience: "me"; basis: "APPROVED" | "COMPUTED"; hours: number }
  | { audience: "team" | "org"; basis: "APPROVED" | "COMPUTED"; people: number; suppressed: boolean; totalHours: number | null; averagePerPerson: number | null; peopleWithOvertime: number | null };

export interface MyAnalytics {
  overtime?: OvertimeAnalytics;
  audience: "me";
  range: AnalyticsRangeOut;
  lateness: Lateness;
  summary: SelfSummary;
  upcomingHolidays: UpcomingHoliday[];
  leave?: LeaveAnalyticsOut | null;
}

export interface LeaveAnalyticsOut {
  audience: AnalyticsAudience;
  utilisation: Array<{ code: string; name: string; days: number; people: number }> | null;
  upcoming: { requests: number; people: number; entries: Array<{ name?: string; typeCode: string; startDate: string; endDate: string; status: string }> | null };
  coverage: Array<{ weekStart: string; peopleOff: number; teamSize: number; share: number; atRisk: boolean }> | null;
  expiring: Array<{ typeCode: string; days: number; yearEnd: string }> | null;
}

export interface AnalyticsPersonRow {
  userId: string;
  name: string;
  presenceRate: number | null;
  medianPunchMinute: number | null;
  driftMinutesPerWeek: number | null;
  drifting: boolean;
  absentDays: number;
}

/** Team → Insights overview (attendance-team-overview.service.ts). Pooled figures are null below minGroupSize. */
export interface TeamOverviewTotals {
  people: number;
  presentDays: number;
  absentDays: number;
  leaveDays: number;
  lateDays: number | null;
  presenceRate: number | null;
  onTimeRate: number | null;
  averagePunchMinute: number | null;
  /** Only while worked hours are on. */
  work?: WorkFigures;
}

export interface TeamDailyBar {
  date: string;
  weekday: number;
  kind: "WORKING" | "WEEKEND" | "HOLIDAY";
  present: number;
  late: number;
  leave: number;
  /** Everyone absent: always absentExplained + unexplained. */
  absent: number;
  /** Absent with a reason, a correction or a pending leave request on file. */
  absentExplained: number;
  /** Absent and nothing explains it. */
  unexplained: number;
  pending: number;
}

export interface TeamPersonOverview {
  userId: string;
  avatarUrl: string | null;
  designation: string | null;
  department: string | null;
  managerId: string | null;
  siteId: string | null;
  lateDays: number | null;
  leaveDays: number;
  /** Only while worked hours are on. */
  work?: WorkFigures;
}

export interface TeamBreakdownRow {
  filterValue: string;
  label: string;
  people: number;
  suppressed: boolean;
  presenceRate: number | null;
  lateDays: number | null;
  absentDays: number | null;
  leaveDays: number | null;
  /** Only while worked hours are on; null when the group is suppressed. */
  overtimeHours?: number | null;
  shortDays?: number | null;
}

export type TeamBreakdownDimension = "department" | "manager" | "site";

export interface TeamOverview {
  totals: TeamOverviewTotals | null;
  daily: TeamDailyBar[] | null;
  people: TeamPersonOverview[];
  breakdown: Record<TeamBreakdownDimension, TeamBreakdownRow[]>;
}

export interface TeamAnalytics {
  overtime?: OvertimeAnalytics;
  audience: "team";
  range: AnalyticsRangeOut;
  minGroupSize: number;
  lateness: Lateness;
  group: GroupSummary;
  people: AnalyticsPersonRow[];
  overview: TeamOverview;
  upcomingHolidays: UpcomingHoliday[];
  /** 7.x: open late-mark proposals (waiting, or confirmed and flagged) per person in scope. Absent while the rule is off. */
  lateMarks?: { byUser: Record<string, number>; total: number };
}

export interface SourceHealth {
  id: string;
  name: string;
  kind: PunchSourceKind;
  enabled: boolean;
  counts: Record<string, number>;
  lastEventAt: string | null;
  silentWorkingDays: number | null;
}

export interface OrgAnalytics {
  overtime?: OvertimeAnalytics;
  audience: "org";
  range: AnalyticsRangeOut;
  minGroupSize: number;
  lateness: Lateness;
  overall: GroupSummary;
  /** Daily presence across everyone; null while the group is below the k-anonymity floor. */
  trend: Array<{ date: string; presenceRate: number | null; absenceRate: number | null; present: number; absent: number }> | null;
  hours: { logged: number; expected: number } | null;
  byManager: Array<GroupSummary & { managerId: string | null; managerName: string }>;
  bySource: Array<{ source: PunchSourceKind; people: number; suppressed: boolean; punches: number | null }>;
  /** 7.0.0: punch-ins per work-site label ("Location label" in the breakdown). */
  bySite?: Array<{ label: string; people: number; suppressed: boolean; punches: number | null }>;
  face: { suppressed: boolean; checks: number | null; passRate: number | null; flagRate: number | null };
  loginHistogram: { suppressed: boolean; hours: number[] | null };
  integrations: SourceHealth[];
  holidays: { dates: number; personDays: number };
  upcomingHolidays: UpcomingHoliday[];
  leave?: LeaveAnalyticsOut | null;
}

export interface AttendanceInsight {
  id: string;
  title: string;
  detail: string;
  severity: "info" | "warn";
  source: "rule" | "ai";
}

export interface InsightsResponse {
  audience: AnalyticsAudience;
  aiStatus: "off" | "fresh" | "cached" | "unavailable";
  insights: AttendanceInsight[];
  /** How many cards this person already dismissed for this audience and range (7.0.0). */
  dismissedCount?: number;
}

const rangeParams = (from: string, to: string, filters?: TeamFilterParams) => ({ params: { from, to, ...filters } });

export const attendanceAnalyticsApi = {
  me: async (from: string, to: string) => (await api.get<MyAnalytics>("/attendance/analytics/me", rangeParams(from, to))).data,
  /** Team analytics, narrowed by the Team filter bar when filters are given. */
  team: async (from: string, to: string, filters?: TeamFilterParams) => (await api.get<TeamAnalytics>("/attendance/analytics/team", rangeParams(from, to, filters))).data,
  org: async (from: string, to: string) => (await api.get<OrgAnalytics>("/attendance/analytics/org", rangeParams(from, to))).data,
  insights: async (audience: AnalyticsAudience, from: string, to: string, filters?: TeamFilterParams) =>
    (await api.get<InsightsResponse>(`/attendance/analytics/${audience}/insights`, rangeParams(from, to, audience === "team" ? filters : undefined))).data,
  dismissInsight: async (audience: AnalyticsAudience, insightId: string, from: string, to: string) => {
    await api.post(`/attendance/analytics/${audience}/insights/${encodeURIComponent(insightId)}/dismiss`, null, rangeParams(from, to));
  }
};

/* ------------------------------ 7.6 HR policies ------------------------------ */

export interface HrStatus {
  /** The caller is tagged Employee. Absent from an older server: then they are. */
  employee?: boolean;
  wfhEnabled: boolean;
  probationEnabled: boolean;
  exitEncashmentEnabled: boolean;
  hrPoliciesEntitled: boolean;
}

export type TransferDataset = "policy" | "holidays" | "leave-balances" | "leave-records" | "wfh" | "optional-holidays" | "attendance";

export interface TransferRow {
  line: number;
  subject: string;
  action: "CREATE" | "UPDATE" | "ADJUST" | "UNCHANGED" | "SKIP";
  detail: string;
  errors: string[];
}

export interface TransferResult {
  dataset: TransferDataset;
  dryRun: boolean;
  rows: TransferRow[];
  counts: { total: number; applied: number; unchanged: number; skipped: number; errors: number };
  notes: string[];
}

export const hrPolicyApi = {
  status: async () => (await api.get<HrStatus>("/attendance/hr/status")).data
};

/** Super admin only. Downloads go through the authenticated client as a blob (an <a href> carries no auth). */
export const dataTransferApi = {
  exportDataset: async (dataset: TransferDataset, range?: { from?: string; to?: string }) => {
    const res = await api.get(`/attendance/transfer/${dataset}/export`, { params: { ...(range?.from ? { from: range.from } : {}), ...(range?.to ? { to: range.to } : {}) }, responseType: "blob" });
    return res.data as Blob;
  },
  preview: async (dataset: TransferDataset, content: string) => (await api.post<TransferResult>(`/attendance/transfer/${dataset}/preview`, { content })).data,
  apply: async (dataset: TransferDataset, content: string) => (await api.post<TransferResult>(`/attendance/transfer/${dataset}/apply`, { content })).data,
  /** AI draft of the policy from a document. Writes nothing. The AI call can take a minute or more. */
  aiDraft: async (file: File, mode: "quick" | "careful", signal?: AbortSignal) => {
    const form = new FormData();
    form.append("mode", mode);
    form.append("file", file);
    return (await api.post<PolicyAiDraftResponse>("/attendance/transfer/policy/ai-draft", onlyReads(form), { headers: { "Content-Type": "multipart/form-data" }, timeout: 300_000, signal })).data;
  }
};
