/**
 * HRMS gap fixes 2026-12-16, Lane B (payroll), through the REAL lock flow, the REAL engine and the REAL claim, settle and
 * bind, against the in-memory tenant of hr-change-world.ts:
 *
 *   B2. The lock checker's own row is in the month they lock.
 *     - Since the maker SENT it: any change to any row (the checker's own included) changes the review hash, so the
 *       approval is refused and the request marked stale (pinned here for the checker's own row).
 *     - Since the month's LAST LOCK (a re-lock after a re-open, the same rule as the re-open itself): a checker whose own
 *       figures changed (or whose bank details changed) since that lock may not approve: 403 HR_PAYROLL_LOCK_OWN_CHANGE.
 *       Judged before the claim AND again inside the claim window on the settled month with fresh facts, so a change
 *       that lands meanwhile (a bank approval, the fallback switched off) still refuses; the claim is put back, the
 *       request stays (never marked stale), and someone else can approve it.
 *     - The review shows the caller's own row (viewerRow, isViewer: true) and whether it changed since the last lock.
 *   B1. When every regular approver is refused, a free super admin approves through the fallback (audited viaFallback),
 *       and HR sees who can still approve (approvers: eligible / viaFallback / none), for the lock and the re-open.
 *
 * Mocked: the month's figures (tests set the rows), the HRMS switches, the attendance settings, the notification
 * pipeline (captured; nothing is sent) and the engine's own hr.change_* notices. All people are invented.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AppError } from "../../src/middleware/error.js";
import { actorOf, fakeCompute, fakeMonth, MONTH, NOW, payrollWorld, type FakeMonth, type Who } from "../helpers/hr-payroll-lock-fixtures.js";
import { setFallback, type HrChangeWorld } from "../helpers/hr-change-world.js";
import { runInTenant } from "../helpers/tenant-context.js";

const state = vi.hoisted(() => ({ moduleOn: true, fallback: false, month: null as unknown, sent: [] as Array<Record<string, any>> }));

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
  getAttendanceSettings: vi.fn(async () => ({ payrollLockEnabled: true, attendanceEnabled: true, leaveEnabled: true }))
}));
vi.mock("../../src/services/leave-capacity.service.js", async (orig) => ({ ...(await orig<object>()), attendanceOrLeaveOn: vi.fn(async () => true) }));
vi.mock("../../src/services/planning.service.js", async (orig) => ({ ...(await orig<object>()), getPlanningSettings: vi.fn(async () => ({ workingDays: [1, 2, 3, 4, 5] })) }));
vi.mock("../../src/services/payroll-export.service.js", async (orig) => ({
  ...(await orig<object>()),
  // Honours the HR-column option as the real computation does: without it, no `hr` on the rows; with it, rules say so.
  computePayrollMonth: vi.fn(async (month: string, opts?: { hrColumns?: boolean }) => {
    const out = await fakeCompute(state.month as FakeMonth)(month);
    if (opts?.hrColumns) out.report.rules = { ...out.report.rules, hrColumns: true } as typeof out.report.rules;
    else out.report.rows = out.report.rows.map(({ hr: _hr, ...rest }) => rest);
    return out;
  })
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
const reopen = await import("../../src/services/hr-payroll/payroll-reopen.handler.js");
const views = await import("../../src/services/hr-payroll/payroll-month-views.js");
const engine = await import("../../src/services/hr-change/hr-change.service.js");

let world: HrChangeWorld;
let client: Record<string, any>;
let month: FakeMonth;

const run = <T>(fn: () => Promise<T>) => runInTenant(client as never, fn, "org-1");
const lockRow = () => world.payrollMonthLock.find((r) => r.month === MONTH)!;
const send = () => run(() => flow.requestPayrollLock(actorOf("meera"), MONTH, {}, NOW));
const approve = (who: Who, reviewHash: string) => run(() => flow.approvePayrollLock(actorOf(who), MONTH, { reviewHash }, NOW));
const view = (who: Who) => run(() => views.getPayrollMonthView(actorOf(who), MONTH, NOW));
const audits = (action: string) => world.auditLog.filter((a) => a.action === action);

async function refusedWith(p: Promise<unknown>): Promise<AppError> {
  const error = await p.then(
    () => null,
    (e: unknown) => e
  );
  expect(error, "expected a refusal").toBeInstanceOf(AppError);
  return error as AppError;
}

const changeRowsOf = (...ids: string[]) => {
  month.rows = month.rows.map((r) => (ids.includes(r.userId) ? { ...r, lossOfPayDays: 1, payableDays: 29 } : r));
};

function fallback(on: boolean): void {
  state.fallback = on;
  setFallback(world, on);
}

/** November locked at version 1 by Kiran, then the given people's figures move, then re-opened (by Hana, or Root on the
 *  fallback when no HR admin is free): November is OPEN at version 2 with a version-1 snapshot behind it. */
