/**
 * Offboarding and record retention (plan 6 Tasks 1-6) against REAL MySQL/MariaDB: the throwaway `<db>_test` tenant database that
 * tests/setup/global-setup.integration.ts drops, creates, migrates and seeds for every run, never a dev tenant's data. Invented
 * people only.
 *
 * What only a real database can prove (Review Focus 1, 2 and 4; D14's lock order):
 *   - the phase 6 migrations are rerunnable: run again, both tables, the two appended kinds, the new columns, the STANDARD_EXIT
 *     seed and the two retention indexes are each there once;
 *   - one exit per person: a resignation racing an EXIT_INITIATE approval, two HR accepts, an accept racing a withdraw, and a
 *     PROBATION_TERMINATE approval racing a confirm each leave exactly one outcome, and the loser is a 409, never a 500;
 *   - the deactivation worker racing an LWD_CHANGE approval, both ways: the committed day decides, one deactivation, no
 *     deadlock; two runs at once complete the exit once;
 *   - a RETENTION_ERASE approval racing a reactivation: a reactivation committed first refuses the erase (an ACTIVE person is
 *     never erased); the erase committed first refuses the queued PATCH and a bulk ACTIVATE (D20: 409 HR_PERSON_ERASED);
 *   - the candidate erase racing a pre-joiner edit, both ways: the pre-joiner row is locked first on both sides, no deadlock;
 *     an edit queued behind the erase is refused (D20: an erased candidate is read-only);
 *   - the Ask AI exclusion and the Audit log page's own-exit rule as real SQL (the metadata.kind JSON path, the entity ids).
 *
 * Mocked: the control plane (People (HR) core, onboarding and offboarding on; the hrPoliciesEnabled capability), every notice
 * and mail (the dev box sends REAL email), and the seat calls. GlobalAttendanceSettings is the test database's own row
 * (probation switched on here and restored after).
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

const ON = { core: true, documents: false, onboarding: true, offboarding: true, payroll: false };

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
/** Every notice is recorded or dropped, never sent. */
vi.mock("../../src/services/hr-offboarding/exit-notices.js", () => ({ noticeHrExit: vi.fn(async () => undefined) }));
vi.mock("../../src/services/hr-probation/probation-notices.js", () => ({
  noticeProbationConfirmed: vi.fn(async () => undefined),
  noticeProbationExtended: vi.fn(async () => undefined)
}));
vi.mock("../../src/services/hr-change/notices.js", () => ({
  noticeChangeRequested: vi.fn(async () => undefined),
  noticeChangeDecided: vi.fn(async () => undefined),
  noticeSubject: vi.fn(async () => undefined)
}));
vi.mock("../../src/services/hr-checklists/checklist-notices.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/services/hr-checklists/checklist-notices.js")>()),
  noticeHrChecklistAssigned: vi.fn(async () => undefined)
}));
vi.mock("../../src/services/notify.service.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/services/notify.service.js")>()),
  dispatchNotification: vi.fn(async () => undefined),
  dispatchInAppToMany: vi.fn(async () => undefined),
  dispatchTransactional: vi.fn(async () => ({ ok: true, status: "SENT", emailLogId: "integration-log" }))
}));
/** The dev box sends REAL email: nothing here may reach a mailer. */
vi.mock("../../src/services/mail.service.js", () => ({ sendMail: vi.fn(async () => ({ ok: true, status: "SENT" })) }));

/** Test seam for the staged races: when armed, the next audit insert of the armed action (made INSIDE its transaction, after its
 *  writes) waits until released. */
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
// Registers every handler at load, as the app does (EXIT_INITIATE, LWD_CHANGE, PROBATION_TERMINATE, RETENTION_ERASE, ...).
await import("../../src/services/hr-change/handlers/index.js");
const engine = await import("../../src/services/hr-change/hr-change.service.js");
const exits = await import("../../src/services/hr-offboarding/exit.service.js");
const { requestExitInitiate, requestLastDayChange } = await import("../../src/services/hr-offboarding/exit-handlers.js");
const { hrExitOpenKey } = await import("../../src/services/hr-offboarding/exit-access.js");
const { runHrExitDeactivation } = await import("../../src/services/hr-offboarding/exit-deactivation.js");
const { requestProbationTermination } = await import("../../src/services/hr-probation/probation-terminate.handler.js");
const probation = await import("../../src/services/probation.service.js");
const { previewHrRetentionCase } = await import("../../src/services/hr-retention/retention-preview.js");
const { requestHrRetentionErase } = await import("../../src/services/hr-retention/retention-erase.handler.js");
const { eraseHrPreJoinerNow } = await import("../../src/services/hr-retention/pre-joiner-erase.js");
const { hrRetentionOpenKey } = await import("../../src/services/hr-retention/retention-cases.js");
const { updateHrPreJoiner } = await import("../../src/services/hr-pre-joiners/pre-joiner.service.js");
const { askAiAuditExclusion, hrAuditWhere } = await import("../../src/utils/hr-audit-visibility.js");
const { userRouter } = await import("../../src/controllers/user.controller.js");

