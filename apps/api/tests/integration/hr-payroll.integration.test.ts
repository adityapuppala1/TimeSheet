/**
 * The payroll hand-off (plan 7 Tasks 1-5) against REAL MySQL/MariaDB: the throwaway `<db>_test` tenant database that
 * tests/setup/global-setup.integration.ts drops, creates, migrates and seeds for every run, never a dev tenant's data. Invented
 * people only.
 *
 * What only a real database can prove (Review Focus 1, 3 and 6; D15's conditional writes and lock order):
 *   - two "send for lock" at once leave ONE request; the loser is 409 PAYROLL_LOCK_REQUEST_EXISTS;
 *   - two lock approvals at once leave ONE snapshot version; the loser is 409 PAYROLL_MONTH_ALREADY_LOCKED;
 *   - a leave approval that commits while the approval settles makes the lock refuse (409 PAYROLL_CHANGED_SINCE_REVIEW): the
 *     claim is put back, the month stays UNLOCKED, no snapshot is written and the request is marked stale;
 *   - a PAYROLL_REOPEN approved by two checkers at once unlocks ONCE (version + 1 once); the loser is a 409, never a 500;
 *   - the checklist worker in two processes (two Prisma clients) starts ONE run for the month;
 *   - with the module off, the single-person lock and unlock behave exactly as before (attendance.payroll_* audit rows, the
 *     unlock bumps the version, the next lock is version 2, two locks at once give one);
 *   - Ask AI's audit exclusion (plan 7 D16) as real SQL: none of the payroll rows these tests wrote reach the chat;
 *   - gap fix B2 (2026-12-16): on a re-lock, a bank change approved for the checker while the lock settles (not in the
 *     rows, so the review hash holds) is caught inside the claim window: 403 HR_PAYROLL_LOCK_OWN_CHANGE, the claim put
 *     back, the request kept (never stale), and another checker locks it.
 *
 * Mocked: the control plane (People (HR) core and payroll on, switchable off for the module-off test; the planning
 * capabilities), every notice and mail (the dev box sends REAL email). GlobalAttendanceSettings is the test database's own row
 * (attendance, leave and the month lock switched on here and restored after). Each test works on its own past month.
 */
import { randomUUID } from "node:crypto";
import { Prisma, PrismaClient } from "@prisma/client";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { mysqlAdapter } from "../../src/utils/prisma-adapter.js";
import { runInTenant } from "../helpers/tenant-context.js";

/** MySQL refreshes INNODB_TRX only when nobody has read it for 100 ms: polling faster keeps returning the first answer. */
const INNODB_TRX_REFRESH_MS = 150;

const ON = vi.hoisted(() => ({ core: true, documents: false, onboarding: false, offboarding: false, payroll: true }));

vi.mock("../../src/services/hrms-settings.service.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../src/services/hrms-settings.service.js")>();
  const { AppError } = await import("../../src/middleware/error.js");
  const status = () => ({ entitled: { ...ON }, enabled: { ...ON }, documentStorageMb: 0 });
  return {
    ...real,
    assertHrmsModuleEnabled: vi.fn(async (module: keyof typeof ON = "core") => {
      if (!ON[module]) throw new AppError(403, "This part of People (HR) is switched off.", { code: "HRMS_MODULE_OFF" });
      return status();
    }),
    getHrmsStatus: vi.fn(async () => status()),
    getHrmsStatusCached: vi.fn(async () => status()),
    isHrmsModuleOn: vi.fn(async (module: keyof typeof ON) => ON[module])
  };
});
vi.mock("../../src/services/plan-limits.service.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/services/plan-limits.service.js")>()),
  isPlanningCapabilityAllowed: vi.fn(async () => true)
}));
/** Every notice is dropped, never sent. */
vi.mock("../../src/services/hr-payroll/payroll-notices.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/services/hr-payroll/payroll-notices.js")>()),
  noticeLockRequested: vi.fn(async () => undefined),
  noticeLockOutcome: vi.fn(async () => undefined),
  noticeMonthReady: vi.fn(async () => false)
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

