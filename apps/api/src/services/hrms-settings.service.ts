/**
 * HRMS (People (HR)) phase 1a: the workspace switch and the entitlement-aware status.
 *
 * Two-key gate, like attendance and change management: a module is ON only when the plan entitles
 * it (PlanTierLimit hrms*Enabled, after overrides) AND the workspace switched it on here. On top:
 *   - every other module needs core (entitled and switched on);
 *   - payroll also needs the attendance entitlement (it exports attendance).
 *
 * Downgrades (Review Focus 3): the switches are never rewritten when a plan loses a module. The
 * status reads "not enabled", the settings stay readable, and a save that carries an unchanged
 * `true` is accepted. Only a false-to-true switch asks the plan, so turning things OFF never
 * depends on the control plane, and turning things ON fails closed when the control plane errors.
 *
 * Corrupt JSON (Review Focus 4): either JSON column holding anything but a valid value reads as the
 * default. A settings screen that 500s cannot be used to repair its own data.
 *
 * Gating later HR routers: call assertHrmsModuleEnabled(module). Never read settings.*Enabled
 * directly: a switch alone says nothing about the plan, the core dependency or attendance for
 * payroll. assertHrmsModuleEnabled re-reads every time (plan limits are never cached for
 * enforcement); only the /api/hr/status nav answer is cached (getHrmsStatusCached).
 *
 * Save then audit (the house convention for settings: attendance, leave, change management): the
 * update commits, then the audit row is written and a failure there is NOT swallowed, so the
 * caller sees a 500 rather than a silent unaudited change. The status cache is dropped between the
 * two, so a failed audit cannot leave the old status served for the TTL.
 *
 * Plan 7 D2: a save that leaves the payroll MODULE on (plan, core and payroll) also turns the payroll
 * month lock on (GlobalAttendanceSettings.payrollLockEnabled), after the HR settings update commits, and
 * the same audit row records it as switches.payrollLockEnabled {from, to}; if that write fails the audit
 * is still written and the error rethrown. Switching payroll OFF never turns the lock off, and the
 * attendance settings save refuses turning it off while the module is on (settings-save.service.ts). Plan 7 D9: payrollExportProfile, optional on a save (an
 * older client keeps the stored one); a stored value outside the list reads as GENERIC.
 */
import { z } from "zod";
import type { Prisma } from "@prisma/client";
import {
  HR_ACCESS_LOG_RETENTION_DEFAULT_YEARS,
  HR_PAYROLL_DEFAULT_PROFILE,
  HR_RETENTION_DEFAULT_YEARS,
  SUPER_ADMIN_ONLY_SETTINGS,
  SUPER_ADMIN_ONLY_TO_SWITCH_OFF,
  HRMS_DEFAULT_CHECKPOINTS,
  hrmsModules,
  hrAccessLogRetentionYearsSchema,
  hrOverBudgetRules,
  hrPayrollProfiles,
  isHrPayrollProfile,
  isHrmsModuleReady,
  hrRetentionYearsSchema,
  type EmploymentTypeKey,
  type HrmsModule,
  type HrmsSettingsInput,
  type HrmsSettingsView,
  type HrmsStatus
} from "@timesheet/shared";
import { prisma } from "../config/prisma.js";
import { requireTenantContext } from "../config/tenant-context.js";
import { AppError } from "../middleware/error.js";
import { lazyCreateSettings } from "../utils/lazy-create-settings.js";
import { hrKeyRingConfigured } from "../utils/hr-crypto.js";
import { audit } from "./audit.service.js";
import { getPlanningEntitlements } from "./plan-limits.service.js";
import { withoutReservedSettings, withoutReservedSwitchOffs, type SettingsActor } from "./super-admin-settings.js";

export const HRMS_SETTINGS_ID = "global";

const EMPLOYMENT_TYPES = ["FULL_TIME", "PART_TIME", "CONTRACT", "INTERN"] as const satisfies readonly EmploymentTypeKey[];

