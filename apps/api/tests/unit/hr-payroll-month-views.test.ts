/**
 * HRMS phase 7, Task 3: the payroll month list and page (plan 7 D3, D4, D18): the month states, the people check, and
 * who may do what (the `can` flags), against the in-memory tenant of hr-change-world.ts with the REAL lock flow.
 *
 * Mocked: the month's figures (tests set the rows), the HRMS switches, the attendance settings and the notification
 * pipeline (captured; nothing is sent). All people are invented.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AppError } from "../../src/middleware/error.js";
import { actorOf, fakeCompute, fakeMonth, MONTH, NOW, payrollRow, payrollWorld, type FakeMonth, type Who } from "../helpers/hr-payroll-lock-fixtures.js";
import type { HrChangeWorld } from "../helpers/hr-change-world.js";
import { runInTenant } from "../helpers/tenant-context.js";

const state = vi.hoisted(() => ({ moduleOn: true, month: null as unknown, sent: [] as unknown[] }));

vi.mock("../../src/services/hrms-settings.service.js", () => ({
  assertHrmsModuleEnabled: vi.fn(async () => {
    if (!state.moduleOn) {
      const { AppError: E } = await import("../../src/middleware/error.js");
      throw new E(403, "Payroll is switched off for this workspace.", { code: "HRMS_MODULE_OFF" });
    }
    return {};
  }),
  getHrmsSettings: vi.fn(async () => ({ checkerFallbackToSuperAdmin: false, includeBankInPayrollExport: false })),
  isHrmsModuleOn: vi.fn(async () => state.moduleOn)
}));
vi.mock("../../src/services/attendance-settings.service.js", async (orig) => ({
  ...(await orig<object>()),
  getAttendanceSettings: vi.fn(async () => ({ payrollLockEnabled: true, attendanceEnabled: true, leaveEnabled: true }))
}));
vi.mock("../../src/services/leave-capacity.service.js", async (orig) => ({ ...(await orig<object>()), attendanceOrLeaveOn: vi.fn(async () => true) }));
vi.mock("../../src/services/payroll-export.service.js", async (orig) => ({
  ...(await orig<object>()),
  computePayrollMonth: vi.fn(async (month: string) => fakeCompute(state.month as FakeMonth)(month))
}));
vi.mock("../../src/services/notify.service.js", async (orig) => ({
  ...(await orig<object>()),
  dispatchNotification: vi.fn(async (args: unknown) => {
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
const changes = await import("../../src/services/hr-payroll/payroll-changes.js");
const engine = await import("../../src/services/hr-change/hr-change.service.js");

let world: HrChangeWorld;
let client: Record<string, any>;
let month: FakeMonth;

const run = <T>(fn: () => Promise<T>) => runInTenant(client as never, fn, "org-1");
const viewAs = (who: Who, m = MONTH) => run(() => views.getPayrollMonthView(actorOf(who), m, NOW));
const listAs = (who: Who) => run(() => views.listPayrollMonths(actorOf(who), NOW));
const send = () => run(() => flow.requestPayrollLock(actorOf("meera"), MONTH, {}, NOW));
/** Kiran as an hr:approve holder WITHOUT hr:payroll (a custom role the HR world does not seed). */
const approverOnly = { id: "kiran", role: "HR_ADMIN", permissions: ["hr:view", "hr:approve"], ip: "10.0.0.9" };

beforeEach(() => {
  ({ world, client } = payrollWorld());
  month = fakeMonth();
  Object.assign(state, { moduleOn: true, month, sent: [] });
  views.clearPayrollViewCachesForTests();
});

