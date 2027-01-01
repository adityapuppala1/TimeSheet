/**
 * The Attendance & Leave settings tab's brains (V17 UI v2), as pure functions: the presets, the diff
 * between saved and staged values, the plain-language summary, and which staged changes touch the
 * whole workspace (and so need a confirm that names how many people). No React in here, so each rule
 * is unit-tested (tests/unit/attendance-settings-model.test.ts).
 */
import type { AttendanceSettings } from "../services/attendance-api";

export type PresetId = "OFFICE" | "HYBRID" | "REMOTE" | "CUSTOM";

/** The keys a preset may stage. It never touches the master switch, AI, privacy or priorities. */
export type PresetValues = Pick<
  AttendanceSettings,
  "punchInMode" | "locationMode" | "punchInFaceRequired" | "punchInReminderEnabled" | "punchInReminderHour" | "missedDayReasonEnabled" | "latenessEnabled"
>;

export const PRESETS: ReadonlyArray<{ id: PresetId; label: string; blurb: string; values: Partial<PresetValues> | null }> = [
  {
    id: "OFFICE",
    label: "Office",
    blurb: "Everyone punches in on arrival, location confirmed.",
    values: { punchInMode: "MANDATORY", locationMode: "OPTIONAL", punchInFaceRequired: false, punchInReminderEnabled: true, punchInReminderHour: 10, missedDayReasonEnabled: true }
  },
  {
    id: "HYBRID",
    label: "Hybrid",
    blurb: "A friendly prompt that can be dismissed; location optional.",
    values: { punchInMode: "OPTIONAL", locationMode: "OPTIONAL", punchInFaceRequired: false, punchInReminderEnabled: true, punchInReminderHour: 11, missedDayReasonEnabled: true }
  },
  {
    id: "REMOTE",
    label: "Remote / Field",
    blurb: "Optional punch-in, no location, no reminder nagging.",
    values: { punchInMode: "OPTIONAL", locationMode: "OFF", punchInFaceRequired: false, punchInReminderEnabled: false, missedDayReasonEnabled: false }
  },
  { id: "CUSTOM", label: "Custom", blurb: "Set each option yourself.", values: null }
];

export type SettingsDraft = Partial<AttendanceSettings>;

/** The values a preset would change from `current` (keys already equal are left out). */
export function stagePreset(current: AttendanceSettings, id: PresetId): SettingsDraft {
  const preset = PRESETS.find((p) => p.id === id);
  if (!preset?.values) return {};
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(preset.values)) {
    if ((current as unknown as Record<string, unknown>)[key] !== value) out[key] = value;
  }
  return out as SettingsDraft;
}

/** Which preset the effective values equal, or CUSTOM. */
export function matchPreset(values: AttendanceSettings): PresetId {
  for (const preset of PRESETS) {
    if (!preset.values) continue;
    if (Object.entries(preset.values).every(([k, v]) => (values as unknown as Record<string, unknown>)[k] === v)) return preset.id;
  }
  return "CUSTOM";
}

const PUNCH_LABEL = { OFF: "off", OPTIONAL: "optional", MANDATORY: "mandatory" } as const;
const LOCATION_LABEL = { OFF: "off", OPTIONAL: "optional", REQUIRED: "required" } as const;
const SITE_RULE_LABEL = { OFF: "label only", BLOCK: "block outside sites", ALLOW_FLAGGED: "allow and flag" } as const;

