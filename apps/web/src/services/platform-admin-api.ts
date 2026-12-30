import axios, { type AxiosRequestConfig } from "axios";
/* TYPE-ONLY, and erased at build: the platform console reads the very same tenant health
   services a workspace's own Maintenance tab does, so a second copy of these shapes could
   only drift out of step with the first. No runtime coupling to the tenant axios client. */
import { BUDDY_PLAN_LATER, BUDDY_PRIVATE_REVIEW, isHrmsModuleReady, type HrmsModule, type OrgPlanAccessPreview, type OrgPlanAccessView, type PlanAccessPreview, type PlanAccessView, type PlanChoice, type PlanExceptions, type PlatformRole } from "@timesheet/shared";
import type { ApiPerformanceOverview, StatusPage, SystemHealthSnapshot } from "./api";
import { askPlatformReason, PLATFORM_REASON_HEADER, PLATFORM_REASON_MIN, reasonRequirementFor } from "./platform-reason";
import { accountGateFromError, type ConsoleAccountGate } from "../lib/platform-console";

/**
 * A completely separate axios instance from services/api.ts's tenant `api` — different base
 * path, different in-memory access token, different refresh endpoint/cookie. A platform-admin
 * session and a tenant user session must never share any client-side state, mirroring how
 * they're kept apart on the server (separate JWT secret, separate cookie path — see
 * apps/api/src/controllers/platform-admin.controller.ts).
 */
const API_BASE_URL = import.meta.env.VITE_API_URL ?? "/api";
const PLATFORM_ADMIN_BASE_URL = `${API_BASE_URL.replace(/\/$/, "")}/platform-admin`;

export const platformAdminApi = axios.create({ baseURL: PLATFORM_ADMIN_BASE_URL, withCredentials: true });

let inMemoryToken: string | null = null;
export function setPlatformAdminAccessToken(token: string | null) {
  inMemoryToken = token;
}

/**
 * Bearer token, and — for the console actions that touch a customer or destroy something — a
 * reason, asked for BEFORE the request leaves the browser.
 *
 * The interceptor is async and that is the point: it suspends the request while the operator
 * types, so every existing call site gets the prompt without knowing it exists. Backing out of the
 * dialog throws, which axios surfaces to the caller's `onError` exactly like a refusal — the
 * action does not happen, which is the correct outcome of "actually, never mind".
 *
 * See services/platform-reason.ts for which routes are on the list and why the server, not this
 * table, is the authority.
 */
platformAdminApi.interceptors.request.use(async (config) => {
  if (inMemoryToken) config.headers.Authorization = `Bearer ${inMemoryToken}`;

  const label = reasonRequirementFor(config.method ?? "get", config.url ?? "");
  if (label && !config.headers[PLATFORM_REASON_HEADER]) {
    const reason = await askPlatformReason(label);
    if (!reason || reason.trim().length < PLATFORM_REASON_MIN) {
      throw new axios.Cancel(`Cancelled — "${label}" is recorded against a customer and needs a reason.`);
    }
    // PERCENT-ENCODED. A header value is ASCII-only, and an operator's sentence is not: an accented
    // customer name, a curly apostrophe, or the em dash this product's own copy is full of makes
    // the browser refuse to send the request at all. The server decodes it back.
    config.headers[PLATFORM_REASON_HEADER] = encodeURIComponent(reason.trim());
  }
  return config;
});

let refreshPromise: Promise<string> | null = null;

async function refreshPlatformAdminAccessToken(): Promise<string> {
  const response = await axios.post<{ accessToken: string }>(`${PLATFORM_ADMIN_BASE_URL}/auth/refresh`, undefined, {
    withCredentials: true
  });
  setPlatformAdminAccessToken(response.data.accessToken);
  return response.data.accessToken;
}

/**
 * Called when the API refuses a request because of an ACCOUNT gate (see lib/platform-console.ts) —
 * registered by the console layout, which re-reads the account so the gate's form replaces the page.
 * A registration rather than an import because the store imports this module.
 */
let accountGateHandler: ((gate: Exclude<ConsoleAccountGate, null>) => void) | null = null;
export function registerPlatformAccountGateHandler(fn: typeof accountGateHandler) {
  accountGateHandler = fn;
}

/**
 * Called when a refresh is refused — the session ended on the server (the console's idle or
 * absolute limit, a revocation, a deactivation). Registered by the layout, which signs the operator
 * out locally and sends them to the sign-in page; without it a lapsed session left the console on
 * screen with every card failing until somebody reloaded.
 */
let sessionEndedHandler: ((message: string | null) => void) | null = null;
export function registerPlatformSessionEndedHandler(fn: typeof sessionEndedHandler) {
  sessionEndedHandler = fn;
}

platformAdminApi.interceptors.response.use(
  (response) => response,
  async (error) => {
    const gate = accountGateFromError(error);
    if (gate) accountGateHandler?.(gate);
    const original = error.config as (AxiosRequestConfig & { _retry?: boolean }) | undefined;
    const url = original?.url ?? "";
    if (error.response?.status !== 401 || !original || original._retry || url.includes("/auth/login") || url.includes("/auth/refresh")) {
      throw error;
    }
    original._retry = true;
    try {
      refreshPromise ??= refreshPlatformAdminAccessToken().finally(() => {
        refreshPromise = null;
      });
      const token = await refreshPromise;
      original.headers = { ...original.headers, Authorization: `Bearer ${token}` };
      return platformAdminApi.request(original);
    } catch (refreshError) {
      setPlatformAdminAccessToken(null);
      const message = (refreshError as { response?: { data?: { message?: unknown } } })?.response?.data?.message;
      sessionEndedHandler?.(typeof message === "string" ? message : null);
      throw refreshError;
    }
  }
);

export type PlanTier = "STARTER" | "TEAM" | "ENTERPRISE";
/** GET /signups — see signup-analytics.service.ts. Addresses never appear except a workspace's owner. */
export interface SignupAnalytics {
  days: 7 | 30 | 90;
  /** PEOPLE, as a cohort: everyone whose first code was sent in the period (`codeSent`), and how many
   *  of them reached each later step — never more than the step before. `existingMembers` verified
   *  only to reach a workspace they already belong to; `refused` were refused before any code. */
  funnel: { codeSent: number; verified: number; existingMembers: number; created: number; joinRequested: number; unavailable: number; refused: number; failed: number };
  byDay: Array<{ day: string; selfServe: number; console: number }>;
  /** Over EVERY self-serve workspace in the period — `recent` is capped, these counts are not. */
  selfServe: { total: number; converted: number };
  recent: Array<{
    orgId: string;
    name: string;
    slug: string;
    domain: string | null;
    ownerEmail: string | null;
    createdAt: string;
    status: OrgStatus;
    planTier: string;
    trialEndsAt: string | null;
    trialDaysLeft: number | null;
    /** trial-conversion.ts#isConverted on the server — the same rule Revenue and retention use. */
    converted: boolean;
    activeSeats: number | null;
  }>;
  failures: Array<{ at: string; domain: string | null; detail: string | null }>;
  topDomains: Array<{ domain: string; attempts: number; created: number; joinRequested: number }>;
}

export interface CompanyDomainClaim {
  domain: string;
  status: string;
  source: "SIGNUP" | "BACKFILL" | "ADMIN" | string;
  createdAt: string;
  organization: { id: string; name: string; slug: string; status: OrgStatus } | null;
}

export interface CompanyDomainBackfillPlan {
  toClaim: Array<{ domain: string; organizationId: string; orgName: string }>;
  conflicts: Array<{ domain: string; orgs: Array<{ id: string; name: string; slug: string }> }>;
  skipped: number;
}

export interface SignupDigestResult {
  sent: boolean;
  reason: string;
  recipients: number;
  counts: { created: number; failed: number; joinRequested: number; refused: number };
}

export type OrgStatus = "PROVISIONING" | "ACTIVE" | "GRACE" | "SUSPENDED" | "ARCHIVED";
export type SsoProvider = "GOOGLE" | "MICROSOFT" | "SAML" | "LDAP";
export type ChatPlatform = "SLACK" | "MICROSOFT_TEAMS" | "GOOGLE_CHAT" | "TELEGRAM";

export interface PlatformAdminUser {
  id: string;
  name: string;
  email: string;
  /**
   * Which of `@timesheet/shared`'s `platformRoles` this operator holds. Used ONLY to decide what
   * the console offers — never as the authorization itself. The server re-reads the role from the
   * database on every single request (see middleware/platform-admin-auth.ts), so a value tampered
   * with here buys a person a menu item and a 403, not access.
   */
  role: PlatformRole;
  /** Whether this account has a second factor enrolled. Drives the nag in Settings. */
  mfaEnabled?: boolean;
  /** True while the account still verifies against the password the control seed ships with. Drives the console banner. */
  usingSeededPassword?: boolean;
  /** A server-side gate, not a nag: while true the API refuses every console route except this
   *  account's own `/auth/*`, and the console shows only the password form. */
  mustChangePassword?: boolean;
  /** PLATFORM_ADMIN_REQUIRE_MFA is on and this OWNER/OPERATOR has no factor: the same kind of gate,
   *  and the console shows only enrolment until it is set up. */
  mfaEnrolmentRequired?: boolean;
}

export interface OrgListRow {
  id: string;
  name: string;
  slug: string;
  status: OrgStatus;
  planTier: PlanTier;
  seatLimitOverride: number | null;
  aiMonthlyBudgetCeilingOverride: string | null;
  suspendedAt: string | null;
  suspendedReason: string | null;
  /** The trial clock and what decides whether it still counts (utils/org-trial.ts). The list route
   *  returns the whole row, so these were always on the wire; only the type is new. */
  trialEndsAt: string | null;
  trialTier: PlanTier | null;
  stripeSubscriptionId: string | null;
  createdAt: string;
  database: { host: string; databaseName: string; migratedAt: string | null; schemaVersion: string | null } | null;
  /** File storage against the effective plan limit (storage phase B). Only the LIST route sends it;
   *  usedBytes is null until the workspace has been counted once. */
  storage?: { usedBytes: number | null; limitBytes: number; countedAt: string | null };
  /** Only the LIST route sends it, and only when true: people there can have private chat devices, so a password reset warns. */
  privateChatPossible?: boolean;
}

export interface OrgDetail extends OrgListRow {
  ssoConfigs: Array<{ provider: SsoProvider; isEnabled: boolean }>;
  /** Microsoft sign-in's exposure (audit C1): null when Microsoft is not switched on. */
  microsoftSignIn?: {
    acceptsAnyDirectory: boolean;
    tenantId: string | null;
    observedDirectories: Array<{ tenantId: string; count: number; firstSeenAt: string; lastSeenAt: string; emailDomains: Array<{ domain: string; count: number }> }>;
  } | null;
  authMethod: { passwordLoginEnabled: boolean; requireSsoOnly: boolean } | null;
}

/** The hint of an entitlement whose module may not be built yet. HRMS_MODULES_NOT_READY in the shared package decides. */
function hintFor(module: HrmsModule, hint: string): string {
  return isHrmsModuleReady(module) ? hint : `Not available yet, so this has no effect. ${hint}`;
}

/**
 * The boolean entitlements a tier carries, in the order the console renders them.
 *
 * Exported as a value so the form is generated from it rather than hand-listed — the previous
 * version typed five fields while the platform enforced twenty-one, and the fifteen it omitted
 * were editable only by a database migration.
 */
