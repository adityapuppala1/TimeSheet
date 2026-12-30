import { vi } from "vitest";
import type { PrismaClient } from "@prisma/client";

/**
 * A plain object of `vi.fn()` stubs covering only the tenant-DB model methods the AI/SCIM
 * controllers under test actually touch. Constructed fresh per test so mock state never leaks
 * between tests. Passed as the `client` in `tenantContext.run({ orgId, orgSlug, client }, fn)` —
 * the real `prisma` export (config/prisma.ts) is a Proxy that forwards through whatever client
 * is active in tenant context, so nothing in config/prisma.ts itself needs mocking.
 */
export function createFakeTenantClient(): PrismaClient {
  // Named, because `$transaction`'s callback form has to be handed this very object — see its stub.
  const client: Record<string, unknown> = {
    globalAISettings: { upsert: vi.fn(), findUnique: vi.fn() },
    // Defaults to no rows so callChat's getEnabledProviderConfigs() falls through to its
    // synthesized-default single config (GlobalAISettings' provider/model) — exactly like
    // production for a workspace that has never configured AIProviderConfig through the new UI.
    aIProviderConfig: {
      findMany: vi.fn().mockResolvedValue([]),
      findFirst: vi.fn(),
      findUnique: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn().mockResolvedValue({ count: 0 }),
      delete: vi.fn()
    },
    // BOTH forms, because both are used: an ARRAY of already-invoked operation promises
    // (reorderProviderConfigs) and the CALLBACK form (a ticket CREATE in ai-proposal.service.ts,
    // which issues a key and creates the row together). The callback is handed this same client, so
    // `tx.ticket.create` is the very mock a test asserts on — there is no second, invisible client.
    $transaction: vi.fn((arg: unknown) =>
      typeof arg === "function"
        ? (arg as (tx: unknown) => Promise<unknown>)(client)
        : Promise.all(arg as Promise<unknown>[])
    ),
    // findMany/groupBy default to no rows so computeRecentStatusByLabel/computeRecentAvgCostByLabel
    // (ai-provider-config.service.ts, read by every callChat dispatch and by listProviderConfigs)
    // don't need every test that reaches them to know about the status/cost-routing features — a
    // suite that cares about either overrides this explicitly.
    aIUsageLog: { create: vi.fn(), aggregate: vi.fn(), groupBy: vi.fn().mockResolvedValue([]), findMany: vi.fn().mockResolvedValue([]) },
    aIInteraction: {
      create: vi.fn(),
      findMany: vi.fn(),
      findFirst: vi.fn(),
      findUnique: vi.fn(),
      update: vi.fn(),
      groupBy: vi.fn(),
      count: vi.fn(),
      deleteMany: vi.fn()
    },
    aIDataset: { findMany: vi.fn(), findUnique: vi.fn(), create: vi.fn() },
    aIDatasetItem: { create: vi.fn(), findFirst: vi.fn(), delete: vi.fn() },
    aIPromptTemplate: { findMany: vi.fn(), findUnique: vi.fn(), upsert: vi.fn(), update: vi.fn() },
    // The local-model store (services/native-model-store.service.ts), which the AI settings routes
    // now read on first paint. Defaults to no rows — an installation that has never downloaded a
    // model, which is every installation until somebody presses the button.
    nativeModelDownload: {
      findMany: vi.fn().mockResolvedValue([]),
      findUnique: vi.fn().mockResolvedValue(null),
      upsert: vi.fn(),
      update: vi.fn(),
      delete: vi.fn()
    },
    aIPromptVersion: { findFirst: vi.fn(), create: vi.fn() },
    aIEvalRun: { findFirst: vi.fn(), findMany: vi.fn(), findUnique: vi.fn(), create: vi.fn(), update: vi.fn() },
    aIEvalResult: { create: vi.fn(), findMany: vi.fn() },
    scimSettings: { findUnique: vi.fn() },
    globalFaceVerificationSettings: { upsert: vi.fn(), update: vi.fn(), findUnique: vi.fn() },
    faceEnrollment: { findUnique: vi.fn(), upsert: vi.fn(), deleteMany: vi.fn(), count: vi.fn(), findMany: vi.fn() },
    faceVerificationAttempt: {
      findUnique: vi.fn(),
      findFirst: vi.fn(),
      findMany: vi.fn(),
      create: vi.fn(),
      count: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn()
    },
    faceEnrollmentTemplate: { findMany: vi.fn(), createMany: vi.fn(), deleteMany: vi.fn(), groupBy: vi.fn() },
    faceChallenge: { create: vi.fn(), findUnique: vi.fn(), updateMany: vi.fn(), deleteMany: vi.fn() },
    notification: { create: vi.fn(), createMany: vi.fn(), findFirst: vi.fn(), count: vi.fn(), groupBy: vi.fn() },
    // getGlobalNotificationSettings() upserts a singleton row — dispatchNotification's per-role
    // email-mute check reads emailRoleMutes off whatever this resolves to.
    globalNotificationSettings: { upsert: vi.fn() },
    // Multi-role accounts (schema.prisma's UserRole) — the roles an account may hold/switch into,
    // distinct from User.roleId (the currently active one). Defaults to no rows, matching an
    // account nobody has granted a second role to.
    userRole: {
      findFirst: vi.fn(),
      count: vi.fn().mockResolvedValue(0),
      deleteMany: vi.fn().mockResolvedValue({ count: 0 }),
      createMany: vi.fn().mockResolvedValue({ count: 0 })
    },
    // Maintenance mode (services/maintenance.service.ts) + server health pings
    maintenanceSettings: { findUnique: vi.fn(), upsert: vi.fn() },
    session: { findMany: vi.fn(), findUnique: vi.fn(), create: vi.fn(), update: vi.fn(), updateMany: vi.fn(), count: vi.fn() },
    $queryRaw: vi.fn(),
    // Plan 6 D20: the SCIM reactivation reads whether the person's HR data was erased (no case, by default).
    hrRetentionCase: { findFirst: vi.fn().mockResolvedValue(null) },
    user: {
      findUnique: vi.fn(),
      findUniqueOrThrow: vi.fn(),
      findFirst: vi.fn(),
      findMany: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      count: vi.fn()
    },
    // requireAuth reads the role by itself: no permissions here, unless a suite says otherwise.
    role: { findUnique: vi.fn().mockResolvedValue({ name: "EMPLOYEE", permissions: [] }), findUniqueOrThrow: vi.fn(), findMany: vi.fn().mockResolvedValue([]) },
    // Billing / attestation (services/billing-rate.service.ts, attestation.service.ts)
    project: { findUnique: vi.fn(), findFirst: vi.fn(), findMany: vi.fn(), update: vi.fn() },
    ticket: { findUnique: vi.fn(), findFirst: vi.fn(), findMany: vi.fn(), count: vi.fn(), update: vi.fn(), groupBy: vi.fn() },
    globalTicketSettings: { upsert: vi.fn(), findUnique: vi.fn() },
    timesheet: { findMany: vi.fn(), findFirst: vi.fn(), groupBy: vi.fn(), update: vi.fn(), count: vi.fn(), aggregate: vi.fn() },
    workAttestation: { create: vi.fn(), findFirst: vi.fn(), findMany: vi.fn(), update: vi.fn(), count: vi.fn() },
    attestationShareLink: { create: vi.fn(), findFirst: vi.fn(), findMany: vi.fn(), update: vi.fn() },
    // Feature-level health monitoring (services/service-health.service.ts). Every probe reads one
    // of these, so a missing entry surfaces as "cannot read properties of undefined" from inside
    // a probe rather than as a useful failure.
    ticketAttachment: { count: vi.fn() },
    outboundWebhook: { count: vi.fn() },
    globalPlanningSettings: { findUnique: vi.fn() },
    serviceHealthSample: { createMany: vi.fn(), deleteMany: vi.fn(), findMany: vi.fn() },
    serviceIncident: { findMany: vi.fn(), findUnique: vi.fn(), create: vi.fn(), update: vi.fn() },
    auditLog: { create: vi.fn(), findMany: vi.fn(), count: vi.fn() },
    aiCapabilityPolicy: { findUnique: vi.fn(), findMany: vi.fn(), upsert: vi.fn() },
    agentRun: { findUnique: vi.fn(), findFirst: vi.fn(), create: vi.fn(), update: vi.fn(), updateMany: vi.fn(), count: vi.fn(), groupBy: vi.fn() },
    automationFlow: { findMany: vi.fn() },
    // V8 phase 3: the autonomy catalogue reports which agent owns each capability, so anything
    // touching it reads this table. Defaults to no claims — a suite that cares sets its own rows.
    agentProfile: { findMany: vi.fn().mockResolvedValue([]), findFirst: vi.fn(), create: vi.fn(), update: vi.fn() },
    agentRunStep: { create: vi.fn() },
    mcpToolInvocation: { create: vi.fn(), findUnique: vi.fn(), update: vi.fn() },
    aiProposal: { findUnique: vi.fn(), findMany: vi.fn().mockResolvedValue([]), update: vi.fn(), create: vi.fn() },
    // The spend ledger defaults to "a fresh month, well under budget" so every capability test
    // passes the gate without knowing it exists; the ledger's own tests override these.
    aiSpendMonth: {
      findUnique: vi.fn().mockResolvedValue({ id: "month", committedUsd: 0, reconciledAt: new Date(), updatedAt: new Date() }),
      create: vi.fn().mockResolvedValue({}),
      update: vi.fn().mockResolvedValue({}),
      updateMany: vi.fn().mockResolvedValue({ count: 1 })
    },
    blueprint: { findFirst: vi.fn() },
    aiProposalChange: { update: vi.fn(), findMany: vi.fn(), groupBy: vi.fn() },
    aiAskExchange: { findMany: vi.fn() },
    ticketLink: { deleteMany: vi.fn(), upsert: vi.fn(), findMany: vi.fn() },
    // V12 9.4: a ticket created from a requirements document is related back to it on apply.
    ticketDocumentLink: { createMany: vi.fn().mockResolvedValue({ count: 1 }), findMany: vi.fn(), deleteMany: vi.fn() },
    resourceBooking: { findUnique: vi.fn(), findMany: vi.fn(), create: vi.fn(), update: vi.fn(), deleteMany: vi.fn() },
    requirementsDocument: { create: vi.fn(), findUnique: vi.fn(), findMany: vi.fn(), update: vi.fn() },
    goal: { create: vi.fn() },
    goalLink: { create: vi.fn() }
  };
  return client as unknown as PrismaClient;
}
