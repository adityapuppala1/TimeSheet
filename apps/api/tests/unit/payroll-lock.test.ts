/**
 * 7.x payroll month lock (payroll-lock.service.ts + payroll-month-guard.service.ts) against the
 * in-memory tenant (tests/helpers/leave-world.ts: UNIQUE keys enforced, transactions serialised and
 * rolled back). Only the edges are mocked: plan entitlements, planning settings, audit and the
 * notification pipeline (dispatch is captured; nothing is ever sent, and mail.service is a stub).
 *
 * Covered: the role, the feature switch (off = old behaviour, no guard query), "the month is over",
 * pending items blocking unless forced, the immutable snapshot (byte-identical re-export after the
 * data changes, content hash), filtered exports from the snapshot, unlock (reason, audit, version,
 * old snapshot kept), concurrent locks, a lock being taken (fails closed) and a crashed claim, the
 * guard helper, and the "last month is ready" notice. The guarded mutations themselves are pinned
 * in their own suites (leave-service, attendance-regularization, admin-revoke, attendance-late-mark,
 * attendance-ingest, attendance-punch-out).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { addType, addUser, emptyWorld, fakePrisma, type LeaveWorld } from "../helpers/leave-world.js";

type Row = Record<string, any>;

let world: LeaveWorld = emptyWorld();
let client: Record<string, any> = fakePrisma(world);
const entitlements: Record<string, boolean> = { leaveManagementEnabled: true, attendanceEnabled: true };
const audits: Array<{ actor: string | undefined; action: string; meta: Row }> = [];
const sent: Array<Row> = [];

vi.mock("../../src/config/prisma.js", () => ({ prisma: new Proxy({}, { get: (_t, key: string) => client[key] }) }));
vi.mock("../../src/config/tenant-context.js", () => ({ requireTenantContext: () => ({ orgId: "org-1", orgSlug: "acme" }) }));
vi.mock("../../src/services/plan-limits.service.js", () => ({
  isPlanningCapabilityAllowed: async (_org: string, cap: string) => Boolean(entitlements[cap]),
  getPlanningEntitlements: async () => ({ ...entitlements })
}));
vi.mock("../../src/services/planning.service.js", () => ({
  getPlanningSettings: async () => ({ workingDays: [1, 2, 3, 4, 5], defaultWeeklyCapacityHours: 40 })
}));
vi.mock("../../src/services/audit.service.js", () => ({
  audit: async (actor: string | undefined, action: string, _e: string, _id?: string, meta?: Row) => {
    audits.push({ actor, action, meta: meta ?? {} });
  }
}));
vi.mock("../../src/services/notify.service.js", () => ({
  dispatchNotification: async (args: Row) => {
    sent.push(args);
  }
}));
vi.mock("../../src/services/mail.service.js", () => ({ sendMail: vi.fn().mockResolvedValue({ ok: true, status: "SENT" }) }));

const svc = await import("../../src/services/payroll-lock.service.js");
const guard = await import("../../src/services/payroll-month-guard.service.js");
const exp = await import("../../src/services/payroll-export.service.js");

const d = (k: string) => new Date(`${k}T00:00:00.000Z`);
const at = (iso: string) => new Date(iso);
const NOW = at("2026-12-05T10:00:00Z"); // November 2026 is over everywhere
const ADMIN = { id: "admin", role: "ADMIN", name: "Ada Admin" };
const SUPER = { id: "super", role: "SUPER_ADMIN", name: "Sam Super" };
const MONTH = "2026-11";

function closedPunch(userId: string, date: string): Row {
  return { id: `rec-${userId}-${date}`, userId, workDate: d(date), punchInAt: at(`${date}T09:00:00Z`), punchOutAt: at(`${date}T17:00:00Z`), autoClosedAt: null, voidedAt: null };
}

beforeEach(() => {
  world = emptyWorld();
  world.attendanceRecord = [closedPunch("emp", "2026-11-03")];
  world.attendanceInsightDismissal = [];
  client = fakePrisma(world);
  audits.length = 0;
  sent.length = 0;
  Object.assign(entitlements, { leaveManagementEnabled: true, attendanceEnabled: true });
  Object.assign(world.settings, { attendanceEnabled: true, leaveEnabled: true, payrollLockEnabled: true });
  addUser(world, { id: "admin", role: "ADMIN", name: "Ada Admin" });
  addUser(world, { id: "super", role: "SUPER_ADMIN", name: "Sam Super" });
  addUser(world, { id: "mgr", role: "MANAGER", name: "Max Manager" });
  addUser(world, { id: "emp", role: "EMPLOYEE", name: "Eve", employeeCode: "E1", managerId: "mgr" });
  addType(world, { code: "PL", isPaid: true });
});

const lockRow = (month = MONTH) => world.payrollMonthLock!.find((l) => l.month === month);
const pendingLeave = () =>
  world.leaveRequest.push({ id: "lr-p", userId: "emp", leaveTypeId: "type-PL", startDate: d("2026-11-10"), endDate: d("2026-11-10"), startHalf: "FULL", endHalf: "FULL", status: "PENDING", days: 1, leaveYear: 2026 });

/** The month as the two-person flow leaves it: locked, its snapshot carrying who sent it. */
const twoPersonLocked = (month = MONTH) => {
  world.payrollMonthSnapshot!.push({ id: `snap-${month}`, month, version: 1, preparedById: "maker" });
  world.payrollMonthLock!.push({ id: `lock-${month}`, month, status: "LOCKED", version: 1, snapshotId: `snap-${month}` });
};
/** HRMS is set up here, with payroll switched off again, and so is the month lock. */
const payrollOffAgain = () => {
  world.settings.payrollLockEnabled = false;
  client.hrmsSettings = { findUnique: async () => ({ enabled: true, payrollEnabled: false }) };
};