export const FIELD_LABELS: Partial<Record<keyof AttendanceSettings, string>> = {
  attendanceEnabled: "Attendance",
  punchInMode: "Punch-in prompt",
  locationMode: "Location",
  punchInFaceRequired: "Face check",
  faceFailureRule: "When the face check fails",
  punchInReminderEnabled: "Reminder",
  punchInReminderHour: "Reminder time",
  missedDayReasonEnabled: "Missed-day reasons",
  unexplainedDayNudgeEnabled: "Unexplained-day card",
  unexplainedDayNudgeNotifyEnabled: "Unexplained-day 9 AM notification",
  unexplainedDayDigestEnabled: "Managers' weekly digest",
  aiInsightsSelf: "AI insights for each person",
  aiInsightsManager: "AI insights for managers",
  aiInsightsOrg: "AI insights for the organisation",
  minGroupSize: "Smallest group size",
  aiInsightsFrequency: "AI refresh",
  latenessEnabled: "Expected start time",
  expectedStartMinute: "Expected start",
  locationConsentText: "Location consent text",
  locationRetentionDays: "Evidence retention",
  regularizationEnabled: "Attendance corrections",
  regularizationMaxDaysBack: "Corrections: days back",
  regularizationMonthlyCap: "Corrections per month",
  requireSite: "Work site rule",
  streetMapEnabled: "Street map",
  streetMapTileUrl: "Street map tile URL",
  streetMapAttribution: "Street map attribution",
  kioskEnabled: "Kiosk punch-in",
  celebrationsEnabled: "Birthdays and anniversaries",
  ownDayWelcomeEnabled: "Own-day welcome on the phone Home",
  holidayWelcomeEnabled: "Holiday welcome on the phone Home",
  overtimeEnabled: "Overtime",
  overtimeDailyThresholdHours: "Overtime: daily threshold",
  overtimeWeeklyThresholdHours: "Overtime: weekly threshold",
  overtimeRequireApproval: "Overtime approval",
  punchOutReminderEnabled: "Punch-out reminder",
  punchOutReminderAfterMinutes: "Punch-out reminder: after shift end",
  autoPunchOutEnabled: "Automatic punch-out",
  autoPunchOutAfterMinutes: "Automatic punch-out: after shift end",
  workHoursEnabled: "Worked hours from punches",
  workHoursOvertimeAfterMinutes: "Worked hours: overtime after",
  workHoursShortAfterMinutes: "Worked hours: short after",
  workHoursDayOffAsOvertime: "Worked hours: day-off work counts as overtime",
  lateMarkEnabled: "Late marks",
  lateMarkThreshold: "Late marks: late punch-ins per proposal",
  lateMarkDeductionDays: "Late marks: days proposed",
  lateMarkRepeat: "Late marks: repeat within the month",
  lateMarkLeaveTypeId: "Late marks: leave type",
  payrollAbsentIsUnpaid: "Payroll: absent days are unpaid",
  payrollLockEnabled: "Payroll month lock",
  bradfordEnabled: "Absence score (Bradford factor)",
  bradfordCountUnapproved: "Absence score: count unapproved absences",
  bradfordVisibleToEmployee: "Absence score: people see their own",
  bradfordReviewThreshold: "Absence score: first band from",
  bradfordConcernThreshold: "Absence score: second band from",
  bradfordSeriousThreshold: "Absence score: third band from",
  bradfordReviewLabel: "Absence score: first band name",
  bradfordConcernLabel: "Absence score: second band name",
  bradfordSeriousLabel: "Absence score: third band name",
  absencePatternEnabled: "Absence pattern",
  absencePatternWindowDays: "Absence pattern: look back",
  absencePatternSharePercent: "Absence pattern: share around weekends/holidays",
  absencePatternMinDays: "Absence pattern: at least",
  coverageWarningEnabled: "Coverage warning",
  coverageThresholdPercent: "Coverage warning: share of the group off",
  coverageThresholdPeople: "Coverage warning: people off",
  coverageGroupBy: "Coverage warning: group by",
  coverageMinGroupSize: "Coverage warning: smallest group",
  aiAttendanceSummaryEnabled: "Weekly team summary",
  attendanceAnomalyAlertsEnabled: "Anomaly alerts",
  anomalyLocationKm: "Anomaly alerts: distance from usual location",
  anomalyPunchShiftMinutes: "Anomaly alerts: punch-in time change",
  rosterEnabled: "Weekly roster",
  rosterSwapsEnabled: "Shift swaps",
  wfhEnabled: "Work from home",
  wfhDaysPerQuarter: "Work from home: days a quarter",
  wfhWorkModes: "Work from home: eligible work modes",
  wfhRequiresApproval: "Work from home: needs approval",
  wfhOverQuotaRule: "Work from home: over the quota",
  probationEnabled: "Probation",
  probationMonths: "Probation: length",
  probationReminderDays: "Probation: reminder before the end",
  exitEncashmentMaxDays: "Exit encashment",
  apiPriority: "Priority: public API",
  webPriority: "Priority: web punch-in",
  mcpPriority: "Priority: AI assistant (MCP)",
  csvPriority: "Priority: CSV import"
};

