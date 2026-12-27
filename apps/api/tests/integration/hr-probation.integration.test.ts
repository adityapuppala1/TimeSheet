/**
 * Probation reviews and extension requests (plan 5 Tasks 2, 3, 4 and 5) against REAL MySQL/MariaDB: the throwaway `<db>_test`
 * tenant database that tests/setup/global-setup.integration.ts drops, creates, migrates and seeds for every run, never a dev
 * tenant's data. Invented people only.
 *
 * What only a real database can prove (Review Focus 1, D8, D13):
 *   - the phase 5 migration is rerunnable: run again, it leaves one HrProbationReview table and its unique key once;
 *   - a confirm and an extension request for the same person serialise on her User row (FOR UPDATE on both sides): exactly one
 *     lands, and the other is 409 PROBATION_EXTENSION_PENDING, PROBATION_ALREADY_CONFIRMED or HR_REQUEST_BUSY;
 *   - an approval holding her row while a confirm waits: the approval commits, and the confirm then finds no pending request and
 *     lands too (extended, then confirmed: two sequential HR decisions, accepted on purpose, Task 2 review); at once, never a 500,
 *     never a confirm with the request still pending;
 *   - two submits of the same review: one SUBMITTED row and a 409 (HR_PROBATION_REVIEW_EXISTS, or HR_REQUEST_BUSY);
 *   - a submit racing the reminder worker's claim, both ways: a claim committed between the submit's conditional update and its
 *     insert is the P2002 one-retry path (the claim is flipped, one row); one committed before its existence check takes the same
 *     one retry, never a false "already submitted"; a submit holding its insert makes the real worker's
 *     claim a P2002 it skips (no reminder for a written review);
 *   - the user PATCH waiting on an approval's lock: no deadlock; a changed probation end is refused (HR_FIELD_NEEDS_REQUEST)
 *     against the value the approval wrote, and re-sending that value saves;
 *   - the Ask AI exclusion's probation clauses as real SQL (the metadata.kind JSON path).
 *
 * Mocked: the control plane (People (HR) core on, the hrPoliciesEnabled plan capability), every notice and mail (the dev box
 * sends REAL email), and the seat calls. GlobalAttendanceSettings is the test database's own row (probation switched on here and
 * restored after): the extension apply reads it through the transaction.
 */
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Prisma, PrismaClient } from "@prisma/client";
import express from "express";
import mariadb from "mariadb";
import request from "supertest";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { mysqlAdapter, mysqlConnectionConfig } from "../../src/utils/prisma-adapter.js";
import { runInTenant } from "../helpers/tenant-context.js";

/** MySQL refreshes INNODB_TRX only when nobody has read it for 100 ms: polling faster keeps returning the first answer. */
const INNODB_TRX_REFRESH_MS = 150;

const ON = { core: true, documents: false, onboarding: false, offboarding: false, payroll: false };

vi.mock("../../src/services/hrms-settings.service.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../src/services/hrms-settings.service.js")>();
  const status = () => ({ entitled: ON, enabled: ON, documentStorageMb: 0 });
  return {
    ...real,
    assertHrmsModuleEnabled: vi.fn(async () => status()),
    getHrmsStatus: vi.fn(async () => status()),
    isHrmsModuleOn: vi.fn(async (module: keyof typeof ON) => ON[module])
  };
});
/** The hrPoliciesEnabled capability lives in the control plane. */
vi.mock("../../src/services/plan-limits.service.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/services/plan-limits.service.js")>()),
  isPlanningCapabilityAllowed: vi.fn(async () => true)
}));
vi.mock("../../src/services/seats.service.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/services/seats.service.js")>()),
  seatHeadroom: vi.fn(async () => ({ limit: 100, used: 10 })),
  assertSeatAvailable: vi.fn(async () => undefined),
  syncSeatsAfterChange: vi.fn(async () => undefined)
}));
/** Every notice is recorded, never sent: the 7.6 outcome notices, the engine's, the review notices (dispatchNotification). */
const sent = vi.hoisted(() => ({ outcomes: [] as Array<{ kind: string; userId: string }>, notices: [] as Array<{ userId: string; title: string }> }));
vi.mock("../../src/services/hr-probation/probation-notices.js", () => ({
  noticeProbationConfirmed: vi.fn(async (person: { id: string }) => {
    sent.outcomes.push({ kind: "confirmed", userId: person.id });
  }),
  noticeProbationExtended: vi.fn(async (person: { id: string }) => {
    sent.outcomes.push({ kind: "extended", userId: person.id });
  })
}));
vi.mock("../../src/services/hr-change/notices.js", () => ({
  noticeChangeRequested: vi.fn(async () => undefined),
  noticeChangeDecided: vi.fn(async () => undefined),
  noticeSubject: vi.fn(async () => undefined)
}));
vi.mock("../../src/services/notify.service.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/services/notify.service.js")>()),
  dispatchNotification: vi.fn(async (args: { userId: string; title: string }) => {
    sent.notices.push({ userId: args.userId, title: args.title });
  }),
  dispatchTransactional: vi.fn(async () => ({ ok: true, status: "SENT", emailLogId: "integration-log" }))
}));
/** The dev box sends REAL email: nothing here may reach a mailer. */
vi.mock("../../src/services/mail.service.js", () => ({ sendMail: vi.fn(async () => ({ ok: true, status: "SENT" })) }));