async function reopenedWithChanges(...changed: string[]) {
  const sent = await send();
  await approve("kiran", sent.lockRequest!.reviewHash);
  changeRowsOf(...changed);
  const asked = await run(() => reopen.requestPayrollReopen(actorOf("meera"), MONTH, { version: 1, reason: "A late leave approval for the 28th." }, NOW));
  let checker: Who = "hana";
  if (changed.includes("hana")) checker = changed.includes("kiran") ? "root" : "kiran";
  await run(() => engine.approveHrChangeRequest(actorOf(checker), asked.id, { payloadHash: asked.payloadHash }));
  expect(lockRow()).toMatchObject({ status: "UNLOCKED", version: 2 });
}

beforeEach(() => {
  ({ world, client } = payrollWorld());
  month = fakeMonth();
  Object.assign(state, { moduleOn: true, fallback: false, month, sent: [] });
});

describe("B2: the checker's own row, highlighted in the review", () => {
  it("a first lock: Kiran sees his own row (isViewer) and nothing to compare it with; Root, not in the month, sees none", async () => {
    await send();
    const seen = await view("kiran");
    expect(seen.viewerRow).toEqual({
      user: { id: "kiran", name: "Kiran Test", avatarUrl: null },
      employeeCode: "E004",
      status: "ACTIVE",
      joinDate: "2025-04-01",
      lastWorkingDate: null,
      isViewer: true,
      paidDays: 30,
      lopDays: 0,
      changedSinceLastLock: null
    });
    expect(seen).toMatchObject({ approveRefusal: null, can: { approveLock: true }, waitingForCaller: true, approvers: { eligible: 2, viaFallback: false, none: false } });
    expect((await view("root")).viewerRow).toBeNull();
  });

  it("payroll switched off later: the waiting re-lock is still judged on the module-on figures, never 'nobody can approve'", async () => {
    // Locked with the module on (HR columns in the snapshot); nobody's figures changed since; then the module goes off.
    month.rows = month.rows.map((r) => ({ ...r, hr: { status: "ACTIVE", lastWorkingDate: null, wfhDays: 0 } }));
    await reopenedWithChanges();
    await send();
    state.moduleOn = false;
    const seen = await view("meera");
    expect(seen).toMatchObject({ state: "LOCK_REQUESTED", approvers: { eligible: 2, viaFallback: false, none: false } });
    expect((await view("kiran")).viewerRow).toMatchObject({ changedSinceLastLock: false });
  });

  it("a joiner who is the viewer is flagged in the people check", async () => {
    month.rows = month.rows.map((r) => (r.userId === "kiran" ? { ...r, joinDate: "2026-11-10" } : r));
    await send();
    const seen = await view("kiran");
    expect(seen.peopleCheck.joined).toEqual([expect.objectContaining({ user: expect.objectContaining({ id: "kiran" }), isViewer: true })]);
    expect((await view("hana")).peopleCheck.joined).toEqual([expect.objectContaining({ isViewer: false })]);
  });
});