/** The settings field that switches each module. */
const MODULE_SWITCH = {
  core: "enabled",
  documents: "documentsEnabled",
  onboarding: "onboardingEnabled",
  offboarding: "offboardingEnabled",
  payroll: "payrollEnabled",
  positions: "positionsEnabled",
  hiring: "hiringEnabled",
  performance: "performanceEnabled",
  helpdesk: "helpdeskEnabled",
  expenses: "expensesEnabled",
  assets: "assetsEnabled",
  pay: "payEnabled",
  announcements: "announcementsEnabled",
  surveys: "surveysEnabled",
  training: "trainingEnabled",
  connectors: "connectorsEnabled",
  benefits: "benefitsEnabled",
  learning: "learningEnabled",
  salary: "salaryEnabled"
} as const satisfies Record<HrmsModule, keyof HrmsSettingsInput>;

/** Names in the "<Label> is not included in this plan." refusal. */
const MODULE_LABEL: Record<HrmsModule, string> = {
  core: "People (HR)",
  documents: "HR documents",
  onboarding: "Onboarding",
  offboarding: "Offboarding",
  payroll: "Payroll hand-off",
  positions: "Positions",
  hiring: "Hiring",
  performance: "Performance",
  helpdesk: "HR help",
  expenses: "Expenses",
  assets: "Assets",
  pay: "Pay records",
  announcements: "Announcements",
  surveys: "Surveys",
  training: "Training",
  connectors: "Outside services",
  benefits: "Benefits",
  learning: "Learning courses",
  salary: "Salary and tax"
};

/* ------------------------------------------------------------------ *
 * Validation. No z.coerce: validate() discards its parse, and JSON already carries real numbers
 * and booleans. `.strict()`: an unknown key is a client bug worth a 422.
 * ------------------------------------------------------------------ */

// zod 4: z.record over an enum key is exhaustive; partialRecord lets a type be absent (no rule).
const noticeDaysSchema = z.partialRecord(z.enum(EMPLOYMENT_TYPES), z.number().int().min(0).max(365));

const checkpointsSchema = z
  .array(z.number().int().min(1).max(730))
  .max(6)
  .refine((days) => days.every((d, i) => i === 0 || d > days[i - 1]), "Review checkpoints must be strictly increasing.");

export const hrmsSettingsInputSchema: z.ZodType<HrmsSettingsInput> = z
  .object({
    enabled: z.boolean(),
    documentsEnabled: z.boolean(),
    onboardingEnabled: z.boolean(),
    offboardingEnabled: z.boolean(),
    payrollEnabled: z.boolean(),
    noticeDaysByType: noticeDaysSchema,
    probationReviewCheckpoints: checkpointsSchema,
    includeBankInPayrollExport: z.boolean(),
    checkerFallbackToSuperAdmin: z.boolean(),
    // Plan 6 D10: optional on a save, so an older client that does not send it keeps the stored value.
    hrRecordRetentionYears: hrRetentionYearsSchema.optional(),
    // Plan 7 D9: optional on a save, like the retention period.
    payrollExportProfile: z.enum(hrPayrollProfiles, "Choose one of the export formats.").optional(),
    // Gap fix A5: optional on a save, like the two above.
    accessLogRetentionYears: hrAccessLogRetentionYearsSchema.optional(),
    // Programme phase 2 D2: optional on a save, like the ones above.
    positionsEnabled: z.boolean().optional(),
    hiringEnabled: z.boolean().optional(),
    performanceEnabled: z.boolean().optional(),
    helpdeskEnabled: z.boolean().optional(),
    expensesEnabled: z.boolean().optional(),
    assetsEnabled: z.boolean().optional(),
    payEnabled: z.boolean().optional(),
    announcementsEnabled: z.boolean().optional(),
    surveysEnabled: z.boolean().optional(),
    trainingEnabled: z.boolean().optional(),
    learningEnabled: z.boolean().optional(),
    connectorsEnabled: z.boolean().optional(),
    benefitsEnabled: z.boolean().optional(),
    salaryEnabled: z.boolean().optional(),
    positionRequired: z.boolean().optional(),
    overBudgetRule: z.enum(hrOverBudgetRules, "Choose who may go over budget.").optional()
  })
  .strict();