const MIGRATIONS = ["20261215160000_hrms_offboarding", "20261215170000_hrms_retention_indexes"].map((name) =>
  path.resolve(path.dirname(fileURLToPath(import.meta.url)), `../../prisma/migrations/${name}/migration.sql`)
);
const STANDARD_EXIT_ID = "5b7e2c94-1d3a-4f6b-8e0c-7a9d2f4b6c31";
const ORG = randomUUID();
const RUN = Date.now().toString(36);

let tenant: PrismaClient;
const ids = { hr: "", hrAdmin: "", hrAdmin2: "", boss: "" };
const subjects: string[] = [];
const preJoiners: string[] = [];
const syntheticAuditIds: string[] = [];
let savedSettings: { probationEnabled: boolean; probationMonths: number } | null = null;
let settingsCreated = false;

const run = <T>(fn: () => Promise<T>) => runInTenant(tenant, fn, ORG, "hr-offboarding-integration");
const HR_PERMS = ["hr:view", "hr:manage", "hr:payroll", "hr:documents:sensitive"];
const HR_ADMIN_PERMS = ["hr:view", "hr:manage", "hr:approve", "hr:sensitive:view", "hr:documents:sensitive", "hr:config", "hr:payroll"];
const hr = () => ({ id: ids.hr, role: "HR", permissions: HR_PERMS, ip: "127.0.0.1" });
const hrAdmin = () => ({ id: ids.hrAdmin, role: "HR_ADMIN", permissions: HR_ADMIN_PERMS, ip: "127.0.0.1" });
const hrAdmin2 = () => ({ id: ids.hrAdmin2, role: "HR_ADMIN", permissions: HR_ADMIN_PERMS, ip: "127.0.0.1" });
const self = (userId: string) => ({ id: userId, role: "EMPLOYEE", permissions: [] as string[], ip: "127.0.0.1" });

/** Today (UTC) plus `days`, as a day key. Every date keeps a margin of days from any window edge. */
const dayFromNow = (days: number) => {
  const d = new Date();
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + days)).toISOString().slice(0, 10);
};
const atDay = (day: string) => new Date(`${day}T00:00:00.000Z`);
const dayOf = (d: Date | null | undefined) => d?.toISOString().slice(0, 10) ?? null;
/** The deactivation worker's "now": ten days ahead, so an exit whose last day is three days ahead is due, and nothing later. */
const WORKER_NOW = atDay(dayFromNow(10));

async function addUser(key: keyof typeof ids, roleName: string) {
  const role = await tenant.role.findUniqueOrThrow({ where: { name: roleName as never }, select: { id: true } });
  const user = await tenant.user.create({
    data: { name: `Offboarding ${key} Test`, email: `hr-offboarding-${key}-${RUN}@integration.test`, passwordHash: "not-a-real-hash", status: "ACTIVE", roleId: role.id },
    select: { id: true }
  });
  ids[key] = user.id;
}

/** An employee with no manager (so HR accepts without a manager's step). */
async function addPerson(label: string, data: Partial<Prisma.UserUncheckedCreateInput> = {}) {
  const role = await tenant.role.findUniqueOrThrow({ where: { name: "EMPLOYEE" as never }, select: { id: true } });
  const user = await tenant.user.create({
    data: {
      name: `Asha ${label} Test`,
      email: `hr-offboarding-asha-${subjects.length}-${RUN}@integration.test`,
      passwordHash: "not-a-real-hash",
      status: "ACTIVE",
      roleId: role.id,
      ...data
    },
    select: { id: true }
  });
  subjects.push(user.id);
  return user.id;
}

/** An ACCEPTED exit written directly (the worker races do not depend on how it was accepted), last day `day`. */
async function addAcceptedExit(userId: string, day: string) {
  await tenant.user.update({ where: { id: userId }, data: { lastWorkingDate: atDay(day) } });
  const exit = await tenant.hrExit.create({
    data: {
      userId,
      type: "TERMINATION",
      status: "ACCEPTED",
      openKey: hrExitOpenKey(userId),
      submittedOn: atDay(dayFromNow(-20)),
      submittedById: ids.hr,
      proposedLastDay: atDay(day),
      lastWorkingDate: atDay(day),
      acceptedAt: new Date(),
      acceptedById: ids.hrAdmin
    },
    select: { id: true }
  });
  return exit.id;
}

