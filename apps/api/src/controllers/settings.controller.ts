/**
 * Workspace-wide settings the SUPER_ADMIN configures from Workspace Settings: notification
 * channels/reminder schedule (original MVP), plus `/ticketing` (SLA hours, opt-in analytics
 * toggles) and `/ai` (master + per-feature AI toggles, model choice, budget) added for the v2
 * ticketing+AI roadmap. Each section is a singleton row (id="global") upserted on read so the
 * very first GET ever made seeds sane defaults instead of requiring a manual seed step.
 * Email-intake's own settings (IMAP connection, routing rules) live in a separate
 * email-intake.controller.ts since they involve credentials, not just booleans/numbers.
 */
import { Router } from "express";
import rateLimit from "express-rate-limit";
import { z } from "zod";
import { apiKeyGrants, DEFAULT_DOCUMENT_SEARCH_EMBEDDING_MODEL, DOCUMENT_SEARCH_EMBEDDING_MODELS, nativeKvCacheTypes, notificationPreferenceKeys, unlistedNotificationPreferenceKeys, permissions, roles, TIMESHEET_BACKDATE_MAX_DAYS, type NativeKvCacheType } from "@timesheet/shared";
import { parseApiKeyGrants } from "../middleware/public-api-auth.js";
import { Prisma } from "@prisma/client";
import { prisma } from "../config/prisma.js";
import { controlPrisma } from "../config/control-prisma.js";
import { requireTenantContext } from "../config/tenant-context.js";
import { env, serverTimezone } from "../config/env.js";
import { getLoggingStatus } from "../config/logger.js";
import { describeStorageLayout, validateDirectory } from "../config/storage-paths.js";
import { getWorkspaceStorageUsage, recountWorkspaceStorageNow } from "../services/storage-quota.service.js";
import { requireAuth, requirePermission, requireSuperAdmin } from "../middleware/auth.js";
import { AppError } from "../middleware/error.js";
import { reportMomentSchema } from "../utils/day-key.js";
import { hrRateLimitKey } from "../middleware/hr-shared-rate-limit.js";
import { validate } from "../middleware/validate.js";
import { forgetMfaPolicy } from "../services/mfa.service.js";
import { audit } from "../services/audit.service.js";
import { onEmbeddingModelSaved, purgeDocIndex } from "../services/ai-doc-index.service.js";
import { setCapabilityLevel } from "../services/ai-autonomy.service.js";
import { saveHrDataProvider } from "../services/hr-ai-provider.js";
import { capabilitySwitchBody, describeCapabilityCatalogue, switchCapability } from "../services/ai-capability-controls.service.js";
import {
  assertFaceEntitlement,
  findCoveredUnenrolledUserIds,
  getFaceSettings,
  isFaceFeatureAllowedForOrg,
  notifyEnrollmentRequired
} from "../services/face.service.js";
import { getGlobalNotificationSettings } from "../services/notify.service.js";
import { getGlobalAISettings, getEnabledProviderConfigs, getAIUsageBreakdown, getAIUsageDailyDetail, getWeeklyAIUsageTrend, getAIFeatureUsage, listAvailableOpenAICompatibleModels, resolveApiKey, testProviderConnectivity } from "../services/ai.service.js";
import { buildAiUsageWorkbook } from "../services/ai-usage-export.service.js";
import { describeNativeCapability } from "../services/hardware-probe.service.js";
import { nativeModelDiskPath } from "../config/native-ai.js";
import {
  cancelNativeDownload,
  deleteNativeModel,
  getNativeDownload,
  listNativeDownloads,
  startNativeDownload
} from "../services/native-model-store.service.js";
import {
  getNativeRuntimeStatus,
  planLaunch,
  resolveNativeRuntimeMode,
  resolveServerBinary,
  restartNativeRuntime,
  startNativeRuntime,
  stopNativeRuntime
} from "../services/native-runtime.service.js";
import {
  cancelNativeEngineInstall,
  describeNativeEngine,
  removeNativeEngine,
  startNativeEngineInstall
} from "../services/native-engine.service.js";
import { runNativeBenchmark } from "../services/native-benchmark.service.js";
import {
  listProviderConfigs,
  createProviderConfig,
  updateProviderConfig,
  deleteProviderConfig,
  reorderProviderConfigs,
  getSuggestedProviderOrder
} from "../services/ai-provider-config.service.js";
import { getAIQualitySummary } from "../services/ai-quality.service.js";
import { loadFindingRoutingRules, resolveFindingLocation } from "../services/finding-routing.service.js";
import { assertScannerWorks, testVirusScanner } from "../services/virus-scan.service.js";
import {
  certificatePems,
  describeCertificate,
  testLdapConnection,
  testOidcConnection,
  testSamlConnection,
  testStatusFor,
  type SsoTestResult
} from "../services/sso-validation.service.js";
import { getAllowedSsoProviders } from "../services/plan-limits.service.js";
import { isMultiTenantMicrosoftAuthority, ssoRegistrationValues } from "../services/sso.service.js";
import { observedMicrosoftDirectories } from "../services/sso-microsoft-directory.service.js";
import { normaliseJitDomain, readJitAllowedDomains } from "../services/sso-jit.service.js";
import { claimsForOrg } from "../services/company-domain-claims.service.js";
import { Prisma as ControlPrisma, type OrgSsoConfig } from "../generated/control-client/index.js";
import { getGlobalTicketSettings } from "../services/ticket.service.js";
import { describeMcpCatalogue, generateMcpToken, getGlobalMcpSettings, updateGlobalMcpSettings } from "../services/mcp.service.js";
import { MCP_TOOLS } from "../services/mcp-tools.js";
import { decryptSecret, encryptSecret } from "../utils/encryption.js";
import { egressUrl } from "../utils/egress.js";
import { getTransportStatus, invalidateMailTransportCache } from "../services/mail.service.js";
import { attemptWebhookDelivery, nextRetryAt, WEBHOOK_EVENTS } from "../services/webhook-dispatch.service.js";
import {
  buildGitHubAuthorizeUrl,
  listGitHubBranches,
  listGitHubPullRequests,
  listGitHubRepos,
  signGitConnectState
} from "../services/git-provider.service.js";
import { noteSignInChange } from "../services/sign-in-changes.js";
import crypto from "node:crypto";
import nodemailer from "nodemailer";

export const settingsRouter = Router();
settingsRouter.use(requireAuth);

/**
 * Pack the persisted settings with read-only runtime info so the UI can show
 * one banner for "where do the reminder hours fire". serverTimezone is the
 * effective IANA zone the Node process is honouring (defaults to Asia/Kolkata).
 */
function withRuntimeMeta(settings: any) {
  const now = new Date();
  const offsetMinutes = -now.getTimezoneOffset();
  const offsetSign = offsetMinutes >= 0 ? "+" : "-";
  const offsetHours = Math.floor(Math.abs(offsetMinutes) / 60).toString().padStart(2, "0");
  const offsetRemMinutes = (Math.abs(offsetMinutes) % 60).toString().padStart(2, "0");
  return {
    ...settings,
    serverTimezone,
    serverUtcOffset: `UTC${offsetSign}${offsetHours}:${offsetRemMinutes}`,
    serverNow: now.toISOString()
  };
}

/**
 * The ONLY settings route any authenticated role may read — a deliberately tiny projection of the
 * handful of workspace flags that non-settings pages genuinely need to render correctly.
 *
 * WHY this exists: Workspace Settings is SUPER_ADMIN-only (see App.tsx's RequireRole on the
 * `settings` route), and every other GET below is `requireSuperAdmin` to match. But two ordinary
 * pages legitimately depend on a workspace flag: the ticket create-dialog needs
 * `autoTriageAutoApply` to decide whether to pre-fill an AI suggestion or show an accept chip
 * (an EMPLOYEE hits this), and Insights needs `enableCostAnalytics`/`enableLeaderboard` to know
 * whether those panels exist at all (a MANAGER/TEAM_LEAD hits this). Handing those pages the
 * whole `/ai` or `/ticketing` config object would leak model names, budgets, SLA policy and
 * provider details to every employee just to answer three booleans — so they get exactly the
 * three booleans instead.
 *
 * Keep this projection minimal on purpose: anything added here becomes readable by every role.
 */
settingsRouter.get("/effective-flags", async (_req, res) => {
  const [ai, ticketing] = await Promise.all([getGlobalAISettings(), getGlobalTicketSettings()]);
  res.json({
    autoTriageAutoApply: ai.aiEnabled && ai.autoTriageEnabled && ai.autoTriageAutoApply,
    enableCostAnalytics: ticketing.enableCostAnalytics,
    enableLeaderboard: ticketing.enableLeaderboard,
    // Every role logs time, so every role's date picker needs the window to grey out the days the
    // server would refuse. One integer (or null = no limit); nothing else about the ticketing policy.
    timesheetBackdateDays: ticketing.timesheetBackdateDays
  });
});

/**
 * ── STORAGE & LOG PATHS ARE ENV-ONLY, AND THAT IS A DELIBERATE SECURITY DECISION ────────────
 *
 * These two routes READ the effective filesystem layout and VALIDATE a candidate directory.
 * Neither writes a path anywhere. There is no PATCH, on purpose:
 *
 *  1. The paths are PROCESS-WIDE; SUPER_ADMIN is PER-TENANT. This deployment runs a database per
 *     organization behind one Node process, so a super admin of org A persisting a storage root
 *     would silently redirect org B's uploads — a tenant-scoped role reconfiguring a
 *     platform-scoped resource is a tenant-isolation break however carefully the path is
 *     validated.
 *  2. An arbitrary absolute path that the app then WRITES to is close to arbitrary file write
 *     scoped to whatever the service account can reach, and the static mounts turn parts of it
 *     into arbitrary file READ. Validation (absolute, no "..", exists, writable) stops mistakes;
 *     it does not stop someone who has the field and means it — `C:\inetpub\wwwroot` and
 *     `/etc/cron.d` are absolute, existing and writable.
 *  3. Compromising one super-admin account currently yields settings changes. It must not also
 *     yield a foothold on the filesystem.
 *
 * What the admin actually needs — "where are my files going right now, and is that directory
 * healthy?" — is answered in full by GET, and "will this new path work before I commit to it?"
 * by the validator, which returns the same verdict the app will reach at 3am. Applying it is one
 * .env line and a restart, which is also the only change that leaves an audit trail outside the
 * application's own database.
 */
settingsRouter.get("/storage", requireSuperAdmin, async (_req, res) => {
  res.json({ storage: describeStorageLayout(), logging: getLoggingStatus() });
});

/**
 * Storage phase B: how much of its plan's file storage this workspace uses, from the control-plane meter
 * (never a disk walk per request; a never-measured workspace is walked once). Super admins only, like the
 * rest of Storage & logs: the breakdown is workspace-wide totals, no file or person.
 */
settingsRouter.get("/storage/usage", requireSuperAdmin, async (_req, res) => {
  res.json(await getWorkspaceStorageUsage());
});

/** "Recount now": a fresh walk (at most one a minute answers with a new count), so space freed by deletes shows. */
settingsRouter.post("/storage/usage/recount", requireSuperAdmin, async (_req, res) => {
  res.json(await recountWorkspaceStorageNow());
});

const directoryProbeSchema = z.object({ body: z.object({ path: z.string().max(4096) }).strict() });

/**
 * Dry-run a directory the operator is considering. Audited because it is a filesystem probe
 * driven by user input: it stats a caller-supplied path and, if that succeeds, creates and
 * immediately deletes a uniquely-named probe file to establish real writability (see
 * storage-paths.ts on why fs.access is not good enough on either Windows or a read-only mount).
 * SUPER_ADMIN only, and it never reads, lists or returns directory CONTENT.
 */
settingsRouter.post("/storage/validate-directory", requireSuperAdmin, validate(directoryProbeSchema), async (req, res) => {
  const result = validateDirectory(req.body.path);
  await audit(req.user!.id, "settings.storage_path_validated", "StorageConfig", "global", {
    candidate: req.body.path,
    ok: result.ok
  });
  res.json(result.ok ? { ok: true, path: result.path } : { ok: false, message: result.message });
});

settingsRouter.get("/notifications", requireSuperAdmin, async (_req, res) => {
  const settings = await getGlobalNotificationSettings();
  res.json(withRuntimeMeta(settings));
});

export const notificationsUpdateSchema = z.object({
  body: z
    .object({
      ...Object.fromEntries(
        [...notificationPreferenceKeys, ...unlistedNotificationPreferenceKeys].map((key) => [key, z.boolean().optional()])
      ),
      dailyReminderHour: z.coerce.number().int().min(0).max(23).optional(),
      escalationReminderHour: z.coerce.number().int().min(0).max(23).optional(),
      remindOnWeekdaysOnly: z.boolean().optional(),
      bccSuperAdminOnAllEmails: z.boolean().optional(),
      // Per-role mute matrix. Keys are constrained to the known preference keys and values to the
      // known roles so a typo can't silently persist a mute that no UI can ever clear again —
      // this column is free-form JSON at the DB level, so this schema IS its only integrity check.
      emailRoleMutes: z
        // partialRecord: zod 4's z.record over an enum key is exhaustive, so the web's partial map 422'd.
        .partialRecord(
          z.enum([...notificationPreferenceKeys, ...unlistedNotificationPreferenceKeys] as unknown as [string, ...string[]]),
          z.array(z.enum(roles as unknown as [string, ...string[]]))
        )
        .optional()
    })
    .strict()
});

settingsRouter.patch("/notifications", requireSuperAdmin, validate(notificationsUpdateSchema), async (req, res) => {
  const data: Record<string, boolean | number | Record<string, string[]>> = {};
  for (const key of [...notificationPreferenceKeys, ...unlistedNotificationPreferenceKeys]) {
    if (typeof req.body[key] === "boolean") data[key] = req.body[key];
  }
  if (typeof req.body.dailyReminderHour === "number") data.dailyReminderHour = req.body.dailyReminderHour;
  if (typeof req.body.escalationReminderHour === "number") data.escalationReminderHour = req.body.escalationReminderHour;
  if (typeof req.body.remindOnWeekdaysOnly === "boolean") data.remindOnWeekdaysOnly = req.body.remindOnWeekdaysOnly;
  if (typeof req.body.bccSuperAdminOnAllEmails === "boolean") data.bccSuperAdminOnAllEmails = req.body.bccSuperAdminOnAllEmails;
  // Sent whole-object, not merged per key: the matrix UI always PATCHes the complete map, and a
  // merge would make un-ticking the last muted role for a category impossible to express.
  // Categories with an empty list are dropped so the stored JSON stays the mutes, not the grid.
  if (req.body.emailRoleMutes && typeof req.body.emailRoleMutes === "object") {
    data.emailRoleMutes = Object.fromEntries(
      Object.entries(req.body.emailRoleMutes as Record<string, string[]>).filter(([, list]) => list.length > 0)
    );
  }

  const updated = await prisma.globalNotificationSettings.upsert({
    where: { id: "global" },
    update: { ...data, updatedById: req.user!.id },
    create: { id: "global", ...data, updatedById: req.user!.id }
  });
  await audit(req.user!.id, "settings.notifications_updated", "GlobalNotificationSettings", "global", data);
  res.json(withRuntimeMeta(updated));
});

settingsRouter.get("/ticketing", requireSuperAdmin, async (_req, res) => {
  res.json(await getGlobalTicketSettings());
});

const ticketingSchema = z.object({
  body: z
    .object({
      slaLowHours: z.coerce.number().int().min(1).max(2000).optional(),
      slaMediumHours: z.coerce.number().int().min(1).max(2000).optional(),
      slaHighHours: z.coerce.number().int().min(1).max(2000).optional(),
      slaCriticalHours: z.coerce.number().int().min(1).max(2000).optional(),
      enableCostAnalytics: z.boolean().optional(),
      enableLeaderboard: z.boolean().optional(),
      blockResolveOnFailingTests: z.boolean().optional(),
      blockResolveOnFailingQualityGate: z.boolean().optional(),
      // Verified Work Attestation — see services/attestation.service.ts. NOTE: this schema is
      // `.strict()`, so a new GlobalTicketSettings field MUST be listed here or the PATCH 400s.
      defaultCurrency: z.string().length(3).optional(),
      enableAttestations: z.boolean().optional(),
      enableAttestationSharing: z.boolean().optional(),
      // Malware scanning on upload — see services/virus-scan.service.ts.
      virusScanEnabled: z.boolean().optional(),
      // How many days back a timesheet entry may be dated: 0 = today only, null = no limit. NOT
      // `z.coerce` — coercing null gives 0, which would turn "no limit" into "today only". The web
      // sends a JSON number or null, so the plain number schema is the honest one.
      timesheetBackdateDays: z.number().int().min(0).max(TIMESHEET_BACKDATE_MAX_DAYS).nullable().optional()
    })
    .strict()
});

