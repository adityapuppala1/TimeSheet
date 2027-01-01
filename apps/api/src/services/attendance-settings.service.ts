/**
 * Attendance, leave & holidays (V17) — workspace settings and the module gate.
 *
 * Same two-key gate as change management: the workspace toggle (GlobalAttendanceSettings.
 * attendanceEnabled) AND the plan entitlement (PlanTierLimit.attendanceEnabled). The admin
 * settings routes only need the ENTITLEMENT half — an admin has to be able to configure the module
 * before switching it on — so the two are separate functions rather than one with a flag.
 */
import { z } from "zod";
import { prisma } from "../config/prisma.js";
import { requireTenantContext } from "../config/tenant-context.js";
import { AppError } from "../middleware/error.js";
import { isRealDay } from "@timesheet/shared";
import { lazyCreateSettings } from "../utils/lazy-create-settings.js";
import { getPlanningEntitlements, isPlanningCapabilityAllowed } from "./plan-limits.service.js";
import { tileUrlProblem } from "../utils/tile-url.js";

const SETTINGS_ID = "global";

/** Minutes after the shift end before the punch-out reminder: 0 (at the end) to 12 hours. */
export const PUNCH_OUT_REMINDER_MINUTES = { min: 0, max: 720 } as const;
/** Minutes after the shift end before an open day is closed automatically: 30 minutes to 24 hours. */
export const AUTO_PUNCH_OUT_MINUTES = { min: 30, max: 1440 } as const;
/** Worked hours: minutes over / under the expected day before it counts (0 = any difference, up to 4h). */
export const WORK_HOURS_THRESHOLD_MINUTES = { min: 0, max: 240 } as const;
/** Late marks: lates per month before a deduction is proposed. 1 would make every late a deduction. */
export const LATE_MARK_THRESHOLD = { min: 2, max: 10 } as const;
/** Late marks: days one proposal deducts. */
export const LATE_MARK_DEDUCTION_DAYS = [0.5, 1] as const;

/** Bradford thresholds: whole numbers, 1 to 100,000 (a year of daily one-day spells scores ~16 million). */
export const BRADFORD_THRESHOLD = { min: 1, max: 100_000 } as const;
/** Absence pattern window in days: two weeks to a year. */
export const ABSENCE_PATTERN_WINDOW_DAYS = { min: 14, max: 365 } as const;

/** Anomaly alerts: distance from the person's usual punch point before a punch is unusual (km). */
export const ANOMALY_LOCATION_KM = { min: 1, max: 500 } as const;
/** Anomaly alerts: average punch-in shift against the 4-week baseline before it is sudden (minutes). */
export const ANOMALY_PUNCH_SHIFT_MINUTES = { min: 15, max: 480 } as const;
/** 7.6 work from home: days per calendar quarter (a quarter has at most 66 working days). */
export const WFH_DAYS_PER_QUARTER = { min: 0, max: 66 } as const;
/** 7.6 probation length in months. */
export const PROBATION_MONTHS = { min: 1, max: 24 } as const;

/** A band label: short plain text (it is shown in badges and emails). */
const bandLabel = z.string().trim().min(1).max(40).regex(/^[^<>]*$/, "The label is plain text: no < or >.");

/** Upserted on read, like every other Global*Settings singleton. Every field defaults OFF. */
export async function getAttendanceSettings() {
  return lazyCreateSettings(
    () => prisma.globalAttendanceSettings.upsert({ where: { id: SETTINGS_ID }, update: {}, create: { id: SETTINGS_ID } }),
    () => prisma.globalAttendanceSettings.findUnique({ where: { id: SETTINGS_ID } })
  );
}

/** The attendance entitlements, for the settings screen's locked/upgrade states. */
export async function getAttendanceEntitlements() {
  const all = await getPlanningEntitlements(requireTenantContext().orgId);
  return {
    attendanceEnabled: all.attendanceEnabled,
    leaveManagementEnabled: all.leaveManagementEnabled,
    attendanceIntegrationsEnabled: all.attendanceIntegrationsEnabled,
    attendanceAiInsightsEnabled: all.attendanceAiInsightsEnabled,
    hrPoliciesEnabled: all.hrPoliciesEnabled
  };
}

/** Refuses with the commercial message when the plan lacks attendance. Used by every admin write. */
export async function assertAttendanceEntitled(): Promise<void> {
  if (!(await isPlanningCapabilityAllowed(requireTenantContext().orgId, "attendanceEnabled"))) {
    throw new AppError(403, "Attendance & Leave is not included in this plan. Upgrade to Team or Enterprise to use it.");
  }
}

