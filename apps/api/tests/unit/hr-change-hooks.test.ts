/**
 * HRMS phase 5 (plan 5 Task 2, D7): the 1b engine's optional handler hooks, driven through the REAL
 * engine (services/hr-change/hr-change.service.ts) against the in-memory tenant of
 * tests/helpers/hr-change-world.ts, through the REAL tenant context, with the test-only handler.
 *
 *   - assertAvailable: a gate run before create's and approve's transaction (never under a lock). An AppError
 *     refuses; anything else is 500 HR_APPLY_FAILED, logged by code. Reject, cancel, reveal and the expiry
 *     sweep never call it, so a request stays closable.
 *   - onClosed: part of the transaction that rejects, cancels or expires a request, never of an approval. A throw rolls it back.
 *   - afterApproved: a post-commit side effect, in the background, with the parsed payload and the canonical
 *     ids. A throw is logged by request id and code and never reaches the caller.
 *
 * The HRMS gate is mocked with a mutable switch; the engine's notices are mocked (not sent).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppError } from "../../src/middleware/error.js";
import { addHrUser, emptyHrWorld, hrWorldClient, permissionsOf, seedHrRoles, setFallback, type HrChangeWorld, type RawStatement } from "../helpers/hr-change-world.js";
import { applyCalls, makeTestHandler, type TestPayload } from "../helpers/hr-test-handler.js";
import { runInTenant } from "../helpers/tenant-context.js";

const gate = vi.hoisted(() => ({ moduleOff: false, order: [] as string[] }));

vi.mock("../../src/services/hrms-settings.service.js", async () => {
  const { AppError: Err } = await import("../../src/middleware/error.js");
  return {
    assertHrmsModuleEnabled: vi.fn(async () => {
      gate.order.push("moduleGate");
      if (gate.moduleOff) throw new Err(403, "People (HR) is switched off for this workspace.", { code: "HRMS_MODULE_OFF" });
      return {};
    }),
    getHrmsSettings: vi.fn(async () => ({ checkerFallbackToSuperAdmin: false }))
  };
});

vi.mock("../../src/services/hr-change/notices.js", () => ({
  noticeChangeRequested: vi.fn(async () => undefined),
  noticeChangeDecided: vi.fn(async () => undefined),
  noticeSubject: vi.fn(async () => undefined)
}));

const registry = await import("../../src/services/hr-change/registry.js");
const svc = await import("../../src/services/hr-change/hr-change.service.js");

const ORG = "org-1";
const NEW_VALUE = "Senior Engineer";
const OLD_VALUE = "Staff Accountant";
const MARKER = "Zq-private-marker-77";

let world: HrChangeWorld;
let client: Record<string, any>;
let calls: string[];
let raw: RawStatement[];

/** What the hooks saw, and how they behave this test. */
let available: { calls: number; refuse: null | "app" | "other" };
let after: { calls: Array<Record<string, unknown>>; throws: boolean; sawCommitted: boolean[] };
let flagAtApprove: boolean;

const actor = (id: string, role: string) => ({ id, role, permissions: permissionsOf(role), ip: "10.0.0.7" });
const MAKER = () => actor("maker", "HR_ADMIN");
const CHECKER = () => actor("checker", "HR_ADMIN");
const run = <T>(fn: () => Promise<T>) => runInTenant(client as never, fn, ORG);

const create = (payload: TestPayload = { field: "designation", value: NEW_VALUE }, subjectUserId = "subject", a = MAKER()) =>
  run(() => svc.createHrChangeRequest(a, { kind: "PROFILE_SENSITIVE", subjectUserId, payload, reason: "Promoted in the December review" }));
const rowOf = (id: string) => world.hrChangeRequest.find((r) => r.id === id)!;
const approve = (a: ReturnType<typeof actor>, id: string) => run(() => svc.approveHrChangeRequest(a, id, { payloadHash: rowOf(id).payloadHash }));
const designation = (id = "subject") => world.user.find((u) => u.id === id)!.designation;

async function refusedWith(p: Promise<unknown>): Promise<AppError> {
  const error = await p.then(
    () => null,
    (e: unknown) => e
  );
  expect(error, "expected a refusal").toBeInstanceOf(AppError);
  return error as AppError;
}