/** The server's bounds for the HR policies (api attendance-settings.service.ts). */
export const WFH_DAYS_PER_QUARTER = { min: 0, max: 66 } as const;
export const PROBATION_MONTHS = { min: 1, max: 24 } as const;
export const PROBATION_REMINDER_DAYS = { min: 0, max: 90 } as const;
export const EXIT_ENCASHMENT_DAYS = { min: 0.5, max: 365 } as const;
export const WORK_MODE_LABEL = { OFFICE: "Office", REMOTE: "Remote", HYBRID: "Hybrid" } as const;

/** Two setting values are the same: arrays by content, and a decimal that arrives as text ("30") equals 30. */
export function sameSetting(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((v, i) => v === b[i]);
  if (a != null && b != null && typeof a !== typeof b && (typeof a === "number" || typeof b === "number")) return Number(a) === Number(b);
  return false;
}

/** The server's bounds (api attendance-settings.service.ts), so the form refuses what the API would. */
export const PUNCH_OUT_REMINDER_MINUTES = { min: 0, max: 720 } as const;
export const AUTO_PUNCH_OUT_MINUTES = { min: 30, max: 1440 } as const;
export const WORK_HOURS_THRESHOLD_MINUTES = { min: 0, max: 240 } as const;
export const LATE_MARK_THRESHOLD = { min: 2, max: 10 } as const;
export const LATE_MARK_DEDUCTION_DAYS = [0.5, 1] as const;
export const BRADFORD_THRESHOLD = { min: 1, max: 100000 } as const;
export const ABSENCE_PATTERN_WINDOW_DAYS = { min: 14, max: 365 } as const;
export const ABSENCE_PATTERN_SHARE = { min: 1, max: 100 } as const;
export const ABSENCE_PATTERN_MIN_DAYS = { min: 2, max: 30 } as const;
export const COVERAGE_PERCENT = { min: 1, max: 99 } as const;
export const COVERAGE_PEOPLE = { min: 1, max: 1000 } as const;
export const ANOMALY_LOCATION_KM = { min: 1, max: 500 } as const;
export const ANOMALY_PUNCH_SHIFT_MINUTES = { min: 15, max: 480 } as const;
export const COVERAGE_MIN_GROUP = { min: 2, max: 100 } as const;
export const COVERAGE_GROUP_LABEL: Record<string, string> = { DEPARTMENT: "department", MANAGER: "manager's team" };

/**
 * The same cross-field rules the server applies on save (absenceSettingsProblem): the band thresholds
 * must rise, and a coverage warning needs at least one threshold.
 */