export const PLAN_CAPABILITIES = [
  { key: "faceVerificationEnabled", label: "Face (identity) verification", hint: "Enrolling and verifying fail closed without it; enforcement on submissions fails open, so a lapsed plan never locks a workforce out of logging time." },
  { key: "ganttEnabled", label: "Planning & timeline", hint: "Gantt, dependencies, baselines, critical path. Also gates request forms." },
  { key: "resourceMgmtEnabled", label: "Resource management", hint: "Capacity, bookings and the workload board — reads every person's rate and capacity." },
  { key: "approvalsEnabled", label: "Approval chains", hint: "Sequential or parallel approvals on work items, including guest approvers." },
  { key: "proofingEnabled", label: "Proofing", hint: "Pinned annotations on attached images and PDFs." },
  { key: "customWorkflowsEnabled", label: "Custom workflows", hint: "Admin-defined statuses and transitions per ticket type." },
  { key: "aiPmCopilotEnabled", label: "AI PM copilot", hint: "The proposal-based planning copilot. Spends AI budget." },
  { key: "goalsEnabled", label: "Goals / OKRs", hint: "Measured goals with progress. Paired with the Max goals quota." },
  { key: "changeManagementEnabled", label: "Change management", hint: "Raise, assess, approve, schedule and review changes. Paired with Max change policies." },
  { key: "practiceUpdateEnabled", label: "Weekly AI/ML practice update", hint: "The consolidated leadership digest. Gated for what it aggregates — every project, everyone's hours, every open finding — not for what it costs." },
  { key: "attendanceEnabled", label: "Attendance & holidays", hint: "Punch-in, holiday calendars and missed-day reasons. Every workspace still opts in from its own settings." },
  { key: "leaveManagementEnabled", label: "Leave management", hint: "Leave types, balances and approvals. Requires Attendance." },
  { key: "attendanceIntegrationsEnabled", label: "Attendance integrations", hint: "Punches from API keys, signed webhooks, CSV and MCP (biometric devices, HRMS)." },
  { key: "attendanceAiInsightsEnabled", label: "Attendance AI insights", hint: "AI suggestions over attendance aggregates. Spends AI budget." },
  { key: "hrPoliciesEnabled", label: "HR policies", hint: "Work-from-home quota and requests, probation tracking and exit leave encashment. Requires Attendance; encashment also needs Leave." },
  { key: "hrmsCoreEnabled", label: "HRMS core", hint: "HR and HR admin roles, the People area, employee profiles and maker-checker approvals. Every workspace still switches it on in its own settings." },
  { key: "hrmsDocumentsEnabled", label: "HR documents", hint: "Secure per-employee documents, verification, expiry reminders and policy acknowledgements. Requires HRMS core. Paired with HR document storage." },
  { key: "hrmsOnboardingEnabled", label: "Onboarding", hint: "Pre-joiners and joining checklists. Requires HRMS core." },
  { key: "hrmsOffboardingEnabled", label: "Offboarding", hint: "Resignations, notice periods, exit checklists and interviews. Requires HRMS core." },
  { key: "hrmsPayrollEnabled", label: "Payroll hand-off", hint: "Monthly payroll checklists and provider export profiles. No salary calculation. Requires HRMS core and Attendance." },
  { key: "hrmsPositionsEnabled", label: "Positions", hint: "Positions, vacancies, the headcount plan and the company org chart. Requires HRMS core." },
  { key: "hrmsHiringEnabled", label: "Hiring", hint: "Hiring requests, jobs, candidates, referrals and the careers page. Requires HRMS core. Paired with Max open jobs." },
  { key: "hrmsPerformanceEnabled", label: "Performance", hint: hintFor("performance", "Goals, check-ins and review cycles. Requires HRMS core.") },
  { key: "hrmsPerformanceAdvancedEnabled", label: "Performance, advanced", hint: hintFor("performance", "Feedback from colleagues, calibration and improvement plans. Requires Performance.") },
  { key: "hrmsHelpdeskEnabled", label: "HR help", hint: hintFor("helpdesk", "HR cases, answers from policies and private reports. Requires HRMS core.") },
  { key: "hrmsExpensesEnabled", label: "Expenses", hint: hintFor("expenses", "Expense claims, approvals and payment lists. Requires HRMS core.") },
  { key: "hrmsAssetsEnabled", label: "Assets", hint: hintFor("assets", "Company assets and who holds them. Requires HRMS core.") },
  { key: "hrmsPayEnabled", label: "Pay records", hint: hintFor("pay", "Encrypted pay history and pay reviews. No salary calculation. Requires HRMS core.") },
  { key: "hrmsAnnouncementsEnabled", label: "Announcements", hint: hintFor("announcements", "News from HR, with read and confirmed counts. Requires HRMS core.") },
  { key: "hrmsSurveysEnabled", label: "Surveys", hint: hintFor("surveys", "Short surveys, anonymous if wanted. Requires HRMS core.") },
  { key: "hrmsTrainingEnabled", label: "Training", hint: hintFor("training", "Courses, sessions, certificates and a report. Requires HRMS core.") },
  { key: "hrmsBenefitsEnabled", label: "Benefits", hint: hintFor("benefits", "Plans, choices, family cover and a monthly insurer file. Requires HRMS core.") },
  { key: "hrmsLearningEnabled", label: "Learning courses", hint: hintFor("learning", "Lessons, quizzes, paths, certificates and SCORM packages. Requires Training.") },
  { key: "hrmsConnectorsEnabled", label: "Outside services", hint: hintFor("connectors", "Job postings, background checks and signed letters, by hand or through a service. Requires Hiring.") },
  { key: "hrmsSalaryEnabled", label: "Salary and tax", hint: hintFor("salary", "Works out the monthly pay for India. Requires Pay records and Payroll. Never on Starter.") },
  { key: "buddyChatEnabled", label: "Buddy Chat", hint: "Messages between colleagues. Team and Enterprise only. Every workspace still switches it on in its own settings." },
  { key: "buddyGroupsEnabled", label: "Buddy Chat groups", hint: "Requires Buddy Chat." },
  { key: "buddyFilesEnabled", label: "Buddy Chat files", hint: "Requires Buddy Chat." },
  { key: "buddyAiEnabled", label: "Buddy Chat AI help", hint: "Requires Buddy Chat." },
  { key: "buddyInvestigationsEnabled", label: "Buddy Chat investigations", hint: `Requires Buddy Chat.${BUDDY_PLAN_LATER.some((p) => p.key === "investigations") ? " Not available yet, so On has no effect." : ""}` },
  { key: "buddyPrivateEnabled", label: "Private chat", hint: `Requires Buddy Chat.${BUDDY_PRIVATE_REVIEW === null ? " Until an outside team has reviewed it, it works only as a trial on a test server." : ""}` }
] as const;

/** The countable ceilings. `0` means the tier cannot use that resource at all; 1,000,000 is the
 *  shared `UNLIMITED_PLAN_ITEMS` sentinel and renders as "Unlimited". */
export const PLAN_QUOTAS = [
  { key: "maxPortfolios", label: "Max portfolios" },
  { key: "maxRequestForms", label: "Max request forms" },
  { key: "maxBlueprints", label: "Max blueprints" },
  { key: "maxCustomFields", label: "Max custom fields" },
  { key: "maxDashboards", label: "Max dashboards" },
  { key: "maxGoals", label: "Max goals" },
  { key: "maxChangePolicies", label: "Max change policies" },
  { key: "maxOpenJobs", label: "Max open jobs (open or on hold)" },
  { key: "hrDocumentStorageMb", label: "HR document storage (MB)" },
  { key: "storageLimitMb", label: "File storage, all uploads (MB)" },
  { key: "buddyMaxGroupSize", label: "Buddy Chat: largest group (people)" },
  { key: "buddyMaxFileMb", label: "Buddy Chat: largest file (MB)" },
  { key: "buddyStorageMb", label: "Buddy Chat: chat storage (MB)" }
] as const;

export type PlanCapabilityKey = (typeof PLAN_CAPABILITIES)[number]["key"];
export type PlanQuotaKey = (typeof PLAN_QUOTAS)[number]["key"];

export type PlanTierLimitRow = {
  tier: PlanTier;
  /** Sent back with a save: 409 PLAN_TIER_CHANGED when somebody saved since. */
  version: string;
  seatLimit: number;
  aiMonthlyBudgetCeilingUsd: string;
  allowedSsoProviders: Array<SsoProvider>;
  allowedChatPlatforms: Array<ChatPlatform>;
  /** Managed backups. A CEILING on the cadence, not a setting — see the schema's doc comment. */
  backupFrequency: "NONE" | "WEEKLY" | "DAILY" | "HOURLY";
  maxBackupDestinations: number;
  backupPitrEnabled: boolean;
  /** What a seat on this tier COSTS, per month, in minor units. `null` means the tier has no list
   *  price — Enterprise, priced per contract — and is NOT the same thing as 0, which means free.
   *  Every renderer must show "Not set" for null rather than a confident $0. */
  listPricePerSeatMinor: number | null;
  listPriceCurrency: string;
} & Record<PlanCapabilityKey, boolean> &
  Record<PlanQuotaKey, number>;

export interface OrgAnalyticsSummary {
  orgId: string;
  slug: string;
  name: string;
  status: string;
  planTier: string;
  seatCount: number;
  /** Soft-deleted tickets are not counted. */
  ticketCountsByStatus: Record<string, number>;
  /** OPEN + IN_PROGRESS + IN_REVIEW + REOPENED — the server's one "open" rule, shared with the snapshot. */
  ticketsOpen: number;
  ticketsTotal: number;
  aiSpendThisMonthUsd: number;
  /** Outbound mail this month, counts only — every workspace brings its own SMTP, so one org's
   *  credentials expiring is invisible from anywhere else. */
  emailsSentThisMonth: number;
  emailsFailedThisMonth: number;
  /** Adoption of the plan-gated weekly practice update, whose entire output is an email. */
  practiceUpdatesSentThisMonth: number;
  lastActivityAt: string | null;
  reachable: boolean;
}

export interface PlatformAnalytics {
  orgs: OrgAnalyticsSummary[];
  totals: { orgCount: number; seatCount: number; aiSpendThisMonthUsd: number };
}

/**
 * A sign-in either completes or asks for a second factor. Modelled as a union so a caller cannot
 * read `accessToken` off a challenge response without TypeScript objecting — the whole security
 * property here is that no session exists until the code is verified.
 */
export type PlatformAdminLoginResponse =
  | { mfaRequired: true; challengeToken: string; expiresInSeconds: number }
  | { mfaRequired?: false; accessToken: string; admin: PlatformAdminUser };

export interface PlatformAdminMfaStatus {
  enabled: boolean;
  enrolledAt: string | null;
  recoveryCodesRemaining: number;
}

export const platformAdminAuthApi = {
  login: async (email: string, password: string) => (await platformAdminApi.post<PlatformAdminLoginResponse>("/auth/login", { email, password })).data,
  /** Act two. `recovery` swaps the authenticator code for one of the single-use recovery codes. */
  verifyMfa: async (challengeToken: string, code: string, recovery = false) =>
    (await platformAdminApi.post<{ accessToken: string; admin: PlatformAdminUser; usedRecoveryCode: boolean }>("/auth/login/totp", { challengeToken, code, recovery }))
      .data,
  refresh: refreshPlatformAdminAccessToken,
  me: async () => (await platformAdminApi.get<PlatformAdminUser>("/auth/me")).data,
  logout: async () => platformAdminApi.post("/auth/logout"),
  /** Re-verifies the current password server-side; every OTHER console session is revoked on success. */
  changePassword: async (currentPassword: string, newPassword: string) =>
    (await platformAdminApi.post<{ otherSessionsRevoked: number; usingSeededPassword: false }>("/auth/change-password", { currentPassword, newPassword })).data,

  mfaStatus: async () => (await platformAdminApi.get<PlatformAdminMfaStatus>("/auth/mfa")).data,
  /** Mints the secret and returns the `otpauth://` URI to render as a QR code. Nothing is switched
   *  on until `mfaConfirm` proves a code from it. */
  mfaBegin: async () => (await platformAdminApi.post<{ secret: string; otpauthUri: string }>("/auth/mfa/begin")).data,
  mfaConfirm: async (code: string) => (await platformAdminApi.post<{ recoveryCodes: string[] }>("/auth/mfa/confirm", { code })).data,
  /** Needs the factor itself as well as the password — a current code, or a recovery code with `recovery`. */
  mfaDisable: async (currentPassword: string, code: string, recovery = false) =>
    (await platformAdminApi.post<{ mfaEnabled: false }>("/auth/mfa/disable", { currentPassword, code, recovery })).data
};