async function payloadHashOf(requestId: string) {
  return (await tenant.hrChangeRequest.findUniqueOrThrow({ where: { id: requestId }, select: { payloadHash: true } })).payloadHash;
}
async function approveAs(checker: ReturnType<typeof hrAdmin>, requestId: string) {
  const payloadHash = await payloadHashOf(requestId);
  return run(() => engine.approveHrChangeRequest(checker, requestId, { payloadHash }));
}

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => (resolve = r));
  return { promise, resolve };
}

/** Holds the next decision on `requestId` INSIDE its transaction (after its row locks) until `release` is called. */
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

/** A transaction that holds its locks until released. */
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

/** Waits until at least `n` transactions ON THIS TEST DATABASE are blocked on a row lock. A race is staged by the database's own
 *  state, never by timing. */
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
    (error: unknown) => ({ ok: false as const, error: error as { statusCode?: number; code?: string; message?: string } })
  );
/** A refusal, never a crash: a 4xx with a code. */
const expectRefused = (r: Awaited<ReturnType<typeof settled>>, code: RegExp) => {
  expect(r.ok, JSON.stringify(r)).toBe(false);
  if (r.ok) return;
  expect(r.error.statusCode, JSON.stringify(r.error)).toBe(409);
  expect(r.error.code ?? "", JSON.stringify(r.error)).toMatch(code);
};

const exitsOf = (userId: string) =>
  tenant.hrExit.findMany({ where: { userId }, select: { id: true, status: true, type: true, lastWorkingDate: true }, orderBy: { createdAt: "asc" } });
const statusOf = async (userId: string) => (await tenant.user.findUniqueOrThrow({ where: { id: userId }, select: { status: true } })).status;
const completedRows = (exitId: string) => tenant.auditLog.count({ where: { action: "hr.exit_completed", entity: "HrExit", entityId: exitId } });

function patchApp() {
  const a = express();
  a.use(express.json());
  a.use((_req, _res, next) => tenantContext.run({ orgId: ORG, orgSlug: "hr-offboarding-integration", client: tenant }, next));
  a.use("/api/users", userRouter);
  a.use(errorHandler);
  return a;
}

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
  await addUser("hrAdmin2", "HR_ADMIN");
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
});

afterAll(async () => {
  engine.setHrDecisionPauseForTests(null);
  if (tenant) {
    // Let the post-commit background work (notices, checklists) settle before the rows go.
    await new Promise((r) => setTimeout(r, 500));
    const people = [...Object.values(ids).filter(Boolean), ...subjects];
    const exitRows = await tenant.hrExit.findMany({ where: { userId: { in: subjects } }, select: { id: true } });
    const cases = await tenant.hrRetentionCase.findMany({ where: { OR: [{ subjectUserId: { in: subjects } }, { preJoinerId: { in: preJoiners } }] }, select: { id: true } });
    const requests = await tenant.hrChangeRequest.findMany({ where: { subjectUserId: { in: subjects } }, select: { id: true } });
    const runs = await tenant.hrChecklistRun.findMany({ where: { OR: [{ subjectUserId: { in: subjects } }, { preJoinerId: { in: preJoiners } }] }, select: { id: true } });
    const entityIds = [...people, ...preJoiners, ...syntheticAuditIds, ...exitRows.map((e) => e.id), ...cases.map((c) => c.id), ...requests.map((r) => r.id), ...runs.map((r) => r.id)];
    await tenant.auditLog.deleteMany({ where: { entityId: { in: entityIds } } });
    await tenant.auditLog.deleteMany({ where: { actorId: { in: people } } });
    await tenant.hrChecklistTask.deleteMany({ where: { runId: { in: runs.map((r) => r.id) } } });
    await tenant.hrChecklistRun.deleteMany({ where: { id: { in: runs.map((r) => r.id) } } });
    await tenant.hrRetentionCase.deleteMany({ where: { id: { in: cases.map((c) => c.id) } } });
    await tenant.hrExit.deleteMany({ where: { id: { in: exitRows.map((e) => e.id) } } });
    await tenant.hrChangeRequest.deleteMany({ where: { id: { in: requests.map((r) => r.id) } } });
    await tenant.hrPreJoiner.deleteMany({ where: { id: { in: preJoiners } } });
    await tenant.user.deleteMany({ where: { id: { in: subjects } } });
    await tenant.user.deleteMany({ where: { id: { in: Object.values(ids).filter(Boolean) } } });
    if (settingsCreated) await tenant.globalAttendanceSettings.deleteMany({ where: { id: "global" } });
    else if (savedSettings) await tenant.globalAttendanceSettings.update({ where: { id: "global" }, data: savedSettings });
    await tenant.$disconnect();
  }
});