const { TENANT_CLIENT_OMIT } = await import("../../src/config/prisma.js");
// Registers every handler at load, as the app does (PAYROLL_REOPEN among them).
await import("../../src/services/hr-change/handlers/index.js");
const engine = await import("../../src/services/hr-change/hr-change.service.js");
const flow = await import("../../src/services/hr-payroll/payroll-lock-flow.js");
const { requestPayrollReopen } = await import("../../src/services/hr-payroll/payroll-reopen.handler.js");
const { runHrPayrollChecklistStart } = await import("../../src/services/hr-payroll/payroll-checklist.js");
const { lockMonth, unlockMonth } = await import("../../src/services/payroll-lock.service.js");
const { askAiAuditExclusion } = await import("../../src/utils/hr-audit-visibility.js");

const ORG = randomUUID();
const RUN = Date.now().toString(36);
/** One past month per test (all long over in every timezone). */
const MONTHS = { sends: "2024-01", approvals: "2024-02", settle: "2024-03", reopen: "2024-04", legacy: "2024-05", relock: "2024-06" } as const;

let tenant: PrismaClient;
let tenant2: PrismaClient;
const ids = { hr: "", hrAdmin: "", hrAdmin2: "", admin: "", asha: "" };
let leaveTypeId = "";
let savedSettings: { attendanceEnabled: boolean; leaveEnabled: boolean; payrollLockEnabled: boolean } | null = null;
let settingsCreated = false;
const checklistRunIds: string[] = [];

const run = <T>(fn: () => Promise<T>, client: PrismaClient = tenant) => runInTenant(client, fn, ORG, "hr-payroll-integration");
const HR_PERMS = ["hr:view", "hr:manage", "hr:payroll", "hr:documents:sensitive"];
const HR_ADMIN_PERMS = ["hr:view", "hr:manage", "hr:approve", "hr:sensitive:view", "hr:documents:sensitive", "hr:config", "hr:payroll"];
const hr = () => ({ id: ids.hr, role: "HR", permissions: HR_PERMS, ip: "127.0.0.1" });
const hrAdmin = () => ({ id: ids.hrAdmin, role: "HR_ADMIN", permissions: HR_ADMIN_PERMS, ip: "127.0.0.1" });
const hrAdmin2 = () => ({ id: ids.hrAdmin2, role: "HR_ADMIN", permissions: HR_ADMIN_PERMS, ip: "127.0.0.1" });
const admin = () => ({ id: ids.admin, role: "ADMIN", name: "Ada Test" });

async function addUser(key: keyof typeof ids, roleName: string) {
  const role = await tenant.role.findUniqueOrThrow({ where: { name: roleName as never }, select: { id: true } });
  const user = await tenant.user.create({
    data: { name: `Payroll ${key} Test`, email: `hr-payroll-${key}-${RUN}@integration.test`, passwordHash: "not-a-real-hash", status: "ACTIVE", roleId: role.id },
    select: { id: true }
  });
  ids[key] = user.id;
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

/** Waits until at least `n` transactions ON THIS TEST DATABASE are blocked on a row lock (staged by state, never timing). */
async function untilLockWaits(n = 1): Promise<void> {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    const rows = await tenant.$queryRaw<Array<{ q: string | null }>>`
      SELECT t.trx_query AS q FROM information_schema.INNODB_TRX t
      JOIN information_schema.PROCESSLIST p ON p.ID = t.trx_mysql_thread_id
      WHERE t.trx_state = 'LOCK WAIT' AND p.DB = DATABASE()`;
    if (rows.length >= n) return;
    await new Promise((r) => setTimeout(r, INNODB_TRX_REFRESH_MS));
  }
  throw new Error(`Fewer than ${n} transactions ever waited on a row lock.`);
}

/** Polls until `check` holds (a database state, never a sleep of a guessed length). */
async function until(check: () => Promise<boolean>, what: string): Promise<void> {
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    if (await check()) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error(`Timed out waiting for ${what}.`);
}

const settled = <T>(p: Promise<T>) =>
  p.then(
    (value) => ({ ok: true as const, value }),
    (error: unknown) => ({ ok: false as const, error: error as { statusCode?: number; code?: string; message?: string } })
  );
/** A refusal, never a crash: a 409 with a code. */
const expectRefused = (r: Awaited<ReturnType<typeof settled>>, code: RegExp) => {
  expect(r.ok, JSON.stringify(r)).toBe(false);
  if (r.ok) return;
  expect(r.error.statusCode, JSON.stringify(r.error)).toBe(409);
  expect(r.error.code ?? "", JSON.stringify(r.error)).toMatch(code);
};

