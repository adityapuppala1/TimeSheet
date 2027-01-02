import { PrismaClient, type Prisma } from "@prisma/client";
import { dbTimingStore } from "./db-timing.js";
import { requireTenantContext } from "./tenant-context.js";
import { mysqlAdapter } from "../utils/prisma-adapter.js";
import { notifyAccountWrite } from "./account-change-hook.js";
import { notifyDocSourceWrite } from "./doc-index-hook.js";

/**
 * `prisma` is a Proxy, not a real client — every property access forwards to whichever
 * tenant's `PrismaClient` is active for the current request/job (see tenant-context.ts).
 * This is what lets every existing `import { prisma } from "../config/prisma.js"` across the
 * ~30 controllers/services/workers keep working with zero changes to their own code, even
 * though which physical database they end up hitting now varies per tenant.
 *
 * DO NOT reintroduce a real `new PrismaClient()` here — that would silently point every
 * caller back at one fixed database again, defeating the whole point.
 */
export const prisma: PrismaClient = new Proxy({} as PrismaClient, {
  get(_target, prop) {
    const client = requireTenantContext().client;
    // Deliberately omit `receiver` here (defaults to `client` itself) — passing the Proxy
    // through would make `this` inside any getter on the real client resolve to the Proxy
    // rather than the client, which Prisma's internals were never written to expect.
    const value = Reflect.get(client as object, prop);
    return typeof value === "function" ? value.bind(client) : value;
  }
});

/**
 * Wraps a freshly-constructed client so every operation adds its own duration to the current
 * request's timing bucket (see config/db-timing.ts). This is the ONLY honest way to report
 * `ApiRequestSample.dbResponseTime` — Prisma's `query` log event knows the duration but not which
 * request caused it.
 *
 * WHY IT IS APPLIED UNCONDITIONALLY rather than only when telemetry is enabled: two differently-
 * shaped clients depending on configuration is exactly the kind of divergence that produces a bug
 * reproducible only in production. With no active bucket — every cron tick, every boot query, and
 * every request while telemetry is off — the wrapper is one `getStore()` returning undefined.
 *
 * `$allOperations` (not `$allModels`) so raw queries are counted too; a report endpoint that spends
 * its time in `$queryRaw` would otherwise report zero database time, which is worse than reporting
 * none. The cast is required because `$extends` returns a structurally different (wider) type that
 * TypeScript will not accept as `PrismaClient`; the runtime object is a superset, and confining the
 * cast to this one function keeps the other ~30 importers of `prisma` completely unaffected.
 */
function withDbTiming(client: PrismaClient): PrismaClient {
  return client.$extends({
    query: {
      async $allOperations({ args, query }) {
        const bucket = dbTimingStore.getStore();
        if (!bucket) return query(args);
        const startedAt = performance.now();
        try {
          return await query(args);
        } finally {
          // In `finally` on purpose: a query that THREW still consumed database time, and a slow
          // failing query is precisely what somebody debugging "why was it slow" is hunting.
          bucket.ms += performance.now() - startedAt;
          bucket.queries += 1;
        }
      }
    }
  }) as unknown as PrismaClient;
}

const WRITE_OPS = new Set(["create", "update", "upsert", "delete"]);

/**
 * Tells Ask AI's document index that a ticket's text may have changed (services/ai-doc-index).
 * One hook here instead of one per call site: tickets and comments are written from ~20 files.
 * Only single-row writes carry the id back; bulk writes are left to the periodic sweep. The
 * listener is registered at boot (server.ts) so this file imports nothing from services.
 */
function withDocIndexHook(client: PrismaClient): PrismaClient {
  return client.$extends({
    query: {
      ticket: {
        async $allOperations({ operation, args, query }) {
          const result = await query(args);
          if (WRITE_OPS.has(operation)) notifyDocSourceWrite((result as { id?: unknown } | null)?.id);
          return result;
        }
      },
      ticketComment: {
        async $allOperations({ operation, args, query }) {
          const result = await query(args);
          if (WRITE_OPS.has(operation)) notifyDocSourceWrite((result as { ticketId?: unknown } | null)?.ticketId);
          return result;
        }
      }
    }
  }) as unknown as PrismaClient;
}

