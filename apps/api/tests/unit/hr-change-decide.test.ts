/**
 * HR maker-checker engine, part 2 (plan 1b Task 5): approve, reject, cancel, expire, reveal and
 * list, against the in-memory tenant of tests/helpers/hr-change-world.ts through the REAL tenant
 * context (runInTenant). The world serialises $transaction (the row locks) and rolls back on throw,
 * records every raw statement (the lock order, D10, and the settings share lock, N6), and omits the
 * sealed columns unless a select names them (N3), as the tenant client does.
 *
 * assertHrmsModuleEnabled and getHrmsSettings are mocked (1a's gate has its own tests); the key ring
 * is swappable per test (rotation, Review Focus 4; no ring, Review Focus 5). The real-MySQL race is
 * tests/integration/hr-change-request.integration.test.ts.
 */
import { randomBytes } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppError } from "../../src/middleware/error.js";
import { addHrUser, emptyHrWorld, hrWorldClient, permissionsOf, roleId, seedHrRoles, setFallback, type HrChangeWorld, type RawStatement } from "../helpers/hr-change-world.js";
import { applyCalls, makeTestHandler, TEST_HANDLER } from "../helpers/hr-test-handler.js";
import { runInTenant } from "../helpers/tenant-context.js";

const gate = vi.hoisted(() => ({
  moduleOff: false,
  keysMissing: false,
  ring: null as unknown,
  world: null as null | { hrmsSettings: Array<Record<string, any>> }
}));

vi.mock("../../src/services/hrms-settings.service.js", async () => {
  const { AppError: Err } = await import("../../src/middleware/error.js");
  return {
    assertHrmsModuleEnabled: vi.fn(async () => {
      if (gate.moduleOff) throw new Err(403, "People (HR) is switched off for this workspace.", { code: "HRMS_MODULE_OFF" });
      return {};
    }),
    getHrmsSettings: vi.fn(async () => ({ checkerFallbackToSuperAdmin: Boolean(gate.world?.hrmsSettings[0]?.checkerFallbackToSuperAdmin) }))
  };
});

vi.mock("../../src/utils/hr-crypto.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../src/utils/hr-crypto.js")>();
  const { AppError: Err } = await import("../../src/middleware/error.js");
  return {
    ...real,
    getHrKeyRing: () => {
      if (gate.keysMissing) throw new Err(503, real.HR_KEYS_MESSAGE, { code: "HR_KEYS_MISSING" });
      return (gate.ring as ReturnType<typeof real.getHrKeyRing> | null) ?? real.getHrKeyRing();
    },
    hrKeyRingConfigured: () => !gate.keysMissing && real.hrKeyRingConfigured()
  };
});
// The notices are tests/unit/hr-change-notice-wiring + hr-change-notices. Real ones here would run in
// the background against the fake world and land their queries in a later test's call counts.
vi.mock("../../src/services/hr-change/notices.js", () => ({
  noticeChangeRequested: vi.fn(async () => undefined),
  noticeChangeDecided: vi.fn(async () => undefined),
  noticeSubject: vi.fn(async () => undefined)
}));

const registry = await import("../../src/services/hr-change/registry.js");
const svc = await import("../../src/services/hr-change/hr-change.service.js");
const hrms = await import("../../src/services/hrms-settings.service.js");
const { parseHrKeyRing } = await import("../../src/config/hr-key-ring.js");

const ORG = "org-1";
const NEW_VALUE = "Senior Engineer";
const OLD_VALUE = "Staff Accountant";

let world: HrChangeWorld;
let client: Record<string, any>;
let calls: string[];
let raw: RawStatement[];

const actor = (id: string, role: string, extra: string[] = []) => ({ id, role, permissions: [...permissionsOf(role), ...extra], ip: "10.0.0.7" });
const MAKER = () => actor("maker", "HR_ADMIN");
const CHECKER = () => actor("checker", "HR_ADMIN");
const run = <T>(fn: () => Promise<T>) => runInTenant(client as never, fn, ORG);

const create = (a = MAKER(), over: Record<string, unknown> = {}) =>
  run(() => svc.createHrChangeRequest(a, { kind: "PROFILE_SENSITIVE", subjectUserId: "subject", payload: { field: "designation", value: NEW_VALUE }, reason: "Promoted in the December review", ...over } as never));
const rowOf = (id: string) => world.hrChangeRequest.find((r) => r.id === id)!;
const approve = (a: ReturnType<typeof actor>, id: string, body: Record<string, unknown> = { payloadHash: rowOf(id).payloadHash }) => run(() => svc.approveHrChangeRequest(a, id, body));
const reject = (a: ReturnType<typeof actor>, id: string, body: unknown = { note: "Not supported by HR policy" }) => run(() => svc.rejectHrChangeRequest(a, id, body));
const cancel = (a: ReturnType<typeof actor>, id: string, body: unknown = {}) => run(() => svc.cancelHrChangeRequest(a, id, body));
const reveal = (a: ReturnType<typeof actor>, id: string) => run(() => svc.revealHrChangeRequest(a, id));
const list = (a: ReturnType<typeof actor>, query: Record<string, unknown>) => run(() => svc.listHrChangeRequests(a, query));
const designation = (id = "subject") => world.user.find((u) => u.id === id)!.designation;
const audits = (action: string) => world.auditLog.filter((a) => a.action === action);

async function refusedWith(p: Promise<unknown>): Promise<AppError> {
  const error = await p.then(
    () => null,
    (e: unknown) => e
  );
  expect(error, "expected a refusal").toBeInstanceOf(AppError);
  return error as AppError;
}

const hexKey = () => randomBytes(32).toString("hex");

/** Runs `before` once, just before the next transaction starts: a change "made by someone else"
 *  between the unlocked pre-checks and the locked decision. */
function beforeNextTransaction(before: () => void) {
  const original = client.$transaction;
  client.$transaction = (fn: (tx: unknown) => Promise<unknown>) => {
    client.$transaction = original;
    before();
    return original(fn);
  };
}

const removeUser = (id: string) => {
  world.user.splice(world.user.findIndex((u) => u.id === id), 1);
  world.userRole = world.userRole.filter((r) => r.userId !== id);
};

beforeEach(() => {
  world = emptyHrWorld();
  seedHrRoles(world);
  setFallback(world, false);
  gate.world = world;
  gate.moduleOff = false;
  gate.keysMissing = false;
  gate.ring = null;
  ({ client, calls, raw } = hrWorldClient(world));
  addHrUser(world, { id: "maker", role: "HR_ADMIN", name: "Mira Maker" });
  addHrUser(world, { id: "checker", role: "HR_ADMIN", name: "Chen Checker" });
  addHrUser(world, { id: "subject", role: "EMPLOYEE", name: "Sam Subject", designation: OLD_VALUE, department: "Finance" });
  addHrUser(world, { id: "boss", role: "SUPER_ADMIN", name: "Bea Boss" });
  addHrUser(world, { id: "hr", role: "HR", name: "Hal HR" });
  addHrUser(world, { id: "admin", role: "ADMIN", name: "Ada Admin" });
  applyCalls.length = 0;
  registry.resetHrChangeHandlersForTests();
  registry.registerHrChangeHandler(TEST_HANDLER);
});

afterEach(() => {
  registry.resetHrChangeHandlersForTests();
});