/* ------------------------------------------------------------------ pure */

describe("pure rules", () => {
  it("a month is over only once its last day has ended at UTC-12", () => {
    expect(svc.monthIsOver(MONTH, at("2026-12-01T11:59:00Z"))).toBe(false);
    expect(svc.monthIsOver(MONTH, at("2026-12-01T12:00:00Z"))).toBe(true);
    expect(svc.monthIsOver("2026-12", NOW)).toBe(false);
  });

  it("the first working day skips weekends and holidays; the previous month rolls over January", () => {
    expect(svc.firstWorkingDay("2026-12", [1, 2, 3, 4, 5], () => false)).toBe("2026-12-01");
    expect(svc.firstWorkingDay("2026-12", [1, 2, 3, 4, 5], (k) => k === "2026-12-01")).toBe("2026-12-02");
    expect(svc.firstWorkingDay("2026-11", [1, 2, 3, 4, 5], () => false)).toBe("2026-11-02");
    expect(svc.previousMonthOf("2027-01")).toBe("2026-12");
    expect(svc.previousMonthOf("2026-12")).toBe("2026-11");
  });

  it("pending text reads naturally", () => {
    expect(svc.pendingText({ leave: 0, corrections: 0, lateMarks: 0, openPunches: 0, total: 0 })).toMatch(/^Nothing is waiting/);
    expect(svc.pendingText({ leave: 2, corrections: 0, lateMarks: 0, openPunches: 1, total: 3 })).toBe("3 items are still waiting: 2 leave requests and 1 open punch-out.");
    expect(svc.pendingText({ leave: 1, corrections: 0, lateMarks: 0, openPunches: 0, total: 1 })).toBe("1 item is still waiting: 1 leave request.");
  });

  it("the content hash is a stable SHA-256 over all three parts", () => {
    const h = svc.snapshotHash("{}", "a", "b");
    expect(h).toMatch(/^[0-9a-f]{64}$/);
    expect(svc.snapshotHash("{}", "a", "b")).toBe(h);
    expect(svc.snapshotHash("{}", "a", "c")).not.toBe(h);
  });

  it("only ADMIN and SUPER_ADMIN run payroll", () => {
    expect(["ADMIN", "SUPER_ADMIN"].every(svc.canRunPayroll)).toBe(true);
    expect(["MANAGER", "EMPLOYEE", "", null].some((r) => svc.canRunPayroll(r))).toBe(false);
  });
});

/* ------------------------------------------------------------------ the guard */