/** Test seam for the staged races: when armed, the next audit insert of the armed action (made INSIDE its transaction, after
 *  its writes: hr.probation_review_submitted comes right after the review row) waits until released. */
const auditHold = vi.hoisted(() => ({ armed: null as null | { action: string; reached: () => void; release: Promise<void> } }));
vi.mock("../../src/services/audit.service.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../src/services/audit.service.js")>();
  return {
    ...real,
    auditTx: async (...args: Parameters<typeof real.auditTx>) => {
      const hold = auditHold.armed;
      if (hold && args[2] === hold.action) {
        auditHold.armed = null;
        hold.reached();
        await hold.release;
      }
      return real.auditTx(...args);
    }
  };
});

/** The user PATCH's caller: a super admin with every key. */
const patchActor = vi.hoisted(() => ({ id: "" }));
vi.mock("../../src/middleware/auth.js", async () => {
  const actual = await vi.importActual<typeof import("../../src/middleware/auth.js")>("../../src/middleware/auth.js");
  const shared = await vi.importActual<typeof import("@timesheet/shared")>("@timesheet/shared");
  return {
    ...actual,
    requireAuth: (req: express.Request, _res: express.Response, next: express.NextFunction) => {
      req.user = { id: patchActor.id, name: "Boss Test", email: "boss@integration.test", role: "SUPER_ADMIN", permissions: Object.values(shared.permissions) } as never;
      next();
    }
  };
});

const { TENANT_CLIENT_OMIT } = await import("../../src/config/prisma.js");
const { tenantContext } = await import("../../src/config/tenant-context.js");
const { errorHandler } = await import("../../src/middleware/error.js");
// Registers PROBATION_EXTEND at load (handlers/index.ts imports it in the app).
const { requestProbationExtension } = await import("../../src/services/hr-probation/probation-extend.handler.js");
const engine = await import("../../src/services/hr-change/hr-change.service.js");
const probation = await import("../../src/services/probation.service.js");
const reviews = await import("../../src/services/hr-probation/review.service.js");
const { runHrProbationReviewReminders } = await import("../../src/services/hr-probation/review-reminders.js");
const { lockProfileSubject } = await import("../../src/services/hr-profile/profile.service.js");
const { askAiAuditExclusion, hrAuditWhere } = await import("../../src/utils/hr-audit-visibility.js");
const { userRouter } = await import("../../src/controllers/user.controller.js");

const MIGRATION = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../prisma/migrations/20261215140000_hrms_probation_reviews/migration.sql");
const ORG = randomUUID();
const RUN = Date.now().toString(36);
const STARTED = new Date();

let tenant: PrismaClient;
const ids = { hr: "", hrAdmin: "", ravi: "", boss: "" };
const subjects: string[] = [];
/** The test database's settings row before this file switched probation on (restored after). */
let savedSettings: { probationEnabled: boolean; probationMonths: number } | null = null;
let settingsCreated = false;
const syntheticAuditIds: string[] = [];

const run = <T>(fn: () => Promise<T>) => runInTenant(tenant, fn, ORG, "hr-probation-integration");
const HR_PERMS = ["hr:view", "hr:manage", "hr:payroll", "hr:documents:sensitive"];
const HR_ADMIN_PERMS = ["hr:view", "hr:manage", "hr:approve", "hr:sensitive:view", "hr:documents:sensitive", "hr:config", "hr:payroll"];
const hr = () => ({ id: ids.hr, role: "HR", permissions: HR_PERMS, ip: "127.0.0.1" });
const hrAdmin = () => ({ id: ids.hrAdmin, role: "HR_ADMIN", permissions: HR_ADMIN_PERMS, ip: "127.0.0.1" });
const ravi = () => ({ id: ids.ravi, role: "EMPLOYEE", permissions: [] as string[], ip: "127.0.0.1" });

/** Today (UTC) plus `days`, as a day key. Every date below keeps a margin of days from any window edge. */
const dayFromNow = (days: number) => {
  const d = new Date();
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + days)).toISOString().slice(0, 10);
};
const atDay = (day: string) => new Date(`${day}T00:00:00.000Z`);
const END = dayFromNow(5);
const LATER = dayFromNow(40);

async function addUser(key: keyof typeof ids, roleName: string) {
  const role = await tenant.role.findUniqueOrThrow({ where: { name: roleName as never }, select: { id: true } });
  const user = await tenant.user.create({
    data: { name: `Probation ${key} Test`, email: `hr-probation-${key}-${RUN}@integration.test`, passwordHash: "not-a-real-hash", status: "ACTIVE", roleId: role.id },
    select: { id: true }
  });
  ids[key] = user.id;
}

/** A person on probation: joined 85 days ago, an explicit end 5 days ahead, managed by Ravi. Her schedule ([30, 60, 90]) has a
 *  missed 30-day review, an overdue 60-day one and an open final one (checkpoint 90). */
