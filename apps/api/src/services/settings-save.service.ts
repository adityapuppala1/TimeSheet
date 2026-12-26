/**
 * Saving workspace Attendance & Leave settings, shared by the settings routes
 * (controllers/attendance-settings.controller.ts, controllers/leave.controller.ts) and the policy
 * import (data-transfer.service.ts), so an imported policy passes exactly the checks a person
 * saving the same values on screen would. Moved here unchanged from the two controllers in 7.6.
 */
import { Prisma } from "@prisma/client";
import type { z } from "zod";
import { SUPER_ADMIN_ONLY_SETTINGS, SUPER_ADMIN_ONLY_TO_SWITCH_OFF } from "@timesheet/shared";
import { prisma } from "../config/prisma.js";
import { AppError } from "../middleware/error.js";
import { clearComingRoster, tellRosterEnded } from "./attendance-roster/switch-off.js";
import { audit } from "./audit.service.js";
import {
  ABSENCE_KEYS,
  absenceSettingsProblem,
  AI_INSIGHT_KEYS,
  getAttendanceEntitlements,
  getAttendanceSettings,
  punchOutSettingsProblem,
  turnsOnHrPolicy,
  type AttendanceSettingsInput
} from "./attendance-settings.service.js";
import { isHrmsModuleOn } from "./hrms-settings.service.js";
import { payrollModuleSwitchedOn } from "./payroll-month-guard.service.js";
import { lapseLeadProblem, type leaveSettingsBody } from "./leave.service.js";
import { changedSettings, withoutReservedSettings, withoutReservedSwitchOffs, type SettingsActor } from "./super-admin-settings.js";

/** The punch-out settings that are checked together (punchOutSettingsProblem). */
export const PUNCH_OUT_KEYS = ["punchOutReminderEnabled", "punchOutReminderAfterMinutes", "autoPunchOutEnabled", "autoPunchOutAfterMinutes"] as const;

/**
 * Late marks: the deduction type must be a real one, and switching the rule on stamps when, so late
 * days from before the rule existed never count (attendance-late-mark.service.ts).
 */
async function lateMarkExtras(body: AttendanceSettingsInput): Promise<{ lateMarkEnabledAt?: Date }> {
  if (body.lateMarkLeaveTypeId && !(await prisma.leaveType.findUnique({ where: { id: body.lateMarkLeaveTypeId }, select: { id: true } }))) {
    throw new AppError(422, "That leave type does not exist. Pick another, or none to record late-mark deductions as unpaid days.");
  }
  if (body.lateMarkEnabled !== true) return {};
  const current = await prisma.globalAttendanceSettings.findUnique({ where: { id: "global" }, select: { lateMarkEnabled: true } });
  return current?.lateMarkEnabled ? {} : { lateMarkEnabledAt: new Date() };
}

/**
 * Absence insights: the thresholds must rise and a coverage warning needs a threshold (judged on the
 * settings as they would be after this save), and switching the score on clears the alert baseline,
 * so the first sweep afterwards records everyone's band silently instead of alerting on old absence.
 */
async function absenceExtras(body: AttendanceSettingsInput): Promise<{ bradfordBaselineAt?: null }> {
  if (!ABSENCE_KEYS.some((key) => key in body) && body.bradfordEnabled !== true) return {};
  const current = await prisma.globalAttendanceSettings.findUnique({ where: { id: "global" } });
  const problem = absenceSettingsProblem({ ...current, ...body });
  if (problem) throw new AppError(422, problem);
  return body.bradfordEnabled === true && !current?.bradfordEnabled ? { bradfordBaselineAt: null } : {};
}

/**
 * Anomaly alerts: switching them on clears the baseline stamp, so the first sweep afterwards claims
 * what is already true silently instead of alerting managers about the past (attendance-anomaly.service.ts).
 */
async function anomalyExtras(body: AttendanceSettingsInput): Promise<{ anomalyBaselineAt?: null }> {
  if (body.attendanceAnomalyAlertsEnabled !== true) return {};
  const current = await prisma.globalAttendanceSettings.findUnique({ where: { id: "global" }, select: { attendanceAnomalyAlertsEnabled: true } });
  return current?.attendanceAnomalyAlertsEnabled ? {} : { anomalyBaselineAt: null };
}