const lockRow = (month: string) => tenant.payrollMonthLock.findUnique({ where: { month } });
const snapshotsOf = (month: string) => tenant.payrollMonthSnapshot.findMany({ where: { month }, select: { id: true, version: true, preparedById: true }, orderBy: { version: "asc" } });

/** Sends `month` for lock approval as HR (force: the test database may hold pending items) and returns the stored review hash. */
async function sendForLock(month: string): Promise<string> {
  await run(() => flow.requestPayrollLock(hr(), month, { force: true }));
  const row = await lockRow(month);
  expect(row?.lockReviewHash).toMatch(/^[0-9a-f]{64}$/);
  return row!.lockReviewHash!;
}

afterEach(() => {
  engine.setHrDecisionPauseForTests(null);
  ON.payroll = true;
});

beforeAll(async () => {
  tenant = new PrismaClient({ adapter: mysqlAdapter(process.env.DATABASE_URL ?? ""), omit: TENANT_CLIENT_OMIT }) as unknown as PrismaClient;
  tenant2 = new PrismaClient({ adapter: mysqlAdapter(process.env.DATABASE_URL ?? ""), omit: TENANT_CLIENT_OMIT }) as unknown as PrismaClient;
  // A guard against ever pointing this file at real data: the integration config derives a "_test" database.
  expect(new URL(process.env.DATABASE_URL ?? "").pathname).toMatch(/_test$/);
  await addUser("hr", "HR");
  await addUser("hrAdmin", "HR_ADMIN");
  await addUser("hrAdmin2", "HR_ADMIN");
  await addUser("admin", "ADMIN");
  await addUser("asha", "EMPLOYEE");
  const leaveType = await tenant.leaveType.create({ data: { code: `PT${RUN}`.slice(0, 20), name: "Payroll test leave", enabled: true }, select: { id: true } });
  leaveTypeId = leaveType.id;
  const before = await tenant.globalAttendanceSettings.findUnique({ where: { id: "global" }, select: { attendanceEnabled: true, leaveEnabled: true, payrollLockEnabled: true } });
  if (before) savedSettings = before;
  else settingsCreated = true;
  const on = { attendanceEnabled: true, leaveEnabled: true, payrollLockEnabled: true };
  await tenant.globalAttendanceSettings.upsert({ where: { id: "global" }, update: on, create: { id: "global", ...on } });
});

afterAll(async () => {
  engine.setHrDecisionPauseForTests(null);
  if (tenant) {
    // Let the post-commit background work settle before the rows go.
    await new Promise((r) => setTimeout(r, 500));
    const months = Object.values(MONTHS);
    const people = Object.values(ids).filter(Boolean);
    const requests = await tenant.hrChangeRequest.findMany({ where: { kind: "PAYROLL_REOPEN", field: { in: months } }, select: { id: true } });
    await tenant.auditLog.deleteMany({ where: { OR: [{ entityId: { in: [...months, ...people, ...requests.map((r) => r.id), ...checklistRunIds] } }, { actorId: { in: people } }] } });
    await tenant.hrChangeRequest.deleteMany({ where: { id: { in: requests.map((r) => r.id) } } });
    await tenant.hrChecklistTask.deleteMany({ where: { runId: { in: checklistRunIds } } });
    await tenant.hrChecklistRun.deleteMany({ where: { id: { in: checklistRunIds } } });
    await tenant.payrollMonthSnapshot.deleteMany({ where: { month: { in: months } } });
    await tenant.payrollMonthLock.deleteMany({ where: { month: { in: months } } });
    await tenant.leaveRequest.deleteMany({ where: { userId: { in: people } } });
    if (leaveTypeId) await tenant.leaveType.deleteMany({ where: { id: leaveTypeId } });
    await tenant.user.deleteMany({ where: { id: { in: people } } });
    if (settingsCreated) await tenant.globalAttendanceSettings.deleteMany({ where: { id: "global" } });
    else if (savedSettings) await tenant.globalAttendanceSettings.update({ where: { id: "global" }, data: savedSettings });
    await tenant.$disconnect();
  }
  if (tenant2) await tenant2.$disconnect();
});

