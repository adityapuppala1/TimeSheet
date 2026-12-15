/**
 * Plan 1b Task 6: the engine hands its notices to notices.ts only AFTER the transaction committed,
 * to the right audiences, and a failing notice never undoes or fails a decision. notices.ts itself
 * is mocked here (its copy and mail legs are tests/unit/hr-change-notices.test.ts).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { addHrUser, emptyHrWorld, hrWorldClient, permissionsOf, seedHrRoles, setFallback, type HrChangeWorld } from "../helpers/hr-change-world.js";
import { makeTestHandler, TEST_HANDLER } from "../helpers/hr-test-handler.js";
import { runInTenant } from "../helpers/tenant-context.js";

const gate = vi.hoisted(() => ({ world: null as null | { hrmsSettings: Array<Record<string, any>> }, inTx: false, events: [] as Array<{ name: string; inTx: boolean; args: any[] }>, fail: false }));

vi.mock("../../src/services/hrms-settings.service.js", () => ({
  assertHrmsModuleEnabled: vi.fn(async () => ({})),
  getHrmsSettings: vi.fn(async () => ({ checkerFallbackToSuperAdmin: Boolean(gate.world?.hrmsSettings[0]?.checkerFallbackToSuperAdmin) }))
}));
vi.mock("../../src/services/hr-change/notices.js", () => {
  const record = (name: string) =>
    vi.fn(async (...args: any[]) => {
      gate.events.push({ name, inTx: gate.inTx, args });
      if (gate.fail) throw new Error("mail is down");
    });
  return { noticeChangeRequested: record("requested"), noticeChangeDecided: record("decided"), noticeSubject: record("subject") };
});

const registry = await import("../../src/services/hr-change/registry.js");
const svc = await import("../../src/services/hr-change/hr-change.service.js");

let world: HrChangeWorld;
let client: Record<string, any>;
const actor = (id: string, role: string) => ({ id, role, permissions: permissionsOf(role), ip: "10.0.0.7" });
const run = <T>(fn: () => Promise<T>) => runInTenant(client as never, fn, "org-1");
const create = (a = actor("maker", "HR_ADMIN")) =>
  run(() => svc.createHrChangeRequest(a, { kind: "PROFILE_SENSITIVE", subjectUserId: "subject", payload: { field: "designation", value: "Senior Engineer" }, reason: "Promoted in the December review" } as never));
const names = () => gate.events.map((e) => e.name);
const settle = () => vi.waitFor(() => expect(gate.events.length).toBeGreaterThan(0));

beforeEach(() => {
  world = emptyHrWorld();
  seedHrRoles(world);
  setFallback(world, false);
  gate.world = world;
  gate.events = [];
  gate.fail = false;
  gate.inTx = false;
  ({ client } = hrWorldClient(world));
  const original = client.$transaction;
  client.$transaction = async (fn: (tx: unknown) => Promise<unknown>) => {
    gate.inTx = true;
    try {
      return await original(fn);
    } finally {
      gate.inTx = false;
    }
  };
  addHrUser(world, { id: "maker", role: "HR_ADMIN", name: "Mira Maker" });
  addHrUser(world, { id: "checker", role: "HR_ADMIN", name: "Chen Checker" });
  addHrUser(world, { id: "subject", role: "EMPLOYEE", name: "Sam Subject", designation: "Staff Accountant" });
  addHrUser(world, { id: "boss", role: "SUPER_ADMIN", name: "Bea Boss" });
  registry.resetHrChangeHandlersForTests();
  registry.registerHrChangeHandler(TEST_HANDLER);
});
afterEach(() => registry.resetHrChangeHandlersForTests());

describe("create", () => {
  it("tells the subject FIRST, then the checkers (not the maker or subject), after the commit, with no value", async () => {
    const view = await create();
    await vi.waitFor(() => expect(names()).toEqual(["subject", "requested"]));
    expect(gate.events.every((e) => !e.inTx)).toBe(true);
    const [subject, requested] = gate.events;
    expect(requested.args[1]).toEqual(["checker"]);
    expect(requested.args[0]).toEqual({ id: view.id, kind: "PROFILE_SENSITIVE", fieldLabel: "Designation", subjectUserId: "subject", subjectName: "Sam Subject", makerId: "maker", makerName: "Mira Maker" });
    expect(subject.args[1]).toBe("requested");
    expect(JSON.stringify(gate.events)).not.toMatch(/Senior Engineer|Staff Accountant|Promoted in the/);
  });

  it("with the fallback path the super admins (minus maker and subject) are the checkers", async () => {
    world.user = world.user.filter((u) => u.id !== "checker");
    world.userRole = world.userRole.filter((r) => r.userId !== "checker");
    setFallback(world, true);
    await create();
    await vi.waitFor(() => expect(names()).toContain("requested"));
    expect(gate.events.find((e) => e.name === "requested")!.args[1]).toEqual(["boss"]);
  });

  it("a failed name lookup still sends the subject's notice, with placeholder names, and logs no message", async () => {
    const findMany = client.user.findMany;
    let failed = false;
    client.user.findMany = (args: { select?: Record<string, unknown> }) => {
      // The first names lookup is the notice's own (it starts before the view's).
      if (!failed && args?.select?.avatarUrl) {
        failed = true;
        return Promise.reject(new Error("db down: SELECT secret-detail"));
      }
      return findMany(args);
    };
    const err = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const view = await create();
    await vi.waitFor(() => expect(names()).toEqual(["subject", "requested"]));
    expect(failed).toBe(true);
    expect(gate.events[0].args[0]).toEqual({ id: view.id, kind: "PROFILE_SENSITIVE", fieldLabel: "Designation", subjectUserId: "subject", subjectName: "a colleague", makerId: "maker", makerName: "Someone" });
    expect(gate.events[0].args[1]).toBe("requested");
    const logged = err.mock.calls.flat().map(String).join(" ");
    expect(logged).toContain(view.id);
    expect(logged).not.toContain("secret-detail");
    err.mockRestore();
    client.user.findMany = findMany;
  });

  it("a non-sensitive handler sends no subject notice", async () => {
    registry.resetHrChangeHandlersForTests();
    registry.registerHrChangeHandler(makeTestHandler({ sensitive: false }));
    await create();
    await vi.waitFor(() => expect(names()).toEqual(["requested"]));
  });

  it("a failing notice never fails the create", async () => {
    gate.fail = true;
    const err = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const view = await create();
    expect(view.status).toBe("PENDING");
    await settle();
    err.mockRestore();
  });
});

describe("decisions", () => {
  it("approve tells the maker and, for a sensitive kind, the subject, after the commit", async () => {
    const { id } = await create();
    await vi.waitFor(() => expect(gate.events).toHaveLength(2));
    gate.events = [];
    const hash = world.hrChangeRequest.find((r) => r.id === id)!.payloadHash;
    await run(() => svc.approveHrChangeRequest(actor("checker", "HR_ADMIN"), id, { payloadHash: hash }));
    await vi.waitFor(() => expect(names()).toEqual(["decided", "subject"]));
    expect(gate.events.every((e) => !e.inTx)).toBe(true);
    expect(gate.events[0].args.slice(1)).toEqual(["APPROVED", "Chen Checker"]);
    expect(gate.events[1].args[1]).toBe("applied");
  });

  it("reject tells the maker only", async () => {
    const { id } = await create();
    await vi.waitFor(() => expect(gate.events).toHaveLength(2));
    gate.events = [];
    await run(() => svc.rejectHrChangeRequest(actor("checker", "HR_ADMIN"), id, { note: "Not supported by policy" }));
    await vi.waitFor(() => expect(names()).toEqual(["decided"]));
    expect(gate.events[0].args.slice(1)).toEqual(["REJECTED", "Chen Checker"]);
  });

  it("a failing notice never fails or undoes the approval", async () => {
    const { id } = await create();
    await vi.waitFor(() => expect(gate.events).toHaveLength(2));
    gate.fail = true;
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const hash = world.hrChangeRequest.find((r) => r.id === id)!.payloadHash;
    const view = await run(() => svc.approveHrChangeRequest(actor("checker", "HR_ADMIN"), id, { payloadHash: hash }));
    expect(view.status).toBe("APPROVED");
    expect(world.user.find((u) => u.id === "subject")!.designation).toBe("Senior Engineer");
    warn.mockRestore();
  });

  it("the sweep's rows are told to their makers by notifyExpiredHrChanges, after commit", async () => {
    const { id } = await create();
    await vi.waitFor(() => expect(gate.events).toHaveLength(2));
    gate.events = [];
    world.hrChangeRequest.find((r) => r.id === id)!.expiresAt = new Date(Date.now() - 1000);
    const expired = await run(() => svc.expireDueHrChangeRequests());
    expect(expired.map((r) => r.id)).toEqual([id]);
    await run(() => svc.notifyExpiredHrChanges(expired));
    expect(gate.events.map((e) => [e.name, e.inTx, e.args[1]])).toEqual([["decided", false, "EXPIRED"]]);
    // TEST_HANDLER has no subjectLink: the notice is called exactly as 1b did, with no link option.
    expect(gate.events[0].args).toHaveLength(3);
  });

  it("the expiry notice carries the handler's subjectLink, like the decided notice (plan 2 D7)", async () => {
    registry.resetHrChangeHandlersForTests();
    registry.registerHrChangeHandler(makeTestHandler({ subjectLink: "/app/profile/hr" }));
    const { id } = await create();
    await vi.waitFor(() => expect(gate.events).toHaveLength(2));
    gate.events = [];
    world.hrChangeRequest.find((r) => r.id === id)!.expiresAt = new Date(Date.now() - 1000);
    const expired = await run(() => svc.expireDueHrChangeRequests());
    expect(expired).toEqual([expect.objectContaining({ id, kind: "PROFILE_SENSITIVE" })]);
    await run(() => svc.notifyExpiredHrChanges(expired));
    expect(gate.events.map((e) => e.args.slice(1))).toEqual([["EXPIRED", null, { link: "/app/profile/hr" }]]);
  });
});

describe("the sweep survives a failing row", () => {
  const due = (id: string) => ({
    id, kind: "PROFILE_SENSITIVE", status: "PENDING", subjectUserId: "subject", makerId: "maker", checkerId: null, field: "designation",
    fieldLabel: "Designation", pendingKey: `k-${id}`, beforeMasked: null, afterMasked: "XXXX",
    createdAt: new Date("2026-01-01T00:00:00Z"), expiresAt: new Date("2026-01-01T00:00:00Z"), decidedAt: null
  });

  it("one row's flip failing is logged by id and code only, and the rest still expire and are returned", async () => {
    world.hrChangeRequest.push(due("a-1"), due("a-2"), due("a-3"));
    const original = client.$transaction;
    let calls = 0;
    client.$transaction = async (fn: (tx: unknown) => Promise<unknown>) => {
      calls += 1;
      if (calls === 2) throw Object.assign(new Error("deadlock on row a-2 with secret-detail"), { code: "P2034" });
      return original(fn);
    };
    const err = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const expired = await run(() => svc.expireDueHrChangeRequests(new Date("2026-06-01T00:00:00Z")));
    expect(expired.map((r) => r.id)).toEqual(["a-1", "a-3"]);
    expect(world.hrChangeRequest.find((r) => r.id === "a-2")!.status).toBe("PENDING");
    const logged = err.mock.calls.flat().map(String).join(" ");
    expect(logged).toContain("a-2");
    expect(logged).toContain("P2034");
    expect(logged).not.toContain("secret-detail");
    err.mockRestore();
  });

  it("hands each flipped batch to onBatch as it goes, so a later failing read loses no notice", async () => {
    for (let i = 0; i < 501; i++) world.hrChangeRequest.push(due(`b-${String(i).padStart(4, "0")}`));
    const findMany = client.hrChangeRequest.findMany;
    let reads = 0;
    client.hrChangeRequest.findMany = (args: unknown) => {
      reads += 1;
      if (reads === 2) return Promise.reject(new Error("connection lost"));
      return findMany(args);
    };
    const batches: string[][] = [];
    await expect(
      run(() => svc.expireDueHrChangeRequests(new Date("2026-06-01T00:00:00Z"), async (rows) => void batches.push(rows.map((r) => r.id))))
    ).rejects.toThrow("connection lost");
    client.hrChangeRequest.findMany = findMany;
    expect(batches).toHaveLength(1);
    expect(batches[0]).toHaveLength(500);
  }, 30_000);
});
