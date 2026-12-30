/**
 * The HR maker-checker engine against REAL MySQL/MariaDB (plan 1b Task 5, Review Focus 2): the
 * throwaway `<db>_test` tenant database that tests/setup/global-setup.integration.ts drops, creates,
 * migrates and seeds (roles and grants via seedTenant) for every run, never a dev tenant's data.
 *
 * What only a real database can prove: two approvals racing on separate connections apply the change
 * exactly once (the User/HrChangeRequest row locks, the in-transaction re-read and the conditional
 * claim), and two creates racing for the same (kind, subject, field) leave one PENDING row (the
 * unique pendingKey index, S7). The unit tier (hr-change-decide.test.ts) runs the same rules on a
 * serialised in-memory world.
 *
 * The tenant client is built the way production builds it (omit: TENANT_CLIENT_OMIT), so a path
 * that forgot to ask for a sealed column by name would fail here too (N3). The module gate is
 * mocked to pass: the plan entitlement lives in the control plane and has its own tests.
 */
import { PrismaClient } from "@prisma/client";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { mysqlAdapter } from "../../src/utils/prisma-adapter.js";
import { runInTenant } from "../helpers/tenant-context.js";

vi.mock("../../src/services/hrms-settings.service.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../src/services/hrms-settings.service.js")>();
  return { ...real, assertHrmsModuleEnabled: vi.fn(async () => ({})) };
});

const { TENANT_CLIENT_OMIT } = await import("../../src/config/prisma.js");
const { AppError } = await import("../../src/middleware/error.js");
const registry = await import("../../src/services/hr-change/registry.js");
const svc = await import("../../src/services/hr-change/hr-change.service.js");
const { applyCalls, TEST_HANDLER } = await import("../helpers/hr-test-handler.js");

const NEW_VALUE = "Principal Engineer";
const OLD_VALUE = "Staff Engineer";
const RUN = Date.now().toString(36);

let tenant: PrismaClient;
const ids = { maker: "", checkerA: "", checkerB: "", subject: "", boss: "" };
const HR_ADMIN_PERMISSIONS = ["hr:view", "hr:manage", "hr:approve", "hr:sensitive:view", "hr:documents:sensitive", "hr:config", "hr:payroll"];
const hrAdmin = (id: string) => ({ id, role: "HR_ADMIN", permissions: HR_ADMIN_PERMISSIONS, ip: "127.0.0.1" });
const superAdmin = (id: string) => ({ id, role: "SUPER_ADMIN", permissions: HR_ADMIN_PERMISSIONS, ip: "127.0.0.1" });
const run = <T>(fn: () => Promise<T>) => runInTenant(tenant, fn, "org-hr-integration", "hr-integration");

const createFor = (field: "designation" | "department", value: string) =>
  run(() => svc.createHrChangeRequest(hrAdmin(ids.maker), { kind: "PROFILE_SENSITIVE", subjectUserId: ids.subject, payload: { field, value }, reason: "Integration test request" }));

async function addUser(key: keyof typeof ids, roleName: string, extra: Record<string, unknown> = {}) {
  const role = await tenant.role.findUniqueOrThrow({ where: { name: roleName as never }, select: { id: true } });
  const user = await tenant.user.create({
    data: { name: `HR ${key}`, email: `hr-${key}-${RUN}@integration.test`, passwordHash: "not-a-real-hash", status: "ACTIVE", roleId: role.id, ...extra },
    select: { id: true }
  });
  ids[key] = user.id;
}

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => (resolve = r));
  return { promise, resolve };
}

/** Holds the next decision on `requestId` INSIDE its transaction (after its row locks and its first
 *  read of the request, through the service's test-only seam) until `release` is called. */
function holdDecision(requestId: string) {
  const reached = deferred();
  const release = deferred();
  svc.setHrDecisionPauseForTests(async (id) => {
    if (id !== requestId) return;
    svc.setHrDecisionPauseForTests(null);
    reached.resolve();
    await release.promise;
  });
  return { reached: reached.promise, release: release.resolve };
}