describe("the guard helper", () => {
  it("off = no query at all, so nothing existing changes", async () => {
    world.settings.payrollLockEnabled = false;
    client.payrollMonthLock = { findMany: async () => { throw new Error("must not be queried"); } };
    await expect(guard.assertMonthOpen("emp", "2026-11-10")).resolves.toBeUndefined();
    expect(await guard.lockedMonthsAmong(["2026-11"])).toEqual(new Set());
  });

  it("a month two people locked stays closed while payroll and the lock are switched off; one an admin locked alone opens, as before", async () => {
    twoPersonLocked();
    world.payrollMonthSnapshot!.push({ id: "alone", month: "2026-10", version: 1, preparedById: null });
    world.payrollMonthLock!.push({ id: "l-10", month: "2026-10", status: "LOCKED", version: 1, snapshotId: "alone" });
    // Two people are locking September right now; August was opened again.
    world.payrollMonthLock!.push({ id: "l-09", month: "2026-09", status: "LOCKED", version: 1, snapshotId: null, lockRequestedById: "maker" });
    world.payrollMonthLock!.push({ id: "l-08", month: "2026-08", status: "UNLOCKED", version: 2, snapshotId: null });
    payrollOffAgain();
    expect([...(await guard.lockedMonthsAmong(["2026-08", "2026-09", "2026-10", "2026-11"]))].sort()).toEqual(["2026-09", "2026-11"]);
    await expect(guard.assertMonthOpen("emp", "2026-11-10")).rejects.toMatchObject({ code: "PAYROLL_MONTH_LOCKED" });
    await expect(guard.assertMonthOpen("emp", "2026-11-10", { payrollLockEnabled: false })).rejects.toMatchObject({ code: "PAYROLL_MONTH_LOCKED" });
    await expect(guard.assertMonthOpen("emp", "2026-10-10")).resolves.toBeUndefined();
    world.settings.payrollLockEnabled = true;
    await expect(guard.assertMonthOpen("emp", "2026-10-10")).rejects.toMatchObject({ code: "PAYROLL_MONTH_LOCKED" });
  });

  it("fails closed: a read that fails refuses the change", async () => {
    client.payrollMonthLock = { findMany: async () => { throw new Error("db down"); } };
    await expect(guard.assertMonthOpen("emp", "2026-11-10")).rejects.toThrow("db down");
  });

  it("refuses any LOCKED month a span touches, with a 409 and the month", async () => {
    world.payrollMonthLock!.push({ id: "l", month: "2026-11", status: "LOCKED", version: 1, snapshotId: null });
    await expect(guard.assertMonthOpen("emp", "2026-11-30")).rejects.toMatchObject({ statusCode: 409, code: "PAYROLL_MONTH_LOCKED", details: { month: "2026-11" } });
    await expect(guard.assertRangeOpen("emp", "2026-10-28", "2026-12-02")).rejects.toMatchObject({ code: "PAYROLL_MONTH_LOCKED" });
    await expect(guard.assertRangeOpen("emp", "2026-12-01", "2026-12-02")).resolves.toBeUndefined();
    expect(guard.monthsBetweenKeys("2026-11-28", "2027-01-02")).toEqual(["2026-11", "2026-12", "2027-01"]);
    expect(guard.payrollMonthLabel("2026-11")).toBe("November 2026");
  });
});

/* ------------------------------------------------------------------ lock */