export function absenceSettingsProblem(
  s: Pick<
    AttendanceSettings,
    | "bradfordReviewThreshold"
    | "bradfordConcernThreshold"
    | "bradfordSeriousThreshold"
    | "bradfordReviewLabel"
    | "bradfordConcernLabel"
    | "bradfordSeriousLabel"
    | "coverageWarningEnabled"
    | "coverageThresholdPercent"
    | "coverageThresholdPeople"
  >
): string | null {
  const r = Number(s.bradfordReviewThreshold);
  const c = Number(s.bradfordConcernThreshold);
  const x = Number(s.bradfordSeriousThreshold);
  if (!(r < c && c < x)) return "The three absence-score thresholds must rise: the first below the second, the second below the third.";
  const labels = [s.bradfordReviewLabel, s.bradfordConcernLabel, s.bradfordSeriousLabel].map((l) => String(l ?? "").trim());
  if (labels.some((l) => l === "")) return "Each absence-score band needs a name.";
  if (labels.some((l) => /[<>]/.test(l))) return "Band names are plain text: no < or >.";
  if (s.coverageWarningEnabled && s.coverageThresholdPercent == null && s.coverageThresholdPeople == null) {
    return "The coverage warning needs a share of the group, a number of people, or both.";
  }
  return null;
}

const MINUTE_KEYS: ReadonlySet<keyof AttendanceSettings> = new Set([
  "punchOutReminderAfterMinutes",
  "autoPunchOutAfterMinutes",
  "workHoursOvertimeAfterMinutes",
  "workHoursShortAfterMinutes"
]);

/** "30 min", "4 h", "4 h 30 min". */
export function minutesText(minutes: number): string {
  const m = Math.max(0, Math.round(minutes));
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  return m % 60 === 0 ? `${h} h` : `${h} h ${m % 60} min`;
}

/**
 * The same cross-field rule the server applies on save (punchOutSettingsProblem): with both on, the
 * automatic punch-out must come after the reminder, or the reminder would never be sent.
 */
export function punchOutSettingsProblem(s: Pick<AttendanceSettings, "punchOutReminderEnabled" | "punchOutReminderAfterMinutes" | "autoPunchOutEnabled" | "autoPunchOutAfterMinutes">): string | null {
  if (!s.punchOutReminderEnabled || !s.autoPunchOutEnabled) return null;
  if (Number(s.autoPunchOutAfterMinutes) <= Number(s.punchOutReminderAfterMinutes)) {
    return "The automatic punch-out must come after the punch-out reminder, or the reminder would never be sent.";
  }
  return null;
}

const ENUM_WORDS: Partial<Record<keyof AttendanceSettings, Record<string, string>>> = { punchInMode: PUNCH_LABEL, locationMode: LOCATION_LABEL, requireSite: SITE_RULE_LABEL };

