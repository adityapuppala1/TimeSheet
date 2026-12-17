/**
 * HRMS (People (HR)): the module list, the status and settings shapes the API serves at
 * /api/hr/status and /api/hr/settings, the two pure gates the web uses to show HR screens, and the
 * maker-checker kinds, statuses and views served at /api/hr/approvals.
 *
 * Type-only imports from ./index.js: index.ts re-exports this file, so a value import back would
 * be a cycle. The permission strings below are checked against `Permission` by `satisfies`.
 */
import type { Permission } from "./index.js";
import type { HrPayrollProfile } from "./hrms-payroll.js";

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

/** /api/hr/status as served from phase 2 on (plan 2 D6). */
export interface HrmsStatusView extends HrmsStatus {
  /** The workspace holds any HrChangeRequest row, so the "HR approvals" link stays reachable after a
   *  downgrade or a switch-off. false for a caller without hr:view. */
  hasChangeRequests: boolean;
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
  /** Plan 6 D10: years an HR record is kept after someone leaves (1-50, default 8). Document types keep their own periods. */
  hrRecordRetentionYears: number;
  /** Plan 7 D9: the provider profile the payroll export dialog pre-selects (default GENERIC). */
  payrollExportProfile: HrPayrollProfile;
  /** Gap fix A5: years a data access log row is kept before the nightly worker deletes it (1-50, default 7). Only the
   *  access log's own actions are deleted, never any other audit row. */
  accessLogRetentionYears: number;
  /** ISO time of the last save; null while the settings have never been saved. */
  updatedAt: string | null;
  /** Server-derived: is the HR_DATA_KEYS ring configured? Never part of a save. Core cannot be switched on without it. */
  encryptionKeysConfigured: boolean;
}

/** A save. `hrRecordRetentionYears` (plan 6) and `payrollExportProfile` (plan 7) are optional: a client that does not
 *  send one keeps the stored value. */
export type HrmsSettingsInput = Omit<
  HrmsSettingsView,
  "updatedAt" | "encryptionKeysConfigured" | "hrRecordRetentionYears" | "payrollExportProfile" | "accessLogRetentionYears"
> & {
  hrRecordRetentionYears?: number;
  payrollExportProfile?: HrPayrollProfile;
  /** Gap fix A5: optional like the two above. */
  accessLogRetentionYears?: number;
};

export const HRMS_DEFAULT_CHECKPOINTS = [30, 60, 90] as const;

/* ---------- Maker-checker (spec 3.2, S2, S3, S7) ----------
 * Pinned against the Prisma enums and the migration's ENUM columns by
 * apps/api/tests/unit/hrms-change-requests-migration.test.ts: change all three together. */

/** Every kind of HR change that needs a second person. Each later phase registers a handler for its kinds. */
export const hrChangeKinds = [
  "PROFILE_SENSITIVE",
  "PROBATION_EXTEND",
  "PROBATION_TERMINATE",
  "NOTICE_WAIVE",
  "LWD_CHANGE",
  "PAYROLL_REOPEN",
  "DOCUMENT_PURGE",
  "FNF_SIGNOFF",
  // Phase 6 (plan 6): appended LAST by 20261215160000_hrms_offboarding (an ENUM append is metadata-only).
  "EXIT_INITIATE",
  "RETENTION_ERASE"
] as const;
export type HrChangeKind = (typeof hrChangeKinds)[number];

export const hrChangeStatuses = ["PENDING", "APPROVED", "REJECTED", "CANCELLED", "EXPIRED"] as const;
export type HrChangeStatus = (typeof hrChangeStatuses)[number];

/** A request nobody decides within this many days expires. */
export const HR_CHANGE_TTL_DAYS = 14;

export const HR_CHANGE_KIND_LABELS: Record<HrChangeKind, string> = {
  PROFILE_SENSITIVE: "Profile change",
  PROBATION_EXTEND: "Probation extension",
  PROBATION_TERMINATE: "Probation termination",
  NOTICE_WAIVE: "Notice period waiver",
  LWD_CHANGE: "Last working day change",
  PAYROLL_REOPEN: "Payroll month re-open",
  DOCUMENT_PURGE: "Document purge",
  FNF_SIGNOFF: "Full and final sign-off",
  EXIT_INITIATE: "Exit started by HR",
  RETENTION_ERASE: "HR record erasure"
};

/** The fixed warnings a handler may put on a request for the checker (plan 2 D10). The row stores
 *  the CODE, never free text, so a flag can't carry a name or a value; the web shows the label. */
export const hrChangeFlags = ["SHARED_BANK_ACCOUNT"] as const;
export type HrChangeFlag = (typeof hrChangeFlags)[number];

export const HR_CHANGE_FLAG_LABELS: Record<HrChangeFlag, string> = {
  SHARED_BANK_ACCOUNT: "This bank account is already on another person's profile."
};

export function isHrChangeFlag(value: unknown): value is HrChangeFlag {
  return typeof value === "string" && (hrChangeFlags as readonly string[]).includes(value);
}

export interface HrPersonRef {
  id: string;
  name: string;
  avatarUrl: string | null;
}

/** Plan 7 D5: a request's subject is a person, or (PAYROLL_REOPEN) the whole workspace. */
export const hrChangeScopes = ["person", "workspace"] as const;
export type HrChangeScope = (typeof hrChangeScopes)[number];

/** Plan 7 D5: the subject of a workspace-scope request in every view. The empty id is never a link target. */
export const HR_WORKSPACE_SUBJECT_REF: Readonly<HrPersonRef> = Object.freeze({ id: "", name: "Whole workspace", avatarUrl: null });

/** One request as the approvals inbox sees it. Values are masked; the real ones come only from reveal. */
export interface HrChangeRequestView {
  id: string;
  kind: HrChangeKind;
  /** Plan 7 D5: "workspace" has no person subject (subject is HR_WORKSPACE_SUBJECT_REF; the web never links it). */
  scope: HrChangeScope;
  /** A PENDING row past `expiresAt` is served as "EXPIRED". */
  status: HrChangeStatus;
  /** "-" when the kind has no field. */
  field: string;
  fieldLabel: string;
  subject: HrPersonRef;
  maker: HrPersonRef;
  checker: HrPersonRef | null;
  reason: string;
  decisionNote: string | null;
  beforeMasked: string | null;
  afterMasked: string | null;
  /** Sent back on approve; the server refuses a mismatch (S2). */
  payloadHash: string;
  viaFallback: boolean;
  /** A handler's fixed warning for the checker (plan 2 D10: a bank account already on another
   *  person's record), as a code; the label is HR_CHANGE_FLAG_LABELS. Never names the other person. */
  flag: HrChangeFlag | null;
  createdAt: string;
  decidedAt: string | null;
  expiresAt: string;
  /** For the caller, judged by the server (the S2 rules are never re-implemented in the web). */
  canDecide: boolean;
  blockedReason: string | null;
  canCancel: boolean;
  canReveal: boolean;
}

export const hrApprovalScopes = ["waiting", "pending", "mine", "decided"] as const;
export type HrApprovalScope = (typeof hrApprovalScopes)[number];

export interface HrApprovalsList {
  items: HrChangeRequestView[];
  counts: { waiting: number; pending: number; mine: number };
  nextCursor: string | null;
}

/** The decrypted values, from POST /api/hr/approvals/:id/reveal. Never cached. */
export interface HrRevealedValues {
  before: string | null;
  after: string;
}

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