/** Tells whoever holds connections open that somebody's session or account may have ended (account-change-hook.ts). No query of its own. */
function withAccountChangeHook(client: PrismaClient, orgId: string): PrismaClient {
  const hook = (model: "user" | "session") => ({
    async $allOperations({ operation, args, query }: { operation: string; args: unknown; query: (args: unknown) => Promise<unknown> }) {
      const result = await query(args);
      notifyAccountWrite(orgId, model, operation, args);
      return result;
    }
  });
  return client.$extends({ query: { user: hook("user"), session: hook("session") } } as unknown as Parameters<PrismaClient["$extends"]>[0]) as unknown as PrismaClient;
}

interface CachedClient {
  client: PrismaClient;
  lastUsedAt: number;
}

// Bounds total MySQL connections held open at once: MAX_CACHED_CLIENTS * PER_TENANT_CONNECTION_LIMIT
// must stay comfortably under the MySQL server's max_connections (default 151). This is a
// known scaling ceiling for the database-per-tenant model, not something this phase solves —
// flagged again where it matters, in docs/DEPLOYMENT.md once Track B's later phases land.
export const MAX_CACHED_CLIENTS = 50;
/**
 * Connections per tenant client. The default of 5 is the multi-tenant number above — but load
 * testing measured what it costs a SINGLE-ORG deployment: the authed request path runs several
 * queries per request, so at 50 concurrent users throughput pinned at ~90 req/s at every
 * concurrency level while p50 scaled with queue depth alone (51ms @ 5 conns → 480ms @ 50 conns,
 * for an EMPTY list). That is a 5-slot pool queueing, not the database working. Single-org
 * shapes (the Compose stack, the chart's Shape 1) ship TENANT_DB_CONNECTION_LIMIT=20; SaaS
 * deployments with many live tenant databases should leave the default alone — the ceiling
 * arithmetic above is the real constraint there. A `connection_limit` already present in the
 * DSN still wins over this, unchanged.
 */
const PER_TENANT_CONNECTION_LIMIT = (() => {
  const raw = Number(process.env.TENANT_DB_CONNECTION_LIMIT);
  return Number.isInteger(raw) && raw >= 1 && raw <= 100 ? raw : 5;
})();
const IDLE_EVICTION_MS = 10 * 60 * 1000;

const clientCache = new Map<string, CachedClient>();

function withConnectionLimit(dsn: string): string {
  const url = new URL(dsn);
  if (!url.searchParams.has("connection_limit")) url.searchParams.set("connection_limit", String(PER_TENANT_CONNECTION_LIMIT));
  return url.toString();
}

async function evictLeastRecentlyUsed() {
  let oldestKey: string | null = null;
  let oldestAt = Infinity;
  for (const [key, entry] of clientCache) {
    if (entry.lastUsedAt < oldestAt) {
      oldestAt = entry.lastUsedAt;
      oldestKey = key;
    }
  }
  if (oldestKey) {
    const entry = clientCache.get(oldestKey);
    clientCache.delete(oldestKey);
    await entry?.client.$disconnect().catch(() => undefined);
  }
}