async function assertSiteRuleUsable(body: AttendanceSettingsInput): Promise<void> {
  if (body.requireSite === undefined && body.locationMode === undefined) return;
  const current = await getAttendanceSettings();
  const rule = body.requireSite ?? current.requireSite ?? "OFF";
  const mode = body.locationMode ?? current.locationMode;
  if (rule === "OFF") return;
  if (mode === "OFF") throw new AppError(409, "Turn location on before requiring a work site.", { code: "SITE_RULE_NEEDS_LOCATION" });
  if ((await prisma.attendanceSite.count({ where: { enabled: true } })) === 0) {
    throw new AppError(409, "Add at least one work site before requiring one.", { code: "SITE_RULE_NEEDS_SITE" });
  }
}

/** The plan gates of an attendance settings save: AI insights and the HR policy settings. */
async function assertPlanAllowsSettings(body: AttendanceSettingsInput): Promise<void> {
  if (AI_INSIGHT_KEYS.some((key) => body[key] === true)) {
    const entitlements = await getAttendanceEntitlements();
    if (!entitlements.attendanceAiInsightsEnabled) {
      throw new AppError(403, "Attendance AI insights are not included in this plan. Upgrade to Enterprise to use them.");
    }
  }
  if (!turnsOnHrPolicy(body)) return;
  const entitlements = await getAttendanceEntitlements();
  if (!entitlements.hrPoliciesEnabled) {
    throw new AppError(403, "HR policies (work from home, probation, exit encashment) are not included in this plan. Ask your platform administrator to enable them.");
  }
  if (body.exitEncashmentMaxDays != null && !entitlements.leaveManagementEnabled) {
    throw new AppError(403, "Exit encashment pays out leave balances, so it needs leave management in the plan.");
  }
}

/**
 * The body as this actor may save it. The AI switches of attendance, and what needs approval, are a super admin's: from an HR Admin
 * a changed one is refused, and an unchanged one left out of the write. The payroll month lock is theirs to switch on, not off.
 */
export async function attendanceSettingsFor(actor: SettingsActor, body: AttendanceSettingsInput): Promise<AttendanceSettingsInput> {
  if (actor.role === "SUPER_ADMIN") return body;
  const current = await getAttendanceSettings();
  return withoutReservedSwitchOffs(actor, withoutReservedSettings(actor, body, current, SUPER_ADMIN_ONLY_SETTINGS.attendance), current, SUPER_ADMIN_ONLY_TO_SWITCH_OFF.attendance);
}

/** The leave settings as this actor may save them: who approves without a manager, and whether another system's approval counts, are a super admin's. */
export async function leaveSettingsFor(actor: SettingsActor, body: z.infer<typeof leaveSettingsBody>): Promise<z.infer<typeof leaveSettingsBody>> {
  if (actor.role === "SUPER_ADMIN") return body;
  return withoutReservedSettings(actor, body, await getAttendanceSettings(), SUPER_ADMIN_ONLY_SETTINGS.leave);
}

/**
 * The attendance settings PUT, as a function: Settings → Attendance & Leave and the policy import
 * (data-transfer.service.ts) save through exactly the same checks. The caller has already parsed the
 * body with attendanceSettingsBody and asserted the attendance entitlement.
 */
