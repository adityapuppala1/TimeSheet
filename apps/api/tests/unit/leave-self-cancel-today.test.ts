/**
 * The owner cancelling their own approved leave from the punch-in prompt (leave.service.ts#cancelLeave
 * with attendance-leave-guards.service.ts#ownCancelRule). Same in-memory tenant as leave-service.test.ts
 * (tests/helpers/leave-world.ts): unique keys enforced, transactions serialised and rolled back.
 *
 * The rule: approved leave that starts TODAY (the person's own local day) may be cancelled by its
 * owner with a reason of 5 to 500 characters; leave that started BEFORE today stays administrator-only
 * (a request has one `days` total and one reversal, so a cancel would refund days already taken);
 * future leave is unchanged. Nothing is ever sent: the notification pipeline is mocked.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { addType, addUser, balanceOf, credit, emptyWorld, fakePrisma, type LeaveWorld } from "../helpers/leave-world.js";

let world: LeaveWorld = emptyWorld();
const notifications: Array<{ userId: string; category: string }> = [];
const audits: Array<{ actor: string | undefined; action: string; meta: Record<string, unknown> }> = [];

let client: Record<string, unknown> = fakePrisma(world);
vi.mock("../../src/config/prisma.js", () => ({
  prisma: new Proxy({}, { get: (_t, key: string) => client[key] })
}));
vi.mock("../../src/config/tenant-context.js", () => ({ requireTenantContext: () => ({ orgId: "org-1", orgSlug: "acme" }) }));
vi.mock("../../src/services/plan-limits.service.js", () => ({
  isPlanningCapabilityAllowed: async () => true,
  getPlanningEntitlements: async () => ({ leaveManagementEnabled: true, attendanceIntegrationsEnabled: true, attendanceEnabled: true })
}));
vi.mock("../../src/services/planning.service.js", () => ({
  getPlanningSettings: async () => ({ workingDays: [1, 2, 3, 4, 5], defaultWeeklyCapacityHours: 40 })
}));
vi.mock("../../src/services/audit.service.js", () => ({
  audit: async (actor: string | undefined, action: string, _e: string, _id?: string, meta?: Record<string, unknown>) => {
    audits.push({ actor, action, meta: meta ?? {} });
  }
}));
vi.mock("../../src/services/domain-events.js", () => ({ emitDomainEvent: () => undefined }));
vi.mock("../../src/services/notify.service.js", () => ({
  dispatchNotification: async (args: { userId: string; category: string }) => {
    notifications.push({ userId: args.userId, category: args.category });
  }
}));

const svc = await import("../../src/services/leave.service.js");

// Monday 2026-11-23, 10:00 UTC. The leave year is 2026 (January start).
const NOW = new Date("2026-11-23T10:00:00Z");
const LAST_WEEK = new Date("2026-11-16T10:00:00Z");
const REASON = "Came in after all";

beforeEach(() => {
  world = emptyWorld();
  client = fakePrisma(world);
  notifications.length = 0;
  audits.length = 0;
  addUser(world, { id: "mgr", role: "MANAGER" });
  addUser(world, { id: "emp", role: "EMPLOYEE", managerId: "mgr" });
  addUser(world, { id: "peer", role: "EMPLOYEE", managerId: "mgr" });
  addUser(world, { id: "kol", role: "EMPLOYEE", managerId: "mgr", timezone: "Asia/Kolkata" });
  addType(world, { code: "PL", annualQuota: 12 });
  for (const id of ["emp", "peer", "kol"]) credit(world, id, "type-PL", 2026, 12, "ACCRUAL", `ACCRUAL:${id}:type-PL:2026-01`);
});

const actor = (id: string) => ({ id, role: world.users.find((u) => u.id === id)!.role.name, name: id });

/** Applies (a week ahead of time) and approves; returns the request id. */
async function approved(startDate: string, endDate: string, userId = "emp"): Promise<string> {
  const { request } = await svc.applyLeave({ userId, leaveTypeCode: "PL", startDate, endDate, source: "WEB", actorId: userId, now: LAST_WEEK });
  await svc.decideLeave({ actor: actor("mgr"), requestId: request.id, decision: "APPROVE", now: LAST_WEEK });
  return request.id;
}

const reversals = () => world.leaveBalanceLedger.filter((l) => l.kind === "CREDIT_REVERSAL");
const statusOf = (id: string) => world.leaveRequest.find((r) => r.id === id)!.status;