describe("locking", () => {
  it("needs the payroll role, the feature on, and the month over", async () => {
    await expect(svc.lockMonth({ id: "mgr", role: "MANAGER" }, MONTH, {}, NOW)).rejects.toMatchObject({ statusCode: 403 });
    await expect(svc.lockMonth({ id: "emp", role: "EMPLOYEE" }, MONTH, {}, NOW)).rejects.toMatchObject({ statusCode: 403 });
    await expect(svc.lockMonth(ADMIN, "2026-12", {}, NOW)).rejects.toMatchObject({ statusCode: 422, code: "PAYROLL_MONTH_NOT_OVER" });
    world.settings.payrollLockEnabled = false;
    await expect(svc.lockMonth(ADMIN, MONTH, {}, NOW)).rejects.toMatchObject({ statusCode: 409, code: "PAYROLL_LOCK_OFF" });
    expect(world.payrollMonthLock).toHaveLength(0);
  });

  it("stores an immutable snapshot, audits, tells the other admins, and the guard now refuses", async () => {
    const out = await svc.lockMonth(ADMIN, MONTH, {}, NOW);
    expect(out).toMatchObject({ version: 1, forced: false, state: { status: "LOCKED", version: 1, lockedBy: { id: "admin", name: "Ada Admin" }, contentHash: out.contentHash } });
    const snap = world.payrollMonthSnapshot![0];
    expect(snap).toMatchObject({ month: MONTH, version: 1, lockedById: "admin", forced: false, pendingItems: 0, contentHash: out.contentHash });
    expect(svc.snapshotHash(snap.report, snap.summaryCsv, snap.registerCsv)).toBe(snap.contentHash);
    expect(lockRow()).toMatchObject({ status: "LOCKED", version: 1, snapshotId: snap.id });
    expect(audits.find((a) => a.action === "attendance.payroll_month_locked")).toMatchObject({ actor: "admin", meta: { month: MONTH, version: 1, contentHash: out.contentHash, forced: false } });
    // Every payroll admin but the actor; never a manager or an employee.
    expect(sent.map((s) => s.userId)).toEqual(["super"]);
    expect(sent[0]).toMatchObject({ category: "attendance.payroll_lock", link: "/app/attendance/org", email: { templateKey: "attendance.payroll_lock", vars: { month: "November 2026", action: "locked", actor: "Ada Admin" } } });
    await expect(guard.assertMonthOpen("emp", "2026-11-03")).rejects.toMatchObject({ code: "PAYROLL_MONTH_LOCKED" });
    await expect(svc.lockMonth(SUPER, MONTH, {}, NOW)).rejects.toMatchObject({ statusCode: 409, code: "PAYROLL_MONTH_ALREADY_LOCKED" });
  });

  it("is blocked by pending items unless the admin chooses to lock anyway", async () => {
    pendingLeave();
    const refused = await svc.lockMonth(ADMIN, MONTH, {}, NOW).catch((e) => e);
    expect(refused).toMatchObject({ statusCode: 409, code: "PAYROLL_PENDING_ITEMS", details: { pending: { leave: 1, total: 1 } } });
    expect(refused.details.items[0]).toMatchObject({ kind: "LEAVE", id: "lr-p", link: "/app/attendance/team" });
    expect(world.payrollMonthLock).toHaveLength(0);
    const forced = await svc.lockMonth(ADMIN, MONTH, { force: true }, NOW);
    expect(forced).toMatchObject({ forced: true, state: { status: "LOCKED", forced: true, pendingAtLock: 1 } });
    expect(world.payrollMonthSnapshot![0]).toMatchObject({ forced: true, pendingItems: 1 });
    expect(audits.at(-1)!.meta).toMatchObject({ forced: true, pendingItems: 1 });
    expect(sent[0].body).toContain("Locked with 1 pending item(s).");
  });

  it("two admins locking at once produce exactly one lock", async () => {
    const results = await Promise.allSettled([svc.lockMonth(ADMIN, MONTH, {}, NOW), svc.lockMonth(SUPER, MONTH, {}, NOW), svc.lockMonth(ADMIN, MONTH, { force: true }, NOW)]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    for (const r of results.filter((x) => x.status === "rejected")) expect((r as PromiseRejectedResult).reason).toMatchObject({ statusCode: 409, code: "PAYROLL_MONTH_ALREADY_LOCKED" });
    expect(world.payrollMonthLock).toHaveLength(1);
    expect(world.payrollMonthSnapshot).toHaveLength(1);
    expect(audits.filter((a) => a.action === "attendance.payroll_month_locked")).toHaveLength(1);
  });

  it("two admins RE-locking an unlocked month at once also produce one lock", async () => {
    await svc.lockMonth(ADMIN, MONTH, {}, NOW);
    await svc.unlockMonth(ADMIN, MONTH, "A late leave approval for the 28th", NOW);
    const results = await Promise.allSettled([svc.lockMonth(ADMIN, MONTH, {}, NOW), svc.lockMonth(SUPER, MONTH, {}, NOW)]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(lockRow()).toMatchObject({ status: "LOCKED", version: 3 });
    expect(world.payrollMonthSnapshot!.map((s) => s.version).sort()).toEqual([1, 3]);
  });

  it("a failed snapshot write releases the claim, so the month is open again", async () => {
    const real = client.payrollMonthSnapshot;
    client.payrollMonthSnapshot = { ...real, create: async () => { throw new Error("disk full"); } };
    await expect(svc.lockMonth(ADMIN, MONTH, {}, NOW)).rejects.toThrow("disk full");
    expect(lockRow()!.status).toBe("UNLOCKED");
    expect(lockRow()!.snapshotId ?? null).toBeNull();
    expect(world.payrollMonthSnapshot).toHaveLength(0);
    await expect(guard.assertMonthOpen("emp", "2026-11-03")).resolves.toBeUndefined();
    client.payrollMonthSnapshot = real;
    await expect(svc.lockMonth(ADMIN, MONTH, {}, NOW)).resolves.toMatchObject({ version: 2 });
  });

  /**
   * The race the guards alone leave open: a write checks its guard BEFORE its own transaction, so one
   * that passed just before the claim can commit after it. Interleaved deterministically here: the
   * guard passes while the month is open, the claim lands, and the write commits right after the
   * lock's first read of the month's punches.
   */
  const commitDuringFirstPass = (write: () => void, everyPass = false) => {
    const real = client.attendanceRecord;
    let landed = false;
    client.attendanceRecord = {
      ...real,
      findMany: async (args: unknown) => {
        const rows = await real.findMany(args);
        if (lockRow()?.status === "LOCKED" && (everyPass || !landed)) {
          landed = true;
          write();
        }
        return rows;
      }
    };
  };
  const liveJson = async () => {
    const { report, register } = await exp.computePayrollMonth(MONTH, { now: NOW });
    return JSON.stringify({ report, register });
  };

  it("a write that passed its guard before the claim and commits during the snapshot is in the snapshot", async () => {
    const before = await liveJson();
    await expect(guard.assertMonthOpen("emp", "2026-11-04")).resolves.toBeUndefined();
    commitDuringFirstPass(() => world.attendanceRecord!.push(closedPunch("emp", "2026-11-04")));
    await svc.lockMonth(ADMIN, MONTH, { settleMs: 0 }, NOW);
    const snap = world.payrollMonthSnapshot![0];
    const after = await liveJson();
    expect(after).not.toBe(before);
    // The stored month is the month as it stands once the late write committed, not the first read.
    expect(snap.report).toBe(after);
  });

  it("a month that keeps changing is refused and the claim released, rather than locked mid-change", async () => {
    let n = 5;
    commitDuringFirstPass(() => world.attendanceRecord!.push(closedPunch("emp", `2026-11-${String(n++).padStart(2, "0")}`)), true);
    await expect(svc.lockMonth(ADMIN, MONTH, { settleMs: 0 }, NOW)).rejects.toMatchObject({ statusCode: 409, code: "PAYROLL_LOCK_CHANGED" });
    expect(lockRow()!.status).toBe("UNLOCKED");
    expect(world.payrollMonthSnapshot).toHaveLength(0);
  });

  it("a lock being taken fails closed; a claim a crash left behind can be taken over after a while", async () => {
    world.payrollMonthLock!.push({ id: "l", month: MONTH, status: "LOCKED", version: 1, snapshotId: null, lockedById: "super", lockedAt: at("2026-12-05T09:55:00Z") });
    await expect(svc.payrollExport(MONTH, { now: NOW })).rejects.toMatchObject({ statusCode: 409, code: "PAYROLL_MONTH_LOCKING" });
    await expect(guard.assertMonthOpen("emp", "2026-11-03")).rejects.toMatchObject({ code: "PAYROLL_MONTH_LOCKED" });
    expect((await svc.getLockState(MONTH, NOW)).status).toBe("LOCKING");
    await expect(svc.lockMonth(ADMIN, MONTH, {}, NOW)).rejects.toMatchObject({ code: "PAYROLL_MONTH_ALREADY_LOCKED" });
    const later = at("2026-12-05T10:06:00Z");
    await expect(svc.lockMonth(ADMIN, MONTH, {}, later)).resolves.toMatchObject({ version: 2 });
    expect(lockRow()).toMatchObject({ status: "LOCKED", version: 2, lockedById: "admin" });
  });
});

/* ------------------------------------------------------------------ export */

describe("exporting a locked month", () => {
  it("returns the snapshot byte for byte, whatever changed afterwards", async () => {
    await svc.lockMonth(ADMIN, MONTH, {}, NOW);
    const first = await svc.payrollExport(MONTH, { now: NOW });
    const snap = world.payrollMonthSnapshot![0];
    expect(first.summaryCsv).toBe(snap.summaryCsv);
    expect(first.registerCsv).toBe(snap.registerCsv);
    expect(first.lock).toMatchObject({ version: 1, lockedByName: "Ada Admin", contentHash: snap.contentHash });
    expect(first.summaryCsv).toContain("Status: LOCKED payroll month, snapshot version 1, locked by Ada Admin");

    // The data moves on underneath (directly, as a bypassed guard or a late import would).
    world.attendanceRecord!.push(closedPunch("emp", "2026-11-04"));
    world.leaveRequest.push({ id: "lr-a", userId: "emp", leaveTypeId: "type-PL", startDate: d("2026-11-05"), endDate: d("2026-11-05"), startHalf: "FULL", endHalf: "FULL", status: "APPROVED", days: 1, leaveYear: 2026 });
    const live = await exp.computePayrollMonth(MONTH, { now: at("2026-12-20T10:00:00Z") });
    expect(live.report.rows.find((r) => r.userId === "emp")).toMatchObject({ present: 2, leaveDays: 1 });

    const again = await svc.payrollExport(MONTH, { now: at("2026-12-20T10:00:00Z") });
    expect(again.summaryCsv).toBe(first.summaryCsv);
    expect(again.registerCsv).toBe(first.registerCsv);
    expect(JSON.stringify(again.report)).toBe(JSON.stringify(first.report));
    expect(again.report.rows.find((r) => r.userId === "emp")).toMatchObject({ present: 1, leaveDays: 0 });
  });

  it("keeps the saved figures of somebody whose account is no longer an employee's, and keeps them on the month when it is opened again and recounted", async () => {
    await svc.lockMonth(ADMIN, MONTH, {}, NOW);
    const first = await svc.payrollExport(MONTH, { now: NOW });
    Object.assign(world.users.find((u) => u.id === "emp")!, { accountType: "EXTERNAL" });

    const again = await svc.payrollExport(MONTH, { now: NOW });
    expect(again.summaryCsv).toBe(first.summaryCsv);
    expect(again.report.rows.find((r) => r.userId === "emp")).toMatchObject({ present: 1 });
    expect((await svc.payrollExport(MONTH, { now: NOW, employee: "E1" })).report.rows.map((r) => r.userId)).toEqual(["emp"]);

    await svc.unlockMonth(SUPER, MONTH, "A correction for November", NOW);
    expect((await svc.payrollExport(MONTH, { now: NOW })).report.rows.find((r) => r.userId === "emp")).toMatchObject({ present: 1 });
    expect(await exp.payrollLeftOut(MONTH)).toEqual([]);
    const relock = await svc.lockMonth(SUPER, MONTH, {}, NOW);
    expect(relock.state.history.map((h) => h.version)).toEqual([3, 1]);
    expect((await svc.payrollExport(MONTH, { now: NOW })).report.rows.map((r) => r.userId)).toContain("emp");
  });

  it("an open month that was never locked leaves an External person out, and names them; so does one whose last version is without them", async () => {
    Object.assign(world.users.find((u) => u.id === "emp")!, { accountType: "EXTERNAL" });
    expect((await svc.payrollExport(MONTH, { now: NOW })).report.rows.map((r) => r.userId)).not.toContain("emp");
    expect(await exp.payrollLeftOut(MONTH)).toEqual([{ userId: "emp", name: "Eve", wasLocked: false, external: true }]);

    await svc.lockMonth(SUPER, MONTH, {}, NOW);
    await svc.unlockMonth(SUPER, MONTH, "Another look at it", NOW);
    expect((await svc.payrollExport(MONTH, { now: NOW })).report.rows.map((r) => r.userId)).not.toContain("emp");
  });

  it("somebody of the last locked version who is not in the month any more is named before it is locked again; a system account never stays", async () => {
    await svc.lockMonth(ADMIN, MONTH, {}, NOW);
    await svc.unlockMonth(SUPER, MONTH, "A correction for November", NOW);
    Object.assign(world.users.find((u) => u.id === "emp")!, { accountType: "SYSTEM" });
    expect((await svc.payrollExport(MONTH, { now: NOW })).report.rows.map((r) => r.userId)).not.toContain("emp");
    expect(await exp.payrollLeftOut(MONTH)).toEqual([{ userId: "emp", name: "Eve", wasLocked: true, external: false }]);
  });

  it("a filtered export of a locked month is the snapshot's own rows, never live data", async () => {
    await svc.lockMonth(ADMIN, MONTH, {}, NOW);
    world.attendanceRecord!.push(closedPunch("emp", "2026-11-04"));
    const one = await svc.payrollExport(MONTH, { now: NOW, employee: "E1" });
    expect(one.report.rows.map((r) => r.userId)).toEqual(["emp"]);
    expect(one.report.totals.people).toBe(1);
    expect(one.report.rows[0].present).toBe(1);
    expect(one.register.rows.map((r) => r.userId)).toEqual(["emp"]);
    expect(one.summaryCsv).toContain("snapshot version 1");
  });

  it("flag off but the stored payroll switch on: the lock is still required (getLockState.enabled, the guard)", async () => {
    world.settings.payrollLockEnabled = false;
    client.hrmsSettings = { findUnique: async () => ({ enabled: true, payrollEnabled: true }) };
    expect((await svc.getLockState(MONTH, NOW)).enabled).toBe(true);
    world.payrollMonthLock!.push({ id: "l", month: MONTH, status: "LOCKED", version: 1, snapshotId: null });
    await expect(guard.assertMonthOpen("emp", "2026-11-10")).rejects.toMatchObject({ code: "PAYROLL_MONTH_LOCKED" });
    client.hrmsSettings = { findUnique: async () => ({ enabled: true, payrollEnabled: false }) };
    expect((await svc.getLockState(MONTH, NOW)).enabled).toBe(false);
  });

  it("feature off: a LOCKED row is ignored and the export is live, as before", async () => {
    await svc.lockMonth(ADMIN, MONTH, {}, NOW);
    world.settings.payrollLockEnabled = false;
    world.attendanceRecord!.push(closedPunch("emp", "2026-11-04"));
    const out = await svc.payrollExport(MONTH, { now: NOW });
    expect(out.lock).toBeNull();
    expect(out.report.rows.find((r) => r.userId === "emp")!.present).toBe(2);
    expect((await svc.getLockState(MONTH, NOW)).enabled).toBe(false);
  });
});

/* ------------------------------------------------------------------ unlock */

describe("unlocking", () => {
  beforeEach(async () => {
    await svc.lockMonth(ADMIN, MONTH, {}, NOW);
    audits.length = 0;
    sent.length = 0;
  });

  it("needs the payroll role and a reason of 5-500 characters", async () => {
    await expect(svc.unlockMonth({ id: "mgr", role: "MANAGER" }, MONTH, "A good reason", NOW)).rejects.toMatchObject({ statusCode: 403 });
    for (const bad of [undefined, "", "   ", "abcd", "x".repeat(501)]) {
      await expect(svc.unlockMonth(SUPER, MONTH, bad, NOW)).rejects.toMatchObject({ statusCode: 422, code: "PAYROLL_UNLOCK_REASON_REQUIRED" });
    }
    expect(lockRow()!.status).toBe("LOCKED");
    expect(audits).toHaveLength(0);
  });

  it("bumps the version, audits who and why, tells the other admins, keeps the old snapshot, reopens the month", async () => {
    const state = await svc.unlockMonth(SUPER, MONTH, "  A late leave approval for the 28th  ", NOW);
    expect(state).toMatchObject({ status: "OPEN", version: 2, lockedBy: null, lastUnlock: { by: { id: "super", name: "Sam Super" }, reason: "A late leave approval for the 28th" } });
    expect(audits).toEqual([{ actor: "super", action: "attendance.payroll_month_unlocked", meta: expect.objectContaining({ month: MONTH, fromVersion: 1, toVersion: 2, reason: "A late leave approval for the 28th" }) }]);
    expect(sent.map((s) => s.userId)).toEqual(["admin"]);
    expect(sent[0]).toMatchObject({ category: "attendance.payroll_lock", email: { vars: { action: "unlocked", actor: "Sam Super", reason: "A late leave approval for the 28th" } } });
    expect(world.payrollMonthSnapshot).toHaveLength(1);
    expect(state.history).toHaveLength(1);
    await expect(guard.assertMonthOpen("emp", "2026-11-03")).resolves.toBeUndefined();
    expect((await svc.payrollExport(MONTH, { now: NOW })).lock).toBeNull();
    await expect(svc.unlockMonth(SUPER, MONTH, "Again, by mistake", NOW)).rejects.toMatchObject({ statusCode: 409, code: "PAYROLL_MONTH_NOT_LOCKED" });

    // Re-locking writes a NEW snapshot beside the old one.
    world.attendanceRecord!.push(closedPunch("emp", "2026-11-04"));
    const relock = await svc.lockMonth(SUPER, MONTH, {}, NOW);
    expect(relock.version).toBe(3);
    expect(relock.state.history.map((h) => h.version)).toEqual([3, 1]);
    expect(relock.state.history[0].contentHash).not.toBe(relock.state.history[1].contentHash);
  });
});

/* ------------------------------------------------------------------ ready notice */

describe("the 'last month is ready' notice", () => {
  const DEC1 = at("2026-12-01T10:00:00Z"); // Tuesday, the first working day of December

  it("goes to each payroll admin once, from 9:00 on the first working day, with the pending count", async () => {
    pendingLeave();
    expect(await svc.runPayrollReadyNotice(at("2026-12-01T08:30:00Z"))).toBe(0);
    expect(await svc.runPayrollReadyNotice(DEC1)).toBe(2);
    expect(sent.map((s) => s.userId).sort()).toEqual(["admin", "super"]);
    expect(sent[0]).toMatchObject({
      category: "attendance.payroll_ready",
      title: "November 2026 is ready for payroll review",
      link: "/app/attendance/org",
      email: { templateKey: "attendance.payroll_ready", vars: { month: "November 2026", pendingCount: 1, pendingText: "1 item is still waiting: 1 leave request." } }
    });
    expect(await svc.runPayrollReadyNotice(at("2026-12-01T11:00:00Z"))).toBe(0);
    expect(sent).toHaveLength(2);
  });

  it("flag off but the stored payroll switch on: the ready notice still goes out", async () => {
    world.settings.payrollLockEnabled = false;
    client.hrmsSettings = { findUnique: async () => ({ enabled: true, payrollEnabled: true }) };
    expect(await svc.runPayrollReadyNotice(DEC1)).toBe(2);
  });

  it("waits for the first working day after a holiday", async () => {
    world.holidayCalendar.push({ id: "cal", isDefault: true });
    world.holiday.push({ id: "h", calendarId: "cal", date: d("2026-12-01"), name: "Founders", isOptional: false });
    expect(await svc.runPayrollReadyNotice(DEC1)).toBe(0);
    expect(await svc.runPayrollReadyNotice(at("2026-12-02T10:00:00Z"))).toBe(2);
  });

  it("says nothing while the feature is off, or for a month already locked", async () => {
    world.settings.payrollLockEnabled = false;
    expect(await svc.runPayrollReadyNotice(DEC1)).toBe(0);
    world.settings.payrollLockEnabled = true;
    await svc.lockMonth(ADMIN, MONTH, {}, NOW);
    sent.length = 0;
    expect(await svc.runPayrollReadyNotice(DEC1)).toBe(0);
    expect(sent).toHaveLength(0);
  });
});