describe("the phase 6 migrations on real MySQL", () => {
  it("the migration runs twice: both tables once, the two kinds appended once, the columns once, STANDARD_EXIT once", async () => {
    // global-setup ran both once (prisma migrate deploy); run the same files again, whole, as a rerun would. Twice.
    const conn = await mariadb.createConnection({ ...mysqlConnectionConfig(process.env.DATABASE_URL ?? ""), multipleStatements: true });
    try {
      for (let pass = 0; pass < 2; pass += 1) {
        for (const file of MIGRATIONS) await conn.query(fs.readFileSync(file, "utf8"));
      }
      const count = async (query: string, params: unknown[]) => Number(((await conn.query(query, params)) as Array<{ n: bigint | number }>)[0].n);
      for (const table of ["HrExit", "HrRetentionCase"]) {
        expect(await count("SELECT COUNT(*) AS n FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?", [table]), table).toBe(1);
      }
      const kind = (await conn.query(
        "SELECT COLUMN_TYPE AS t FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrChangeRequest' AND COLUMN_NAME = 'kind'"
      )) as Array<{ t: string }>;
      for (const value of ["EXIT_INITIATE", "RETENTION_ERASE"]) expect(kind[0].t.split(`'${value}'`).length - 1, value).toBe(1);
      for (const [table, column] of [
        ["HrChangeRequest", "erasedAt"],
        ["HrPreJoiner", "erasedAt"],
        ["HrmsSettings", "hrRecordRetentionYears"]
      ]) {
        expect(
          await count("SELECT COUNT(*) AS n FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?", [table, column]),
          `${table}.${column}`
        ).toBe(1);
      }
      expect(await count("SELECT COUNT(*) AS n FROM `HrChecklistTemplate` WHERE code = ?", ["STANDARD_EXIT"])).toBe(1);
      expect(await count("SELECT COUNT(*) AS n FROM `HrChecklistTemplateTask` WHERE templateId = ?", [STANDARD_EXIT_ID])).toBe(10); // phase 5 added the equipment
      const indexes = (await conn.query(
        "SELECT DISTINCT INDEX_NAME AS i FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrRetentionCase' ORDER BY INDEX_NAME"
      )) as Array<{ i: string }>;
      expect(indexes.map((r) => r.i)).toEqual(
        ["HrRetentionCase_openKey_key", "HrRetentionCase_preJoinerId_idx", "HrRetentionCase_status_nextDueOn_idx", "HrRetentionCase_subjectUserId_idx", "PRIMARY"].sort()
      );
      // No foreign keys (1b D6).
      for (const table of ["HrExit", "HrRetentionCase"]) {
        expect(
          await count("SELECT COUNT(*) AS n FROM information_schema.TABLE_CONSTRAINTS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND CONSTRAINT_TYPE = 'FOREIGN KEY'", [table]),
          table
        ).toBe(0);
      }
    } finally {
      await conn.end();
    }
  });
});