/* ------------------------------------------------------------------ *
 * Validation
 *
 * Every field optional and `.strict()`: a PUT carries only what the admin changed, and an unknown
 * key is a client bug worth a 422 rather than a silently ignored column. No z.coerce anywhere —
 * validate() discards its parse, so the handler sees the raw body; JSON already carries real
 * numbers and booleans, which is what these schemas demand.
 * ------------------------------------------------------------------ */

export const attendanceSettingsBody = z
  .object({
    attendanceEnabled: z.boolean(),
    punchInMode: z.enum(["OFF", "OPTIONAL", "MANDATORY"]),
    locationMode: z.enum(["OFF", "OPTIONAL", "REQUIRED"]),
    punchInFaceRequired: z.boolean(),
    faceFailureRule: z.enum(["BLOCK", "ALLOW_FLAGGED"]),
    punchInReminderHour: z.number().int().min(0).max(23),
    punchInReminderEnabled: z.boolean(),
    missedDayReasonEnabled: z.boolean(),
    // Programme phase 9 D22: the weekly roster. Switching it off takes the published days to come away (settings-save.service.ts).
    rosterEnabled: z.boolean(),
    rosterSwapsEnabled: z.boolean(),
    // Punch/leave guards: the next-day nudge (person) and the weekly in-app digest (managers). ON by default.
    unexplainedDayNudgeEnabled: z.boolean(),
    // The 9 AM notification copy of that nudge (bell + email). OFF by default.
    unexplainedDayNudgeNotifyEnabled: z.boolean(),
    unexplainedDayDigestEnabled: z.boolean(),
    aiInsightsSelf: z.boolean(),
    aiInsightsManager: z.boolean(),
    aiInsightsOrg: z.boolean(),
    // Below 3 an "average" identifies a person; 3 is the floor, not a recommendation.
    minGroupSize: z.number().int().min(3).max(100),
    // V17 A6: how long an AI suggestion set is reused, and the opt-in lateness measure.
    aiInsightsFrequency: z.enum(["DAILY", "WEEKLY"]),
    latenessEnabled: z.boolean(),
    // Minutes after local midnight; 5:00-14:00 covers every sane office start.
    expectedStartMinute: z.number().int().min(300).max(840),
    locationConsentText: z.string().trim().max(2000).nullable(),
    locationRetentionDays: z.number().int().min(1).max(3650),
    // A3 conflict priorities for sourceless punches (attendance-ingest.service.ts#rankOf).
    apiPriority: z.number().int().min(-1000).max(5000),
    webPriority: z.number().int().min(-1000).max(5000),
    mcpPriority: z.number().int().min(-1000).max(5000),
    csvPriority: z.number().int().min(-1000).max(5000),
    // 7.0.0 regularisation (attendance-regularization.service.ts). OFF by default.
    regularizationEnabled: z.boolean(),
    regularizationMaxDaysBack: z.number().int().min(1).max(60),
    regularizationMonthlyCap: z.number().int().min(1).max(31),
    // 7.0.0 work sites (attendance-site.service.ts). OFF by default.
    requireSite: z.enum(["OFF", "BLOCK", "ALLOW_FLAGGED"]),
    // Punch map: the opt-in street map (attendance-map.service.ts). OFF by default; null = OSM.
    streetMapEnabled: z.boolean(),
    streetMapTileUrl: z
      .string()
      .trim()
      .max(300)
      .nullable()
      .superRefine((v, ctx) => {
        const problem = v ? tileUrlProblem(v) : null;
        if (problem) ctx.addIssue({ code: "custom", message: problem });
      }),
    // Shown as plain text on the map; markup is refused rather than escaped into something odd.
    streetMapAttribution: z.string().trim().max(200).regex(/^[^<>]*$/, "The attribution is plain text: no < or >.").nullable(),
    // 7.0.0 kiosk / QR punch (attendance-kiosk.service.ts). OFF by default.
    kioskEnabled: z.boolean(),
    // 7.0.0 birthday / work-anniversary strip (celebrations.service.ts). OFF by default.
    celebrationsEnabled: z.boolean(),
    // Welcome moments on the phone Home: the own day (also needs celebrationsEnabled) and the holidays. ON by default.
    ownDayWelcomeEnabled: z.boolean(),
    holidayWelcomeEnabled: z.boolean(),
    // 7.0.0 overtime (attendance-overtime.service.ts). OFF by default.
    overtimeEnabled: z.boolean(),
    overtimeDailyThresholdHours: z.number().min(0).max(24),
    overtimeWeeklyThresholdHours: z.number().min(0).max(168),
    overtimeRequireApproval: z.boolean(),
    // 7.x punch-out reminder and auto-close (attendance-punch-out.service.ts). OFF by default.
    punchOutReminderEnabled: z.boolean(),
    punchOutReminderAfterMinutes: z.number().int().min(PUNCH_OUT_REMINDER_MINUTES.min).max(PUNCH_OUT_REMINDER_MINUTES.max),
    autoPunchOutEnabled: z.boolean(),
    autoPunchOutAfterMinutes: z.number().int().min(AUTO_PUNCH_OUT_MINUTES.min).max(AUTO_PUNCH_OUT_MINUTES.max),
    // 7.x worked hours from punches (attendance-work-hours.ts). Informational only; OFF by default.
    workHoursEnabled: z.boolean(),
    workHoursOvertimeAfterMinutes: z.number().int().min(WORK_HOURS_THRESHOLD_MINUTES.min).max(WORK_HOURS_THRESHOLD_MINUTES.max),
    workHoursShortAfterMinutes: z.number().int().min(WORK_HOURS_THRESHOLD_MINUTES.min).max(WORK_HOURS_THRESHOLD_MINUTES.max),
    workHoursDayOffAsOvertime: z.boolean(),
    // 7.x late marks (attendance-late-mark.service.ts). Proposals only, never an automatic deduction. OFF by default.
    lateMarkEnabled: z.boolean(),
    lateMarkThreshold: z.number().int().min(LATE_MARK_THRESHOLD.min).max(LATE_MARK_THRESHOLD.max),
    lateMarkDeductionDays: z.union([z.literal(0.5), z.literal(1)]),
    lateMarkRepeat: z.boolean(),
    // Checked against the leave types on save (the controller): an unknown id is refused, not stored.
    lateMarkLeaveTypeId: z.string().trim().min(1).max(64).nullable(),
    // 7.x payroll (payroll-export.service.ts / payroll-lock.service.ts). Both OFF by default.
    payrollAbsentIsUnpaid: z.boolean(),
    payrollLockEnabled: z.boolean(),
    // 7.x absence insights (absence-score.service.ts, leave-coverage.service.ts). All OFF by default.
    bradfordEnabled: z.boolean(),
    bradfordCountUnapproved: z.boolean(),
    bradfordVisibleToEmployee: z.boolean(),
    bradfordReviewThreshold: z.number().int().min(BRADFORD_THRESHOLD.min).max(BRADFORD_THRESHOLD.max),
    bradfordConcernThreshold: z.number().int().min(BRADFORD_THRESHOLD.min).max(BRADFORD_THRESHOLD.max),
    bradfordSeriousThreshold: z.number().int().min(BRADFORD_THRESHOLD.min).max(BRADFORD_THRESHOLD.max),
    bradfordReviewLabel: bandLabel,
    bradfordConcernLabel: bandLabel,
    bradfordSeriousLabel: bandLabel,
    absencePatternEnabled: z.boolean(),
    absencePatternWindowDays: z.number().int().min(ABSENCE_PATTERN_WINDOW_DAYS.min).max(ABSENCE_PATTERN_WINDOW_DAYS.max),
    absencePatternSharePercent: z.number().int().min(1).max(100),
    absencePatternMinDays: z.number().int().min(2).max(30),
    coverageWarningEnabled: z.boolean(),
    coverageThresholdPercent: z.number().int().min(1).max(99).nullable(),
    coverageThresholdPeople: z.number().int().min(1).max(1000).nullable(),
    coverageGroupBy: z.enum(["DEPARTMENT", "MANAGER"]),
    coverageMinGroupSize: z.number().int().min(2).max(100),
    // 7.x AI weekly summary (attendance-ai-summary.service.ts) and anomaly alerts
    // (attendance-anomaly.service.ts). Both OFF by default.
    aiAttendanceSummaryEnabled: z.boolean(),
    attendanceAnomalyAlertsEnabled: z.boolean(),
    anomalyLocationKm: z.number().int().min(ANOMALY_LOCATION_KM.min).max(ANOMALY_LOCATION_KM.max),
    anomalyPunchShiftMinutes: z.number().int().min(ANOMALY_PUNCH_SHIFT_MINUTES.min).max(ANOMALY_PUNCH_SHIFT_MINUTES.max),
    // 7.6 HR policies (work-from-home.service.ts, probation.service.ts, exit encashment). Turning
    // any of them on needs the hrPoliciesEnabled plan capability (HR_POLICY_ON, checked in the route).
    wfhEnabled: z.boolean(),
    wfhDaysPerQuarter: z.number().int().min(WFH_DAYS_PER_QUARTER.min).max(WFH_DAYS_PER_QUARTER.max),
    wfhWorkModes: z.array(z.enum(["OFFICE", "REMOTE", "HYBRID"])).min(1).max(3),
    wfhRequiresApproval: z.boolean(),
    wfhOverQuotaRule: z.enum(["BLOCK", "ALLOW_FLAGGED"]),
    probationEnabled: z.boolean(),
    probationMonths: z.number().int().min(PROBATION_MONTHS.min).max(PROBATION_MONTHS.max),
    probationReminderDays: z.number().int().min(0).max(90),
    exitEncashmentMaxDays: z.number().min(0.5).max(365).multipleOf(0.5).nullable()
  })
  .partial()
  .strict();