async function addAsha(label: string) {
  const role = await tenant.role.findUniqueOrThrow({ where: { name: "EMPLOYEE" as never }, select: { id: true } });
  const user = await tenant.user.create({
    data: {
      name: `Asha ${label} Test`,
      email: `hr-probation-asha-${subjects.length}-${RUN}@integration.test`,
      passwordHash: "not-a-real-hash",
      status: "ACTIVE",
      roleId: role.id,
      joinDate: atDay(dayFromNow(-85)),
      probationEndDate: atDay(END),
      managerId: ids.ravi
    },
    select: { id: true }
  });
  subjects.push(user.id);
  return user.id;
}

/** HR asks to extend her probation to LATER; returns the request id and the payload hash an approval needs. */
async function askExtension(userId: string) {
  const view = await run(() => requestProbationExtension(hr(), userId, { endDate: LATER, reason: "More time on the payments project" }));
  const { payloadHash } = await tenant.hrChangeRequest.findUniqueOrThrow({ where: { id: view.id }, select: { payloadHash: true } });
  return { id: view.id, payloadHash };
}
const approve = (req: { id: string; payloadHash: string }) => run(() => engine.approveHrChangeRequest(hrAdmin(), req.id, { payloadHash: req.payloadHash }));
const confirm = (userId: string) => run(() => probation.confirmProbation(hr(), userId, null));

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => (resolve = r));
  return { promise, resolve };
}

/** Holds the next decision on `requestId` INSIDE its transaction (after its row locks, the subject's User row among them) until
 *  `release` is called (the engine's test-only seam). */
function holdDecision(requestId: string) {
  const reached = deferred();
  const release = deferred();
  engine.setHrDecisionPauseForTests(async (id) => {
    if (id !== requestId) return;
    engine.setHrDecisionPauseForTests(null);
    reached.resolve();
    await release.promise;
  });
  return { reached: reached.promise, release: release.resolve };
}

/** Arms the audit hold: the next `action` audit waits inside its transaction until `release`. */
function holdAudit(action: string) {
  const reached = deferred();
  const release = deferred();
  auditHold.armed = { action, reached: reached.resolve, release: release.promise };
  return { reached: reached.promise, release: release.resolve };
}

/** A transaction that holds its locks until released: `work` runs, then the transaction waits on `release()` before it commits. */
function holdTransaction<T>(work: (tx: Prisma.TransactionClient) => Promise<T>) {
  const held = deferred();
  const release = deferred();
  const done = tenant.$transaction(
    async (tx) => {
      const out = await work(tx);
      held.resolve();
      await release.promise;
      return out;
    },
    { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted, timeout: 20_000 }
  );
  return { held: held.promise, release: release.resolve, done };
}

/** Waits until at least `n` transactions ON THIS TEST DATABASE are blocked on a row lock, and returns what they wait in. A race is
 *  staged by the database's own state, never by timing. INNODB_TRX is server-wide; the join to PROCESSLIST keeps other suites out. */
async function untilLockWaits(n = 1): Promise<string[]> {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    const rows = await tenant.$queryRaw<Array<{ q: string | null }>>`
      SELECT t.trx_query AS q FROM information_schema.INNODB_TRX t
      JOIN information_schema.PROCESSLIST p ON p.ID = t.trx_mysql_thread_id
      WHERE t.trx_state = 'LOCK WAIT' AND p.DB = DATABASE()`;
    if (rows.length >= n) return rows.map((r) => String(r.q ?? ""));
    await new Promise((r) => setTimeout(r, INNODB_TRX_REFRESH_MS));
  }
  throw new Error(`Fewer than ${n} transactions ever waited on a row lock.`);
}

const settled = <T>(p: Promise<T>) =>
  p.then(
    (value) => ({ ok: true as const, value }),
    (error: unknown) => ({ ok: false as const, error: error as { statusCode?: number; code?: string } })
  );

/** The 7.6 state of a person, as stored. */
async function stored(userId: string) {
  const user = await tenant.user.findUniqueOrThrow({ where: { id: userId }, select: { probationEndDate: true, probationConfirmedAt: true } });
  const requests = await tenant.hrChangeRequest.findMany({ where: { subjectUserId: userId, kind: "PROBATION_EXTEND" }, select: { status: true } });
  return {
    end: user.probationEndDate?.toISOString().slice(0, 10) ?? null,
    confirmed: user.probationConfirmedAt !== null,
    requests: requests.map((r) => r.status).sort()
  };
}
const auditActions = async (userId: string) =>
  (await tenant.auditLog.findMany({ where: { entity: "User", entityId: userId, action: { startsWith: "hr.probation_" } }, select: { action: true } }))
    .map((a) => a.action)
    .sort();

/** The final review's checkpoint for a person with the standard dates (days from her join date to END). */
const FINAL = 90;

afterEach(() => {
  engine.setHrDecisionPauseForTests(null);
  auditHold.armed = null;
});

