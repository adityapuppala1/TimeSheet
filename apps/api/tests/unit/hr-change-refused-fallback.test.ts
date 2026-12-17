/**
 * HRMS gap fixes 2026-12-16, Lane B1: a request whose every regular checker is turned away by the handler's own
 * refuseChecker (plan 7 D5; PAYROLL_REOPEN when every approver's own figures changed) used to be un-approvable: the
 * refused approvers still counted as "someone else can decide", so the S2 super-admin fallback never opened.
 *
 * Now a regular checker the handler REFUSES (a real refusal, never HR_CHECKER_UNVERIFIED) does not count against the
 * fallback, in create (who is told; 409 when nobody at all is free), in the views (canDecide, "waiting"), and in approve
 * and reject (judged under the locks). The fallback super admin still goes through every rule: never the maker, never
 * refused by the handler (their own figures), fallback setting on (share-locked), and the decision is stored and audited
 * with viaFallback: true. The engine's summary (hrChangeDeciderSummary) tells HR when nobody can approve.
 *
 * Driven through the REAL engine against the in-memory tenant of hr-change-world.ts. The HRMS gate is mocked open; the
 * engine's notices are mocked (not sent). All people are invented.
 */
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { AppError } from "../../src/middleware/error.js";
import type { HrChangeHandler } from "../../src/services/hr-change/registry.js";
import { addHrUser, emptyHrWorld, hrWorldClient, permissionsOf, seedHrRoles, setFallback, type HrChangeWorld } from "../helpers/hr-change-world.js";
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

const ORG = "org-1";
const MONTH = "2026-11";
const OWN = { code: "HR_TEST_OWN_CHANGE", message: "Your own figures changed. Someone else must approve this." };

type WsPayload = { month: string; blocked: string[] };
const applied: string[] = [];

function wsHandler(overrides: Partial<HrChangeHandler<WsPayload>> = {}): HrChangeHandler<WsPayload> {
  return {
    kind: "PAYROLL_REOPEN",
    module: "core",
    scope: "workspace",
    sensitive: false,
    viewPermission: "hr:payroll",
    payloadSchema: z.object({ month: z.string().regex(/^\d{4}-\d{2}$/), blocked: z.array(z.string()) }).strict(),
    field: (p) => p.month,
    fieldLabel: () => "Payroll month",
    mayMake: (actor) => actor.permissions.includes("hr:payroll"),
    readBefore: async (_tx, _subject, p) => `version:${p.month}`,
    after: () => "reopen",
    mask: (value) => (value.startsWith("version:") ? "Locked" : "Open for corrections"),
    refuseChecker: (checkerId, p) => (p.blocked.some((id) => id.toLowerCase() === checkerId.toLowerCase()) ? OWN : null),
    apply: async (ctx) => {
      applied.push(ctx.checkerId);
    },
    ...overrides
  };
}

let world: HrChangeWorld;
let client: Record<string, any>;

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

/** Meera (HR, hr:payroll, no hr:approve) asks; Kiran and Hana (HR_ADMIN) are the regular checkers; Root and Sam super admins. */
const create = (blocked: string[], who = "meera", role = "HR") =>
  run(() => svc.createHrChangeRequest(actor(who, role), { kind: "PAYROLL_REOPEN", subjectUserId: "ignored", payload: { month: MONTH, blocked }, reason: "Late leave approval" }));
const approve = (who: string, role: string, id: string, payloadHash: string) => run(() => svc.approveHrChangeRequest(actor(who, role), id, { payloadHash }));

function fallback(on: boolean): void {
  setFallback(world, on);
  vi.mocked(settings.getHrmsSettings).mockResolvedValue({ checkerFallbackToSuperAdmin: on } as never);
}

beforeEach(() => {
  world = emptyHrWorld();
  seedHrRoles(world);
  ({ client } = hrWorldClient(world));
  addHrUser(world, { id: "meera", role: "HR", name: "Meera Test" });
  addHrUser(world, { id: "kiran", role: "HR_ADMIN", name: "Kiran Test" });
  addHrUser(world, { id: "hana", role: "HR_ADMIN", name: "Hana Test" });
  addHrUser(world, { id: "root", role: "SUPER_ADMIN", name: "Root Test" });
  addHrUser(world, { id: "sam", role: "SUPER_ADMIN", name: "Sam Test" });
  fallback(false);
  registry.resetHrChangeHandlersForTests();
  registry.registerHrChangeHandler(wsHandler());
  applied.length = 0;
  vi.mocked(notices.noticeChangeRequested).mockClear();
});