describe("the two-person lock under races (Review Focus 3, D15)", () => {
  it("two sends in parallel: one request, the other 409 PAYROLL_LOCK_REQUEST_EXISTS, never a 500", async () => {
    const month = MONTHS.sends;
    const [a, b] = await Promise.all([
      settled(run(() => flow.requestPayrollLock(hr(), month, { force: true }))),
      settled(run(() => flow.requestPayrollLock(hrAdmin(), month, { force: true, note: "Please check the joiners" })))
    ]);
    expect([a, b].filter((r) => r.ok)).toHaveLength(1);
    expectRefused(a.ok ? b : a, /^PAYROLL_LOCK_REQUEST_EXISTS$/);
    const rows = await tenant.payrollMonthLock.findMany({ where: { month } });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ status: "UNLOCKED", version: 0, snapshotId: null });
    expect([ids.hr, ids.hrAdmin]).toContain(rows[0].lockRequestedById);
    expect(await tenant.auditLog.count({ where: { action: "hr.payroll_lock_requested", entityId: month } })).toBe(1);
  });

  it("two lock approvals in parallel: one snapshot version, the other 409, never a 500", async () => {
    const month = MONTHS.approvals;
    const reviewHash = await sendForLock(month);
    const [a, b] = await Promise.all([
      settled(run(() => flow.approvePayrollLock(hrAdmin(), month, { reviewHash }))),
      settled(run(() => flow.approvePayrollLock(hrAdmin2(), month, { reviewHash })))
    ]);
    expect([a, b].filter((r) => r.ok)).toHaveLength(1);
    expectRefused(a.ok ? b : a, /^PAYROLL_MONTH_ALREADY_LOCKED$/);
    const snaps = await snapshotsOf(month);
    expect(snaps).toHaveLength(1);
    expect(snaps[0]).toMatchObject({ version: 1, preparedById: ids.hr });
    expect(await lockRow(month)).toMatchObject({ status: "LOCKED", version: 1, snapshotId: snaps[0].id, lockRequestedById: null, lockReviewHash: null });
    expect(await tenant.auditLog.count({ where: { action: "hr.payroll_month_locked", entityId: month } })).toBe(1);
  });

  it("a leave approval committing during the settle makes the lock refuse with PAYROLL_CHANGED_SINCE_REVIEW and leaves the month UNLOCKED", async () => {
    const month = MONTHS.settle;
    const reviewHash = await sendForLock(month);
    const approving = settled(run(() => flow.approvePayrollLock(hrAdmin(), month, { reviewHash })));
    // The claim is in place (LOCKED, no snapshot yet): every guard now refuses new writes; one already past its guard lands.
    await until(async () => (await lockRow(month))?.status === "LOCKED", "the approval's claim");
    await tenant.leaveRequest.create({
      data: {
        userId: ids.asha,
        leaveTypeId,
        startDate: new Date(`${month}-12T00:00:00.000Z`),
        endDate: new Date(`${month}-12T00:00:00.000Z`),
        days: new Prisma.Decimal(1),
        leaveYear: Number(month.slice(0, 4)),
        status: "APPROVED",
        decidedById: ids.hrAdmin2,
        decidedAt: new Date()
      }
    });
    expectRefused(await approving, /^PAYROLL_CHANGED_SINCE_REVIEW$/);
    // The claim was put back exactly: UNLOCKED at version 0, the request still there, marked stale; nothing stored.
    expect(await lockRow(month)).toMatchObject({ status: "UNLOCKED", version: 0, snapshotId: null, lockRequestedById: ids.hr, lockReviewHash: reviewHash });
    expect((await lockRow(month))?.lockReviewStaleAt).toBeInstanceOf(Date);
    expect(await snapshotsOf(month)).toEqual([]);
    expect(await tenant.auditLog.count({ where: { action: "hr.payroll_month_locked", entityId: month } })).toBe(0);
  });
});