describe("owner cancels approved leave that starts today", () => {
  it("is allowed with a reason: cancelled, the whole request refunded, audited, no notification (as the own cancel)", async () => {
    const id = await approved("2026-11-23", "2026-11-24");
    expect(balanceOf(world, "emp", "type-PL", 2026)).toBe(10);
    notifications.length = 0;
    const out = await svc.cancelLeave({ actor: actor("emp"), requestId: id, comment: `  ${REASON}  `, now: NOW });
    expect(out.status).toBe("CANCELLED");
    // Not an administrator's cancel: the row carries no canceller and no admin note.
    expect(out).toMatchObject({ cancelledById: null, cancelReason: null });
    expect(reversals()).toEqual([expect.objectContaining({ delta: 2, idempotencyKey: `REVERSAL:${id}`, userId: "emp" })]);
    expect(balanceOf(world, "emp", "type-PL", 2026)).toBe(12);
    expect(audits.find((a) => a.action === "leave.cancelled")).toMatchObject({
      actor: "emp",
      meta: { byAdmin: false, selfCancelStartingToday: true, reason: REASON, reversedDays: 2, targetUserId: "emp" }
    });
    expect(notifications).toEqual([]);
  });

  it("needs a reason of 5 to 500 characters, and nothing changes without one", async () => {
    const id = await approved("2026-11-23", "2026-11-23");
    for (const bad of [undefined, null, "", "abcd", "   ab   ", "x".repeat(501)]) {
      await expect(svc.cancelLeave({ actor: actor("emp"), requestId: id, comment: bad, now: NOW })).rejects.toMatchObject({
        statusCode: 422,
        code: "LEAVE_CANCEL_COMMENT_REQUIRED"
      });
    }
    expect(statusOf(id)).toBe("APPROVED");
    expect(reversals()).toEqual([]);
  });

  it("'today' is the person's own day: 20:00 UTC on the 22nd is already the 23rd in Kolkata", async () => {
    const id = await approved("2026-11-23", "2026-11-23", "kol");
    const lateSunday = new Date("2026-11-22T20:00:00Z");
    // In UTC this leave is still in the future (no reason needed); in the person's zone it starts today.
    await expect(svc.cancelLeave({ actor: actor("kol"), requestId: id, now: lateSunday })).rejects.toMatchObject({ code: "LEAVE_CANCEL_COMMENT_REQUIRED" });
    expect((await svc.cancelLeave({ actor: actor("kol"), requestId: id, comment: REASON, now: lateSunday })).status).toBe("CANCELLED");
  });
});

describe("owner and leave that started before today", () => {
  it("stays administrator-only, even with a reason: no refund of days already taken", async () => {
    const id = await approved("2026-11-20", "2026-11-24");
    expect(balanceOf(world, "emp", "type-PL", 2026)).toBe(9);
    await expect(svc.cancelLeave({ actor: actor("emp"), requestId: id, comment: REASON, now: NOW })).rejects.toMatchObject({
      statusCode: 409,
      code: "LEAVE_NOT_CANCELLABLE"
    });
    expect(statusOf(id)).toBe("APPROVED");
    expect(reversals()).toEqual([]);
    expect(balanceOf(world, "emp", "type-PL", 2026)).toBe(9);
  });
});

describe("owner and future leave (unchanged)", () => {
  it("cancels with no reason and the balance comes back", async () => {
    const id = await approved("2026-11-30", "2026-12-01");
    const out = await svc.cancelLeave({ actor: actor("emp"), requestId: id, now: NOW });
    expect(out.status).toBe("CANCELLED");
    expect(balanceOf(world, "emp", "type-PL", 2026)).toBe(12);
    expect(audits.find((a) => a.action === "leave.cancelled")?.meta).not.toHaveProperty("selfCancelStartingToday");
  });
});

describe("never someone else's leave", () => {
  it("a colleague or a manager gets a 404 for leave starting today, reason or not, and nothing changes", async () => {
    const id = await approved("2026-11-23", "2026-11-24");
    for (const who of ["peer", "mgr"]) {
      await expect(svc.cancelLeave({ actor: actor(who), requestId: id, comment: REASON, now: NOW })).rejects.toMatchObject({ statusCode: 404 });
    }
    expect(statusOf(id)).toBe("APPROVED");
    expect(reversals()).toEqual([]);
    expect(balanceOf(world, "emp", "type-PL", 2026)).toBe(10);
  });
});

describe("only approved or pending leave", () => {
  it("already-cancelled leave is not cancelled again: no second refund, no second audit", async () => {
    const id = await approved("2026-11-23", "2026-11-24");
    await svc.cancelLeave({ actor: actor("emp"), requestId: id, comment: REASON, now: NOW });
    const again = await svc.cancelLeave({ actor: actor("emp"), requestId: id, comment: REASON, now: NOW });
    expect(again.status).toBe("CANCELLED");
    expect(reversals()).toHaveLength(1);
    expect(audits.filter((a) => a.action === "leave.cancelled")).toHaveLength(1);
    expect(balanceOf(world, "emp", "type-PL", 2026)).toBe(12);
  });

  it("rejected leave starting today is refused", async () => {
    const { request } = await svc.applyLeave({ userId: "emp", leaveTypeCode: "PL", startDate: "2026-11-23", endDate: "2026-11-23", source: "WEB", actorId: "emp", now: LAST_WEEK });
    await svc.decideLeave({ actor: actor("mgr"), requestId: request.id, decision: "REJECT", note: "Short-staffed", now: LAST_WEEK });
    await expect(svc.cancelLeave({ actor: actor("emp"), requestId: request.id, comment: REASON, now: NOW })).rejects.toMatchObject({
      statusCode: 409,
      code: "LEAVE_NOT_CANCELLABLE"
    });
  });
});

describe("balance restored once", () => {
  it("a double click (two concurrent cancels) reverses exactly once", async () => {
    const id = await approved("2026-11-23", "2026-11-25");
    expect(balanceOf(world, "emp", "type-PL", 2026)).toBe(9);
    const results = await Promise.allSettled([
      svc.cancelLeave({ actor: actor("emp"), requestId: id, comment: REASON, now: NOW }),
      svc.cancelLeave({ actor: actor("emp"), requestId: id, comment: REASON, now: NOW })
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(results.find((r) => r.status === "rejected")).toMatchObject({ reason: { statusCode: 409 } });
    expect(statusOf(id)).toBe("CANCELLED");
    expect(reversals()).toHaveLength(1);
    expect(balanceOf(world, "emp", "type-PL", 2026)).toBe(12);
  });
});
