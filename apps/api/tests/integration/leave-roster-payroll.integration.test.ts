/**
 * Leave, the roster and payroll against REAL MySQL/MariaDB: the throwaway `<db>_test` database of tests/setup/global-setup.integration.ts.
 * Invented people only. One request goes the whole way: asked for, a week published over it, approved, paid, the roster taken away by
 * switching attendance off, paid again, cancelled. Payroll says what the balance was debited each time, and the balance ends where it began.
 */
import { randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { rosterAddDays, rosterWeekStart, type RosterDraftInput } from "@timesheet/shared";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { mysqlAdapter } from "../../src/utils/prisma-adapter.js";
import { runInTenant } from "../helpers/tenant-context.js";

vi.mock("../../src/services/plan-limits.service.js", async (importOriginal) => ({ ...(await importOriginal<object>()), isPlanningCapabilityAllowed: async () => true }));
/** The dev box sends REAL email: nothing here may reach a mailer. */
vi.mock("../../src/services/notify.service.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  dispatchNotification: async () => undefined,
  dispatchTransactional: async () => ({ ok: true, status: "SENT" }),
  dispatchInAppToMany: async () => undefined
}));
vi.mock("../../src/services/mail.service.js", () => ({ sendMail: async () => ({ ok: true, status: "SENT" }) }));

const { TENANT_CLIENT_OMIT } = await import("../../src/config/prisma.js");
const plan = await import("../../src/services/attendance-roster/plan.js");
const { rosterToday, dateOf } = await import("../../src/services/attendance-roster/days.js");
const { saveAttendanceSettings } = await import("../../src/services/settings-save.service.js");
const { applyLeave, cancelLeave, decideLeave } = await import("../../src/services/leave.service.js");
const { computePayrollMonth } = await import("../../src/services/payroll-export.service.js");
const { requestWfh } = await import("../../src/services/work-from-home.service.js");

const ORG = randomUUID();
const RUN = Date.now().toString(36);
const BALANCE = 10;
let tenant: PrismaClient;
const who = { boss: "", ana: "" };
const type = { PAID: "", UNPAID: "" };
let shiftId = "";
let settingsBefore: { attendanceEnabled: boolean; leaveEnabled: boolean } | null = null;
const run = <T>(fn: () => Promise<T>) => runInTenant(tenant, fn, ORG, "leave-roster-payroll-integration");

const today = rosterToday(new Date());
/** The Friday to Monday of the week after next: all of it is still to come, whatever the day. */
const WEEK = rosterAddDays(rosterWeekStart(today), 14);
const [FRI, SAT, MON] = [4, 5, 7].map((n) => rosterAddDays(WEEK, n));
const LATER = new Date(`${rosterAddDays(MON, 70)}T12:00:00Z`);

/** Publishes one day of Ana's. */
async function publish(date: string, kind: "SHIFT" | "OFF") {
  const weekStart = rosterWeekStart(date);
  const cells: RosterDraftInput["cells"] = [kind === "SHIFT" ? { personId: who.ana, date, kind, shiftId } : { personId: who.ana, date, kind, shiftId: null }];
  const by = { id: who.boss, permissions: [], ip: "127.0.0.1" };
  const row = await tenant.attendanceRosterWeek.findUnique({ where: { managerId_weekStart: { managerId: who.boss, weekStart: dateOf(weekStart) } }, select: { version: true } });
  const saved = await run(() => plan.saveRosterDraft(by, { managerId: who.boss, weekStart, version: row?.version ?? 0, cells }));
  await run(() => plan.publishRosterWeek(by, { managerId: who.boss, weekStart, version: saved.version }));
}

const balance = async (leaveTypeId: string) => Number((await tenant.leaveBalanceLedger.aggregate({ where: { userId: who.ana, leaveTypeId }, _sum: { delta: true } }))._sum.delta ?? 0);

/** Both months the span can touch, together. */
async function paid() {
  const total = { paidLeave: 0, unpaidLeave: 0, lossOfPayDays: 0, shortOfFull: 0 };
  for (const month of new Set([FRI.slice(0, 7), MON.slice(0, 7)])) {
    const { report } = await run(() => computePayrollMonth(month, { now: LATER }));
    const row = report.rows.find((r) => r.userId === who.ana)!;
    total.paidLeave += row.paidLeave;
    total.unpaidLeave += row.unpaidLeave;
    total.lossOfPayDays += row.lossOfPayDays - row.absentUnpaid;
    total.shortOfFull += row.calendarDays - row.notApplicable - row.absentUnpaid - row.payableDays;
  }
  return total;
}

async function clear() {
  await tenant.attendanceRosterDay.deleteMany({});
  await tenant.attendanceRosterWeek.deleteMany({});
  await tenant.attendanceRosterTeam.deleteMany({});
  const mine = { where: { userId: who.ana } };
  await tenant.leaveBalanceLedger.deleteMany(mine);
  await tenant.leaveRequest.deleteMany(mine);
  await tenant.workFromHomeRequest.deleteMany(mine);
}