describe("re-open through PAYROLL_REOPEN (Review Focus 2 and 3, D5)", () => {
  it("a re-open approval and a second approval in parallel: one unlock, version + 1 once", async () => {
    const month = MONTHS.reopen;
    const reviewHash = await sendForLock(month);
    await run(() => flow.approvePayrollLock(hrAdmin(), month, { reviewHash }));
    expect(await lockRow(month)).toMatchObject({ status: "LOCKED", version: 1 });
    const request = await run(() => requestPayrollReopen(hr(), month, { version: 1, reason: "A leave correction landed late" }));
    expect(request.scope).toBe("workspace");
    const payloadHash = (await tenant.hrChangeRequest.findUniqueOrThrow({ where: { id: request.id }, select: { payloadHash: true } })).payloadHash;
    // Staged: the first approval holds its locks inside its transaction; the second queues on them, then meets a decided request.
    const hold = holdDecision(request.id);
    const first = settled(run(() => engine.approveHrChangeRequest(hrAdmin(), request.id, { payloadHash })));
    await hold.reached;
    const second = settled(run(() => engine.approveHrChangeRequest(hrAdmin2(), request.id, { payloadHash })));
    await untilLockWaits(1);
    hold.release();
    expect((await first).ok, JSON.stringify(await first)).toBe(true);
    expectRefused(await second, /^(HR_REQUEST_NOT_PENDING|HR_REQUEST_DECIDED|HR_REQUEST_BUSY)$/);
    expect(await lockRow(month)).toMatchObject({ status: "UNLOCKED", version: 2, unlockedById: ids.hrAdmin });
    expect(await tenant.hrChangeRequest.findUniqueOrThrow({ where: { id: request.id }, select: { status: true, checkerId: true } })).toEqual({ status: "APPROVED", checkerId: ids.hrAdmin });
    expect(await tenant.auditLog.count({ where: { action: "hr.change_approved", entityId: request.id } })).toBe(1);
    // History is kept: version 1's snapshot is still there; the next lock will be version 2.
    expect((await snapshotsOf(month)).map((s) => s.version)).toEqual([1]);
  });
});

describe("gap fix B2: the re-lock checker's own figures (2026-12-16)", () => {
  it("a bank change approved for the checker during the settle refuses inside the claim window; another checker locks", async () => {
    const month = MONTHS.relock;
    const firstHash = await sendForLock(month);
    await run(() => flow.approvePayrollLock(hrAdmin(), month, { reviewHash: firstHash }));
    const reopen = await run(() => requestPayrollReopen(hr(), month, { version: 1, reason: "A late correction for the month" }));
    const payloadHash = (await tenant.hrChangeRequest.findUniqueOrThrow({ where: { id: reopen.id }, select: { payloadHash: true } })).payloadHash;
    await run(() => engine.approveHrChangeRequest(hrAdmin2(), reopen.id, { payloadHash }));
    expect(await lockRow(month)).toMatchObject({ status: "UNLOCKED", version: 2 });

    const reviewHash = await sendForLock(month);
    const bankId = randomUUID();
    try {
      const approving = settled(run(() => flow.approvePayrollLock(hrAdmin(), month, { reviewHash })));
      await until(async () => (await lockRow(month))?.status === "LOCKED", "the approval's claim");
      // An approved bank change for the approving checker commits now (field and day only; never a value here).
      await tenant.hrChangeRequest.create({
        data: {
          id: bankId,
          kind: "PROFILE_SENSITIVE",
          subjectUserId: ids.hrAdmin,
          field: "bank",
          fieldLabel: "Bank details",
          payloadEnc: "integration-not-a-payload",
          payloadHash: "0".repeat(64),
          reason: "Integration test",
          makerId: ids.hr,
          checkerId: ids.hrAdmin2,
          status: "APPROVED",
          decidedAt: new Date(),
          expiresAt: new Date(Date.now() + 86_400_000)
        }
      });
      const refused = await approving;
      expect(refused.ok, JSON.stringify(refused)).toBe(false);
      if (!refused.ok) expect(refused.error).toMatchObject({ statusCode: 403, code: "HR_PAYROLL_LOCK_OWN_CHANGE" });
      expect(await lockRow(month)).toMatchObject({ status: "UNLOCKED", version: 2, lockRequestedById: ids.hr, lockReviewHash: reviewHash, lockReviewStaleAt: null });
      expect((await snapshotsOf(month)).map((s) => s.version)).toEqual([1]);

      await run(() => flow.approvePayrollLock(hrAdmin2(), month, { reviewHash }));
      expect((await snapshotsOf(month)).map((s) => s.version)).toEqual([1, 2]);
      expect(await lockRow(month)).toMatchObject({ status: "LOCKED", version: 2, lockedById: ids.hrAdmin2 });
    } finally {
      await tenant.hrChangeRequest.deleteMany({ where: { id: bankId } });
    }
  });
});