beforeAll(async () => {
  tenant = new PrismaClient({ adapter: mysqlAdapter(process.env.DATABASE_URL ?? ""), omit: TENANT_CLIENT_OMIT }) as unknown as PrismaClient;
  // A guard against ever pointing this file at real data: the integration config derives a "_test" database.
  expect(new URL(process.env.DATABASE_URL ?? "").pathname).toMatch(/_test$/);
  await addUser("hr", "HR");
  await addUser("hrAdmin", "HR_ADMIN");
  await addUser("ravi", "EMPLOYEE");
  await addUser("boss", "SUPER_ADMIN");
  patchActor.id = ids.boss;
  const before = await tenant.globalAttendanceSettings.findUnique({ where: { id: "global" }, select: { probationEnabled: true, probationMonths: true } });
  if (before) savedSettings = before;
  else settingsCreated = true;
  await tenant.globalAttendanceSettings.upsert({
    where: { id: "global" },
    update: { probationEnabled: true, probationMonths: 3 },
    create: { id: "global", probationEnabled: true, probationMonths: 3 }
  });
  // The schedule below assumes the default checkpoints.
  expect((await run(() => reviews.loadProbationReviewSettings())).checkpoints).toEqual([30, 60, 90]);
});

afterAll(async () => {
  engine.setHrDecisionPauseForTests(null);
  if (tenant) {
    // Let the post-commit background work (notices, afterApproved) settle before the rows go.
    await new Promise((r) => setTimeout(r, 300));
    const people = [...Object.values(ids).filter(Boolean), ...subjects];
    const requests = await tenant.hrChangeRequest.findMany({ where: { subjectUserId: { in: subjects } }, select: { id: true } });
    const reviewRows = await tenant.hrProbationReview.findMany({ where: { OR: [{ userId: { in: subjects } }, { createdAt: { gte: STARTED } }] }, select: { id: true } });
    await tenant.auditLog.deleteMany({ where: { entity: "HrChangeRequest", entityId: { in: requests.map((r) => r.id) } } });
    await tenant.auditLog.deleteMany({ where: { entity: "HrProbationReview", entityId: { in: reviewRows.map((r) => r.id) } } });
    await tenant.auditLog.deleteMany({ where: { entityId: { in: [...people, ...syntheticAuditIds] } } });
    await tenant.auditLog.deleteMany({ where: { actorId: { in: people } } });
    await tenant.hrProbationReview.deleteMany({ where: { id: { in: reviewRows.map((r) => r.id) } } });
    await tenant.hrChangeRequest.deleteMany({ where: { subjectUserId: { in: subjects } } });
    await tenant.user.deleteMany({ where: { id: { in: subjects } } });
    await tenant.user.deleteMany({ where: { id: { in: Object.values(ids).filter(Boolean) } } });
    if (settingsCreated) await tenant.globalAttendanceSettings.deleteMany({ where: { id: "global" } });
    else if (savedSettings) await tenant.globalAttendanceSettings.update({ where: { id: "global" }, data: savedSettings });
    await tenant.$disconnect();
  }
});

describe("the phase 5 migration on real MySQL", () => {
  it("the migration runs twice and leaves one HrProbationReview table with its unique key", async () => {
    // global-setup ran it once (prisma migrate deploy); run the same file again, whole, as a rerun would.
    const sql = fs.readFileSync(MIGRATION, "utf8");
    const conn = await mariadb.createConnection({ ...mysqlConnectionConfig(process.env.DATABASE_URL ?? ""), multipleStatements: true });
    try {
      await conn.query(sql);
      const count = async (query: string, params: unknown[]) => Number(((await conn.query(query, params)) as Array<{ n: bigint | number }>)[0].n);
      expect(await count("SELECT COUNT(*) AS n FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?", ["HrProbationReview"])).toBe(1);
      const unique = (await conn.query(
        "SELECT INDEX_NAME AS i, NON_UNIQUE AS u, GROUP_CONCAT(COLUMN_NAME ORDER BY SEQ_IN_INDEX) AS c FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND INDEX_NAME <> 'PRIMARY' GROUP BY INDEX_NAME, NON_UNIQUE",
        ["HrProbationReview"]
      )) as Array<{ i: string; u: bigint | number; c: string }>;
      expect(unique.map((r) => ({ i: r.i, u: Number(r.u), c: r.c }))).toEqual([{ i: "HrProbationReview_userId_checkpointDays_key", u: 0, c: "userId,checkpointDays" }]);
      // No foreign keys (1b D6).
      expect(
        await count("SELECT COUNT(*) AS n FROM information_schema.TABLE_CONSTRAINTS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND CONSTRAINT_TYPE = 'FOREIGN KEY'", [
          "HrProbationReview"
        ])
      ).toBe(0);
    } finally {
      await conn.end();
    }
  });
});