/**
 * Columns every tenant read leaves out unless the query names them (`select: { x: true }` or
 * `omit: { x: false }`), so no list, include or update response can leak them by accident.
 *   - 7.0.0: a birth YEAR is private (the person and super admins only).
 *   - 7.6: gender is private the same way (admins with USERS_MANAGE and leave eligibility only).
 *   - HRMS phase 1b: an HR change request's sealed payload and before value (S3, D5). Only the decision
 *     and reveal paths ask for them; lists, views and audits work from the masked columns.
 *   - HRMS phase 2: an HR profile's ciphertexts (PAN, UAN, bank account), the bank blind index, the
 *     plain-but-sensitive fields (legal name, Aadhaar last 4, IFSC, bank name, account holder) and the
 *     previous work email (plan 2 D1). Only the profile service, which names them, reads them. And
 *     an HR change request's matchIdx (plan 2 D10), the blind index of the requested bank account.
 *   - HRMS phase 3a: an HR document's wrapped data key, its plaintext sha256 and its storage path
 *     (plan 3a D2, D14). Only services/hr-documents/, which names them, reads them; no view serves them.
 *   - HRMS phase 3b: a policy acceptance's IP address (plan 3b D7). Evidence for the database and the
 *     audit trail, served by no route. Policy files reuse HrDocument.dataKeyEnc: no new sealed column.
 *   - HRMS phase 4b: a pre-joiner's personal email and phone, personal data of a non-user (plan 4b D2).
 *     Only the pre-joiner detail view and conversion name them; lists, checklist views, audits and logs never do.
 *   - HRMS phase 5: a probation review's strengths and improvements, HR free text (plan 5 D4). Only the review
 *     views name them; the list extras, the reminder worker, audits, notices, logs and Ask AI never do.
 *   - HRMS phase 6: an exit's resignation reason and exit interview answers, both ciphertext (plan 6 D2, D6).
 *     Only the exit detail view decrypts them; lists, the workers, audits, notices, logs and Ask AI never do.
 *   - HRMS programme phase 3: a candidate's email and phone, what an application sent of them, its sealed expected pay and hashed
 *     address, and a resume's key, hash and path. Only services/hr-hiring/ names them; a hiring manager never gets them.
 *   - HRMS programme phase 4: a requisition's sealed pay range, an offer's sealed pay and letter, the hashes of its link and of the
 *     address it was answered from, and an interviewer's rough notes. Only services/hr-interviews/, hr-offers/ and
 *     hr-requisitions/ name them.
 *   - HRMS programme phase 7: the sealed texts of HR cases, everything sealed of a private report, and the keys, hashes, names and
 *     paths of their files and of receipts. Only services/hr-helpdesk/, hr-private-cases/ and hr-expenses/ name them.
 *   - HRMS programme phase 6: goals, review texts, ratings and scores, peer feedback, calibration reasons and improvement plan texts.
 *     Only services/hr-performance/, the anonymiser and the export name them.
 *   - HRMS programme phase 5: the hash of a joiner's link, and everything sealed of a joiner's details, questions, background check
 *     and letters. Only services/hr-joining/ and hr-letters/, the anonymiser and the export name them.
 *   - HRMS programme phase 8: clearance notes, and every amount and note of pay records and pay reviews. Only services/hr-offboarding/,
 *     hr-exit-work/ and hr-pay/, the anonymiser and the export name them.
 *   - Buddy Chat: every wrapped key and everything somebody wrote. Only services/buddy/ names them.
 */