describe("one exit per person (Review Focus 1)", () => {
  it("a resignation and an EXIT_INITIATE approval for Asha at once: exactly one exit (Review Focus 1)", async () => {
    const asha = await addPerson("Initiate");
    const req = await run(() =>
      requestExitInitiate(hr(), asha, { type: "END_OF_CONTRACT", lastWorkingDate: dayFromNow(60), rehireEligible: null, reason: "Contract ends" })
    );
    // Staged: the approval holds her User row; the resignation queues on it, then meets the exit the approval made.
    const hold = holdDecision(req.id);
    const approving = settled(approveAs(hrAdmin(), req.id));
    await hold.reached;
    const resigning = settled(run(() => exits.submitResignation(self(asha), { proposedLastDay: dayFromNow(60) })));
    await untilLockWaits(1);
    hold.release();
    expect((await approving).ok, JSON.stringify(await approving)).toBe(true);
    expectRefused(await resigning, /^(HR_EXIT_OPEN|HR_REQUEST_BUSY)$/);
    const rows = await exitsOf(asha);
    expect(rows.map((r) => [r.type, r.status])).toEqual([["END_OF_CONTRACT", "ACCEPTED"]]);
  });

  it("two HR accepts at once: one ACCEPTED; accept vs withdraw: one wins; never a 500", async () => {
    // Two accepts.
    const asha = await addPerson("Two Accepts");
    const mine = await run(() => exits.submitResignation(self(asha), { proposedLastDay: dayFromNow(60) }));
    const accept = { lastWorkingDate: dayFromNow(60), withoutManager: false, rehireEligible: null };
    let gate = holdTransaction((tx) => tx.$queryRaw`SELECT id FROM \`User\` WHERE id = ${asha} FOR UPDATE`);
    await gate.held;
    const first = settled(run(() => exits.acceptExit(hr(), mine.id, accept)));
    const second = settled(run(() => exits.acceptExit(hrAdmin(), mine.id, accept)));
    await untilLockWaits(2);
    gate.release();
    await gate.done;
    const results = [await first, await second];
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expectRefused(results.find((r) => !r.ok)!, /^(HR_EXIT_DECIDED|HR_REQUEST_BUSY)$/);
    expect((await exitsOf(asha)).map((r) => r.status)).toEqual(["ACCEPTED"]);

    // Accept vs withdraw.
    const ravi = await addPerson("Accept Withdraw");
    const his = await run(() => exits.submitResignation(self(ravi), { proposedLastDay: dayFromNow(60) }));
    gate = holdTransaction((tx) => tx.$queryRaw`SELECT id FROM \`User\` WHERE id = ${ravi} FOR UPDATE`);
    await gate.held;
    const accepting = settled(run(() => exits.acceptExit(hr(), his.id, accept)));
    const withdrawing = settled(run(() => exits.withdrawMyResignation(self(ravi))));
    await untilLockWaits(2);
    gate.release();
    await gate.done;
    const both = [await accepting, await withdrawing];
    expect(both.filter((r) => r.ok)).toHaveLength(1);
    expectRefused(both.find((r) => !r.ok)!, /^(HR_EXIT_DECIDED|HR_EXIT_NONE|HR_EXIT_NOT_FOUND|HR_REQUEST_BUSY)$/);
    const status = (await exitsOf(ravi)).map((r) => r.status);
    expect(status).toEqual([both[0].ok ? "ACCEPTED" : "WITHDRAWN"]);
  });

  it("a PROBATION_TERMINATE approval and a confirm at once: one outcome", async () => {
    const onProbation = { joinDate: atDay(dayFromNow(-85)), probationEndDate: atDay(dayFromNow(5)) };
    // The approval holds her row; the confirm queues, then meets the exit (or the decision) and is refused.
    const asha = await addPerson("Terminate", onProbation);
    const req = await run(() => requestProbationTermination(hr(), asha, { lastWorkingDate: dayFromNow(20), rehireEligible: null, reason: "Did not meet the bar" }));
    const hold = holdDecision(req.id);
    const approving = settled(approveAs(hrAdmin(), req.id));
    await hold.reached;
    const confirming = settled(run(() => probation.confirmProbation(hrAdmin2(), asha, null)));
    await untilLockWaits(1);
    hold.release();
    expect((await approving).ok, JSON.stringify(await approving)).toBe(true);
    expectRefused(await confirming, /^(HR_EXIT_OPEN|PROBATION_DECISION_PENDING|HR_REQUEST_BUSY)$/);
    const after = await tenant.user.findUniqueOrThrow({ where: { id: asha }, select: { probationConfirmedAt: true } });
    expect(after.probationConfirmedAt).toBeNull();
    expect((await exitsOf(asha)).map((r) => [r.type, r.status])).toEqual([["PROBATION_TERMINATION", "ACCEPTED"]]);

    // The other way: a confirm holding her row while the termination is asked for: the request is refused, she is confirmed.
    const ravi = await addPerson("Confirm First", onProbation);
    const confirmHold = holdAudit("hr.probation_confirmed");
    const confirmingFirst = settled(run(() => probation.confirmProbation(hrAdmin2(), ravi, null)));
    await confirmHold.reached;
    const asking = settled(run(() => requestProbationTermination(hr(), ravi, { lastWorkingDate: dayFromNow(20), rehireEligible: null, reason: "Did not meet the bar" })));
    await untilLockWaits(1);
    confirmHold.release();
    expect((await confirmingFirst).ok, JSON.stringify(await confirmingFirst)).toBe(true);
    expectRefused(await asking, /^(PROBATION_ALREADY_CONFIRMED|HR_REQUEST_BUSY)$/);
    expect(await exitsOf(ravi)).toEqual([]);
    expect(await tenant.hrChangeRequest.count({ where: { subjectUserId: ravi } })).toBe(0);
  });
});