describe("confirm and extend racing (Review Focus 1)", () => {
  it("a confirm and an extension request for Asha at once: exactly one lands; the other is 409 PROBATION_EXTENSION_PENDING, PROBATION_ALREADY_CONFIRMED or HR_REQUEST_BUSY (Review Focus 1)", async () => {
    const LOSER = /^(PROBATION_EXTENSION_PENDING|PROBATION_ALREADY_CONFIRMED|HR_REQUEST_BUSY)$/;
    // Staged: her User row held FOR UPDATE while both pass their early reads and queue on it.
    const asha = await addAsha("Race One");
    const holder = holdTransaction((tx) => lockProfileSubject(tx, asha));
    await holder.held;
    const confirming = settled(confirm(asha));
    const asking = settled(run(() => requestProbationExtension(hr(), asha, { endDate: LATER, reason: "More time on the payments project" })));
    await untilLockWaits(2);
    holder.release();
    await holder.done;
    const outcomes = [await confirming, await asking];
    expect(outcomes.filter((o) => o.ok)).toHaveLength(1);
    for (const o of outcomes) if (!o.ok) expect(o.error).toMatchObject({ statusCode: 409, code: expect.stringMatching(LOSER) });
    const state = await stored(asha);
    if (outcomes[0].ok) expect(state).toEqual({ end: END, confirmed: true, requests: [] });
    else expect(state).toEqual({ end: END, confirmed: false, requests: ["PENDING"] });

    // And truly at once, without a holder, a few times: never both, never a 500.
    for (let i = 0; i < 3; i += 1) {
      const other = await addAsha(`Race Free ${i}`);
      const both = await Promise.all([
        settled(confirm(other)),
        settled(run(() => requestProbationExtension(hr(), other, { endDate: LATER, reason: "More time on the payments project" })))
      ]);
      expect(both.filter((o) => o.ok), `round ${i}`).toHaveLength(1);
      for (const o of both) if (!o.ok) expect(o.error, `round ${i}`).toMatchObject({ statusCode: 409, code: expect.stringMatching(LOSER) });
      const s = await stored(other);
      expect(s.confirmed && s.requests.includes("PENDING"), `round ${i}`).toBe(false);
    }
  });

  it("an approval holding her row while a confirm waits: the approval commits, then the confirm is refused for the extended final review (gap fix C5); an HR override with a reason lands", async () => {
    const asha = await addAsha("Approve First");
    const req = await askExtension(asha);
    const hold = holdDecision(req.id);
    const approving = settled(approve(req));
    await hold.reached;
    const confirming = settled(confirm(asha));
    await untilLockWaits(1);
    hold.release();
    const [approved, confirmed] = [await approving, await confirming];
    expect(approved).toMatchObject({ ok: true, value: { status: "APPROVED" } });
    // Gap fix C5: the confirm re-reads under her lock, sees the approved extension, and asks for the extended final review.
    expect(confirmed.ok).toBe(false);
    if (!confirmed.ok) expect(confirmed.error).toMatchObject({ statusCode: 409, code: "PROBATION_FINAL_REVIEW_REQUIRED" });
    expect(await stored(asha)).toEqual({ end: LATER, confirmed: false, requests: ["APPROVED"] });
    expect(await auditActions(asha)).toEqual(["hr.probation_extended"]);
    // The extension's apply audit carries the request, never a reason.
    const extended = await tenant.auditLog.findFirstOrThrow({ where: { entity: "User", entityId: asha, action: "hr.probation_extended" }, select: { metadata: true } });
    expect(extended.metadata).toEqual({ from: END, to: LATER, requestId: req.id });
    // hr:approve may confirm anyway, with a reason, which is audited.
    await run(() => probation.confirmProbation(hrAdmin(), asha, null, new Date(), { overrideReason: "Reviewer left the company" }));
    expect(await stored(asha)).toEqual({ end: LATER, confirmed: true, requests: ["APPROVED"] });
    const confirmedRow = await tenant.auditLog.findFirstOrThrow({ where: { entity: "User", entityId: asha, action: "hr.probation_confirmed" }, select: { metadata: true } });
    expect(confirmedRow.metadata).toEqual({ note: null, overrideReason: "Reviewer left the company" });
  });

  it("an approval and a confirm at once: never a 500, and never both (gap fix C5: approve-then-confirm is refused for the final review)", async () => {
    for (let i = 0; i < 3; i += 1) {
      const asha = await addAsha(`Approve Free ${i}`);
      const req = await askExtension(asha);
      const [approved, confirmed] = await Promise.all([settled(approve(req)), settled(confirm(asha))]);
      expect(approved.ok && confirmed.ok, `round ${i}`).toBe(false);
      for (const o of [approved, confirmed]) if (!o.ok) expect(o.error, `round ${i}`).toMatchObject({ statusCode: 409 });
      if (!confirmed.ok) expect(confirmed.error.code, `round ${i}`).toMatch(/^(PROBATION_EXTENSION_PENDING|HR_REQUEST_BUSY|PROBATION_FINAL_REVIEW_REQUIRED)$/);
      const s = await stored(asha);
      // Never confirmed with the request still waiting, and the end moves exactly when the request was approved.
      expect(s.confirmed && s.requests.includes("PENDING"), `round ${i}`).toBe(false);
      expect(s.end, `round ${i}`).toBe(s.requests.includes("APPROVED") ? LATER : END);
      expect(s.confirmed, `round ${i}`).toBe(confirmed.ok);
    }
  });

  it("a double 'Request extension' makes one request: the second is 409 HR_REQUEST_PENDING", async () => {
    const asha = await addAsha("Double Ask");
    const ask = () => settled(run(() => requestProbationExtension(hr(), asha, { endDate: LATER, reason: "More time on the payments project" })));
    const both = await Promise.all([ask(), ask()]);
    expect(both.filter((o) => o.ok)).toHaveLength(1);
    for (const o of both) if (!o.ok) expect(o.error).toMatchObject({ statusCode: 409, code: expect.stringMatching(/^(HR_REQUEST_PENDING|HR_REQUEST_BUSY)$/) });
    expect((await stored(asha)).requests).toEqual(["PENDING"]);
  });
});