/**
 * POST /security/virus-scan/test — is clamd there, and does it recognise the harmless test file?
 *
 * Same contract as `/mail/test-connection`: a failure is a 200 with `ok: false`, because "the
 * scanner is unreachable" is the ANSWER to the admin's question. It exists because the setting it
 * validates fails CLOSED — switching scanning on with no daemon running would refuse every upload
 * in the workspace, and finding that out from a user's failed attachment is the wrong order.
 *
 * Each run opens several connections to clamd, which every upload of the server waits for: a few runs in ten
 * minutes for each admin, and per copy of the server.
 */
const virusScanTestLimit = rateLimit({
  windowMs: 10 * 60_000,
  limit: 6,
  standardHeaders: true,
  keyGenerator: hrRateLimitKey("virus-scan-test"),
  handler: (_req, _res, next) => next(new AppError(429, "The scanner was tested several times just now. Wait a few minutes and try again.", { code: "VIRUS_SCAN_TEST_TOO_MANY" }))
});
settingsRouter.post("/security/virus-scan/test", requireSuperAdmin, virusScanTestLimit, async (_req, res) => {
  res.json(await testVirusScanner());
});

settingsRouter.patch("/ticketing", requireSuperAdmin, validate(ticketingSchema), async (req, res) => {
  if (req.body.virusScanEnabled === true) await assertScannerWorks();
  const data: Record<string, unknown> = { ...req.body, updatedById: req.user!.id };
  // Normalised so "usd" and "USD" can't read as two different currencies when an attestation
  // refuses to mix them.
  if (typeof data.defaultCurrency === "string") data.defaultCurrency = data.defaultCurrency.toUpperCase();
  const updated = await prisma.globalTicketSettings.upsert({
    where: { id: "global" },
    update: data,
    create: { id: "global", ...data }
  });
  await audit(req.user!.id, "settings.ticketing_updated", "GlobalTicketSettings", "global", req.body);
  res.json(updated);
});

/**
 * Ticket rules engine CRUD — see prisma/schema.prisma's TicketRule doc comment and
 * ticket.service.ts#applyTicketRules for how these evaluate. `order` controls evaluation
 * sequence (first match wins); ascending on every read so the UI can render/reorder plainly.
 */
settingsRouter.get("/ticket-rules", requireSuperAdmin, async (_req, res) => {
  const rules = await prisma.ticketRule.findMany({
    orderBy: { order: "asc" },
    include: {
      conditionProject: { select: { id: true, name: true, code: true } },
      actionAssignee: { select: { id: true, name: true } },
      actionLabel: { select: { id: true, name: true, color: true } },
      actionNotifyUser: { select: { id: true, name: true } }
    }
  });
  res.json(rules);
});

const ticketRuleSchema = z.object({
  body: z
    .object({
      name: z.string().min(1).max(120),
      isActive: z.boolean().optional(),
      order: z.coerce.number().int().min(0).optional(),
      conditionProjectId: z.string().uuid().nullable().optional(),
      conditionPriority: z.enum(["LOW", "MEDIUM", "HIGH", "CRITICAL"]).nullable().optional(),
      conditionSource: z.enum(["MANUAL", "EMAIL", "API", "CHAT"]).nullable().optional(),
      conditionSenderDomain: z.string().max(255).nullable().optional(),
      actionAssigneeId: z.string().uuid().nullable().optional(),
      actionLabelId: z.string().uuid().nullable().optional(),
      actionNotifyUserId: z.string().uuid().nullable().optional()
    })
    .strict()
});

settingsRouter.post("/ticket-rules", requireSuperAdmin, validate(ticketRuleSchema), async (req, res) => {
  const rule = await prisma.ticketRule.create({ data: req.body });
  await audit(req.user!.id, "settings.ticket_rule_created", "TicketRule", rule.id, req.body);
  res.status(201).json(rule);
});

const ticketRuleUpdateSchema = z.object({
  params: z.object({ id: z.string().uuid() }),
  body: ticketRuleSchema.shape.body.partial()
});

settingsRouter.patch("/ticket-rules/:id", requireSuperAdmin, validate(ticketRuleUpdateSchema), async (req, res) => {
  const rule = await prisma.ticketRule.update({ where: { id: String(req.params.id) }, data: req.body });
  await audit(req.user!.id, "settings.ticket_rule_updated", "TicketRule", rule.id, req.body);
  res.json(rule);
});

settingsRouter.delete("/ticket-rules/:id", requireSuperAdmin, async (req, res) => {
  await prisma.ticketRule.delete({ where: { id: String(req.params.id) } });
  await audit(req.user!.id, "settings.ticket_rule_deleted", "TicketRule", String(req.params.id));
  res.status(204).send();
});

/** Loopback = the provider runs on this same machine — a self-hosted Ollama/LM Studio, the
 *  FIRST-CLASS local-model case `assertPublicEgressTarget` already carves out for exactly this
 *  reason (see its own comment). Those genuinely don't check a key, so `resolveApiKey` returning
 *  "" for them is correct at CALL time — but wrong to read as "not configured" here, which is
 *  what caused the bug this function exists to fix: a correctly-set-up, enabled Ollama primary
 *  still showed "No API key configured" because empty string is exactly what a keyless
 *  OPENAI_COMPATIBLE provider resolves to. */
function isLikelyKeylessLocalProvider(baseUrl: string | null): boolean {
  if (!baseUrl) return false;
  try {
    return ["localhost", "127.0.0.1", "::1"].includes(new URL(baseUrl).hostname);
  } catch {
    return false;
  }
}

/**
 * BYOK: `apiKey` is write-only — a saved key is never returned, only `apiKeySet: boolean` (same
 * masking convention as EmailIntakeSettings.imapPassword) — describes the DEPRECATED singleton
 * field above, kept only as the source the provider-list migration copied from.
 *
 * `apiKeyConfigured` answers a different, still-live question — "would an AI call actually work
 * right now" — so it is computed from the PRIMARY entry in the ranked provider list (V9,
 * provider-priority) instead: `resolveApiKey` already encodes the one exception that matters for
 * ANTHROPIC (no stored key still counts as configured when the server's own ANTHROPIC_API_KEY is
 * set), and `isLikelyKeylessLocalProvider` above covers the symmetric case for OPENAI_COMPATIBLE.
 */
settingsRouter.get("/ai", requireSuperAdmin, async (_req, res) => {
  const { apiKey, ...settings } = await getGlobalAISettings();
  const apiKeySet = Boolean(apiKey);
  const [primary] = await getEnabledProviderConfigs();
  const apiKeyConfigured = Boolean(resolveApiKey(primary)) || isLikelyKeylessLocalProvider(primary.baseUrl);
  res.json({ ...settings, apiKeySet, apiKeyConfigured });
});

/** `?from=&to=` are ISO dates from the client's DateRangePicker; absent defaults to the current
 *  calendar month, matching what this route showed before it took a range at all. `to` is
 *  exclusive downstream, so the caller's inclusive last day is added back here — a picker showing
 *  "through Aug 25" must actually include every row written ON Aug 25. */
function parseUsageRange(req: { query: Record<string, unknown> }): { from: Date; to: Date } {
  const now = new Date();
  const moment = (raw: unknown) => reportMomentSchema.parse(raw);
  const from = req.query.from ? moment(req.query.from) : new Date(now.getFullYear(), now.getMonth(), 1);
  const toParam = req.query.to ? moment(req.query.to) : now;
  const to = new Date(toParam.getFullYear(), toParam.getMonth(), toParam.getDate() + 1);
  return { from, to };
}

settingsRouter.get("/ai/usage-summary", requireSuperAdmin, async (req, res) => {
  const { from, to } = parseUsageRange(req);
  const feature = req.query.feature ? String(req.query.feature) : undefined;
  res.json(await getAIUsageBreakdown({ from, to, feature }));
});

/** Per-feature AI QUALITY (as opposed to cost, above) — see services/ai-quality.service.ts for
 *  why the headline number is parse-failure rate and not thumbs-up rate. */
settingsRouter.get("/ai/quality-summary", requireSuperAdmin, async (req, res) => {
  const windowDays = Math.min(180, Math.max(1, Number(req.query.windowDays) || 30));
  res.json(await getAIQualitySummary(windowDays));
});

settingsRouter.get("/ai/usage-trend", requireSuperAdmin, async (req, res) => {
  const { from, to } = parseUsageRange(req);
  res.json(await getWeeklyAIUsageTrend({ from, to }));
});

/** The provider × model breakdown, PLUS a day × feature × provider × model detail sheet, as a real
 *  workbook — same range/feature params as usage-summary, so what somebody sees on screen is
 *  exactly what they download. No row cap: rows are bounded by this app's own AI call volume,
 *  never the thousands a ticket/change export can reach. */
settingsRouter.get("/ai/usage-export.xlsx", requireSuperAdmin, async (req, res) => {
  const { from, to } = parseUsageRange(req);
  const feature = req.query.feature ? String(req.query.feature) : undefined;
  const [breakdown, dailyRows] = await Promise.all([
    getAIUsageBreakdown({ from, to, feature }),
    getAIUsageDailyDetail({ from, to, feature })
  ]);
  const buffer = await buildAiUsageWorkbook(breakdown.rows, dailyRows, {
    generatedBy: req.user!.name,
    workspace: requireTenantContext().orgSlug,
    from: breakdown.from,
    to: breakdown.to,
    feature: feature ?? null
  });
  res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
  res.setHeader("Content-Disposition", `attachment; filename="ai-usage-${breakdown.from}-to-${breakdown.to}.xlsx"`);
  res.setHeader("X-Export-Rows-Included", String(breakdown.rows.length + dailyRows.length));
  res.setHeader("Access-Control-Expose-Headers", "X-Export-Rows-Included, Content-Disposition");
  res.send(buffer);
});

/** Per-feature token consumption, cumulative and day by day — "what is spending the budget",
 *  as opposed to usage-summary's "what did we spend". Capped at a quarter: the response carries a
 *  row per day per feature, and a year of it would be a large payload built to be skimmed. */
settingsRouter.get("/ai/feature-usage", requireSuperAdmin, async (req, res) => {
  const days = Math.min(90, Math.max(1, Number(req.query.days) || 30));
  res.json(await getAIFeatureUsage(days));
});

// Exported for the schema-vs-registry guard test: every featureToggle the capability registry
// declares MUST be accepted here, because the AI tab's per-capability switches PATCH this exact
// route with exactly those keys — and this schema is `.strict()`, so a missing key is a 400 an
// admin sees as "Unrecognized key(s)" with no obvious cause. That is not hypothetical: the
// Project-risk, Plan-breakdown and Chat-triage switches all 400'd for exactly this reason after
// the autonomy card unified the toggles.
export const aiSettingsSchema = z.object({
  body: z
    .object({
      aiEnabled: z.boolean().optional(),
      autoTriageEnabled: z.boolean().optional(),
      autoTriageAutoApply: z.boolean().optional(),
      chatIngestionEnabled: z.boolean().optional(),
      projectRiskAgentEnabled: z.boolean().optional(),
      changeRiskNarrativeEnabled: z.boolean().optional(),
      changeDraftAssistEnabled: z.boolean().optional(),
      changeConflictBriefEnabled: z.boolean().optional(),
      changePirAssistEnabled: z.boolean().optional(),
      planBreakdownEnabled: z.boolean().optional(),
      requirementsStudioEnabled: z.boolean().optional(),
      openUiEnabled: z.boolean().optional(),
      documentSearchEnabled: z.boolean().optional(),
      // The allow-list IS the security boundary: only these model names are ever sent to a provider.
      documentSearchEmbeddingModel: z.enum(DOCUMENT_SEARCH_EMBEDDING_MODELS).optional(),
      aiAutoFailoverEnabled: z.boolean().optional(),
      duplicateDetectionEnabled: z.boolean().optional(),
      writingAssistantEnabled: z.boolean().optional(),
      commentSummaryEnabled: z.boolean().optional(),
      workspaceSearchEnabled: z.boolean().optional(),
      emailIngestionEnabled: z.boolean().optional(),
      weeklyDigestEnabled: z.boolean().optional(),
      ciFailureTriageEnabled: z.boolean().optional(),
      aiPrReviewSummaryEnabled: z.boolean().optional(),
      findingTriageEnabled: z.boolean().optional(),
      securityWeeklyDigestEnabled: z.boolean().optional(),
      statusReportEnabled: z.boolean().optional(),
      faceReviewSummaryEnabled: z.boolean().optional(),
      facePolicyCopilotEnabled: z.boolean().optional(),
      bugPatternDigestEnabled: z.boolean().optional(),
      // Missing here until a customer reported it: the column existed, the feature checked it, and
      // no route on the server would accept a write to it — so it was false on every workspace,
      // permanently, and the page told people to flip a switch that did not exist.
      // ai-settings-coverage.test.ts now fails when a *Enabled column has no control at all.
      practiceUpdateEnabled: z.boolean().optional(),
      assigneeSuggestionAiEnabled: z.boolean().optional(),
      staleTicketNudgeEnabled: z.boolean().optional(),
      aiPrInlineReviewEnabled: z.boolean().optional(),
      emailFailureTriageEnabled: z.boolean().optional(),
      celebrationMessagesEnabled: z.boolean().optional(),
      holidayWelcomeDesignsEnabled: z.boolean().optional(),
      // AI quality loop — see prisma AIInteraction. NOTE: this schema is `.strict()`, so a new
      // GlobalAISettings field MUST be listed here or the PATCH 400s with no obvious cause.
      aiCaptureEnabled: z.boolean().optional(),
      aiCaptureContentEnabled: z.boolean().optional(),
      aiCaptureRetentionDays: z.coerce.number().int().min(1).max(365).optional(),
      aiEvalJudgeEnabled: z.boolean().optional(),
      // The master latch for autonomy. Per-capability levels are NOT here — they live in their own
      // table behind /settings/ai/autonomy, precisely so this `.strict()` schema does not grow a
      // field per capability. This one boolean is the exception, and it is listed here because the
      // comment above is right: leaving it out would 400 the PATCH with no obvious cause.
      aiAutonomyEnabled: z.boolean().optional(),
      model: z.string().min(1).max(80).optional(),
      confidenceThreshold: z.coerce.number().min(0).max(1).optional(),
      monthlyBudgetUsd: z.coerce.number().min(0).optional().nullable(),
      provider: z.enum(["ANTHROPIC", "OPENAI_COMPATIBLE"]).optional(),
      // SSRF-validated at save time so a bad endpoint is refused on the form rather than
      // silently failing every later model call — see utils/egress.ts. Empty string stays legal:
      // it is how the UI CLEARS a configured endpoint.
      baseUrl: egressUrl(300).or(z.literal("")).optional().nullable(),
      // Empty string means "clear the stored key" (switch back to the env var fallback); a
      // non-empty string is encrypted before it ever touches the database. Omitting the field
      // entirely leaves whatever key is already stored untouched.
      apiKey: z.string().max(2000).optional()
    })
    .strict()
});

settingsRouter.patch("/ai", requireSuperAdmin, validate(aiSettingsSchema), async (req, res) => {
  const { apiKey, ...rest } = req.body as Record<string, unknown> & { apiKey?: string };
  const data: Record<string, unknown> = { ...rest, updatedById: req.user!.id };
  if (typeof apiKey === "string") data.apiKey = apiKey.length > 0 ? encryptSecret(apiKey) : null;

  const previousModel = rest.documentSearchEmbeddingModel === undefined ? undefined : (await prisma.globalAISettings.findUnique({ where: { id: "global" }, select: { documentSearchEmbeddingModel: true } }))?.documentSearchEmbeddingModel;
  const updated = await prisma.globalAISettings.upsert({
    where: { id: "global" },
    update: data,
    create: { id: "global", ...data }
  });
  // Switching document search (or AI) off empties the index, so nothing indexed while off-then-on is stale.
  if (rest.documentSearchEnabled === false || rest.aiEnabled === false) await purgeDocIndex();
  else await onEmbeddingModelSaved(previousModel ?? DEFAULT_DOCUMENT_SEARCH_EMBEDDING_MODEL, rest.documentSearchEmbeddingModel as string | undefined);
  await audit(req.user!.id, "settings.ai_updated", "GlobalAISettings", "global", { ...req.body, apiKey: undefined });
  // Deliberately destructured-and-discarded: the idiomatic way to strip one field from an object
  // without hand-listing every other one. sonarjs doesn't recognize the underscore convention this
  // codebase uses for it elsewhere.
  // eslint-disable-next-line sonarjs/no-unused-vars -- rest-sibling omit pattern
  const { apiKey: _omit, ...safeUpdated } = updated;
  res.json({ ...safeUpdated, apiKeySet: Boolean(updated.apiKey) });
});