describe("the note of a decision about pay", () => {
  const NOTE = "From 41,00,000 to 44,00,000";
  beforeEach(() => registry.registerHrChangeHandler(makeTestHandler({ kind: "PAY_RECORD" })));
  const pay = async () => (await create(MAKER(), { kind: "PAY_RECORD" })).id;

  it("is stored sealed only, and read back by whoever sees the request", async () => {
    const id = await pay();
    const view = await approve(CHECKER(), id, { payloadHash: rowOf(id).payloadHash, note: NOTE });
    expect(view.decisionNote).toBe(NOTE);
    expect(rowOf(id).decisionNote).toBeNull();
    expect(rowOf(id).decisionNoteEnc).toMatch(/^v1/);
    expect(JSON.stringify([world.hrChangeRequest, world.auditLog])).not.toContain("44,00,000");
    // Bound to its request: moved to another row it does not open, and the list still answers.
    const other = await pay();
    await reject(CHECKER(), other, { note: NOTE });
    rowOf(other).decisionNoteEnc = rowOf(id).decisionNoteEnc;
    const items = (await list(CHECKER(), { scope: "decided" })).items;
    expect(items.find((i) => i.id === id)?.decisionNote).toBe(NOTE);
    expect(items.find((i) => i.id === other)?.decisionNote).toBe("This note can't be read right now.");
  });

  it("covers a rejection and a withdrawal, reads an old plain note, and leaves the other kinds as they were", async () => {
    const rejected = await pay();
    await reject(CHECKER(), rejected, { note: NOTE });
    expect([rowOf(rejected).decisionNote, typeof rowOf(rejected).decisionNoteEnc]).toEqual([null, "string"]);
    const withdrawn = await pay();
    expect((await cancel(MAKER(), withdrawn, { reason: NOTE })).decisionNote).toBe(NOTE);
    expect(rowOf(withdrawn).decisionNote).toBeNull();
    Object.assign(rowOf(withdrawn), { decisionNote: "An old note", decisionNoteEnc: null });
    expect((await run(() => svc.getHrChangeRequestView(MAKER(), withdrawn))).decisionNote).toBe("An old note");
    const { id } = await create();
    await reject(CHECKER(), id);
    expect([rowOf(id).decisionNote, rowOf(id).decisionNoteEnc]).toEqual(["Not supported by HR policy", null]);
  });

  it("is refused without a key, never stored readable; a decision without a note still goes through", async () => {
    const id = await pay();
    gate.keysMissing = true;
    expect((await refusedWith(reject(CHECKER(), id, { note: NOTE }))).code).toBe("HR_KEYS_MISSING");
    expect(rowOf(id)).toMatchObject({ status: "PENDING", decisionNote: null, decisionNoteEnc: null });
    expect((await cancel(MAKER(), id)).status).toBe("CANCELLED");
  });
});