/* ------------------------------------------------------------------ *
 * Status (pure)
 * ------------------------------------------------------------------ */

type PlanningEntitlements = Awaited<ReturnType<typeof getPlanningEntitlements>>;
export type HrmsEntitlements = Pick<
  PlanningEntitlements,
  "hrmsCoreEnabled" | "hrmsDocumentsEnabled" | "hrmsOnboardingEnabled" | "hrmsOffboardingEnabled" | "hrmsPayrollEnabled" | "hrmsPositionsEnabled" | "hrmsHiringEnabled" | "hrmsPerformanceEnabled" | "hrmsHelpdeskEnabled" | "hrmsExpensesEnabled" | "hrmsAssetsEnabled" | "hrmsPayEnabled" | "hrmsAnnouncementsEnabled" | "hrmsSurveysEnabled" | "hrmsTrainingEnabled" | "hrmsBenefitsEnabled" | "hrmsLearningEnabled" | "hrmsConnectorsEnabled" | "hrmsSalaryEnabled" | "attendanceEnabled" | "hrDocumentStorageMb"
>;

const bothOn = (core: boolean, own: boolean | null | undefined): boolean => core && Boolean(own);
const allOn = (...needed: ReadonlyArray<boolean | null | undefined>): boolean => needed.every(Boolean);
function entitledModules(e: HrmsEntitlements): Record<HrmsModule, boolean> {
  const core = Boolean(e.hrmsCoreEnabled);
  return {
    core,
    documents: core && Boolean(e.hrmsDocumentsEnabled),
    onboarding: core && Boolean(e.hrmsOnboardingEnabled),
    offboarding: core && Boolean(e.hrmsOffboardingEnabled),
    payroll: core && Boolean(e.hrmsPayrollEnabled) && Boolean(e.attendanceEnabled),
    positions: core && Boolean(e.hrmsPositionsEnabled),
    hiring: core && Boolean(e.hrmsHiringEnabled),
    performance: core && Boolean(e.hrmsPerformanceEnabled),
    helpdesk: core && Boolean(e.hrmsHelpdeskEnabled),
    expenses: core && Boolean(e.hrmsExpensesEnabled),
    assets: core && Boolean(e.hrmsAssetsEnabled),
    pay: core && Boolean(e.hrmsPayEnabled),
    announcements: core && Boolean(e.hrmsAnnouncementsEnabled),
    surveys: core && Boolean(e.hrmsSurveysEnabled),
    training: core && Boolean(e.hrmsTrainingEnabled),
    connectors: core && Boolean(e.hrmsHiringEnabled) && Boolean(e.hrmsConnectorsEnabled),
    benefits: bothOn(core, e.hrmsBenefitsEnabled),
    learning: [core, e.hrmsTrainingEnabled, e.hrmsLearningEnabled].every(Boolean),
    salary: allOn(core, e.hrmsPayEnabled, e.hrmsPayrollEnabled, e.attendanceEnabled, e.hrmsSalaryEnabled)
  };
}

type HrmsSwitches = Pick<HrmsSettingsInput, (typeof MODULE_SWITCH)[HrmsModule]>;

/** The plan's half of a status (what is entitled, and the quota) joined with the workspace's switches. */
function statusFrom(plan: Pick<HrmsStatus, "entitled" | "documentStorageMb">, s: HrmsSwitches): HrmsStatus {
  const { entitled } = plan;
  const coreOn = entitled.core && s.enabled;
  const enabled = Object.fromEntries(
    hrmsModules.map((m) => [m, m === "core" ? coreOn : coreOn && entitled[m] && Boolean(s[MODULE_SWITCH[m]])])
  ) as Record<HrmsModule, boolean>;
  // Outside services work on jobs, applications and offers.
  enabled.connectors &&= enabled.hiring;
  // A learning course is a course of the training register.
  enabled.learning &&= enabled.training;
  // A run reads the agreed pay and the approved month.
  enabled.salary &&= enabled.pay && enabled.payroll;
  return { entitled: { ...entitled }, enabled, documentStorageMb: plan.documentStorageMb };
}