describe("reviews racing (Review Focus 1)", () => {
  const BODY = { checkpointDays: FINAL, rating: 3, recommendation: "EXTEND" as const, strengths: null, improvements: "Own the release checklist." };
  const submit = (userId: string) => run(() => reviews.submitHrProbationReview(ravi(), userId, BODY));
  const rowsOf = (userId: string) =>
    tenant.hrProbationReview.findMany({ where: { userId, checkpointDays: FINAL }, select: { status: true, reviewerId: true, remindedAt: true } });
  const submittedAudits = async (userId: string) => {
    const rows = await tenant.hrProbationReview.findMany({ where: { userId }, select: { id: true } });
    return tenant.auditLog.count({ where: { action: "hr.probation_review_submitted", entityId: { in: rows.map((r) => r.id) } } });
  };
  /** The worker's claim, exactly as review-reminders.ts writes it. */
  const claimData = (userId: string) => ({ userId, checkpointDays: FINAL, dueOn: atDay(END), final: true, status: "PENDING" as const, remindedAt: new Date() });

  it("the schedule is the one these races assume: the final review (checkpoint 90) is open for Ravi", async () => {
    const asha = await addAsha("Schedule");
    const view = await run(() => reviews.getHrProbationPerson(ravi(), asha));
    expect(view.checkpoints.map((c) => [c.checkpointDays, c.state])).toEqual([
      [30, "missed"],
      [60, "overdue"],
      [FINAL, "open"]
    ]);
    expect(view.can.submit).toBe(true);
  });

  it("two submits of the same review at once: one SUBMITTED row, the loser 409 (HR_PROBATION_REVIEW_EXISTS or HR_REQUEST_BUSY)", async () => {
    const LOSER = /^(HR_PROBATION_REVIEW_EXISTS|HR_REQUEST_BUSY)$/;
    // Staged: the first submit holds its inserted row (uncommitted) while the second passes its checks and queues on the key.
    const asha = await addAsha("Double Submit");
    const hold = holdAudit("hr.probation_review_submitted");
    const first = settled(submit(asha));
    await hold.reached;
    const second = settled(submit(asha));
    await untilLockWaits(1);
    hold.release();
    const outcomes = [await first, await second];
    expect(outcomes[0].ok).toBe(true);
    expect(outcomes[1]).toMatchObject({ ok: false, error: { statusCode: 409, code: expect.stringMatching(LOSER) } });
    expect(await rowsOf(asha)).toEqual([{ status: "SUBMITTED", reviewerId: ids.ravi, remindedAt: null }]);
    expect(await submittedAudits(asha)).toBe(1);

    // And truly at once.
    const other = await addAsha("Double Submit Free");
    const both = await Promise.all([settled(submit(other)), settled(submit(other))]);
    expect(both.filter((o) => o.ok)).toHaveLength(1);
    for (const o of both) if (!o.ok) expect(o.error).toMatchObject({ statusCode: 409, code: expect.stringMatching(LOSER) });
    expect(await rowsOf(other)).toHaveLength(1);
    expect(await submittedAudits(other)).toBe(1);
  });

  it("a submit while the worker's claim is uncommitted: the submit waits on the claim's row and flips it once it commits (one row)", async () => {
    const asha = await addAsha("Claim Held");
    const claim = holdTransaction((tx) => tx.hrProbationReview.create({ data: claimData(asha), select: { id: true } }));
    await claim.held;
    const submitting = settled(submit(asha));
    await untilLockWaits(1);
    claim.release();
    const { id: claimId } = await claim.done;
    const done = await submitting;
    expect(done.ok, JSON.stringify(done)).toBe(true);
    const rows = await tenant.hrProbationReview.findMany({ where: { userId: asha, checkpointDays: FINAL }, select: { id: true, status: true, reviewerId: true, remindedAt: true } });
    // The claim's own row, flipped: its id and its reminder time kept.
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: claimId, status: "SUBMITTED", reviewerId: ids.ravi });
    expect(rows[0].remindedAt).toBeInstanceOf(Date);
    expect(await submittedAudits(asha)).toBe(1);
  });

  it("a claim committed between the submit's conditional update and its insert: the insert is a P2002, and the one retry flips the claim (one row)", async () => {
    // The submit runs on a client that stops it right before its INSERT (its conditional update and its existence check have
    // found nothing); meanwhile the worker's claim commits on another connection. The insert is then a P2002, and the one
    // retry's conditional update flips the PENDING claim.
    const asha = await addAsha("Claim Between");
    const reached = deferred();
    const release = deferred();
    let armed = true;
    const stopping = tenant.$extends({
      query: {
        hrProbationReview: {
          async create({ args, query }) {
            if (armed && (args.data as { status?: string }).status === "SUBMITTED") {
              armed = false;
              reached.resolve();
              await release.promise;
            }
            return query(args);
          }
        }
      }
    }) as unknown as PrismaClient;
    const submitting = settled(runInTenant(stopping, () => reviews.submitHrProbationReview(ravi(), asha, BODY), ORG, "hr-probation-integration"));
    await reached.promise;
    const { id: claimId } = await tenant.hrProbationReview.create({ data: claimData(asha), select: { id: true } });
    release.resolve();
    const done = await submitting;
    expect(done.ok, JSON.stringify(done)).toBe(true);
    expect(armed).toBe(false);
    const rows = await tenant.hrProbationReview.findMany({ where: { userId: asha, checkpointDays: FINAL }, select: { id: true, status: true, reviewerId: true, remindedAt: true } });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: claimId, status: "SUBMITTED", reviewerId: ids.ravi });
    expect(rows[0].remindedAt).toBeInstanceOf(Date);
    expect(await submittedAudits(asha)).toBe(1);
  });

  it("a claim committed between the submit's conditional update and its existence check: no false 409 'already submitted'; the one retry flips the claim (one row)", async () => {
    // The submit runs on a client that stops it right after its conditional update (which matched nothing); meanwhile the worker's
    // claim commits on another connection (READ COMMITTED: no gap lock holds it back). The existence check then sees a PENDING row,
    // not a submitted one, so the transaction is retried once and the retry's conditional update flips the claim.
    const asha = await addAsha("Claim Before Check");
    const reached = deferred();
    const release = deferred();
    let armed = true;
    const stopping = tenant.$extends({
      query: {
        hrProbationReview: {
          async updateMany({ args, query }) {
            const result = await query(args);
            if (armed && result.count === 0) {
              armed = false;
              reached.resolve();
              await release.promise;
            }
            return result;
          }
        }
      }
    }) as unknown as PrismaClient;
    const submitting = settled(runInTenant(stopping, () => reviews.submitHrProbationReview(ravi(), asha, BODY), ORG, "hr-probation-integration"));
    await reached.promise;
    const { id: claimId } = await tenant.hrProbationReview.create({ data: claimData(asha), select: { id: true } });
    release.resolve();
    const done = await submitting;
    expect(done.ok, JSON.stringify(done)).toBe(true);
    expect(armed).toBe(false);
    const rows = await tenant.hrProbationReview.findMany({ where: { userId: asha, checkpointDays: FINAL }, select: { id: true, status: true, reviewerId: true, remindedAt: true } });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: claimId, status: "SUBMITTED", reviewerId: ids.ravi });
    expect(rows[0].remindedAt).toBeInstanceOf(Date);
    expect(await submittedAudits(asha)).toBe(1);
  });

  it("a submit holding its insert while the real worker claims: the claim is a P2002 the worker skips, and nobody is reminded of the written review", async () => {
    const asha = await addAsha("Submit First");
    const hold = holdAudit("hr.probation_review_submitted");
    const submitting = settled(submit(asha));
    await hold.reached;
    sent.notices.length = 0;
    const reminding = settled(run(() => runHrProbationReviewReminders()));
    await untilLockWaits(1);
    hold.release();
    expect((await submitting).ok).toBe(true);
    const worker = await reminding;
    expect(worker.ok, JSON.stringify(worker)).toBe(true);
    expect(await rowsOf(asha)).toEqual([{ status: "SUBMITTED", reviewerId: ids.ravi, remindedAt: null }]);
    // Her final review was never announced (her overdue 60-day one may be: that is another checkpoint).
    const due = (name: string) => sent.notices.filter((n) => n.title.startsWith(name) && n.title.endsWith(" is due"));
    expect(due("Asha Submit First Test's final review")).toEqual([]);
    // A second run sends nothing about her at all: each due review is claimed once, ever.
    sent.notices.length = 0;
    await run(() => runHrProbationReviewReminders());
    expect(due("Asha Submit First Test")).toEqual([]);
  });
});