/**
 * THE RANKED PROVIDER LIST (V9, provider-priority) — replaces `provider`/`baseUrl`/`apiKey`/
 * `model` on `aiSettingsSchema` above as the actual BYOK surface. Those four fields are left in
 * place (see the schema comment on GlobalAISettings) but nothing in the current UI writes to them
 * any more; this is where a Super Admin adds, edits, reorders, and removes providers.
 *
 * Its own sub-resource for the same reason `/ai/autonomy` is: a `.strict()` PATCH schema for a
 * LIST doesn't make sense (you don't "patch" a list's shape), and this now owns credentials —
 * mixing it into the general settings PATCH would make one giant handler respond wrong to a
 * partial payload that happened to omit a provider a caller didn't mean to touch.
 */
/*
 * BOTH USES OF THIS SCHEMA ARE `.strict()` — `.strict()` on create, `.partial().strict()` on
 * update — so a field that is not declared HERE is a 422, not an ignored extra. That is the right
 * default for a credential-carrying surface, and it is also the trap: adding a column to
 * AIProviderConfig and a control to the settings UI produces a save button that fails with
 * "Unrecognized key", with nothing in the message naming this file. And the mirror trap lives one
 * file away — `updateProviderConfig`'s field allowlist DROPS what it does not recognise, so a field
 * declared here and only here validates, returns 200, and never reaches the database. Both places.
 */
const providerConfigBodySchema = z.object({
  provider: z.enum(["ANTHROPIC", "OPENAI_COMPATIBLE", "LLAMA_CPP"]),
  label: z.string().max(60).optional().nullable(),
  // SSRF-validated at save time — see utils/egress.ts. Empty string/omitted both mean "no base
  // URL", matching ANTHROPIC's own default (baseUrl is meaningless for the native Messages API).
  //
  // ACCEPTED AND THEN IGNORED FOR LLAMA_CPP. That row's endpoint is derived server-side by
  // config/native-ai.ts and overwritten on every write (ai-provider-config.service.ts), because an
  // admin-supplied URL is the thing the egress gate exists to distrust and the native path skips
  // that gate. Ignored rather than refused so that reading a row and saving it back — which returns
  // the derived URL it was just shown — is not an error.
  baseUrl: egressUrl(300).or(z.literal("")).optional().nullable(),
  // Declared capacity, read by the demand filter in ai.service.ts. Null explicitly CLEARS a
  // declaration back to "no declared limit"; omitted leaves it alone, the same convention as every
  // other optional field here. The ceilings are loose sanity bounds, not product opinions — a
  // number below 1 cannot serve any call at all, and a million tokens is past anything a provider
  // in this decade will honour inside the 90-second call timeout.
  maxOutputTokens: z.number().int().min(1).max(1_000_000).optional().nullable(),
  contextWindow: z.number().int().min(1).max(10_000_000).optional().nullable(),
  model: z.string().min(1).max(80),
  // Non-empty encrypts before it ever touches the database; omitted on CREATE means "no key yet"
  // (legal for a local Ollama/LM Studio, which needs none); omitted on UPDATE leaves the stored
  // key untouched, same convention as GlobalAISettings.apiKey.
  apiKey: z.string().max(2000).optional(),
  enabled: z.boolean().optional(),
  // How many calls may run at once against this provider (ai-concurrency.service.ts). Capped at 64
  // rather than left open: a number far above the provider's real parallelism just recreates the
  // unbounded behaviour this exists to prevent.
  maxConcurrent: z.number().int().min(1).max(64).optional()
});

const createProviderConfigSchema = z.object({ body: providerConfigBodySchema.strict() });
settingsRouter.get("/ai/providers", requireSuperAdmin, async (_req, res) => {
  res.json(await listProviderConfigs());
});
settingsRouter.post("/ai/providers", requireSuperAdmin, validate(createProviderConfigSchema), async (req, res) => {
  res.status(201).json(await createProviderConfig(req.body, req.user!.id));
});

const updateProviderConfigSchema = z.object({
  params: z.object({ id: z.string().uuid() }),
  body: providerConfigBodySchema.partial().strict()
});
settingsRouter.patch("/ai/providers/:id", requireSuperAdmin, validate(updateProviderConfigSchema), async (req, res) => {
  res.json(await updateProviderConfig(String(req.params.id), req.body, req.user!.id));
});

settingsRouter.delete("/ai/providers/:id", requireSuperAdmin, async (req, res) => {
  await deleteProviderConfig(String(req.params.id), req.user!.id);
  res.status(204).end();
});

const reorderProviderConfigSchema = z.object({
  body: z.object({ orderedIds: z.array(z.string().uuid()).min(1) }).strict()
});
settingsRouter.post("/ai/providers/reorder", requireSuperAdmin, validate(reorderProviderConfigSchema), async (req, res) => {
  res.json(await reorderProviderConfigs(req.body.orderedIds, req.user!.id));
});

/** A RECOMMENDATION, not an automatic change — see getSuggestedProviderOrder's own header for why
 *  this stays a suggestion an admin applies (via the existing reorder endpoint) rather than
 *  something this route applies on its own. */
settingsRouter.get("/ai/providers/suggested-order", requireSuperAdmin, async (_req, res) => {
  res.json(await getSuggestedProviderOrder());
});

/** The "Test" button — a real, on-demand check of THIS ROW'S OWN configured model, not just
 *  reachability, separate from the passive status badge `GET /ai/providers` already returns
 *  (derived from actual recent traffic). Never writes consecutiveFailures/autoDemotedAt — that's
 *  the circuit breaker's own concern, reacting only to real feature calls, not a manual check a
 *  person ran out of curiosity. See testProviderConnectivity's own header for why this spends a
 *  tiny amount of real tokens rather than staying free. */
settingsRouter.post(
  "/ai/providers/:id/test",
  requireSuperAdmin,
  validate(z.object({ params: z.object({ id: z.string().uuid() }) })),
  async (req, res) => {
    const config = await prisma.aIProviderConfig.findUnique({ where: { id: String(req.params.id) } });
    if (!config) throw new AppError(404, "That provider configuration no longer exists — refresh and retry.");
    res.json(await testProviderConnectivity({ provider: config.provider, baseUrl: config.baseUrl, apiKey: resolveApiKey(config), model: config.model }));
  }
);

/**
 * AUTONOMY — how much authority each AI capability has, as opposed to whether it runs at all.
 *
 * Deliberately its own sub-resource rather than more fields on `aiSettingsSchema`: that schema is
 * `.strict()` and there are twenty-two capabilities, each with a level and five guardrails. Folding
 * them in would make the most-edited schema in the file grow by a field per capability shipped.
 *
 * `requireSuperAdmin` and NOT a new permission key — adding one would need idempotent backfill SQL
 * across every tenant database, for a screen only super admins can reach anyway.
 */
settingsRouter.get("/ai/autonomy", requireSuperAdmin, async (_req, res) => {
  res.json(await describeCapabilityCatalogue());
});

/** "HR data uses": the one provider HR data may go to, or null for the same as the rest (hr-ai-provider.ts). */
settingsRouter.put("/ai/hr-data-provider", requireSuperAdmin, async (req, res) => {
  res.json(await saveHrDataProvider({ id: req.user!.id, ip: req.ip }, req.body));
});

/** Turn one capability on or off, wherever its switch is stored (ai-capability-controls.service.ts). Answers its catalogue entry. */
settingsRouter.patch("/ai/capabilities/:capability/switch", requireSuperAdmin, async (req, res) => {
  // Parsed here, not in validate(), which checks the body but hands the raw one on.
  res.json(await switchCapability({ id: req.user!.id, ip: req.ip }, String(req.params.capability), capabilitySwitchBody.parse(req.body)));
});

const autonomySchema = z.object({
  body: z
    .object({
      capability: z.string().min(1).max(60),
      level: z.enum(["SUGGEST", "AUTO_APPLY", "AUTONOMOUS"]),
      // Guardrails are only read above SUGGEST. `null` clears one back to the registry default;
      // omitting it leaves whatever is stored.
      maxChangesPerRun: z.coerce.number().int().min(1).max(200).nullable().optional(),
      maxRunsPerDay: z.coerce.number().int().min(1).max(1000).nullable().optional(),
      maxCostUsdPerRun: z.coerce.number().min(0).max(1000).nullable().optional(),
      undoWindowHours: z.coerce.number().int().min(1).max(720).nullable().optional(),
      scopeProjectIds: z.array(z.string().uuid()).nullable().optional()
    })
    .strict()
});

settingsRouter.patch("/ai/autonomy", requireSuperAdmin, validate(autonomySchema), async (req, res) => {
  const { capability, level, ...guardrails } = req.body as {
    capability: string;
    level: "SUGGEST" | "AUTO_APPLY" | "AUTONOMOUS";
  } & Record<string, unknown>;

  // setCapabilityLevel throws 404 for an unknown capability and 422 for a level above the
  // product's ceiling — the first of the two clamps. resolveAutonomy applies the same rule again
  // on read, because a bad request and a row that arrived some other way are different threats.
  const resolved = await setCapabilityLevel({
    capability,
    level,
    updatedById: req.user!.id,
    guardrails: guardrails as Parameters<typeof setCapabilityLevel>[0]["guardrails"]
  });

  await audit(req.user!.id, "settings.ai_autonomy_updated", "AiCapabilityPolicy", capability, {
    requested: level,
    effective: resolved.effectiveLevel
  }, {
    // An administrator raising what a machine may do unattended is exactly the row an auditor
    // comes looking for, so it records the transition rather than just the new value.
    before: { level: resolved.requestedLevel === level ? undefined : resolved.requestedLevel },
    after: { level, effective: resolved.effectiveLevel },
    ipAddress: req.ip
  });

  res.json(resolved);
});

const availableModelsSchema = z.object({
  body: z
    .object({
      // All optional so the settings UI can preview models against a not-yet-saved draft
      // (provider just switched, a key just typed) — same "explicit inline value, falling back
      // to what's already saved" convention as /mail/test-connection above. Anthropic is
      // deliberately not handled here: its model list is small/stable and already a fixed
      // dropdown in the UI (packages/shared's `aiModels`), not something worth a live API call.
      baseUrl: egressUrl(300).or(z.literal("")).optional(),
      apiKey: z.string().max(2000).optional()
    })
    .strict()
});

/**
 * Lists the real model ids an OpenAI-compatible endpoint serves, so the BYOK model field can be
 * a picker instead of a free-text guess. Never throws on a remote failure — an unreachable
 * endpoint, a bad key, or a provider that doesn't implement `/models` all just mean "nothing to
 * show," and the UI falls back to manual entry, exactly like /mail/test-connection's `{ ok:
 * false }` shape rather than a hard error.
 */
settingsRouter.post("/ai/available-models", requireSuperAdmin, validate(availableModelsSchema), async (req, res) => {
  const saved = await getGlobalAISettings();
  const baseUrl = req.body.baseUrl || saved.baseUrl;
  if (!baseUrl) return res.json({ ok: false, models: [], message: "No base URL configured for this provider." });

  const apiKey = typeof req.body.apiKey === "string" && req.body.apiKey.length > 0 ? req.body.apiKey : resolveApiKey(saved);

  try {
    const models = await listAvailableOpenAICompatibleModels(baseUrl, apiKey);
    res.json({ ok: true, models });
  } catch (error) {
    res.json({ ok: false, models: [], message: (error as Error).message });
  }
});

/**
 * WHAT THIS MACHINE COULD ACTUALLY RUN — the hardware snapshot (container-aware, see
 * services/hardware-probe.service.ts) plus a fit estimate for every entry in the curated native
 * model catalogue, so the picker can grey out what will not fit and say why in words.
 *
 * STRICTLY READ-ONLY, and that is a design constraint rather than an accident of this block being
 * early. It reads `/proc` and `/sys`, does arithmetic, and returns. It starts nothing, downloads
 * nothing and writes nothing — no audit entry either, because there is no state change to record
 * and a settings page polling this would otherwise fill the audit log with noise.
 *
 * `requireSuperAdmin` to match every other GET in this file: this reports the host's CPU model,
 * memory, container runtime and free disk, which is infrastructure detail an ordinary user has no
 * business reading. No new permission key, for the reason given on the autonomy routes below —
 * a new key needs idempotent backfill SQL in a migration, and this needs no finer grain than the
 * neighbouring AI settings already have.
 *
 * The disk figure is measured on the model directory once one exists and on `storageRoot()` before
 * that — free space is a property of the VOLUME, not the folder, and an operator who pointed
 * NATIVE_AI_MODEL_DIR at a second disk must not be shown the first one's number. See
 * `nativeModelDiskPath` for why the fallback is right rather than merely convenient.
 */
settingsRouter.get("/ai/native/capability", requireSuperAdmin, async (_req, res) => {
  res.json(await describeNativeCapability(nativeModelDiskPath()));
});

/**
 * THE MODEL STORE AND THE RUNTIME — everything that turns "this machine could run a model" into
 * "this machine is running one".
 *
 * ALL OF THESE ARE SAFE TO CALL WHEN NOTHING IS CONFIGURED, and that is a hard requirement rather
 * than politeness: the settings screen renders them on first paint, before any operator has done
 * anything. An empty store is `[]`, an unconfigured runtime is a status of "off" or "unavailable"
 * with a sentence saying why, and neither is ever a 500. The only routes that refuse are the ones
 * being ASKED to do something impossible — download a model with no disk space (507, with both
 * numbers), start a model that was never downloaded (409), benchmark a runtime that is not ready
 * (409) — and each of those refusals is the answer, not an error.
 *
 * `requireSuperAdmin` throughout, matching the capability route above and every other AI setting in
 * this file. These spend gigabytes of disk and a host's CPU; they are not a per-user surface.
 *
 * The Zod schemas are `.strict()` like every other schema in this file, and for the same reason
 * stated on `providerConfigBodySchema`: an undeclared key is a typo'd write silently doing nothing.
 */
const nativeModelIdSchema = z.string().min(1).max(80);

settingsRouter.get("/ai/native/downloads", requireSuperAdmin, async (_req, res) => {
  res.json(await listNativeDownloads());
});

settingsRouter.get(
  "/ai/native/downloads/:id",
  requireSuperAdmin,
  validate(z.object({ params: z.object({ id: z.string().uuid() }).strict() })),
  async (req, res) => {
    res.json(await getNativeDownload(String(req.params.id)));
  }
);

/**
 * Begin fetching a catalogue model. Returns the job row immediately — the transfer runs detached and
 * the UI polls, which is this codebase's only pattern for long work (there is no SSE and no
 * WebSocket here; see AgentRunsCard for the precedent this follows).
 */
const startNativeDownloadSchema = z.object({ body: z.object({ modelId: nativeModelIdSchema }).strict() });
settingsRouter.post("/ai/native/downloads", requireSuperAdmin, validate(startNativeDownloadSchema), async (req, res) => {
  const row = await startNativeDownload(String(req.body.modelId), req.user!.id);
  await audit(req.user!.id, "settings.ai_native_download_started", "NativeModelDownload", row.id, { modelId: row.modelId }, { ipAddress: req.ip });
  res.status(201).json(row);
});

settingsRouter.post(
  "/ai/native/downloads/:id/cancel",
  requireSuperAdmin,
  validate(z.object({ params: z.object({ id: z.string().uuid() }).strict() })),
  async (req, res) => {
    const row = await cancelNativeDownload(String(req.params.id));
    await audit(req.user!.id, "settings.ai_native_download_cancelled", "NativeModelDownload", row.id, { modelId: row.modelId }, { ipAddress: req.ip });
    res.json(row);
  }
);

/** Removes the FILE as well as the row — several gigabytes, so it is audited with the model named.
 *  Refuses (409) while a download is running: cancel it first, so the two halves cannot race. */
settingsRouter.delete(
  "/ai/native/downloads/:id",
  requireSuperAdmin,
  validate(z.object({ params: z.object({ id: z.string().uuid() }).strict() })),
  async (req, res) => {
    const existing = await getNativeDownload(String(req.params.id));
    await deleteNativeModel(existing.id);
    await audit(req.user!.id, "settings.ai_native_model_deleted", "NativeModelDownload", existing.id, { modelId: existing.modelId }, { ipAddress: req.ip });
    res.status(204).end();
  }
);

/** Who runs llama-server here, whether it is up, and — when it is not — the sentence explaining it.
 *  Never a 500 and never a throw; "off" is a perfectly good answer. */