export const TENANT_CLIENT_OMIT = {
  pushApproval: { secretHash: true },
  buddyWorkspaceKey: { wrappedKey: true },
  buddyChat: { titleEnc: true, descriptionEnc: true, wrappedKey: true },
  buddyChatMember: { leftTitleEnc: true },
  buddyMessage: { bodyEnc: true },
  buddyContact: { noteEnc: true },
  buddyDraft: { bodyEnc: true },
  buddyReport: { wrappedKey: true, detailsEnc: true, noteEnc: true },
  buddyReportCopy: { bodyEnc: true },
  buddyReportEvent: { noteEnc: true },
  buddyFile: { nameEnc: true, wrappedKey: true },
  buddyPendingSend: { bodyEnc: true },
  buddyReportFile: { nameEnc: true, wrappedKey: true },
  buddyInvestigation: { wrappedKey: true, detailsEnc: true, scopeEnc: true, peopleEnc: true, closingEnc: true },
  buddyInvestigationChat: { namedEnc: true },
  // Private chat: the server's half of the key that opens what a device stored, and copies it has no key for.
  buddyPrivateDevice: { shareEnc: true },
  buddyPrivateItem: { copyEnc: true },
  buddyInvestigationApproval: { sealEnc: true, noteEnc: true },
  pushDevice: { addressEnc: true },
  user: { dateOfBirth: true, gender: true },
  hrChangeRequest: { payloadEnc: true, beforeEnc: true, decisionNoteEnc: true, matchIdx: true },
  employeeProfile: {
    panEnc: true,
    uanEnc: true,
    esiEnc: true,
    bankAccountEnc: true,
    bankAccountIdx: true,
    legalName: true,
    aadhaarLast4: true,
    bankIfsc: true,
    bankName: true,
    accountHolderName: true,
    previousWorkEmail: true
  },
  hrDocument: { dataKeyEnc: true, sha256: true, storageKey: true },
  hrPolicyAcknowledgement: { ipAddress: true },
  hrPreJoiner: { personalEmail: true, phone: true },
  hrProbationReview: { strengths: true, improvements: true },
  hrExit: { reasonEnc: true, interviewEnc: true },
  hrCandidate: { email: true, phone: true, phoneKey: true },
  hrApplication: { sentName: true, sentPhone: true, expectedPayEnc: true, ipHash: true },
  hrCandidateFile: { dataKeyEnc: true, sha256: true, storageKey: true },
  hrResumeBatchItem: { detailsEnc: true },
  hrRequisition: { budgetEnc: true },
  hrScorecard: { notes: true },
  hrOffer: { tokenHash: true, answerIpHash: true },
  hrOfferVersion: { payEnc: true, letterEnc: true },
  hrCase: { detailsEnc: true, ratingCommentEnc: true },
  hrCaseEvent: { textEnc: true },
  hrCaseFile: { nameEnc: true, dataKeyEnc: true, sha256: true, storageKey: true },
  hrPrivateCase: { raisedByEnc: true, raisedByIdx: true, bodyEnc: true },
  hrPrivateCaseEvent: { bodyEnc: true },
  hrPrivateCaseReader: { personEnc: true, personIdx: true },
  hrPrivateCaseFile: { metaEnc: true, dataKeyEnc: true, storageKey: true },
  hrPrivateCaseAccess: { entryEnc: true },
  hrPerfCycle: { calibrationLog: true },
  hrPerfEntry: { finalRating: true, acknowledgementComment: true, hrNotes: true },
  hrPerfSheet: { goals: true, sentGoals: true, note: true },
  hrPerfGoalChange: { reason: true, beforeGoals: true, afterGoals: true, note: true },
  hrPerfCheckIn: { comment: true },
  hrPerfReview: { content: true, score: true, workFacts: true, returnedNote: true },
  hrPerfPeerRequest: { strengths: true, improvements: true },
  hrPerfRatingChange: { fromRating: true, toRating: true, reason: true },
  hrImprovementPlan: { reason: true, targets: true, support: true, extensions: true, outcomeNote: true },
  hrImprovementPlanNote: { note: true },
  hrExpenseReceipt: { nameEnc: true, dataKeyEnc: true, sha256: true, sourceSha256: true, storageKey: true },
  hrJoinerLink: { tokenHash: true },
  hrJoinerPortal: { cannotJoinEnc: true },
  hrJoinerDetails: { dataEnc: true },
  hrJoinerQuestion: { textEnc: true, answerEnc: true },
  hrBackgroundCheck: { noteEnc: true },
  hrLetter: { payEnc: true, letterEnc: true },
  hrExitClearance: { noteEnc: true },
  hrPayRecord: { payEnc: true, noteEnc: true },
  hrPayRound: { budgetEnc: true, overBudgetNoteEnc: true },
  hrPayRoundLine: { payEnc: true, noteEnc: true },
  hrSurveyAnswer: { textEnc: true, groupEnc: true },
  hrSurveyNamedAnswer: { answersEnc: true },
  hrTrainingCertificate: { nameEnc: true, dataKeyEnc: true, sha256: true, storageKey: true },
  // Benefits: family, nominees, life events, member numbers, cards and what an insurer was told.
  hrBenefitEvent: { detailsEnc: true },
  hrBenefitFamilyMember: { detailsEnc: true, agreedEnc: true, pendingEnc: true },
  hrBenefitNominee: { detailsEnc: true },
  hrBenefitEnrolment: { memberNumberEnc: true },
  hrBenefitFile: { nameEnc: true, dataKeyEnc: true, sha256: true, storageKey: true },
  hrBenefitInsurerFile: { sha256: true },
  hrBenefitInsurerLine: { detailsEnc: true },
  // The right answers of the question bank too: only the code that scores or edits names them.
  hrLearningFilePart: { dataKeyEnc: true, sha256: true, storageKey: true },
  hrLearningQuestion: { correct: true, explanation: true },
  hrLearningAttempt: { sheetEnc: true, answersEnc: true },
  hrServiceConnection: { secretsEnc: true, webhookSecretEnc: true },
  hrServiceRequest: { noteEnc: true },
  hrServiceFile: { nameEnc: true, dataKeyEnc: true, sha256: true, storageKey: true },
  hrSalaryEntry: { detailsEnc: true, noteEnc: true },
  hrSalaryItem: { detailsEnc: true },
  hrSalaryMovement: { amountsEnc: true },
  hrSalaryRun: { saltEnc: true, totalsEnc: true, sentBackReasonEnc: true },
  hrSalaryResult: { refusalEnc: true, inputEnc: true, resultEnc: true, sumsEnc: true },
  hrSalaryNote: { noteEnc: true },
  hrSalaryCorrection: { detailsEnc: true, noteEnc: true },
  hrSalaryClaim: { detailsEnc: true, reasonEnc: true },
  hrSalaryFile: { reasonEnc: true },
  hrSalarySettlement: { decisionsEnc: true },
  hrSalaryBonusYear: { decisionsEnc: true, replacedEnc: true, sentBackReasonEnc: true },
  hrSalaryBonusLine: { dataEnc: true },
  hrSalaryPreviousIncome: { detailsEnc: true, reasonEnc: true, changeReasonEnc: true },
  hrSalaryProof: { nameEnc: true, dataKeyEnc: true, sha256: true, storageKey: true }
} satisfies Prisma.GlobalOmitConfig;

