/**
 * HRMS phase 7, Task 3: the two-person lock (plan 7 D4, D15, D16, D17), through the REAL lock flow
 * (services/hr-payroll/payroll-lock-flow.ts) and the REAL payroll-lock.service.ts claim, settle and bind, against the
 * in-memory tenant of hr-change-world.ts (conditional writes and UNIQUE keys as MySQL has them).
 *
 * Mocked: the month's figures (computePayrollMonth: tests set the rows), the HRMS switches, the attendance settings, and
 * the notification pipeline (dispatch captured; nothing is ever sent). All people are invented.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AppError } from "../../src/middleware/error.js";
import { actorOf, fakeCompute, fakeMonth, MONTH, NOW, payrollRow, payrollWorld, PEOPLE, type FakeMonth } from "../helpers/hr-payroll-lock-fixtures.js";
import type { HrChangeWorld } from "../helpers/hr-change-world.js";
import { runInTenant } from "../helpers/tenant-context.js";

const state = vi.hoisted(() => ({ moduleOn: true, fallback: false, lockFlag: true, month: null as unknown, sent: [] as Array<Record<string, any>> }));

vi.mock("../../src/services/hrms-settings.service.js", () => ({
  assertHrmsModuleEnabled: vi.fn(async () => {
    if (!state.moduleOn) {
      const { AppError: E } = await import("../../src/middleware/error.js");
      throw new E(403, "Payroll is switched off for this workspace.", { code: "HRMS_MODULE_OFF" });
    }
    return {};
  }),
  getHrmsSettings: vi.fn(async () => ({ checkerFallbackToSuperAdmin: state.fallback, includeBankInPayrollExport: false })),
  isHrmsModuleOn: vi.fn(async () => state.moduleOn)
}));
vi.mock("../../src/services/attendance-settings.service.js", async (orig) => ({
  ...(await orig<object>()),
  getAttendanceSettings: vi.fn(async () => ({ payrollLockEnabled: state.lockFlag, attendanceEnabled: true, leaveEnabled: true }))
}));
vi.mock("../../src/services/leave-capacity.service.js", async (orig) => ({ ...(await orig<object>()), attendanceOrLeaveOn: vi.fn(async () => true) }));
vi.mock("../../src/services/planning.service.js", async (orig) => ({ ...(await orig<object>()), getPlanningSettings: vi.fn(async () => ({ workingDays: [1, 2, 3, 4, 5] })) }));
vi.mock("../../src/services/payroll-export.service.js", async (orig) => ({
  ...(await orig<object>()),
  computePayrollMonth: vi.fn(async (month: string) => fakeCompute(state.month as FakeMonth)(month))
}));
vi.mock("../../src/services/notify.service.js", async (orig) => ({
  ...(await orig<object>()),
  dispatchNotification: vi.fn(async (args: Record<string, any>) => {
    state.sent.push(args);
  })
}));
vi.mock("../../src/services/hr-change/notices.js", () => ({
  noticeChangeRequested: vi.fn(async () => undefined),
  noticeChangeDecided: vi.fn(async () => undefined),
  noticeSubject: vi.fn(async () => undefined)
}));

const flow = await import("../../src/services/hr-payroll/payroll-lock-flow.js");
const lockSvc = await import("../../src/services/payroll-lock.service.js");

let world: HrChangeWorld;
let client: Record<string, any>;
let month: FakeMonth;

const run = <T>(fn: () => Promise<T>) => runInTenant(client as never, fn, "org-1");
const send = (who: Parameters<typeof actorOf>[0] = "meera", body: unknown = {}, now = NOW) => run(() => flow.requestPayrollLock(actorOf(who), MONTH, body, now));
const approve = (who: Parameters<typeof actorOf>[0], reviewHash: string, now = NOW, role?: string) =>
  run(() => flow.approvePayrollLock(actorOf(who, role), MONTH, { reviewHash }, now));
const lockRow = () => world.payrollMonthLock.find((r) => r.month === MONTH);
const audits = (action: string) => world.auditLog.filter((a) => a.action === action);

async function refusedWith(p: Promise<unknown>): Promise<AppError> {
  const error = await p.then(
    () => null,
    (e: unknown) => e
  );
  expect(error, "expected a refusal").toBeInstanceOf(AppError);
  return error as AppError;
}

beforeEach(() => {
  ({ world, client } = payrollWorld());
  month = fakeMonth();
  Object.assign(state, { moduleOn: true, fallback: false, lockFlag: true, month, sent: [] });
  // The stored GlobalAttendanceSettings.payrollLockEnabled, which the HR world does not model.
  client.globalAttendanceSettings = {
    upsert: async (args: { update: { payrollLockEnabled?: boolean } }) => {
      if (args.update.payrollLockEnabled !== undefined) state.lockFlag = args.update.payrollLockEnabled;
      return {};
    }
  };
});

describe("send for lock approval (D4)", () => {
  it("Meera (HR) sends November for lock approval: the request stores the review hash, force and note; the HR_ADMIN is told", async () => {
    const view = await send("meera", { force: false, note: "Checked the joiners twice." });
    const row = lockRow()!;
    expect(row).toMatchObject({ status: "UNLOCKED", version: 0, lockRequestedById: "meera", lockForce: false, lockNote: "Checked the joiners twice.", lockReviewStaleAt: null });
    expect(row.lockReviewHash).toMatch(/^[0-9a-f]{64}$/);
    expect(view).toMatchObject({ state: "LOCK_REQUESTED", lockRequest: { requestedBy: { id: "meera", name: "Meera Test" }, reviewHash: row.lockReviewHash, note: "Checked the joiners twice." } });
    expect(view.can).toMatchObject({ cancelRequest: true, approveLock: false, sendForLock: false });

    // Audited with counts and flags only: never the note.
    const [a] = audits("hr.payroll_lock_requested");
    expect(a.metadata).toEqual({ month: MONTH, force: false, rows: 5, newPeople: 0, leavers: 0 });
    expect(JSON.stringify(world.auditLog)).not.toContain("joiners twice");

    // Every eligible checker (the two HR admins), never the requester; fixed-copy email, no note.
    await vi.waitFor(() => expect(state.sent.map((s) => s.userId).sort()).toEqual(["hana", "kiran"]));
    const [n] = state.sent;
    expect(n).toMatchObject({ category: "hr.payroll_action", link: `/app/people/payroll/${MONTH}`, body: "Meera Test sent November 2026 for lock approval." });
    expect(n.email.vars).toEqual({ name: expect.any(String), subject: "Payroll for November 2026 is waiting for your approval", message: "Open TimeSphere to check it." });
    expect(JSON.stringify(state.sent)).not.toContain("joiners twice");
  });

  it("pending items refuse the send unless force; the details match the existing PAYROLL_PENDING_ITEMS", async () => {
    month.pending = 2;
    const refused = await refusedWith(send());
    expect(refused).toMatchObject({ statusCode: 409, code: "PAYROLL_PENDING_ITEMS", details: { pending: { leave: 2, corrections: 0, lateMarks: 0, openPunches: 0, total: 2 }, items: [] } });
    expect(world.payrollMonthLock).toEqual([]);
    await send("meera", { force: true });
    expect(lockRow()).toMatchObject({ lockForce: true, lockRequestedById: "meera" });
  });

  it("refuses a month that is not over, a locked month, the module off and a caller without hr:payroll", async () => {
    expect(await refusedWith(run(() => flow.requestPayrollLock(actorOf("meera"), "2026-12", {}, NOW)))).toMatchObject({ statusCode: 422, code: "PAYROLL_MONTH_NOT_OVER" });
    expect(await refusedWith(run(() => flow.requestPayrollLock(actorOf("ada"), MONTH, {}, NOW)))).toMatchObject({ statusCode: 403, code: "HR_PAYROLL_FORBIDDEN" });
    state.moduleOn = false;
    expect(await refusedWith(send())).toMatchObject({ statusCode: 403, code: "HRMS_MODULE_OFF" });
    state.moduleOn = true;
    world.payrollMonthLock.push({ id: "l", month: MONTH, status: "LOCKED", version: 1, snapshotId: "s", lockRequestedById: null });
    expect(await refusedWith(send())).toMatchObject({ statusCode: 409, code: "PAYROLL_MONTH_ALREADY_LOCKED" });
  });

  it("two sends at once: one request, the other 409 PAYROLL_LOCK_REQUEST_EXISTS", async () => {
    const results = await Promise.allSettled([send("meera"), send("kiran")]);
    const ok = results.filter((r) => r.status === "fulfilled");
    const failed = results.filter((r): r is PromiseRejectedResult => r.status === "rejected");
    expect(ok).toHaveLength(1);
    expect(failed).toHaveLength(1);
    expect(failed[0].reason).toMatchObject({ statusCode: 409, code: "PAYROLL_LOCK_REQUEST_EXISTS" });
    expect(world.payrollMonthLock).toHaveLength(1);
    // And again on an existing UNLOCKED row (a cancelled first request): the conditional update, not the insert.
    await run(() => flow.cancelPayrollLockRequest(actorOf(lockRow()!.lockRequestedById === "meera" ? "meera" : "kiran"), MONTH, NOW));
    const again = await Promise.allSettled([send("meera"), send("kiran")]);
    expect(again.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect((again.find((r) => r.status === "rejected") as PromiseRejectedResult).reason).toMatchObject({ code: "PAYROLL_LOCK_REQUEST_EXISTS" });
  });
});

describe("the lock is required while the module is on (D2)", () => {
  it("module on + the stored flag false: the lock is still enforced; sending turns the stored flag on (audited) so the write guards honour it", async () => {
    state.lockFlag = false;
    expect(await run(() => lockSvc.isPayrollLockRequired())).toBe(true);
    const view = await send();
    expect(state.lockFlag).toBe(true);
    expect(audits("hr.payroll_lock_enforced")[0]).toMatchObject({ actorId: "meera", metadata: { payrollLockEnabled: { from: false, to: true } } });
    // An approval with the flag switched off underneath it (stored data out of step) turns it back on and locks.
    state.lockFlag = false;
    const locked = await approve("kiran", view.lockRequest!.reviewHash);
    expect(locked).toMatchObject({ state: "LOCKED", version: 1 });
    expect(state.lockFlag).toBe(true);
    // Module off (its stored switch off) and the flag off: not required (today's behaviour).
    state.moduleOn = false;
    state.lockFlag = false;
    world.hrmsSettings[0].payrollEnabled = false;
    expect(await run(() => lockSvc.isPayrollLockRequired())).toBe(false);
  });

  it("module on + the stored flag false: a write into a LOCKED month is 409, and the legacy export serves the snapshot", async () => {
    const view = await send();
    await approve("kiran", view.lockRequest!.reviewHash);
    // The stored flag goes out of step (an old tenant, a restore): every reader still honours the lock.
    state.lockFlag = false;
    const flagOff = { payrollLockEnabled: false };
    const guard = await import("../../src/services/payroll-month-guard.service.js");
    expect(await refusedWith(run(() => guard.assertMonthOpen("asha", "2026-11-12", flagOff)))).toMatchObject({ statusCode: 409, code: "PAYROLL_MONTH_LOCKED" });
    expect(await refusedWith(run(() => guard.assertRangeOpen("asha", "2026-10-30", "2026-11-02", flagOff)))).toMatchObject({ code: "PAYROLL_MONTH_LOCKED" });
    expect(await run(() => guard.lockedMonthsAmong(["2026-10", "2026-11"], flagOff))).toEqual(new Set(["2026-11"]));
    // The legacy /api/leave/payroll export: the locked snapshot, never live figures.
    month.rows = month.rows.map((r) => (r.userId === "asha" ? { ...r, lossOfPayDays: 3, payableDays: 27 } : r));
    const calls = month.calls;
    const out = await run(() => lockSvc.payrollExport(MONTH, { now: NOW }));
    expect(out.lock).toMatchObject({ version: 1 });
    expect(month.calls).toBe(calls);
    expect(out.report.rows.find((r) => r.userId === "asha")).toMatchObject({ lossOfPayDays: 0, payableDays: 30 });
    // The payroll switch off as well (the module off): two people locked this month, so it stays closed. Another one is open.
    world.hrmsSettings[0].payrollEnabled = false;
    expect(await refusedWith(run(() => guard.assertMonthOpen("asha", "2026-11-12", flagOff)))).toMatchObject({ code: "PAYROLL_MONTH_LOCKED" });
    await run(() => guard.assertMonthOpen("asha", "2026-10-12", flagOff));
  });

  it("self-heal: payrollModeOf with the module on turns the stored flag on, audited with no person", async () => {
    state.lockFlag = false;
    const access = await import("../../src/services/hr-payroll/payroll-access.js");
    expect(await run(() => access.payrollModeOf())).toEqual({ hrms: true });
    expect(state.lockFlag).toBe(true);
    const [healed, ...more] = audits("hr.payroll_lock_enforced");
    expect(more).toEqual([]);
    expect(healed.metadata).toEqual({ payrollLockEnabled: { from: false, to: true } });
    expect(Object.keys(PEOPLE)).not.toContain(healed.actorId);
    // Already on: nothing written again.
    await run(() => access.payrollModeOf());
    expect(audits("hr.payroll_lock_enforced")).toHaveLength(1);
    // Module off: never touched.
    state.moduleOn = false;
    state.lockFlag = false;
    expect(await run(() => access.payrollModeOf())).toEqual({ hrms: false });
    expect(state.lockFlag).toBe(false);
  });

  it("an approver-only checker meeting pending items gets counts only; an hr:payroll checker gets the items", async () => {
    const view = await send();
    month.pending = 2;
    const approverOnly = { ...actorOf("kiran"), permissions: ["hr:view", "hr:approve"] };
    const counted = await refusedWith(run(() => flow.approvePayrollLock(approverOnly, MONTH, { reviewHash: view.lockRequest!.reviewHash }, NOW)));
    expect(counted).toMatchObject({ statusCode: 409, code: "PAYROLL_PENDING_ITEMS", details: { pending: { total: 2 } } });
    expect(counted.details).not.toHaveProperty("items");
    const full = await refusedWith(approve("hana", view.lockRequest!.reviewHash));
    expect(full.details).toHaveProperty("items");
    expect(lockRow()).toMatchObject({ status: "UNLOCKED", snapshotId: null });
  });
});

describe("approve and lock (D4)", () => {
  it("the requester cannot approve, even as SUPER_ADMIN: 403 HR_PAYROLL_SELF_APPROVE", async () => {
    const view = await run(() => flow.requestPayrollLock(actorOf("root"), MONTH, {}, NOW));
    const hash = view.lockRequest!.reviewHash;
    // Root sends as SUPER_ADMIN (who holds hr:payroll and hr:approve) and tries to approve their own request.
    state.fallback = true;
    expect(view.approveRefusal).toEqual({ code: "HR_PAYROLL_SELF_APPROVE", message: "Someone else must approve the lock you asked for." });
    expect(await refusedWith(approve("root", hash))).toMatchObject({ statusCode: 403, code: "HR_PAYROLL_SELF_APPROVE" });
    // Re-cased id: still the requester.
    const recased = { ...actorOf("root"), id: "ROOT" };
    expect(await refusedWith(run(() => flow.approvePayrollLock(recased, MONTH, { reviewHash: hash }, NOW)))).toMatchObject({ code: "HR_PAYROLL_SELF_APPROVE" });
    expect(lockRow()).toMatchObject({ status: "UNLOCKED", snapshotId: null });
    // Not an approver at all.
    expect(await refusedWith(approve("meera", hash))).toMatchObject({ statusCode: 403, code: "HR_PAYROLL_NOT_CHECKER" });
    expect(world.payrollMonthSnapshot).toEqual([]);
  });

  it("a SUPER_ADMIN approves only with the fallback setting on and no other hr:approve holder", async () => {
    const hash = (await send()).lockRequest!.reviewHash;
    expect(await refusedWith(approve("root", hash))).toMatchObject({ statusCode: 403, code: "HR_FALLBACK_OFF" });
    state.fallback = true;
    expect(await refusedWith(approve("root", hash))).toMatchObject({ statusCode: 403, code: "HR_FALLBACK_NOT_NEEDED" });
    // Nobody else can: the fallback holds.
    world.user = world.user.filter((u) => !["kiran", "hana"].includes(u.id));
    world.userRole = world.userRole.filter((u) => !["kiran", "hana"].includes(u.userId));
    const locked = await approve("root", hash);
    expect(locked).toMatchObject({ state: "LOCKED", version: 1 });
  });

  it("the HR_ADMIN approves: one snapshot version 1, preparedById Meera, the request columns cleared, hr.payroll_month_locked written", async () => {
    const hash = (await send("meera", { note: "Two joiners." })).lockRequest!.reviewHash;
    state.sent.length = 0;
    const view = await approve("kiran", hash);
    expect(view).toMatchObject({ state: "LOCKED", version: 1, lockedBy: { id: "kiran" }, lockRequest: null });
    expect(world.payrollMonthSnapshot).toHaveLength(1);
    const snap = world.payrollMonthSnapshot[0];
    expect(snap).toMatchObject({ month: MONTH, version: 1, lockedById: "kiran", preparedById: "meera", rowCount: 5 });
    expect(lockRow()).toMatchObject({
      status: "LOCKED",
      version: 1,
      snapshotId: snap.id,
      lockedById: "kiran",
      lockRequestedById: null,
      lockRequestedAt: null,
      lockReviewHash: null,
      lockForce: false,
      lockNote: null,
      lockReviewStaleAt: null
    });
    const [a] = audits("hr.payroll_month_locked");
    expect(a).toMatchObject({ actorId: "kiran", entityId: MONTH });
    expect(a.metadata).toEqual({ month: MONTH, version: 1, snapshotId: snap.id, contentHash: snap.contentHash, preparedById: "meera", forced: false, viaFallback: false });
    expect(audits("attendance.payroll_month_locked")).toEqual([]);
    expect(view.versions).toEqual([expect.objectContaining({ version: 1, lockedBy: expect.objectContaining({ id: "kiran" }), preparedBy: expect.objectContaining({ id: "meera" }) })]);

    // The outcome notice: the requester and the payroll team, never the checker; the email has no figures.
    await vi.waitFor(() => expect(state.sent.length).toBeGreaterThan(0));
    await vi.waitFor(() => expect(state.sent.map((s) => s.userId).sort()).toEqual(["hana", "meera", "root"]));
    expect(state.sent.every((s) => s.category === "hr.payroll" && s.email.vars.subject === "Payroll for November 2026 was locked")).toBe(true);
    expect(state.sent.some((s) => s.category === "attendance.payroll_lock")).toBe(false);
  });

  it("a write that lands during the settle changes the hash: 409 PAYROLL_CHANGED_SINCE_REVIEW, the claim released, the request marked stale; resend clears it", async () => {
    const hash = (await send()).lockRequest!.reviewHash;
    // An attendance write committed after the request: every approval computation sees it.
    month.onCompute = () => {
      month.rows[0] = payrollRow("asha", "Asha Test", "E001", { lossOfPayDays: 0.5, payableDays: 29.5 });
    };
    const refused = await refusedWith(approve("kiran", hash));
    expect(refused).toMatchObject({ statusCode: 409, code: "PAYROLL_CHANGED_SINCE_REVIEW", message: "The figures changed after this was sent for approval. Ask for it to be sent again." });
    // Released back exactly as it was: UNLOCKED, version 0, no locker; the request kept, marked stale.
    expect(lockRow()).toMatchObject({ status: "UNLOCKED", version: 0, lockedById: null, lockedAt: null, snapshotId: null, lockRequestedById: "meera", lockReviewHash: hash });
    expect(lockRow()!.lockReviewStaleAt).toEqual(NOW);
    expect(world.payrollMonthSnapshot).toEqual([]);
    // A stale request cannot be approved again as it stands.
    expect(await refusedWith(approve("kiran", hash))).toMatchObject({ code: "PAYROLL_CHANGED_SINCE_REVIEW" });
    // Only the requester re-sends.
    expect(await refusedWith(run(() => flow.resendPayrollLockRequest(actorOf("kiran"), MONTH, {}, NOW)))).toMatchObject({ statusCode: 403, code: "HR_PAYROLL_NOT_REQUESTER" });
    const resent = await run(() => flow.resendPayrollLockRequest(actorOf("meera"), MONTH, {}, NOW));
    expect(resent.lockRequest).toMatchObject({ stale: false });
    expect(resent.lockRequest!.reviewHash).not.toBe(hash);
    const locked = await approve("kiran", resent.lockRequest!.reviewHash);
    // The first lock is still version 1 (the released claim left no gap).
    expect(locked).toMatchObject({ state: "LOCKED", version: 1 });
  });

  it("a stale body hash is 409 PAYROLL_LOCK_REQUEST_CHANGED; a 15-day-old request is 409 PAYROLL_LOCK_REQUEST_EXPIRED", async () => {
    const hash = (await send()).lockRequest!.reviewHash;
    expect(await refusedWith(approve("kiran", "0".repeat(64)))).toMatchObject({ statusCode: 409, code: "PAYROLL_LOCK_REQUEST_CHANGED" });
    lockRow()!.lockRequestedAt = new Date(NOW.getTime() - 15 * 86_400_000);
    expect(await refusedWith(approve("kiran", hash))).toMatchObject({ statusCode: 409, code: "PAYROLL_LOCK_REQUEST_EXPIRED" });
    expect(lockRow()).toMatchObject({ status: "UNLOCKED", snapshotId: null });
    // A refreshed request (send again) restarts the clock.
    const resent = await run(() => flow.resendPayrollLockRequest(actorOf("meera"), MONTH, {}, NOW));
    expect(resent.lockRequest).toMatchObject({ expired: false, daysWaiting: 0 });
  });

  it("two approvals at once: one lock, the other 409; approve against cancel: exactly one wins", async () => {
    const hash = (await send()).lockRequest!.reviewHash;
    const both = await Promise.allSettled([approve("kiran", hash), approve("hana", hash)]);
    expect(both.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect((both.find((r) => r.status === "rejected") as PromiseRejectedResult).reason).toMatchObject({ statusCode: 409, code: "PAYROLL_MONTH_ALREADY_LOCKED" });
    expect(world.payrollMonthSnapshot).toHaveLength(1);
    expect(audits("hr.payroll_month_locked")).toHaveLength(1);

    // Approve against cancel, on a fresh month.
    ({ world, client } = payrollWorld());
    const hash2 = (await send()).lockRequest!.reviewHash;
    const race = await Promise.allSettled([approve("kiran", hash2), run(() => flow.cancelPayrollLockRequest(actorOf("meera"), MONTH, NOW))]);
    const won = race.filter((r) => r.status === "fulfilled");
    expect(won).toHaveLength(1);
    const lost = (race.find((r) => r.status === "rejected") as PromiseRejectedResult).reason as AppError;
    expect(lost.statusCode).toBe(409);
    expect(["PAYROLL_MONTH_ALREADY_LOCKED", "PAYROLL_LOCK_REQUEST_CHANGED"]).toContain(lost.code);
    const row = lockRow()!;
    if (row.status === "LOCKED") expect(world.payrollMonthSnapshot).toHaveLength(1);
    else expect(row).toMatchObject({ lockRequestedById: null, snapshotId: null });

    // And the cancel-first order, deterministically: the approval finds nothing to claim.
    ({ world, client } = payrollWorld());
    const hash3 = (await send()).lockRequest!.reviewHash;
    await run(() => flow.cancelPayrollLockRequest(actorOf("meera"), MONTH, NOW));
    expect(await refusedWith(approve("kiran", hash3))).toMatchObject({ statusCode: 409, code: "PAYROLL_LOCK_REQUEST_CHANGED" });
    expect(world.payrollMonthSnapshot).toEqual([]);
  });

  it("send back stores the reason for the requester in-app only (never audited or mailed); cancel clears the request", async () => {
    await send();
    expect(await refusedWith(run(() => flow.sendBackPayrollLock(actorOf("meera"), MONTH, { reason: "Recheck the leavers." }, NOW)))).toMatchObject({ code: "HR_PAYROLL_NOT_CHECKER" });
    state.sent.length = 0;
    const view = await run(() => flow.sendBackPayrollLock(actorOf("kiran"), MONTH, { reason: "Recheck the leavers." }, NOW));
    expect(view).toMatchObject({ state: "OPEN", lockRequest: null, sentBack: { by: { id: "kiran" }, reason: "Recheck the leavers." } });
    expect(lockRow()).toMatchObject({ lockRequestedById: null, lockReviewHash: null, lockSentBackById: "kiran", lockSentBackReason: "Recheck the leavers." });
    expect(audits("hr.payroll_lock_sent_back")[0].metadata).toEqual({ month: MONTH });
    expect(JSON.stringify(world.auditLog)).not.toContain("Recheck");
    await vi.waitFor(() => expect(state.sent.map((s) => s.userId).sort()).toEqual(["hana", "meera", "root"]));
    expect(JSON.stringify(state.sent)).not.toContain("Recheck");
    // The requester's own view shows why; a checker without hr:payroll would not see it.
    const mine = await run(() => import("../../src/services/hr-payroll/payroll-month-views.js").then((v) => v.getPayrollMonthView(actorOf("meera"), MONTH, NOW)));
    expect(mine.sentBack).toMatchObject({ reason: "Recheck the leavers." });

    // Sending again clears the send-back; cancel (works with the module off) clears the request.
    await send();
    expect(lockRow()).toMatchObject({ lockSentBackReason: null, lockSentBackById: null });
    state.moduleOn = false;
    expect(await refusedWith(run(() => flow.cancelPayrollLockRequest(actorOf("kiran"), MONTH, NOW)))).toMatchObject({ code: "HR_PAYROLL_NOT_REQUESTER" });
    const cancelled = await run(() => flow.cancelPayrollLockRequest(actorOf("meera"), MONTH, NOW));
    expect(cancelled).toMatchObject({ state: "OPEN", lockRequest: null });
    expect(audits("hr.payroll_lock_cancelled")[0].metadata).toEqual({ month: MONTH });
    expect(await refusedWith(run(() => flow.cancelPayrollLockRequest(actorOf("meera"), MONTH, NOW)))).toMatchObject({ code: "PAYROLL_LOCK_REQUEST_CHANGED" });
  });

  it("version 0 rows never show in the version history; the first real lock is version 1", async () => {
    await send();
    expect(lockRow()).toMatchObject({ version: 0 });
    const state0 = await run(() => lockSvc.getLockState(MONTH, NOW));
    expect(state0).toMatchObject({ status: "OPEN", version: 0, lockedBy: null, history: [] });
    const hash = lockRow()!.lockReviewHash;
    const view = await approve("hana", hash);
    expect(view.versions.map((v) => v.version)).toEqual([1]);
    expect((await run(() => lockSvc.getLockState(MONTH, NOW))).history.map((h) => h.version)).toEqual([1]);
  });

  it("module off: lockMonth and unlockMonth behave exactly as before, with the attendance.* actions and tellAdmins", async () => {
    state.moduleOn = false;
    const ada = { id: "ada", role: "ADMIN", name: "Ada Test" };
    const out = await run(() => lockSvc.lockMonth(ada, MONTH, { settleMs: 1 }, NOW));
    expect(out).toMatchObject({ version: 1, forced: false });
    expect(world.payrollMonthSnapshot[0].preparedById).toBeNull();
    expect(audits("attendance.payroll_month_locked")).toHaveLength(1);
    expect(audits("hr.payroll_month_locked")).toEqual([]);
    await run(() => lockSvc.unlockMonth({ id: "root", role: "SUPER_ADMIN", name: "Root Test" }, MONTH, "A late leave approval", NOW));
    expect(lockRow()).toMatchObject({ status: "UNLOCKED", version: 2 });
    expect(audits("attendance.payroll_month_unlocked")).toHaveLength(1);
    expect(state.sent.every((s) => s.category === "attendance.payroll_lock")).toBe(true);
    // The ADMIN rule still holds on the legacy path.
    expect(await refusedWith(run(() => lockSvc.lockMonth({ id: "kiran", role: "HR_ADMIN" }, MONTH, {}, NOW)))).toMatchObject({ statusCode: 403 });
  });
});

describe("the ready notice (D17)", () => {
  it("module on: the payroll team hears it under hr.payroll_action with a fixed-copy email; ADMIN does not", async () => {
    // The two tables the notice reads that the HR world does not model.
    client.holidayCalendar = { findFirst: async () => null };
    client.attendanceInsightDismissal = { createMany: async () => ({ count: 1 }) };
    for (const u of world.user) u.timezone = "UTC";
    const sent = await run(() => lockSvc.runPayrollReadyNotice(new Date("2026-12-01T10:00:00Z")));
    const to = state.sent.map((s) => s.userId).sort();
    expect(to).toEqual(["hana", "kiran", "meera", "root"]);
    expect(sent).toBe(4);
    expect(state.sent.every((s) => s.category === "hr.payroll_action")).toBe(true);
    expect(state.sent[0].email.vars).toMatchObject({ subject: "Payroll for November 2026 is ready to review", message: "Open TimeSphere to check it." });
    expect(to).not.toContain(PEOPLE.ada.id);
    // The in-app notice may say what is pending; the email never carries a count.
    expect(state.sent[0].body).toMatch(/^Nothing is waiting/);
    expect(JSON.stringify(state.sent.map((s) => s.email))).not.toMatch(/\d+ (item|leave)/);
  });
});