export function computeHrmsStatus(e: HrmsEntitlements, s: HrmsSettingsInput): HrmsStatus {
  const entitled = entitledModules(e);
  const quota = Number(e.hrDocumentStorageMb);
  return statusFrom({ entitled, documentStorageMb: entitled.documents && Number.isFinite(quota) && quota > 0 ? quota : 0 }, s);
}

/* ------------------------------------------------------------------ *
 * Settings
 * ------------------------------------------------------------------ */

type HrmsSettingsRow = NonNullable<Awaited<ReturnType<typeof prisma.hrmsSettings.findUnique>>>;

function toView(row: HrmsSettingsRow): HrmsSettingsView {
  const notice = noticeDaysSchema.safeParse(row.noticeDaysByType);
  const checkpoints = checkpointsSchema.safeParse(row.probationReviewCheckpoints);
  const retention = hrRetentionYearsSchema.safeParse(row.hrRecordRetentionYears);
  const accessLogRetention = hrAccessLogRetentionYearsSchema.safeParse(row.accessLogRetentionYears);
  return {
    enabled: row.enabled,
    documentsEnabled: row.documentsEnabled,
    onboardingEnabled: row.onboardingEnabled,
    offboardingEnabled: row.offboardingEnabled,
    payrollEnabled: row.payrollEnabled,
    positionsEnabled: row.positionsEnabled ?? false,
    hiringEnabled: row.hiringEnabled ?? false,
    performanceEnabled: row.performanceEnabled ?? false,
    helpdeskEnabled: row.helpdeskEnabled ?? false,
    expensesEnabled: row.expensesEnabled ?? false,
    assetsEnabled: row.assetsEnabled ?? false,
    payEnabled: row.payEnabled ?? false,
    announcementsEnabled: row.announcementsEnabled ?? false,
    surveysEnabled: row.surveysEnabled ?? false,
    trainingEnabled: row.trainingEnabled ?? false,
    learningEnabled: row.learningEnabled ?? false,
    connectorsEnabled: row.connectorsEnabled ?? false,
    benefitsEnabled: row.benefitsEnabled ?? false,
    salaryEnabled: row.salaryEnabled ?? false,
    positionRequired: row.positionRequired ?? false,
    overBudgetRule: hrOverBudgetRules.find((r) => r === row.overBudgetRule) ?? "ANYONE",
    noticeDaysByType: notice.success ? notice.data : {},
    probationReviewCheckpoints: checkpoints.success ? checkpoints.data : [...HRMS_DEFAULT_CHECKPOINTS],
    includeBankInPayrollExport: row.includeBankInPayrollExport,
    checkerFallbackToSuperAdmin: row.checkerFallbackToSuperAdmin,
    // Plan 6 D10: a value outside 1-50 (never written by this service) reads as the default, like the JSON columns.
    hrRecordRetentionYears: retention.success ? retention.data : HR_RETENTION_DEFAULT_YEARS,
    // Plan 7 D9: anything outside the list (never written by this service) reads as the default.
    payrollExportProfile: isHrPayrollProfile(row.payrollExportProfile) ? row.payrollExportProfile : HR_PAYROLL_DEFAULT_PROFILE,
    // Gap fix A5: a value outside 1-50 (never written by this service) reads as the default.
    accessLogRetentionYears: accessLogRetention.success ? accessLogRetention.data : HR_ACCESS_LOG_RETENTION_DEFAULT_YEARS,
    // Never saved = null, so the screen can say "not configured yet" rather than a creation time.
    updatedAt: row.updatedById ? row.updatedAt.toISOString() : null,
    encryptionKeysConfigured: hrKeyRingConfigured()
  };
}

/** The single row, created on first read. A concurrent first read that loses the insert race
 *  re-reads the winner's row (lazyCreateSettings), so there is never a second row or a 500. */
async function readRow(): Promise<HrmsSettingsRow> {
  return lazyCreateSettings(
    () => prisma.hrmsSettings.upsert({ where: { id: HRMS_SETTINGS_ID }, update: {}, create: { id: HRMS_SETTINGS_ID } }),
    () => prisma.hrmsSettings.findUnique({ where: { id: HRMS_SETTINGS_ID } })
  );
}