export interface ProvisionOrgResult {
  organizationId: string;
  databaseName: string;
  schemaVersion: string;
  /** The sign-in address the welcome email carries — null only if the org row vanished mid-flight. */
  url: string | null;
  /** False when provisioning succeeded but the welcome mail did not send — hand the link over by hand. */
  welcomeSent: boolean;
  /** The owner's company-domain claim. A `conflict` is not a failure: the workspace is provisioned,
   *  and which workspace the company's people are sent to is settled on Company domains. */
  domainClaim?:
    | { outcome: "claimed" | "already-held"; domain: string }
    | { outcome: "conflict"; domain: string; heldBy: { id: string; name: string; slug: string } }
    | { outcome: "none"; domain: null }
    | { outcome: "error"; domain: null; detail: string };
}

export interface ResetAdminPasswordResult {
  orgSlug: string;
  email: string;
  name: string;
  /** Shown once; the server keeps only a hash. */
  temporaryPassword: string;
  url: string;
  message: string;
}

export const platformAdminOrgApi = {
  list: async () => (await platformAdminApi.get<OrgListRow[]>("/organizations")).data,
  get: async (id: string) => (await platformAdminApi.get<OrgDetail>(`/organizations/${id}`)).data,
  create: async (payload: { name: string; slug: string; planTier: PlanTier }) =>
    (await platformAdminApi.post<OrgListRow>("/organizations", payload)).data,
  /** The rescue for a workspace whose only super admin is locked out — issues a one-time password
   *  for an EXISTING super admin of that workspace. Never creates an account. */
  resetAdminPassword: async (id: string, email: string) =>
    (await platformAdminApi.post<ResetAdminPasswordResult>(`/organizations/${id}/reset-admin-password`, { email })).data,
  /** Physically provisions a PROVISIONING org's database — see provisioning.service.ts. */
  provision: async (id: string, payload: { adminEmail: string; adminName: string; adminPassword: string }) =>
    (await platformAdminApi.post<ProvisionOrgResult>(`/organizations/${id}/provision`, payload)).data,
  update: async (
    id: string,
    payload: Partial<{
      name: string;
      planTier: PlanTier;
      status: OrgStatus;
      suspendedReason: string | null;
      seatLimitOverride: number | null;
      aiMonthlyBudgetCeilingOverride: number | null;
      /** Extends a trial that is still a trial, to this ISO moment. Setting a paid `planTier` instead
       *  ENDS the trial — the API refuses both in one edit. */
      trialEndsAt: string;
    }>
  ) => (await platformAdminApi.patch<OrgListRow>(`/organizations/${id}`, payload)).data,

  /* --- Custom domains (3.6.1) ---------------------------------------------------------------
     The table and the routing shipped with 3.6.0; this is the half that makes them reachable.
     An unverified row is inert — `resolveCustomDomainSlug` only reads verified ones — so listing
     and creating are safe operations and only `verify` changes what traffic does. */
  listDomains: async (id: string) =>
    (await platformAdminApi.get<{ domains: OrgDomainRow[]; rootDomain: string | null }>(`/organizations/${id}/domains`)).data,
  addDomain: async (id: string, domain: string) =>
    (await platformAdminApi.post<OrgDomainRow>(`/organizations/${id}/domains`, { domain })).data,
  verifyDomain: async (id: string, domainId: string) =>
    (await platformAdminApi.post<OrgDomainRow>(`/organizations/${id}/domains/${domainId}/verify`)).data,
  removeDomain: async (id: string, domainId: string) => {
    await platformAdminApi.delete(`/organizations/${id}/domains/${domainId}`);
  },

  /** How this deployment turns a hostname into a workspace, and what setting ROOT_DOMAIN would
   *  change. A read-only dry run for a switch that cannot be flipped back quietly. */
  routing: async () => (await platformAdminApi.get<RoutingReadout>("/routing")).data
};

export const platformAdminPlanTierApi = {
  list: async () => (await platformAdminApi.get<PlanTierLimitRow[]>("/plan-tier-limits")).data,
  update: async (
    tier: PlanTier,
    payload: Partial<
      {
        seatLimit: number;
        aiMonthlyBudgetCeilingUsd: number;
        allowedSsoProviders: Array<SsoProvider>;
        allowedChatPlatforms: Array<ChatPlatform>;
        listPricePerSeatMinor: number | null;
        listPriceCurrency: string;
      } & Record<PlanCapabilityKey, boolean> &
        Record<PlanQuotaKey, number>
    > & { version: string }
  ) => (await platformAdminApi.patch<PlanTierLimitRow>(`/plan-tier-limits/${tier}`, payload)).data
};

export const platformAdminAnalyticsApi = {
  /** One sweep answers repeat views for a minute on the server; `fresh` asks for a new one. */
  get: async (fresh = false) => (await platformAdminApi.get<PlatformAnalytics>("/analytics", { params: fresh ? { fresh: 1 } : undefined })).data
};

/** Platform-wide Stripe configuration — see platform-admin.controller.ts's Billing section. */
export const platformAdminBillingApi = {
  get: async () =>
    (
      await platformAdminApi.get<{
        secretKeySet: boolean;
        webhookSigningSecretSet: boolean;
        priceIdTeam: string | null;
        priceIdEnterprise: string | null;
      }>("/billing-settings")
    ).data,
  update: async (payload: Partial<{ secretKey: string; webhookSigningSecret: string; priceIdTeam: string | null; priceIdEnterprise: string | null }>) =>
    (
      await platformAdminApi.patch<{
        secretKeySet: boolean;
        webhookSigningSecretSet: boolean;
        priceIdTeam: string | null;
        priceIdEnterprise: string | null;
      }>("/billing-settings", payload)
    ).data
};

export interface OrgDomainRow {
  id: string;
  domain: string;
  verified: boolean;
  verifiedAt: string | null;
  lastCheckedAt: string | null;
  lastCheckError: string | null;
  /** The DNS record the customer publishes, spelled out so it can be shown verbatim. */
  recordName: string;
  recordValue: string;
}

export interface RoutingReadout {
  mode: "single-org" | "multi-org";
  rootDomain: string | null;
  defaultOrgSlug: string;
  appBaseUrl: string;
  apexServes: string;
  organizations: Array<{
    slug: string;
    name: string;
    status: string;
    customDomain: string | null;
    url: string;
    urlIfRootDomainSet: string | null;
  }>;
}


/* ================================================================================================
 * 3.12.0 — the console's second half: overview, platform mail, platform email templates, the
 * trial retention programme, customer feedback, the control-plane audit trail and platform-admin
 * accounts. Backed by controllers/platform-admin-console.controller.ts.
 * ============================================================================================== */

export interface PlatformOverview {
  orgs: { total: number; byStatus: Record<string, number>; byTier: Record<string, number>; trialsActive: number; signups30: { selfServe: number; console: number }; deletedUnderPolicy: number };
  retention: { enabled: boolean; autoDeleteEnabled: boolean; inProgramme: number; dueSoon: number; held: number };
  email: { sent30: number; failed30: number; skipped30: number; configured: boolean; source: "database" | "env" };
  feedback: { count: number; avgRating: number | null };
  /** Self-serve apart from console-made, oldest week first (signup-analytics.service.ts#overviewSignups). */
  signupsByWeek: Array<{ week: string; selfServe: number; console: number }>;
  recentActivity: PlatformAuditRow[];
}

export interface PlatformAuditRow {
  id: string;
  actorType: string;
  actorLabel: string | null;
  action: string;
  entity: string;
  entityId: string | null;
  metadata: Record<string, unknown> | null;
  /**
   * WHY the operator said they did it, captured at the moment of the action by
   * `requirePlatformReason`. The route has always returned it — the whole row is sent — and this
   * type simply never declared it. Null on the rows written by workers and by customers, which
   * genuinely have no operator to ask.
   *
   * Not shown in the console's audit TABLE (five columns already fill the width) but it is the most
   * valuable field in the CSV export, which is where an audit trail actually gets reviewed.
   */
  reason?: string | null;
  createdAt: string;
}

export type SignupNotifyMode = "DAILY" | "EACH" | "OFF";

/** The deployment's self-serve signup policy — see platform-signup.service.ts. */
export interface PlatformSignupSettingsView {
  settings: {
    enabled: boolean;
    blockedDomains: string[];
    /** "DAILY" (the default) | "EACH" | "OFF" — how operators hear about signups. */
    notifyMode: SignupNotifyMode;
    /** Days before an unanswered join request expires; 1–90, default 14. */
    joinRequestTtlDays: number;
    updatedBy: string | null;
    updatedAt: string | null;
  };
  /** Whether signup is ACTUALLY open — the switch can be on while this says closed (no ROOT_DOMAIN). */
  availability: { open: true } | { open: false; reason: "disabled" | "single-org" | "unavailable" };
  rootDomainConfigured: boolean;
  /** Sizes of the built-in lists, so the card can say what is refused before any domain is added. */
  builtInBlocked?: { personal: number; temporary: number };
}

export interface PlatformMailSettings {
  host: string;
  port: number;
  secure: boolean;
  user: string;
  passwordSet: boolean;
  fromAddress: string;
  replyTo: string;
  /** Where a contact-form notification goes. Empty means "the shipped default". */
  salesInboxAddress: string;
  /** The address that would actually be used, so the field can say what leaving it blank means. */
  salesInboxEffective: string;
  updatedAt: string | null;
  effective: { configured: boolean; source: "database" | "env"; host: string | null; port: number; secure: boolean; user: string | null; from: string; replyTo: string | null };
}

export interface PlatformEmailTemplateRow {
  key: string;
  group: string;
  description: string;
  variables: string[];
  hasOverride: boolean;
  enabled: boolean;
  subject: string | null;
  bodyHtml: string | null;
  defaultSubject: string;
  defaultHtml: string;
  missingVariables: string[];
  sent30: number;
  failed30: number;
  updatedAt: string | null;
  updatedById: string | null;
}

export interface PlatformEmailLogRow {
  id: string;
  to: string;
  subject: string;
  templateKey: string;
  status: "SENT" | "FAILED" | "SKIPPED";
  errorMessage: string | null;
  dayMarker: string | null;
  isTest: boolean;
  createdAt: string;
  organizationId: string | null;
  organization: { name: string; slug: string } | null;
}

export interface PlatformRateRow {
  sent: number;
  failed: number;
  skipped: number;
  test: number;
  /** sent / (sent + failed). Skipped is excluded — see the service. Null until something settles. */
  successRate: number | null;
  lastSentAt: string | null;
}