describe("the user PATCH and an approval (D9, D13)", () => {
  function patchApp() {
    const a = express();
    a.use(express.json());
    a.use((_req, _res, next) => tenantContext.run({ orgId: ORG, orgSlug: "hr-probation-integration", client: tenant }, next));
    a.use("/api/users", userRouter);
    a.use(errorHandler);
    return a;
  }

  it("a user PATCH moving probationEndDate while an extension is approved: no deadlock; the PATCH is refused with HR_FIELD_NEEDS_REQUEST", async () => {
    const asha = await addAsha("Patch Refused");
    const req = await askExtension(asha);
    const hold = holdDecision(req.id);
    const approving = settled(approve(req));
    await hold.reached;
    const patching = request(patchApp()).patch(`/api/users/${asha}`).send({ probationEndDate: dayFromNow(60) });
    const patched = patching.then((r) => r);
    await untilLockWaits(1);
    hold.release();
    expect(await approving).toMatchObject({ ok: true, value: { status: "APPROVED" } });
    const res = await patched;
    expect(res.status).toBe(409);
    expect(res.body.code).toBe("HR_FIELD_NEEDS_REQUEST");
    expect(JSON.stringify(res.body)).not.toContain(dayFromNow(60));
    expect(await stored(asha)).toEqual({ end: LATER, confirmed: false, requests: ["APPROVED"] });
  });

  it("the PATCH compares under its lock: re-sending the end the approval wrote while it waited saves", async () => {
    const asha = await addAsha("Patch Same");
    const req = await askExtension(asha);
    const hold = holdDecision(req.id);
    const approving = settled(approve(req));
    await hold.reached;
    const patched = request(patchApp()).patch(`/api/users/${asha}`).send({ probationEndDate: LATER }).then((r) => r);
    await untilLockWaits(1);
    hold.release();
    expect((await approving).ok).toBe(true);
    const res = await patched;
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(await stored(asha)).toEqual({ end: LATER, confirmed: false, requests: ["APPROVED"] });
  });
});