export async function getHrmsSettings(): Promise<HrmsSettingsView> {
  return toView(await readRow());
}

const INPUT_KEYS = [
  "enabled",
  "documentsEnabled",
  "onboardingEnabled",
  "offboardingEnabled",
  "payrollEnabled",
  "noticeDaysByType",
  "probationReviewCheckpoints",
  "includeBankInPayrollExport",
  "checkerFallbackToSuperAdmin",
  "hrRecordRetentionYears",
  "payrollExportProfile",
  "accessLogRetentionYears",
  "positionsEnabled",
  "hiringEnabled",
  "performanceEnabled",
  "helpdeskEnabled",
  "expensesEnabled",
  "assetsEnabled",
  "payEnabled",
  "announcementsEnabled",
  "surveysEnabled",
  "trainingEnabled",
  "learningEnabled",
  "connectorsEnabled",
  "benefitsEnabled",
  "salaryEnabled",
  "positionRequired",
  "overBudgetRule"
] as const satisfies readonly (keyof HrmsSettingsInput)[];

/** Order-insensitive for the notice map ({FULL_TIME, INTERN} equals {INTERN, FULL_TIME}). */
function canonical(value: unknown): string {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    return JSON.stringify(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)));
  }
  return JSON.stringify(value);
}

/**
 * Plan 7 D2: turns GlobalAttendanceSettings.payrollLockEnabled on, creating the row if there is none. Returns the switch
 * as {from, to} when it changed, or null when the lock was already on. Never turns it off.
 */
async function ensurePayrollLockOn(): Promise<{ from: boolean; to: boolean } | null> {
  const row = await prisma.globalAttendanceSettings.findUnique({ where: { id: "global" }, select: { payrollLockEnabled: true } });
  if (row?.payrollLockEnabled) return null;
  await prisma.globalAttendanceSettings.upsert({ where: { id: "global" }, update: { payrollLockEnabled: true }, create: { id: "global", payrollLockEnabled: true } });
  return { from: false, to: true };
}

/**
 * Plan 7 D2 (Task 1 review SF1): the payroll MODULE on after this save (plan, core and payroll switch together, so core
 * switched on with payroll already on counts) turns the month lock on. `entitled` is null when nothing was switched on:
 * the plan was not read, and then the module cannot have turned on in this save.
 */
async function lockForPayrollModule(entitled: Record<HrmsModule, boolean> | null, after: HrmsSwitches) {
  if (!entitled || !statusFrom({ entitled, documentStorageMb: 0 }, after).enabled.payroll) return null;
  return ensurePayrollLockOn();
}

type LockOutcome = { value: { from: boolean; to: boolean } | null; error: unknown };