export interface PlatformEmailAnalytics {
  /** Echo of the window that was MEASURED, not the one that was asked for. */
  from: string;
  to: string;
  windowDays: number;
  totals: PlatformRateRow;
  perDay: Array<{ day: string; sent: number; failed: number; skipped: number }>;
  perTemplate: Array<PlatformRateRow & { key: string; group: string }>;
  perDomain: Array<PlatformRateRow & { domain: string; topFailures: Array<{ reason: string; count: number }> }>;
  perTenant: Array<PlatformRateRow & { organizationId: string | null; name: string; slug: string | null; status: OrgStatus | null; markers: string[] }>;
  failureReasons: Array<{ reason: string; count: number; lastAt: string }>;
  domainsTruncated: boolean;
}

export interface RetentionSettings {
  enabled: boolean;
  feedbackDay: number;
  reminderDays: number[];
  retentionDays: number;
  autoDeleteEnabled: boolean;
  snapshotDir: string | null;
  updatedAt: string | null;
}

export type DeletionBlocker = "not-in-programme" | "converted" | "status" | "not-yet" | "hold" | "auto-delete-off" | "final-notice-pending" | "final-notice-today";

export interface RetentionPlan {
  inProgramme: boolean;
  converted: boolean;
  stage: "none" | "trial" | "lapsed" | "converted" | "deleted";
  daysIntoTrial: number | null;
  daysSinceTrialEnd: number | null;
  deleteAt: string | null;
  daysUntilDeletion: number | null;
  sent: Record<string, string>;
  due: string[];
  superseded: string[];
  finalMarker: string;
  nextMarker: { marker: string; at: string } | null;
  deletionDue: boolean;
  deletionBlockedBy: DeletionBlocker | null;
}

export interface RetentionQueueRow {
  id: string;
  name: string;
  slug: string;
  status: OrgStatus;
  planTier: PlanTier;
  trialTier: PlanTier | null;
  ownerEmail: string | null;
  trialStartedAt: string | null;
  trialEndsAt: string | null;
  retentionHold: boolean;
  retentionDeletedAt: string | null;
  feedbackCount: number;
  lastEmail: { organizationId: string; templateKey: string; status: string; createdAt: string; dayMarker: string | null } | null;
  plan: RetentionPlan;
}

export interface RetentionTickResult {
  enabled: boolean;
  dryRun: boolean;
  now: string;
  sent: Array<{ org: string; marker: string; to: string | null }>;
  failed: Array<{ org: string; marker: string; error: string }>;
  superseded: Array<{ org: string; marker: string }>;
  deleted: Array<{ org: string; databaseName: string | null }>;
  held: Array<{ org: string; blockedBy: DeletionBlocker | null }>;
  wouldSend: Array<{ org: string; marker: string }>;
  wouldDelete: Array<{ org: string }>;
}

export interface TrialFeedbackRow {
  id: string;
  organizationId: string;
  stage: string;
  rating: number;
  liked: string | null;
  missing: string | null;
  wouldReturn: string | null;
  comment: string | null;
  createdAt: string;
  organization: { name: string; slug: string; status: OrgStatus; planTier: PlanTier };
}

export interface TrialFeedbackAnalytics {
  count: number;
  avgRating: number | null;
  /** How many answers carried WORDS, not only a score — the response rate on the part that matters. */
  withWords: number;
  distribution: Array<{ rating: number; count: number }>;
  wouldReturn: Array<{ answer: string; count: number }>;
  stages: Array<{ stage: string; count: number; avgRating: number | null; wouldReturn: number }>;
  byStatus: Array<{ status: OrgStatus; count: number; avgRating: number | null }>;
  byTier: Array<{ tier: PlanTier; count: number; avgRating: number | null }>;
  /** India's months (the platform's zone), oldest first, labelled with the month they cover. */
  monthly: Array<{ month: string; count: number; avgRating: number | null }>;
  /** The newest answers, verbatim — capped. Every count above is over ALL answers. */
  rows: TrialFeedbackRow[];
  /** True when there are more answers than `rows` lists. */
  rowsTruncated: boolean;
}

/* ------------------------------------------------------------------------------------------ *
 * Sales leads (4.0.0) — what the public contact form captured, and where the conversation got to.
 * ------------------------------------------------------------------------------------------ */

export type SalesLeadStatus = "NEW" | "CONTACTED" | "QUALIFIED" | "WON" | "LOST";