describe("deactivation (Review Focus 2)", () => {
  it("the deactivation worker racing an LWD_CHANGE approval: no deadlock; the committed day decides; one deactivation (Review Focus 2)", async () => {
    // The approval first: it moves the day past the worker's today, so the worker (queued on her row) completes nothing.
    const asha = await addPerson("Later Day");
    const exitId = await addAcceptedExit(asha, dayFromNow(3));
    const req = await run(() => requestLastDayChange(hr(), exitId, { lastWorkingDate: dayFromNow(30), reason: "Handover takes longer" }));
    const hold = holdDecision(req.id);
    const approving = settled(approveAs(hrAdmin(), req.id));
    await hold.reached;
    const working = run(() => runHrExitDeactivation(WORKER_NOW));
    await untilLockWaits(1);
    hold.release();
    expect((await approving).ok, JSON.stringify(await approving)).toBe(true);
    const counts = await working;
    expect(counts.completed).toBe(0);
    expect(await statusOf(asha)).toBe("ACTIVE");
    expect((await exitsOf(asha)).map((r) => [r.status, dayOf(r.lastWorkingDate)])).toEqual([["ACCEPTED", dayFromNow(30)]]);
    expect(await completedRows(exitId)).toBe(0);

    // The worker first: it completes the exit; the approval (queued on her row) then finds it decided and is refused.
    const ravi = await addPerson("Worker First");
    const hisExit = await addAcceptedExit(ravi, dayFromNow(3));
    const hisReq = await run(() => requestLastDayChange(hr(), hisExit, { lastWorkingDate: dayFromNow(30), reason: "Handover takes longer" }));
    const workerHold = holdAudit("hr.exit_completed");
    const workerFirst = run(() => runHrExitDeactivation(WORKER_NOW));
    await workerHold.reached;
    const approvingLate = settled(approveAs(hrAdmin(), hisReq.id));
    await untilLockWaits(1);
    workerHold.release();
    expect((await workerFirst).completed).toBe(1);
    // Refused, never a 500: the engine's subject check meets a deactivated person (404 HR_PERSON_NOT_FOUND), or the exit's
    // own check a COMPLETED exit (409 HR_EXIT_DECIDED); either way the whole approval rolls back.
    const late = await approvingLate;
    expect(late.ok).toBe(false);
    if (!late.ok) expect(`${late.error.statusCode} ${late.error.code}`).toMatch(/^(404 HR_PERSON_NOT_FOUND|409 HR_EXIT_DECIDED|409 HR_REQUEST_BUSY)$/);
    expect((await tenant.hrChangeRequest.findUniqueOrThrow({ where: { id: hisReq.id }, select: { status: true } })).status).toBe("PENDING");
    expect(await statusOf(ravi)).toBe("INACTIVE");
    expect((await exitsOf(ravi)).map((r) => [r.status, dayOf(r.lastWorkingDate)])).toEqual([["COMPLETED", dayFromNow(3)]]);
    expect(await completedRows(hisExit)).toBe(1);
  });

  it("two deactivation runs at once: one deactivation, one hr.exit_completed", async () => {
    const asha = await addPerson("Two Runs");
    const exitId = await addAcceptedExit(asha, dayFromNow(3));
    const hold = holdAudit("hr.exit_completed");
    const first = run(() => runHrExitDeactivation(WORKER_NOW));
    await hold.reached;
    // The second run read the exit as ACCEPTED (the first has not committed) and queues on her row.
    const second = run(() => runHrExitDeactivation(WORKER_NOW));
    await untilLockWaits(1);
    hold.release();
    const counts = [await first, await second];
    expect(counts.map((c) => c.completed).sort()).toEqual([0, 1]);
    expect(await statusOf(asha)).toBe("INACTIVE");
    expect((await exitsOf(asha)).map((r) => r.status)).toEqual(["COMPLETED"]);
    expect(await completedRows(exitId)).toBe(1);
    expect(await tenant.auditLog.count({ where: { action: "user.deactivated", entity: "User", entityId: asha } })).toBe(1);
  });
});