describe("the Ask AI exclusion as real SQL (D14)", () => {
  it("drops hr.probation_* rows, HrProbationReview rows and the engine's PROBATION_EXTEND / PROBATION_TERMINATE request rows, and keeps the rest", async () => {
    const rows = {
      confirmed: { action: "hr.probation_confirmed", entity: "User", metadata: { note: "MARKER" } },
      submitted: { action: "hr.probation_review_submitted", entity: "HrProbationReview", metadata: { checkpointDays: 90 } },
      oddReview: { action: "hr.other", entity: "HrProbationReview", metadata: null },
      extendRequest: { action: "hr.change_requested", entity: "HrChangeRequest", metadata: { kind: "PROBATION_EXTEND", field: "probationEndDate" } },
      terminateRequest: { action: "hr.change_approved", entity: "HrChangeRequest", metadata: { kind: "PROBATION_TERMINATE" } },
      profileRequest: { action: "hr.change_requested", entity: "HrChangeRequest", metadata: { kind: "PROFILE_SENSITIVE", field: "pan" } },
      kindOnUser: { action: "user.updated", entity: "User", metadata: { kind: "PROBATION_EXTEND" } },
      plain: { action: "user.updated", entity: "User", metadata: null }
    } as const;
    const label = new Map<string, string>();
    for (const [name, row] of Object.entries(rows)) {
      const entityId = randomUUID();
      syntheticAuditIds.push(entityId);
      label.set(entityId, name);
      await tenant.auditLog.create({ data: { action: row.action, entity: row.entity, entityId, metadata: row.metadata ?? Prisma.JsonNull } });
    }
    const kept = (await tenant.auditLog.findMany({ where: { AND: [{ entityId: { in: [...label.keys()] } }, askAiAuditExclusion()] }, select: { entityId: true } }))
      .map((a) => label.get(a.entityId ?? ""))
      .sort();
    // Plan 8 D8: every hr.* row is out, the PROFILE_SENSITIVE request row included; non-hr rows stay.
    expect(kept).toEqual(["kindOnUser", "plain"]);
  });
});

describe("the Audit log page's own-probation rule as real SQL (D4, final review fix 2)", () => {
  it("hides from an hr:view subject the probation rows about them, shows them to another hr:view holder, and keeps the rest (NULL paths included)", async () => {
    const me = randomUUID();
    const other = randomUUID();
    syntheticAuditIds.push(me, other);
    const rows = {
      myConfirmed: { action: "hr.probation_confirmed", entity: "User", entityId: me, metadata: { note: "MARKER" } },
      myFrozen: { action: "hr.probation_end_frozen", entity: "User", entityId: me, metadata: null },
      myReview: { action: "hr.probation_review_submitted", entity: "HrProbationReview", metadata: { checkpointDays: 90, subjectUserId: me } },
      myExtendRequest: { action: "hr.change_requested", entity: "HrChangeRequest", metadata: { kind: "PROBATION_EXTEND", subjectUserId: me } },
      myTerminateDecision: { action: "hr.change_approved", entity: "HrChangeRequest", metadata: { kind: "PROBATION_TERMINATE", subjectUserId: me } },
      myProfileRequest: { action: "hr.change_requested", entity: "HrChangeRequest", metadata: { kind: "PROFILE_SENSITIVE", subjectUserId: me } },
      myUserUpdate: { action: "user.updated", entity: "User", entityId: me, metadata: null },
      otherConfirmed: { action: "hr.probation_confirmed", entity: "User", entityId: other, metadata: null },
      otherReview: { action: "hr.probation_review_submitted", entity: "HrProbationReview", metadata: { subjectUserId: other } },
      otherExtendRequest: { action: "hr.change_requested", entity: "HrChangeRequest", metadata: { kind: "PROBATION_EXTEND", subjectUserId: other } },
      plain: { action: "user.updated", entity: "User", metadata: null }
    } as const;
    const label = new Map<string, string>();
    for (const [name, row] of Object.entries(rows)) {
      const entityId = "entityId" in row ? row.entityId : randomUUID();
      if (!("entityId" in row)) syntheticAuditIds.push(entityId);
      const created = await tenant.auditLog.create({ data: { action: row.action, entity: row.entity, entityId, metadata: row.metadata ?? Prisma.JsonNull } });
      label.set(created.id, name);
    }
    const full = ["audit:view", "hr:view", "hr:approve", "hr:documents:sensitive"];
    const keptFor = async (callerId: string) =>
      (await tenant.auditLog.findMany({ where: { AND: [{ id: { in: [...label.keys()] } }, hrAuditWhere(full, callerId)] }, select: { id: true } }))
        .map((a) => label.get(a.id))
        .sort();
    expect(await keptFor(me)).toEqual(["myProfileRequest", "myUserUpdate", "otherConfirmed", "otherExtendRequest", "otherReview", "plain"]);
    expect(await keptFor(other)).toEqual(
      ["myConfirmed", "myExtendRequest", "myFrozen", "myProfileRequest", "myReview", "myTerminateDecision", "myUserUpdate", "plain"].sort()
    );
  });
});