/**
 * Returns a cached PrismaClient for the given org, constructing (and initializing) one on
 * first use. `dsn` is the already-decrypted connection string (see middleware/tenant.ts /
 * workers/run-for-every-org.ts, the only two callers) — never logged, never cached in
 * plaintext anywhere but this in-memory map.
 */
export async function getTenantClient(orgId: string, dsn: string): Promise<PrismaClient> {
  const cached = clientCache.get(orgId);
  if (cached) {
    cached.lastUsedAt = Date.now();
    return cached.client;
  }

  if (clientCache.size >= MAX_CACHED_CLIENTS) await evictLeastRecentlyUsed();

  const client = withAccountChangeHook(withDocIndexHook(withDbTiming(
    new PrismaClient({
      // Prisma 7 connects through a driver adapter; the pool size rides in the URL as before.
      adapter: mysqlAdapter(withConnectionLimit(dsn)),
      log: process.env.NODE_ENV === "development" ? ["error", "warn"] : ["error"],
      omit: TENANT_CLIENT_OMIT
    }) as unknown as PrismaClient
  )), orgId);
  clientCache.set(orgId, { client, lastUsedAt: Date.now() });
  await applyDatabaseTimezone(client).catch((error) => {
    console.warn(`[tenant:${orgId}] timezone alignment failed:`, (error as Error).message);
  });
  return client;
}