describe("B2: since the maker sent it", () => {
  it("the checker's own row changing after the send changes the review hash: refused, the request marked stale", async () => {
    const hash = (await send()).lockRequest!.reviewHash;
    changeRowsOf("kiran");
    expect(await refusedWith(approve("kiran", hash))).toMatchObject({ statusCode: 409, code: "PAYROLL_CHANGED_SINCE_REVIEW" });
    expect(lockRow()).toMatchObject({ status: "UNLOCKED", lockRequestedById: "meera", lockReviewStaleAt: expect.any(Date) });
    expect(world.payrollMonthSnapshot).toEqual([]);
  });
});

describe("B2: since the month's last lock (a re-lock)", () => {
  it("Kiran's own figures changed since version 1: he may not approve the re-lock (view and approve); Hana locks version 2", async () => {
    await reopenedWithChanges("kiran");
    const hash = (await send()).lockRequest!.reviewHash;
    const seen = await view("kiran");
    expect(seen).toMatchObject({
      approveRefusal: { code: "HR_PAYROLL_LOCK_OWN_CHANGE", message: "Your own payroll figures changed since the last lock. Someone else must approve this lock." },
      can: { approveLock: false, sendBack: true },
      waitingForCaller: false,
      viewerRow: { isViewer: true, paidDays: 29, lopDays: 1, changedSinceLastLock: true },
      approvers: { eligible: 1, viaFallback: false, none: false }
    });
    const refused = await refusedWith(approve("kiran", hash));
    expect(refused).toMatchObject({ statusCode: 403, code: "HR_PAYROLL_LOCK_OWN_CHANGE" });
    // Nothing was claimed or marked: the request waits for someone else.
    expect(lockRow()).toMatchObject({ status: "UNLOCKED", version: 2, lockRequestedById: "meera", lockReviewHash: hash, lockReviewStaleAt: null });
    expect((await view("hana")).viewerRow).toMatchObject({ changedSinceLastLock: false });
    await expect(approve("hana", hash)).resolves.toMatchObject({ state: "LOCKED", version: 2 });
  });

  it("a bank change approved for the checker while the lock settles is caught inside the claim window: claim put back, request kept", async () => {
    await reopenedWithChanges("asha");
    const hash = (await send()).lockRequest!.reviewHash;
    let landed = false;
    month.onCompute = () => {
      // The claim is in place (LOCKED, no snapshot): the bank approval commits now. It is not in the rows, so the hash holds.
      if (!landed && lockRow().status === "LOCKED") {
        landed = true;
        world.hrChangeRequest.push({
          id: "bank-k", kind: "PROFILE_SENSITIVE", field: "bank", fieldLabel: "Bank", subjectUserId: "kiran", makerId: "meera", checkerId: "hana",
          status: "APPROVED", decidedAt: new Date(NOW.getTime() + 1000), createdAt: NOW, expiresAt: NOW, payloadEnc: "x", payloadHash: "x", reason: "r", pendingKey: null
        });
      }
    };
    const refused = await refusedWith(approve("kiran", hash));
    expect(landed).toBe(true);
    expect(refused).toMatchObject({ statusCode: 403, code: "HR_PAYROLL_LOCK_OWN_CHANGE" });
    expect(lockRow()).toMatchObject({ status: "UNLOCKED", version: 2, lockRequestedById: "meera", lockReviewHash: hash, lockReviewStaleAt: null });
    expect(world.payrollMonthSnapshot.map((s) => s.version)).toEqual([1]);
    month.onCompute = undefined;
    await expect(approve("hana", hash)).resolves.toMatchObject({ state: "LOCKED", version: 2 });
  });
});