/** True when this save switches an HR policy on (needs the hrPoliciesEnabled plan capability). */
export function turnsOnHrPolicy(body: { wfhEnabled?: boolean; probationEnabled?: boolean; exitEncashmentMaxDays?: number | null }): boolean {
  return body.wfhEnabled === true || body.probationEnabled === true || (body.exitEncashmentMaxDays != null && body.exitEncashmentMaxDays > 0);
}

export type AttendanceSettingsInput = z.infer<typeof attendanceSettingsBody>;

/**
 * Why the punch-out settings, as they would be after a save, do not make sense together, or null.
 * Cross-field, so it runs on saved + staged values, not on the partial body alone: a reminder that
 * would arrive after the day was already closed automatically is never sent, so it is refused.
 */
export function punchOutSettingsProblem(s: {
  punchOutReminderEnabled?: boolean | null;
  punchOutReminderAfterMinutes?: number | null;
  autoPunchOutEnabled?: boolean | null;
  autoPunchOutAfterMinutes?: number | null;
}): string | null {
  if (!s.punchOutReminderEnabled || !s.autoPunchOutEnabled) return null;
  if (Number(s.autoPunchOutAfterMinutes) <= Number(s.punchOutReminderAfterMinutes)) {
    return "The automatic punch-out must come after the punch-out reminder, or the reminder would never be sent.";
  }
  return null;
}

