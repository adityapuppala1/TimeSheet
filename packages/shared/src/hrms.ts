/**
 * HRMS (People (HR)): the module list, the status and settings shapes the API serves at
 * /api/hr/status and /api/hr/settings, and the two pure gates the web uses to show HR screens.
 *
 * Type-only imports from ./index.js: index.ts re-exports this file, so a value import back would
 * be a cycle. The permission strings below are checked against `Permission` by `satisfies`.
 */
import type { Permission } from "./index.js";

/** core = roles, profiles, maker-checker. The others each need core (and payroll also attendance). */
export const hrmsModules = ["core", "documents", "onboarding", "offboarding", "payroll"] as const;
export type HrmsModule = (typeof hrmsModules)[number];

export interface HrmsStatus {
  /** What the plan includes after overrides; sub-modules also need core, payroll also needs attendance. */
  entitled: Record<HrmsModule, boolean>;
  /** Entitled AND switched on (sub-modules also need core switched on). */
  enabled: Record<HrmsModule, boolean>;
  /** The HR document storage quota. 0 for a caller without hr:view (the nav needs booleans only). */
  documentStorageMb: number;
}

export type EmploymentTypeKey = "FULL_TIME" | "PART_TIME" | "CONTRACT" | "INTERN";

export interface HrmsSettingsView {
  enabled: boolean;
  documentsEnabled: boolean;
  onboardingEnabled: boolean;
  offboardingEnabled: boolean;
  payrollEnabled: boolean;
  /** Notice period in days per employment type; a missing type has no notice rule. */
  noticeDaysByType: Partial<Record<EmploymentTypeKey, number>>;
  /** Days after joining at which a probation review is due, strictly increasing. */
  probationReviewCheckpoints: number[];
  includeBankInPayrollExport: boolean;
  /** A super admin may approve an HR change only when no other hr:approve holder exists. */
  checkerFallbackToSuperAdmin: boolean;
  /** ISO time of the last save; null while the settings have never been saved. */
  updatedAt: string | null;
}

export type HrmsSettingsInput = Omit<HrmsSettingsView, "updatedAt">;

export const HRMS_DEFAULT_CHECKPOINTS = [30, 60, 90] as const;

type HrmsViewer = { role?: string; permissions?: readonly string[] | null } | null | undefined;

const HR_VIEW = "hr:view" satisfies Permission;
const HR_CONFIG = "hr:config" satisfies Permission;

/** Permission-only: the exact key in the resolved list; a missing list denies. No role name is
 *  ever a gate: SUPER_ADMIN passes through its seeded hr:* grants like anyone else. */
function holds(user: HrmsViewer, key: Permission): boolean {
  return Array.isArray(user?.permissions) && user.permissions.includes(key);
}

/** "hr:view" in the caller's resolved permissions. */
export function canViewHrms(user: HrmsViewer): boolean {
  return holds(user, HR_VIEW);
}

/** "hr:config" in the caller's resolved permissions. */
export function canConfigureHrms(user: HrmsViewer): boolean {
  return holds(user, HR_CONFIG);
}