describe("the month states (D3)", () => {
  it("OPEN, LOCK_REQUESTED, LOCKED and REOPEN_REQUESTED; December is not over, so it cannot be sent", async () => {
    const list = await listAs("meera");
    expect(list.map((m) => m.month)).toEqual(["2026-12", "2026-11", "2026-10", "2026-09", "2026-08", "2026-07", "2026-06", "2026-05", "2026-04", "2026-03", "2026-02", "2026-01"]);
    expect(list[0]).toMatchObject({ month: "2026-12", state: "OPEN", over: false, version: null });
    expect(list[1]).toMatchObject({ month: MONTH, state: "OPEN", over: true, people: null });

    const december = await viewAs("meera", "2026-12");
    expect(december).toMatchObject({ state: "OPEN", over: false, can: { sendForLock: false, export: true } });
    expect((await viewAs("meera")).can.sendForLock).toBe(true);

    const sent = await send();
    expect(sent.state).toBe("LOCK_REQUESTED");
    expect((await listAs("meera"))[1]).toMatchObject({ state: "LOCK_REQUESTED", waitingForCaller: false });
    expect((await listAs("kiran"))[1]).toMatchObject({ state: "LOCK_REQUESTED", waitingForCaller: true });

    await run(() => flow.approvePayrollLock(actorOf("kiran"), MONTH, { reviewHash: sent.lockRequest!.reviewHash }, NOW));
    expect((await listAs("meera"))[1]).toMatchObject({ state: "LOCKED", version: 1, lockedBy: { id: "kiran" }, people: 5, newPeople: 0, leavers: 0 });

    await run(() => reopen.requestPayrollReopen(actorOf("meera"), MONTH, { version: 1, reason: "A late leave approval." }, NOW));
    expect((await listAs("meera"))[1]).toMatchObject({ state: "REOPEN_REQUESTED", waitingForCaller: false });
    expect((await listAs("hana"))[1]).toMatchObject({ state: "REOPEN_REQUESTED", waitingForCaller: true });
    const page = await viewAs("meera");
    expect(page).toMatchObject({ state: "REOPEN_REQUESTED", version: 1, can: { askReopen: false, viewChanges: true } });
  });
});

describe("the people check", () => {
  it("lists joiners (by join day, or the HR column) and leavers, and counts the people without bank details", async () => {
    month.rows = [
      ...month.rows,
      payrollRow("neha", "Neha Test", "E006", { joinDate: "2026-11-10" }),
      payrollRow("omar", "Omar Test", "E007", { hr: { status: "LEAVER", lastWorkingDate: "2026-11-20", wfhDays: 0 } }),
      payrollRow("priya", "Priya Test", "E008", { joinDate: "2026-10-01", hr: { status: "NEW", lastWorkingDate: null, wfhDays: 0 } })
    ];
    world.employeeProfile.push({ userId: "asha", bankAccountLast4: "4321" });
    const view = await viewAs("meera");
    expect(view).toMatchObject({ people: 8, newPeople: 2, leavers: 1 });
    expect(view.peopleCheck.joined.map((l) => [l.employeeCode, l.status])).toEqual([
      ["E006", "NEW"],
      ["E008", "NEW"]
    ]);
    // Not a user of this workspace: the row's own name is shown.
    expect(view.peopleCheck.leaving).toEqual([{ user: { id: "omar", name: "Omar Test", avatarUrl: null }, employeeCode: "E007", status: "LEAVER", joinDate: "2025-04-01", lastWorkingDate: "2026-11-20", isViewer: false }]);
    expect(view.peopleCheck.withoutBankDetails).toBe(7);
    // The page never carries bank values.
    expect(JSON.stringify(view)).not.toContain("4321");
  });
});