describe("the payroll checklist worker (D12, D15)", () => {
  it("the checklist worker in two processes starts one run", async () => {
    const now = new Date();
    const results = await Promise.all([run(() => runHrPayrollChecklistStart(now), tenant), run(() => runHrPayrollChecklistStart(now), tenant2)]);
    const runs = await tenant.hrChecklistRun.findMany({ where: { kind: "PAYROLL", payrollMonth: { not: null } }, select: { id: true, payrollMonth: true, status: true } });
    checklistRunIds.push(...runs.map((r) => r.id));
    expect(results.reduce((a, b) => a + b, 0)).toBe(1);
    expect(runs).toHaveLength(1);
    expect(runs[0].status).toBe("OPEN");
    expect(await tenant.hrChecklistTask.count({ where: { runId: runs[0].id } })).toBe(9);
    // A third tick (either process) starts nothing more.
    expect(await run(() => runHrPayrollChecklistStart(now), tenant2)).toBe(0);
  });
});

describe("module off is unchanged (Review Focus 1, D2)", () => {
  it("the module-off path locks and unlocks exactly as before against real MySQL", async () => {
    ON.payroll = false;
    const month = MONTHS.legacy;
    const locked = await run(() => lockMonth(admin(), month, { force: true, settleMs: 50 }));
    expect(locked.version).toBe(1);
    const first = await snapshotsOf(month);
    expect(first).toEqual([{ id: expect.any(String), version: 1, preparedById: null }]);
    const stored = await tenant.payrollMonthSnapshot.findUniqueOrThrow({ where: { id: first[0].id }, select: { report: true } });
    // Built exactly as before: no leavers, no HR columns.
    const report = (JSON.parse(stored.report) as { report: { rules: Record<string, unknown>; rows: Array<Record<string, unknown>> } }).report;
    expect(report.rules).not.toHaveProperty("leavers");
    expect(report.rules).not.toHaveProperty("hrColumns");
    expect(report.rows.some((r) => "hr" in r)).toBe(false);

    const unlocked = await run(() => unlockMonth(admin(), month, "Correcting a mistake in the month"));
    expect(unlocked.status).toBe("OPEN");
    expect(await lockRow(month)).toMatchObject({ status: "UNLOCKED", version: 2, unlockedById: ids.admin });
    // Two single-person locks at once: one lock, version 2, the other 409.
    const [a, b] = await Promise.all([
      settled(run(() => lockMonth(admin(), month, { force: true, settleMs: 50 }))),
      settled(run(() => lockMonth({ ...admin(), id: ids.admin }, month, { force: true, settleMs: 50 })))
    ]);
    expect([a, b].filter((r) => r.ok)).toHaveLength(1);
    expectRefused(a.ok ? b : a, /^PAYROLL_MONTH_ALREADY_LOCKED$/);
    expect((await snapshotsOf(month)).map((s) => s.version)).toEqual([1, 3]);
    const actions = (await tenant.auditLog.findMany({ where: { entityId: month }, select: { action: true }, orderBy: { createdAt: "asc" } })).map((r) => r.action);
    expect(actions).toEqual(["attendance.payroll_month_locked", "attendance.payroll_month_unlocked", "attendance.payroll_month_locked"]);
  });
});

describe("Ask AI never sees a payroll row (D16), as real SQL", () => {
  it("askAiAuditExclusion drops every payroll audit row these tests wrote, the PAYROLL_REOPEN change rows included", async () => {
    const months = Object.values(MONTHS);
    const requests = await tenant.hrChangeRequest.findMany({ where: { kind: "PAYROLL_REOPEN", field: { in: months } }, select: { id: true } });
    const ours: Prisma.AuditLogWhereInput = { OR: [{ entityId: { in: months } }, { entityId: { in: requests.map((r) => r.id) } }] };
    const all = await tenant.auditLog.count({ where: ours });
    expect(all).toBeGreaterThan(5);
    expect(await tenant.auditLog.count({ where: { entityId: { in: requests.map((r) => r.id) } } })).toBeGreaterThan(0);
    expect(await tenant.auditLog.count({ where: { AND: [ours, askAiAuditExclusion()] } })).toBe(0);
  });
});