/** Closes every cached tenant client's connection pool — called during graceful shutdown
 *  (server.ts), since there's no single static `prisma` to disconnect anymore. */
export async function disconnectAllTenantClients(): Promise<void> {
  await Promise.all([...clientCache.values()].map((entry) => entry.client.$disconnect().catch(() => undefined)));
  clientCache.clear();
}

/** Periodically drop tenant clients nobody has used recently, closing their connections. */
setInterval(() => {
  const now = Date.now();
  for (const [key, entry] of clientCache) {
    if (now - entry.lastUsedAt > IDLE_EVICTION_MS) {
      clientCache.delete(key);
      entry.client.$disconnect().catch(() => undefined);
    }
  }
}, IDLE_EVICTION_MS).unref();

/**
 * Align MySQL's timezone with the Node process timezone so `@default(now())` columns,
 * `NOW()` calls in raw SQL, and TIMESTAMP-typed columns render in IST (or whatever TZ the API
 * is running in). Runs once per tenant client, the first time that client is constructed
 * (previously ran once globally at boot, back when there was only ever one client).
 *
 * Strategy:
 *  - `SET GLOBAL time_zone`: affects every connection in the pool. Requires SUPER /
 *    SYSTEM_VARIABLES_ADMIN privilege. Root has it; least-privileged deployment users may
 *    not — we tolerate the failure and continue.
 *  - `SET SESSION time_zone`: ensures the connection that ran SET GLOBAL also sees the new
 *    value immediately (GLOBAL only affects *new* connections).
 */
export interface DatabaseTimezoneSnapshot {
  offset: string;
  globalApplied: boolean;
  sessionApplied: boolean;
  sessionTimeZone: string | null;
  globalTimeZone: string | null;
  now: string | null;
  errors: string[];
}

function currentOffsetForMysql(): string {
  const now = new Date();
  const offsetMinutes = -now.getTimezoneOffset();
  const sign = offsetMinutes >= 0 ? "+" : "-";
  const h = Math.floor(Math.abs(offsetMinutes) / 60).toString().padStart(2, "0");
  const m = (Math.abs(offsetMinutes) % 60).toString().padStart(2, "0");
  return `${sign}${h}:${m}`;
}

export async function applyDatabaseTimezone(client: PrismaClient = prisma): Promise<DatabaseTimezoneSnapshot> {
  const offset = currentOffsetForMysql();
  const errors: string[] = [];
  let globalApplied = false;
  let sessionApplied = false;

  try {
    await client.$executeRawUnsafe(`SET GLOBAL time_zone = '${offset}'`);
    globalApplied = true;
  } catch (error) {
    errors.push(`SET GLOBAL failed: ${(error as Error).message}`);
  }

  try {
    await client.$executeRawUnsafe(`SET SESSION time_zone = '${offset}'`);
    sessionApplied = true;
  } catch (error) {
    errors.push(`SET SESSION failed: ${(error as Error).message}`);
  }

  let sessionTimeZone: string | null = null;
  let globalTimeZone: string | null = null;
  let now: string | null = null;
  try {
    const rows = await client.$queryRawUnsafe<Array<{ session_tz: string; global_tz: string; now: Date }>>(
      "SELECT @@session.time_zone AS session_tz, @@global.time_zone AS global_tz, NOW(3) AS now"
    );
    if (rows[0]) {
      sessionTimeZone = rows[0].session_tz;
      globalTimeZone = rows[0].global_tz;
      now = rows[0].now instanceof Date ? rows[0].now.toString() : String(rows[0].now);
    }
  } catch (error) {
    errors.push(`Query timezone state failed: ${(error as Error).message}`);
  }

  return { offset, globalApplied, sessionApplied, sessionTimeZone, globalTimeZone, now, errors };
}