export async function saveAttendanceSettings(actorId: string, body: AttendanceSettingsInput, ip?: string) {
  const { lateMark, absence, anomaly } = await validateAttendanceSettings(body);
  const changed = changedSettings(body, await getAttendanceSettings());
  const data = {
    ...body,
    ...lateMark,
    ...absence,
    ...anomaly,
    locationConsentText: body.locationConsentText === "" ? null : body.locationConsentText,
    ...(body.streetMapTileUrl === "" ? { streetMapTileUrl: null } : {}),
    ...(body.streetMapAttribution === "" ? { streetMapAttribution: null } : {})
  };

  const plain = (db: SettingsDb) =>
    db.globalAttendanceSettings.upsert({
      where: { id: "global" },
      update: { ...data, updatedById: actorId },
      create: { id: "global", ...data, updatedById: actorId }
    });
  let ended: string[] = [];
  const write: AttendanceSettingsWrite<Awaited<ReturnType<typeof plain>>> = body.rosterEnabled === false || body.attendanceEnabled === false ? (db) => switchRosterOff(db, actorId, plain, (ids) => (ended = ids)) : plain;
  if (!saveWrapper && body.probationMonths !== undefined && body.probationMonths !== null) {
    console.error("[settings-save] no probation-length freeze is registered: probationMonths saved without freezing current probation ends (app.ts must import hr-probation/probation-months-freeze.js)");
  }
  const updated = await (saveWrapper?.(actorId, body, write) ?? write(prisma));
  tellRosterEnded(ended);
  await audit(actorId, "attendance.settings_updated", "GlobalAttendanceSettings", "global", { changed }, ...(ip ? [{ ipAddress: ip }] : []));
  return updated;
}

type SettingsDb = Pick<Prisma.TransactionClient, "globalAttendanceSettings">;

/** Programme phase 9 D22, for the roster's own switch and for attendance, without which there is no roster: in one transaction with the settings write. The settings row is locked first, so a publish that runs now is
 *  over before the days to come are taken away, and none can start after. */
async function switchRosterOff<T>(db: Prisma.TransactionClient, actorId: string, save: (tx: SettingsDb) => Promise<T>, onEnded: (userIds: string[]) => void): Promise<T> {
  const steps = async (tx: Prisma.TransactionClient) => {
    const [row] = await tx.$queryRaw<Array<{ rosterEnabled: unknown }>>`SELECT rosterEnabled FROM \`GlobalAttendanceSettings\` WHERE id = 'global' FOR UPDATE`;
    const saved = await save(tx);
    if (row !== undefined && Number(row.rosterEnabled) === 1) onEnded(await clearComingRoster(tx, actorId));
    return saved;
  };
  if (db !== prisma) return steps(db);
  return prisma.$transaction(steps, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted, timeout: 30_000 });
}

/** The settings write, run on the client given (the root client, or a wrapper's transaction). */
export type AttendanceSettingsWrite<T> = (db: Prisma.TransactionClient) => Promise<T>;
/** A wrapper around the write: null = not this save's business (the plain write runs). */
export type AttendanceSettingsSaveWrapper = <T>(actorId: string, body: AttendanceSettingsInput, write: AttendanceSettingsWrite<T>) => Promise<T> | null;

let saveWrapper: AttendanceSettingsSaveWrapper | null = null;

/**
 * HRMS gap fix C4: the probation-length freeze (hr-probation/probation-months-freeze.ts) registers itself here at module load
 * (app.ts imports it for its side effect, like the HR change handlers), so this file imports nothing of probation: the policy
 * import reaches it from modules the HR AI boundary guards (hr-documents-ai-boundary.test.ts, plan 5 D14). Re-registering
 * replaces; null unregisters (tests). A save carrying probationMonths with none registered still saves, and logs an error.
 */
export function registerAttendanceSettingsSaveWrapper(wrapper: AttendanceSettingsSaveWrapper | null): void {
  saveWrapper = wrapper;
}

/**
 * Every refusal of an attendance settings save (plan gates, rules judged on the merged settings), read-only:
 * the save calls it, and the policy import's preview calls it so a preview cannot promise what apply refuses.
 * Returns the derived columns the save also writes.
 */