export interface SalesLeadRow {
  id: string;
  name: string;
  email: string;
  company: string;
  role: string | null;
  country: string | null;
  phone: string | null;
  teamSize: string;
  deploymentInterest: string;
  timeline: string;
  /** A JSON column: an array of interest codes, but typed honestly because the server sends JSON. */
  interests: unknown;
  message: string;
  /** A personal email domain. Shown, never acted on — see apps/api/src/utils/free-mail-domains.ts. */
  isFreeMailDomain: boolean;
  sourcePage: string | null;
  referrer: string | null;
  utmSource: string | null;
  utmMedium: string | null;
  utmCampaign: string | null;
  status: SalesLeadStatus;
  ownerLabel: string | null;
  notes: string | null;
  contactedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface SalesLeadListing {
  count: number;
  counts: Record<SalesLeadStatus, number>;
  freeMailCount: number;
  newThisWeek: number;
  statuses: SalesLeadStatus[];
  rows: SalesLeadRow[];
}

export interface PlatformAuditPage {
  rows: PlatformAuditRow[];
  total: number;
  page: number;
  limit: number;
  pages: number;
  entities: Array<{ entity: string; count: number }>;
}

export interface PlatformSessionRow {
  id: string;
  userAgent: string | null;
  ipAddress: string | null;
  createdAt: string;
  expiresAt: string;
  refreshRotatedAt: string | null;
  current: boolean;
}

export interface PlatformSessionPage {
  rows: PlatformSessionRow[];
  total: number;
  page: number;
  limit: number;
  pages: number;
}

export interface SnapshotFile {
  /** The file name, which is also the API's id. Never a path. */
  id: string;
  slug: string | null;
  organizationId: string | null;
  organizationName: string | null;
  /** True when that workspace exists and currently has NO database — i.e. this can be restored. */
  restorable: boolean;
  bytes: number;
  createdAt: string;
  modifiedAt: string;
}

export interface SnapshotListing {
  configured: boolean;
  directory: string | null;
  problem: string | null;
  totalBytes: number;
  files: SnapshotFile[];
  tools: { mysqldump: boolean; mysql: boolean; mysqldumpPath: string; mysqlPath: string };
}

export interface PlatformAdminAccountRow {
  id: string;
  email: string;
  name: string;
  status: "ACTIVE" | "INACTIVE";
  role: PlatformRole;
  mfaEnabled: boolean;
  createdAt: string;
  lastLoginAt: string | null;
  /** Doubles as "could this person countersign right now" — see the handler's comment. */
  liveSessions: number;
}

/** What a two-person action returns INSTEAD of doing the thing. 202, not 200. */
export interface PlatformActionQueued {
  pending: true;
  requestId: string;
  action: string;
  label: string;
  expiresAt: string;
  approvers: { id: string; name: string; email: string; liveSessions: number }[];
  message: string;
}

export interface PendingPlatformActionRow {
  id: string;
  action: string;
  label: string;
  route: string;
  method: string;
  params: Record<string, string>;
  body: Record<string, unknown>;
  reason: string;
  requestedByLabel: string;
  requestedAt: string;
  status: "PENDING" | "APPROVED" | "REJECTED" | "EXPIRED" | "FAILED";
  expiresAt: string;
  expired: boolean;
  approvedByLabel: string | null;
  approvedAt: string | null;
  resolutionNote: string | null;
  /** The console hides the Approve button on your own request. The server refuses it regardless. */
  isMine: boolean;
}

export const platformAdminConsoleApi = {
  overview: async () => (await platformAdminApi.get<PlatformOverview>("/overview")).data,

  mailSettings: async () => (await platformAdminApi.get<PlatformMailSettings>("/mail-settings")).data,
  updateMailSettings: async (payload: { host: string; port: number; secure: boolean; user?: string; password?: string; clearPassword?: boolean; fromAddress?: string; replyTo?: string; salesInboxAddress?: string }) =>
    (await platformAdminApi.put<{ ok: true; updatedAt: string; effective: PlatformMailSettings["effective"] }>("/mail-settings", payload)).data,
  signupSettings: async () => (await platformAdminApi.get<PlatformSignupSettingsView>("/signup/settings")).data,
  updateSignupSettings: async (payload: {
    enabled?: boolean;
    notifyMode?: SignupNotifyMode;
    joinRequestTtlDays?: number;
    blockedDomains?: string[] | string;
  }) =>
    (await platformAdminApi.put<PlatformSignupSettingsView>("/signup/settings", payload)).data,
  testMail: async (to: string) => (await platformAdminApi.post<{ sent: true; to: string; emailLogId: string | null }>("/mail-settings/test", { to })).data,

  emailTemplates: async () => (await platformAdminApi.get<PlatformEmailTemplateRow[]>("/email-templates")).data,
  saveEmailTemplate: async (key: string, payload: { subject: string; bodyHtml: string; enabled?: boolean }) =>
    (await platformAdminApi.put(`/email-templates/${encodeURIComponent(key)}`, payload)).data,
  revertEmailTemplate: async (key: string) => platformAdminApi.delete(`/email-templates/${encodeURIComponent(key)}`),
  previewEmailTemplate: async (key: string, draft?: { subject?: string; bodyHtml?: string; vars?: Record<string, string> }) =>
    (await platformAdminApi.post<{ subject: string; html: string; sample: Record<string, string> }>(`/email-templates/${encodeURIComponent(key)}/preview`, draft ?? {})).data,
  testEmailTemplate: async (key: string, to: string) =>
    (await platformAdminApi.post<{ sent: true; to: string; subject: string; emailLogId: string | null }>(`/email-templates/${encodeURIComponent(key)}/test`, { to })).data,
  emailTemplateLog: async (key: string) => (await platformAdminApi.get<PlatformEmailLogRow[]>(`/email-templates/${encodeURIComponent(key)}/log`)).data,

  emailLog: async (params?: { status?: string; orgId?: string; limit?: number }) => (await platformAdminApi.get<PlatformEmailLogRow[]>("/email-log", { params })).data,
  /** `redacted` names the one-time credentials blanked out of the stored body (signup codes, retention links). */
  emailLogEntry: async (id: string) =>
    (await platformAdminApi.get<PlatformEmailLogRow & { html: string | null; metadata: Record<string, unknown> | null; redacted?: string[] }>(`/email-log/${id}`)).data,
  resendEmail: async (id: string) => (await platformAdminApi.post<{ sent: true; emailLogId: string | null }>(`/email-log/${id}/resend`)).data,
  emailAnalytics: async (range?: { from?: string; to?: string }) =>
    (await platformAdminApi.get<PlatformEmailAnalytics>("/email-analytics", { params: range })).data,

  retention: async () => (await platformAdminApi.get<{ settings: RetentionSettings; markers: string[]; queue: RetentionQueueRow[] }>("/retention")).data,
  /** A change that loosens the policy (shorter window, less notice, auto-delete on, no snapshot) is
   *  QUEUED for a second owner and comes back as a 202 `PlatformActionQueued`; anything else applies. */
  updateRetentionSettings: async (patch: Partial<Omit<RetentionSettings, "updatedAt">>) =>
    (await platformAdminApi.put<RetentionSettings | PlatformActionQueued>("/retention/settings", patch)).data,
  runRetention: async (body: { dryRun?: boolean; simulateNow?: string }) => (await platformAdminApi.post<RetentionTickResult>("/retention/run", body)).data,
  setRetentionHold: async (orgId: string, hold: boolean) => (await platformAdminApi.post<{ id: string; slug: string; retentionHold: boolean }>(`/retention/${orgId}/hold`, { hold })).data,
  sendRetentionMarker: async (orgId: string, marker: string) =>
    (await platformAdminApi.post<{ ok: boolean; status: string; marker: string; to: string | null; subject?: string }>(`/retention/${orgId}/send/${encodeURIComponent(marker)}`)).data,
  /** Two-person: answers 202 with a QUEUED request (see `isQueuedForApproval`), never the deletion
   *  itself — that only happens when another owner approves it on the Approvals page. */
  deleteUnderPolicy: async (orgId: string, confirmSlug: string) =>
    (
      await platformAdminApi.post<
        { deleted: boolean; databaseName: string | null; snapshot?: { taken: boolean; path?: string; reason?: string }; confirmationSent?: boolean } | PlatformActionQueued
      >(`/retention/${orgId}/delete`, { confirmSlug })
    ).data,

  feedback: async () => (await platformAdminApi.get<TrialFeedbackAnalytics>("/feedback")).data,
  /** The Signups page — funnel, self-serve vs console by day, recent workspaces, failures, domains. */
  signups: async (days: 7 | 30 | 90) => (await platformAdminApi.get<SignupAnalytics>("/signups", { params: { days } })).data,
  /** The daily signup summary, now. `dryRun` reports what would go out and claims nothing. */
  /** Company domains — which workspace strangers from a company are sent to. */
  companyDomains: async () => (await platformAdminApi.get<CompanyDomainClaim[]>("/company-domains")).data,
  /** Point a domain at a workspace, taking it from another if held. Asks for a reason (platform-reason.ts). */
  assignCompanyDomain: async (domain: string, organizationId: string) =>
    (await platformAdminApi.post<CompanyDomainClaim[]>("/company-domains", { domain, organizationId })).data,
  releaseCompanyDomain: async (domain: string) => platformAdminApi.delete(`/company-domains/${encodeURIComponent(domain)}`),
  backfillPreview: async () => (await platformAdminApi.post<{ dryRun: true; plan: CompanyDomainBackfillPlan }>("/company-domains/backfill", { dryRun: true })).data.plan,
  backfillApply: async () => (await platformAdminApi.post<{ dryRun: false; result: { claimed: number; conflicts: number } }>("/company-domains/backfill", { dryRun: false })).data.result,
  runSignupDigest: async (dryRun: boolean) => (await platformAdminApi.post<SignupDigestResult>("/signups/digest/run", { dryRun })).data,

  salesLeads: async () => (await platformAdminApi.get<SalesLeadListing>("/sales-leads")).data,
  /** Pipeline only. Nothing the customer submitted is editable — see the handler's comment. */
  updateSalesLead: async (id: string, patch: { status?: SalesLeadStatus; ownerLabel?: string | null; notes?: string | null }) =>
    (await platformAdminApi.patch<SalesLeadRow>(`/sales-leads/${encodeURIComponent(id)}`, patch)).data,

  audit: async (params?: { entity?: string; actorType?: string; limit?: number; page?: number }) =>
    (await platformAdminApi.get<PlatformAuditPage>("/audit", { params })).data,

  admins: async () => (await platformAdminApi.get<PlatformAdminAccountRow[]>("/admins")).data,
  /** Two-person: this returns a QUEUED request, not an account. The temporary password comes back
   *  to whoever approves it, which is why there is no password in this response type. */
  createAdmin: async (payload: { email: string; name: string; role: PlatformRole }) =>
    (await platformAdminApi.post<PlatformActionQueued>("/admins", payload)).data,
  /** DEACTIVATING is immediate — it is how a compromised credential gets cut off, and making that
   *  wait for a second operator would be protecting the attacker. REACTIVATING is queued (202): it
   *  hands an account its power back, and comes back with a fresh temporary password on approval. */
  setAdminStatus: async (id: string, status: "ACTIVE" | "INACTIVE") =>
    (await platformAdminApi.patch<{ id: string; status: string; role: PlatformRole } | PlatformActionQueued>(`/admins/${id}`, { status })).data,
  /** Two-person, unlike the status change above: a promotion to OWNER hands somebody the ability
   *  to grant themselves anything. */
  setAdminRole: async (id: string, role: PlatformRole) => (await platformAdminApi.patch<PlatformActionQueued>(`/admins/${id}`, { role })).data,

  approvals: async (limit = 50) => (await platformAdminApi.get<{ rows: PendingPlatformActionRow[] }>("/governance/requests", { params: { limit } })).data.rows,
  approveRequest: async (id: string) =>
    (await platformAdminApi.post<{ approved: true; requestId: string; action: string; result: unknown }>(`/governance/requests/${encodeURIComponent(id)}/approve`)).data,
  rejectRequest: async (id: string, note: string) =>
    (await platformAdminApi.post<{ rejected: true; requestId: string }>(`/governance/requests/${encodeURIComponent(id)}/reject`, { note })).data,
  sessions: async (params?: { page?: number; limit?: number }) => (await platformAdminApi.get<PlatformSessionPage>("/auth/sessions", { params })).data,
  endSession: async (id: string) => platformAdminApi.delete(`/auth/sessions/${id}`),
  /** Ends every session except the caller's own — the "a machine I no longer have" button. */
  revokeOtherSessions: async () => (await platformAdminApi.post<{ revoked: number }>("/auth/sessions/revoke-others")).data,

  backups: async () => (await platformAdminApi.get<SnapshotListing>("/backups")).data,
  /**
   * A BLOB, not an `<a href>`, for the reason written on `timesheetReportApi.download`: the route is
   * authenticated with the in-memory bearer token, and a plain link carries no Authorization
   * header — the console's refresh cookie is path-scoped to `/auth`, so it would not rescue it
   * either. A link here downloads a 401 page named `<slug>.sql`, which is the worst possible
   * failure: it looks like it worked.
   */
  downloadBackup: async (id: string) =>
    (await platformAdminApi.get(`/backups/${encodeURIComponent(id)}/download`, { responseType: "blob" })).data as Blob,
  /** Two-person, like the deletion: a 202 QUEUED request, not a restore. */
  restoreBackup: async (id: string, organizationId: string, confirmSlug: string) =>
    (
      await platformAdminApi.post<{ restored: true; organizationId: string; slug: string; databaseName: string; status: string } | PlatformActionQueued>(
        `/backups/${encodeURIComponent(id)}/restore`,
        { organizationId, confirmSlug }
      )
    ).data,
  /** Two-person: a 202 QUEUED request, not a deletion. */
  deleteBackup: async (id: string) => (await platformAdminApi.delete<{ deleted: true; id: string } | PlatformActionQueued>(`/backups/${encodeURIComponent(id)}`)).data
};

/** The public doors a retention email opens. Cross-tenant; no auth; the token is the credential. */
export const platformPublicApi = {
  feedbackInfo: async (token: string) => (await axios.get<{ workspace: string; stage: string; alreadySubmitted: boolean }>(`${API_BASE_URL.replace(/\/$/, "")}/public/trial-feedback/${encodeURIComponent(token)}`)).data,
  submitFeedback: async (token: string, body: { rating: number; liked?: string; missing?: string; wouldReturn?: "yes" | "maybe" | "no"; comment?: string }) =>
    (await axios.post<{ ok: true }>(`${API_BASE_URL.replace(/\/$/, "")}/public/trial-feedback/${encodeURIComponent(token)}`, body)).data,
  reactivateInfo: async (token: string) =>
    (await axios.get<{ workspace: string; slug: string; url: string; status: OrgStatus; alreadyActive: boolean; eligible: boolean; deleteDate: string | null }>(`${API_BASE_URL.replace(/\/$/, "")}/public/reactivate/${encodeURIComponent(token)}`)).data,
  reactivate: async (token: string) => (await axios.post<{ restored: boolean; alreadyActive: boolean; url: string }>(`${API_BASE_URL.replace(/\/$/, "")}/public/reactivate/${encodeURIComponent(token)}`)).data
};

/** What the public contact form posts. Mirrors the schema in controllers/sales-lead.controller.ts. */
export interface SalesLeadSubmission {
  name: string;
  email: string;
  company: string;
  role?: string;
  country?: string;
  phone?: string;
  teamSize: string;
  deploymentInterest: string;
  timeline: string;
  interests?: string[];
  message: string;
  sourcePage?: string;
  referrer?: string;
  utmSource?: string;
  utmMedium?: string;
  utmCampaign?: string;
  /** The honeypot. Always sent, always empty — a bot that fills it in is dropped in silence. */
  website?: string;
  /** How long the form was on screen, measured on a monotonic clock. See MIN_FILL_MS on the server. */
  elapsedMs?: number;
}

/**
 * The contact form's door. Bare `axios` and its OWN mount rather than the `/public` family above:
 * this one carries no token, has no prior relationship with the caller, and is rate-limited far
 * more tightly (see app.ts). `withCredentials` is deliberately absent — there is no session here
 * and a signed-in visitor's cookies have no business on a marketing form.
 */
export const salesLeadApi = {
  submit: async (body: SalesLeadSubmission) =>
    (await axios.post<{ received: true; responseWindow: string }>(`${API_BASE_URL.replace(/\/$/, "")}/contact`, body)).data
};

/* ================================================================================================
 * Managed backups (3.14.0) — the tier entitlement, destinations, per-workspace schedules, the runs
 * they produce, and the retention rules that prune them.
 * ============================================================================================== */

export type BackupFrequency = "NONE" | "WEEKLY" | "DAILY" | "HOURLY";
export type BackupDestinationKind = "LOCAL" | "S3" | "AZURE_BLOB" | "GOOGLE_DRIVE" | "ONEDRIVE" | "SFTP";
export type BackupRetentionMode = "COUNT" | "AGE" | "GFS";
export type BackupRunKind = "SCHEDULED" | "MANUAL" | "PRE_DELETE" | "TEST_RESTORE";
export type BackupRunStatus = "RUNNING" | "SUCCEEDED" | "FAILED" | "SKIPPED";

export interface DestinationFieldSpec {
  key: string;
  label: string;
  hint?: string;
  /** Write-only: sent on save, never returned. The console shows whether it is SET, never its value. */
  secret?: boolean;
  optional?: boolean;
  placeholder?: string;
}

export interface BackupDestinationRow {
  id: string;
  name: string;
  kind: BackupDestinationKind;
  /** null = platform-owned; any workspace's policy may point at it. */
  organizationId: string | null;
  organizationName: string | null;
  config: Record<string, string>;
  prefix: string | null;
  isDefault: boolean;
  /** Which secret fields have a value stored — never the values. */
  secretsSet: Record<string, boolean>;
  lastTestedAt: string | null;
  lastTestStatus: string | null;
  lastTestMessage: string | null;
  runCount: number;
}

export interface BackupPolicyRow {
  id: string;
  enabled: boolean;
  frequency: BackupFrequency;
  hourUtc: number;
  dayOfWeek: number;
  destinationId: string | null;
  destinationName: string | null;
  retentionMode: BackupRetentionMode;
  keepCount: number;
  keepDays: number;
  gfsDaily: number;
  gfsWeekly: number;
  gfsMonthly: number;
  gfsYearly: number;
  alertEmails: string | null;
  hasAlertWebhook: boolean;
  alertOnSuccess: boolean;
  alertOnFailure: boolean;
  lastRunAt: string | null;
  lastStatus: BackupRunStatus | null;
  nextRunAt: string | null;
  /** Recomputed server-side, so a stale stored value is never shown. */
  projectedNextRunAt: string | null;
  /** The tier no longer permits what this policy asks for — the scheduler will clamp it. */
  overTier: boolean;
}

export interface BackupWorkspaceRow {
  organizationId: string;
  name: string;
  slug: string;
  status: OrgStatus;
  planTier: PlanTier;
  trialTier: PlanTier | null;
  hasDatabase: boolean;
  entitlement: { tier: PlanTier; frequency: BackupFrequency; maxDestinations: number; pitrEnabled: boolean };
  allowedFrequencies: BackupFrequency[];
  policy: BackupPolicyRow | null;
}

export interface BackupRunRow {
  id: string;
  organizationId: string;
  organizationName: string;
  slug: string;
  destinationName: string | null;
  destinationKind: BackupDestinationKind | null;
  kind: BackupRunKind;
  status: BackupRunStatus;
  startedAt: string;
  finishedAt: string | null;
  bytes: number | null;
  objectKey: string | null;
  checksumSha256: string | null;
  errorMessage: string | null;
  retentionTag: string | null;
  /** The files archive beside the dump (storage phase A); null for older runs and test restores. */
  files: BackupRunFiles | null;
}

export type BackupFilesStatus = "SUCCEEDED" | "FAILED" | "TOO_LARGE" | "SKIPPED" | "RUNNING";

export interface BackupRunFiles {
  status: BackupFilesStatus;
  count?: number;
  bytes?: number;
  /** Files a row named that were not on disk. Counted, never fatal. */
  missing?: number;
  /** sha256 of the archive object, for checking a download by hand. */
  checksum?: string;
  /** Retention removed the archive with its dump. */
  pruned?: boolean;
  /** Something was left out on purpose: files of Buddy Chat that did not fit. */
  note?: string;
  reason?: string;
}

export type DiskLevel = "ok" | "warning" | "critical";

/** One volume the API writes to, and which trees live on it. */
export interface StorageVolume {
  freeBytes: number;
  totalBytes: number;
  freePercent: number;
  level: DiskLevel;
  paths: Array<{ label: string; path: string }>;
}

export interface StorageVolumesReport {
  volumes: StorageVolume[];
  unreadable: Array<{ label: string; path: string; error: string }>;
  thresholds: { warningFreePercent: number; criticalFreePercent: number };
}

/** Storage phase C: which store live uploaded files go to (STORAGE_DRIVER). Never the bucket or credentials. */
export type FileStorageDriver = "local" | "s3" | "azure";

export interface FileStorageDescription {
  driver: FileStorageDriver;
  label: string;
}

export interface FileStorageTestResult {
  ok: boolean;
  driver: FileStorageDriver;
  message: string;
}

export interface BackupOverview {
  tiers: Array<{ tier: PlanTier; backupFrequency: BackupFrequency; backupFrequencyLabel: string; maxBackupDestinations: number; backupPitrEnabled: boolean }>;
  frequencyLabels: Record<BackupFrequency, string>;
  destinationKinds: Array<{ kind: BackupDestinationKind; label: string; blurb: string; fields: DestinationFieldSpec[] }>;
  destinations: BackupDestinationRow[];
  workspaces: BackupWorkspaceRow[];
  recentRuns: BackupRunRow[];
}

export interface BackupTickResult {
  due: number;
  ran: Array<{ slug: string; status: string; message: string }>;
  clamped: Array<{ slug: string; asked: BackupFrequency; allowed: BackupFrequency }>;
  dryRun: boolean;
  now: string;
}

export const platformBackupApi = {
  overview: async () => (await platformAdminApi.get<BackupOverview>("/backups/overview")).data,
  /** Free space per volume for the temp dir and every storage tree. */
  disk: async () => (await platformAdminApi.get<StorageVolumesReport>("/backups/disk")).data,
  /** Which store live uploaded files use, and a write/read/delete probe of it. */
  fileStorage: async () => (await platformAdminApi.get<FileStorageDescription>("/storage/driver")).data,
  testFileStorage: async () => (await platformAdminApi.post<FileStorageTestResult>("/storage/driver/test")).data,

  createDestination: async (payload: {
    name: string;
    kind: BackupDestinationKind;
    organizationId?: string | null;
    config: Record<string, string>;
    secrets?: Record<string, string>;
    prefix?: string | null;
    isDefault?: boolean;
  }) => (await platformAdminApi.post<{ id: string }>("/backups/destinations", payload)).data,
  /** Only the secret fields actually retyped are sent; the server merges the rest. */
  updateDestination: async (id: string, payload: Partial<{ name: string; config: Record<string, string>; secrets: Record<string, string>; prefix: string | null; isDefault: boolean }>) =>
    (await platformAdminApi.patch<{ id: string }>(`/backups/destinations/${id}`, payload)).data,
  testDestination: async (id: string) => (await platformAdminApi.post<{ ok: boolean; message: string }>(`/backups/destinations/${id}/test`)).data,
  deleteDestination: async (id: string) => platformAdminApi.delete(`/backups/destinations/${id}`),

  savePolicy: async (orgId: string, payload: Record<string, unknown>) =>
    (await platformAdminApi.put<{ id: string; nextRunAt: string | null }>(`/backups/policy/${orgId}`, payload)).data,
  retentionPreview: async (orgId: string) =>
    (await platformAdminApi.get<{ total: number; keep: Array<{ id: string; tag: string | null }>; drop: Array<{ id: string; startedAt: string; objectKey: string | null }> }>(`/backups/policy/${orgId}/retention-preview`)).data,

  runNow: async (orgId: string, destinationId?: string) =>
    (await platformAdminApi.post<{ runId: string; status: string; message: string; bytes?: number }>(`/backups/run/${orgId}`, destinationId ? { destinationId } : {})).data,
  sweep: async (orgId: string) => (await platformAdminApi.post<{ kept: number; deleted: number; failed: number }>(`/backups/sweep/${orgId}`)).data,
  testRestore: async (runId: string) => (await platformAdminApi.post<{ ok: boolean; message: string; tables?: number }>(`/backups/runs/${runId}/test-restore`)).data,
  tick: async (dryRun: boolean) => (await platformAdminApi.post<BackupTickResult>("/backups/tick", { dryRun })).data
};

/* ================================ Fleet maintenance ================================= */

/** One workspace's own `MaintenanceSettings` row, read through the control plane. */
export interface WorkspaceMaintenanceState {
  organizationId: string;
  name: string;
  slug: string;
  status: string;
  settings: {
    enabled: boolean;
    phase: "off" | "scheduled" | "active" | "expired" | string;
    scheduledStartAt: string | null;
    scheduledEndAt: string | null;
    message: string | null;
    /** True while THIS window belongs to the platform, which makes it read-only inside the
     *  workspace. The server refuses a tenant-sourced write; the disabled controls over there are
     *  the courtesy, not the control. */
    managedByPlatform?: boolean;
    managedByLabel?: string | null;
    managedReference?: string | null;
  } | null;
  /** Set when the workspace's database could not be read — stated rather than guessed at. */
  error: string | null;
}

export interface BroadcastOutcome {
  organizationId: string;
  slug: string;
  ok: boolean;
  notified: number;
  emailed: boolean;
  error: string | null;
}

export interface MaintenanceBroadcastRow {
  id: string;
  enabled: boolean;
  scheduledStartAt: string | null;
  scheduledEndAt: string | null;
  message: string | null;
  actorLabel: string;
  targetCount: number;
  appliedCount: number;
  failedCount: number;
  notifiedCount: number;
  emailedCount: number;
  outcomes: BroadcastOutcome[] | null;
  createdAt: string;
}

/* ================================ Tenant monitoring ================================= */

export interface TenantDatabaseMetrics {
  databaseName: string;
  host: string;
  serverVersion: string | null;
  schema: {
    tableCount: number;
    estimatedRows: number;
    dataBytes: number;
    indexBytes: number;
    totalBytes: number;
    indexShare: number | null;
    largestTables: TenantTableRow[];
    /** Allocated and unused — what a rebuild would hand back. */
    freeBytes: number;
    tablesWithoutPrimaryKey: string[];
    indexHeavyTables: string[];
    engines: Array<{ engine: string; tables: number }>;
    indexCount: number;
    widestIndexes: Array<{ table: string; name: string; columns: string[]; unique: boolean; cardinality: number }>;
  };
  /** Everything here describes the SERVER, which other workspaces may share. */
  server: {
    scope: "server";
    uptimeSec: number | null;
    threadsConnected: number | null;
    threadsRunning: number | null;
    maxConnections: number | null;
    connectionUsePercent: number | null;
    slowQueries: number | null;
    questions: number | null;
    bufferPoolHitRate: number | null;
    abortedConnects: number | null;
    rowsExaminedPerReturned: number | null;
    tmpDiskTablePercent: number | null;
    openTables: number | null;
    tableOpenCache: number | null;
    bufferPoolBytes: number | null;
  };
  /** Statements running right now against this schema, reduced to their SHAPE — literals were
   *  stripped server-side before this left the API, because a tenant's SQL carries a tenant's
   *  data. */
  activeQueries: Array<{ id: number; user: string; host: string | null; command: string; seconds: number; state: string | null; digest: string | null }>;
  queryMs: number;
}

export interface TenantTableRow {
  name: string;
  estimatedRows: number;
  dataBytes: number;
  indexBytes: number;
  totalBytes: number;
  freeBytes: number;
  fragmentation: number | null;
  engine: string | null;
  collation: string | null;
  avgRowBytes: number;
  indexCount: number;
  /** Percent of a signed INT consumed. At 100% every insert fails. */
  autoIncrementUsePercent: number | null;
  hasPrimaryKey: boolean;
}

export interface HealthAlert {
  severity: "critical" | "warning" | "info";
  title: string;
  detail: string;
  area: "database" | "services" | "api" | "server" | "maintenance";
}

/** A panel that may have failed on its own without taking the page with it. */
export interface HealthSection<T> {
  data: T | null;
  error: string | null;
}

export interface FleetHealthRow {
  organizationId: string;
  name: string;
  slug: string;
  status: string;
  planTier: string;
  databaseName: string | null;
  reachable: boolean;
  error: string | null;
  totalBytes: number | null;
  tableCount: number | null;
  estimatedRows: number | null;
  queryMs: number | null;
  maintenancePhase: string | null;
  alerts: HealthAlert[];
}

export const platformOpsApi = {
  fleetMaintenance: async () =>
    (await platformAdminApi.get<{ workspaces: WorkspaceMaintenanceState[]; broadcasts: MaintenanceBroadcastRow[] }>("/maintenance/fleet")).data,

  /** `organizationIds: []` means every reachable workspace — the console always states which. */
  broadcast: async (payload: {
    organizationIds: string[];
    enabled: boolean;
    scheduledStartAt?: string | null;
    scheduledEndAt?: string | null;
    message?: string | null;
    notifyUsers?: boolean;
    emailSuperAdmins?: boolean;
  }) => (await platformAdminApi.post<{ broadcastId: string; outcomes: BroadcastOutcome[] }>("/maintenance/broadcast", payload)).data,

  /** The server answers a poll from a sweep up to five minutes old (`measuredAt` says when); `fresh`
   *  — the Refresh button — reads every workspace now. */
  fleetHealth: async (fresh = false) =>
    (
      await platformAdminApi.get<{ rows: FleetHealthRow[]; totals: { databases: number; reachable: number; totalBytes: number; alerts: number }; measuredAt: string }>(
        "/monitoring/fleet",
        { params: fresh ? { fresh: 1 } : undefined }
      )
    ).data,

  tenantHealth: async (orgId: string, days = 30) =>
    (
      await platformAdminApi.get<{
        organization: { id: string; name: string; slug: string; status: string; planTier: string; databaseName: string | null };
        maintenance: HealthSection<{ enabled: boolean; phase: string; scheduledStartAt: string | null; scheduledEndAt: string | null; message: string | null }>;
        system: HealthSection<SystemHealthSnapshot>;
        status: HealthSection<StatusPage>;
        api: HealthSection<ApiPerformanceOverview>;
        database: HealthSection<TenantDatabaseMetrics>;
        alerts: HealthAlert[];
      }>(`/monitoring/${orgId}`, { params: { days } })
    ).data,

  tenantDatabase: async (orgId: string) => (await platformAdminApi.get<TenantDatabaseMetrics>(`/monitoring/${orgId}/database`)).data
};


/* ============================ Trends, operations, advisor =========================== */

export interface DbTrendPoint {
  at: string;
  totalBytes: number;
  dataBytes: number;
  indexBytes: number;
  freeBytes: number;
  estimatedRows: number;
  tableCount: number;
  queryMs: number;
  connectionUsePercent: number | null;
  bufferPoolHitRate: number | null;
  /** NULL on every sample taken before 5.0.0, and never backfilled to 0 — the chart draws a gap
   *  rather than a floor, so the first real finding does not look like a regression that happened
   *  the day the columns shipped. */
  tablesWithoutPrimaryKey: number | null;
  indexHeavyTables: number | null;
}

/**
 * The least-squares forecast, and — far more often — its refusal.
 *
 * `confidence: "none"` is the common answer and the honest one: a projection off three points reads
 * exactly like one off three months, so the number arrives carrying its own confidence and a
 * `reason` in plain words. The console must render the reason whenever there is no projection.
 */
export interface DbForecast {
  confidence: "none" | "low" | "moderate" | "high";
  reason: string;
  bytesPerDay: number | null;
  r2: number | null;
  samples: number;
  spanDays: number;
  targetBytes: number;
  latestBytes: number | null;
  daysToTarget: number | null;
  reachesTargetAt: string | null;
}

export interface SchemaFindingTrend {
  tablesWithoutPrimaryKey: number | null;
  indexHeavyTables: number | null;
  names: { tablesWithoutPrimaryKey?: string[]; indexHeavyTables?: string[] } | null;
  firstSeen: { tablesWithoutPrimaryKey: string | null; indexHeavyTables: string | null };
}

export interface DbGrowth {
  bytesPerDay: number | null;
  percentChange: number | null;
  rowsPerDay: number | null;
  /** Days until the database reaches `projectionTargetBytes` at the current rate. Null when it is
   *  flat or shrinking — a projection off a negative slope is arithmetic, not information. */
  daysToTarget: number | null;
  projectionTargetBytes: number;
  firstSampleAt: string | null;
  lastSampleAt: string | null;
  samples: number;
}

export interface MaintenanceOperationResult {
  operation: "ANALYZE" | "OPTIMIZE";
  tables: string[];
  ms: number;
  messages: Array<{ table: string; type: string; text: string }>;
  /** Bytes handed back by an OPTIMIZE. Null for ANALYZE, which reclaims nothing. */
  freedBytes: number | null;
}

/** The closed set of actions an advisory finding may name. `executable` marks the two the console
 *  can actually run — both through the same guarded endpoint an operator reaches by hand. */
export type AdvisorActionId = "ANALYZE_TABLES" | "OPTIMIZE_TABLES" | "ARM_MAINTENANCE_WINDOW" | "REVIEW_BACKUP_POLICY" | "REVIEW_INDEXES" | "CONTACT_WORKSPACE" | "MONITOR";

export type AdvisorActionCatalogue = Record<AdvisorActionId, { label: string; executable: boolean; description: string }>;

export interface AdvisorFinding {
  severity: "critical" | "warning" | "info";
  title: string;
  rationale: string;
  action: AdvisorActionId;
  tables: string[];
  confidence: "high" | "medium" | "low";
}

export interface AdviceRow {
  id: string;
  organizationId: string;
  createdAt: string;
  actorLabel: string;
  model: string;
  summary: string;
  findings: AdvisorFinding[] | null;
  inputTokens: number;
  outputTokens: number;
  status: "PENDING" | "APPLIED" | "DISMISSED";
  decidedAt: string | null;
  decidedBy: string | null;
  decisionNote: string | null;
}

export interface PlatformAiSettings {
  enabled: boolean;
  provider: "ANTHROPIC" | "OPENAI_COMPATIBLE" | string;
  baseUrl: string | null;
  model: string;
  /** Whether a key is stored — never the key itself. */
  apiKeySet: boolean;
  dailyCallLimit: number;
  updatedAt: string | null;
  updatedBy: string | null;
  usedToday: number;
}

export const platformOpsExtrasApi = {
  trend: async (orgId: string, days = 30) =>
    (
      await platformAdminApi.get<{ points: DbTrendPoint[]; growth: DbGrowth; forecast: DbForecast; schemaFindings: SchemaFindingTrend }>(
        `/monitoring/${orgId}/trend`,
        { params: { days } }
      )
    ).data,
  /** Take a reading of the whole fleet now rather than waiting for the hourly worker. */
  sampleNow: async () => (await platformAdminApi.post<{ sampled: number; failed: Array<{ slug: string; error: string }>; prunedRows: number }>("/monitoring/sample")).data,
  /** The caller names an operation and a table list; it never sends SQL. */
  runOperation: async (orgId: string, operation: "ANALYZE" | "OPTIMIZE", tables: string[]) =>
    (await platformAdminApi.post<MaintenanceOperationResult>(`/monitoring/${orgId}/operation`, { operation, tables })).data,

  aiSettings: async () => (await platformAdminApi.get<{ settings: PlatformAiSettings; actions: AdvisorActionCatalogue }>("/ai/settings")).data,
  saveAiSettings: async (payload: { enabled: boolean; provider: string; baseUrl: string | null; model: string; apiKey?: string; dailyCallLimit: number }) =>
    (await platformAdminApi.put<PlatformAiSettings>("/ai/settings", payload)).data,
  advise: async (orgId: string, days = 30) =>
    (await platformAdminApi.post<{ id: string; summary: string; findings: AdvisorFinding[]; model: string }>(`/ai/advise/${orgId}`, { days })).data,
  advice: async (orgId: string) => (await platformAdminApi.get<{ advice: AdviceRow[] }>(`/ai/advice/${orgId}`)).data,
  decideAdvice: async (adviceId: string, status: "APPLIED" | "DISMISSED", note: string | null) =>
    (await platformAdminApi.post<AdviceRow>(`/ai/advice/${adviceId}/decision`, { status, note })).data
};

/* ====================== Revenue, account health and usage snapshots (5.0.0) ====================== */

/**
 * Everything on this block is derived from the NIGHTLY SNAPSHOT (`OrgUsageSnapshot`), not from a
 * live sweep of every tenant database — which is what makes these screens cost the same whether the
 * deployment has four workspaces or four hundred.
 *
 * `basis: "list-price"` travels with the money figures deliberately. A list-price MRR is not billed
 * revenue, and every screen that renders one has to say so; carrying it in the payload rather than
 * assuming it in the component means a future billed-revenue source cannot silently change what an
 * existing number means.
 */
export type RevenueBasis = "list-price";

export interface TierRevenue {
  tier: string;
  accounts: number;
  seats: number;
  /** Null when the tier has no list price. NEVER render this as 0. */
  mrrMinor: number | null;
  perSeatMinor: number | null;
}

export interface MrrBreakdown {
  basis: RevenueBasis;
  currency: string;
  mixedCurrencies: boolean;
  mrrMinor: number;
  arrMinor: number;
  arpaMinor: number | null;
  /** Paying customers — ACTIVE, past the trial, on a paid tier, list MRR not known to be zero. The
   *  logo count; includes the unpriced (Enterprise) ones. */
  payingAccounts: number;
  /** Active workspaces on a tier listed at zero (Starter). Never a customer, never a logo. */
  freeAccounts: number;
  /** Paying workspaces whose tier has no list price — excluded from `mrrMinor` and shown
   *  as an explicit exclusion rather than folded in as zero. */
  unpricedAccounts: number;
  unpricedSeats: number;
  billableSeats: number;
  trialingAccounts: number;
  /** Workspaces whose latest nightly reading could not reach their database; priced from the last
   *  reading that could. */
  unmeasuredAccounts: number;
  byTier: TierRevenue[];
}

export interface ChurnWindow {
  basis: RevenueBasis;
  windowDays: number;
  startAccounts: number;
  endAccounts: number;
  churnedAccounts: number;
  newAccounts: number;
  startMrrMinor: number;
  retainedMrrMinor: number;
  expansionMinor: number;
  contractionMinor: number;
  churnedMrrMinor: number;
  /** All null when the window has no span or no starting cohort — "not enough history", not 0%. */
  logoChurnPercent: number | null;
  revenueChurnPercent: number | null;
  netRevenueRetentionPercent: number | null;
  grossRevenueRetentionPercent: number | null;
  /** Start-cohort customers whose end reading was carried forward over an unreachable night. */
  unmeasuredAccounts: number;
}

export interface TrialTally {
  trialsStarted: number;
  converted: number;
  lapsed: number;
  stillTrialing: number;
  /** Over DECIDED trials only, so a running trial does not count as a failure. */
  conversionPercent: number | null;
  medianDaysToConvert: number | null;
  /** Conversions with no recorded moment — left out of the median, not guessed. */
  convertedUndated: number;
}

export interface TrialConversion extends TrialTally {
  /** The headline covers trials that STARTED in the last `windowDays` days. */
  windowDays: number | null;
  /** By trial-start month (platform zone), newest first. */
  byCohort: Array<TrialTally & { cohort: string }>;
}

export interface CohortCell {
  monthOffset: number;
  /** Null when no snapshot covers that month — the normal state for every month before this
   *  feature shipped. A 0 here would report a churn event that never happened. */
  retained: number | null;
  percent: number | null;
}

export interface CohortTable {
  rows: Array<{ cohort: string; signedUp: number; cells: CohortCell[] }>;
  maxOffset: number;
  observedFrom: string | null;
  observedTo: string | null;
}

export interface SeatOverageRow {
  orgId: string;
  slug: string;
  name: string;
  planTier: string;
  status: string;
  seatsUsed: number;
  seatLimit: number;
  utilisation: number;
  seatsRemaining: number;
}

/**
 * List price against what Stripe actually bills, and the gap between them.
 *
 * THE GAP IS DISCOUNTING, and it is a SECOND number beside the list-price ones — it never
 * reinterprets them. Every field below is about a NAMED subset of workspaces: those carrying a
 * Stripe subscription that has been reconciled, is revenue-bearing, and is on a tier with a list
 * price to compare against. Everything excluded is counted in `excluded` and, where it failed, named
 * in `failures`, because a total whose population is unstated is a total nobody can check.
 */
export interface StripeReconciliation {
  subscribedAccounts: number;
  /** How many workspaces are actually in the comparison. */
  comparedAccounts: number;
  /** `notBilling`: Stripe says trialing, unpaid or paused — not MRR by Stripe's definition. */
  excluded: { neverReconciled: number; failed: number; unpriced: number; notRevenueBearing: number; notBilling: number };
  /** The workspaces whose last reconciliation failed, by name. Never folded into the total as zero:
   *  a Stripe outage rendered as a 100% discount is worse than an honest gap. */
  failures: Array<{ orgId: string; slug: string; name: string; message: string }>;
  /** The WHOLE fleet's list MRR, for context on how much of the business is being compared. */
  listMrrMinor: number;
  /** List MRR of the compared workspaces only — the half that is comparable with `billedMrrMinor`. */
  comparableListMrrMinor: number | null;
  /** Active and past-due subscriptions, net of recurring discounts, per month. Null means NOT
   *  RECONCILED YET, which the console renders as such. It never means a gap of zero. */
  billedMrrMinor: number | null;
  /** List minus billed: coupons, prices in Stripe that differ from the list, and seat-count gaps. */
  discountMinor: number | null;
  discountPercent: number | null;
  currency: string;
  mixedCurrencies: boolean;
  lastReconciledAt: string | null;
  note: string;
}

/** What a hand-triggered reconciliation did. `configured: false` means this deployment has no
 *  Stripe secret key at all — a normal state, not a failure. */
export interface ReconcileResult {
  configured: boolean;
  attempted: number;
  reconciled: number;
  failed: Array<{ orgId: string; slug: string; message: string }>;
  at: string;
}

export interface RevenueOverview {
  basis: RevenueBasis;
  coverage: { days: number; firstDay: string | null; lastDay: string | null; snapshots: number };
  mrr: MrrBreakdown;
  churn: ChurnWindow;
  trials: TrialConversion;
  cohorts: CohortTable;
  seatOverage: SeatOverageRow[];
  stripe: StripeReconciliation | null;
}

/** A band always arrives with the signals that produced it. There is deliberately no shape here
 *  that can carry a score on its own. */
export interface HealthSignal {
  id: string;
  direction: "risk" | "expansion" | "neutral";
  weight: number;
  label: string;
  detail: string;
}

export interface AccountHealth {
  band: "AT_RISK" | "HEALTHY" | "EXPANSION";
  score: number;
  signals: HealthSignal[];
  primarySignal: HealthSignal;
  headline: string;
}

export interface AccountHealthRow {
  orgId: string;
  slug: string;
  name: string;
  planTier: string;
  status: string;
  seatsUsed: number;
  seatLimit: number;
  aiSpendUsd: number;
  aiBudgetCeilingUsd: number;
  daysSinceLastActivity: number | null;
  health: AccountHealth;
  /** Belongs on "Needs attention": not healthy, and not deleted, archived or lapsed past retention. */
  needsAttention: boolean;
  attentionExclusion: "deleted" | "archived" | "beyond-retention" | null;
}

export interface FleetUsagePoint {
  day: string;
  workspaces: number;
  activeSeats: number;
  agentSeats: number;
  ticketsOpen: number;
  ticketsTotal: number;
  aiSpendUsd: number;
  unreachable: number;
}

export interface OrgUsageProfile {
  orgId: string;
  series: Array<{
    day: string;
    activeSeats: number;
    agentSeats: number;
    seatLimit: number;
    ticketsOpen: number;
    ticketsTotal: number;
    aiSpendUsd: number;
    emailsSent: number;
    emailsFailed: number;
    databaseBytes: number | null;
    reachable: boolean;
  }>;
  health: AccountHealth | null;
  latest: {
    day: string;
    status: string;
    planTier: string;
    seatsUsed: number;
    seatLimit: number;
    aiSpendUsd: number;
    aiBudgetCeilingUsd: number;
    daysSinceLastActivity: number | null;
    backupFailures: number;
  } | null;
  /** The fleet's own rule for this one workspace: 0 while it is not revenue-bearing, null when its
   *  tier has no list price (render "Not set", never $0) or its seats were never measured. */
  listMrrMinor: number | null;
  revenueState: "paying" | "free" | "trialing" | "not-active" | "unmeasured" | null;
  currency: string;
  coverage: { snapshots: number; firstDay: string | null; lastDay: string | null };
}

export const platformRevenueApi = {
  overview: async (days = 30) => (await platformAdminApi.get<RevenueOverview>("/analytics/revenue", { params: { days } })).data,
  health: async (days = 30) =>
    (await platformAdminApi.get<{ rows: AccountHealthRow[]; coverage: { firstDay: string | null; lastDay: string | null }; seatOverage: SeatOverageRow[] }>("/analytics/health", { params: { days } })).data,
  usageTrend: async (days = 90) => (await platformAdminApi.get<{ points: FleetUsagePoint[] }>("/analytics/usage-trend", { params: { days } })).data,
  orgUsage: async (orgId: string, days = 60) => (await platformAdminApi.get<OrgUsageProfile>(`/analytics/org/${orgId}`, { params: { days } })).data,
  /** Take today's snapshot now rather than waiting for 03:40 platform time. Safe to run twice — the sweep
   *  upserts on (workspace, day). */
  snapshotNow: async () =>
    (await platformAdminApi.post<{ day: string; captured: number; failed: Array<{ slug: string; error: string }>; prunedRows: number }>("/analytics/snapshot")).data,
  /** The stored list-vs-billed reconciliation on its own. Null when Stripe is not configured, which
   *  is the common deployment — the page renders no card at all rather than a zero. Fetched
   *  separately from `overview` so refreshing three numbers after a reconcile does not re-run a
   *  cohort table and a churn window. */
  billedRevenue: async () => (await platformAdminApi.get<StripeReconciliation | null>("/analytics/billed-revenue")).data,
  /** Ask Stripe now rather than waiting for 03:50 platform time. `platform:billing` — it spends our Stripe
   *  quota and what it fetches is money, which is why it is not the same gate as "Snapshot now". */
  reconcileBilling: async () => (await platformAdminApi.post<ReconcileResult>("/analytics/reconcile-billing")).data
};

/* ================== Fleet alerts, schema drift and the org timeline (5.0.0) ================== */

export type AlertSeverity = "critical" | "warning" | "info";

export interface FleetAlert {
  organizationId: string;
  slug: string;
  name: string;
  /** The stable identity of the CONDITION, not of the message — see the API service for why the
   *  key is written beside the rule rather than derived from the wording. */
  key: string;
  severity: AlertSeverity;
  title: string;
  detail: string;
  area: string;
}

export interface AlertSettings {
  digestEnabled: boolean;
  minSeverity: AlertSeverity | string;
  recipients: string[];
  webhookUrl: string | null;
  /** Whether a signing secret is stored — never the secret itself. */
  webhookSecretSet: boolean;
  lastRunAt: string | null;
  lastSentAt: string | null;
  lastWebhookAt: string | null;
  lastWebhookStatus: string | null;
  updatedAt: string | null;
  updatedBy: string | null;
}

export interface AlertsOverview {
  sweep: {
    generatedAt: string;
    alerts: FleetAlert[];
    totals: { critical: number; warning: number; info: number; workspaces: number };
    /** A workspace that could not be read produces NO alerts, which looks exactly like a healthy
     *  one. Listed separately for that reason. */
    unreachable: Array<{ organizationId: string; slug: string; name: string; error: string }>;
  };
  settings: AlertSettings;
  /** How long each open condition has been standing, and whether anybody was told. */
  open: Array<{ organizationId: string; alertKey: string; severity: string; firstSeenAt: string; lastReportedAt: string | null }>;
}

export interface DigestResult {
  sent: boolean;
  reason: string;
  appeared: number;
  escalated: number;
  cleared: number;
  unchanged: number;
  recipients: number;
  mailed: number;
  webhook: { status: string; ok: boolean; error?: string } | null;
  dryRun: boolean;
}

export interface FleetSchemaDrift {
  latest: string;
  rows: Array<{
    organizationId: string;
    name: string;
    slug: string;
    status: string;
    databaseName: string | null;
    schemaVersion: string | null;
    migratedAt: string | null;
    behind: boolean;
  }>;
  behind: number;
  unregistered: number;
  /** The exact command that fixes it. Printed, never wired to a button — see the page. */
  command: string;
}

export interface TimelineEntry {
  at: string;
  kind: "alert" | "alert-cleared" | "backup" | "operator" | "maintenance" | "email";
  severity: AlertSeverity;
  title: string;
  detail: string;
  actor: string | null;
}

export type FeatureOverrideEffect = "grant" | "restrict" | "noop";

export interface ClassifiedOverride {
  key: string;
  kind: "boolean" | "quota";
  tierValue: boolean | number;
  overrideValue: boolean | number;
  effect: FeatureOverrideEffect;
}

export interface OrgOverrideView {
  organizationId: string;
  slug: string;
  effectiveTier: string;
  /** Sent back with a save: 409 FEATURE_OVERRIDES_CHANGED when somebody saved since. */
  version: string;
  /** Without the keys the module table holds; a save keeps those as they are. */
  overrides: Record<string, boolean | number>;
  classified: ClassifiedOverride[];
  /** Every key that MAY be overridden here, with what this workspace's tier gives it. Sent by the server
   *  rather than hard-coded here: the allowlist is the authority, and a console copy of it would be
   *  a list of switches that silently does nothing the first time the two drift. */
  available: Array<{ key: string; kind: "boolean" | "quota"; tierValue: boolean | number }>;
  /** The keys that hand out something the plan forbids. Non-empty means the operator has to say so
   *  out loud before the write is accepted. */
  grants: string[];
}

export const platformAlertsApi = {
  overview: async () => (await platformAdminApi.get<AlertsOverview>("/alerts")).data,
  saveSettings: async (payload: {
    digestEnabled: boolean;
    minSeverity: string;
    recipients: string[];
    webhookUrl: string | null;
    /** Omit to keep the stored secret; "" clears it. */
    webhookSecret?: string;
  }) => (await platformAdminApi.put<AlertSettings>("/alerts/settings", payload)).data,
  /** `dryRun` previews what WOULD go out without sending or recording anything, which is what makes
   *  the button safe to press twice. */
  runDigest: async (dryRun: boolean) => (await platformAdminApi.post<DigestResult>("/alerts/digest/run", { dryRun })).data,
  testWebhook: async () => (await platformAdminApi.post<{ status: string; ok: boolean; error?: string }>("/alerts/webhook/test")).data,
  schemaDrift: async () => (await platformAdminApi.get<FleetSchemaDrift>("/fleet/schema-drift")).data,
  timeline: async (orgId: string, days = 90) =>
    (await platformAdminApi.get<{ entries: TimelineEntry[]; since: string; truncated: boolean }>(`/organizations/${orgId}/timeline`, { params: { days } })).data,
  featureOverrides: async (orgId: string) => (await platformAdminApi.get<OrgOverrideView>(`/organizations/${orgId}/feature-overrides`)).data,
  saveFeatureOverrides: async (orgId: string, overrides: Record<string, boolean | number>, version: string, acknowledgeGrants: boolean) =>
    (await platformAdminApi.put<OrgOverrideView>(`/organizations/${orgId}/feature-overrides`, { overrides, version, acknowledgeGrants })).data
};

/** Modules by plan, and the exceptions of one workspace. A save sends the version it was made from: 409 PLAN_ACCESS_CHANGED
 *  when somebody saved since. The previews save nothing. */
export const planAccessApi = {
  get: async () => (await platformAdminApi.get<PlanAccessView>("/plan-access")).data,
  preview: async (tier: PlanTier, choice: PlanChoice) => (await platformAdminApi.post<PlanAccessPreview>(`/plan-access/${tier}/preview`, choice)).data,
  save: async (tier: PlanTier, choice: PlanChoice, version: string) => (await platformAdminApi.put<PlanAccessView>(`/plan-access/${tier}`, { ...choice, version })).data,
  org: async (orgId: string) => (await platformAdminApi.get<OrgPlanAccessView>(`/organizations/${orgId}/plan-access`)).data,
  previewOrg: async (orgId: string, exceptions: PlanExceptions) => (await platformAdminApi.post<OrgPlanAccessPreview>(`/organizations/${orgId}/plan-access/preview`, exceptions)).data,
  saveOrg: async (orgId: string, exceptions: PlanExceptions, version: string, acknowledgeGrants: boolean) =>
    (await platformAdminApi.put<OrgPlanAccessView>(`/organizations/${orgId}/plan-access`, { ...exceptions, version, acknowledgeGrants })).data
};