settingsRouter.get("/ai/native/runtime", requireSuperAdmin, async (_req, res) => {
  res.json(await getNativeRuntimeStatus());
});

/**
 * THE ENGINE — how `llama-server` itself gets onto this host, as opposed to a model's weights.
 *
 * WHY THIS BLOCK EXISTS. Everything above it worked and was still unusable: a model downloaded,
 * verified and hashed, and the panel's last word was "install llama.cpp on this host and point
 * NATIVE_AI_SERVER_BIN at the binary". For a product whose promise is "pick a model, download it,
 * run it", that is a wall with an instruction painted on it.
 *
 * THE GET IS READ-ONLY AND SAFE ON FIRST PAINT, like the capability route beside it: it resolves
 * what WOULD be fetched here, without touching the network, so the screen can state the release, the
 * host, the asset name and the size BEFORE the button is enabled. On Alpine it resolves to a refusal
 * with the sidecar instructions in it, which is an answer and not an error.
 *
 * THE POST IS THE ONLY THING IN THIS CODEBASE THAT FETCHES AND THEN EXECUTES A BINARY, and it is
 * deliberately shaped like the most consequential button on the screen: SUPER_ADMIN only, audited
 * with the release tag and asset name in the entry, and never reachable from boot. A 422 means this
 * host has no published build (musl, an unsupported architecture) and its message says what to do
 * instead; a 409 means the mode is `external`/`off` and a binary here would sit unused.
 */
settingsRouter.get("/ai/native/engine", requireSuperAdmin, async (_req, res) => {
  const { mode } = await resolveNativeRuntimeMode();
  const binary = resolveServerBinary();
  res.json(await describeNativeEngine(mode, binary));
});

settingsRouter.post("/ai/native/engine/install", requireSuperAdmin, async (req, res) => {
  const { mode } = await resolveNativeRuntimeMode();
  const row = await startNativeEngineInstall(mode, req.user!.id);
  await audit(
    req.user!.id,
    "settings.ai_native_engine_install_started",
    "NativeEngineInstall",
    row.id,
    { releaseTag: row.releaseTag, assetName: row.assetName, sourceUrl: row.sourceUrl },
    { ipAddress: req.ip }
  );
  res.status(201).json(row);
});

settingsRouter.post(
  "/ai/native/engine/install/:id/cancel",
  requireSuperAdmin,
  validate(z.object({ params: z.object({ id: z.string().uuid() }).strict() })),
  async (req, res) => {
    const row = await cancelNativeEngineInstall(String(req.params.id));
    await audit(req.user!.id, "settings.ai_native_engine_install_cancelled", "NativeEngineInstall", row.id, { releaseTag: row.releaseTag }, { ipAddress: req.ip });
    res.json(row);
  }
);

/** Removes an installed release from disk. Audited with the tag because it is the inverse of the
 *  install, and because "which llama.cpp is this box running" must stay answerable from the log. */
settingsRouter.delete(
  "/ai/native/engine/:releaseTag",
  requireSuperAdmin,
  validate(z.object({ params: z.object({ releaseTag: z.string().regex(/^b\d{3,7}$/) }).strict() })),
  async (req, res) => {
    const releaseTag = String(req.params.releaseTag);
    await removeNativeEngine(releaseTag);
    await audit(req.user!.id, "settings.ai_native_engine_removed", "NativeEngineInstall", releaseTag, { releaseTag }, { ipAddress: req.ip });
    res.status(204).end();
  }
);

/**
 * Start the runtime on one downloaded model. Every knob is optional and defaults to what
 * `estimateNativeModelFit` recommends for THIS machine at the model's MEASURED size — an operator
 * should be able to press Start without first learning what a KV cache is.
 */
const startNativeRuntimeSchema = z.object({
  body: z
    .object({
      modelId: nativeModelIdSchema,
      // Bounded by the catalogue's own ladder at the top end; llama.cpp refuses anything under 256.
      contextTokens: z.number().int().min(256).max(131072).optional(),
      threads: z.number().int().min(1).max(256).optional(),
      kvCacheType: z.enum(nativeKvCacheTypes).optional(),
      // Mirrors AIProviderConfig.maxConcurrent's own ceiling — the two describe the same capacity
      // from opposite ends and must not be able to disagree about what is expressible.
      parallelSlots: z.number().int().min(1).max(64).optional()
    })
    .strict()
});
settingsRouter.post("/ai/native/runtime/start", requireSuperAdmin, validate(startNativeRuntimeSchema), async (req, res) => {
  const body = req.body as { modelId: string; contextTokens?: number; threads?: number; kvCacheType?: NativeKvCacheType; parallelSlots?: number };
  const launch = await planLaunch(body.modelId, body);
  const status = await startNativeRuntime(launch);
  await audit(req.user!.id, "settings.ai_native_runtime_started", "NativeRuntime", body.modelId, { state: status.state, contextTokens: launch.contextTokens }, { ipAddress: req.ip });
  res.json(status);
});

settingsRouter.post("/ai/native/runtime/stop", requireSuperAdmin, async (req, res) => {
  const status = await stopNativeRuntime();
  await audit(req.user!.id, "settings.ai_native_runtime_stopped", "NativeRuntime", status.modelId ?? "none", { state: status.state }, { ipAddress: req.ip });
  res.json(status);
});

settingsRouter.post("/ai/native/runtime/restart", requireSuperAdmin, async (req, res) => {
  const status = await restartNativeRuntime();
  await audit(req.user!.id, "settings.ai_native_runtime_restarted", "NativeRuntime", status.modelId ?? "none", { state: status.state }, { ipAddress: req.ip });
  res.json(status);
});

/**
 * MEASURE THE MACHINE. Replaces the fit estimator's assumed-bandwidth guess with a real
 * time-to-first-token and generation rate, and returns the `maxOutputTokens` those imply — which is
 * the number `AIProviderConfig.maxOutputTokens` should hold, and the reason this whole block exists.
 * Applying it is deliberately a separate act (PATCH the provider row); a benchmark that silently
 * rewrote routing would be a measurement with a side effect.
 */
const nativeBenchmarkSchema = z.object({ body: z.object({ modelId: nativeModelIdSchema }).strict() });
settingsRouter.post("/ai/native/benchmark", requireSuperAdmin, validate(nativeBenchmarkSchema), async (req, res) => {
  const result = await runNativeBenchmark(String(req.body.modelId));
  await audit(req.user!.id, "settings.ai_native_benchmarked", "NativeModelDownload", result.download.id, {
    modelId: result.download.modelId,
    tokensPerSecond: result.benchmark.tokensPerSecond,
    suggestedMaxOutputTokens: result.benchmark.suggestedMaxOutputTokens
  }, { ipAddress: req.ip });
  res.json(result);
});

/**
 * SSO configuration (Phase B4) — lives entirely in the control-plane database (OrgSsoConfig/
 * OrgAuthMethod), not the tenant database, since it's about how people authenticate INTO this
 * org, not something the org's own tenant schema needs to know about. `clientSecretSet`
 * mirrors the same write-only-secret masking convention used everywhere else in this app
 * (GlobalAISettings.apiKey, EmailIntakeSettings.imapPassword) — the encrypted value is never
 * returned to the client, only whether one is saved.
 */
/** One provider's row as the card reads it — the same shape from GET and from PATCH. */
function ssoConfigView(c: OrgSsoConfig) {
  return {
    provider: c.providerType,
    isEnabled: c.isEnabled,
    clientId: c.clientId,
    clientSecretSet: Boolean(c.encryptedClientSecret),
    tenantHint: c.tenantHint,
    idpEntityId: c.idpEntityId,
    idpSsoUrl: c.idpSsoUrl,
    idpCertificateSet: Boolean(c.idpCertificate),
    spEntityId: c.spEntityId,
    ldapUrl: c.ldapUrl,
    ldapBindDn: c.ldapBindDn,
    ldapBindCredentialSet: Boolean(c.encryptedLdapBindCredential),
    ldapSearchBase: c.ldapSearchBase,
    ldapUserFilter: c.ldapUserFilter,
    ldapTlsRejectUnauthorized: c.ldapTlsRejectUnauthorized,
    lastTestedAt: c.lastTestedAt,
    lastTestStatus: c.lastTestStatus,
    lastTestMessage: c.lastTestMessage,
    lastSuccessfulLoginAt: c.lastSuccessfulLoginAt,
    // The certificate is public, so its facts can be read back in full — and an expiry an admin
    // cannot see is an outage with a date on it. Null for every non-SAML provider. For a rollover
    // bundle, the certificate that expires LAST — that is when sign-in actually stops.
    certificate: describeCertificate(c.idpCertificate),
    certificateCount: certificatePems(c.idpCertificate).length,
    // Just-in-time account creation (audit H5). An absent column reads as today's behaviour: on, any domain.
    jitEnabled: c.jitEnabled !== false,
    jitAllowedDomains: readJitAllowedDomains(c.jitAllowedDomains)
  };
}

/**
 * The directory of THIS admin's latest Microsoft sign-in, from their own `auth.sso_login` audit rows
 * (auth.service.ts#recordSsoSignIn writes the `tid` there). It is the safest restriction to suggest:
 * the person confirming it is, by construction, not locked out by it.
 */
async function latestOwnMicrosoftDirectory(userId: string): Promise<string | null> {
  const rows = await prisma.auditLog.findMany({
    where: { actorId: userId, action: "auth.sso_login" },
    orderBy: { createdAt: "desc" },
    take: 20,
    select: { metadata: true }
  });
  for (const row of rows) {
    const metadata = row.metadata as { provider?: unknown; directory?: unknown } | null;
    if (metadata?.provider === "MICROSOFT" && typeof metadata.directory === "string") return metadata.directory;
  }
  return null;
}

/**
 * What "Restrict to my directory" needs (audit C1, staged): every directory people have signed in
 * from, with counts and email domains — so the admin sees who would be shut out BEFORE confirming —
 * and the suggested one: their own latest Microsoft sign-in's directory, else the most frequent.
 */
async function microsoftDirectoryView(orgId: string, adminId: string) {
  const [observed, own] = await Promise.all([observedMicrosoftDirectories(orgId), latestOwnMicrosoftDirectory(adminId)]);
  const mostFrequent = observed[0]?.tenantId ?? null;
  let suggestedFrom: "your-sign-in" | "most-frequent" | null = null;
  if (own) suggestedFrom = "your-sign-in";
  else if (mostFrequent) suggestedFrom = "most-frequent";
  return { observed, suggestedTenantId: own ?? mostFrequent, suggestedFrom };
}

const ANY_MICROSOFT_DIRECTORY_WARNING =
  "This Microsoft configuration has no Directory (tenant) ID, so any Microsoft account — from any organization, and possibly personal accounts — can sign in, matched to people here by email address alone. Restrict it to your directory.";

/**
 * A Microsoft configuration must name ONE directory (audit C1) — staged so nobody is locked out:
 *  - a NEW configuration (nothing saved with a client ID yet) is refused without a real tenant ID;
 *  - a PINNED configuration cannot be un-pinned (blank, `common`, `organizations`, `consumers`);
 *  - an EXISTING blank configuration stays editable — its sign-ins keep working — and every save says
 *    why it should not stay that way. The card's "Restrict to my directory" is the way forward.
 * Returns the warnings for the response; refuses with 422 otherwise.
 */
async function microsoftTenantWarnings(orgId: string, providerType: SsoProviderKey, data: Record<string, unknown>): Promise<string[]> {
  if (providerType !== "MICROSOFT") return [];
  const existing = await controlPrisma.orgSsoConfig.findUnique({
    where: { organizationId_providerType: { organizationId: orgId, providerType } }
  });
  const tenantHint = "tenantHint" in data ? (data.tenantHint as string | null) : (existing?.tenantHint ?? null);
  if (!isMultiTenantMicrosoftAuthority(tenantHint)) return [];

  if (existing?.tenantHint && !isMultiTenantMicrosoftAuthority(existing.tenantHint)) {
    throw new AppError(
      422,
      `This configuration is restricted to directory ${existing.tenantHint}. Removing the Directory (tenant) ID would let any Microsoft account sign in — enter another directory's ID instead.`
    );
  }
  if (!existing?.clientId) {
    throw new AppError(
      422,
      "Enter your Directory (tenant) ID — the GUID on your Azure app registration's Overview page. Without it any Microsoft account, from any organization, could sign in to this workspace."
    );
  }
  return [ANY_MICROSOFT_DIRECTORY_WARNING];
}

settingsRouter.get("/sso", requireSuperAdmin, async (req, res) => {
  const { orgId } = requireTenantContext();
  const [configs, authMethod, claims, microsoftDirectories] = await Promise.all([
    controlPrisma.orgSsoConfig.findMany({ where: { organizationId: orgId } }),
    controlPrisma.orgAuthMethod.findUnique({ where: { organizationId: orgId } }),
    claimsForOrg(orgId),
    microsoftDirectoryView(orgId, req.user!.id)
  ]);
  res.json({
    providers: configs.map(ssoConfigView),
    passwordLoginEnabled: authMethod?.passwordLoginEnabled ?? true,
    requireSsoOnly: authMethod?.requireSsoOnly ?? false,
    requireMfa: authMethod?.requireMfa ?? false,
    // What the admin registers with their IdP, absolute and exactly as the flows send it (audit M4).
    registration: ssoRegistrationValues(configs.find((c) => c.providerType === "SAML")?.spEntityId),
    // The workspace's claimed company domains — the card's suggested "allowed domains" list for
    // automatic account creation, so the safe setting is one click rather than a research task.
    claimedDomains: claims.map((claim) => claim.domain),
    microsoftDirectories
  });
});