/** Waits until some transaction ON THIS TEST DATABASE is blocked on a row lock (the rival has
 *  reached its FOR UPDATE / conditional update), so a race is staged deterministically rather than
 *  by timing. INNODB_TRX is server-wide; the join to PROCESSLIST keeps another suite's waits out. */
async function untilLockWait(): Promise<void> {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    const rows = await tenant.$queryRaw<Array<{ n: bigint | number }>>`
      SELECT COUNT(*) AS n FROM information_schema.INNODB_TRX t
      JOIN information_schema.PROCESSLIST p ON p.ID = t.trx_mysql_thread_id
      WHERE t.trx_state = 'LOCK WAIT' AND p.DB = DATABASE()`;
    if (Number(rows[0]?.n ?? 0) > 0) return;
    await new Promise((r) => setTimeout(r, 200));
  }
  const all = await tenant.$queryRaw`
    SELECT t.trx_state, t.trx_query FROM information_schema.INNODB_TRX t
    JOIN information_schema.PROCESSLIST p ON p.ID = t.trx_mysql_thread_id
    WHERE p.DB = DATABASE()`;
  throw new Error(`No transaction ever waited on a row lock. ${JSON.stringify(all, (_k, v) => (typeof v === "bigint" ? String(v) : v))}`);
}

const settled = (p: Promise<unknown>) =>
  p.then(
    (value) => ({ ok: true as const, value }),
    (error: unknown) => ({ ok: false as const, error: error as InstanceType<typeof AppError> })
  );

afterEach(() => svc.setHrDecisionPauseForTests(null));

beforeAll(async () => {
  tenant = new PrismaClient({ adapter: mysqlAdapter(process.env.DATABASE_URL ?? ""), omit: TENANT_CLIENT_OMIT }) as unknown as PrismaClient;
  // A guard against ever pointing this file at real data: the integration config derives a "_test" database.
  expect(new URL(process.env.DATABASE_URL ?? "").pathname).toMatch(/_test$/);
  await addUser("maker", "HR_ADMIN");
  await addUser("checkerA", "HR_ADMIN");
  await addUser("checkerB", "HR_ADMIN");
  await addUser("subject", "EMPLOYEE", { designation: OLD_VALUE, department: "Platform" });
  await addUser("boss", "SUPER_ADMIN");
  registry.resetHrChangeHandlersForTests();
  registry.registerHrChangeHandler(TEST_HANDLER);
});

afterAll(async () => {
  registry.resetHrChangeHandlersForTests();
  if (tenant) {
    // The subject's requests, and the maker's request about their own record (the self-change race).
    const subjects = [ids.subject, ids.maker].filter(Boolean);
    const requests = await tenant.hrChangeRequest.findMany({ where: { subjectUserId: { in: subjects } }, select: { id: true } });
    await tenant.auditLog.deleteMany({ where: { entity: "HrChangeRequest", entityId: { in: requests.map((r) => r.id) } } });
    await tenant.hrChangeRequest.deleteMany({ where: { subjectUserId: { in: subjects } } });
    await tenant.user.deleteMany({ where: { id: { in: Object.values(ids).filter(Boolean) } } });
    await tenant.hrmsSettings.updateMany({ where: { id: "global" }, data: { checkerFallbackToSuperAdmin: false } });
    await tenant.$disconnect();
  }
});