describe("the retention erase (Review Focus 4)", () => {
  /** A former employee who left twenty years ago (well past the 8-year default), with a date of birth to erase, and her case. */
  async function formerEmployee(label: string) {
    const left = dayFromNow(-20 * 366);
    const userId = await addPerson(label, { status: "INACTIVE", lastWorkingDate: atDay(left), dateOfBirth: atDay("1960-04-12") });
    const created = await tenant.hrRetentionCase.create({
      data: { subjectKind: "USER", subjectUserId: userId, openKey: hrRetentionOpenKey({ kind: "USER", userId }), status: "OPEN", exitDay: atDay(left), nextDueOn: atDay(left) },
      select: { id: true }
    });
    const preview = await run(() => previewHrRetentionCase(hrAdmin(), created.id));
    expect(preview.blockers).toEqual([]);
    const req = await run(() => requestHrRetentionErase(hrAdmin(), created.id, { previewHash: preview.previewHash, reason: "Past the retention period" }));
    return { userId, caseId: created.id, requestId: req.id };
  }
  const erased = async (userId: string) => (await tenant.user.findUniqueOrThrow({ where: { id: userId }, select: { dateOfBirth: true } })).dateOfBirth === null;

  it("a RETENTION_ERASE approval racing a PATCH that reactivates the user: never both; an ACTIVE person is never erased (Review Focus 4)", async () => {
    // The reactivation first: it holds her row and commits ACTIVE; the approval, queued on it, re-plans and is refused.
    const asha = await formerEmployee("Reactivated");
    const gate = holdTransaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM \`User\` WHERE id = ${asha.userId} FOR UPDATE`;
      await tx.user.update({ where: { id: asha.userId }, data: { status: "ACTIVE" } });
    });
    await gate.held;
    const approving = settled(approveAs(hrAdmin2(), asha.requestId));
    await untilLockWaits(1);
    gate.release();
    await gate.done;
    expectRefused(await approving, /^(HR_RETENTION_BLOCKED|HR_REQUEST_BUSY)$/);
    expect(await statusOf(asha.userId)).toBe("ACTIVE");
    expect(await erased(asha.userId)).toBe(false);
    expect((await tenant.hrChangeRequest.findUniqueOrThrow({ where: { id: asha.requestId }, select: { status: true } })).status).toBe("PENDING");

    // The erase first: it holds her row while the real PATCH queues; the erase commits on an INACTIVE person, then the PATCH runs.
    const ravi = await formerEmployee("Erased First");
    const hold = holdDecision(ravi.requestId);
    const approvingFirst = settled(approveAs(hrAdmin2(), ravi.requestId));
    await hold.reached;
    const patched = request(patchApp()).patch(`/api/users/${ravi.userId}`).send({ status: "ACTIVE" }).then((r) => r);
    await untilLockWaits(1);
    hold.release();
    expect((await approvingFirst).ok, JSON.stringify(await approvingFirst)).toBe(true);
    // D20: the PATCH, queued on her row, then meets the erase and is refused; she stays INACTIVE.
    const res = await patched;
    expect(res.status, JSON.stringify(res.body)).toBe(409);
    expect(res.body.code).toBe("HR_PERSON_ERASED");
    expect(await statusOf(ravi.userId)).toBe("INACTIVE");
    expect(await erased(ravi.userId)).toBe(true);
    // Every other way back is refused too: the bulk ACTIVATE skips her, and an import never changes an existing status.
    const bulk = await request(patchApp()).post("/api/users/bulk-action").send({ action: "ACTIVATE", userIds: [ravi.userId] });
    expect(bulk.body.applied, JSON.stringify(bulk.body)).toBe(0);
    expect(await statusOf(ravi.userId)).toBe("INACTIVE");
    expect(await tenant.auditLog.count({ where: { action: "hr.retention_erased", entityId: ravi.caseId } })).toBe(1);
  });

  it("a candidate erase racing a pre-joiner edit: no deadlock (pre-joiner row first)", async () => {
    /** A candidate whose planned join date was three years ago: past the pre-joiner retention period. */
    async function candidate(label: string) {
      const planned = dayFromNow(-3 * 366);
      const pj = await tenant.hrPreJoiner.create({
        data: { name: `Kiran ${label} Test`, personalEmail: `kiran-${preJoiners.length}-${RUN}@integration.test`, plannedJoinDate: atDay(planned), createdById: ids.hr },
        select: { id: true }
      });
      preJoiners.push(pj.id);
      const created = await tenant.hrRetentionCase.create({
        data: {
          subjectKind: "PRE_JOINER",
          preJoinerId: pj.id,
          openKey: hrRetentionOpenKey({ kind: "PRE_JOINER", preJoinerId: pj.id }),
          status: "OPEN",
          exitDay: atDay(planned),
          nextDueOn: atDay(planned)
        },
        select: { id: true }
      });
      const preview = await run(() => previewHrRetentionCase(hrAdmin(), created.id));
      expect(preview.blockers).toEqual([]);
      return { preJoinerId: pj.id, caseId: created.id, previewHash: preview.previewHash };
    }
    const eraseNow = (c: { caseId: string; previewHash: string }) => run(() => eraseHrPreJoinerNow(hrAdmin(), c.caseId, { previewHash: c.previewHash, confirm: "ERASE" }));
    const editOf = (c: { preJoinerId: string }) => run(() => updateHrPreJoiner(hr(), c.preJoinerId, { designation: "Analyst" }));

    // The erase first: it holds the pre-joiner and the case; the edit queues on the pre-joiner row.
    const kiran = await candidate("Erase First");
    const eraseHold = holdAudit("hr.retention_erased");
    const erasing = settled(eraseNow(kiran));
    await eraseHold.reached;
    const editing = settled(editOf(kiran));
    await untilLockWaits(1);
    eraseHold.release();
    expect((await erasing).ok, JSON.stringify(await erasing)).toBe(true);
    // D20: the edit, queued on the pre-joiner row, then meets an erased candidate and is refused (read-only).
    expectRefused(await editing, /^HR_PERSON_ERASED$/);
    expect((await tenant.hrPreJoiner.findUniqueOrThrow({ where: { id: kiran.preJoinerId }, select: { designation: true } })).designation).toBeNull();
    expect((await tenant.hrPreJoiner.findUniqueOrThrow({ where: { id: kiran.preJoinerId }, select: { erasedAt: true } })).erasedAt).not.toBeNull();

    // The edit first: it holds the pre-joiner row; the erase queues on it (its first lock), then erases.
    const meera = await candidate("Edit First");
    const editHold = holdAudit("hr.pre_joiner_updated");
    const editingFirst = settled(editOf(meera));
    await editHold.reached;
    const erasingLate = settled(eraseNow(meera));
    await untilLockWaits(1);
    editHold.release();
    expect((await editingFirst).ok, JSON.stringify(await editingFirst)).toBe(true);
    const late = await erasingLate;
    if (!late.ok) expectRefused(late, /^(HR_RETENTION_CHANGED|HR_REQUEST_BUSY)$/);
    else expect((await tenant.hrPreJoiner.findUniqueOrThrow({ where: { id: meera.preJoinerId }, select: { erasedAt: true } })).erasedAt).not.toBeNull();
  });
});

