/**
 * HRMS phase 7, Task 1: the maker-checker engine's WORKSPACE scope and refuseChecker (plan 7 D5), driven through the
 * REAL engine (services/hr-change/hr-change.service.ts) against the in-memory tenant of tests/helpers/hr-change-world.ts,
 * through the REAL tenant context, with a test workspace handler (kind PAYROLL_REOPEN, module core).
 *
 *   - A workspace request has no person subject: subjectUserId is "workspace" (never a User id: ids are UUIDs), the
 *     engine locks only the maker's row on create and the maker's and checker's rows on a decision, sends no subject or
 *     fraud notice, serves the "Whole workspace" ref with scope "workspace", and never lists it for a person.
 *   - refuseChecker is a handler's own refusal of a would-be checker, after the engine's rules: canDecide false with its
 *     message in the views (the payload opened server-side, never served), and 403 with its code on approve.
 *
 * The HRMS gate is mocked open; the engine's notices are mocked (not sent). All people are invented.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { HR_WORKSPACE_SUBJECT_REF } from "@timesheet/shared";
import { AppError } from "../../src/middleware/error.js";
import type { HrChangeHandler } from "../../src/services/hr-change/registry.js";
import { HR_WORKSPACE_SUBJECT_ID, isWorkspaceSubject } from "../../src/services/hr-change/workspace-subject.js";
import { addHrUser, emptyHrWorld, hrWorldClient, permissionsOf, seedHrRoles, setFallback, type HrChangeWorld } from "../helpers/hr-change-world.js";
import { makeTestHandler } from "../helpers/hr-test-handler.js";
import { runInTenant } from "../helpers/tenant-context.js";

vi.mock("../../src/services/hrms-settings.service.js", () => ({
  assertHrmsModuleEnabled: vi.fn(async () => ({})),
  getHrmsSettings: vi.fn(async () => ({ checkerFallbackToSuperAdmin: false }))
}));

vi.mock("../../src/services/hr-change/notices.js", () => ({
  noticeChangeRequested: vi.fn(async () => undefined),
  noticeChangeDecided: vi.fn(async () => undefined),
  noticeSubject: vi.fn(async () => undefined)
}));

const registry = await import("../../src/services/hr-change/registry.js");
const svc = await import("../../src/services/hr-change/hr-change.service.js");
const notices = await import("../../src/services/hr-change/notices.js");
const settings = await import("../../src/services/hrms-settings.service.js");
const reopen = await import("../../src/services/hr-payroll/payroll-reopen.handler.js");

const ORG = "org-1";
const MONTH = "2026-11";

type WsPayload = { month: string; blocked: string[] };
const applyCalls: Array<{ subjectUserId: string; checkerId: string; month: string }> = [];

const OWN = { code: "HR_TEST_OWN_CHANGE", message: "Your own figures changed. Someone else must approve this." };

function wsHandler(overrides: Partial<HrChangeHandler<WsPayload>> = {}): HrChangeHandler<WsPayload> {
  return {
    kind: "PAYROLL_REOPEN",
    module: "core",
    scope: "workspace",
    sensitive: false,
    payloadSchema: z.object({ month: z.string().regex(/^\d{4}-\d{2}$/), blocked: z.array(z.string()) }).strict(),
    field: (p) => p.month,
    fieldLabel: () => "Payroll month",
    mayMake: (actor) => actor.permissions.includes("hr:payroll"),
    readBefore: async (_tx, _subject, p) => `version:${p.month}`,
    after: () => "reopen",
    mask: (value) => (value.startsWith("version:") ? "Locked" : "Open for corrections"),
    refuseChecker: (checkerId, p) => (p.blocked.some((id) => id.toLowerCase() === checkerId.toLowerCase()) ? OWN : null),
    apply: async (ctx) => {
      applyCalls.push({ subjectUserId: ctx.subjectUserId, checkerId: ctx.checkerId, month: ctx.payload.month });
    },
    ...overrides
  };
}

let world: HrChangeWorld;
let client: Record<string, any>;
let raw: { sql: string; values: unknown[] }[];

const actor = (id: string, role: string) => ({ id, role, permissions: permissionsOf(role), ip: "10.0.0.9" });
const run = <T>(fn: () => Promise<T>) => runInTenant(client as never, fn, ORG);

async function refusedWith(p: Promise<unknown>): Promise<AppError> {
  const error = await p.then(
    () => null,
    (e: unknown) => e
  );
  expect(error, "expected a refusal").toBeInstanceOf(AppError);
  return error as AppError;
}

const create = (blocked: string[] = [], who = "maker", month = MONTH) =>
  run(() => svc.createHrChangeRequest(actor(who, "HR_ADMIN"), { kind: "PAYROLL_REOPEN", subjectUserId: "ignored", payload: { month, blocked }, reason: "Late leave approval" }));

const userLocks = () => raw.filter((r) => r.sql.startsWith("SELECT id FROM `User`"));

beforeEach(() => {
  world = emptyHrWorld();
  seedHrRoles(world);
  setFallback(world, false);
  ({ client, raw } = hrWorldClient(world));
  addHrUser(world, { id: "maker", role: "HR_ADMIN", name: "Meera Test" });
  addHrUser(world, { id: "checker", role: "HR_ADMIN", name: "Ravi Test" });
  addHrUser(world, { id: "second", role: "HR_ADMIN", name: "Asha Test" });
  addHrUser(world, { id: "kiran", role: "EMPLOYEE", name: "Kiran Test" });
  registry.resetHrChangeHandlersForTests();
  applyCalls.length = 0;
  vi.mocked(notices.noticeChangeRequested).mockClear();
  vi.mocked(notices.noticeSubject).mockClear();
  vi.mocked(notices.noticeChangeDecided).mockClear();
  vi.mocked(settings.getHrmsSettings).mockResolvedValue({ checkerFallbackToSuperAdmin: false } as never);
});

afterEach(() => {
  registry.resetHrChangeHandlersForTests();
});

describe("the workspace subject", () => {
  it("is never a valid User id (ids are UUIDs) and matches in any case", () => {
    const schema = readFileSync(path.resolve(fileURLToPath(new URL("../../prisma/schema.prisma", import.meta.url))), "utf8");
    expect(schema).toMatch(/\nmodel User \{\s*\n\s*id\s+String\s+@id @default\(uuid\(\)\)/);
    expect(HR_WORKSPACE_SUBJECT_ID).toBe("workspace");
    expect(HR_WORKSPACE_SUBJECT_ID).not.toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-/);
    expect(isWorkspaceSubject("workspace")).toBe(true);
    expect(isWorkspaceSubject("WorkSpace")).toBe(true);
    expect(isWorkspaceSubject("workspace-1")).toBe(false);
    expect(isWorkspaceSubject("")).toBe(false);
  });
});

describe("workspace scope (D5)", () => {
  it("a workspace request stores the workspace subject, locks only the maker and checker rows, and sends no subject notice", async () => {
    registry.registerHrChangeHandler(wsHandler());
    const view = await create();
    const stored = world.hrChangeRequest.find((r) => r.id === view.id)!;
    expect(stored.subjectUserId).toBe(HR_WORKSPACE_SUBJECT_ID);
    expect(stored.pendingKey).toBe(`PAYROLL_REOPEN:workspace:${MONTH}`);
    expect(stored).toMatchObject({ beforeMasked: "Locked", afterMasked: "Open for corrections" });
    // Create: the maker's row only, never a "workspace" row.
    expect(userLocks()).toHaveLength(1);
    expect(userLocks()[0].values).toEqual(["maker"]);
    const requestedAudit = world.auditLog.find((a) => a.action === "hr.change_requested")!;
    expect(requestedAudit.metadata).toMatchObject({ subjectUserId: "workspace" });

    // The checkers are told, with "Whole workspace" as the subject; nobody gets a subject or fraud notice.
    await vi.waitFor(() => expect(notices.noticeChangeRequested).toHaveBeenCalledTimes(1));
    const [req, recipients] = vi.mocked(notices.noticeChangeRequested).mock.calls[0];
    expect(req).toMatchObject({ subjectUserId: "workspace", subjectName: "Whole workspace", makerName: "Meera Test" });
    expect([...recipients].sort()).toEqual(["checker", "second"]);
    expect(notices.noticeSubject).not.toHaveBeenCalled();

    // Approve: the maker's and the checker's rows (ascending), then the request row.
    raw.length = 0;
    await run(() => svc.approveHrChangeRequest(actor("checker", "HR_ADMIN"), view.id, { payloadHash: view.payloadHash }));
    expect(userLocks()).toHaveLength(1);
    expect(userLocks()[0].values).toEqual(["checker", "maker"]);
    expect(raw[1].sql).toMatch(/^SELECT id FROM `HrChangeRequest` WHERE id = \? FOR UPDATE$/);
    expect(applyCalls).toEqual([{ subjectUserId: "workspace", checkerId: "checker", month: MONTH }]);
    await vi.waitFor(() => expect(notices.noticeChangeDecided).toHaveBeenCalledTimes(1));
    expect(notices.noticeSubject).not.toHaveBeenCalled();
  });

  it("its view has scope 'workspace' and the Whole workspace ref; listSubjectHrChanges never returns it", async () => {
    registry.registerHrChangeHandler(wsHandler());
    const made = await create();
    expect(made.scope).toBe("workspace");
    expect(made.subject).toEqual(HR_WORKSPACE_SUBJECT_REF);

    const seen = await run(() => svc.getHrChangeRequestView(actor("checker", "HR_ADMIN"), made.id));
    expect(seen).toMatchObject({ scope: "workspace", subject: { id: "", name: "Whole workspace", avatarUrl: null }, canDecide: true, blockedReason: null });
    const list = await run(() => svc.listHrChangeRequests(actor("checker", "HR_ADMIN"), { scope: "waiting" }));
    expect(list.items.map((i) => [i.id, i.scope, i.subject.name])).toEqual([[made.id, "workspace", "Whole workspace"]]);

    // Nobody's list: an hr:view holder asking for "workspace" (any case) gets the same 404 as an unknown person.
    for (const id of ["workspace", "WORKSPACE"]) {
      const refused = await refusedWith(run(() => svc.listSubjectHrChanges(actor("checker", "HR_ADMIN"), id, ["PAYROLL_REOPEN"])));
      expect(refused).toMatchObject({ statusCode: 404, code: "HR_PERSON_NOT_FOUND" });
    }
    // And a person's own list never carries it.
    expect(await run(() => svc.listSubjectHrChanges(actor("maker", "HR_ADMIN"), "maker", ["PAYROLL_REOPEN"]))).toEqual([]);
  });

  it("one pending request per (kind, month): a second create is 409 HR_REQUEST_PENDING", async () => {
    registry.registerHrChangeHandler(wsHandler());
    await create();
    expect(await refusedWith(create([], "second"))).toMatchObject({ statusCode: 409, code: "HR_REQUEST_PENDING" });
    // Another month is its own key.
    await expect(create([], "maker", "2026-10")).resolves.toMatchObject({ field: "2026-10" });
    expect(world.hrChangeRequest).toHaveLength(2);
  });

  it("refuseChecker blocks approve with its code and sets can.approve false with the same reason", async () => {
    registry.registerHrChangeHandler(wsHandler());
    const made = await create(["CHECKER"]);

    const seen = await run(() => svc.getHrChangeRequestView(actor("checker", "HR_ADMIN"), made.id));
    expect(seen).toMatchObject({ canDecide: false, blockedReason: OWN.message });
    // The view never carries the payload.
    expect(JSON.stringify(seen)).not.toContain("CHECKER");
    const waiting = await run(() => svc.listHrChangeRequests(actor("checker", "HR_ADMIN"), { scope: "waiting" }));
    expect(waiting.items).toEqual([]);
    const pending = await run(() => svc.listHrChangeRequests(actor("checker", "HR_ADMIN"), { scope: "pending" }));
    expect(pending.items.map((i) => [i.canDecide, i.blockedReason])).toEqual([[false, OWN.message]]);

    const refused = await refusedWith(run(() => svc.approveHrChangeRequest(actor("checker", "HR_ADMIN"), made.id, { payloadHash: made.payloadHash })));
    expect(refused).toMatchObject({ statusCode: 403, code: OWN.code, message: OWN.message });
    expect(applyCalls).toEqual([]);
    expect(world.hrChangeRequest[0]).toMatchObject({ status: "PENDING" });

    // Another checker is not refused, in the view or on approve.
    const other = await run(() => svc.getHrChangeRequestView(actor("second", "HR_ADMIN"), made.id));
    expect(other).toMatchObject({ canDecide: true, blockedReason: null });
    await run(() => svc.approveHrChangeRequest(actor("second", "HR_ADMIN"), made.id, { payloadHash: made.payloadHash }));
    expect(applyCalls).toEqual([{ subjectUserId: "workspace", checkerId: "second", month: MONTH }]);
    // Once decided, nothing is judged (and no payload is opened).
    expect(await run(() => svc.getHrChangeRequestView(actor("checker", "HR_ADMIN"), made.id))).toMatchObject({ status: "APPROVED", canDecide: false, blockedReason: null });
  });

  it("refuseChecker fails closed: a throwing handler or an unreadable payload refuses with a fixed code", async () => {
    registry.registerHrChangeHandler(
      wsHandler({
        refuseChecker: () => {
          throw new Error("boom with 2026-11 inside");
        }
      })
    );
    const made = await create();
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      const seen = await run(() => svc.getHrChangeRequestView(actor("checker", "HR_ADMIN"), made.id));
      expect(seen).toMatchObject({ canDecide: false, blockedReason: "This request can't be checked right now. Try again later." });
      const refused = await refusedWith(run(() => svc.approveHrChangeRequest(actor("checker", "HR_ADMIN"), made.id, { payloadHash: made.payloadHash })));
      expect(refused).toMatchObject({ statusCode: 403, code: "HR_CHECKER_UNVERIFIED" });
      // Damaged ciphertext: the view still fails closed rather than throwing.
      world.hrChangeRequest[0].payloadEnc = "v1:damaged";
      const damaged = await run(() => svc.getHrChangeRequestView(actor("checker", "HR_ADMIN"), made.id));
      expect(damaged).toMatchObject({ canDecide: false, blockedReason: "This request can't be checked right now. Try again later." });
      // Logged by code only, never the message.
      expect(errors.mock.calls.flat().join(" ")).not.toContain("2026-11");
    } finally {
      errors.mockRestore();
    }
  });

  it("the maker never checks; the S2 fallback applies as for a person request", async () => {
    registry.registerHrChangeHandler(wsHandler());
    const made = await create();
    expect(made).toMatchObject({ canDecide: false, blockedReason: "You made this request, so someone else must decide it." });
    expect(await refusedWith(run(() => svc.approveHrChangeRequest(actor("maker", "HR_ADMIN"), made.id, { payloadHash: made.payloadHash })))).toMatchObject({
      statusCode: 403,
      code: "HR_SELF_MAKER"
    });

    // S2: with every other approver gone, a super admin decides only through the fallback.
    world.user = world.user.filter((u) => u.id === "maker" || u.id === "kiran");
    world.userRole = world.userRole.filter((r) => r.userId === "maker" || r.userId === "kiran");
    addHrUser(world, { id: "root", role: "SUPER_ADMIN", name: "Root Test" });
    const off = await refusedWith(run(() => svc.approveHrChangeRequest(actor("root", "SUPER_ADMIN"), made.id, { payloadHash: made.payloadHash })));
    expect(off).toMatchObject({ statusCode: 403, code: "HR_FALLBACK_OFF" });
    setFallback(world, true);
    vi.mocked(settings.getHrmsSettings).mockResolvedValue({ checkerFallbackToSuperAdmin: true } as never);
    const decided = await run(() => svc.approveHrChangeRequest(actor("root", "SUPER_ADMIN"), made.id, { payloadHash: made.payloadHash }));
    expect(decided).toMatchObject({ status: "APPROVED", viaFallback: true, scope: "workspace" });
  });

  it("a cancel by the maker locks the maker's row only", async () => {
    registry.registerHrChangeHandler(wsHandler());
    const made = await create();
    raw.length = 0;
    const cancelled = await run(() => svc.cancelHrChangeRequest(actor("maker", "HR_ADMIN"), made.id, {}));
    expect(cancelled.status).toBe("CANCELLED");
    expect(userLocks()[0].values).toEqual(["maker"]);
  });

  it("a person-scope request naming the workspace id is 404 HR_SUBJECT_NOT_FOUND", async () => {
    registry.registerHrChangeHandler(makeTestHandler());
    for (const id of ["workspace", "Workspace"]) {
      const refused = await refusedWith(
        run(() => svc.createHrChangeRequest(actor("maker", "HR_ADMIN"), { kind: "PROFILE_SENSITIVE", subjectUserId: id, payload: { field: "designation", value: "Lead" }, reason: "Promotion" }))
      );
      expect(refused).toMatchObject({ statusCode: 404, code: "HR_SUBJECT_NOT_FOUND" });
    }
    expect(world.hrChangeRequest).toEqual([]);
  });

  it("registration refuses workspace scope with allowInactiveSubject, sensitive or a subjectLink", () => {
    const refuse = (overrides: Partial<HrChangeHandler<WsPayload>>) => () => registry.registerHrChangeHandler(wsHandler(overrides));
    expect(refuse({ allowInactiveSubject: true })).toThrow(/workspace scope/);
    expect(refuse({ allowInactiveSubject: true, allowDeletedSubject: true })).toThrow(/workspace scope/);
    expect(refuse({ sensitive: true })).toThrow(/workspace scope/);
    expect(refuse({ subjectLink: "/app/people" })).toThrow(/workspace scope/);
    expect(refuse({ scope: "team" as never })).toThrow(/"person" or "workspace"/);
    expect(refuse({ refuseChecker: "no" as never })).toThrow(/refuseChecker must be a function/);
    // A person handler may set any of them, and "person" is the default.
    expect(() => registry.registerHrChangeHandler(makeTestHandler({ scope: "person", allowInactiveSubject: true }))).not.toThrow();
  });

  it("every existing engine test still passes with no handler setting scope: a person request reads scope 'person'", async () => {
    registry.registerHrChangeHandler(makeTestHandler());
    const made = await run(() =>
      svc.createHrChangeRequest(actor("maker", "HR_ADMIN"), { kind: "PROFILE_SENSITIVE", subjectUserId: "kiran", payload: { field: "designation", value: "Lead" }, reason: "Promotion" })
    );
    expect(made).toMatchObject({ scope: "person", subject: { id: "kiran", name: "Kiran Test" } });
    // The subject's and the maker's rows, as before.
    expect(userLocks()[0].values).toEqual(["kiran", "maker"]);
  });
});

describe("the PAYROLL_REOPEN handler", () => {
  it("is a workspace handler for hr:payroll, with fixed masks, a pure refuseChecker and a version-checked apply", async () => {
    const h = reopen.PAYROLL_REOPEN_HANDLER;
    expect(h).toMatchObject({ kind: "PAYROLL_REOPEN", module: "payroll", scope: "workspace", sensitive: false, viewPermission: "hr:payroll" });
    expect(() => registry.registerHrChangeHandler(h)).not.toThrow();
    const payload = { month: MONTH, version: 2, changedUserIds: ["user-asha"], changedTruncated: false };
    expect(h.payloadSchema.parse(payload)).toEqual(payload);
    expect(h.payloadSchema.safeParse({ ...payload, version: 0 }).success).toBe(false);
    expect(h.payloadSchema.safeParse({ ...payload, extra: 1 }).success).toBe(false);
    expect(h.field(payload)).toBe(MONTH);
    expect(h.mayMake!(actor("x", "HR"), HR_WORKSPACE_SUBJECT_ID)).toBe(true);
    expect(h.mayMake!(actor("x", "ADMIN"), HR_WORKSPACE_SUBJECT_ID)).toBe(false);
    // Task 3 filled readBefore and apply: they read the month's lock row (the full flow is in hr-payroll-reopen.test.ts).
    const lockedTx = {
      payrollMonthLock: { findUnique: async () => ({ status: "LOCKED", version: 2, snapshotId: "snap-2" }), updateMany: async () => ({ count: 0 }) },
      $queryRaw: async () => []
    };
    const before = await h.readBefore(lockedTx as never, HR_WORKSPACE_SUBJECT_ID, payload);
    expect(h.mask(before!, MONTH)).toBe("Locked (version 2)");
    expect(h.mask(h.after(payload), MONTH)).toBe("Open for corrections");
    expect(h.refuseChecker!("USER-ASHA", payload)).toMatchObject({ code: "HR_PAYROLL_OWN_CHANGE" });
    expect(h.refuseChecker!("user-ravi", payload)).toBeNull();
    expect(h.refuseChecker!("user-ravi", { ...payload, changedTruncated: true })).toMatchObject({ code: "HR_PAYROLL_OWN_CHANGE" });
    // A month that moved on under the request is never re-opened.
    // (Gap fix B1/D5: apply reads the held lock row first; here it has moved on to version 3.)
    const movedTx = { ...lockedTx, payrollMonthLock: { ...lockedTx.payrollMonthLock, findUnique: async () => ({ status: "LOCKED", version: 3, snapshotId: "snap-3" }) } };
    await expect(h.apply({ tx: movedTx, payload, checkerId: "user-ravi" } as never)).rejects.toMatchObject({ statusCode: 409, code: "PAYROLL_LOCK_CHANGED" });
  });
});