describe("who may do what (D4)", () => {
  it("HR sends and exports; the HR_ADMIN approves; the requester cancels; ADMIN without HR grants is refused", async () => {
    const sent = await send();
    expect(sent.can).toMatchObject({ sendForLock: false, approveLock: false, sendBack: false, cancelRequest: true, export: true, exportBank: false });
    expect(sent.approveRefusal).toBeNull();
    expect((await viewAs("kiran")).can).toMatchObject({ approveLock: true, sendBack: true, cancelRequest: false, export: true });
    expect((await viewAs("kiran")).waitingForCaller).toBe(true);
    // The SUPER_ADMIN is only a fallback checker while two HR admins can act.
    const root = await viewAs("root");
    expect(root.can.approveLock).toBe(false);
    expect(root.approveRefusal).not.toBeNull();

    const refused = await run(() => views.getPayrollMonthView(actorOf("ada"), MONTH, NOW)).then(
      () => null,
      (e: unknown) => e
    );
    expect(refused).toBeInstanceOf(AppError);
    expect(refused).toMatchObject({ statusCode: 403, code: "HR_PAYROLL_FORBIDDEN" });
    expect(await run(() => views.listPayrollMonths(actorOf("ada"), NOW)).catch((e: unknown) => e)).toMatchObject({ code: "HR_PAYROLL_FORBIDDEN" });
  });

  it("an hr:approve holder without hr:payroll sees only the months waiting for them, never export or the history", async () => {
    // Nothing waits yet: an empty list, and the month page is refused.
    expect(await run(() => views.listPayrollMonths(approverOnly, NOW))).toEqual([]);
    expect(await run(() => views.getPayrollMonthView(approverOnly, MONTH, NOW)).catch((e: unknown) => e)).toMatchObject({ statusCode: 403, code: "HR_PAYROLL_FORBIDDEN" });

    await send();
    const list = await run(() => views.listPayrollMonths(approverOnly, NOW));
    expect(list.map((m) => m.month)).toEqual([MONTH]);
    expect(list[0]).toMatchObject({ state: "LOCK_REQUESTED", waitingForCaller: true, checklist: null });
    const page = await run(() => views.getPayrollMonthView(approverOnly, MONTH, NOW));
    expect(page.can).toEqual({ sendForLock: false, approveLock: true, sendBack: true, cancelRequest: false, askReopen: false, export: false, exportBank: false, viewChanges: false });
    expect(page).toMatchObject({ versions: [], reopenRequestId: null, sentBack: null, checklist: null });

    // The page carries what the checker needs (figures summary, people check, the request) and nothing to export.
    expect(page).toMatchObject({ state: "LOCK_REQUESTED", people: 5, lockRequest: { requestedBy: { id: "meera" } }, totals: { paidDays: 150 } });
    expect(page.peopleCheck).toMatchObject({ joined: [], leaving: [] });
    expect(JSON.stringify(page)).not.toMatch(/bankAccount|pan\b|ifsc/i);

    // Meera (the requester) is not an approver, so the approver-only view is not hers to see.
    const meeraApprover = { ...approverOnly, id: "meera", role: "HR" };
    expect(await run(() => views.getPayrollMonthView(meeraApprover, MONTH, NOW)).catch((e: unknown) => e)).toMatchObject({ code: "HR_PAYROLL_FORBIDDEN" });
  });

  it("the approver-only path decides a lock; a re-open is only for checkers who also hold hr:payroll (D5 viewPermission)", async () => {
    const sent = await send();
    const locked = await run(() => flow.approvePayrollLock(approverOnly, MONTH, { reviewHash: sent.lockRequest!.reviewHash }, NOW));
    expect(locked).toMatchObject({ state: "LOCKED", version: 1, versions: [], can: { export: false, viewChanges: false, askReopen: false } });
    expect(world.payrollMonthLock.find((r) => r.month === MONTH)).toMatchObject({ status: "LOCKED", lockedById: "kiran" });
    // Nothing waits for them now: the month leaves their list and its page.
    expect(await run(() => views.listPayrollMonths(approverOnly, NOW))).toEqual([]);
    expect(await run(() => views.getPayrollMonthView(approverOnly, MONTH, NOW)).catch((e: unknown) => e)).toMatchObject({ code: "HR_PAYROLL_FORBIDDEN" });

    // A re-open waits: the approver-only caller neither sees it nor decides it, and never reads the changes list.
    const asked = await run(() => reopen.requestPayrollReopen(actorOf("meera"), MONTH, { version: 1, reason: "A late leave approval." }, NOW));
    expect(await run(() => views.listPayrollMonths(approverOnly, NOW))).toEqual([]);
    expect(await run(() => changes.getPayrollChanges(approverOnly, MONTH, NOW)).catch((e: unknown) => e)).toMatchObject({ statusCode: 403, code: "HR_PAYROLL_FORBIDDEN" });
    const decided = await run(() => engine.approveHrChangeRequest(approverOnly, asked.id, { payloadHash: asked.payloadHash })).catch((e: unknown) => e);
    expect(decided).toBeInstanceOf(AppError);
    expect([403, 404]).toContain((decided as AppError).statusCode);
    expect(world.payrollMonthLock.find((r) => r.month === MONTH)).toMatchObject({ status: "LOCKED", version: 1 });
    // The same person with hr:payroll too decides it, through the engine's checker path.
    expect((await run(() => engine.approveHrChangeRequest(actorOf("kiran"), asked.id, { payloadHash: asked.payloadHash }))).status).toBe("APPROVED");
  });
});