export async function saveHrmsSettings(actor: SettingsActor & { ip?: string }, body: unknown): Promise<HrmsSettingsView> {
  // A ZodError here is a 422 with the field names (middleware/error.ts).
  const sent = hrmsSettingsInputSchema.parse(body);
  const current = toView(await readRow());
  // The fields only a super admin changes: refused when changed by an HR Admin, and never written for one (see `data` below).
  const { includeBankInPayrollExport, checkerFallbackToSuperAdmin, accessLogRetentionYears } = current;
  const allowed = withoutReservedSettings(actor, sent, current, SUPER_ADMIN_ONLY_SETTINGS.hrms);
  withoutReservedSwitchOffs(actor, sent, current, SUPER_ADMIN_ONLY_TO_SWITCH_OFF.hrms);
  const parsed = { ...sent, includeBankInPayrollExport, checkerFallbackToSuperAdmin, accessLogRetentionYears, ...allowed };
  // Plan 6 D10 and plan 7 D9: a save without the retention period or the export profile keeps the stored one.
  const input = {
    ...parsed,
    hrRecordRetentionYears: parsed.hrRecordRetentionYears ?? current.hrRecordRetentionYears,
    payrollExportProfile: parsed.payrollExportProfile ?? current.payrollExportProfile,
    accessLogRetentionYears: parsed.accessLogRetentionYears ?? current.accessLogRetentionYears,
    positionsEnabled: parsed.positionsEnabled ?? current.positionsEnabled,
    hiringEnabled: parsed.hiringEnabled ?? current.hiringEnabled,
    performanceEnabled: parsed.performanceEnabled ?? current.performanceEnabled,
    helpdeskEnabled: parsed.helpdeskEnabled ?? current.helpdeskEnabled,
    expensesEnabled: parsed.expensesEnabled ?? current.expensesEnabled,
    assetsEnabled: parsed.assetsEnabled ?? current.assetsEnabled,
    payEnabled: parsed.payEnabled ?? current.payEnabled,
    announcementsEnabled: parsed.announcementsEnabled ?? current.announcementsEnabled,
    surveysEnabled: parsed.surveysEnabled ?? current.surveysEnabled,
    trainingEnabled: parsed.trainingEnabled ?? current.trainingEnabled,
    learningEnabled: parsed.learningEnabled ?? current.learningEnabled,
    connectorsEnabled: parsed.connectorsEnabled ?? current.connectorsEnabled,
    benefitsEnabled: parsed.benefitsEnabled ?? current.benefitsEnabled,
    salaryEnabled: parsed.salaryEnabled ?? current.salaryEnabled,
    positionRequired: parsed.positionRequired ?? current.positionRequired,
    overBudgetRule: parsed.overBudgetRule ?? current.overBudgetRule
  };

  const switchedOn = hrmsModules.filter((m) => input[MODULE_SWITCH[m]] && !current[MODULE_SWITCH[m]]);

  // A sub-module may not be switched ON while core is off. One carried unchanged while core is
  // switched off is a turn-off, and turning anything off is always accepted.
  if (!input.enabled && switchedOn.some((m) => m !== "core")) {
    throw new AppError(422, "Switch on People (HR) first.", { code: "HRMS_CORE_OFF" });
  }

  // In the contract but not built yet (HRMS_MODULES_NOT_READY): a switch that did nothing would claim otherwise.
  const notReady = switchedOn.find((m) => !isHrmsModuleReady(m));
  if (notReady) throw new AppError(409, `${MODULE_LABEL[notReady]} is not available yet.`, { code: "HRMS_MODULE_NOT_READY" });

  // Fails closed: no HR module can be switched on where HR data could not be encrypted. Checked
  // before the plan. Turning off, and saving with a module already on, are never refused here.
  if (switchedOn.length > 0 && !hrKeyRingConfigured()) {
    throw new AppError(409, `Set HR_DATA_KEYS on the server before switching on ${MODULE_LABEL[switchedOn[0]]}.`, { code: "HR_KEYS_MISSING" });
  }

  let entitled: Record<HrmsModule, boolean> | null = null;
  if (switchedOn.length > 0) {
    // Only now does the plan matter. A control-plane error propagates: never read as "entitled".
    const plan = entitledModules(await getPlanningEntitlements(requireTenantContext().orgId));
    entitled = plan;
    const refused = switchedOn.find((m) => !plan[m]);
    if (refused) {
      throw new AppError(403, `${MODULE_LABEL[refused]} is not included in this plan.`, { code: "HRMS_NOT_IN_PLAN" });
    }
  }

  const changed = INPUT_KEYS.filter((k) => canonical(input[k]) !== canonical(current[k]));
  if (changed.length === 0) return current;

  const row = await prisma.hrmsSettings.update({
    where: { id: HRMS_SETTINGS_ID },
    data: withoutReservedSwitchOffs(actor, withoutReservedSettings(actor, {
      enabled: input.enabled,
      documentsEnabled: input.documentsEnabled,
      onboardingEnabled: input.onboardingEnabled,
      offboardingEnabled: input.offboardingEnabled,
      payrollEnabled: input.payrollEnabled,
      noticeDaysByType: input.noticeDaysByType as Prisma.InputJsonValue,
      probationReviewCheckpoints: input.probationReviewCheckpoints,
      includeBankInPayrollExport: input.includeBankInPayrollExport,
      checkerFallbackToSuperAdmin: input.checkerFallbackToSuperAdmin,
      hrRecordRetentionYears: input.hrRecordRetentionYears,
      payrollExportProfile: input.payrollExportProfile,
      accessLogRetentionYears: input.accessLogRetentionYears,
      positionsEnabled: input.positionsEnabled,
      hiringEnabled: input.hiringEnabled,
      performanceEnabled: input.performanceEnabled,
      helpdeskEnabled: input.helpdeskEnabled,
      expensesEnabled: input.expensesEnabled,
      assetsEnabled: input.assetsEnabled,
      payEnabled: input.payEnabled,
      announcementsEnabled: input.announcementsEnabled,
      surveysEnabled: input.surveysEnabled,
      trainingEnabled: input.trainingEnabled,
      learningEnabled: input.learningEnabled,
      connectorsEnabled: input.connectorsEnabled,
      benefitsEnabled: input.benefitsEnabled,
      salaryEnabled: input.salaryEnabled,
      positionRequired: input.positionRequired,
      overBudgetRule: input.overBudgetRule,
      updatedById: actor.id
    }, current, SUPER_ADMIN_ONLY_SETTINGS.hrms), current, SUPER_ADMIN_ONLY_TO_SWITCH_OFF.hrms)
  });

  forgetHrmsStatus(requireTenantContext().orgId);
  // Plan 7 D2: the payroll module on turns the month lock on (never off). After the HR settings commit, so a failure
  // here is held, audited with the committed change, and then rethrown (Task 1 review SF2).
  const lock: LockOutcome = await lockForPayrollModule(entitled, input).then(
    (value) => ({ value, error: null }),
    (error: unknown) => ({ value: null, error })
  );

  // Names only, never a value: audit metadata is read more widely than the settings themselves.
  const names = [...changed, ...(lock.value ? ["payrollLockEnabled"] : [])];
  await audit(
    actor.id,
    "hr.settings_updated",
    "HrmsSettings",
    HRMS_SETTINGS_ID,
    { changed: names },
    actor.ip ? { ipAddress: actor.ip } : undefined
  );
  if (lock.error) throw lock.error;

  return toView(row);
}