/** The absence-insight keys that are checked together on save (absenceSettingsProblem). */
export const ABSENCE_KEYS = [
  "bradfordReviewThreshold",
  "bradfordConcernThreshold",
  "bradfordSeriousThreshold",
  "coverageWarningEnabled",
  "coverageThresholdPercent",
  "coverageThresholdPeople"
] as const;

/**
 * Why the absence-insight settings, as they would be after a save, do not make sense together, or
 * null: the three Bradford thresholds must rise, and a coverage warning needs a percent or a number.
 */
export function absenceSettingsProblem(s: {
  bradfordReviewThreshold?: number | null;
  bradfordConcernThreshold?: number | null;
  bradfordSeriousThreshold?: number | null;
  coverageWarningEnabled?: boolean | null;
  coverageThresholdPercent?: number | null;
  coverageThresholdPeople?: number | null;
}): string | null {
  const t = [Number(s.bradfordReviewThreshold ?? 50), Number(s.bradfordConcernThreshold ?? 125), Number(s.bradfordSeriousThreshold ?? 400)];
  if (!(t[0] < t[1] && t[1] < t[2])) return "The three absence-score thresholds must rise: the first below the second, the second below the third.";
  if (s.coverageWarningEnabled && s.coverageThresholdPercent == null && s.coverageThresholdPeople == null) {
    return "The coverage warning needs a share of the group, a number of people, or both.";
  }
  return null;
}

/** AI insight toggles need their own entitlement; the rest only need attendance itself. */
export const AI_INSIGHT_KEYS = ["aiInsightsSelf", "aiInsightsManager", "aiInsightsOrg"] as const;

/** YYYY-MM-DD, and a real calendar day (2027-02-30 is refused, not rolled into March). */
export const isoDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD")
  .refine(isRealDay, "Not a real date");

export const calendarBody = z
  .object({
    name: z.string().trim().min(1).max(120),
    description: z.string().trim().max(500).nullable().optional(),
    isDefault: z.boolean().optional(),
    /** 7.0.0: optional holidays one person may take per calendar year; null = no limit. */
    maxOptionalPerYear: z.number().int().min(0).max(366).nullable().optional(),
    /** 7.0.0 scope: a calendar for people of these employment types / at these sites (empty = none). */
    scopeEmploymentTypes: z.array(z.enum(["FULL_TIME", "PART_TIME", "CONTRACT", "INTERN"])).max(4).nullable().optional(),
    scopeSiteIds: z.array(z.string().min(1).max(64)).max(200).nullable().optional()
  })
  .strict();

export const holidayBody = z
  .object({
    date: isoDate,
    name: z.string().trim().min(1).max(120),
    isOptional: z.boolean().optional()
  })
  .strict();

export const reasonOptionBody = z
  .object({
    code: z
      .string()
      .trim()
      .regex(/^[A-Z][A-Z0-9_]{1,39}$/, "Upper-case letters, digits and underscores"),
    label: z.string().trim().min(1).max(120),
    enabled: z.boolean().optional(),
    order: z.number().int().min(0).max(10000).optional(),
    requiresNote: z.boolean().optional()
  })
  .strict();

/** A DATE column round-trips as midnight UTC; the client only ever wants the calendar day. */
export function toDateOnly(value: Date): string {
  return value.toISOString().slice(0, 10);
}