describe("approve", () => {
  it("an HR admin approves: apply runs once, status APPROVED, pendingKey cleared, audit inside the same transaction", async () => {
    const { id } = await create();
    calls.length = 0;
    raw.length = 0;
    const view = await approve(CHECKER(), id, { payloadHash: rowOf(id).payloadHash, note: "  Checked against the offer letter  " });
    expect(applyCalls).toEqual([{ requestId: id, subjectUserId: "subject", checkerId: "checker", payload: { field: "designation", value: NEW_VALUE } }]);
    expect(designation()).toBe(NEW_VALUE);
    const row = rowOf(id);
    expect(row).toMatchObject({ status: "APPROVED", checkerId: "checker", pendingKey: null, viaFallback: false, decisionNote: "Checked against the offer letter" });
    expect(row.decidedAt).toBeInstanceOf(Date);
    expect(view).toMatchObject({ id, status: "APPROVED", checker: { id: "checker", name: "Chen Checker" }, canDecide: false, canCancel: false });
    const approved = audits("hr.change_approved");
    expect(approved).toHaveLength(1);
    expect(approved[0]).toMatchObject({
      actorId: "checker",
      entity: "HrChangeRequest",
      entityId: id,
      ipAddress: "10.0.0.7",
      metadata: { kind: "PROFILE_SENSITIVE", field: "designation", subjectUserId: "subject", makerId: "maker", viaFallback: false, beforeMasked: "XXXXtant", afterMasked: "XXXXneer" }
    });
    // One decision transaction: the claim, the apply and the audit row all inside it, in that order.
    expect(calls.filter((c) => c === "$transaction")).toHaveLength(1);
    const inTx = calls.slice(calls.indexOf("$transaction"));
    const claim = inTx.indexOf("hrChangeRequest.updateMany");
    const applied = inTx.indexOf("user.update");
    const audited = inTx.indexOf("auditLog.create");
    expect(claim).toBeGreaterThan(0);
    expect(applied).toBeGreaterThan(claim);
    expect(audited).toBeGreaterThan(applied);
  });

  it("locks the subject's and the checker's User rows in ascending id order, then the request row (D10)", async () => {
    const { id } = await create();
    raw.length = 0;
    await approve(CHECKER(), id);
    expect(raw).toHaveLength(2);
    expect(raw[0].sql).toMatch(/^SELECT id FROM `User` WHERE id IN \(\?\) ORDER BY id FOR UPDATE$/);
    expect(raw[0].values).toEqual(["checker", "subject"]);
    expect(raw[1].sql).toMatch(/^SELECT id FROM `HrChangeRequest` WHERE id = \? FOR UPDATE$/);
    expect(raw[1].values).toEqual([id]);
    // A regular checker takes no settings lock.
    expect(raw.some((s) => s.sql.includes("HrmsSettings"))).toBe(false);
  });

  it("two approvals racing apply once; the loser gets 409 HR_REQUEST_DECIDED and writes nothing (Review Focus 2)", async () => {
    addHrUser(world, { id: "checker2", role: "HR_ADMIN", name: "Cleo Checker" });
    const { id } = await create();
    const results = await Promise.allSettled([approve(CHECKER(), id), approve(actor("checker2", "HR_ADMIN"), id)]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const lost = results.find((r) => r.status === "rejected") as PromiseRejectedResult;
    expect(lost.reason).toBeInstanceOf(AppError);
    expect((lost.reason as AppError).statusCode).toBe(409);
    expect((lost.reason as AppError).code).toBe("HR_REQUEST_DECIDED");
    expect((lost.reason as AppError).message).toBe("This request was already decided.");
    expect(applyCalls).toHaveLength(1);
    expect(audits("hr.change_approved")).toHaveLength(1);
    // A third, late approve is the same clean 409.
    expect((await refusedWith(approve(CHECKER(), id))).code).toBe("HR_REQUEST_DECIDED");
    expect(applyCalls).toHaveLength(1);
  });

  it("an apply that throws rolls back the status flip and the audit row; the request stays PENDING", async () => {
    registry.resetHrChangeHandlersForTests();
    registry.registerHrChangeHandler(
      makeTestHandler({
        async apply() {
          throw new AppError(409, "The handler refused.", { code: "TEST_REFUSED" });
        }
      })
    );
    const { id } = await create();
    const error = await refusedWith(approve(CHECKER(), id));
    expect(error.code).toBe("TEST_REFUSED");
    expect(rowOf(id)).toMatchObject({ status: "PENDING", checkerId: null, decidedAt: null, pendingKey: "PROFILE_SENSITIVE:subject:designation" });
    expect(audits("hr.change_approved")).toHaveLength(0);
    expect(designation()).toBe(OLD_VALUE);
  });

  it("refuses a stale payloadHash with HR_PAYLOAD_CHANGED and applies nothing", async () => {
    const { id } = await create();
    const error = await refusedWith(approve(CHECKER(), id, { payloadHash: "0".repeat(64) }));
    expect(error.statusCode).toBe(409);
    expect(error.code).toBe("HR_PAYLOAD_CHANGED");
    expect(error.message).toBe("This request changed since you opened it. Refresh and review it again.");
    // A malformed body is a 422 before anything is read.
    for (const body of [{}, { payloadHash: "abc" }, { payloadHash: rowOf(id).payloadHash, note: "x".repeat(501) }]) {
      await expect(approve(CHECKER(), id, body)).rejects.toMatchObject({ name: "ZodError" });
    }
    expect(applyCalls).toHaveLength(0);
    expect(rowOf(id).status).toBe("PENDING");
  });

  it("refuses an expired request with HR_REQUEST_EXPIRED and leaves it EXPIRED with pendingKey cleared", async () => {
    const { id } = await create();
    const expiresAt = new Date(Date.now() - 1000);
    rowOf(id).expiresAt = expiresAt;
    const error = await refusedWith(approve(CHECKER(), id));
    expect(error.statusCode).toBe(409);
    expect(error.code).toBe("HR_REQUEST_EXPIRED");
    expect(error.message).toBe(`This request expired on ${expiresAt.toISOString().slice(0, 10)}. Ask for it again.`);
    expect(rowOf(id)).toMatchObject({ status: "EXPIRED", pendingKey: null });
    expect(rowOf(id).decidedAt).toBeInstanceOf(Date);
    expect(applyCalls).toHaveLength(0);
    const expired = audits("hr.change_expired");
    expect(expired).toHaveLength(1);
    expect(expired[0].actorId ?? null).toBeNull();
    expect(expired[0]).toMatchObject({ actorType: "SYSTEM", actorLabel: "hr-change-expiry", entityId: id, metadata: { beforeMasked: "XXXXtant", afterMasked: "XXXXneer" } });
    // Decided now: a second try is HR_REQUEST_DECIDED.
    expect((await refusedWith(approve(CHECKER(), id))).code).toBe("HR_REQUEST_DECIDED");
  });

  it("every expire path clears pendingKey, so the same (kind, subject, field) can be asked for again at once", async () => {
    // 1. approve's "already expired" flip
    const first = await create();
    rowOf(first.id).expiresAt = new Date(Date.now() - 1000);
    await refusedWith(approve(CHECKER(), first.id));
    expect(rowOf(first.id).pendingKey).toBeNull();
    // 2. reject and cancel meet the same flip
    const second = await create();
    rowOf(second.id).expiresAt = new Date(Date.now() - 1000);
    expect((await refusedWith(reject(CHECKER(), second.id))).code).toBe("HR_REQUEST_EXPIRED");
    expect(rowOf(second.id)).toMatchObject({ status: "EXPIRED", pendingKey: null });
    const third = await create();
    rowOf(third.id).expiresAt = new Date(Date.now() - 1000);
    expect((await refusedWith(cancel(MAKER(), third.id))).code).toBe("HR_REQUEST_EXPIRED");
    expect(rowOf(third.id)).toMatchObject({ status: "EXPIRED", pendingKey: null });
    // 3. the daily sweep
    const fourth = await create();
    const notDue = await create(MAKER(), { payload: { field: "department", value: "Treasury" } });
    rowOf(fourth.id).expiresAt = new Date(Date.now() - 1000);
    const swept = await run(() => svc.expireDueHrChangeRequests());
    expect(swept).toEqual([{ id: fourth.id, kind: "PROFILE_SENSITIVE", makerId: "maker", fieldLabel: "Designation", subjectUserId: "subject" }]);
    expect(rowOf(fourth.id)).toMatchObject({ status: "EXPIRED", pendingKey: null });
    expect(rowOf(notDue.id).status).toBe("PENDING");
    // A second sweep finds nothing; the rows were audited once each.
    expect(await run(() => svc.expireDueHrChangeRequests())).toEqual([]);
    expect(audits("hr.change_expired").map((a) => a.entityId)).toEqual([first.id, second.id, third.id, fourth.id]);
    // 4. create's own in-transaction expiry is covered in hr-change-create.test.ts; and the key is free:
    const again = await create();
    expect(rowOf(again.id)).toMatchObject({ status: "PENDING", pendingKey: "PROFILE_SENSITIVE:subject:designation" });
  });

  it("the sweep takes an explicit `now`, and expires nothing before it", async () => {
    const { id } = await create();
    const expiresAt = rowOf(id).expiresAt as Date;
    expect(await run(() => svc.expireDueHrChangeRequests(new Date(expiresAt.getTime() - 1)))).toEqual([]);
    expect(await run(() => svc.expireDueHrChangeRequests(expiresAt))).toHaveLength(1);
    expect(rowOf(id).status).toBe("EXPIRED");
  });

  it("the maker cannot approve or reject; the subject cannot either, even holding SUPER_ADMIN and HR_ADMIN (Review Focus 3)", async () => {
    setFallback(world, true);
    addHrUser(world, { id: "both", role: "SUPER_ADMIN", held: ["HR_ADMIN"], designation: "Director" });
    // The maker, whatever case the id comes in and whichever role is active.
    const { id } = await create(actor("both", "SUPER_ADMIN"));
    for (const a of [actor("both", "SUPER_ADMIN"), actor("BOTH", "HR_ADMIN")]) {
      for (const decide of [() => approve(a, id), () => reject(a, id)]) {
        const error = await refusedWith(decide());
        expect(error.statusCode).toBe(403);
        expect(error.code).toBe("HR_SELF_MAKER");
      }
    }
    // The subject.
    const about = await create(MAKER(), { subjectUserId: "both" });
    for (const a of [actor("both", "SUPER_ADMIN"), actor("Both", "HR_ADMIN")]) {
      for (const decide of [() => approve(a, about.id), () => reject(a, about.id)]) {
        const error = await refusedWith(decide());
        expect(error.statusCode).toBe(403);
        expect(error.code).toBe("HR_SELF_SUBJECT");
      }
    }
    expect(applyCalls).toHaveLength(0);
    expect(world.hrChangeRequest.every((r) => r.status === "PENDING")).toBe(true);
  });

  it("re-reads held roles inside the transaction: an HR_ADMIN revoked after listing is refused", async () => {
    const { id } = await create();
    const before = await list(CHECKER(), { scope: "waiting" });
    expect(before.items.map((i) => i.id)).toEqual([id]);
    expect(before.items[0].canDecide).toBe(true);
    // Revoked between the unlocked pre-checks and the locked decision; the token still says HR_ADMIN.
    beforeNextTransaction(() => {
      world.user.find((u) => u.id === "checker")!.roleId = roleId("EMPLOYEE");
      world.userRole = world.userRole.filter((r) => !(r.userId === "checker" && r.roleId === roleId("HR_ADMIN")));
    });
    const error = await refusedWith(approve(CHECKER(), id));
    expect(error.statusCode).toBe(403);
    expect(error.code).toBe("HR_NOT_CHECKER");
    expect(applyCalls).toHaveLength(0);
    expect(rowOf(id).status).toBe("PENDING");
  });

  it("a deactivated checker holds nothing and is refused", async () => {
    const { id } = await create();
    world.user.find((u) => u.id === "checker")!.status = "INACTIVE";
    expect((await refusedWith(approve(CHECKER(), id))).code).toBe("HR_NOT_CHECKER");
  });

  it("a super admin approves via fallback only when on and no other HR admin exists; viaFallback is stored and audited (Review Focus 1)", async () => {
    removeUser("checker");
    setFallback(world, true);
    const { id } = await create();
    // Fallback off: refused, naming the setting.
    setFallback(world, false);
    const off = await refusedWith(approve(actor("boss", "SUPER_ADMIN"), id));
    expect(off.code).toBe("HR_FALLBACK_OFF");
    expect(off.message).toContain('"Let a super admin approve"');
    // Another HR admin exists (holding it while working as EMPLOYEE): not needed.
    setFallback(world, true);
    addHrUser(world, { id: "quiet", role: "EMPLOYEE", held: ["HR_ADMIN"] });
    const notNeeded = await refusedWith(approve(actor("boss", "SUPER_ADMIN"), id));
    expect(notNeeded.code).toBe("HR_FALLBACK_NOT_NEEDED");
    removeUser("quiet");
    // Alone: allowed.
    raw.length = 0;
    const view = await approve(actor("boss", "SUPER_ADMIN"), id);
    expect(view.viaFallback).toBe(true);
    expect(rowOf(id)).toMatchObject({ status: "APPROVED", checkerId: "boss", viaFallback: true });
    expect(audits("hr.change_approved")[0].metadata).toMatchObject({ viaFallback: true });
    expect(applyCalls).toHaveLength(1);
  });

  it("a fallback approval locks HrmsSettings FOR SHARE in the decision transaction (N6)", async () => {
    removeUser("checker");
    setFallback(world, true);
    const { id } = await create();
    raw.length = 0;
    await approve(actor("boss", "SUPER_ADMIN"), id);
    expect(raw.map((s) => s.sql.split(" WHERE")[0])).toEqual(["SELECT id FROM `User`", "SELECT id FROM `HrChangeRequest`", "SELECT id FROM `HrmsSettings`"]);
    // MariaDB 10.4 (the dev box) has no FOR SHARE; LOCK IN SHARE MODE is the same lock on MySQL 8.
    expect(raw[2].sql).toMatch(/WHERE id = \? LOCK IN SHARE MODE$/);
    expect(raw[2].values).toEqual(["global"]);
  });

  it("the fallback is re-judged after the settings lock: switched off just before the decision, it is refused (N6)", async () => {
    removeUser("checker");
    setFallback(world, true);
    const { id } = await create();
    beforeNextTransaction(() => setFallback(world, false));
    expect((await refusedWith(approve(actor("boss", "SUPER_ADMIN"), id))).code).toBe("HR_FALLBACK_OFF");
    setFallback(world, true);
    const second = await create(MAKER(), { payload: { field: "department", value: "Treasury" } });
    beforeNextTransaction(() => addHrUser(world, { id: "newhr", role: "HR_ADMIN" }));
    expect((await refusedWith(approve(actor("boss", "SUPER_ADMIN"), second.id))).code).toBe("HR_FALLBACK_NOT_NEEDED");
    removeUser("newhr");
    // A "turn fallback off" that commits while the decision waits for the share lock: the facts are
    // read again AFTER the lock is granted, so the verdict sees it.
    const originalRaw = client.$queryRaw;
    client.$queryRaw = async (strings: TemplateStringsArray, ...values: unknown[]) => {
      if (strings.join("?").includes("HrmsSettings")) setFallback(world, false);
      return originalRaw(strings, ...values);
    };
    expect((await refusedWith(approve(actor("boss", "SUPER_ADMIN"), second.id))).code).toBe("HR_FALLBACK_OFF");
    expect(applyCalls).toHaveLength(0);
    expect(rowOf(second.id).status).toBe("PENDING");
  });

  it("the claim itself is conditional on PENDING: a decision that lands between the re-read and the claim wins, and this one writes nothing", async () => {
    const { id } = await create();
    const updateMany = client.hrChangeRequest.updateMany;
    client.hrChangeRequest.updateMany = async (args: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
      client.hrChangeRequest.updateMany = updateMany;
      Object.assign(rowOf(id), { status: "REJECTED", pendingKey: null });
      return updateMany(args);
    };
    expect((await refusedWith(approve(CHECKER(), id))).code).toBe("HR_REQUEST_DECIDED");
    expect(applyCalls).toHaveLength(0);
    // (The world's rollback restores its whole snapshot, so the simulated rival decision is undone
    // too; what matters is that this approval applied and audited nothing.)
    expect(audits("hr.change_approved")).toHaveLength(0);
    expect(designation()).toBe(OLD_VALUE);
  });

  it("refuses with HR_BEFORE_CHANGED when the value changed after the request was made, and applies nothing (N5)", async () => {
    const { id } = await create();
    world.user.find((u) => u.id === "subject")!.designation = "Controller";
    const error = await refusedWith(approve(CHECKER(), id));
    expect(error.statusCode).toBe(409);
    expect(error.code).toBe("HR_BEFORE_CHANGED");
    expect(error.message).toBe("This value changed after the request was made. Reject it and ask again.");
    expect(applyCalls).toHaveLength(0);
    expect(rowOf(id)).toMatchObject({ status: "PENDING", pendingKey: "PROFILE_SENSITIVE:subject:designation" });
    expect(designation()).toBe("Controller");
    // A value that was empty and is now set counts as changed too.
    const dept = await create(MAKER(), { subjectUserId: "hr", payload: { field: "department", value: "People Ops" } });
    world.user.find((u) => u.id === "hr")!.department = "Finance";
    expect((await refusedWith(approve(CHECKER(), dept.id))).code).toBe("HR_BEFORE_CHANGED");
    // ...and the checker can still reject it.
    await reject(CHECKER(), id);
    expect(rowOf(id).status).toBe("REJECTED");
  });

  it("approve with no registered handler answers 409 HR_KIND_UNAVAILABLE; reject and cancel still work (D1)", async () => {
    const one = await create();
    const two = await create(MAKER(), { payload: { field: "department", value: "Treasury" } });
    registry.resetHrChangeHandlersForTests();
    const error = await refusedWith(approve(CHECKER(), one.id));
    expect(error.statusCode).toBe(409);
    expect(error.code).toBe("HR_KIND_UNAVAILABLE");
    expect(rowOf(one.id).status).toBe("PENDING");
    expect((await reject(CHECKER(), one.id)).status).toBe("REJECTED");
    expect((await cancel(MAKER(), two.id)).status).toBe("CANCELLED");
    // Reveal falls back to the masked value for the new value; the old value still decrypts.
    await expect(reveal(CHECKER(), one.id)).resolves.toEqual({ before: OLD_VALUE, after: "XXXXneer" });
  });

  it("approve while core is switched off answers 403 HRMS_MODULE_OFF; reject and cancel still work (D9)", async () => {
    const one = await create();
    const two = await create(MAKER(), { payload: { field: "department", value: "Treasury" } });
    gate.moduleOff = true;
    const error = await refusedWith(approve(CHECKER(), one.id));
    expect(error.statusCode).toBe(403);
    expect(error.code).toBe("HRMS_MODULE_OFF");
    expect(applyCalls).toHaveLength(0);
    expect((await reject(CHECKER(), one.id)).status).toBe("REJECTED");
    expect((await cancel(MAKER(), two.id)).status).toBe("CANCELLED");
    await expect(reveal(CHECKER(), two.id)).resolves.toEqual({ before: "Finance", after: "Treasury" });
    expect((await list(CHECKER(), { scope: "decided" })).items).toHaveLength(2);
  });

  it("a request made under v1 approves after v2 is active; with v1 removed it answers 503 HR_KEY_VERSION_UNKNOWN and applies nothing (Review Focus 4)", async () => {
    const v1 = hexKey();
    const v2 = hexKey();
    gate.ring = parseHrKeyRing(`v1:${v1}`);
    const one = await create();
    const two = await create(MAKER(), { payload: { field: "department", value: "Treasury" } });
    expect(world.hrChangeRequest.every((r) => String(r.payloadEnc).startsWith("v1:"))).toBe(true);
    gate.ring = parseHrKeyRing(`v1:${v1},v2:${v2}`);
    await approve(CHECKER(), one.id);
    expect(designation()).toBe(NEW_VALUE);
    gate.ring = parseHrKeyRing(`v2:${v2}`);
    const error = await refusedWith(approve(CHECKER(), two.id));
    expect(error.statusCode).toBe(503);
    expect(error.code).toBe("HR_KEY_VERSION_UNKNOWN");
    expect(error.message).toContain("v1");
    expect(rowOf(two.id)).toMatchObject({ status: "PENDING", pendingKey: "PROFILE_SENSITIVE:subject:department" });
    expect(applyCalls).toHaveLength(1);
    expect(audits("hr.change_approved")).toHaveLength(1);
  });

  it("a tampered payloadHash column is HR_PAYLOAD_INTEGRITY, never an apply", async () => {
    const { id } = await create();
    const forged = "f".repeat(64);
    rowOf(id).payloadHash = forged;
    const error = await refusedWith(approve(CHECKER(), id, { payloadHash: forged }));
    expect(error.statusCode).toBe(500);
    expect(error.code).toBe("HR_PAYLOAD_INTEGRITY");
    expect(applyCalls).toHaveLength(0);
    expect(rowOf(id).status).toBe("PENDING");
  });

  it("a stored payload the handler no longer accepts is refused without echoing it (HR_PAYLOAD_INVALID)", async () => {
    const { id } = await create();
    registry.resetHrChangeHandlersForTests();
    registry.registerHrChangeHandler(makeTestHandler({ payloadSchema: makeTestHandler().payloadSchema.refine(() => false, "nope") as never }));
    const error = await refusedWith(approve(CHECKER(), id));
    expect(error.statusCode).toBe(409);
    expect(error.code).toBe("HR_PAYLOAD_INVALID");
    expect(JSON.stringify({ message: error.message, details: error.details })).not.toContain(NEW_VALUE);
    expect(applyCalls).toHaveLength(0);
  });

  it("uses canonical ids (B1): a re-cased checker id and request id write the database's ids", async () => {
    const { id } = await create();
    await approve(actor("CHECKER", "HR_ADMIN"), id.toUpperCase(), { payloadHash: rowOf(id).payloadHash });
    expect(rowOf(id).checkerId).toBe("checker");
    expect(applyCalls[0]).toMatchObject({ requestId: id, checkerId: "checker", subjectUserId: "subject" });
    expect(audits("hr.change_approved")[0]).toMatchObject({ actorId: "checker", entityId: id });
  });

  it("answers 404 for an unknown id, and for a caller who may not see the request", async () => {
    const { id } = await create();
    for (const [a, rid] of [
      [CHECKER(), "nope"],
      [CHECKER(), "x".repeat(300)],
      [actor("admin", "ADMIN"), id]
    ] as const) {
      const error = await refusedWith(approve(a, rid, { payloadHash: "a".repeat(64) }));
      expect(error.statusCode).toBe(404);
      expect(error.message).toBe("Request not found");
    }
    expect((await refusedWith(reject(actor("admin", "ADMIN"), id))).statusCode).toBe(404);
    expect((await refusedWith(run(() => svc.getHrChangeRequestView(actor("admin", "ADMIN"), id)))).statusCode).toBe(404);
  });
});

describe("reject and cancel", () => {
  it("reject: a checker rejects with a note; nothing is applied, pendingKey is cleared, audited without values", async () => {
    const { id } = await create();
    for (const body of [{}, { note: "no" }, { note: "  a  " }, { note: "x".repeat(501) }]) {
      await expect(reject(CHECKER(), id, body)).rejects.toMatchObject({ name: "ZodError" });
    }
    const view = await reject(CHECKER(), id, { note: "  Needs the signed letter first  " });
    expect(view).toMatchObject({ status: "REJECTED", decisionNote: "Needs the signed letter first", checker: { id: "checker" } });
    expect(rowOf(id)).toMatchObject({ status: "REJECTED", checkerId: "checker", pendingKey: null, viaFallback: false });
    expect(applyCalls).toHaveLength(0);
    expect(designation()).toBe(OLD_VALUE);
    expect(audits("hr.change_rejected")).toHaveLength(1);
    expect(audits("hr.change_rejected")[0]).toMatchObject({ actorId: "checker", entityId: id, metadata: { kind: "PROFILE_SENSITIVE", field: "designation", subjectUserId: "subject", makerId: "maker" } });
    expect((await refusedWith(reject(CHECKER(), id))).code).toBe("HR_REQUEST_DECIDED");
    expect((await refusedWith(approve(CHECKER(), id))).code).toBe("HR_REQUEST_DECIDED");
  });

  it("reject takes the same locks and verdict: HR (no approve role) is HR_NOT_CHECKER", async () => {
    const { id } = await create();
    raw.length = 0;
    expect((await refusedWith(reject(actor("hr", "HR"), id))).code).toBe("HR_NOT_CHECKER");
    expect(raw.map((s) => s.sql.split(" WHERE")[0])).toEqual(["SELECT id FROM `User`", "SELECT id FROM `HrChangeRequest`"]);
    expect(rowOf(id).status).toBe("PENDING");
  });

  it("cancel: maker only; a non-maker with hr:view gets 403, without hr:view 404", async () => {
    const { id } = await create();
    const forbidden = await refusedWith(cancel(CHECKER(), id));
    expect(forbidden.statusCode).toBe(403);
    expect(forbidden.message).toBe("Only the person who made this request can cancel it.");
    const hidden = await refusedWith(cancel(actor("admin", "ADMIN"), id));
    expect(hidden.statusCode).toBe(404);
    await expect(cancel(MAKER(), id, { reason: "x".repeat(501) })).rejects.toMatchObject({ name: "ZodError" });
    const view = await cancel(actor("MAKER", "HR_ADMIN"), id, { reason: "  Asked for the wrong field  " });
    expect(view).toMatchObject({ status: "CANCELLED", decisionNote: "Asked for the wrong field", checker: null, canCancel: false });
    expect(rowOf(id)).toMatchObject({ status: "CANCELLED", pendingKey: null, checkerId: null });
    expect(audits("hr.change_cancelled")).toHaveLength(1);
    expect(audits("hr.change_cancelled")[0]).toMatchObject({ actorId: "maker", entityId: id, metadata: { kind: "PROFILE_SENSITIVE", field: "designation", subjectUserId: "subject", makerId: "maker" } });
    expect((await refusedWith(cancel(MAKER(), id))).code).toBe("HR_REQUEST_DECIDED");
    // A maker without hr:view (a handler's own mayMake) can still cancel their own.
    registry.registerHrChangeHandler(makeTestHandler({ kind: "PROBATION_EXTEND", mayMake: (a) => a.role === "MANAGER" }));
    addHrUser(world, { id: "mgr", role: "MANAGER" });
    const mine = await create(actor("mgr", "MANAGER"), { kind: "PROBATION_EXTEND" });
    expect((await cancel(actor("mgr", "MANAGER"), mine.id)).status).toBe("CANCELLED");
  });
});

describe("reveal", () => {
  it("reveal needs hr:sensitive:view, returns before/after and audits hr.change_revealed without values", async () => {
    const { id } = await create();
    const noSensitive = await refusedWith(reveal(actor("hr", "HR"), id));
    expect(noSensitive.statusCode).toBe(403);
    expect((await refusedWith(reveal(actor("admin", "ADMIN"), id))).statusCode).toBe(404);
    expect(audits("hr.change_revealed")).toHaveLength(0);
    await expect(reveal(CHECKER(), id)).resolves.toEqual({ before: OLD_VALUE, after: NEW_VALUE });
    const revealed = audits("hr.change_revealed");
    expect(revealed).toHaveLength(1);
    expect(revealed[0]).toMatchObject({ actorId: "checker", entity: "HrChangeRequest", entityId: id, ipAddress: "10.0.0.7", metadata: { requestId: id, kind: "PROFILE_SENSITIVE", field: "designation" } });
    expect(JSON.stringify(world.auditLog)).not.toContain(NEW_VALUE);
    expect(JSON.stringify(world.auditLog)).not.toContain(OLD_VALUE);
    // Any status: after approval it still reveals (and is audited again).
    await approve(CHECKER(), id);
    await expect(reveal(actor("Maker", "HR_ADMIN"), id)).resolves.toEqual({ before: OLD_VALUE, after: NEW_VALUE });
    expect(audits("hr.change_revealed").map((a) => a.actorId)).toEqual(["checker", "maker"]);
  });

  it("a request with no before value reveals before as null", async () => {
    const { id } = await create(MAKER(), { subjectUserId: "hr", payload: { field: "designation", value: "Recruiter" } });
    await expect(reveal(CHECKER(), id)).resolves.toEqual({ before: null, after: "Recruiter" });
  });

  it("reveal and approve answer 503 HR_KEYS_MISSING without a ring, and the list still answers (Review Focus 5)", async () => {
    const { id } = await create();
    gate.keysMissing = true;
    for (const p of [reveal(CHECKER(), id), approve(CHECKER(), id)]) {
      const error = await refusedWith(p);
      expect(error.statusCode).toBe(503);
      expect(error.code).toBe("HR_KEYS_MISSING");
    }
    expect(audits("hr.change_revealed")).toHaveLength(0);
    expect(rowOf(id).status).toBe("PENDING");
    const listed = await list(CHECKER(), { scope: "pending" });
    expect(listed.items.map((i) => [i.id, i.beforeMasked, i.afterMasked])).toEqual([[id, "XXXXtant", "XXXXneer"]]);
    // Reject and cancel need no keys.
    expect((await reject(CHECKER(), id)).status).toBe("REJECTED");
  });
});

describe("list", () => {
  it("list scopes: waiting excludes the caller's own and expired requests; counts match; an expired PENDING row reads EXPIRED", async () => {
    addHrUser(world, { id: "s2", role: "EMPLOYEE", designation: "Analyst" });
    addHrUser(world, { id: "s3", role: "EMPLOYEE", designation: "Clerk" });
    // A third HR admin, so a request about the checker has someone to decide it.
    addHrUser(world, { id: "hr3", role: "HR_ADMIN" });
    const byMaker = await create();
    const byChecker = await create(CHECKER(), { subjectUserId: "s2" });
    const expired = await create(MAKER(), { subjectUserId: "s3" });
    rowOf(expired.id).expiresAt = new Date(Date.now() - 1000);
    const about = await create(MAKER(), { subjectUserId: "checker", payload: { field: "department", value: "Payroll" } });
    const decidedOne = await create(MAKER(), { payload: { field: "department", value: "Treasury" } });
    await reject(CHECKER(), decidedOne.id);
    // Distinct creation times, so the creation order is deterministic.
    [byMaker, byChecker, expired, about, decidedOne].forEach((r, i) => (rowOf(r.id).createdAt = new Date(Date.UTC(2026, 11, 1, 0, i))));

    const waiting = await list(CHECKER(), { scope: "waiting" });
    expect(waiting.items.map((i) => i.id)).toEqual([byMaker.id]);
    expect(waiting.items.every((i) => i.canDecide)).toBe(true);
    const pending = await list(CHECKER(), { scope: "pending" });
    expect(pending.items.map((i) => i.id)).toEqual([byMaker.id, byChecker.id, about.id]);
    expect(pending.items.find((i) => i.id === about.id)).toMatchObject({ canDecide: false, blockedReason: "This change is about you, so someone else must decide it." });
    const mine = await list(CHECKER(), { scope: "mine" });
    expect(mine.items.map((i) => i.id)).toEqual([byChecker.id]);
    expect(mine.items[0]).toMatchObject({ canCancel: true, canDecide: false });
    const decided = await list(CHECKER(), { scope: "decided" });
    expect(decided.items.map((i) => [i.id, i.status])).toEqual([
      [decidedOne.id, "REJECTED"],
      [expired.id, "EXPIRED"]
    ]);
    for (const l of [waiting, pending, mine, decided]) expect(l.counts).toEqual({ waiting: 1, pending: 3, mine: 1 });
    // Lists never carry a sealed column or a plain value.
    const all = JSON.stringify([waiting, pending, mine, decided]);
    expect(all).not.toContain("payloadEnc");
    expect(all).not.toContain(NEW_VALUE);
  });

  it("waiting for a fallback super admin holds only what they may decide; for HR (no hr:approve) it is empty", async () => {
    removeUser("checker");
    setFallback(world, true);
    addHrUser(world, { id: "s2", role: "EMPLOYEE", designation: "Analyst" });
    const one = await create();
    // The maker is the only regular checker, so the boss may decide requests by the maker.
    expect((await list(actor("boss", "SUPER_ADMIN"), { scope: "waiting" })).items.map((i) => i.id)).toEqual([one.id]);
    // A second HR admin (not maker or subject) makes the fallback unneeded.
    addHrUser(world, { id: "hr2", role: "HR_ADMIN" });
    expect((await list(actor("boss", "SUPER_ADMIN"), { scope: "waiting" })).items).toEqual([]);
    // ...unless that HR admin is the subject.
    const aboutHr2 = await create(MAKER(), { subjectUserId: "hr2", payload: { field: "department", value: "People" } });
    expect((await list(actor("boss", "SUPER_ADMIN"), { scope: "waiting" })).items.map((i) => i.id)).toEqual([aboutHr2.id]);
    setFallback(world, false);
    expect((await list(actor("boss", "SUPER_ADMIN"), { scope: "waiting" })).items).toEqual([]);
    const hrList = await list(actor("hr", "HR"), { scope: "waiting" });
    expect(hrList.items).toEqual([]);
    expect(hrList.counts.waiting).toBe(0);
  });

  it("pages with a cursor (the last id), ties broken by createdAt then id, without gaps or repeats", async () => {
    const ids: string[] = [];
    for (let i = 0; i < 7; i++) {
      addHrUser(world, { id: `p${i}`, role: "EMPLOYEE", designation: `Role ${i}` });
      ids.push((await create(MAKER(), { subjectUserId: `p${i}` })).id);
    }
    // Three share one createdAt: the id breaks the tie.
    const same = new Date("2026-12-01T00:00:00Z");
    for (const id of ids.slice(2, 5)) rowOf(id).createdAt = same;
    const seen: string[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < 10; page++) {
      const res = await list(CHECKER(), { scope: "pending", take: "3", ...(cursor ? { cursor } : {}) });
      seen.push(...res.items.map((i) => i.id));
      if (!res.nextCursor) break;
      cursor = res.nextCursor;
    }
    expect(seen).toHaveLength(7);
    expect(new Set(seen)).toEqual(new Set(ids));
    // Decided pages too, with unswept expired rows (decidedAt NULL) after the decided ones.
    for (const id of ids.slice(0, 4)) await reject(CHECKER(), id);
    for (const id of ids.slice(4)) rowOf(id).expiresAt = new Date(Date.now() - 1000);
    const decided: string[] = [];
    cursor = undefined;
    for (let page = 0; page < 10; page++) {
      const res = await list(CHECKER(), { scope: "decided", take: 2, ...(cursor ? { cursor } : {}) });
      decided.push(...res.items.map((i) => i.id));
      if (!res.nextCursor) break;
      cursor = res.nextCursor;
    }
    expect(decided).toHaveLength(7);
    expect(new Set(decided)).toEqual(new Set(ids));
    expect(new Set(decided.slice(4))).toEqual(new Set(ids.slice(4)));
  });

  it("refuses an unknown scope, a bad take and an unknown cursor with 422", async () => {
    for (const query of [{}, { scope: "everything" }, { scope: "pending", take: "0" }, { scope: "pending", take: "51" }, { scope: "pending", take: "2.5" }]) {
      await expect(list(CHECKER(), query)).rejects.toMatchObject({ name: "ZodError" });
    }
    const error = await refusedWith(list(CHECKER(), { scope: "pending", cursor: "nope" }));
    expect(error.statusCode).toBe(422);
  });

  it("a caller without hr:view sees only the requests they made", async () => {
    registry.registerHrChangeHandler(makeTestHandler({ kind: "PROBATION_EXTEND", mayMake: (a) => a.role === "MANAGER" }));
    addHrUser(world, { id: "mgr", role: "MANAGER" });
    await create();
    const mine = await create(actor("mgr", "MANAGER"), { kind: "PROBATION_EXTEND" });
    for (const scope of ["pending", "mine", "decided", "waiting"]) {
      const res = await list(actor("mgr", "MANAGER"), { scope });
      expect(res.items.every((i) => i.id === mine.id), scope).toBe(true);
      expect(res.counts).toEqual({ waiting: 0, pending: 1, mine: 1 });
    }
    expect((await run(() => svc.getHrChangeRequestView(actor("mgr", "MANAGER"), mine.id))).id).toBe(mine.id);
  });

  it("list loads checker facts once, not once per row", async () => {
    for (let i = 0; i < 10; i++) {
      addHrUser(world, { id: `n${i}`, role: "EMPLOYEE", designation: `Role ${i}` });
      await create(MAKER(), { subjectUserId: `n${i}` });
    }
    calls.length = 0;
    const res = await list(CHECKER(), { scope: "pending", take: 25 });
    expect(res.items).toHaveLength(10);
    expect(calls.filter((c) => c === "role.findMany")).toHaveLength(1);
    // Names in one query, not per row.
    expect(calls.filter((c) => c === "user.findMany").length).toBeLessThanOrEqual(2);
    expect(calls.length).toBeLessThanOrEqual(10);
  });
});

describe("no values leak", () => {
  it("no audit row, view or error message for any decision contains the plaintext value", async () => {
    const texts: unknown[] = [];
    const keep = async (p: Promise<unknown>) => texts.push(await p.then((v) => v, (e: AppError) => ({ message: e.message, code: e.code, details: e.details })));
    const one = await create();
    await keep(approve(CHECKER(), one.id, { payloadHash: "0".repeat(64) }));
    await keep(approve(MAKER(), one.id));
    await keep(approve(CHECKER(), one.id));
    await keep(approve(CHECKER(), one.id));
    const two = await create(MAKER(), { payload: { field: "department", value: NEW_VALUE } });
    await keep(reject(CHECKER(), two.id));
    const three = await create(MAKER(), { payload: { field: "department", value: NEW_VALUE } });
    await keep(cancel(MAKER(), three.id));
    await keep(run(() => svc.getHrChangeRequestView(CHECKER(), one.id)));
    for (const scope of ["waiting", "pending", "mine", "decided"]) await keep(list(CHECKER(), { scope }));
    const everything = JSON.stringify({ texts, audit: world.auditLog });
    expect(everything).not.toContain(NEW_VALUE);
    expect(everything).not.toContain(OLD_VALUE);
  });
});

describe("hardening (review fixes)", () => {
  const SECRET = "SECRET-VALUE-9f3a";

  /** The 500 path the app takes for an error: what the client receives and what is logged. */
  async function throughErrorHandler(error: unknown): Promise<{ status: number; body: unknown }> {
    const { errorHandler } = await import("../../src/middleware/error.js");
    let status = 0;
    let body: unknown = null;
    const res = { status: (s: number) => ((status = s), res), json: (b: unknown) => ((body = b), res) };
    errorHandler(error, { method: "POST", originalUrl: "/api/hr/approvals/x/approve" } as never, res as never, () => undefined);
    return { status, body };
  }

  it("a handler apply that throws a plain error is 500 HR_APPLY_FAILED; neither the response nor the log carries its message", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    registry.resetHrChangeHandlersForTests();
    registry.registerHrChangeHandler(
      makeTestHandler({
        async apply() {
          throw Object.assign(new Error(`Invalid prisma.user.update() invocation: designation = "${SECRET}"`), { code: "P2000" });
        }
      })
    );
    const { id } = await create();
    const error = await refusedWith(approve(CHECKER(), id));
    expect(error).toMatchObject({ statusCode: 500, code: "HR_APPLY_FAILED", message: "The HR change could not be applied." });
    const response = await throughErrorHandler(error);
    expect(response.status).toBe(500);
    expect(JSON.stringify(response.body)).not.toContain(SECRET);
    const log = JSON.stringify(logged.mock.calls.map((args) => args.map((a) => (a instanceof Error ? `${a.message} ${a.stack}` : a))));
    expect(log).toContain("PROFILE_SENSITIVE apply failed (P2000)");
    expect(log).not.toContain(SECRET);
    expect(rowOf(id)).toMatchObject({ status: "PENDING" });
    expect(designation()).toBe(OLD_VALUE);
  });

  it("a readBefore that throws a plain error is HR_APPLY_FAILED on create and on approve, without its message", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { id } = await create();
    registry.resetHrChangeHandlersForTests();
    registry.registerHrChangeHandler(
      makeTestHandler({
        async readBefore() {
          throw new Error(`read failed near "${SECRET}"`);
        }
      })
    );
    const onApprove = await refusedWith(approve(CHECKER(), id));
    const onCreate = await refusedWith(create(MAKER(), { payload: { field: "department", value: SECRET } }));
    for (const e of [onApprove, onCreate]) expect(e).toMatchObject({ statusCode: 500, code: "HR_APPLY_FAILED" });
    expect(JSON.stringify([onApprove.message, onCreate.message, logged.mock.calls])).not.toContain(SECRET);
    expect(world.hrChangeRequest).toHaveLength(1);
  });

  it("isHrLockContention: Prisma P2028/P2034 and MySQL 1213/1205 however wrapped; nothing else", () => {
    const yes = [
      { code: "P2028" },
      { code: "P2034" },
      { code: "P2010", meta: { driverAdapterError: { cause: { originalCode: "1213", kind: "mysql" } } } },
      { code: "P2010", meta: { driverAdapterError: { cause: { originalCode: "1205" } } } },
      { name: "DriverAdapterError", cause: { kind: "TransactionWriteConflict" } },
      { name: "DriverAdapterError", cause: { kind: "mysql", code: 1205 } },
      { errno: 1213, sqlState: "40001" },
      new Error("wrapped", { cause: { errno: 1205 } })
    ];
    const no = [null, undefined, "P2034", new Error("deadlock 1213 in the message only"), { code: "P2002" }, { code: "P2010", meta: { driverAdapterError: { cause: { originalCode: "1062" } } } }, { errno: 1062 }];
    for (const e of yes) expect(svc.isHrLockContention(e), JSON.stringify(e)).toBe(true);
    for (const e of no) expect(svc.isHrLockContention(e), String(e)).toBe(false);
  });

  it("a decision lost to lock contention is 409 HR_REQUEST_BUSY on approve, reject and cancel, and writes nothing", async () => {
    const deadlock = () => Object.assign(new Error("Transaction failed due to a write conflict or a deadlock"), { code: "P2034" });
    registry.resetHrChangeHandlersForTests();
    registry.registerHrChangeHandler(
      makeTestHandler({
        async apply() {
          throw deadlock();
        }
      })
    );
    const { id } = await create();
    const onApprove = await refusedWith(approve(CHECKER(), id));
    expect(onApprove).toMatchObject({ statusCode: 409, code: "HR_REQUEST_BUSY", message: "Someone else is acting on this request. Try again." });
    const updateMany = client.hrChangeRequest.updateMany;
    client.hrChangeRequest.updateMany = async () => {
      throw Object.assign(new Error("Lock wait timeout exceeded"), { name: "DriverAdapterError", cause: { kind: "mysql", code: 1205 } });
    };
    expect((await refusedWith(reject(CHECKER(), id))).code).toBe("HR_REQUEST_BUSY");
    expect((await refusedWith(cancel(MAKER(), id))).code).toBe("HR_REQUEST_BUSY");
    client.hrChangeRequest.updateMany = updateMany;
    expect(rowOf(id)).toMatchObject({ status: "PENDING", decidedAt: null });
    expect(applyCalls).toHaveLength(0);
    expect(world.auditLog.filter((a) => a.action !== "hr.change_requested")).toHaveLength(0);
  });

  it("create locks the subject's and the maker's User rows in one ascending-id statement first, before any request row (D10 order)", async () => {
    raw.length = 0;
    calls.length = 0;
    await create();
    expect(raw[0].sql).toMatch(/^SELECT id FROM `User` WHERE id IN \(\?\) ORDER BY id FOR UPDATE$/);
    // "maker" sorts before "subject": the same order an approval by the maker would take (no
    // deadlock against the audit insert's FK share lock on the maker's row).
    expect(raw[0].values).toEqual(["maker", "subject"]);
    const inTx = calls.slice(calls.indexOf("$transaction"));
    expect(inTx.indexOf("$queryRaw")).toBe(1);
    expect(inTx.findIndex((c) => c.startsWith("hrChangeRequest."))).toBeGreaterThan(1);
    expect(inTx.indexOf("auditLog.create")).toBeGreaterThan(1);
  });

  it("create locks one row when the maker is the subject (canonical ids, deduplicated)", async () => {
    registry.registerHrChangeHandler(makeTestHandler({ kind: "PROBATION_EXTEND", mayMake: () => true }));
    raw.length = 0;
    await create(actor("MAKER", "HR_ADMIN"), { kind: "PROBATION_EXTEND", subjectUserId: "Maker" });
    expect(raw[0].sql).toMatch(/^SELECT id FROM `User` WHERE id IN \(\?\) ORDER BY id FOR UPDATE$/);
    expect(raw[0].values).toEqual(["maker"]);
  });

  it("cancel locks the subject's and the maker's User rows in one ascending-id statement BEFORE the request row (D10, the same order as approve)", async () => {
    const { id } = await create();
    raw.length = 0;
    calls.length = 0;
    await cancel(MAKER(), id, { reason: "Asked for the wrong field" });
    expect(raw).toHaveLength(2);
    expect(raw[0].sql).toMatch(/^SELECT id FROM `User` WHERE id IN \(\?\) ORDER BY id FOR UPDATE$/);
    expect(raw[0].values).toEqual(["maker", "subject"]);
    expect(raw[1].sql).toMatch(/^SELECT id FROM `HrChangeRequest` WHERE id = \? FOR UPDATE$/);
    expect(raw[1].values).toEqual([id]);
    // The audit insert (its FK share lock on the maker's row) comes after both locks.
    const inTx = calls.slice(calls.indexOf("$transaction"));
    expect(inTx.indexOf("auditLog.create")).toBeGreaterThan(inTx.lastIndexOf("$queryRaw"));
  });

  it("cancel by a maker who is also the subject locks that one User row first, then the request row", async () => {
    registry.registerHrChangeHandler(makeTestHandler({ kind: "PROBATION_EXTEND", mayMake: () => true }));
    const { id } = await create(MAKER(), { kind: "PROBATION_EXTEND", subjectUserId: "maker" });
    raw.length = 0;
    await cancel(MAKER(), id);
    expect(raw.map((r) => r.values)).toEqual([["maker"], [id]]);
    expect(raw[0].sql).toMatch(/^SELECT id FROM `User` /);
    expect(raw[1].sql).toMatch(/^SELECT id FROM `HrChangeRequest` /);
  });

  it("hr.change_expired carries the same named keys on every expire path, never the reason or the payload hash", async () => {
    const KEYS = ["afterMasked", "beforeMasked", "field", "kind", "makerId", "subjectUserId"];
    // A decision that meets an expired request (assertOpen hands in the full view row).
    const viaDecision = await create();
    rowOf(viaDecision.id).expiresAt = new Date(Date.now() - 1000);
    await refusedWith(approve(CHECKER(), viaDecision.id));
    // The daily sweep.
    const viaSweep = await create(MAKER(), { payload: { field: "department", value: "Treasury" } });
    rowOf(viaSweep.id).expiresAt = new Date(Date.now() - 1000);
    await run(() => svc.expireDueHrChangeRequests());
    const expired = audits("hr.change_expired");
    expect(expired.map((a) => a.entityId)).toEqual([viaDecision.id, viaSweep.id]);
    for (const a of expired) {
      expect(Object.keys(a.metadata).sort()).toEqual(KEYS);
      const dump = JSON.stringify(a.metadata);
      expect(dump).not.toContain("Promoted in the December review");
      expect(dump).not.toContain(rowOf(a.entityId).payloadHash);
    }
    expect(expired[0].metadata).toMatchObject({ kind: "PROFILE_SENSITIVE", field: "designation", subjectUserId: "subject", makerId: "maker" });
  });

  it("a create lost to lock contention is 409 HR_REQUEST_BUSY and writes nothing", async () => {
    const queryRaw = client.$queryRaw;
    client.$queryRaw = async () => {
      throw Object.assign(new Error("Raw query failed"), { code: "P2010", meta: { driverAdapterError: { cause: { originalCode: "1213", kind: "mysql" } } } });
    };
    const error = await refusedWith(create());
    client.$queryRaw = queryRaw;
    expect(error).toMatchObject({ statusCode: 409, code: "HR_REQUEST_BUSY" });
    expect(world.hrChangeRequest).toHaveLength(0);
    expect(world.auditLog).toHaveLength(0);
  });

  it("the sweep reads due rows in batches of 500 and expires every one of a 1,201-row backlog", async () => {
    const past = new Date("2026-01-01T00:00:00Z");
    for (let i = 0; i < 1201; i++) {
      world.hrChangeRequest.push({
        id: `req-${String(i).padStart(5, "0")}`,
        kind: "PROFILE_SENSITIVE",
        status: "PENDING",
        subjectUserId: "subject",
        makerId: "maker",
        checkerId: null,
        field: "designation",
        fieldLabel: "Designation",
        pendingKey: `k-${i}`,
        beforeMasked: null,
        afterMasked: "XXXX",
        createdAt: past,
        expiresAt: past,
        decidedAt: null
      });
    }
    const findMany = client.hrChangeRequest.findMany;
    const takes: unknown[] = [];
    client.hrChangeRequest.findMany = (args: { take?: number }) => (takes.push(args.take), findMany(args));
    const expired = await run(() => svc.expireDueHrChangeRequests(new Date("2026-06-01T00:00:00Z")));
    client.hrChangeRequest.findMany = findMany;
    expect(takes).toEqual([500, 500, 500]);
    expect(expired).toHaveLength(1201);
    expect(new Set(expired.map((r) => r.id)).size).toBe(1201);
    expect(world.hrChangeRequest.every((r) => r.status === "EXPIRED" && r.pendingKey === null)).toBe(true);
    expect(audits("hr.change_expired")).toHaveLength(1201);
    // The fake world clones itself per transaction, so 1,201 rows take a few seconds under suite load.
  }, 30_000);

  it("re-checks the module gate inside the decision transaction: switched off while the decision waited, nothing applies (NIT 8)", async () => {
    const { id } = await create();
    vi.mocked(hrms.assertHrmsModuleEnabled).mockClear();
    beforeNextTransaction(() => (gate.moduleOff = true));
    expect((await refusedWith(approve(CHECKER(), id))).code).toBe("HRMS_MODULE_OFF");
    expect(applyCalls).toHaveLength(0);
    expect(rowOf(id).status).toBe("PENDING");
    // Once before the transaction (the plan, from the control plane), once inside it: the switches
    // through tx, reusing that plan, so the control plane is never called while row locks are held.
    expect(vi.mocked(hrms.assertHrmsModuleEnabled).mock.calls).toEqual([["core"], ["core", { tx: expect.anything(), plan: {} }]]);
  });

  it("refuses approval with 409 HR_MAKER_INACTIVE once the maker is deactivated; a deactivated subject is still approvable (NIT 9)", async () => {
    const { id } = await create();
    world.user.find((u) => u.id === "maker")!.status = "INACTIVE";
    const error = await refusedWith(approve(CHECKER(), id));
    expect(error).toMatchObject({ statusCode: 409, code: "HR_MAKER_INACTIVE" });
    expect(applyCalls).toHaveLength(0);
    // Reject still closes it.
    await reject(CHECKER(), id);
    world.user.find((u) => u.id === "maker")!.status = "ACTIVE";
    const second = await create();
    world.user.find((u) => u.id === "subject")!.status = "INACTIVE";
    await approve(CHECKER(), second.id);
    expect(rowOf(second.id).status).toBe("APPROVED");
    expect(designation()).toBe(NEW_VALUE);
  });
});