const ssoConfigSchema = z.object({
  params: z.object({ provider: z.enum(["google", "microsoft", "saml", "ldap"]) }),
  body: z
    .object({
      isEnabled: z.boolean().optional(),
      // OIDC (Google/Microsoft) fields.
      clientId: z.string().max(255).optional().nullable(),
      // Empty string clears the stored secret; omit to leave it untouched (same convention as
      // GlobalAISettings.apiKey above).
      clientSecret: z.string().max(2000).optional(),
      tenantHint: z.string().max(255).optional().nullable(),
      // SAML fields — idpCertificate is the IdP's PUBLIC signing cert, not a secret, so unlike
      // clientSecret it's stored (and can be read back as "set") without masking.
      idpEntityId: z.string().max(500).optional().nullable(),
      // HTTPS, not merely "a URL". This was `.url()`, which accepts http:// — and a SAML assertion
      // carried over plaintext http is interceptable and replayable, which is the whole trust model
      // gone. No production IdP publishes a plaintext sign-on endpoint. Existing rows are left
      // alone: this validates writes, so a workspace that somehow has one keeps working until
      // somebody edits that field.
      idpSsoUrl: z
        .string()
        .max(500)
        .url()
        .refine((value) => value.toLowerCase().startsWith("https://"), "must be an https:// URL")
        .optional()
        .nullable(),
      // Parsed, not merely length-checked. This was `z.string().max(10_000)`, so any prose at all
      // saved cleanly and the failure surfaced at a real user's first sign-in attempt instead.
      // `describeCertificate` accepts the bare base64 an Okta metadata blob carries as well as
      // PEM-armoured exports, because IdP consoles hand out both.
      idpCertificate: z
        .string()
        .max(10_000)
        .refine((value) => value.trim() === "" || describeCertificate(value) !== null, "isn't a readable X.509 certificate")
        .optional()
        .nullable(),
      spEntityId: z.string().max(500).optional().nullable(),
      // LDAP fields — ldapBindCredential follows the same empty-string-clears / omit-leaves
      // convention as clientSecret above.
      // Scheme-checked: this was `z.string().max(500)`, so "not a url" saved without complaint.
      ldapUrl: z
        .string()
        .max(500)
        .refine((value) => value === "" || /^ldaps?:\/\//i.test(value), "must start with ldap:// or ldaps://")
        .optional()
        .nullable(),
      ldapBindDn: z.string().max(500).optional().nullable(),
      ldapBindCredential: z.string().max(2000).optional(),
      ldapSearchBase: z.string().max(500).optional().nullable(),
      ldapUserFilter: z.string().max(255).optional().nullable(),
      ldapTlsRejectUnauthorized: z.boolean().optional(),
      // Just-in-time account creation (audit H5) — see services/sso-jit.service.ts. Domains are
      // checked here and NORMALISED in the handler (jitColumns): validate() keeps the raw body.
      jitEnabled: z.boolean().optional(),
      jitAllowedDomains: z
        .array(z.string().max(253).refine((value) => normaliseJitDomain(value) !== null, "isn't a domain like example.com"))
        .max(50)
        .optional()
        .nullable()
    })
    .strict()
});

/**
 * `jitAllowedDomains` as the column stores it: lower-case ASCII, de-duplicated, and NULL (any domain)
 * for an absent or EMPTIED list — `[]` would otherwise read as "nobody", turning a cleared field into a
 * silent refusal of every new person. Untouched when the request did not mention it.
 */
function jitColumns(body: Record<string, unknown>): Record<string, unknown> {
  if (!("jitAllowedDomains" in body)) return {};
  const raw: unknown[] = Array.isArray(body.jitAllowedDomains) ? body.jitAllowedDomains : [];
  const domains = [...new Set(raw.map((value) => normaliseJitDomain(String(value))).filter((value): value is string => value !== null))];
  return { jitAllowedDomains: domains.length > 0 ? domains : ControlPrisma.DbNull };
}

/** The four providers this workspace can configure, as the control-plane column spells them.
 *  Named once because five copies of the same union is what tripped `sonarjs/use-type-alias`,
 *  and because the next provider should be one edit rather than five. */
type SsoProviderKey = "GOOGLE" | "MICROSOFT" | "SAML" | "LDAP";

const SSO_PROVIDER_LABEL: Record<SsoProviderKey, string> = {
  GOOGLE: "Google",
  MICROSOFT: "Microsoft",
  SAML: "SAML",
  LDAP: "LDAP"
};

/**
 * What each provider actually needs before it can be switched on, in the words an admin sees.
 *
 * There was no such check at all: `isEnabled: true` saved happily on a row where every credential
 * field was null, and the failure surfaced as an opaque error at a real user's first sign-in.
 *
 * Keyed on the COLUMN names, so the merged-row check below reads the same shape whether a value
 * arrived in this request or was already stored. `tenantHint` is deliberately absent from
 * MICROSOFT: it is enforced separately and STAGED (microsoftTenantWarnings) — required for a new
 * configuration, tolerated with a warning on an existing blank one so its sign-ins keep working.
 */
const SSO_REQUIRED_FIELDS: Record<SsoProviderKey, Array<[column: string, label: string]>> = {
  GOOGLE: [
    ["clientId", "the client ID"],
    ["encryptedClientSecret", "the client secret"]
  ],
  MICROSOFT: [
    ["clientId", "the client ID"],
    ["encryptedClientSecret", "the client secret"]
  ],
  SAML: [
    ["idpEntityId", "the IdP entity ID"],
    ["idpSsoUrl", "the IdP sign-on URL"],
    ["idpCertificate", "the signing certificate"]
  ],
  LDAP: [
    ["ldapUrl", "the directory URL"],
    ["ldapBindDn", "the bind DN"],
    ["encryptedLdapBindCredential", "the bind password"],
    ["ldapSearchBase", "the search base"]
  ]
};

function missingSsoFields(providerType: SsoProviderKey, merged: Record<string, unknown>): string[] {
  return SSO_REQUIRED_FIELDS[providerType]
    .filter(([column]) => {
      const value = merged[column];
      return value === null || value === undefined || (typeof value === "string" && value.trim() === "");
    })
    .map(([, label]) => label);
}

/**
 * THE OTHER HALF OF THE LOCKOUT GATE (audit M6).
 *
 * Turning `requireSsoOnly` ON is gated on a provider somebody has actually signed in through (see
 * PATCH /auth-method below). Nothing stopped what came next: switch that provider OFF, or clear one of
 * its credentials, and password sign-in stays refused for everyone while the only SSO way in is gone —
 * the workspace, its super admin included, is locked out until a platform operator intervenes.
 *
 * So while SSO-only is on, an edit that would leave NO enabled, complete provider with a recorded
 * sign-in is refused with 409 and the way out. Ordinary edits to a proven provider are untouched, and
 * turning SSO-only off is never gated, so this can never trap anybody — it only puts the steps in an
 * order that keeps a door open.
 */
async function assertKeepsAProvenProvider(orgId: string, providerType: SsoProviderKey, data: Record<string, unknown>): Promise<void> {
  const authMethod = await controlPrisma.orgAuthMethod.findUnique({ where: { organizationId: orgId } });
  if (!authMethod?.requireSsoOnly) return;

  const configs = await controlPrisma.orgSsoConfig.findMany({ where: { organizationId: orgId } });
  const usable = (row: Record<string, unknown> & { providerType: string }) =>
    row.isEnabled === true && Boolean(row.lastSuccessfulLoginAt) && missingSsoFields(row.providerType as SsoProviderKey, row).length === 0;

  const target = configs.find((row) => row.providerType === providerType);
  if (!target || !usable(target) || usable({ ...target, ...data })) return;
  if (configs.some((row) => row.providerType !== providerType && usable(row))) return;

  throw new AppError(
    409,
    `${SSO_PROVIDER_LABEL[providerType]} is the only sign-in method anyone has used while "Require SSO only" is on — switching it off or removing its credentials would lock everyone out, you included. Turn off "Require SSO only" first, or sign in once through another provider.`
  );
}

/** Would saving this change anything? A secret that was sent counts as changed: sealed again, it is never the same. */
function differs(stored: object | null, data: Record<string, unknown>, counts: (key: string) => boolean = () => true): boolean {
  const row = (stored ?? {}) as Record<string, unknown>;
  return Object.keys(data).some((key) => counts(key) && (row[key] ?? null) !== (data[key] ?? null));
}

settingsRouter.patch("/sso/:provider", requireSuperAdmin, validate(ssoConfigSchema), async (req, res) => {
  const { orgId } = requireTenantContext();
  const providerType = String(req.params.provider).toUpperCase() as SsoProviderKey;

  // Plan-tier enforcement (Phase B7): an org can only ENABLE a provider its tier allows —
  // editing/saving credentials for a not-yet-enabled provider is still allowed (so an org
  // mid-upgrade can stage config ahead of time), only flipping isEnabled: true is gated.
  const willBeEnabled = req.body.isEnabled === true;

  if (willBeEnabled) {
    const allowed = await getAllowedSsoProviders(orgId);
    if (!allowed.includes(providerType)) {
      throw new AppError(403, `${SSO_PROVIDER_LABEL[providerType]} sign-in isn't available on this workspace's current plan.`);
    }
  }

  const { clientSecret, ldapBindCredential, ...rest } = req.body as Record<string, unknown> & {
    clientSecret?: string;
    ldapBindCredential?: string;
  };
  const data: Record<string, unknown> = { ...rest, ...jitColumns(rest) };
  if (typeof clientSecret === "string") data.encryptedClientSecret = clientSecret.length > 0 ? encryptSecret(clientSecret) : null;
  if (typeof ldapBindCredential === "string") data.encryptedLdapBindCredential = ldapBindCredential.length > 0 ? encryptSecret(ldapBindCredential) : null;

  // COMPLETENESS IS CHECKED AGAINST THE MERGED ROW, not against `req.body`.
  //
  // This route is a PATCH and an upsert, so an admin who saved credentials last week and today
  // sends only `{ isEnabled: true }` must pass — the credentials are in the database, not in this
  // request. Validating the body alone would reject exactly the sequence the UI produces.
  //
  // Only ENABLING is gated. Saving an incomplete draft stays allowed, which is what preserves the
  // documented "stage config ahead of an upgrade" behaviour the plan-tier check above relies on.
  const existing = await controlPrisma.orgSsoConfig.findUnique({
    where: { organizationId_providerType: { organizationId: orgId, providerType } }
  });
  if (willBeEnabled) {
    const missing = missingSsoFields(providerType, { ...existing, ...data } as Record<string, unknown>);
    if (missing.length > 0) {
      throw new AppError(
        422,
        `${SSO_PROVIDER_LABEL[providerType]} sign-in can't be switched on yet — ${missing.join(", ")} ${missing.length === 1 ? "is" : "are"} still missing.`
      );
    }
  }

  await assertKeepsAProvenProvider(orgId, providerType, data);
  const warnings = await microsoftTenantWarnings(orgId, providerType, data);

  // A PASS DOES NOT SURVIVE AN EDIT TO WHAT IT TESTED.
  //
  // Without this, the `requireSsoOnly` gate below is defeated by ordering: test a working config,
  // then paste a wrong secret, and the stale PASS still satisfies the gate. Any change to a field
  // the test actually exercises clears the result back to "never tested", so the admin has to
  // prove the NEW value. `isEnabled` is excluded — flipping the switch changes nothing the test
  // measured, and clearing on it would make the gate unsatisfiable (enabling would erase the very
  // PASS that permitted it).
  const testedFields = SSO_REQUIRED_FIELDS[providerType].map(([column]) => column);
  const touchesTestedField = Object.keys(data).some((key) => testedFields.includes(key) || key === "tenantHint" || key === "ldapUserFilter");
  if (touchesTestedField) {
    data.lastTestStatus = null;
    data.lastTestMessage = null;
    data.lastTestedAt = null;
  }

  if (differs(existing, data, (key) => !key.startsWith("jit") && !key.startsWith("lastTest"))) await noteSignInChange(req, `SSO_${providerType}`, { fresh: existing === null });
  const updated = await controlPrisma.orgSsoConfig.upsert({
    where: { organizationId_providerType: { organizationId: orgId, providerType } },
    update: data,
    create: { organizationId: orgId, providerType, ...data }
  });
  await audit(req.user!.id, "settings.sso_updated", "OrgSsoConfig", updated.id, { provider: providerType, ...req.body, clientSecret: undefined, ldapBindCredential: undefined });
  res.json({ ...ssoConfigView(updated), warnings });
});

/* ---------- SSO connection test ---------- */

const ssoTestSchema = z.object({
  params: z.object({ provider: z.enum(["google", "microsoft", "saml", "ldap"]) }),
  body: z
    .object({
      /** Optional address to run the LDAP user filter against — proves the filter finds a real
       *  person, not only that the directory answers a bind. */
      probeEmail: z.string().email().max(255).optional()
    })
    .strict()
});

/**
 * POST /sso/:provider/test-connection — proves the SAVED configuration works, right now.
 *
 * Deliberately tests what is IN THE DATABASE rather than what is in the form, unlike
 * /mail/test-connection which merges unsaved fields. The difference matters here: the thing this
 * result gates (`requireSsoOnly`, below) is a decision about the stored configuration, and a pass
 * recorded against values that were never saved would be exactly the false assurance this whole
 * change exists to remove. Save first, then test — the UI does that in one action.
 *
 * The result is RECORDED, and a failure is a 200 with `ok: false`, not an error status. "Your IdP
 * is unreachable" is the answer to the admin's question, not a failure to handle it.
 */
settingsRouter.post("/sso/:provider/test-connection", requireSuperAdmin, validate(ssoTestSchema), async (req, res) => {
  const { orgId } = requireTenantContext();
  const providerType = String(req.params.provider).toUpperCase() as SsoProviderKey;

  // Gated on the plan exactly as ENABLING is (PATCH above). A test makes this server open a
  // connection to an address the admin typed; a workspace whose plan has no use for the provider has
  // no reason to be able to do that (audit M8).
  const allowed = await getAllowedSsoProviders(orgId);
  if (!allowed.includes(providerType)) {
    throw new AppError(403, `${SSO_PROVIDER_LABEL[providerType]} sign-in isn't available on this workspace's current plan.`);
  }

  const config = await controlPrisma.orgSsoConfig.findUnique({
    where: { organizationId_providerType: { organizationId: orgId, providerType } }
  });
  if (!config) throw new AppError(404, `No ${SSO_PROVIDER_LABEL[providerType]} configuration saved yet — save it first, then test.`);

  const missing = missingSsoFields(providerType, config as unknown as Record<string, unknown>);
  if (missing.length > 0) {
    throw new AppError(422, `Nothing to test yet — ${missing.join(", ")} ${missing.length === 1 ? "is" : "are"} still missing.`);
  }

  let result: SsoTestResult;
  if (providerType === "GOOGLE" || providerType === "MICROSOFT") {
    result = await testOidcConnection({
      provider: providerType,
      clientId: config.clientId!,
      clientSecret: decryptSecret(config.encryptedClientSecret!),
      tenantHint: config.tenantHint,
      // The exact redirect URI the login flow sends, so a mismatch shows up here rather than at a
      // user's first sign-in — see sso.service.ts#callbackUrl, which builds it the same way.
      redirectUri: `${env.APP_BASE_URL.replace(/\/$/, "")}/api/auth/sso/${providerType.toLowerCase()}/callback`
    });
  } else if (providerType === "SAML") {
    result = await testSamlConnection({
      idpEntityId: config.idpEntityId!,
      idpSsoUrl: config.idpSsoUrl!,
      idpCertificate: config.idpCertificate!
    });
  } else {
    result = await testLdapConnection({
      url: config.ldapUrl!,
      bindDn: config.ldapBindDn!,
      bindCredential: decryptSecret(config.encryptedLdapBindCredential!),
      searchBase: config.ldapSearchBase!,
      userFilter: config.ldapUserFilter || "(mail={{email}})",
      tlsRejectUnauthorized: config.ldapTlsRejectUnauthorized,
      probeEmail: req.body.probeEmail,
      // Multi-org = ROOT_DOMAIN set (the same test workspaceUrlForSlug and the console's routing
      // readout use): the admin is a customer, so raw socket errors about this network stay hidden.
      revealErrors: !env.ROOT_DOMAIN
    });
  }

  // PASS / FAIL / UNVERIFIED — see testStatusFor. A Microsoft test is never stored as a pass.
  const status = testStatusFor(result);
  await controlPrisma.orgSsoConfig.update({
    where: { id: config.id },
    data: {
      lastTestedAt: new Date(),
      lastTestStatus: status,
      // Truncated: a bind failure from some directory servers carries a wall of LDAP result codes,
      // and this column is read back onto a settings card, not into a log aggregator.
      lastTestMessage: result.message.slice(0, 2000)
    }
  });
  await audit(req.user!.id, "settings.sso_tested", "OrgSsoConfig", config.id, { provider: providerType, ok: result.ok, status });

  res.json({ ...result, status, testedAt: new Date().toISOString() });
});

const authMethodSchema = z.object({
  body: z.object({ passwordLoginEnabled: z.boolean().optional(), requireSsoOnly: z.boolean().optional(), requireMfa: z.boolean().optional() }).strict()
});

settingsRouter.patch("/auth-method", requireSuperAdmin, validate(authMethodSchema), async (req, res) => {
  const { orgId } = requireTenantContext();

  /*
   * THE LOCKOUT GATE.
   *
   * `requireSsoOnly` force-disables password sign-in for everyone in the workspace, including the
   * super admin who sets it (auth.service.ts#loginWithPassword refuses every password login while
   * it is on). Combined with an SSO configuration that has never been proven to work — which,
   * until this release, could be four dummy strings — one checkbox locked a workspace out of
   * itself with no way back in short of a manual UPDATE against the control-plane database.
   *
   * So turning it on now requires at least one enabled provider whose last connection test PASSED.
   * Not merely "configured": configured was the state that caused this.
   *
   * Turning it OFF is deliberately ungated. A recovery path must never depend on the thing that
   * is broken.
   */
  if (req.body.requireSsoOnly === true) {
    const configs = await controlPrisma.orgSsoConfig.findMany({ where: { organizationId: orgId, isEnabled: true } });
    // A COMPLETED SIGN-IN, not a passing connection test. The test was tried in this role first and
    // cannot fill it: Azure AD answers a token-endpoint probe with `invalid_grant` before it looks
    // at the client credentials at all, so a Microsoft config holding two junk strings tested
    // green — measured against the live endpoint. A sign-in that reached the IdP and came back
    // with a session is the one piece of evidence no provider can answer ambiguously.
    const proven = configs.filter((c) => c.lastSuccessfulLoginAt !== null);
    if (proven.length === 0) {
      throw new AppError(
        422,
        configs.length === 0
          ? "Turn on at least one SSO provider before requiring SSO — otherwise nobody, including you, would be able to sign in."
          : "Sign in through your SSO provider once before requiring it. Open this workspace in a private window, use the SSO button, and come back — turning off password sign-in on a configuration that has never actually let anyone in would lock this workspace out, including you."
      );
    }
  }

  // Requiring two-factor: the super admin turning it on must have set it up first, so the policy is
  // never switched on by somebody who has not been through the setup everyone else will meet.
  // Turning it OFF is ungated, for the same reason requireSsoOnly's off-switch is.
  if (req.body.requireMfa === true) {
    const me = await prisma.user.findUnique({ where: { id: req.user!.id }, select: { mfaEnabled: true } });
    if (!me?.mfaEnabled) {
      throw new AppError(422, "Set up two-factor sign-in on your own account first (Profile → Two-factor sign-in), then require it for everyone.");
    }
  }

  const before = (await controlPrisma.orgAuthMethod.findUnique({ where: { organizationId: orgId } })) ?? { passwordLoginEnabled: true, requireSsoOnly: false, requireMfa: false };
  if (differs(before, req.body)) await noteSignInChange(req, "AUTH_METHOD");
  const updated = await controlPrisma.orgAuthMethod.upsert({
    where: { organizationId: orgId },
    update: req.body,
    create: { organizationId: orgId, ...req.body }
  });
  forgetMfaPolicy(orgId);
  await audit(req.user!.id, "settings.auth_method_updated", "OrgAuthMethod", updated.id, req.body);
  res.json({ passwordLoginEnabled: updated.passwordLoginEnabled, requireSsoOnly: updated.requireSsoOnly, requireMfa: updated.requireMfa });
});

/**
 * Security/CI ingestion (docs/ROADMAP.md's "Security assessment suite") — the bearer token
 * controllers/devops-webhook.controller.ts checks on every POST to /api/devops/:orgSlug/*.
 * Same write-only-secret convention as GlobalAISettings.apiKey/EmailIntakeSettings.imapPassword:
 * the plaintext is shown to the admin exactly once (right after generating/rotating it) and
 * never again — only `tokenSet: boolean` comes back from GET.
 */
settingsRouter.get("/security-ingestion", requireSuperAdmin, async (_req, res) => {
  const { orgSlug } = requireTenantContext();
  const settings = await prisma.ingestionSettings.findUnique({ where: { id: "global" } });
  res.json({
    tokenSet: Boolean(settings?.encryptedToken),
    orgSlug,
    findingsWebhookPath: `/api/devops/${orgSlug}/findings`,
    testRunsWebhookPath: `/api/devops/${orgSlug}/test-runs`,
    fallbackProjectId: settings?.fallbackProjectId ?? null,
    autoReopenEnabled: settings?.autoReopenEnabled ?? false,
    verifyResolutionEnabled: settings?.verifyResolutionEnabled ?? false,
    verificationWindowDays: settings?.verificationWindowDays ?? 14,
    codeownersAssignEnabled: settings?.codeownersAssignEnabled ?? false,
    autoCreateTicketOnCiFailureEnabled: settings?.autoCreateTicketOnCiFailureEnabled ?? false,
    sarifFindingsWebhookPath: `/api/devops/${orgSlug}/findings/sarif`,
    sbomWebhookPath: `/api/devops/${orgSlug}/sbom`,
    errorEventsWebhookPath: `/api/devops/${orgSlug}/error-events`,
    // SonarQube and ESLint, both accepting their tool's own output verbatim — see
    // devops-webhook.controller.ts. The quality-gate one is what a customer pastes into Sonar's
    // Administration → Webhooks; the other two are `curl` steps in a pipeline.
    sonarFindingsWebhookPath: `/api/devops/${orgSlug}/findings/sonar`,
    eslintFindingsWebhookPath: `/api/devops/${orgSlug}/findings/eslint`,
    qualityGateWebhookPath: `/api/devops/${orgSlug}/quality-gate`
  });
});

const ingestionFallbackProjectSchema = z.object({
  body: z.object({ fallbackProjectId: z.string().uuid().nullable() }).strict()
});

/** A CRITICAL/HIGH finding with no explicit ticketKey auto-creates a ticket here — see
 *  services/security-report.service.ts#maybeAutoCreateTicketForFinding. Null disables
 *  auto-ticket-creation entirely (findings are still stored, just never turned into tickets). */
settingsRouter.patch("/security-ingestion/fallback-project", requireSuperAdmin, validate(ingestionFallbackProjectSchema), async (req, res) => {
  const updated = await prisma.ingestionSettings.upsert({
    where: { id: "global" },
    update: { fallbackProjectId: req.body.fallbackProjectId },
    create: { id: "global", fallbackProjectId: req.body.fallbackProjectId }
  });
  await audit(req.user!.id, "settings.security_ingestion_fallback_project_updated", "IngestionSettings", "global", { fallbackProjectId: req.body.fallbackProjectId });
  res.json({ fallbackProjectId: updated.fallbackProjectId });
});

const autoReopenSchema = z.object({
  body: z.object({ autoReopenEnabled: z.boolean() }).strict()
});

/** See services/security-report.service.ts#maybeReopenTicketOnRegression — deterministic
 *  (matches on a CI-supplied ticketKey), off by default, its own explicit opt-in. */
settingsRouter.patch("/security-ingestion/auto-reopen", requireSuperAdmin, validate(autoReopenSchema), async (req, res) => {
  const updated = await prisma.ingestionSettings.upsert({
    where: { id: "global" },
    update: { autoReopenEnabled: req.body.autoReopenEnabled },
    create: { id: "global", autoReopenEnabled: req.body.autoReopenEnabled }
  });
  await audit(req.user!.id, "settings.security_ingestion_auto_reopen_updated", "IngestionSettings", "global", { autoReopenEnabled: req.body.autoReopenEnabled });
  res.json({ autoReopenEnabled: updated.autoReopenEnabled });
});

const verifyResolutionSchema = z.object({
  body: z.object({ verifyResolutionEnabled: z.boolean() }).strict()
});

/**
 * The FIRST rung of the verification ladder — see
 * services/security-report.service.ts#markFindingsAwaitingVerification. On its own it marks findings
 * as awaiting proof, judges every later scan, and reports the verdict; it does NOT move any ticket.
 * That is `autoReopenEnabled` above, and keeping the two separate is the point: "tell me the fix did
 * not hold, but do not touch my tickets" is a configuration a workspace is entitled to, and one
 * switch could not express it. Off by default like every other automated decision in this model.
 */
settingsRouter.patch("/security-ingestion/verify-resolution", requireSuperAdmin, validate(verifyResolutionSchema), async (req, res) => {
  const updated = await prisma.ingestionSettings.upsert({
    where: { id: "global" },
    update: { verifyResolutionEnabled: req.body.verifyResolutionEnabled },
    create: { id: "global", verifyResolutionEnabled: req.body.verifyResolutionEnabled }
  });
  await audit(req.user!.id, "settings.security_ingestion_verify_resolution_updated", "IngestionSettings", "global", {
    verifyResolutionEnabled: req.body.verifyResolutionEnabled
  });
  res.json({ verifyResolutionEnabled: updated.verifyResolutionEnabled });
});

const verificationWindowSchema = z.object({
  // Bounded rather than open: a one-day window declares a fix unverified before most teams' nightly
  // scan has run twice, and a 180-day one is indistinguishable from having no window at all. Both
  // ends are the failure mode, not the middle.
  body: z.object({ verificationWindowDays: z.number().int().min(1).max(90) }).strict()
});

/**
 * How long a claimed fix waits for a qualifying scan before it is called UNVERIFIED and its assignee
 * is nudged — see services/security-report.service.ts#sweepUnverifiedFindings. Never a reopen:
 * absence of proof is not proof of failure. Measured from when the gate marked the finding, not
 * stored as a deadline, so lowering this applies to everything already waiting.
 */
settingsRouter.patch("/security-ingestion/verification-window", requireSuperAdmin, validate(verificationWindowSchema), async (req, res) => {
  // `validate()` discards its parsed output and handlers see the raw body (see middleware/validate.ts)
  // — so the number arrives as whatever JSON carried, and a string here would be written straight
  // into an Int column. The schema above accepts only a real number, and this makes the write agree
  // with that rather than trusting the shape twice.
  const verificationWindowDays = Number(req.body.verificationWindowDays);
  const updated = await prisma.ingestionSettings.upsert({
    where: { id: "global" },
    update: { verificationWindowDays },
    create: { id: "global", verificationWindowDays }
  });
  await audit(req.user!.id, "settings.security_ingestion_verification_window_updated", "IngestionSettings", "global", {
    verificationWindowDays
  });
  res.json({ verificationWindowDays: updated.verificationWindowDays });
});

const codeownersAssignSchema = z.object({
  body: z.object({ codeownersAssignEnabled: z.boolean() }).strict()
});

/** See services/security-report.service.ts#maybeAssignFindingViaCodeowners — fallback assignee
 *  resolution (CODEOWNERS, then last committer) for an auto-created security ticket when no
 *  ModuleAssigneeRule matches. Needs a connected GitConnection and at least one
 *  User.githubUsername set to ever actually resolve anyone — off by default. */
settingsRouter.patch("/security-ingestion/codeowners-assign", requireSuperAdmin, validate(codeownersAssignSchema), async (req, res) => {
  const updated = await prisma.ingestionSettings.upsert({
    where: { id: "global" },
    update: { codeownersAssignEnabled: req.body.codeownersAssignEnabled },
    create: { id: "global", codeownersAssignEnabled: req.body.codeownersAssignEnabled }
  });
  await audit(req.user!.id, "settings.security_ingestion_codeowners_assign_updated", "IngestionSettings", "global", {
    codeownersAssignEnabled: req.body.codeownersAssignEnabled
  });
  res.json({ codeownersAssignEnabled: updated.codeownersAssignEnabled });
});

const autoCreateTicketOnCiFailureSchema = z.object({
  body: z.object({ autoCreateTicketOnCiFailureEnabled: z.boolean() }).strict()
});

/** See services/security-report.service.ts#maybeAutoCreateTicketForCiFailure — a FAILED test run
 *  with no ticket reference at all auto-creates one, with a flaky-test dedup guard. Off by
 *  default, same posture as autoReopenEnabled above. */
settingsRouter.patch(
  "/security-ingestion/auto-create-ticket-on-ci-failure",
  requireSuperAdmin,
  validate(autoCreateTicketOnCiFailureSchema),
  async (req, res) => {
    const updated = await prisma.ingestionSettings.upsert({
      where: { id: "global" },
      update: { autoCreateTicketOnCiFailureEnabled: req.body.autoCreateTicketOnCiFailureEnabled },
      create: { id: "global", autoCreateTicketOnCiFailureEnabled: req.body.autoCreateTicketOnCiFailureEnabled }
    });
    await audit(req.user!.id, "settings.security_ingestion_auto_create_ticket_on_ci_failure_updated", "IngestionSettings", "global", {
      autoCreateTicketOnCiFailureEnabled: req.body.autoCreateTicketOnCiFailureEnabled
    });
    res.json({ autoCreateTicketOnCiFailureEnabled: updated.autoCreateTicketOnCiFailureEnabled });
  }
);

const vaptFindingSchema = z.object({
  title: z.string().min(1).max(255),
  severity: z.enum(["LOW", "MEDIUM", "HIGH", "CRITICAL"]),
  description: z.string().max(20000).optional(),
  cwe: z.string().max(40).optional(),
  filePath: z.string().max(500).optional(),
  lineNumber: z.coerce.number().int().positive().optional(),
  ticketKey: z.string().max(20).optional()
});

const vaptReportSchema = z.object({
  body: z.object({
    // Free text identifying who/what ran the assessment (a named consultant, a pentest firm,
    // an internal red-team exercise) — stored as SecurityFinding.tool, same field the CI
    // ingestion path uses for "semgrep"/"gitleaks"/etc., so a VAPT finding renders in the
    // ticket Security tab / PDF report identically to an automated one.
    assessor: z.string().min(1).max(120),
    findings: z.array(vaptFindingSchema).min(1).max(500)
  })
});

/**
 * VAPT (Vulnerability Assessment & Penetration Testing) is the one security-assessment type
 * that never arrives through the CI ingestion webhook (devops-webhook.controller.ts) — it's a
 * periodic, human-led assessment, not a per-push automated scan (see
 * docs/SECURITY_DEVOPS_INTEGRATIONS.md §4). An admin uploads its findings here as structured
 * JSON (exported/converted from whatever the assessor delivered — a PDF report itself isn't
 * parsed, since extracting structured findings from an arbitrary PDF layout is unreliable
 * without a fixed template) — created rows land in the exact same `SecurityFinding` table as
 * the automated types, so the per-ticket report/PDF/digest render them identically.
 */
settingsRouter.post("/security-ingestion/vapt-report", requireSuperAdmin, validate(vaptReportSchema), async (req, res) => {
  const { assessor, findings } = req.body as z.infer<typeof vaptReportSchema>["body"];

  // The other ingest path gets the same routing the webhook gets — repository → project, file path
  // → module. A VAPT report carries no repository, so step (a) always lands on the fallback
  // project; the file path is still enough to name the module, and leaving it out here would make
  // the per-module breakdown quietly exclude the one finding type a human wrote by hand. Loaded
  // once for the upload, matched in memory (see services/finding-routing.service.ts).
  const routingRules = await loadFindingRoutingRules();

  let ticketAttached = 0;
  const created = await Promise.all(
    findings.map(async (f) => {
      const location = resolveFindingLocation(routingRules, { repository: null, filePath: f.filePath });
      let ticketId: string | null = null;
      if (f.ticketKey) {
        const ticket = await prisma.ticket.findFirst({
          where: { deletedAt: null, key: f.ticketKey.toUpperCase() },
          select: { id: true }
        });
        ticketId = ticket?.id ?? null;
        if (ticketId) ticketAttached += 1;
      }
      return prisma.securityFinding.create({
        data: {
          ticketId,
          type: "VAPT",
          tool: assessor,
          severity: f.severity,
          title: f.title,
          description: f.description,
          cwe: f.cwe,
          filePath: f.filePath,
          lineNumber: f.lineNumber,
          moduleId: location.moduleId,
          submoduleId: location.submoduleId
        }
      });
    })
  );

  await audit(req.user!.id, "settings.vapt_report_uploaded", "SecurityFinding", undefined, {
    assessor,
    count: created.length,
    ticketAttached
  });
  res.status(201).json({ created: created.length, ticketAttached });
});

settingsRouter.post("/security-ingestion/rotate-token", requireSuperAdmin, async (req, res) => {
  const token = crypto.randomBytes(32).toString("hex");
  await prisma.ingestionSettings.upsert({
    where: { id: "global" },
    update: { encryptedToken: encryptSecret(token) },
    create: { id: "global", encryptedToken: encryptSecret(token) }
  });
  await audit(req.user!.id, "settings.security_ingestion_token_rotated", "IngestionSettings", "global");
  // The only response across this whole app that ever returns a secret in plaintext — by
  // design, this is the one moment the admin can see it; GET above only ever reports
  // tokenSet: true afterward. Rotating invalidates whatever CI/scanner config used the old
  // token, same trade-off as rotating any other webhook secret in this app.
  res.json({ token });
});

settingsRouter.delete("/security-ingestion/token", requireSuperAdmin, async (req, res) => {
  await prisma.ingestionSettings.upsert({
    where: { id: "global" },
    update: { encryptedToken: null },
    create: { id: "global", encryptedToken: null }
  });
  await audit(req.user!.id, "settings.security_ingestion_disabled", "IngestionSettings", "global");
  res.status(204).send();
});

/**
 * Inbound SCIM 2.0 provisioning — same GET-status/rotate-token/delete-token shape as
 * security-ingestion above, targeting ScimSettings instead of IngestionSettings. See
 * scim.controller.ts for the actual /Users endpoints an IdP calls with this token.
 */
settingsRouter.get("/scim", requireSuperAdmin, async (_req, res) => {
  const { orgSlug } = requireTenantContext();
  const settings = await prisma.scimSettings.findUnique({ where: { id: "global" } });
  res.json({
    tokenSet: Boolean(settings?.encryptedToken),
    isEnabled: settings?.isEnabled ?? false,
    baseUrl: `/api/scim/${orgSlug}/v2`
  });
});

const scimEnabledSchema = z.object({ body: z.object({ isEnabled: z.boolean() }).strict() });

settingsRouter.patch("/scim/enabled", requireSuperAdmin, validate(scimEnabledSchema), async (req, res) => {
  const updated = await prisma.scimSettings.upsert({
    where: { id: "global" },
    update: { isEnabled: req.body.isEnabled },
    create: { id: "global", isEnabled: req.body.isEnabled }
  });
  await audit(req.user!.id, "settings.scim_enabled_updated", "ScimSettings", "global", { isEnabled: req.body.isEnabled });
  res.json({ isEnabled: updated.isEnabled });
});

settingsRouter.post("/scim/rotate-token", requireSuperAdmin, async (req, res) => {
  const token = crypto.randomBytes(32).toString("hex");
  await prisma.scimSettings.upsert({
    where: { id: "global" },
    update: { encryptedToken: encryptSecret(token) },
    create: { id: "global", encryptedToken: encryptSecret(token) }
  });
  await audit(req.user!.id, "settings.scim_token_rotated", "ScimSettings", "global");
  // Same one-time-plaintext-reveal trade-off as /security-ingestion/rotate-token above.
  res.json({ token });
});

settingsRouter.delete("/scim/token", requireSuperAdmin, async (req, res) => {
  await prisma.scimSettings.upsert({
    where: { id: "global" },
    update: { encryptedToken: null, isEnabled: false },
    create: { id: "global", encryptedToken: null, isEnabled: false }
  });
  await audit(req.user!.id, "settings.scim_disabled", "ScimSettings", "global");
  res.status(204).send();
});

/**
 * Outbound SMTP ("Mail server") — same masked-secret pattern as email-intake.controller.ts's
 * IMAP settings (GET returns `passwordSet: boolean`, never the plaintext; PATCH only overwrites
 * the password when a non-empty string is sent). See services/mail.service.ts's header comment
 * for how this relates to the .env SMTP_* fallback and the transport cache invalidation below.
 */
function serializeMailSettings(settings: { password: string | null; [key: string]: unknown }) {
  const { password, ...rest } = settings;
  return { ...rest, passwordSet: Boolean(password) };
}

settingsRouter.get("/mail", requireSuperAdmin, async (_req, res) => {
  const settings = await prisma.globalMailSettings.upsert({
    where: { id: "global" },
    update: {},
    create: { id: "global" }
  });
  res.json(serializeMailSettings(settings));
});

settingsRouter.get("/mail/transport-status", requireSuperAdmin, async (_req, res) => {
  res.json(await getTransportStatus());
});

const mailSettingsSchema = z.object({
  body: z
    .object({
      host: z.string().max(255).optional().nullable(),
      port: z.coerce.number().int().min(1).max(65535).optional(),
      secure: z.boolean().optional(),
      user: z.string().max(255).optional().nullable(),
      // Empty string clears the stored password (falls back to no-auth or the .env password,
      // same convention as EmailIntakeSettings.imapPassword); omit to leave it untouched.
      password: z.string().max(500).optional(),
      fromAddress: z.string().max(255).optional().nullable(),
      // Throttle. The bounds mirror `THROTTLE_BOUNDS` in mail.service.ts, which clamps whatever
      // is stored anyway — validating here means the admin gets told, rather than silently
      // getting a different number than the one they typed.
      maxConnections: z.coerce.number().int().min(1).max(20).optional(),
      maxMessagesPerWindow: z.coerce.number().int().min(1).max(5000).optional(),
      rateWindowMs: z.coerce.number().int().min(1000).max(3_600_000).optional()
    })
    .strict()
});

settingsRouter.patch("/mail", requireSuperAdmin, validate(mailSettingsSchema), async (req, res) => {
  const data: Record<string, unknown> = { updatedById: req.user!.id };
  if ("host" in req.body) data.host = req.body.host || null;
  if (typeof req.body.port === "number") data.port = req.body.port;
  if (typeof req.body.secure === "boolean") data.secure = req.body.secure;
  if ("user" in req.body) data.user = req.body.user || null;
  if (typeof req.body.password === "string") data.password = req.body.password.length > 0 ? encryptSecret(req.body.password) : null;
  if ("fromAddress" in req.body) data.fromAddress = req.body.fromAddress || null;
  if (typeof req.body.maxConnections === "number") data.maxConnections = req.body.maxConnections;
  if (typeof req.body.maxMessagesPerWindow === "number") data.maxMessagesPerWindow = req.body.maxMessagesPerWindow;
  if (typeof req.body.rateWindowMs === "number") data.rateWindowMs = req.body.rateWindowMs;

  const before = await prisma.globalMailSettings.findUnique({ where: { id: "global" } });
  // Whoever reads the mails can open somebody's reset link. How fast they go out changes nothing about that.
  const change = (tx: Prisma.TransactionClient) => tx.globalMailSettings.upsert({ where: { id: "global" }, update: data, create: { id: "global", ...data } });
  const others = differs(before, data, (key) => ["host", "port", "secure", "user", "password", "fromAddress"].includes(key));
  const updated = await (others ? noteSignInChange(req, "MAIL_SERVER", { change }) : change(prisma));
  invalidateMailTransportCache();
  await audit(req.user!.id, "settings.mail_updated", "GlobalMailSettings", "global", { ...req.body, password: undefined });
  res.json(serializeMailSettings(updated));
});

const mailTestConnectionSchema = z.object({
  body: z.object({
    host: z.string().min(1).optional(),
    port: z.coerce.number().int().min(1).max(65535).optional(),
    secure: z.boolean().optional(),
    user: z.string().min(1).optional(),
    password: z.string().min(1).optional()
  })
});

settingsRouter.post("/mail/test-connection", requireSuperAdmin, validate(mailTestConnectionSchema), async (req, res) => {
  const saved = await prisma.globalMailSettings.findUnique({ where: { id: "global" } });
  const host = req.body.host || saved?.host;
  const port = req.body.port ?? saved?.port ?? 587;
  const secure = req.body.secure ?? saved?.secure ?? false;
  const user = req.body.user || saved?.user || undefined;
  let password = req.body.password;
  if (!password && saved?.password) {
    try {
      password = decryptSecret(saved.password);
    } catch {
      throw new AppError(422, "The saved password can't be read — re-enter it below and try again.");
    }
  }

  if (!host) throw new AppError(422, "Host is required to test the connection.");

  try {
    const transport = nodemailer.createTransport({ host, port, secure, auth: user ? { user, pass: password } : undefined });
    await transport.verify();
    res.json({ ok: true, message: `Connected to ${host}:${port}.` });
  } catch (error) {
    res.json({ ok: false, message: (error as Error).message });
  }
});

// ---------- Public API keys & outbound webhooks ----------
// See docs/ROADMAP.md's "Public REST API + outbound webhooks" theme, controllers/
// public-api.controller.ts (the API keys authenticate against), and services/
// webhook-dispatch.service.ts (what the webhooks receive). Admin-only, same as every other
// settings surface in this file.

settingsRouter.get("/api-keys", requireSuperAdmin, async (_req, res) => {
  const keys = await prisma.apiKey.findMany({
    orderBy: { createdAt: "desc" },
    select: {
      id: true,
      name: true,
      keyPrefix: true,
      scope: true,
      grants: true,
      lastUsedAt: true,
      createdAt: true,
      revokedAt: true,
      expiresAt: true,
      createdBy: { select: { id: true, name: true } }
    }
  });
  res.json(keys.map((k) => ({ ...k, grants: parseApiKeyGrants(k.grants) })));
});

/**
 * Reads an optional `expiresAt` off a request body as a real `Date`, refusing one already past.
 *
 * WHY THIS EXISTS RATHER THAN AN INLINE COMPARISON (a real, previously-shipping bug — do not
 * inline this again): `middleware/validate.ts` runs `schema.parse({ body, params, query })` and
 * DISCARDS the result. Zod's `z.coerce.date()` therefore validates the value but never writes the
 * coerced Date back, so `req.body.expiresAt` is still the raw ISO **string** in the handler.
 *
 * `"2020-01-01T00:00:00.000Z" <= new Date()` then does not compare dates at all: a relational
 * operator takes the Date with hint "number" (a timestamp) and coerces the string to `NaN`, and
 * every comparison involving NaN is false. The guard was dead code that always passed — which is
 * how a key could be created already expired. It then authenticates nothing, and the admin debugs
 * their integration instead of their typo.
 *
 * Returns `null` for "not supplied", which is what both callers store to mean "never expires".
 */
export function parseOptionalExpiry(value: unknown): Date | null {
  if (value === undefined || value === null || value === "") return null;
  const when = value instanceof Date ? value : new Date(String(value));
  if (Number.isNaN(when.getTime())) throw new AppError(422, "That expiry isn't a valid date.");
  if (when <= new Date()) throw new AppError(422, "That expiry is already in the past.");
  return when;
}

const createApiKeySchema = z.object({
  body: z
    .object({
      name: z.string().min(1).max(120),
      scope: z.enum(["READ", "WRITE"]).default("READ"),
      /** Granular grants (V17 A3), e.g. attendance:read. Optional; none is the old behaviour. */
      grants: z.array(z.enum(apiKeyGrants)).max(apiKeyGrants.length).optional(),
      /** Absolute expiry. Omitted means it never expires, which is the pre-existing behaviour and
       *  what every key issued before this field existed does — same shape and same reasoning as
       *  the MCP credential's `expiresAt` below. */
      expiresAt: z.coerce.date().optional()
    })
    .strict()
});

settingsRouter.post("/api-keys", requireSuperAdmin, validate(createApiKeySchema), async (req, res) => {
  // Refused, not silently dropped: a key created already-expired would authenticate nothing, and
  // the admin would debug their integration rather than their typo. See `parseOptionalExpiry` for
  // why this cannot be an inline comparison against `req.body.expiresAt`.
  const keyExpiresAt = parseOptionalExpiry(req.body.expiresAt);

  const plaintext = `tsk_${crypto.randomBytes(24).toString("hex")}`;
  const keyHash = crypto.createHash("sha256").update(plaintext).digest("hex");
  const created = await prisma.apiKey.create({
    data: {
      name: req.body.name,
      scope: req.body.scope,
      grants: Array.isArray(req.body.grants) && req.body.grants.length ? [...new Set<string>(req.body.grants)].join(",") : null,
      keyHash,
      keyPrefix: plaintext.slice(0, 12),
      createdById: req.user!.id,
      expiresAt: keyExpiresAt
    }
  });
  await audit(req.user!.id, "settings.api_key_created", "ApiKey", created.id, {
    name: created.name,
    scope: created.scope,
    grants: parseApiKeyGrants(created.grants),
    expiresAt: created.expiresAt
  });
  // Same one-time-plaintext-reveal pattern as /security-ingestion/rotate-token above — this
  // response is the only place the full key is ever visible again.
  res.status(201).json({ id: created.id, name: created.name, scope: created.scope, grants: parseApiKeyGrants(created.grants), expiresAt: created.expiresAt, key: plaintext });
});

settingsRouter.delete("/api-keys/:id", requireSuperAdmin, async (req, res) => {
  const existing = await prisma.apiKey.findUnique({ where: { id: String(req.params.id) } });
  if (!existing) throw new AppError(404, "API key not found");
  await prisma.apiKey.update({ where: { id: existing.id }, data: { revokedAt: new Date() } });
  await audit(req.user!.id, "settings.api_key_revoked", "ApiKey", existing.id, { name: existing.name });
  res.status(204).send();
});

// ---------- MCP server ----------
// The admin surface for controllers/mcp.controller.ts. Super-admin only, like every other
// credential-issuing surface in this file — but the stakes are higher here than for an API key,
// because an MCP credential acts AS a named person and the thing holding it is a language model
// reading text this workspace ingests from strangers. See prisma/schema.prisma#GlobalMcpSettings
// for why every default is the closed one.

settingsRouter.get("/mcp", requireSuperAdmin, async (_req, res) => {
  const settings = await getGlobalMcpSettings();
  const credentials = await prisma.mcpCredential.findMany({
    where: { revokedAt: null },
    orderBy: { createdAt: "desc" },
    select: {
      id: true,
      name: true,
      tokenPrefix: true,
      lastUsedAt: true,
      createdAt: true,
      // So the list can say what a credential is limited to. A narrowed credential that looks
      // identical to an unrestricted one in the UI is a narrowing nobody trusts.
      allowedTools: true,
      expiresAt: true,
      user: { select: { id: true, name: true, email: true, role: { select: { name: true } } } },
      createdBy: { select: { name: true } }
    }
  });
  res.json({
    enabled: settings.enabled,
    allowWrites: settings.allowWrites,
    updatedAt: settings.updatedAt,
    tools: describeMcpCatalogue(settings),
    credentials: credentials.map((c) => ({
      id: c.id,
      name: c.name,
      tokenPrefix: c.tokenPrefix,
      lastUsedAt: c.lastUsedAt,
      createdAt: c.createdAt,
      actingAs: { id: c.user.id, name: c.user.name, email: c.user.email, role: c.user.role.name },
      createdBy: c.createdBy?.name ?? null,
      // Null means "whatever the workspace allows". The UI needs to be able to tell the two
      // apart — a narrowed credential that looks unrestricted is a narrowing nobody trusts.
      allowedTools: Array.isArray(c.allowedTools) ? (c.allowedTools as string[]) : null,
      expiresAt: c.expiresAt
    }))
  });
});

const updateMcpSchema = z.object({
  body: z.object({
    enabled: z.boolean().optional(),
    allowWrites: z.boolean().optional(),
    /// `{ "<tool name>": true | false }`. Only names the server actually publishes are accepted —
    /// a typo silently persisting as a key nobody reads would look exactly like a tool that
    /// refuses to turn on.
    toolOverrides: z.record(z.string(), z.boolean()).optional()
  })
});

settingsRouter.patch("/mcp", requireSuperAdmin, validate(updateMcpSchema), async (req, res) => {
  const overrides = req.body.toolOverrides as Record<string, boolean> | undefined;
  if (overrides) {
    const known = new Set(MCP_TOOLS.map((t) => t.name));
    const unknown = Object.keys(overrides).filter((name) => !known.has(name));
    if (unknown.length) throw new AppError(422, `Unknown MCP tool(s): ${unknown.join(", ")}`);
  }
  const settings = await updateGlobalMcpSettings(req.user!.id, {
    enabled: req.body.enabled,
    allowWrites: req.body.allowWrites,
    toolOverrides: overrides
  });
  await audit(req.user!.id, "settings.mcp_updated", "GlobalMcpSettings", "global", {
    enabled: settings.enabled,
    allowWrites: settings.allowWrites,
    toolOverrides: overrides
  });
  res.json({
    enabled: settings.enabled,
    allowWrites: settings.allowWrites,
    updatedAt: settings.updatedAt,
    tools: describeMcpCatalogue(settings)
  });
});

const createMcpCredentialSchema = z.object({
  body: z.object({
    name: z.string().min(1).max(120),
    userId: z.string().uuid(),
    /** Tool names this credential may call. Omitted or empty means "whatever the workspace
     *  allows", which is what every credential issued before this existed does. It can only
     *  narrow — see services/mcp.service.ts#narrowEnablementToCredential. */
    allowedTools: z.array(z.string().max(60)).optional(),
    /** Absolute expiry. Omitted means it never expires, which is the pre-existing behaviour. */
    expiresAt: z.coerce.date().optional()
  })
});

settingsRouter.post("/mcp/credentials", requireSuperAdmin, validate(createMcpCredentialSchema), async (req, res) => {
  // The bound user must be a real, live account in THIS workspace — the whole security model is
  // that the credential's authority is that person's authority, which is meaningless if they are
  // deactivated or belong somewhere else.
  const target = await prisma.user.findFirst({
    where: { id: req.body.userId, deletedAt: null, status: "ACTIVE" },
    select: { id: true, name: true, email: true, role: { select: { name: true } } }
  });
  if (!target) throw new AppError(422, "Pick an active user in this workspace for the credential to act as.");

  // Refused rather than silently dropped: a super admin who mistypes a tool name should find out
  // now, not when the assistant reports that a tool they thought they had granted does not exist.
  const requestedTools = (req.body.allowedTools as string[] | undefined)?.filter(Boolean) ?? [];
  if (requestedTools.length) {
    const known = new Set(MCP_TOOLS.map((t) => t.name));
    const unknown = requestedTools.filter((n) => !known.has(n));
    if (unknown.length) throw new AppError(422, `Unknown MCP tool(s): ${unknown.join(", ")}`);
  }
  // Was the same dead comparison as the API-key route above — see `parseOptionalExpiry`. This one
  // PRE-DATES the API-key expiry work; fixed here because the two must not disagree about what an
  // expiry means, and because an MCP credential minted already-expired is the worse of the two
  // failures: it acts as a named person, so its silence looks like a permissions problem.
  const mcpExpiresAt = parseOptionalExpiry(req.body.expiresAt);

  const { plaintext, tokenHash, tokenPrefix } = generateMcpToken();
  const created = await prisma.mcpCredential.create({
    data: {
      name: req.body.name,
      tokenHash,
      tokenPrefix,
      userId: target.id,
      createdById: req.user!.id,
      allowedTools: requestedTools.length ? requestedTools : Prisma.DbNull,
      expiresAt: mcpExpiresAt
    }
  });
  await audit(req.user!.id, "settings.mcp_credential_created", "McpCredential", created.id, {
    name: created.name,
    actingAsUserId: target.id,
    actingAsRole: target.role.name,
    // What it was NARROWED to is the interesting half of this row — "acts as an admin" and "acts
    // as an admin but may only read tickets" are very different grants.
    allowedTools: requestedTools.length ? requestedTools : "all",
    expiresAt: created.expiresAt
  }, { ipAddress: req.ip });
  // Same one-time-plaintext-reveal convention as the API key above — this response is the only
  // place the full token is ever visible.
  res.status(201).json({
    id: created.id,
    name: created.name,
    token: plaintext,
    actingAs: { id: target.id, name: target.name, email: target.email, role: target.role.name },
    allowedTools: requestedTools.length ? requestedTools : null,
    expiresAt: created.expiresAt
  });
});

settingsRouter.delete("/mcp/credentials/:id", requireSuperAdmin, async (req, res) => {
  const existing = await prisma.mcpCredential.findUnique({ where: { id: String(req.params.id) } });
  if (!existing) throw new AppError(404, "MCP credential not found");
  await prisma.mcpCredential.update({ where: { id: existing.id }, data: { revokedAt: new Date() } });
  await audit(req.user!.id, "settings.mcp_credential_revoked", "McpCredential", existing.id, { name: existing.name });
  res.status(204).send();
});

settingsRouter.get("/webhooks", requireSuperAdmin, async (_req, res) => {
  const webhooks = await prisma.outboundWebhook.findMany({
    orderBy: { createdAt: "desc" },
    select: {
      id: true,
      name: true,
      url: true,
      events: true,
      isActive: true,
      lastDeliveryAt: true,
      lastDeliveryStatus: true,
      createdAt: true,
      createdBy: { select: { id: true, name: true } }
    }
  });
  res.json(webhooks);
});

const createWebhookSchema = z.object({
  body: z.object({
    name: z.string().min(1).max(120),
    // `egressUrl` rather than `z.string().url()`: the latter accepts file://, http://localhost
    // and http://169.254.169.254 alike, which is how this field became an SSRF surface. 500 to
    // match the OutboundWebhook.url column, so an over-long URL is refused here instead of
    // truncating at the INSERT.
    url: egressUrl(500),
    events: z.array(z.enum(WEBHOOK_EVENTS)).min(1)
  })
});

settingsRouter.post("/webhooks", requireSuperAdmin, validate(createWebhookSchema), async (req, res) => {
  const secret = crypto.randomBytes(32).toString("hex");
  const created = await prisma.outboundWebhook.create({
    data: { name: req.body.name, url: req.body.url, events: req.body.events, secret, createdById: req.user!.id }
  });
  await audit(req.user!.id, "settings.webhook_created", "OutboundWebhook", created.id, { name: created.name, url: created.url });
  // Same one-time-reveal as API keys above — the signing secret is needed once, to configure
  // HMAC verification on the receiving end (see docs/API.md's "Public API" section).
  res.status(201).json({ id: created.id, name: created.name, url: created.url, events: created.events, secret });
});

const updateWebhookSchema = z.object({
  body: z.object({ isActive: z.boolean().optional(), events: z.array(z.enum(WEBHOOK_EVENTS)).min(1).optional() }).strict()
});

settingsRouter.patch("/webhooks/:id", requireSuperAdmin, validate(updateWebhookSchema), async (req, res) => {
  const existing = await prisma.outboundWebhook.findUnique({ where: { id: String(req.params.id) } });
  if (!existing) throw new AppError(404, "Webhook not found");
  const updated = await prisma.outboundWebhook.update({ where: { id: existing.id }, data: req.body });
  await audit(req.user!.id, "settings.webhook_updated", "OutboundWebhook", existing.id, req.body);
  res.json({ id: updated.id, name: updated.name, url: updated.url, events: updated.events, isActive: updated.isActive });
});

settingsRouter.delete("/webhooks/:id", requireSuperAdmin, async (req, res) => {
  const existing = await prisma.outboundWebhook.findUnique({ where: { id: String(req.params.id) } });
  if (!existing) throw new AppError(404, "Webhook not found");
  await prisma.outboundWebhook.delete({ where: { id: existing.id } });
  await audit(req.user!.id, "settings.webhook_deleted", "OutboundWebhook", existing.id, { name: existing.name });
  res.status(204).send();
});

/** Recent non-delivered attempts (pending retry, or exhausted) — see
 *  workers/webhook-retry.worker.ts and webhook-dispatch.service.ts for the retry mechanism this
 *  surfaces. A successfully-delivered attempt never needed a row here in the first place. */
settingsRouter.get("/webhooks/:id/deliveries", requireSuperAdmin, async (req, res) => {
  const webhook = await prisma.outboundWebhook.findUnique({ where: { id: String(req.params.id) } });
  if (!webhook) throw new AppError(404, "Webhook not found");
  const deliveries = await prisma.webhookDelivery.findMany({
    where: { webhookId: webhook.id, status: { in: ["pending", "exhausted"] } },
    orderBy: { createdAt: "desc" },
    take: 50
  });
  res.json(deliveries);
});

/** Manual retry — for an admin who doesn't want to wait for the next 5-minute sweep, or for a
 *  delivery that already exhausted its automatic attempts (this resets the attempt count, since
 *  a human retrying implies they believe the receiving end is fixed now). */
settingsRouter.post("/webhooks/:id/deliveries/:deliveryId/retry", requireSuperAdmin, async (req, res) => {
  const webhook = await prisma.outboundWebhook.findUnique({ where: { id: String(req.params.id) } });
  if (!webhook) throw new AppError(404, "Webhook not found");
  const delivery = await prisma.webhookDelivery.findFirst({ where: { id: String(req.params.deliveryId), webhookId: webhook.id } });
  if (!delivery) throw new AppError(404, "Delivery not found");

  const body = JSON.stringify(delivery.payload);
  const outcome = await attemptWebhookDelivery(webhook.url, webhook.secret, delivery.event, body);
  await prisma.outboundWebhook.update({ where: { id: webhook.id }, data: { lastDeliveryAt: new Date(), lastDeliveryStatus: outcome.status } });

  const updated = outcome.ok
    ? await prisma.webhookDelivery.update({ where: { id: delivery.id }, data: { status: "delivered", lastError: null } })
    : await prisma.webhookDelivery.update({
        where: { id: delivery.id },
        data: { attempt: 1, status: "pending", nextAttemptAt: nextRetryAt(1), lastError: outcome.error ?? outcome.status }
      });
  await audit(req.user!.id, "settings.webhook_delivery_retried", "WebhookDelivery", delivery.id, { outcome: outcome.status });
  res.json(updated);
});

// ---------- Live git-provider (GitHub) connection ----------
// See docs/ROADMAP.md's "Live git-provider App integration" item and
// services/git-provider.service.ts's header for the OAuth design (each org brings its own
// GitHub OAuth App, same as OrgSsoConfig does for Google/Microsoft). The actual OAuth callback
// lives in controllers/git-connection.controller.ts (mounted pre-tenant-resolution, since
// GitHub's redirect carries org identity in a signed `state` param, not the Host header) —
// everything here is post-login, admin-only configuration and read-only GitHub API proxying.

settingsRouter.get("/git", requireSuperAdmin, async (req, res) => {
  const connection = await prisma.gitConnection.findUnique({ where: { id: "global" } });
  const { orgSlug } = requireTenantContext();
  res.json({
    connected: Boolean(connection?.encryptedAccessToken),
    clientIdSet: Boolean(connection?.clientId),
    accountLogin: connection?.accountLogin ?? null,
    connectedAt: connection?.connectedAt ?? null,
    webhookSecretSet: Boolean(connection?.encryptedWebhookSecret),
    // Not a secret itself — safe to always return, unlike the webhook secret below. Shown so
    // the admin can copy-paste it into each repo's GitHub webhook config without guessing the
    // URL shape (see controllers/git-webhook.controller.ts's own comment on why this is a
    // per-repo webhook, not one org-wide URL GitHub calls automatically).
    webhookUrl: `${req.protocol}://${req.get("host")}/api/git/webhook/${orgSlug}`,
    /** One URL per non-GitHub provider, all verified against the SAME webhook secret. Paste the
     *  matching one into the provider's webhook config: GitLab (Secret token), Bitbucket
     *  (Secret), Gitea/Forgejo (Secret, HMAC), Azure DevOps (basic-auth password or ?token=).
     *  See docs/SECURITY_DEVOPS_INTEGRATIONS.md § Git webhooks. */
    providerWebhookUrls: Object.fromEntries(
      ["gitlab", "bitbucket", "gitea", "forgejo", "azure-devops"].map((p) => [
        p,
        `${req.protocol}://${req.get("host")}/api/git/webhook/${orgSlug}/${p}`
      ])
    )
  });
});

settingsRouter.post("/git/webhook-secret/rotate", requireSuperAdmin, async (req, res) => {
  const secret = crypto.randomBytes(32).toString("hex");
  await prisma.gitConnection.upsert({
    where: { id: "global" },
    update: { encryptedWebhookSecret: encryptSecret(secret) },
    create: { id: "global", encryptedWebhookSecret: encryptSecret(secret) }
  });
  await audit(req.user!.id, "settings.git_webhook_secret_rotated", "GitConnection", "global");
  // Same one-time-plaintext-reveal trade-off as /security-ingestion/rotate-token — this is a
  // secret pasted into potentially many external GitHub repo webhook configs, not held only by
  // this app, so rotating it means updating every repo's webhook secret on GitHub's side too.
  res.json({ secret });
});

const gitAppCredentialsSchema = z.object({
  body: z.object({ clientId: z.string().min(1).max(255), clientSecret: z.string().min(1).max(255) })
});

settingsRouter.patch("/git/app-credentials", requireSuperAdmin, validate(gitAppCredentialsSchema), async (req, res) => {
  await prisma.gitConnection.upsert({
    where: { id: "global" },
    update: { clientId: req.body.clientId, encryptedClientSecret: encryptSecret(req.body.clientSecret) },
    create: { id: "global", clientId: req.body.clientId, encryptedClientSecret: encryptSecret(req.body.clientSecret) }
  });
  await audit(req.user!.id, "settings.git_app_credentials_saved", "GitConnection", "global");
  res.json({ clientIdSet: true });
});

settingsRouter.get("/git/connect", requireSuperAdmin, async (req, res) => {
  const connection = await prisma.gitConnection.findUnique({ where: { id: "global" } });
  if (!connection?.clientId) {
    throw new AppError(422, "Save your GitHub OAuth App's client ID/secret first (above), then connect.");
  }
  const { orgId } = requireTenantContext();
  const state = signGitConnectState({ orgId, userId: req.user!.id });
  res.json({ url: buildGitHubAuthorizeUrl(connection.clientId, state) });
});

settingsRouter.delete("/git", requireSuperAdmin, async (req, res) => {
  await prisma.gitConnection.updateMany({
    where: { id: "global" },
    data: { encryptedAccessToken: null, accountLogin: null, connectedById: null, connectedAt: null }
  });
  await audit(req.user!.id, "settings.git_disconnected", "GitConnection", "global");
  res.status(204).send();
});

async function requireGitAccessToken(): Promise<string> {
  const connection = await prisma.gitConnection.findUnique({ where: { id: "global" } });
  if (!connection?.encryptedAccessToken) throw new AppError(422, "Connect GitHub from Workspace Settings -> Security & DevOps first.");
  return decryptSecret(connection.encryptedAccessToken);
}

/**
 * These three proxy GitHub's API with the ORG'S decrypted OAuth token, so their response is the
 * private repo/branch/PR inventory of whatever account the admin connected — not workspace
 * configuration. They were `requireAuth` only, which made that inventory readable by every
 * authenticated account in the tenant.
 *
 * NOT `requireSuperAdmin` like the rest of `/git/*`: their real consumer is the ticket Dev tab's
 * "Pick from GitHub" picker (web/src/pages/Tickets.tsx#BranchesPanel), which a normal engineer
 * uses to link a branch/PR to their ticket. TICKETS_WRITE is the permission that consumer already
 * requires to write the resulting `TicketBranch`, so gating on it keeps the feature working for
 * exactly the people who can act on the result. Every seeded role holds TICKETS_WRITE; the gate
 * bites for roles an admin has narrowed (RolePermission rows are per-tenant data, not the enum)
 * and for anything holding a token without that grant.
 */
settingsRouter.get("/git/repos", requireAuth, requirePermission(permissions.TICKETS_WRITE), async (_req, res) => {
  const token = await requireGitAccessToken();
  res.json(await listGitHubRepos(token));
});

settingsRouter.get("/git/branches", requireAuth, requirePermission(permissions.TICKETS_WRITE), async (req, res) => {
  const repo = typeof req.query.repo === "string" ? req.query.repo : "";
  if (!repo) throw new AppError(422, "Query param 'repo' (owner/name) is required.");
  const token = await requireGitAccessToken();
  res.json(await listGitHubBranches(token, repo));
});

settingsRouter.get("/git/pulls", requireAuth, requirePermission(permissions.TICKETS_WRITE), async (req, res) => {
  const repo = typeof req.query.repo === "string" ? req.query.repo : "";
  if (!repo) throw new AppError(422, "Query param 'repo' (owner/name) is required.");
  const token = await requireGitAccessToken();
  res.json(await listGitHubPullRequests(token, repo));
});

/**
 * Face (identity) verification — see services/face.service.ts for why the thresholds have the
 * defaults they do and why this is off by default (it collects biometric data, which is a
 * special category under GDPR Art.9 and regulated by Illinois BIPA / India's DPDP Act).
 * Both GET and PATCH are super-admin, like every other workspace-configuration section. This GET
 * was previously auth-only, on the stated rationale that "any user's client needs the consent text
 * and retention window it has to display" — that rationale was stale: the enrollment dialog reads
 * consent text from `GET /api/face/status` (face.controller.ts's `consentText`, which falls back
 * to DEFAULT_CONSENT_TEXT), never from here. This route's only consumer is the settings card, so
 * gating it leaks nothing to the enrollment flow.
 */
settingsRouter.get("/face-verification", requireSuperAdmin, async (_req, res) => {
  const [settings, allowedByPlan] = await Promise.all([getFaceSettings(), isFaceFeatureAllowedForOrg()]);
  res.json({ ...settings, allowedByPlan });
});

const faceVerificationSchema = z.object({
  body: z
    .object({
      enabled: z.boolean().optional(),
      requireForTimesheet: z.boolean().optional(),
      requireForTicket: z.boolean().optional(),
      requireForApproval: z.boolean().optional(),
      challengeEnabled: z.boolean().optional(),
      // The insecure-context pass-through (see the schema comment): audited, off by default,
      // and deliberately super-admin-only like everything else on this route.
      insecureContextBypass: z.boolean().optional(),
      autoTriageHonestFailures: z.boolean().optional(),
      enforcementMode: z.enum(["ALL", "SELECTED"]).optional(),
      // Bounded well away from 0/1: a threshold of 0 matches literally anyone and 1 matches
      // nobody, and both are foot-guns an admin should not be able to set by typing in a box.
      matchThreshold: z.coerce.number().min(0.3).max(0.99).optional(),
      antispoofThreshold: z.coerce.number().min(0).max(0.99).optional(),
      livenessThreshold: z.coerce.number().min(0).max(0.99).optional(),
      maxAttempts: z.coerce.number().int().min(1).max(10).optional(),
      verificationTtlSeconds: z.coerce.number().int().min(30).max(3600).optional(),
      imageRetentionDays: z.coerce.number().int().min(0).max(3650).optional(),
      consentText: z.string().max(5000).nullable().optional()
    })
    .strict()
});

settingsRouter.patch("/face-verification", requireSuperAdmin, validate(faceVerificationSchema), async (req, res) => {
  // Plan-tier enforcement, same convention as SSO/chat: only ENABLING is gated (fail closed) —
  // editing thresholds/consent while below Enterprise stays allowed so an org mid-upgrade can
  // stage its configuration ahead of time.
  if (req.body.enabled === true) {
    await assertFaceEntitlement();
  }

  const data: Record<string, unknown> = { ...req.body, updatedById: req.user!.id };
  const updated = await prisma.globalFaceVerificationSettings.upsert({
    where: { id: "global" },
    update: data,
    create: { id: "global", ...data }
  });
  await audit(req.user!.id, "settings.face_verification_updated", "GlobalFaceVerificationSettings", "global", req.body);

  // Tell newly-covered, not-yet-enrolled users BEFORE their first blocked submission does.
  // Deduped inside (72h window), so repeated saves don't spam; fire-and-forget so a slow SMTP
  // server can't hold the settings PATCH open.
  const policyTouched =
    "enabled" in req.body || "enforcementMode" in req.body ||
    "requireForTimesheet" in req.body || "requireForTicket" in req.body || "requireForApproval" in req.body;
  if (policyTouched && updated.enabled) {
    findCoveredUnenrolledUserIds()
      .then((ids) => notifyEnrollmentRequired(ids, "face.enrollment_required"))
      .catch(() => undefined);
  }

  res.json(updated);
});