/** Uncached: the plan and the switches as of now. The basis of every enforcement check. */
export async function getHrmsStatus(): Promise<HrmsStatus> {
  const [entitlements, settings] = await Promise.all([getPlanningEntitlements(requireTenantContext().orgId), getHrmsSettings()]);
  return computeHrmsStatus(entitlements, settings);
}

/** Uncached: is this module entitled AND switched on right now (plan 2 Task 4: the date-of-birth
 *  bypass routes)? A plain answer for a path that changes behaviour rather than refusing outright;
 *  a control-plane error propagates (never read as "off", which would reopen the bypass). */
export async function isHrmsModuleOn(module: HrmsModule): Promise<boolean> {
  return (await getHrmsStatus()).enabled[module];
}

/** Uncached: the plan includes this module, whether or not it is switched on. */
export async function isHrmsModuleInPlan(module: HrmsModule): Promise<boolean> {
  return (await getHrmsStatus()).entitled[module];
}

/** Every switch off: what a missing settings row means to a read that must not create one. */
const ALL_SWITCHES_OFF: HrmsSwitches = {
  enabled: false,
  documentsEnabled: false,
  onboardingEnabled: false,
  offboardingEnabled: false,
  payrollEnabled: false,
  positionsEnabled: false,
  hiringEnabled: false,
  performanceEnabled: false,
  helpdeskEnabled: false,
  expensesEnabled: false,
  assetsEnabled: false,
  payEnabled: false,
  announcementsEnabled: false,
  surveysEnabled: false,
  trainingEnabled: false,
  connectorsEnabled: false,
  benefitsEnabled: false,
  learningEnabled: false,
  salaryEnabled: false
};

/** The column of every switch, for a read that takes nothing else. */
const SWITCH_COLUMNS = {
  enabled: true,
  documentsEnabled: true,
  onboardingEnabled: true,
  offboardingEnabled: true,
  payrollEnabled: true,
  positionsEnabled: true,
  hiringEnabled: true,
  performanceEnabled: true,
  helpdeskEnabled: true,
  expensesEnabled: true,
  assetsEnabled: true,
  payEnabled: true,
  announcementsEnabled: true,
  surveysEnabled: true,
  trainingEnabled: true,
  connectorsEnabled: true,
  benefitsEnabled: true,
  learningEnabled: true,
  salaryEnabled: true
} as const satisfies Record<keyof HrmsSwitches, true>;