describe("B1 and B2: every regular approver refused", () => {
  it("the re-open: with no HR admin free, the fallback approves it; HR sees the state while it waits", async () => {
    const sent = await send();
    await approve("kiran", sent.lockRequest!.reviewHash);
    changeRowsOf("kiran", "hana");
    const ask = () => run(() => reopen.requestPayrollReopen(actorOf("meera"), MONTH, { version: 1, reason: "A late leave approval for the 28th." }, NOW));
    expect(await refusedWith(ask())).toMatchObject({ statusCode: 409, code: "HR_NO_ELIGIBLE_CHECKER" });
    fallback(true);
    const asked = await ask();
    expect(await view("meera")).toMatchObject({ state: "REOPEN_REQUESTED", approvers: { eligible: 0, viaFallback: true, none: false } });
    // Root (not in the month) sees it waiting for him, in the month list too.
    expect(await view("root")).toMatchObject({ waitingForCaller: true });
    expect((await run(() => views.listPayrollMonths(actorOf("root"), NOW))).find((m) => m.month === MONTH)).toMatchObject({ waitingForCaller: true });
    fallback(false);
    expect(await view("meera")).toMatchObject({ approvers: { eligible: 0, viaFallback: false, none: true } });
    fallback(true);
    const decided = await run(() => engine.approveHrChangeRequest(actorOf("root"), asked.id, { payloadHash: asked.payloadHash }));
    expect(decided).toMatchObject({ status: "APPROVED", viaFallback: true });
    expect(lockRow()).toMatchObject({ status: "UNLOCKED", version: 2, unlockedById: "root" });
  });

  it("the re-lock: both HR admins changed, so Root approves through the fallback (audited viaFallback); off, nobody can", async () => {
    fallback(true);
    await reopenedWithChanges("kiran", "hana");
    fallback(false);
    const hash = (await send()).lockRequest!.reviewHash;
    expect(await view("meera")).toMatchObject({ approvers: { eligible: 0, viaFallback: false, none: true } });
    expect(await view("root")).toMatchObject({ approveRefusal: { code: "HR_FALLBACK_OFF" }, can: { approveLock: false } });
    expect(await refusedWith(approve("root", hash))).toMatchObject({ statusCode: 403, code: "HR_FALLBACK_OFF" });

    fallback(true);
    expect(await view("meera")).toMatchObject({ approvers: { eligible: 0, viaFallback: true, none: false } });
    expect(await view("root")).toMatchObject({ approveRefusal: null, can: { approveLock: true }, waitingForCaller: true });
    expect((await run(() => views.listPayrollMonths(actorOf("root"), NOW))).find((m) => m.month === MONTH)).toMatchObject({ waitingForCaller: true });
    // Kiran is still refused for his own change, never let through by the fallback.
    expect(await refusedWith(approve("kiran", hash))).toMatchObject({ code: "HR_PAYROLL_LOCK_OWN_CHANGE" });
    await expect(approve("root", hash)).resolves.toMatchObject({ state: "LOCKED", version: 2 });
    const locked = audits("hr.payroll_month_locked").at(-1)!;
    expect(locked).toMatchObject({ actorId: "root" });
    expect(locked.metadata).toMatchObject({ version: 2, preparedById: "meera", viaFallback: true });
    // A regular approval says it was not through the fallback.
    expect(audits("hr.payroll_month_locked")[0].metadata).toMatchObject({ viaFallback: false });
  });

  it("race: the fallback switched off while Root's lock settles is caught inside the claim window; the request stays", async () => {
    fallback(true);
    await reopenedWithChanges("kiran", "hana");
    const hash = (await send()).lockRequest!.reviewHash;
    let flipped = false;
    month.onCompute = () => {
      if (!flipped && lockRow().status === "LOCKED") {
        flipped = true;
        fallback(false);
      }
    };
    expect(await refusedWith(approve("root", hash))).toMatchObject({ statusCode: 403, code: "HR_FALLBACK_OFF" });
    expect(flipped).toBe(true);
    expect(lockRow()).toMatchObject({ status: "UNLOCKED", version: 2, lockRequestedById: "meera", lockReviewHash: hash, lockReviewStaleAt: null });
    expect(world.payrollMonthSnapshot.map((s) => s.version)).toEqual([1]);
  });
});