export async function validateAttendanceSettings(body: AttendanceSettingsInput) {
  await assertPlanAllowsSettings(body);
  // Plan 7 D2: the two-person payroll lock rests on the month lock, so it stays on while HR payroll is on. Read only
  // for a turn-off (a control-plane read), never inside a transaction.
  // The stored switch counts too (isPayrollLockOn keeps the lock enforced after a lapsed plan), so the screen and the guard agree.
  if (body.payrollLockEnabled === false && ((await payrollModuleSwitchedOn()) || (await isHrmsModuleOn("payroll")))) {
    throw new AppError(409, "The payroll month lock stays on while HR payroll is on. Switch payroll off in People settings first.", {
      code: "PAYROLL_LOCK_REQUIRED"
    });
  }
  if (body.missedDayReasonEnabled === true && (await prisma.missedReasonOption.count({ where: { enabled: true } })) === 0) {
    throw new AppError(409, "Enable at least one missed-day reason before turning on the missed-day reason rule.");
  }
  await assertSiteRuleUsable(body);
  // Cross-field: judged on what the settings would be after this save, not on the partial body.
  if (PUNCH_OUT_KEYS.some((key) => key in body)) {
    const current = await prisma.globalAttendanceSettings.findUnique({ where: { id: "global" } });
    const punchOutProblem = punchOutSettingsProblem({ ...current, ...body });
    if (punchOutProblem) throw new AppError(422, punchOutProblem);
  }
  const lateMark = await lateMarkExtras(body);
  const absence = await absenceExtras(body);
  const anomaly = await anomalyExtras(body);
  return { lateMark, absence, anomaly };
}

/** The leave settings the admin screen edits (7.x adds the liability report and its notice lead times). */
export function publicLeaveSettings(s: Awaited<ReturnType<typeof getAttendanceSettings>>) {
  return {
    leaveEnabled: s.leaveEnabled,
    leaveYearStartMonth: s.leaveYearStartMonth,
    trustExternalApprovals: s.trustExternalApprovals,
    leaveApprovalFallback: s.leaveApprovalFallback,
    leaveLiabilityEnabled: Boolean(s.leaveLiabilityEnabled),
    leaveLapseNoticeFirstDays: s.leaveLapseNoticeFirstDays ?? 60,
    leaveLapseNoticeSecondDays: s.leaveLapseNoticeSecondDays === undefined ? 30 : s.leaveLapseNoticeSecondDays
  };
}

export const LEAVE_YEAR_LOCKED_MESSAGE =
  "The leave year start month can't be changed once leave has been requested or balances posted: every balance and request is filed under its leave year, and moving the boundary would re-file them. Keep the current start month.";

/**
 * Every ledger row and request carries a leaveYear computed from the start month at the time. A new
 * start month would silently re-slice years that already hold balances, so it may only change while
 * there is no leave data at all.
 */
async function assertLeaveYearChangeAllowed(next: number | undefined): Promise<void> {
  if (next === undefined) return;
  const current = (await getAttendanceSettings()).leaveYearStartMonth ?? 1;
  if (next === current) return;
  if (await leaveYearLocked()) throw new AppError(409, LEAVE_YEAR_LOCKED_MESSAGE, { code: "LEAVE_YEAR_LOCKED" });
}

export async function leaveYearLocked(): Promise<boolean> {
  const [ledger, request] = await Promise.all([
    prisma.leaveBalanceLedger.findFirst({ select: { id: true } }),
    prisma.leaveRequest.findFirst({ select: { id: true } })
  ]);
  return Boolean(ledger || request);
}

/**
 * The leave settings PUT, as a function (shared with the policy import). The caller has parsed the
 * body with leaveSettingsBody and asserted the leave entitlement.
 */
export async function saveLeaveSettings(actorId: string, body: z.infer<typeof leaveSettingsBody>) {
  await validateLeaveSettings(body);
  const changed = changedSettings(body, await getAttendanceSettings());
  const updated = await prisma.globalAttendanceSettings.upsert({
    where: { id: "global" },
    update: { ...body, updatedById: actorId },
    create: { id: "global", ...body, updatedById: actorId }
  });
  await audit(actorId, "leave.settings_updated", "GlobalAttendanceSettings", "global", { changed });
  return publicLeaveSettings(updated);
}

/** Every refusal of a leave settings save, read-only (see validateAttendanceSettings). */
export async function validateLeaveSettings(body: z.infer<typeof leaveSettingsBody>): Promise<void> {
  if (body.leaveEnabled === true && (await prisma.leaveType.count({ where: { enabled: true } })) === 0) {
    throw new AppError(409, "Enable at least one leave type before switching leave on.");
  }
  await assertLeaveYearChangeAllowed(body.leaveYearStartMonth);
  const leadProblem = lapseLeadProblem({ ...publicLeaveSettings(await getAttendanceSettings()), ...body });
  if (leadProblem) throw new AppError(422, leadProblem);
}