/** A status for a re-check inside a transaction that already holds its row locks (the HR change
 *  decision, NIT 8): the plan half comes from a status read BEFORE the transaction (the control plane
 *  is never called while row locks are held), and only the switches are read, through `tx`. A plain
 *  findUnique, never the lazy create: an upsert would X-lock the settings row inside someone else's
 *  transaction. */
async function getHrmsStatusIn(tx: Prisma.TransactionClient, plan: Pick<HrmsStatus, "entitled" | "documentStorageMb">): Promise<HrmsStatus> {
  const row = await tx.hrmsSettings.findUnique({
    where: { id: HRMS_SETTINGS_ID },
    select: SWITCH_COLUMNS
  });
  return statusFrom(plan, row ?? ALL_SWITCHES_OFF);
}

/** The same answer for /api/hr/status, cached per tenant for 30 seconds: every page load asks it
 *  for the nav, and a plan change reaching the nav within half a minute is ample. A save drops it
 *  (forgetHrmsStatus); a failure is never cached. Not for gating: use assertHrmsModuleEnabled. */
const statusCache = new Map<string, { value: HrmsStatus; at: number }>();
const STATUS_TTL_MS = 30_000;
export async function getHrmsStatusCached(): Promise<HrmsStatus> {
  const orgId = requireTenantContext().orgId;
  const hit = statusCache.get(orgId);
  if (hit && Date.now() - hit.at < STATUS_TTL_MS) return hit.value;
  const value = await getHrmsStatus();
  statusCache.set(orgId, { value, at: Date.now() });
  return value;
}
export function forgetHrmsStatus(orgId: string): void {
  statusCache.delete(orgId);
}

/** Why `module` cannot be used with this status, the core module first; null when it can. */
export function hrmsModuleRefusal(status: Pick<HrmsStatus, "entitled" | "enabled">, module: HrmsModule): AppError | null {
  const neededBy: Partial<Record<HrmsModule, HrmsModule[]>> = { connectors: ["core", "hiring"], learning: ["core", "training"] };
  const needed: HrmsModule[] = neededBy[module] ?? ["core"];
  const chain: HrmsModule[] = module === "core" ? ["core"] : [...needed, module];
  for (const m of chain) {
    if (!status.entitled[m]) return new AppError(403, `${MODULE_LABEL[m]} is not included in this plan.`, { code: "HRMS_NOT_IN_PLAN" });
    if (!status.enabled[m]) return new AppError(403, `${MODULE_LABEL[m]} is switched off for this workspace.`, { code: "HRMS_MODULE_OFF" });
  }
  return null;
}

/**
 * The gate for every later HR router: 403 unless the module is entitled by the plan AND switched on,
 * and for a sub-module, unless core is too (checked first, so the refusal names People (HR)).
 *   HRMS_NOT_IN_PLAN - the plan (after overrides) does not include it;
 *   HRMS_MODULE_OFF  - included, but the workspace has not switched it on.
 * Uncached, and a control-plane error propagates: never read as "entitled".
 *
 * Inside a transaction that holds row locks, pass `inTx`: `plan` is the status an earlier call
 * returned BEFORE the transaction (its entitlements are reused, so the control plane is not called
 * while the locks are held), and the switches are re-read through `tx`, so a switch turned off and
 * committed while the transaction waited is seen.
 */
export async function assertHrmsModuleEnabled(
  module: HrmsModule,
  inTx?: { tx: Prisma.TransactionClient; plan: Pick<HrmsStatus, "entitled" | "documentStorageMb"> }
): Promise<HrmsStatus> {
  const status = inTx ? await getHrmsStatusIn(inTx.tx, inTx.plan) : await getHrmsStatus();
  const refusal = hrmsModuleRefusal(status, module);
  if (refusal) throw refusal;
  return status;
}