describe("HR change requests: real database", () => {
  it("two concurrent approvals of one request apply exactly once against real MySQL (Review Focus 2)", async () => {
    const created = await createFor("designation", NEW_VALUE);
    applyCalls.length = 0;
    const results = await Promise.allSettled([
      run(() => svc.approveHrChangeRequest(hrAdmin(ids.checkerA), created.id, { payloadHash: created.payloadHash })),
      run(() => svc.approveHrChangeRequest(hrAdmin(ids.checkerB), created.id, { payloadHash: created.payloadHash }))
    ]);
    const won = results.filter((r) => r.status === "fulfilled");
    const lost = results.filter((r): r is PromiseRejectedResult => r.status === "rejected");
    expect(won).toHaveLength(1);
    expect(lost).toHaveLength(1);
    expect(lost[0].reason).toBeInstanceOf(AppError);
    expect((lost[0].reason as InstanceType<typeof AppError>).statusCode).toBe(409);
    expect((lost[0].reason as InstanceType<typeof AppError>).code).toBe("HR_REQUEST_DECIDED");

    expect(applyCalls).toHaveLength(1);
    const subject = await tenant.user.findUniqueOrThrow({ where: { id: ids.subject }, select: { designation: true } });
    expect(subject.designation).toBe(NEW_VALUE);
    const row = await tenant.hrChangeRequest.findUniqueOrThrow({ where: { id: created.id }, select: { status: true, pendingKey: true, checkerId: true } });
    expect(row.status).toBe("APPROVED");
    expect(row.pendingKey).toBeNull();
    expect([ids.checkerA, ids.checkerB]).toContain(row.checkerId);
    expect(await tenant.auditLog.count({ where: { action: "hr.change_approved", entityId: created.id } })).toBe(1);
    // The audit row names the winner, and carries no value.
    const audit = await tenant.auditLog.findFirstOrThrow({ where: { action: "hr.change_approved", entityId: created.id }, select: { actorId: true, metadata: true } });
    expect(audit.actorId).toBe(row.checkerId);
    expect(JSON.stringify(audit.metadata)).not.toContain(NEW_VALUE);
  });

  it("two concurrent creates for the same kind, subject and field leave one PENDING row (the unique pendingKey)", async () => {
    const results = await Promise.allSettled([createFor("department", "Data Platform"), createFor("department", "Data Platform")]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const lost = results.find((r): r is PromiseRejectedResult => r.status === "rejected");
    expect((lost?.reason as InstanceType<typeof AppError>).code).toBe("HR_REQUEST_PENDING");
    expect(await tenant.hrChangeRequest.count({ where: { subjectUserId: ids.subject, field: "department", status: "PENDING" } })).toBe(1);
    const department = await tenant.hrChangeRequest.findMany({ where: { subjectUserId: ids.subject, field: "department" }, select: { id: true } });
    expect(department).toHaveLength(1);
    expect(await tenant.auditLog.count({ where: { action: "hr.change_requested", entityId: { in: department.map((r) => r.id) } } })).toBe(1);
  });

  it("a decided request frees its pendingKey: a new request for the same field is accepted", async () => {
    const pending = await tenant.hrChangeRequest.findFirstOrThrow({ where: { subjectUserId: ids.subject, field: "department", status: "PENDING" }, select: { id: true } });
    await run(() => svc.rejectHrChangeRequest(hrAdmin(ids.checkerA), pending.id, { note: "Not this quarter" }));
    const again = await createFor("department", "Data Platform");
    expect(again.status).toBe("PENDING");
    const rows = await tenant.hrChangeRequest.findMany({ where: { subjectUserId: ids.subject, field: "department" }, select: { status: true, pendingKey: true } });
    expect(rows.map((r) => r.status).sort()).toEqual(["PENDING", "REJECTED"]);
    expect(rows.find((r) => r.status === "REJECTED")?.pendingKey).toBeNull();
    // And reveal reads the sealed columns by name through the omitting client.
    await expect(run(() => svc.revealHrChangeRequest(hrAdmin(ids.checkerB), again.id))).resolves.toEqual({ before: "Platform", after: "Data Platform" });
  });

  it("approve vs cancel: the approval holding the row wins; the cancel waiting on it loses with 409 and writes nothing (never both)", async () => {
    const created = await createFor("designation", "Cancel Race Engineer");
    applyCalls.length = 0;
    const hold = holdDecision(created.id);
    const approving = settled(run(() => svc.approveHrChangeRequest(hrAdmin(ids.checkerA), created.id, { payloadHash: created.payloadHash })));
    await hold.reached;
    // The cancel passes its unlocked pre-checks (the row still reads PENDING) and blocks on the row lock.
    const cancelling = settled(run(() => svc.cancelHrChangeRequest(hrAdmin(ids.maker), created.id, {})));
    await untilLockWait();
    hold.release();
    const [approved, cancelled] = await Promise.all([approving, cancelling]);
    expect(approved.ok).toBe(true);
    expect(cancelled.ok).toBe(false);
    expect(cancelled.ok ? null : cancelled.error.code).toBe("HR_REQUEST_DECIDED");
    const row = await tenant.hrChangeRequest.findUniqueOrThrow({ where: { id: created.id }, select: { status: true, checkerId: true } });
    expect(row).toEqual({ status: "APPROVED", checkerId: ids.checkerA });
    expect(applyCalls).toHaveLength(1);
    expect(await tenant.auditLog.count({ where: { action: "hr.change_cancelled", entityId: created.id } })).toBe(0);
  });

  it("cancel vs approve when the maker is the subject: no deadlock; the cancel holding the locks wins and the approval waiting on them gets 409", async () => {
    // The maker asks to change their OWN record. Before the D10 fix, cancel took the request row
    // first and its audit insert then needed the maker's (= subject's) User row, which the approval
    // already held while waiting on the request row: a deadlock, answered HR_REQUEST_BUSY.
    const created = await run(() =>
      svc.createHrChangeRequest(hrAdmin(ids.maker), { kind: "PROFILE_SENSITIVE", subjectUserId: ids.maker, payload: { field: "designation", value: "Self Race Engineer" }, reason: "Integration test request" })
    );
    applyCalls.length = 0;
    const hold = holdDecision(created.id);
    const cancelling = settled(run(() => svc.cancelHrChangeRequest(hrAdmin(ids.maker), created.id, { reason: "Changed my mind" })));
    await hold.reached;
    // The approval passes its unlocked pre-checks and blocks on the User rows the cancel holds.
    const approving = settled(run(() => svc.approveHrChangeRequest(hrAdmin(ids.checkerA), created.id, { payloadHash: created.payloadHash })));
    await untilLockWait();
    hold.release();
    const [cancelled, approved] = await Promise.all([cancelling, approving]);
    expect(cancelled.ok ? null : cancelled.error.code).toBeNull();
    expect(approved.ok).toBe(false);
    expect(approved.ok ? null : approved.error.code).toBe("HR_REQUEST_DECIDED");
    const row = await tenant.hrChangeRequest.findUniqueOrThrow({ where: { id: created.id }, select: { status: true, decisionNote: true, pendingKey: true } });
    expect(row).toEqual({ status: "CANCELLED", decisionNote: "Changed my mind", pendingKey: null });
    expect(applyCalls).toHaveLength(0);
    expect(await tenant.auditLog.count({ where: { action: "hr.change_cancelled", entityId: created.id } })).toBe(1);
    expect(await tenant.auditLog.count({ where: { action: "hr.change_approved", entityId: created.id } })).toBe(0);
  });

  it("an approval that runs out of its own longer time says so, and nothing is written; only its kind has that time", async () => {
    const created = await createFor("designation", "Slow Engineer");
    const slow = async () => {
      const hold = holdDecision(created.id);
      const approving = settled(run(() => svc.approveHrChangeRequest(hrAdmin(ids.checkerA), created.id, { payloadHash: created.payloadHash })));
      await hold.reached;
      await new Promise((r) => setTimeout(r, 1_300));
      hold.release();
      return approving;
    };
    applyCalls.length = 0;
    const withLimit = (timeoutMs: number) => {
      registry.resetHrChangeHandlersForTests();
      registry.registerHrChangeHandler({ ...TEST_HANDLER, longApply: { timeoutMs, tooLong: { code: "HR_TEST_TOO_LONG", message: "It took too long. Nothing was changed." } } });
    };
    withLimit(1_000);
    try {
      const lost = await slow();
      expect(lost.ok ? null : { code: lost.error.code, status: lost.error.statusCode, message: lost.error.message }).toEqual({ code: "HR_TEST_TOO_LONG", status: 409, message: "It took too long. Nothing was changed." });
      expect(applyCalls).toHaveLength(0);
      expect(await tenant.hrChangeRequest.findUniqueOrThrow({ where: { id: created.id }, select: { status: true } })).toEqual({ status: "PENDING" });
      withLimit(20_000);
      expect((await slow()).ok).toBe(true);
    } finally {
      registry.resetHrChangeHandlersForTests();
      registry.registerHrChangeHandler(TEST_HANDLER);
    }
  });

  it("approve vs the expiry sweep: the sweep waiting on the approval's row lock skips the row once it is APPROVED", async () => {
    const created = await createFor("designation", "Sweep Race Engineer");
    applyCalls.length = 0;
    const { expiresAt } = await tenant.hrChangeRequest.findUniqueOrThrow({ where: { id: created.id }, select: { expiresAt: true } });
    const hold = holdDecision(created.id);
    const approving = settled(run(() => svc.approveHrChangeRequest(hrAdmin(ids.checkerA), created.id, { payloadHash: created.payloadHash })));
    await hold.reached;
    // A sweep that believes the request is due (its `now` is past expiresAt) reads it as PENDING and
    // blocks on the row lock in its conditional flip.
    const sweeping = settled(run(() => svc.expireDueHrChangeRequests(new Date(expiresAt.getTime() + 1000))));
    await untilLockWait();
    hold.release();
    const [approved, swept] = await Promise.all([approving, sweeping]);
    expect(approved.ok).toBe(true);
    expect(swept.ok).toBe(true);
    expect((swept.ok ? (swept.value as Array<{ id: string }>) : []).map((r) => r.id)).not.toContain(created.id);
    const row = await tenant.hrChangeRequest.findUniqueOrThrow({ where: { id: created.id }, select: { status: true, pendingKey: true } });
    expect(row).toEqual({ status: "APPROVED", pendingKey: null });
    expect(applyCalls).toHaveLength(1);
    expect(await tenant.auditLog.count({ where: { action: "hr.change_expired", entityId: created.id } })).toBe(0);
  });
});

describe("HR change requests: the super-admin fallback against real MySQL", () => {
  beforeAll(async () => {
    // The single-HR shape: the maker is the only other HR admin, so a super admin decides via the fallback.
    await tenant.user.updateMany({ where: { id: { in: [ids.checkerA, ids.checkerB] } }, data: { status: "INACTIVE" } });
    await tenant.hrmsSettings.upsert({ where: { id: "global" }, update: { checkerFallbackToSuperAdmin: true }, create: { id: "global", checkerFallbackToSuperAdmin: true } });
  });

  afterAll(async () => {
    await tenant.user.updateMany({ where: { id: { in: [ids.checkerA, ids.checkerB] } }, data: { status: "ACTIVE" } });
    await tenant.hrmsSettings.update({ where: { id: "global" }, data: { checkerFallbackToSuperAdmin: false } });
  });

  it("a fallback approval held after its first read is refused when fallback is switched off and committed meanwhile (stale snapshot, BLOCKER 1)", async () => {
    expect((await run(() => svc.eligibleCheckerIds([ids.maker, ids.subject]))).regular).toEqual([]);
    const created = await createFor("designation", "Fallback Race Engineer");
    const { designation: before } = await tenant.user.findUniqueOrThrow({ where: { id: ids.subject }, select: { designation: true } });
    applyCalls.length = 0;
    const hold = holdDecision(created.id);
    const approving = settled(run(() => svc.approveHrChangeRequest(superAdmin(ids.boss), created.id, { payloadHash: created.payloadHash })));
    await hold.reached;
    // Another connection switches the fallback off and commits while the decision is mid-transaction.
    await tenant.hrmsSettings.update({ where: { id: "global" }, data: { checkerFallbackToSuperAdmin: false } });
    hold.release();
    const result = await approving;
    expect(result.ok).toBe(false);
    expect(result.ok ? null : result.error.code).toBe("HR_FALLBACK_OFF");
    expect(applyCalls).toHaveLength(0);
    const row = await tenant.hrChangeRequest.findUniqueOrThrow({ where: { id: created.id }, select: { status: true } });
    expect(row.status).toBe("PENDING");
    expect((await tenant.user.findUniqueOrThrow({ where: { id: ids.subject }, select: { designation: true } })).designation).toBe(before);
    await run(() => svc.cancelHrChangeRequest(hrAdmin(ids.maker), created.id, {}));
  });
});