describe("the Ask AI exclusion and the Audit log page's own-exit rule as real SQL (D5, D15)", () => {
  it("the Ask AI exclusion and the own-exit audit rule as SQL", async () => {
    const me = randomUUID();
    const other = randomUUID();
    const myExit = randomUUID();
    const otherExit = randomUUID();
    const myCase = randomUUID();
    syntheticAuditIds.push(me, other, myExit, otherExit, myCase);
    const rows = {
      myExitAccepted: { action: "hr.exit_accepted", entity: "HrExit", entityId: myExit, metadata: { exitId: myExit, subjectUserId: me } },
      myExitCompleted: { action: "hr.exit_completed", entity: "HrExit", entityId: myExit, metadata: { exitId: myExit } },
      myRetentionErased: { action: "hr.retention_erased", entity: "HrRetentionCase", entityId: myCase, metadata: { caseId: myCase } },
      myInitiateRequest: { action: "hr.change_requested", entity: "HrChangeRequest", entityId: randomUUID(), metadata: { kind: "EXIT_INITIATE", subjectUserId: me } },
      myEraseDecision: { action: "hr.change_approved", entity: "HrChangeRequest", entityId: randomUUID(), metadata: { kind: "RETENTION_ERASE", subjectUserId: me } },
      myExport: { action: "hr.data_exported", entity: "User", entityId: me, metadata: { subjectUserId: me, edition: "hr", format: "pdf" } },
      myProfileRequest: { action: "hr.change_requested", entity: "HrChangeRequest", entityId: randomUUID(), metadata: { kind: "PROFILE_SENSITIVE", subjectUserId: me } },
      otherExitAccepted: { action: "hr.exit_accepted", entity: "HrExit", entityId: otherExit, metadata: { exitId: otherExit, subjectUserId: other } },
      otherLastDayRequest: { action: "hr.change_requested", entity: "HrChangeRequest", entityId: randomUUID(), metadata: { kind: "LWD_CHANGE", subjectUserId: other } },
      oddExitRow: { action: "hr.exit_other", entity: "User", entityId: other, metadata: null },
      plain: { action: "user.updated", entity: "User", entityId: other, metadata: null }
    } as const;
    const label = new Map<string, string>();
    for (const [name, row] of Object.entries(rows)) {
      syntheticAuditIds.push(row.entityId);
      const created = await tenant.auditLog.create({ data: { action: row.action, entity: row.entity, entityId: row.entityId, metadata: row.metadata ?? Prisma.JsonNull } });
      label.set(created.id, name);
    }
    const kept = async (where: Prisma.AuditLogWhereInput) =>
      (await tenant.auditLog.findMany({ where: { AND: [{ id: { in: [...label.keys()] } }, where] }, select: { id: true } })).map((a) => label.get(a.id)).sort();

    // Ask AI: no exit, retention, export or hidden-kind request row, for anyone; since plan 8 D8 no hr.* row at all.
    expect(await kept(askAiAuditExclusion())).toEqual(["plain"]);

    // The Audit log page: the caller's own exit, retention and hidden-kind rows are out; another person's stay.
    const full = ["audit:view", "hr:view", "hr:approve", "hr:documents:sensitive"];
    expect(await kept(hrAuditWhere(full, me, { exitIds: [myExit], retentionCaseIds: [myCase], hiddenDocumentIds: [], backgroundCheckIds: [] }))).toEqual(
      ["myExport", "myProfileRequest", "otherExitAccepted", "otherLastDayRequest", "plain"].sort()
    );
    expect(await kept(hrAuditWhere(full, other, { exitIds: [otherExit], retentionCaseIds: [], hiddenDocumentIds: [], backgroundCheckIds: [] }))).toEqual(
      ["myEraseDecision", "myExitAccepted", "myExitCompleted", "myExport", "myInitiateRequest", "myProfileRequest", "myRetentionErased", "plain"].sort()
    );
    // Without the caller's ids (fails closed): no exit or retention row at all.
    expect(await kept(hrAuditWhere(full, other))).toEqual(["myEraseDecision", "myExport", "myInitiateRequest", "myProfileRequest", "plain"].sort());
  });
});