afterEach(() => {
  registry.resetHrChangeHandlersForTests();
});

describe("B1: every regular checker refused by the handler", () => {
  it("fallback off: create is refused 409 HR_NO_ELIGIBLE_CHECKER (nothing stored); one free checker is enough", async () => {
    const refused = await refusedWith(create(["kiran", "hana"]));
    expect(refused).toMatchObject({ statusCode: 409, code: "HR_NO_ELIGIBLE_CHECKER" });
    expect(refused.message).toMatch(/Let a super admin approve/);
    expect(world.hrChangeRequest).toEqual([]);
    await expect(create(["kiran"])).resolves.toMatchObject({ status: "PENDING" });
  });

  it("fallback on: the request is made, the super admins are told, and one who is free approves it through the fallback (audited)", async () => {
    fallback(true);
    const made = await create(["kiran", "hana"]);
    await vi.waitFor(() => expect(notices.noticeChangeRequested).toHaveBeenCalledTimes(1));
    expect([...vi.mocked(notices.noticeChangeRequested).mock.calls[0][1]].sort()).toEqual(["root", "sam"]);

    // The refused regulars still see their own refusal; Root sees the request as his to decide, in the view and "waiting".
    expect(await run(() => svc.getHrChangeRequestView(actor("kiran", "HR_ADMIN"), made.id))).toMatchObject({ canDecide: false, blockedReason: OWN.message });
    expect(await run(() => svc.getHrChangeRequestView(actor("root", "SUPER_ADMIN"), made.id))).toMatchObject({ canDecide: true, blockedReason: null });
    const waiting = await run(() => svc.listHrChangeRequests(actor("root", "SUPER_ADMIN"), { scope: "waiting" }));
    expect(waiting.items.map((i) => i.id)).toEqual([made.id]);
    expect(waiting.counts.waiting).toBe(1);
    expect(await run(() => svc.hrChangeDeciderSummary(made.id))).toEqual({ eligible: 0, viaFallback: true, none: false });

    const decided = await approve("root", "SUPER_ADMIN", made.id, made.payloadHash);
    expect(decided).toMatchObject({ status: "APPROVED", viaFallback: true, checker: { id: "root" } });
    expect(applied).toEqual(["root"]);
    const audit = world.auditLog.find((a) => a.action === "hr.change_approved")!;
    expect(audit).toMatchObject({ actorId: "root" });
    expect(audit.metadata).toMatchObject({ viaFallback: true, makerId: "meera" });
    expect(world.hrChangeRequest[0]).toMatchObject({ status: "APPROVED", viaFallback: true, checkerId: "root" });
  });

  it("the fallback never lets the maker or a super admin whose own figures changed approve", async () => {
    fallback(true);
    addHrUser(world, { id: "tess", role: "SUPER_ADMIN", name: "Tess Test" });
    // Root made it (super admins hold hr:payroll); Sam's own figures changed; Kiran and Hana too. Tess is free.
    const made = await create(["kiran", "hana", "sam"], "root", "SUPER_ADMIN");
    expect(await refusedWith(approve("root", "SUPER_ADMIN", made.id, made.payloadHash))).toMatchObject({ statusCode: 403, code: "HR_SELF_MAKER" });
    expect(await refusedWith(approve("sam", "SUPER_ADMIN", made.id, made.payloadHash))).toMatchObject({ statusCode: 403, code: OWN.code });
    expect(await run(() => svc.getHrChangeRequestView(actor("sam", "SUPER_ADMIN"), made.id))).toMatchObject({ canDecide: false, blockedReason: OWN.message });
    expect(applied).toEqual([]);
    expect(world.hrChangeRequest[0]).toMatchObject({ status: "PENDING" });
    expect(await run(() => svc.hrChangeDeciderSummary(made.id))).toEqual({ eligible: 0, viaFallback: true, none: false });
    // Tess leaves: nobody is left, and the summary says so.
    world.user.find((u) => u.id === "tess")!.status = "DEACTIVATED";
    expect(await run(() => svc.hrChangeDeciderSummary(made.id))).toEqual({ eligible: 0, viaFallback: false, none: true });
    // With nobody free at all, a new request is refused up front (fallback on: the copy says super admins are part of it).
    await run(() => svc.cancelHrChangeRequest(actor("root", "SUPER_ADMIN"), made.id, {}));
    const refused = await refusedWith(create(["kiran", "hana", "sam"], "root", "SUPER_ADMIN"));
    expect(refused).toMatchObject({ statusCode: 409, code: "HR_NO_ELIGIBLE_CHECKER" });
    // Neutral: Root (a super admin) is the maker here, not "part of the change".
    expect(refused.message).toBe("No approver is free to decide this: each one asked for it or is part of the change. Give the approver role to someone else.");
    await expect(approve("tess", "SUPER_ADMIN", made.id, made.payloadHash)).rejects.toBeInstanceOf(AppError);
  });

  it("with one free regular checker the fallback stays shut (HR_FALLBACK_NOT_NEEDED), as before", async () => {
    fallback(true);
    const made = await create(["kiran"]);
    expect(await refusedWith(approve("root", "SUPER_ADMIN", made.id, made.payloadHash))).toMatchObject({ statusCode: 403, code: "HR_FALLBACK_NOT_NEEDED" });
    expect(await run(() => svc.getHrChangeRequestView(actor("root", "SUPER_ADMIN"), made.id))).toMatchObject({ canDecide: false });
    const waiting = await run(() => svc.listHrChangeRequests(actor("root", "SUPER_ADMIN"), { scope: "waiting" }));
    expect(waiting.items).toEqual([]);
    expect(waiting.counts.waiting).toBe(0);
    expect(await run(() => svc.hrChangeDeciderSummary(made.id))).toEqual({ eligible: 1, viaFallback: false, none: false });
    await expect(approve("hana", "HR_ADMIN", made.id, made.payloadHash)).resolves.toMatchObject({ status: "APPROVED", viaFallback: false });
  });

  it("the fallback switched off after the request was made: the super admin is refused again (judged under the locks)", async () => {
    fallback(true);
    const made = await create(["kiran", "hana"]);
    fallback(false);
    expect(await refusedWith(approve("root", "SUPER_ADMIN", made.id, made.payloadHash))).toMatchObject({ statusCode: 403, code: "HR_FALLBACK_OFF" });
    expect(await run(() => svc.hrChangeDeciderSummary(made.id))).toEqual({ eligible: 0, viaFallback: false, none: true });
  });

  it("a refuser that cannot be trusted narrows nothing: an unreadable payload or a throwing refuser never opens the fallback", async () => {
    fallback(true);
    const made = await create(["kiran", "hana"]);
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      world.hrChangeRequest[0].payloadEnc = "v1:damaged";
      expect(await refusedWith(approve("root", "SUPER_ADMIN", made.id, made.payloadHash))).toMatchObject({ statusCode: 403, code: "HR_FALLBACK_NOT_NEEDED" });
      expect(await run(() => svc.getHrChangeRequestView(actor("root", "SUPER_ADMIN"), made.id))).toMatchObject({ canDecide: false });
      expect(await run(() => svc.hrChangeDeciderSummary(made.id))).toBeNull();
    } finally {
      errors.mockRestore();
    }
    // A refuser that throws for everyone: no regular counts as refused, so the fallback stays shut at create too.
    registry.resetHrChangeHandlersForTests();
    registry.registerHrChangeHandler(
      wsHandler({
        refuseChecker: () => {
          throw new Error("boom");
        }
      })
    );
    world.hrChangeRequest.length = 0;
    const quiet = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      vi.mocked(notices.noticeChangeRequested).mockClear();
      await create([]);
      await vi.waitFor(() => expect(notices.noticeChangeRequested).toHaveBeenCalledTimes(1));
      expect([...vi.mocked(notices.noticeChangeRequested).mock.calls[0][1]].sort()).toEqual(["hana", "kiran"]);
    } finally {
      quiet.mockRestore();
    }
  });

  it("a fallback super admin may reject it too; two fallback approvals at once apply once", async () => {
    fallback(true);
    const first = await create(["kiran", "hana"]);
    const rejected = await run(() => svc.rejectHrChangeRequest(actor("sam", "SUPER_ADMIN"), first.id, { note: "Not needed after all." }));
    expect(rejected).toMatchObject({ status: "REJECTED", viaFallback: true });

    const second = await create(["kiran", "hana"]);
    const both = await Promise.allSettled([approve("root", "SUPER_ADMIN", second.id, second.payloadHash), approve("sam", "SUPER_ADMIN", second.id, second.payloadHash)]);
    expect(both.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect((both.find((r) => r.status === "rejected") as PromiseRejectedResult).reason).toMatchObject({ statusCode: 409, code: "HR_REQUEST_DECIDED" });
    expect(applied).toHaveLength(1);
  });
});
