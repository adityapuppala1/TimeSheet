/**
 * SUPER_ADMIN cancel / revoke of an approval (services/admin-revoke.service.ts) against the
 * in-memory tenant (tests/helpers/leave-world.ts), with a small attendance-record table bolted on.
 *
 * Pinned: only SUPER_ADMIN (ADMIN, MANAGER, EMPLOYEE get 403), the reason is required (5–500),
 * cancelled leave restores the balance exactly (through cancelLeave's ledger reversal), a revoked
 * punch is kept but voided so the person can punch in / file a correction again, a revoked
 * correction stops counting against the monthly cap, each writes an audit row with before/after,
 * the person is notified in-app (no email payload), and ids from another tenant are a 404.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { addType, addUser, balanceOf, credit, emptyWorld, fakePrisma, type LeaveWorld } from "../helpers/leave-world.js";

type Row = Record<string, any>;
let world: LeaveWorld = emptyWorld();
const entitlements: Record<string, boolean> = { leaveManagementEnabled: true, attendanceEnabled: true };
const notifications: Array<{ userId: string; title: string; body: string; email?: unknown }> = [];
const audits: Array<{ actor: string | undefined; action: string; entity: string; meta: Record<string, unknown> }> = [];
let records: Row[] = [];
let events: Row[] = [];

let client: Record<string, unknown> = fakePrisma(world);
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
  audit: async (actor: string | undefined, action: string, entity: string, _id?: string, meta?: Record<string, unknown>) => {
    audits.push({ actor, action, entity, meta: meta ?? {} });
  }
}));
vi.mock("../../src/services/domain-events.js", () => ({ emitDomainEvent: () => undefined }));
vi.mock("../../src/services/notify.service.js", () => ({
  dispatchNotification: async (args: { userId: string; title: string; body: string; email?: unknown }) => {
    notifications.push(args);
  }
}));
// The real takeover of a voided row is pinned in attendance-ingest.test.ts; here approval just writes the day.
vi.mock("../../src/services/attendance-ingest.service.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/services/attendance-ingest.service.js")>()),
  ingestPunch: async (input: { userId: string; punchInAt: Date; punchOutAt: Date | null }) => {
    const workDate = new Date(`${input.punchInAt.toISOString().slice(0, 10)}T00:00:00Z`);
    const existing = records.find((r) => r.userId === input.userId && +r.workDate === +workDate);
    if (existing) Object.assign(existing, { punchInAt: input.punchInAt, punchOutAt: input.punchOutAt, source: "REGULARIZATION", voidedAt: null, voidedById: null, voidReason: null });
    else records.push({ id: `rec-${records.length + 1}`, userId: input.userId, workDate, punchInAt: input.punchInAt, punchOutAt: input.punchOutAt, source: "REGULARIZATION", voidedAt: null });
    return { eventId: "ev-1", status: "ACCEPTED", reason: null, recordId: "rec-1", created: !existing };
  }
}));

const svc = await import("../../src/services/admin-revoke.service.js");
const leave = await import("../../src/services/leave.service.js");
const reg = await import("../../src/services/attendance-regularization.service.js");

// Monday 2026-11-23, 10:00 UTC. Everyone is in UTC.
const NOW = new Date("2026-11-23T10:00:00Z");
const FRI = "2026-11-20";
const REASON = "Leave was entered against the wrong dates";

const matchDay = (r: Row, where: Row) => {
  const key = where.userId_workDate;
  if (key && !(r.userId === key.userId && +r.workDate === +key.workDate)) return false;
  if (where.id && r.id !== where.id) return false;
  if ("voidedAt" in where && where.voidedAt === null && r.voidedAt) return false;
  return true;
};

function attendanceTables() {
  client.attendanceRecord = {
    findUnique: async ({ where }: { where: Row }) => records.find((r) => matchDay(r, where)) ?? null,
    updateMany: async ({ where, data }: { where: Row; data: Row }) => {
      const hit = records.filter((r) => matchDay(r, where));
      hit.forEach((r) => Object.assign(r, data));
      return { count: hit.length };
    }
  };
  client.attendanceEvent = {
    updateMany: async ({ where, data }: { where: Row; data: Row }) => {
      const hit = events.filter((e) => e.recordId === where.recordId && e.status === where.status);
      hit.forEach((e) => Object.assign(e, data));
      return { count: hit.length };
    }
  };
}

beforeEach(() => {
  world = emptyWorld();
  client = fakePrisma(world);
  records = [];
  events = [];
  attendanceTables();
  notifications.length = 0;
  audits.length = 0;
  Object.assign(world.settings, { attendanceEnabled: true, regularizationEnabled: true, regularizationMaxDaysBack: 7, regularizationMonthlyCap: 1 });
  addUser(world, { id: "super", role: "SUPER_ADMIN" });
  addUser(world, { id: "admin", role: "ADMIN" });
  addUser(world, { id: "mgr", role: "MANAGER" });
  addUser(world, { id: "emp", role: "EMPLOYEE", managerId: "mgr" });
  addType(world, { code: "PL", annualQuota: 12 });
  credit(world, "emp", "type-PL", 2026, 12, "ACCRUAL", "ACCRUAL:emp:type-PL:2026-01");
});

const actor = (id: string) => ({ id, role: world.users.find((u) => u.id === id)!.role.name, name: id });

async function approvedLeave() {
  const { request } = await leave.applyLeave({ userId: "emp", leaveTypeCode: "PL", startDate: "2026-11-30", endDate: "2026-12-02", source: "WEB", actorId: "emp", now: NOW });
  await leave.decideLeave({ actor: actor("mgr"), requestId: request.id, decision: "APPROVE", now: NOW });
  expect(balanceOf(world, "emp", "type-PL", 2026)).toBe(9);
  return request;
}

function punch(over: Row = {}) {
  const row = { id: "rec-day", userId: "emp", workDate: new Date(`${FRI}T00:00:00Z`), punchInAt: new Date(`${FRI}T09:00:00Z`), punchOutAt: null, source: "WEB", voidedAt: null, ...over };
  records.push(row);
  events.push({ id: "ev-day", recordId: row.id, status: "ACCEPTED" });
  return row;
}

describe("permission", () => {
  it("only a SUPER_ADMIN: ADMIN, MANAGER and EMPLOYEE get 403 on every action", async () => {
    const request = await approvedLeave();
    punch();
    for (const who of ["admin", "mgr", "emp"]) {
      await expect(svc.adminCancelLeave(actor(who), request.id, REASON, NOW)).rejects.toMatchObject({ statusCode: 403 });
      await expect(svc.revokeAttendanceDay(actor(who), "emp", FRI, REASON, NOW)).rejects.toMatchObject({ statusCode: 403 });
      await expect(svc.revokeRegularization(actor(who), "any", REASON, NOW)).rejects.toMatchObject({ statusCode: 403 });
    }
    expect(world.leaveRequest[0].status).toBe("APPROVED");
    expect(records[0].voidedAt).toBeNull();
    expect(audits.filter((a) => a.action.includes("revoked") || a.action === "leave.cancelled")).toEqual([]);
  });
});

describe("reason", () => {
  it("is required, at least 5 and at most 500 characters (trimmed)", async () => {
    const request = await approvedLeave();
    for (const bad of [undefined, "", "   ", "abcd", "  ab  ", "x".repeat(501)]) {
      await expect(svc.adminCancelLeave(actor("super"), request.id, bad, NOW)).rejects.toMatchObject({ statusCode: 422 });
    }
    punch();
    await expect(svc.revokeAttendanceDay(actor("super"), "emp", FRI, "nope", NOW)).rejects.toMatchObject({ statusCode: 422 });
    expect(world.leaveRequest[0].status).toBe("APPROVED");
    expect(svc.cleanReason("  fine reason  ")).toBe("fine reason");
  });
});

describe("cancel approved leave", () => {
  it("restores the balance exactly, records who and why, audits before/after and tells the person in-app", async () => {
    const request = await approvedLeave();
    const out = await svc.adminCancelLeave(actor("super"), request.id, `  ${REASON}  `, NOW);
    expect(out).toMatchObject({ status: "CANCELLED", cancelledById: "super", cancelReason: REASON });
    expect(balanceOf(world, "emp", "type-PL", 2026)).toBe(12);
    expect(world.leaveBalanceLedger.filter((l) => l.kind === "CREDIT_REVERSAL")).toEqual([expect.objectContaining({ delta: 3, idempotencyKey: `REVERSAL:${request.id}` })]);
    const row = audits.find((a) => a.action === "leave.cancelled")!;
    expect(row).toMatchObject({ actor: "super", entity: "LeaveRequest", meta: { targetUserId: "emp", before: "APPROVED", after: "CANCELLED", comment: REASON } });
    expect(notifications).toContainEqual(expect.objectContaining({ userId: "emp", body: expect.stringContaining(REASON) }));
    // The person's own history shows who cancelled it.
    const mine = await leave.listMyRequests("emp");
    expect(mine[0]).toMatchObject({ status: "CANCELLED", cancelReason: REASON, cancelledByName: "super" });
    // The days are free again: the person can apply for (or log time on) them.
    const again = await leave.applyLeave({ userId: "emp", leaveTypeCode: "PL", startDate: "2026-11-30", endDate: "2026-11-30", source: "WEB", actorId: "emp", now: NOW });
    expect(again.request.status).toBe("PENDING");
  });

  it("only approved leave: pending or already-cancelled is a 409, a missing (or other tenant's) id a 404", async () => {
    const { request } = await leave.applyLeave({ userId: "emp", leaveTypeCode: "PL", startDate: "2026-11-30", endDate: "2026-11-30", source: "WEB", actorId: "emp", now: NOW });
    await expect(svc.adminCancelLeave(actor("super"), request.id, REASON, NOW)).rejects.toMatchObject({ statusCode: 409 });
    await expect(svc.adminCancelLeave(actor("super"), "other-tenant-request", REASON, NOW)).rejects.toMatchObject({ statusCode: 404 });
  });
});

describe("revoke a day's attendance", () => {
  it("keeps the row but voids it, supersedes its events, audits and notifies", async () => {
    punch();
    const out = await svc.revokeAttendanceDay(actor("super"), "emp", FRI, REASON, NOW);
    expect(out).toMatchObject({ workDate: FRI, voidedById: "super", voidReason: REASON });
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({ voidedAt: NOW, voidedById: "super", voidReason: REASON });
    expect(events[0].status).toBe("SUPERSEDED");
    expect(audits.at(-1)).toMatchObject({
      actor: "super",
      action: "attendance.revoked",
      entity: "AttendanceRecord",
      meta: { targetUserId: "emp", reason: REASON, before: { status: "PUNCHED" }, after: { status: "REVOKED" } }
    });
    expect(notifications.at(-1)).toMatchObject({ userId: "emp", body: REASON });
    expect(notifications.at(-1)!.email).toBeUndefined();
    await expect(svc.revokeAttendanceDay(actor("super"), "emp", FRI, REASON, NOW)).rejects.toMatchObject({ statusCode: 409 });
  });

  it("a voided day lets the person file a new correction (the voided punch is not its 'original')", async () => {
    punch();
    await svc.revokeAttendanceDay(actor("super"), "emp", FRI, REASON, NOW);
    const filed = await reg.requestRegularization({ userId: "emp", workDate: FRI, punchInAt: `${FRI}T09:30:00Z`, punchOutAt: `${FRI}T17:30:00Z`, reason: "Forgot to punch again", now: NOW });
    expect(filed).toMatchObject({ status: "PENDING", originalPunchInAt: null });
  });

  it("another tenant's person, or a day with no punch, is a 404", async () => {
    await expect(svc.revokeAttendanceDay(actor("super"), "someone-elsewhere", FRI, REASON, NOW)).rejects.toMatchObject({ statusCode: 404 });
    await expect(svc.revokeAttendanceDay(actor("super"), "emp", "2026-11-19", REASON, NOW)).rejects.toMatchObject({ statusCode: 404 });
  });
});

describe("revoke an approved correction", () => {
  it("cancels the request, voids its punch, frees the monthly cap, and the person can correct again", async () => {
    const filed = await reg.requestRegularization({ userId: "emp", workDate: FRI, punchInAt: `${FRI}T09:00:00Z`, punchOutAt: `${FRI}T17:00:00Z`, reason: "Badge reader was down", now: NOW });
    await reg.decideRegularization({ actor: actor("mgr"), requestId: filed.id, decision: "APPROVE", now: NOW });
    expect(records[0].voidedAt).toBeNull();
    // The cap is 1 a month: a second correction is refused while the first stands.
    await expect(
      reg.requestRegularization({ userId: "emp", workDate: "2026-11-19", punchInAt: "2026-11-19T09:00:00Z", punchOutAt: null, reason: "Another day", now: NOW })
    ).rejects.toMatchObject({ statusCode: 422 });

    const out = await svc.revokeRegularization(actor("super"), filed.id, REASON, NOW);
    expect(out).toMatchObject({ status: "CANCELLED", cancelledById: "super", cancelReason: REASON });
    expect(world.attendanceRegularizationRequest[0]).toMatchObject({ status: "CANCELLED", cancelReason: REASON, cancelledById: "super" });
    expect(records[0]).toMatchObject({ voidedById: "super", voidReason: REASON });
    expect(audits.at(-1)).toMatchObject({ action: "attendance.regularization_revoked", meta: { targetUserId: "emp", before: { status: "APPROVED" }, after: { status: "CANCELLED" } } });
    expect(notifications.at(-1)).toMatchObject({ userId: "emp", body: REASON });

    const mine = await reg.listMyRegularizations("emp");
    expect(mine[0]).toMatchObject({ status: "CANCELLED", cancelReason: REASON });
    const again = await reg.requestRegularization({ userId: "emp", workDate: FRI, punchInAt: `${FRI}T09:15:00Z`, punchOutAt: null, reason: "Corrected again", now: NOW });
    expect(again).toMatchObject({ status: "PENDING", originalPunchInAt: null });
    // A second revoke of the same request is a conflict, not a second write.
    await expect(svc.revokeRegularization(actor("super"), filed.id, REASON, NOW)).rejects.toMatchObject({ statusCode: 409 });
  });

  it("revoking the day a correction wrote cancels that correction too", async () => {
    const filed = await reg.requestRegularization({ userId: "emp", workDate: FRI, punchInAt: `${FRI}T09:00:00Z`, punchOutAt: null, reason: "Badge reader was down", now: NOW });
    await reg.decideRegularization({ actor: actor("mgr"), requestId: filed.id, decision: "APPROVE", now: NOW });
    const out = await svc.revokeAttendanceDay(actor("super"), "emp", FRI, REASON, NOW);
    expect(out.correctionsCancelled).toBe(1);
    expect(world.attendanceRegularizationRequest[0]).toMatchObject({ status: "CANCELLED", cancelledById: "super", cancelReason: REASON });
  });

  it("the approved list is super-admin only, holds approved corrections only, and drops one once revoked", async () => {
    const filed = await reg.requestRegularization({ userId: "emp", workDate: FRI, punchInAt: `${FRI}T09:00:00Z`, punchOutAt: null, reason: "Badge reader was down", now: NOW });
    for (const who of ["admin", "mgr", "emp"]) {
      await expect(svc.listApprovedRegularizations(actor(who), NOW)).rejects.toMatchObject({ statusCode: 403 });
    }
    // Pending is not in it.
    expect((await svc.listApprovedRegularizations(actor("super"), NOW)).items).toEqual([]);
    await reg.decideRegularization({ actor: actor("mgr"), requestId: filed.id, decision: "APPROVE", now: NOW });
    const listed = await svc.listApprovedRegularizations(actor("super"), NOW);
    expect(listed.items).toEqual([expect.objectContaining({ id: filed.id, status: "APPROVED", workDate: FRI, user: expect.objectContaining({ id: "emp" }) })]);
    await svc.revokeRegularization(actor("super"), filed.id, REASON, NOW);
    expect((await svc.listApprovedRegularizations(actor("super"), NOW)).items).toEqual([]);
  });

  it("a pending or rejected correction cannot be revoked (409), and a bad reason changes nothing (422)", async () => {
    const filed = await reg.requestRegularization({ userId: "emp", workDate: FRI, punchInAt: `${FRI}T09:00:00Z`, punchOutAt: null, reason: "Badge reader was down", now: NOW });
    await expect(svc.revokeRegularization(actor("super"), filed.id, REASON, NOW)).rejects.toMatchObject({ statusCode: 409 });
    await reg.decideRegularization({ actor: actor("mgr"), requestId: filed.id, decision: "APPROVE", now: NOW });
    await expect(svc.revokeRegularization(actor("super"), filed.id, "abc", NOW)).rejects.toMatchObject({ statusCode: 422 });
    expect(world.attendanceRegularizationRequest[0].status).toBe("APPROVED");
    expect(records[0].voidedAt).toBeNull();
  });

  it("a missing (or other tenant's) correction is a 404", async () => {
    await expect(svc.revokeRegularization(actor("super"), "nope", REASON, NOW)).rejects.toMatchObject({ statusCode: 404 });
  });
});

describe("a locked payroll month", () => {
  const lockNovember = () => {
    world.settings.payrollLockEnabled = true;
    world.payrollMonthLock!.push({ id: "lock-1", month: "2026-11", status: "LOCKED", version: 1, snapshotId: "snap-1" });
  };

  it("refuses revoking a day's punch in it; the punch stays", async () => {
    punch();
    lockNovember();
    await expect(svc.revokeAttendanceDay(actor("super"), "emp", FRI, REASON, NOW)).rejects.toMatchObject({ statusCode: 409, code: "PAYROLL_MONTH_LOCKED" });
    expect(records[0].voidedAt).toBeNull();
  });

  it("refuses revoking an approved correction in it, and an admin cancel of approved leave in it", async () => {
    const filed = await reg.requestRegularization({ userId: "emp", workDate: FRI, punchInAt: `${FRI}T09:00:00Z`, punchOutAt: `${FRI}T17:00:00Z`, reason: "Badge reader was down", now: NOW });
    await reg.decideRegularization({ actor: actor("mgr"), requestId: filed.id, decision: "APPROVE", now: NOW });
    const request = await approvedLeave();
    lockNovember();
    await expect(svc.revokeRegularization(actor("super"), filed.id, REASON, NOW)).rejects.toMatchObject({ code: "PAYROLL_MONTH_LOCKED" });
    expect(world.attendanceRegularizationRequest.find((x) => x.id === filed.id)!.status).toBe("APPROVED");
    await expect(svc.adminCancelLeave(actor("super"), request.id, REASON, NOW)).rejects.toMatchObject({ code: "PAYROLL_MONTH_LOCKED" });
    expect(world.leaveRequest[0].status).toBe("APPROVED");
    expect(balanceOf(world, "emp", "type-PL", 2026)).toBe(9);
  });
});