const clock = (minutes: number) => `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;

/** Nullable text settings whose empty value means a built-in default, named here. */
const DEFAULT_WORDS: Partial<Record<keyof AttendanceSettings, string>> = { streetMapTileUrl: "OpenStreetMap", streetMapAttribution: "OpenStreetMap credit" };

/** Late-mark values in words (the decimal arrives as text, "0.5"). */
const LATE_MARK_WORDS: Partial<Record<keyof AttendanceSettings, (value: unknown) => string>> = {
  lateMarkThreshold: (v) => `${Number(v)} late punch-ins`,
  lateMarkDeductionDays: (v) => `${Number(v)} day`,
  lateMarkLeaveTypeId: (v) => (v ? "a leave type" : "none (unpaid, for payroll)"),
  absencePatternWindowDays: (v) => `${Number(v)} days`,
  absencePatternSharePercent: (v) => `${Number(v)}%`,
  absencePatternMinDays: (v) => `${Number(v)} days`,
  coverageThresholdPercent: (v) => (v == null ? "not used" : `${Number(v)}%`),
  coverageThresholdPeople: (v) => (v == null ? "not used" : `${Number(v)} people`),
  coverageGroupBy: (v) => COVERAGE_GROUP_LABEL[String(v)] ?? String(v),
  coverageMinGroupSize: (v) => `${Number(v)} people`,
  anomalyLocationKm: (v) => `${Number(v)} km`,
  anomalyPunchShiftMinutes: (v) => `${Number(v)} min`
};

/** A value as the person would say it ("mandatory", "11:00", "on"). */
export function valueText(key: keyof AttendanceSettings, value: unknown): string {
  const fallback = DEFAULT_WORDS[key];
  if (fallback !== undefined) return value ? String(value) : fallback;
  if (MINUTE_KEYS.has(key)) return minutesText(Number(value));
  const lateMark = LATE_MARK_WORDS[key];
  if (lateMark) return lateMark(value);
  return baseValueText(key, value);
}

const days = (v: unknown) => `${String(v)} days`;
const hours = (v: unknown) => `${String(v)}h`;
const blockOrFlag = (noun: string) => (v: unknown) => (v === "BLOCK" ? noun : "allow and flag");

/** Value wording for the keys that read better than the raw value. Anything not listed falls through to the plain text. */
const VALUE_TEXT: Partial<Record<keyof AttendanceSettings, (v: unknown) => string>> = {
  punchInReminderHour: (v) => clock(Number(v) * 60),
  expectedStartMinute: (v) => clock(Number(v)),
  locationRetentionDays: days,
  overtimeDailyThresholdHours: hours,
  overtimeWeeklyThresholdHours: hours,
  locationConsentText: (v) => (v ? "custom wording" : "built-in wording"),
  faceFailureRule: blockOrFlag("block the punch"),
  aiInsightsFrequency: (v) => String(v).toLowerCase(),
  wfhWorkModes: (v) => (Array.isArray(v) ? v : []).map((m) => WORK_MODE_LABEL[m as keyof typeof WORK_MODE_LABEL] ?? String(m)).join(", ") || "none",
  wfhOverQuotaRule: blockOrFlag("block the request"),
  wfhDaysPerQuarter: days,
  probationMonths: (v) => `${String(v)} months`,
  probationReminderDays: (v) => (Number(v) === 0 ? "no reminder" : `${String(v)} days before`),
  exitEncashmentMaxDays: (v) => (v == null ? "off" : `up to ${Number(v)} days`)
};

function baseValueText(key: keyof AttendanceSettings, value: unknown): string {
  if (typeof value === "boolean") return value ? "on" : "off";
  const words = ENUM_WORDS[key];
  if (words) return words[String(value)] ?? String(value);
  const format = VALUE_TEXT[key];
  return format ? format(value) : String(value ?? "—");
}

export interface SettingChange {
  key: keyof AttendanceSettings;
  label: string;
  from: string;
  to: string;
}

/** Staged values that actually differ from what is saved, in a stable order, with readable text. */
export function diffSettings(saved: AttendanceSettings, draft: SettingsDraft): SettingChange[] {
  const out: SettingChange[] = [];
  for (const key of Object.keys(draft) as Array<keyof AttendanceSettings>) {
    if (draft[key] === undefined || sameSetting(draft[key], saved[key])) continue;
    out.push({ key, label: FIELD_LABELS[key] ?? String(key), from: valueText(key, saved[key]), to: valueText(key, draft[key]) });
  }
  return out;
}

/** The draft without the keys that were edited back to the saved value. */
export function cleanDraft(saved: AttendanceSettings, draft: SettingsDraft): SettingsDraft {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(draft)) if (!sameSetting(v, (saved as unknown as Record<string, unknown>)[k])) out[k] = v;
  return out as SettingsDraft;
}

/** The payload for PUT /settings: just the changed keys. */
export function changesPayload(saved: AttendanceSettings, draft: SettingsDraft): SettingsDraft {
  return cleanDraft(saved, draft);
}

const attendanceOffText = (hasRoster: boolean | undefined) =>
  hasRoster ? "Switching attendance off hides it for everyone and takes away the published roster days to come." : "Switching attendance off hides it for everyone.";

/** Changes that reach everyone in the workspace, in words, for the confirm dialog. */
export function impactReasons(saved: AttendanceSettings, draft: SettingsDraft): string[] {
  const next = { ...saved, ...draft };
  const out: string[] = [];
  if (!saved.attendanceEnabled && next.attendanceEnabled) out.push("Switching attendance on starts the module for everyone.");
  if (saved.attendanceEnabled && !next.attendanceEnabled) out.push(attendanceOffText(saved.rosterEnabled));
  if (saved.punchInMode !== "MANDATORY" && next.punchInMode === "MANDATORY") out.push("Mandatory punch-in blocks the app until each person punches in.");
  if (saved.locationMode !== "REQUIRED" && next.locationMode === "REQUIRED") out.push("Required location means a punch-in without location access is refused.");
  if (!saved.punchInFaceRequired && next.punchInFaceRequired) out.push("A face check is added to every punch-in.");
  if (!saved.punchInReminderEnabled && next.punchInReminderEnabled) out.push("People who have not punched in start getting a reminder email.");
  if (saved.rosterEnabled && next.rosterEnabled === false) out.push("Switching the roster off removes published days from tomorrow and ends waiting swaps.");
  return out;
}

/** What switching the roster off ends, in numbers. */
export function rosterOffText({ days, swaps }: { days: number; swaps: number }): string {
  return `Now: ${days} published ${days === 1 ? "day" : "days"} from tomorrow, and ${swaps} waiting ${swaps === 1 ? "swap" : "swaps"}.`;
}

function locationClause(mode: AttendanceSettings["locationMode"]): string {
  if (mode === "OFF") return "";
  return mode === "REQUIRED" ? " and must confirm their work location" : " and can confirm their work location";
}

/** The sentence(s) under the preset row: what the current values mean for a person on a normal morning. */
export function settingsSummary(s: AttendanceSettings): string {
  if (!s.attendanceEnabled) return "Attendance is off. Nobody sees a punch-in prompt and nothing is recorded.";
  const parts: string[] = [];
  if (s.punchInMode === "OFF") parts.push("The web punch-in is off; attendance only comes from connected sources.");
  else {
    const must = s.punchInMode === "MANDATORY";
    const loc = locationClause(s.locationMode);
    parts.push(`Employees ${must ? "must" : "are asked to"} punch in when they open TimeSphere${loc}.`);
    parts.push(s.punchInFaceRequired ? "A face check is part of punching in." : "Face check is off.");
  }
  parts.push(s.punchInReminderEnabled ? `Reminder at ${clock(s.punchInReminderHour * 60)}.` : "No reminder email.");
  if (s.latenessEnabled) parts.push(`Punch-ins after ${clock(s.expectedStartMinute)} count as late.`);
  if (s.missedDayReasonEnabled) parts.push("Past days with no time ask for a reason.");
  if (s.autoPunchOutEnabled) parts.push(`A forgotten punch-out closes at the shift end after ${minutesText(s.autoPunchOutAfterMinutes)}.`);
  if (s.workHoursEnabled) {
    parts.push(
      `Worked hours from punches: more than ${minutesText(s.workHoursOvertimeAfterMinutes)} over the expected day is overtime, more than ${minutesText(s.workHoursShortAfterMinutes)} under it is a short day (informational only).`
    );
  }
  return parts.join(" ");
}

/** The settings keys each section holds. Probation, encashment and celebrations are on the People (HR) tab. */
const KEYS_BY_SECTION: Record<string, ReadonlyArray<keyof AttendanceSettings>> = {
  overview: ["attendanceEnabled"],
  roster: ["rosterEnabled", "rosterSwapsEnabled"],
  "punch-in": ["punchInMode", "locationMode", "punchInFaceRequired", "faceFailureRule"],
  reminders: ["punchInReminderEnabled", "punchInReminderHour", "unexplainedDayNudgeEnabled", "unexplainedDayNudgeNotifyEnabled", "unexplainedDayDigestEnabled"],
  reasons: ["missedDayReasonEnabled"],
  analytics: ["aiInsightsSelf", "aiInsightsManager", "aiInsightsOrg", "minGroupSize", "aiInsightsFrequency", "latenessEnabled", "expectedStartMinute"],
  privacy: ["locationConsentText", "locationRetentionDays"],
  corrections: ["regularizationEnabled", "regularizationMaxDaysBack", "regularizationMonthlyCap"],
  sites: ["requireSite", "streetMapEnabled", "streetMapTileUrl", "streetMapAttribution"],
  kiosk: ["kioskEnabled"],
  overtime: ["overtimeEnabled", "overtimeDailyThresholdHours", "overtimeWeeklyThresholdHours", "overtimeRequireApproval", "workHoursEnabled", "workHoursOvertimeAfterMinutes", "workHoursShortAfterMinutes", "workHoursDayOffAsOvertime"],
  "punch-out": ["punchOutReminderEnabled", "punchOutReminderAfterMinutes", "autoPunchOutEnabled", "autoPunchOutAfterMinutes"],
  "late-marks": ["lateMarkEnabled", "lateMarkThreshold", "lateMarkDeductionDays", "lateMarkRepeat", "lateMarkLeaveTypeId"],
  payroll: ["payrollAbsentIsUnpaid", "payrollLockEnabled"],
  absence: [
    "bradfordEnabled", "bradfordCountUnapproved", "bradfordVisibleToEmployee", "bradfordReviewThreshold", "bradfordConcernThreshold", "bradfordSeriousThreshold", "bradfordReviewLabel", "bradfordConcernLabel", "bradfordSeriousLabel",
    "absencePatternEnabled", "absencePatternWindowDays", "absencePatternSharePercent", "absencePatternMinDays", "coverageWarningEnabled", "coverageThresholdPercent", "coverageThresholdPeople", "coverageGroupBy", "coverageMinGroupSize",
    "aiAttendanceSummaryEnabled", "attendanceAnomalyAlertsEnabled", "anomalyLocationKm", "anomalyPunchShiftMinutes"
  ],
  wfh: ["wfhEnabled", "wfhDaysPerQuarter", "wfhWorkModes", "wfhRequiresApproval", "wfhOverQuotaRule"],
  probation: ["probationEnabled", "probationMonths", "probationReminderDays"],
  encashment: ["exitEncashmentMaxDays"],
  celebrations: ["celebrationsEnabled", "ownDayWelcomeEnabled", "holidayWelcomeEnabled"]
};

export function sectionOfSetting(key: keyof AttendanceSettings): string | undefined {
  return Object.keys(KEYS_BY_SECTION).find((section) => KEYS_BY_SECTION[section].includes(key));
}

/** Section ids for the settings board; leave sections are listed only when the plan includes leave. */
export interface NavSection {
  id: string;
  label: string;
  group: "Attendance" | "Leave" | "Workspace";
}

export function settingsSections(leaveEntitled: boolean, includeTransfer = false, roster = false, includeSources = true): NavSection[] {
  const base: NavSection[] = [
    { id: "overview", label: "Overview", group: "Attendance" },
    { id: "punch-in", label: "Punch-in", group: "Attendance" },
    { id: "reminders", label: "Reminders", group: "Attendance" },
    { id: "punch-out", label: "Punch-out", group: "Attendance" },
    { id: "holidays", label: "Working days & holidays", group: "Attendance" },
    { id: "shifts", label: "Shifts", group: "Attendance" },
    ...(roster ? [{ id: "roster", label: "Roster", group: "Attendance" } as NavSection] : []),
    { id: "reasons", label: "Missed-day reasons", group: "Attendance" },
    { id: "corrections", label: "Corrections", group: "Attendance" },
    { id: "sites", label: "Work sites", group: "Attendance" },
    { id: "kiosk", label: "Kiosk / QR punch", group: "Attendance" },
    { id: "overtime", label: "Overtime", group: "Attendance" },
    { id: "late-marks", label: "Late marks", group: "Attendance" },
    { id: "absence", label: "Absence insights", group: "Attendance" },
    { id: "wfh", label: "Work from home", group: "Attendance" },
    { id: "payroll", label: "Payroll", group: "Attendance" }
  ];
  const leave: NavSection[] = [
    { id: "leave-types", label: "Leave types", group: "Leave" },
    { id: "leave-settings", label: "Leave settings", group: "Leave" },
    { id: "leave-balances", label: "Balance adjustments", group: "Leave" }
  ];
  const rest: NavSection[] = [
    // Also a super admin's: a source holds a secret and lets another system write punches.
    ...(includeSources ? [{ id: "sources", label: "Sources & integrations", group: "Workspace" } as NavSection] : []),
    { id: "analytics", label: "Analytics", group: "Workspace" },
    { id: "privacy", label: "Privacy & retention", group: "Workspace" },
    // Super admins only: moving the workspace's HR policy and records between installations.
    ...(includeTransfer ? [{ id: "import-export", label: "Import & export", group: "Workspace" } as NavSection] : [])
  ];
  return [...base, ...(leaveEntitled ? leave : []), ...rest];
}

export interface LeaveSettingsShape {
  leaveEnabled: boolean;
  leaveYearStartMonth: number;
  trustExternalApprovals: boolean;
  leaveApprovalFallback: "ADMINS" | "SUPER_ADMINS";
  leaveLiabilityEnabled: boolean;
  leaveLapseNoticeFirstDays: number;
  leaveLapseNoticeSecondDays: number | null;
}

/** The second lapse reminder offered when it is switched on: 30 days, or one day before the first. Null when the first is 1. */
export function defaultSecondLead(first: number): number | null {
  return first > 1 ? Math.min(30, first - 1) : null;
}

/** Changing the first reminder keeps the second strictly earlier (the API refuses otherwise). */
export function firstLeadPatch(first: number, second: number | null): { leaveLapseNoticeFirstDays: number; leaveLapseNoticeSecondDays?: number | null } {
  if (second == null || second < first) return { leaveLapseNoticeFirstDays: first };
  return { leaveLapseNoticeFirstDays: first, leaveLapseNoticeSecondDays: first > 1 ? first - 1 : null };
}

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

export interface LeaveSettingChange {
  key: keyof LeaveSettingsShape;
  label: string;
  from: string;
  to: string;
}

export const LEAVE_SETTING_LABELS: Readonly<Record<keyof LeaveSettingsShape, string>> = {
  leaveEnabled: "Leave",
  leaveYearStartMonth: "Leave year starts",
  trustExternalApprovals: "Trust external approvals",
  leaveApprovalFallback: "When there is no manager",
  leaveLiabilityEnabled: "Leave liability and lapse forecast",
  leaveLapseNoticeFirstDays: "First lapse reminder",
  leaveLapseNoticeSecondDays: "Second lapse reminder"
};

/** Staged leave-setting changes, as readable lines (the leave settings live behind their own endpoint). */
export function diffLeaveSettings(saved: LeaveSettingsShape, draft: Partial<LeaveSettingsShape>): LeaveSettingChange[] {
  const labels = LEAVE_SETTING_LABELS;
  const text = (k: keyof LeaveSettingsShape, v: unknown) => {
    if (typeof v === "boolean") return v ? "on" : "off";
    if (k === "leaveYearStartMonth") return MONTHS[Number(v) - 1] ?? String(v);
    if (k === "leaveLapseNoticeFirstDays" || k === "leaveLapseNoticeSecondDays") return v == null ? "none" : `${String(v)} days before the year end`;
    return v === "ADMINS" ? "any admin decides" : "super admins decide";
  };
  const out: LeaveSettingChange[] = [];
  for (const key of Object.keys(draft) as Array<keyof LeaveSettingsShape>) {
    if (draft[key] === undefined || draft[key] === saved[key]) continue;
    out.push({ key, label: labels[key], from: text(key, saved[key]), to: text(key, draft[key]) });
  }
  return out;
}