/** Lets the background afterApproved (runInBackground) finish. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

function hookedHandler() {
  return makeTestHandler({
    async assertAvailable() {
      gate.order.push("assertAvailable");
      available.calls++;
      if (available.refuse === "app") throw new AppError(403, "Probation tracking is off for this workspace.", { code: "TEST_UNAVAILABLE" });
      if (available.refuse === "other") throw Object.assign(new Error(`driver said ${MARKER}`), { code: "ECONNRESET" });
    },
    async afterApproved(ctx) {
      after.calls.push({ ...ctx });
      const row = world.hrChangeRequest.find((r) => r.id === ctx.requestId);
      after.sawCommitted.push(row?.status === "APPROVED" && designation(ctx.subjectUserId) === ctx.payload.value);
      if (after.throws) throw Object.assign(new Error(`notice failed for ${MARKER}`), { code: "EAUTH" });
    },
    async flag() {
      return flagAtApprove ? "SHARED_BANK_ACCOUNT" : null;
    }
  });
}

beforeEach(() => {
  world = emptyHrWorld();
  seedHrRoles(world);
  setFallback(world, false);
  gate.moduleOff = false;
  gate.order = [];
  available = { calls: 0, refuse: null };
  after = { calls: [], throws: false, sawCommitted: [] };
  flagAtApprove = false;
  ({ client, calls, raw } = hrWorldClient(world));
  addHrUser(world, { id: "maker", role: "HR_ADMIN", name: "Mira Maker" });
  addHrUser(world, { id: "checker", role: "HR_ADMIN", name: "Chen Checker" });
  addHrUser(world, { id: "subject", role: "EMPLOYEE", name: "Sam Subject", designation: OLD_VALUE, department: "Finance" });
  addHrUser(world, { id: "other", role: "EMPLOYEE", name: "Oli Other", designation: OLD_VALUE, department: "Finance" });
  addHrUser(world, { id: "hr", role: "HR", name: "Hal HR" });
  applyCalls.length = 0;
  registry.resetHrChangeHandlersForTests();
  registry.registerHrChangeHandler(hookedHandler());
});

afterEach(() => {
  registry.resetHrChangeHandlersForTests();
  vi.restoreAllMocks();
});

describe("assertAvailable (D7)", () => {
  it("assertAvailable runs on create after the module gate and before any lock; its AppError refuses and nothing is written", async () => {
    // The module gate first: switched off, the hook is never asked.
    gate.moduleOff = true;
    expect((await refusedWith(create())).code).toBe("HRMS_MODULE_OFF");
    expect(available.calls).toBe(0);
    gate.moduleOff = false;

    gate.order = [];
    available.refuse = "app";
    const refused = await refusedWith(create());
    expect(refused).toMatchObject({ statusCode: 403, code: "TEST_UNAVAILABLE" });
    expect(gate.order).toEqual(["moduleGate", "assertAvailable"]);
    expect(calls).not.toContain("$transaction");
    expect(raw).toHaveLength(0);
    expect(world.hrChangeRequest).toHaveLength(0);
    expect(world.auditLog).toHaveLength(0);

    // Anything else is a fault: 500 HR_APPLY_FAILED, logged by kind and code, never the message.
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    available.refuse = "other";
    const failed = await refusedWith(create());
    expect(failed).toMatchObject({ statusCode: 500, code: "HR_APPLY_FAILED" });
    expect(failed.message).not.toContain(MARKER);
    expect(log).toHaveBeenCalledWith("[hr-change] PROFILE_SENSITIVE assertAvailable failed (ECONNRESET)");
    expect(JSON.stringify(log.mock.calls)).not.toContain(MARKER);
    expect(world.hrChangeRequest).toHaveLength(0);

    // Passing, it creates as before.
    available.refuse = null;
    const view = await create();
    expect(view.status).toBe("PENDING");
    expect(available.calls).toBe(3);
  });

  it("assertAvailable runs on approve before the transaction; a refusal leaves the request PENDING", async () => {
    const { id } = await create();
    calls.length = 0;
    raw.length = 0;
    gate.order = [];

    available.refuse = "app";
    expect((await refusedWith(approve(CHECKER(), id))).code).toBe("TEST_UNAVAILABLE");
    // After the module gate, and before any transaction or lock.
    expect(gate.order).toEqual(["moduleGate", "assertAvailable"]);
    expect(calls).not.toContain("$transaction");
    expect(raw).toHaveLength(0);
    expect(rowOf(id)).toMatchObject({ status: "PENDING", checkerId: null });
    expect(designation()).toBe(OLD_VALUE);
    expect(applyCalls).toHaveLength(0);
    expect(world.auditLog.filter((a) => a.action === "hr.change_approved")).toHaveLength(0);

    // The module gate refuses first: the hook is not asked.
    gate.order = [];
    gate.moduleOff = true;
    expect((await refusedWith(approve(CHECKER(), id))).code).toBe("HRMS_MODULE_OFF");
    expect(gate.order).toEqual(["moduleGate"]);
    gate.moduleOff = false;

    // Available again: the same request approves.
    available.refuse = null;
    const view = await approve(CHECKER(), id);
    expect(view.status).toBe("APPROVED");
    expect(designation()).toBe(NEW_VALUE);
  });

  it("reject, cancel, reveal and the expiry sweep never call assertAvailable", async () => {
    const a = await create({ field: "designation", value: NEW_VALUE });
    const b = await create({ field: "department", value: "Payroll" });
    const c = await create({ field: "designation", value: NEW_VALUE }, "other");
    const d = await create({ field: "department", value: "Payroll" }, "other");
    expect(available.calls).toBe(4);

    // Every later step would be refused if it asked.
    available.refuse = "app";
    expect((await run(() => svc.rejectHrChangeRequest(CHECKER(), a.id, { note: "Not supported by HR policy" }))).status).toBe("REJECTED");
    expect((await run(() => svc.cancelHrChangeRequest(MAKER(), b.id, {}))).status).toBe("CANCELLED");
    const revealed = await run(() => svc.revealHrChangeRequest(CHECKER(), c.id));
    expect(revealed).toMatchObject({ after: NEW_VALUE });
    const swept = await run(() => svc.expireDueHrChangeRequests(new Date(rowOf(d.id).expiresAt.getTime() + 1000)));
    expect(swept.map((r) => r.id)).toContain(d.id);
    expect(available.calls).toBe(4);
  });
});

describe("afterApproved (D7)", () => {
  it("afterApproved runs once after the approval commits, with the parsed payload and the canonical ids", async () => {
    const { id } = await create();
    // The checker types their id in another case: the hook gets the database's (B1).
    await approve(actor("CHECKER", "HR_ADMIN"), id);
    await settle();
    expect(after.calls).toEqual([
      { requestId: id, subjectUserId: "subject", makerId: "maker", checkerId: "checker", payload: { field: "designation", value: NEW_VALUE }, before: OLD_VALUE }
    ]);
    // It ran after the commit: the request was APPROVED and the value applied when it looked.
    expect(after.sawCommitted).toEqual([true]);
    // Once only: nothing more arrives later.
    await settle();
    expect(after.calls).toHaveLength(1);
  });

  it("afterApproved never runs for a rejected, flagged or failed approval", async () => {
    // Rejected.
    const rejected = await create();
    await run(() => svc.rejectHrChangeRequest(CHECKER(), rejected.id, { note: "Not supported by HR policy" }));

    // Flagged: a clash appeared after the request was made; the approval commits the flag and refuses.
    const flagged = await create({ field: "department", value: "Payroll" });
    flagAtApprove = true;
    expect((await refusedWith(approve(CHECKER(), flagged.id))).code).toBe("HR_FLAG_CHANGED");
    flagAtApprove = false;

    // Failed: the apply refuses, the transaction rolls back.
    registry.resetHrChangeHandlersForTests();
    const failing = makeTestHandler({
      afterApproved: hookedHandler().afterApproved,
      async apply() {
        throw new AppError(409, "The apply refused.", { code: "TEST_APPLY_REFUSED" });
      }
    });
    registry.registerHrChangeHandler(failing);
    const failed = await create({ field: "designation", value: NEW_VALUE }, "other");
    expect((await refusedWith(approve(CHECKER(), failed.id))).code).toBe("TEST_APPLY_REFUSED");
    expect(rowOf(failed.id).status).toBe("PENDING");

    await settle();
    expect(after.calls).toHaveLength(0);
  });

  it("a throwing afterApproved is logged by request id and code and the approval still answers 200", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    after.throws = true;
    const { id } = await create();
    const view = await approve(CHECKER(), id);
    expect(view.status).toBe("APPROVED");
    await settle();
    expect(after.calls).toHaveLength(1);
    expect(log).toHaveBeenCalledWith(`[hr-change] PROFILE_SENSITIVE afterApproved failed for request ${id}: EAUTH`);
    // Never the message, and nothing escapes to the background's own warning.
    expect(JSON.stringify(log.mock.calls)).not.toContain(MARKER);
    expect(JSON.stringify(warn.mock.calls)).not.toContain(MARKER);
    expect(rowOf(id).status).toBe("APPROVED");
    expect(designation()).toBe(NEW_VALUE);
  });
});

describe("onClosed (HR document changes R8)", () => {
  let closed: { calls: Array<Record<string, unknown>>; statusSeen: unknown[]; throws: boolean };
  beforeEach(() => {
    closed = { calls: [], statusSeen: [], throws: false };
    registry.resetHrChangeHandlersForTests();
    registry.registerHrChangeHandler(
      makeTestHandler({
        async onClosed(tx, ctx) {
          closed.calls.push({ ...ctx });
          const row = await tx.hrChangeRequest.findUnique({ where: { id: ctx.requestId as string }, select: { status: true } });
          closed.statusSeen.push(row?.status);
          if (closed.throws) throw Object.assign(new Error(`driver said ${MARKER}`), { code: "ECONNRESET" });
        }
      })
    );
  });

  it("runs once in the closing transaction of a reject, a cancel and an expiry, with the row's own ids, and never for an approval", async () => {
    const a = await create();
    await run(() => svc.rejectHrChangeRequest(CHECKER(), a.id, { note: "Not supported by HR policy" }));
    const b = await create({ field: "department", value: "Payroll" });
    await run(() => svc.cancelHrChangeRequest(MAKER(), b.id, {}));
    const c = await create({ field: "department", value: "Payroll" }, "other");
    await run(() => svc.expireDueHrChangeRequests(new Date(rowOf(c.id).expiresAt.getTime() + 1000)));
    expect(closed.calls).toEqual([
      { requestId: a.id, subjectUserId: "subject", field: "designation" },
      { requestId: b.id, subjectUserId: "subject", field: "department" },
      { requestId: c.id, subjectUserId: "other", field: "department" }
    ]);
    // It saw its own transaction's close.
    expect(closed.statusSeen).toEqual(["REJECTED", "CANCELLED", "EXPIRED"]);

    const d = await create();
    await approve(CHECKER(), d.id);
    await settle();
    expect(closed.calls).toHaveLength(3);
    // A second close is refused before the hook.
    await refusedWith(run(() => svc.cancelHrChangeRequest(MAKER(), b.id, {})));
    expect(closed.calls).toHaveLength(3);
  });

  it("a throw rolls the close back: the request stays PENDING, and the message is never logged", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const { id } = await create();
    closed.throws = true;
    await expect(run(() => svc.rejectHrChangeRequest(CHECKER(), id, { note: "Not supported by HR policy" }))).rejects.toThrow();
    expect(rowOf(id).status).toBe("PENDING");
    await expect(run(() => svc.cancelHrChangeRequest(MAKER(), id, {}))).rejects.toThrow();
    expect(rowOf(id).status).toBe("PENDING");
    expect(world.auditLog.filter((x) => /hr\.change_(rejected|cancelled)/.test(x.action))).toHaveLength(0);
    await run(() => svc.expireDueHrChangeRequests(new Date(rowOf(id).expiresAt.getTime() + 1000))).catch(() => undefined);
    expect(rowOf(id).status).toBe("PENDING");
    expect(JSON.stringify(log.mock.calls)).not.toContain(MARKER);
    // The next sweep closes it.
    closed.throws = false;
    await run(() => svc.expireDueHrChangeRequests(new Date(rowOf(id).expiresAt.getTime() + 1000)));
    expect(rowOf(id).status).toBe("EXPIRED");
  });
});

describe("registration (D7)", () => {
  it("registerHrChangeHandler refuses a hook that is not a function", () => {
    registry.resetHrChangeHandlersForTests();
    expect(() => registry.registerHrChangeHandler(makeTestHandler({ assertAvailable: "yes" as never }))).toThrow(/assertAvailable must be a function/);
    expect(() => registry.registerHrChangeHandler(makeTestHandler({ afterApproved: {} as never }))).toThrow(/afterApproved must be a function/);
    expect(() => registry.registerHrChangeHandler(makeTestHandler({ onClosed: 1 as never }))).toThrow(/onClosed must be a function/);
    expect(registry.hrChangeHandler("PROFILE_SENSITIVE")).toBeNull();
    // Absent hooks are fine (every existing handler), and so are functions.
    registry.registerHrChangeHandler(makeTestHandler());
    expect(registry.hrChangeHandler("PROFILE_SENSITIVE")).not.toBeNull();
  });
});
