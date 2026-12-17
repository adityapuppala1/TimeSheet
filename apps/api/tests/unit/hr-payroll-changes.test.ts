/**
 * HRMS phase 7, Task 3: "changed since lock" (plan 7 D6): the locked snapshot against a live computation, the bank flag
 * from approved PROFILE_SENSITIVE requests decided after the lock, the 500 cap and the audit row, against the in-memory
 * tenant of hr-change-world.ts with the REAL lock flow.
 *
 * Mocked: the month's figures (tests set the rows), the HRMS switches, the attendance settings and the notification
 * pipeline (captured; nothing is sent). All people are invented.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { actorOf, fakeCompute, fakeMonth, MONTH, NOW, payrollRow, payrollWorld, type FakeMonth } from "../helpers/hr-payroll-lock-fixtures.js";
import type { HrChangeWorld } from "../helpers/hr-change-world.js";
import { runInTenant } from "../helpers/tenant-context.js";

const state = vi.hoisted(() => ({ month: null as unknown }));

vi.mock("../../src/services/hrms-settings.service.js", () => ({
  assertHrmsModuleEnabled: vi.fn(async () => ({})),
  getHrmsSettings: vi.fn(async () => ({ checkerFallbackToSuperAdmin: false, includeBankInPayrollExport: false })),
  isHrmsModuleOn: vi.fn(async () => true)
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
vi.mock("../../src/services/notify.service.js", async (orig) => ({ ...(await orig<object>()), dispatchNotification: vi.fn(async () => undefined) }));
vi.mock("../../src/services/hr-change/notices.js", () => ({
  noticeChangeRequested: vi.fn(async () => undefined),
  noticeChangeDecided: vi.fn(async () => undefined),
  noticeSubject: vi.fn(async () => undefined)
}));

const flow = await import("../../src/services/hr-payroll/payroll-lock-flow.js");
const changes = await import("../../src/services/hr-payroll/payroll-changes.js");

let world: HrChangeWorld;
let client: Record<string, any>;
let month: FakeMonth;

const run = <T>(fn: () => Promise<T>) => runInTenant(client as never, fn, "org-1");
const read = () => run(() => changes.getPayrollChanges(actorOf("meera"), MONTH, NOW));

async function lockNovember() {
  const sent = await run(() => flow.requestPayrollLock(actorOf("meera"), MONTH, {}, NOW));
  await run(() => flow.approvePayrollLock(actorOf("kiran"), MONTH, { reviewHash: sent.lockRequest!.reviewHash }, NOW));
}

const bankChange = (subjectUserId: string, decidedAt: Date, status = "APPROVED") => ({
  id: `bank-${subjectUserId}-${decidedAt.getTime()}`,
  kind: "PROFILE_SENSITIVE",
  field: "bank",
  fieldLabel: "Bank",
  subjectUserId,
  makerId: "meera",
  checkerId: "kiran",
  status,
  decidedAt,
  createdAt: decidedAt,
  expiresAt: decidedAt,
  payloadEnc: "x",
  payloadHash: "x",
  reason: "r",
  pendingKey: null
});

beforeEach(() => {
  ({ world, client } = payrollWorld());
  month = fakeMonth();
  state.month = month;
});

describe("changed since lock (D6)", () => {
  it("an open month has no changes to show (409 PAYROLL_MONTH_NOT_LOCKED)", async () => {
    expect(await read().catch((e: unknown) => e)).toMatchObject({ statusCode: 409, code: "PAYROLL_MONTH_NOT_LOCKED" });
  });

  it("nothing moved: an empty list, still audited with the month alone", async () => {
    await lockNovember();
    expect(await read()).toEqual({ month: MONTH, version: 1, total: 0, truncated: false, changes: [] });
    const rows = world.auditLog.filter((a) => a.action === "hr.payroll_changes_viewed");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ entityId: MONTH, metadata: { month: MONTH } });
  });

  it("a join day moved after the lock is CHANGED; a leaver who now shows is ADDED; one gone is REMOVED", async () => {
    await lockNovember();
    month.rows = month.rows
      .filter((r) => r.userId !== "ravi")
      .map((r) => (r.userId === "asha" ? { ...r, joinDate: "2026-11-03", payableDays: 28, notApplicable: 2 } : r));
    month.rows.push(payrollRow("omar", "Omar Test", "E007", { joinDate: "2024-01-01" }));
    const view = await read();
    expect(view.total).toBe(3);
    expect(view.changes.map((c) => [c.employeeCode, c.kind])).toEqual([
      ["E001", "CHANGED"],
      ["E002", "REMOVED"],
      ["E007", "ADDED"]
    ]);
    const asha = view.changes[0];
    expect(asha.user).toEqual({ id: "asha", name: "Asha Test", avatarUrl: null });
    expect(asha.columns.map((c) => c.key)).toEqual(expect.arrayContaining(["joinDate"]));
    expect(asha.columns.find((c) => c.key === "joinDate")).toEqual({ key: "joinDate", before: "2025-04-01", after: "2026-11-03" });
    expect(view.changes[2].user).toEqual({ id: "omar", name: "Omar Test", avatarUrl: null });
    expect(view.changes.every((c) => c.bankChangedAfterLock === false)).toBe(true);
    // The audit row never carries a name or a figure.
    expect(JSON.stringify(world.auditLog.filter((a) => a.action === "hr.payroll_changes_viewed"))).not.toMatch(/Asha|2026-11-03/);
  });

  it("an approved bank change after the lock is flagged with no value; one before the lock, or rejected, is not", async () => {
    await lockNovember();
    const lockedAt = world.payrollMonthSnapshot[0].lockedAt as Date;
    world.hrChangeRequest.push(
      bankChange("kiran", new Date(lockedAt.getTime() + 60_000)),
      bankChange("hana", new Date(lockedAt.getTime() - 60_000)),
      bankChange("ravi", new Date(lockedAt.getTime() + 60_000), "REJECTED"),
      // Not in the month: never listed.
      bankChange("outsider", new Date(lockedAt.getTime() + 60_000))
    );
    month.rows = month.rows.map((r) => (r.userId === "asha" ? { ...r, lossOfPayDays: 1, payableDays: 29 } : r));
    world.hrChangeRequest.push(bankChange("asha", new Date(lockedAt.getTime() + 120_000)));
    const view = await read();
    expect(view.changes.map((c) => [c.user.id, c.kind, c.bankChangedAfterLock, c.columns.length > 0])).toEqual([
      ["asha", "CHANGED", true, true],
      ["kiran", "CHANGED", true, false]
    ]);
    expect(JSON.stringify(view)).not.toMatch(/bankAccount|iban|ifsc/i);
  });

  it("lists at most 500 people with the total and a truncated flag; the facts keep everyone", async () => {
    await lockNovember();
    month.rows = [...month.rows, ...Array.from({ length: 520 }, (_, i) => payrollRow(`p${String(i).padStart(4, "0")}`, `Person ${i}`, `X${String(i).padStart(4, "0")}`))];
    const view = await read();
    expect(view).toMatchObject({ total: 520, truncated: true });
    expect(view.changes).toHaveLength(500);
    expect(view.changes[0]).toMatchObject({ employeeCode: "X0000", kind: "ADDED" });
    const facts = await run(() => changes.computePayrollChanges(MONTH, NOW));
    expect(facts.entries).toHaveLength(520);
    expect(facts.monthUserIds.size).toBe(525);
  });
});