beforeAll(async () => {
  expect(new URL(process.env.DATABASE_URL ?? "").pathname).toMatch(/_test$/);
  tenant = new PrismaClient({ adapter: mysqlAdapter(process.env.DATABASE_URL ?? ""), omit: TENANT_CLIENT_OMIT }) as unknown as PrismaClient;
  settingsBefore = await tenant.globalAttendanceSettings.findUnique({ where: { id: "global" }, select: { attendanceEnabled: true, leaveEnabled: true } });
  const role = await tenant.role.findUniqueOrThrow({ where: { name: "EMPLOYEE" }, select: { id: true } });
  const person = async (name: string, managerId: string | null) =>
    (await tenant.user.create({ data: { name: `Leave ${name} Test`, email: `leave-${name}-${RUN}@integration.test`, passwordHash: "not-a-real-hash", status: "ACTIVE", workMode: "OFFICE", timezone: "UTC", roleId: role.id, managerId }, select: { id: true } })).id;
  who.boss = await person("boss", null);
  who.ana = await person("ana", who.boss);
  const leaveType = async (code: string, isPaid: boolean) =>
    (await tenant.leaveType.create({ data: { code: `${code}${RUN}`.slice(0, 16), name: `${code} ${RUN}`, isPaid, annualQuota: 0, accrual: "YEARLY_UPFRONT", requiresApproval: true, enabled: true }, select: { id: true } })).id;
  Object.assign(type, { PAID: await leaveType("P", true), UNPAID: await leaveType("U", false) });
  shiftId = (await tenant.attendanceShift.create({ data: { name: `Weekend ${RUN}`, startMinute: 540, endMinute: 1080, breakMinutes: 60, graceMinutes: 5, workingDays: [1, 2, 3, 4, 5] }, select: { id: true } })).id;
});
afterAll(async () => {
  if (!tenant) return;
  await clear();
  // As before: the other files of this suite read the real settings.
  await tenant.globalAttendanceSettings.updateMany({ data: { attendanceEnabled: false, leaveEnabled: false, ...settingsBefore, rosterEnabled: false, wfhEnabled: false } });
  await tenant.auditLog.deleteMany({ where: { actorId: { in: Object.values(who) } } });
  await tenant.attendanceShift.deleteMany({ where: { id: shiftId } });
  await tenant.leaveType.deleteMany({ where: { id: { in: Object.values(type) } } });
  for (const id of [who.ana, who.boss]) await tenant.user.deleteMany({ where: { id } });
  await tenant.$disconnect();
});
beforeEach(async () => {
  await clear();
  const on = { attendanceEnabled: true, leaveEnabled: true, rosterEnabled: true, wfhEnabled: true, wfhRequiresApproval: false };
  await tenant.globalAttendanceSettings.upsert({ where: { id: "global" }, update: on, create: { id: "global", ...on } });
});

describe("a week published over booked leave", () => {
  it.each([
    { kind: "PAID" as const, change: "Saturday added", over: () => publish(SAT, "SHIFT") },
    { kind: "PAID" as const, change: "Monday off", over: () => publish(MON, "OFF") },
    { kind: "UNPAID" as const, change: "Saturday added", over: () => publish(SAT, "SHIFT") },
    { kind: "UNPAID" as const, change: "Monday off", over: () => publish(MON, "OFF") }
  ])("$kind, $change: payroll is the debit, and the balance comes back", async ({ kind, over }) => {
    const leaveTypeId = type[kind];
    await tenant.leaveBalanceLedger.create({ data: { userId: who.ana, leaveTypeId, leaveYear: Number(FRI.slice(0, 4)), delta: BALANCE, kind: "ADJUSTMENT" } });
    const { request } = await run(() => applyLeave({ userId: who.ana, leaveTypeId, startDate: FRI, endDate: MON, source: "WEB", actorId: who.ana }));
    expect(request.days).toBe(2);
    await over();
    await run(() => decideLeave({ actor: { id: who.boss, role: "MANAGER" }, requestId: request.id, decision: "APPROVE" }));
    expect(BALANCE - (await balance(leaveTypeId))).toBe(2);
    const expected = kind === "PAID" ? { paidLeave: 2, unpaidLeave: 0, lossOfPayDays: 0, shortOfFull: 0 } : { paidLeave: 0, unpaidLeave: 2, lossOfPayDays: 2, shortOfFull: 2 };
    expect(await paid()).toEqual(expected);

    // Attendance off is the end of the coming roster, although nobody touched its own switch.
    await tenant.attendanceRosterDay.create({ data: { userId: who.ana, managerId: who.boss, date: dateOf(rosterAddDays(today, -2)), kind: "OFF" } });
    await run(() => saveAttendanceSettings(who.boss, { attendanceEnabled: false }));
    expect((await tenant.attendanceRosterDay.findMany({ where: { userId: who.ana } })).map((r) => r.date)).toEqual([dateOf(rosterAddDays(today, -2))]);
    expect(await paid()).toEqual(expected);

    await run(() => cancelLeave({ actor: { id: who.ana, role: "EMPLOYEE" }, requestId: request.id }));
    expect(await balance(leaveTypeId)).toBe(BALANCE);
    expect(await paid()).toEqual({ paidLeave: 0, unpaidLeave: 0, lossOfPayDays: 0, shortOfFull: 0 });
  });

  it("work from home is asked for on the published days", async () => {
    await publish(SAT, "SHIFT");
    await publish(MON, "OFF");
    // One quarter only: the span ends with the Saturday.
    const asked = await run(() => requestWfh({ userId: who.ana, startDate: FRI, endDate: SAT, source: "WEB" } as Parameters<typeof requestWfh>[0]));
    expect(asked.days).toBe(2);
    await expect(run(() => requestWfh({ userId: who.ana, startDate: MON, endDate: MON, source: "WEB" } as Parameters<typeof requestWfh>[0]))).rejects.toMatchObject({ code: "WFH_NO_WORKING_DAYS" });
  });
});
