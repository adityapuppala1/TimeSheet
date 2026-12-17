/**
 * HR maker-checker engine, part 1 (plan 1b Task 4): the handler registry, the sealed payload
 * envelope (D5) and createHrChangeRequest, against the in-memory tenant of
 * tests/helpers/hr-change-world.ts through the REAL tenant context (runInTenant), so the AAD org id
 * comes from requireTenantContext() exactly as in production.
 *
 * assertHrmsModuleEnabled and getHrmsSettings are mocked (the plan gate is 1a's and has its own
 * tests); getHrKeyRing is wrapped so one test can take the ring away (Review Focus 5).
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppError } from "../../src/middleware/error.js";
import { addHrUser, emptyHrWorld, hrWorldClient, permissionsOf, roleId, seedHrRoles, setFallback, type HrChangeWorld } from "../helpers/hr-change-world.js";
import { applyCalls, makeTestHandler, TEST_HANDLER } from "../helpers/hr-test-handler.js";
import { runInTenant } from "../helpers/tenant-context.js";

const gate = vi.hoisted(() => ({ moduleOff: false, keysMissing: false, world: null as null | { hrmsSettings: Array<Record<string, any>> } }));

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
      return real.getHrKeyRing();
    },
    hrKeyRingConfigured: () => !gate.keysMissing && real.hrKeyRingConfigured()
  };
});

const registry = await import("../../src/services/hr-change/registry.js");
const envelope = await import("../../src/services/hr-change/envelope.js");
const svc = await import("../../src/services/hr-change/hr-change.service.js");
const { decryptHrField } = await import("../../src/utils/hr-crypto.js");
const { TENANT_CLIENT_OMIT } = await import("../../src/config/prisma.js");

const ORG = "org-1";
const NEW_VALUE = "Senior Engineer";
const OLD_VALUE = "Staff Accountant";

let world: HrChangeWorld;
let client: Record<string, any>;

const actor = (id: string, role: string, extra: string[] = []) => ({ id, role, permissions: [...permissionsOf(role), ...extra], ip: "10.0.0.9" });
const MAKER = () => actor("maker", "HR_ADMIN");
const run = <T>(fn: () => Promise<T>, orgId = ORG) => runInTenant(client as never, fn, orgId);
const create = (a = MAKER(), over: Record<string, unknown> = {}) =>
  run(() => svc.createHrChangeRequest(a, { kind: "PROFILE_SENSITIVE", subjectUserId: "subject", payload: { field: "designation", value: NEW_VALUE }, reason: "Promoted in the December review", ...over } as never));

async function refusedWith(p: Promise<unknown>): Promise<AppError> {
  const error = await p.then(
    () => null,
    (e: unknown) => e
  );
  expect(error, "expected a refusal").toBeInstanceOf(AppError);
  return error as AppError;
}

beforeEach(() => {
  world = emptyHrWorld();
  seedHrRoles(world);
  setFallback(world, false);
  gate.world = world;
  gate.moduleOff = false;
  gate.keysMissing = false;
  client = hrWorldClient(world).client;
  addHrUser(world, { id: "maker", role: "HR_ADMIN", name: "Mira Maker" });
  addHrUser(world, { id: "checker", role: "HR_ADMIN", name: "Chen Checker" });
  addHrUser(world, { id: "subject", role: "EMPLOYEE", name: "Sam Subject", designation: OLD_VALUE, department: "Finance" });
  addHrUser(world, { id: "boss", role: "SUPER_ADMIN", name: "Bea Boss" });
  addHrUser(world, { id: "hr", role: "HR", name: "Hal HR" });
  applyCalls.length = 0;
  registry.resetHrChangeHandlersForTests();
  registry.registerHrChangeHandler(TEST_HANDLER);
});

afterEach(() => {
  registry.resetHrChangeHandlersForTests();
});

describe("registry", () => {
  it("refuses a second handler for the same kind, and finds the registered one", () => {
    expect(registry.hrChangeHandler("PROFILE_SENSITIVE")).toEqual(TEST_HANDLER);
    expect(registry.hrChangeHandler("PAYROLL_REOPEN")).toBeNull();
    expect(() => registry.registerHrChangeHandler(makeTestHandler())).toThrow(/already registered/);
  });

  it("refuses a subjectLink that is not an /app/ path (plan 2 D7)", () => {
    for (const subjectLink of ["https://evil.example/app/x", "/app/", "/app/../admin", "//evil.example", "/app/profile?x=1", "app/profile"]) {
      expect(() => registry.registerHrChangeHandler(makeTestHandler({ kind: "LWD_CHANGE", subjectLink })), subjectLink).toThrow(/subjectLink/);
    }
    expect(() => registry.registerHrChangeHandler(makeTestHandler({ kind: "LWD_CHANGE", subjectLink: "/app/profile/hr" }))).not.toThrow();
  });

  it("stores a frozen shallow copy: mutating the registered object later cannot bypass the subjectLink check or swap a method", () => {
    registry.resetHrChangeHandlersForTests();
    const h = makeTestHandler({ subjectLink: "/app/profile/hr" });
    registry.registerHrChangeHandler(h);
    const stored = registry.hrChangeHandler("PROFILE_SENSITIVE")!;
    expect(stored).not.toBe(h);
    expect(Object.isFrozen(stored)).toBe(true);
    h.subjectLink = "https://evil.example/app/x";
    h.mayMake = () => true;
    expect(stored.subjectLink).toBe("/app/profile/hr");
    expect(stored.mayMake).toBeUndefined();
    expect(() => {
      (stored as { subjectLink?: string }).subjectLink = "https://evil.example/app/x";
    }).toThrow(TypeError);
    expect(registry.hrChangeHandler("PROFILE_SENSITIVE")!.subjectLink).toBe("/app/profile/hr");
  });

  it("refuses an allowInactiveSubject that is not a boolean (plan 3a Task 7 K1)", () => {
    for (const allowInactiveSubject of ["yes", 1, null, {}]) {
      expect(() => registry.registerHrChangeHandler(makeTestHandler({ kind: "LWD_CHANGE", allowInactiveSubject: allowInactiveSubject as never })), String(allowInactiveSubject)).toThrow(
        /allowInactiveSubject/
      );
    }
    expect(() => registry.registerHrChangeHandler(makeTestHandler({ kind: "LWD_CHANGE", allowInactiveSubject: false }))).not.toThrow();
  });

  it("refuses a handler for an unknown kind or module", () => {
    expect(() => registry.registerHrChangeHandler(makeTestHandler({ kind: "NOPE" as never }))).toThrow();
    expect(() => registry.registerHrChangeHandler(makeTestHandler({ kind: "LWD_CHANGE", module: "nope" as never }))).toThrow();
  });

  it("resetHrChangeHandlersForTests refuses to run outside NODE_ENV=test", () => {
    const previous = process.env.NODE_ENV;
    process.env.NODE_ENV = "production";
    try {
      expect(() => registry.resetHrChangeHandlersForTests()).toThrow();
    } finally {
      process.env.NODE_ENV = previous;
    }
    expect(registry.hrChangeHandler("PROFILE_SENSITIVE")).toEqual(TEST_HANDLER);
  });

  it("maskLast4 shows at most min(4, half the length) trailing code points (N2)", () => {
    expect(registry.maskLast4("123456789012")).toBe("XXXX9012");
    expect(registry.maskLast4("12345678")).toBe("XXXX5678");
    expect(registry.maskLast4("1234567")).toBe("XXXX567");
    expect(registry.maskLast4("12345")).toBe("XXXX45");
    expect(registry.maskLast4("1234")).toBe("XXXX34");
    expect(registry.maskLast4("123")).toBe("XXXX3");
    expect(registry.maskLast4("1")).toBe("XXXX");
    expect(registry.maskLast4("")).toBe("XXXX");
    // Code points, not UTF-16 units: an astral character is never cut in half.
    expect(registry.maskLast4("ab😀😀")).toBe("XXXX😀😀");
  });

  it("the production handler index registers by import only (D1; plan 2 adds PROFILE_SENSITIVE), and app.ts imports it once", () => {
    const index = readFileSync(join(__dirname, "../../src/services/hr-change/handlers/index.ts"), "utf8");
    expect(index).not.toMatch(/registerHrChangeHandler\s*\(/);
    expect(index).toMatch(/^import "\.\.\/\.\.\/hr-profile\/profile-change\.handler\.js";$/m);
    expect(index).not.toMatch(/^import .*hr-test-handler/m);
    const app = readFileSync(join(__dirname, "../../src/app.ts"), "utf8");
    expect(app.match(/import "\.\/services\/hr-change\/handlers\/index\.js";/g)).toHaveLength(1);
  });
});

describe("envelope (D5)", () => {
  const aad = { orgId: ORG, entity: "HrChangeRequest", id: "req-1", field: "payload" };

  it("seals a payload with a salted hash and opens it back to the same payload and hash", () => {
    const sealed = envelope.sealPayload({ b: 2, a: "x" }, aad);
    expect(sealed.payloadHash).toMatch(/^[0-9a-f]{64}$/);
    expect(sealed.payloadEnc.startsWith("v1:")).toBe(true);
    expect(sealed.payloadEnc).not.toContain('"a"');
    const opened = envelope.openPayload(sealed.payloadEnc, aad);
    expect(opened.payload).toEqual({ a: "x", b: 2 });
    expect(opened.hash).toBe(sealed.payloadHash);
  });

  it("salts the hash: the same payload twice gives two different hashes, neither an unsalted sha256", async () => {
    const { createHash } = await import("node:crypto");
    const one = envelope.sealPayload({ account: "1234" }, aad);
    const two = envelope.sealPayload({ account: "1234" }, aad);
    expect(one.payloadHash).not.toBe(two.payloadHash);
    expect(one.payloadHash).not.toBe(createHash("sha256").update('{"account":"1234"}').digest("hex"));
  });

  it("the salt lives only inside the ciphertext: the decrypted envelope is {v:1, salt(32 bytes), payload}", () => {
    const sealed = envelope.sealPayload({ x: 1 }, aad);
    const inner = JSON.parse(decryptHrField(sealed.payloadEnc, aad)) as { v: number; salt: string; payload: unknown };
    expect(inner.v).toBe(1);
    expect(Buffer.from(inner.salt, "base64url")).toHaveLength(32);
    expect(inner.payload).toEqual({ x: 1 });
  });

  it("will not open under another AAD (another org, row or column)", () => {
    const sealed = envelope.sealPayload({ x: 1 }, aad);
    for (const other of [{ ...aad, orgId: "org-2" }, { ...aad, id: "req-2" }, { ...aad, field: "before" }]) {
      expect(() => envelope.openPayload(sealed.payloadEnc, other)).toThrow(/could not be decrypted/);
    }
  });

  it("payloadHashMatches is exact and false for anything that is not 64 lowercase hex", () => {
    const h = "a".repeat(64);
    expect(envelope.payloadHashMatches(h, h)).toBe(true);
    expect(envelope.payloadHashMatches(h, "b".repeat(64))).toBe(false);
    expect(envelope.payloadHashMatches(h, h.slice(1))).toBe(false);
    expect(envelope.payloadHashMatches(h, "A".repeat(64))).toBe(false);
    expect(envelope.payloadHashMatches(h, undefined as never)).toBe(false);
    expect(envelope.payloadHashMatches("z".repeat(64), "z".repeat(64))).toBe(false);
  });
});

describe("createHrChangeRequest", () => {
  it("stores an encrypted payload with no plaintext anywhere in the row, the audit metadata or the view", async () => {
    const view = await create();
    const row = world.hrChangeRequest[0];
    const audit = world.auditLog;
    const everything = JSON.stringify({ row, audit, view });
    expect(everything).not.toContain(NEW_VALUE);
    expect(everything).not.toContain(OLD_VALUE);
    // The AAD binds org, entity, row and column; the org comes from the tenant context.
    const aad = { orgId: ORG, entity: "HrChangeRequest", id: row.id };
    expect(envelope.openPayload(row.payloadEnc, { ...aad, field: "payload" }).payload).toEqual({ field: "designation", value: NEW_VALUE });
    expect(decryptHrField(row.beforeEnc, { ...aad, field: "before" })).toBe(OLD_VALUE);
    expect(() => decryptHrField(row.beforeEnc, { ...aad, orgId: "org-2", field: "before" })).toThrow();
    // Nothing applied yet.
    expect(applyCalls).toHaveLength(0);
    expect(world.user.find((u) => u.id === "subject")!.designation).toBe(OLD_VALUE);
  });

  it("takes the AAD org from the tenant context, not from anything the caller sends", async () => {
    await run(
      () => svc.createHrChangeRequest(MAKER(), { kind: "PROFILE_SENSITIVE", subjectUserId: "subject", payload: { field: "designation", value: NEW_VALUE }, reason: "Promoted", orgId: "org-evil" } as never),
      "org-7"
    );
    const row = world.hrChangeRequest[0];
    expect(() => envelope.openPayload(row.payloadEnc, { orgId: "org-evil", entity: "HrChangeRequest", id: row.id, field: "payload" })).toThrow();
    expect(envelope.openPayload(row.payloadEnc, { orgId: "org-7", entity: "HrChangeRequest", id: row.id, field: "payload" }).payload).toEqual({ field: "designation", value: NEW_VALUE });
  });

  it("stores masked before/after, a 64-hex payloadHash, field, fieldLabel, a pendingKey and expiresAt = createdAt + 14 days", async () => {
    const view = await create();
    const row = world.hrChangeRequest[0];
    expect(row).toMatchObject({
      kind: "PROFILE_SENSITIVE",
      subjectUserId: "subject",
      makerId: "maker",
      checkerId: null,
      status: "PENDING",
      field: "designation",
      fieldLabel: "Designation",
      beforeMasked: "XXXXtant",
      afterMasked: "XXXXneer",
      reason: "Promoted in the December review",
      viaFallback: false,
      pendingKey: "PROFILE_SENSITIVE:subject:designation"
    });
    expect(row.payloadHash).toMatch(/^[0-9a-f]{64}$/);
    expect(row.expiresAt.getTime() - row.createdAt.getTime()).toBe(14 * 24 * 60 * 60 * 1000);
    expect(view).toMatchObject({
      id: row.id,
      status: "PENDING",
      payloadHash: row.payloadHash,
      subject: { id: "subject", name: "Sam Subject", avatarUrl: null },
      maker: { id: "maker", name: "Mira Maker", avatarUrl: null },
      checker: null,
      canDecide: false,
      blockedReason: "You made this request, so someone else must decide it.",
      canCancel: true,
      canReveal: true
    });
    expect(view.expiresAt).toBe(row.expiresAt.toISOString());
    // The audit row: hr.*, inside the write, masked values only, the caller's ip.
    expect(world.auditLog).toHaveLength(1);
    expect(world.auditLog[0]).toMatchObject({
      actorId: "maker",
      action: "hr.change_requested",
      entity: "HrChangeRequest",
      entityId: row.id,
      metadata: { kind: "PROFILE_SENSITIVE", field: "designation", subjectUserId: "subject", beforeMasked: "XXXXtant", afterMasked: "XXXXneer" },
      ipAddress: "10.0.0.9"
    });
  });

  it("refuses a second pending request for the same kind, subject and field with HR_REQUEST_PENDING, and allows a different field", async () => {
    await create();
    const error = await refusedWith(create());
    expect(error.statusCode).toBe(409);
    expect(error.code).toBe("HR_REQUEST_PENDING");
    expect(error.message).toBe("A change to this is already waiting for approval.");
    expect(world.hrChangeRequest).toHaveLength(1);
    expect(world.auditLog).toHaveLength(1);
    await create(MAKER(), { payload: { field: "department", value: "Treasury" } });
    expect(world.hrChangeRequest).toHaveLength(2);
  });

  it("two concurrent creates for the same key leave one row; the loser gets 409 (the unique pendingKey)", async () => {
    const results = await Promise.allSettled([create(), create()]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const lost = results.find((r) => r.status === "rejected") as PromiseRejectedResult;
    expect((lost.reason as AppError).code).toBe("HR_REQUEST_PENDING");
    expect(world.hrChangeRequest).toHaveLength(1);
    expect(world.auditLog).toHaveLength(1);
  });

  it("a decided request (pendingKey cleared) frees the key for a new request", async () => {
    await create();
    Object.assign(world.hrChangeRequest[0], { status: "REJECTED", pendingKey: null });
    await create();
    expect(world.hrChangeRequest).toHaveLength(2);
  });

  it("keeps pendingKey within 191 characters: a key that would not fit is stored as a fixed-length hash", async () => {
    const longId = `u-${"x".repeat(180)}`;
    addHrUser(world, { id: longId, role: "EMPLOYEE", designation: "Clerk" });
    await create(MAKER(), { subjectUserId: longId });
    const key = world.hrChangeRequest[0].pendingKey as string;
    expect(key).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(key).toBe(svc.hrPendingKey("PROFILE_SENSITIVE", longId, "designation"));
    // Still one per (kind, subject, field).
    expect((await refusedWith(create(MAKER(), { subjectUserId: longId }))).code).toBe("HR_REQUEST_PENDING");
    // Every plain key fits.
    expect(svc.hrPendingKey("PROBATION_TERMINATE", "x".repeat(36), "y".repeat(64)).length).toBeLessThanOrEqual(191);
    for (const [kind, subject, field] of [["FNF_SIGNOFF", "s".repeat(191), "f".repeat(64)], ["LWD_CHANGE", "s".repeat(150), "-"]] as const) {
      expect(svc.hrPendingKey(kind, subject, field).length).toBeLessThanOrEqual(191);
    }
  });

  it("refuses a kind with no registered handler with HR_KIND_UNAVAILABLE", async () => {
    const error = await refusedWith(create(MAKER(), { kind: "PAYROLL_REOPEN" }));
    expect(error.statusCode).toBe(422);
    expect(error.code).toBe("HR_KIND_UNAVAILABLE");
    expect(error.message).toBe("This kind of HR change isn't available yet.");
    expect(world.hrChangeRequest).toHaveLength(0);
  });

  it("refuses an actor without hr:manage with HR_NOT_MAKER, unless the handler's mayMake allows them", async () => {
    for (const role of ["ADMIN", "MANAGER", "EMPLOYEE"]) {
      const error = await refusedWith(create(actor(`a-${role}`, role)));
      expect(error.statusCode).toBe(403);
      expect(error.code).toBe("HR_NOT_MAKER");
    }
    // HR holds hr:manage (no hr:approve): a maker.
    await create(actor("hr", "HR"));
    expect(world.hrChangeRequest).toHaveLength(1);
    // A handler that lets a manager propose (a later phase's probation extension, say).
    registry.registerHrChangeHandler(makeTestHandler({ kind: "PROBATION_EXTEND", mayMake: (a) => a.role === "MANAGER" }));
    addHrUser(world, { id: "mgr", role: "MANAGER" });
    await create(actor("mgr", "MANAGER"), { kind: "PROBATION_EXTEND" });
    expect(world.hrChangeRequest).toHaveLength(2);
    // ...and that handler's mayMake is the whole rule: hr:manage alone is not enough there.
    const refused = await refusedWith(create(actor("hr", "HR"), { kind: "PROBATION_EXTEND", payload: { field: "department", value: "Ops" } }));
    expect(refused.code).toBe("HR_NOT_MAKER");
  });

  it("refuses a bad reason and a bad payload with 422, writing nothing", async () => {
    for (const reason of ["", "  ", "ab", "x".repeat(501), 42]) {
      const error = await refusedWith(create(MAKER(), { reason }));
      expect(error.statusCode).toBe(422);
    }
    await expect(create(MAKER(), { payload: { field: "salary", value: "1" } })).rejects.toMatchObject({ name: "ZodError" });
    await expect(create(MAKER(), { payload: { field: "designation", value: "x", extra: 1 } })).rejects.toMatchObject({ name: "ZodError" });
    expect(world.hrChangeRequest).toHaveLength(0);
    expect(world.auditLog).toHaveLength(0);
  });

  it("refuses a subject who is not an active human with 404", async () => {
    addHrUser(world, { id: "gone", role: "EMPLOYEE", status: "INACTIVE" });
    addHrUser(world, { id: "deleted", role: "EMPLOYEE", deletedAt: new Date() });
    addHrUser(world, { id: "bot", role: "EMPLOYEE", isAgent: true });
    addHrUser(world, { id: "pending", role: "EMPLOYEE", status: "PENDING_VERIFICATION" });
    for (const subjectUserId of ["gone", "deleted", "bot", "pending", "nobody", ""]) {
      const error = await refusedWith(create(MAKER(), { subjectUserId }));
      expect(error.statusCode).toBe(404);
      expect(error.message).toBe("Person not found");
    }
    expect(world.hrChangeRequest).toHaveLength(0);
  });

  it("allowInactiveSubject (plan 3a Task 7 K1): a deactivated or unverified subject may be asked about and approved; never a deleted user or an agent; the maker stays strict", async () => {
    registry.resetHrChangeHandlersForTests();
    registry.registerHrChangeHandler(makeTestHandler({ allowInactiveSubject: true }));
    addHrUser(world, { id: "gone", role: "EMPLOYEE", status: "INACTIVE", designation: OLD_VALUE });
    addHrUser(world, { id: "pending", role: "EMPLOYEE", status: "PENDING_VERIFICATION", designation: OLD_VALUE });
    addHrUser(world, { id: "deleted", role: "EMPLOYEE", deletedAt: new Date() });
    addHrUser(world, { id: "bot", role: "EMPLOYEE", isAgent: true });
    for (const subjectUserId of ["deleted", "bot", "nobody"]) {
      const error = await refusedWith(create(MAKER(), { subjectUserId }));
      expect([error.statusCode, error.message], subjectUserId).toEqual([404, "Person not found"]);
    }
    expect(world.hrChangeRequest).toHaveLength(0);
    const off = await create(MAKER(), { subjectUserId: "gone" });
    expect(off).toMatchObject({ status: "PENDING", subject: { id: "gone" } });
    expect((await create(MAKER(), { subjectUserId: "pending" })).status).toBe("PENDING");
    const decided = await run(() => svc.approveHrChangeRequest(actor("checker", "HR_ADMIN"), off.id, { payloadHash: off.payloadHash }));
    expect(decided.status).toBe("APPROVED");
    expect(world.user.find((u) => u.id === "gone")!.designation).toBe(NEW_VALUE);
    // The maker is never relaxed: a deactivated HR admin is not a maker.
    addHrUser(world, { id: "offmaker", role: "HR_ADMIN", status: "INACTIVE" });
    const notMaker = await refusedWith(create(actor("offmaker", "HR_ADMIN"), { subjectUserId: "gone" }));
    expect([notMaker.statusCode, notMaker.code]).toEqual([403, "HR_NOT_MAKER"]);
  });

  it("refuses with HR_NO_CHECKER when the maker is the only HR admin and fallback is off (Review Focus 1)", async () => {
    world.user.splice(world.user.findIndex((u) => u.id === "checker"), 1);
    world.userRole = world.userRole.filter((r) => r.userId !== "checker");
    const error = await refusedWith(create());
    expect(error.statusCode).toBe(409);
    expect(error.code).toBe("HR_NO_CHECKER");
    expect(error.message).toContain('"Let a super admin approve"');
    expect(world.hrChangeRequest).toHaveLength(0);
  });

  it("accepts the same request once fallback is on and a super admin other than the maker exists", async () => {
    world.user.splice(world.user.findIndex((u) => u.id === "checker"), 1);
    world.userRole = world.userRole.filter((r) => r.userId !== "checker");
    setFallback(world, true);
    await create();
    expect(world.hrChangeRequest).toHaveLength(1);
    // ...but not when the only super admin IS the maker (or the subject).
    world.hrChangeRequest.length = 0;
    world.auditLog.length = 0;
    const boss = world.user.find((u) => u.id === "boss")!;
    boss.status = "INACTIVE";
    addHrUser(world, { id: "solo", role: "SUPER_ADMIN", held: ["HR_ADMIN"] });
    world.user.splice(world.user.findIndex((u) => u.id === "maker"), 1);
    world.userRole = world.userRole.filter((r) => r.userId !== "maker");
    const error = await refusedWith(create(actor("solo", "SUPER_ADMIN")));
    expect(error.code).toBe("HR_NO_CHECKER");
    const asSubject = await refusedWith(create(actor("hr", "HR"), { subjectUserId: "solo" }));
    expect(asSubject.code).toBe("HR_NO_CHECKER");
  });

  it("counts held roles: an HR_ADMIN whose active role is EMPLOYEE is a checker", async () => {
    world.user.splice(world.user.findIndex((u) => u.id === "checker"), 1);
    world.userRole = world.userRole.filter((r) => r.userId !== "checker");
    addHrUser(world, { id: "quiet", role: "EMPLOYEE", held: ["HR_ADMIN"] });
    await create();
    expect(world.hrChangeRequest).toHaveLength(1);
    await expect(run(() => svc.eligibleCheckerIds(["maker", "subject"]))).resolves.toEqual({ regular: ["quiet"], superAdmins: ["boss"] });
  });

  it("eligibleCheckerIds: active humans by held role; a super admin who also holds HR_ADMIN is regular; exclusions apply", async () => {
    addHrUser(world, { id: "both", role: "SUPER_ADMIN", held: ["HR_ADMIN"] });
    addHrUser(world, { id: "off", role: "HR_ADMIN", status: "INACTIVE" });
    addHrUser(world, { id: "agent", role: "HR_ADMIN", isAgent: true });
    addHrUser(world, { id: "gone", role: "SUPER_ADMIN", deletedAt: new Date() });
    const all = await run(() => svc.eligibleCheckerIds([]));
    expect(all.regular.sort()).toEqual(["both", "checker", "maker"]);
    expect(all.superAdmins).toEqual(["boss"]);
    const some = await run(() => svc.eligibleCheckerIds(["maker", "boss"]));
    expect(some.regular.sort()).toEqual(["both", "checker"]);
    expect(some.superAdmins).toEqual([]);
  });

  it("refuses while the handler's module is switched off (D9)", async () => {
    gate.moduleOff = true;
    const error = await refusedWith(create());
    expect(error.statusCode).toBe(403);
    expect(error.code).toBe("HRMS_MODULE_OFF");
    expect(world.hrChangeRequest).toHaveLength(0);
  });

  it("answers 503 HR_KEYS_MISSING without writing a row when no ring is configured (Review Focus 5)", async () => {
    gate.keysMissing = true;
    const error = await refusedWith(create());
    expect(error.statusCode).toBe(503);
    expect(error.code).toBe("HR_KEYS_MISSING");
    expect(world.hrChangeRequest).toHaveLength(0);
    expect(world.auditLog).toHaveLength(0);
  });

  it("a handler bug (a bad field name or an oversized mask) fails the create and writes nothing", async () => {
    registry.resetHrChangeHandlersForTests();
    registry.registerHrChangeHandler(makeTestHandler({ field: () => "bad field!" }));
    await expect(create()).rejects.toThrow(/field/);
    registry.resetHrChangeHandlersForTests();
    registry.registerHrChangeHandler(makeTestHandler({ mask: (v) => `masked ${v} ${"!".repeat(130)}` }));
    await expect(create()).rejects.toThrow(/mask/);
    expect(world.hrChangeRequest).toHaveLength(0);
    expect(world.auditLog).toHaveLength(0);
  });

  it("a handler mask that shows a short value whole is refused too; a fully redacted mask is fine (N2)", async () => {
    registry.resetHrChangeHandlersForTests();
    registry.registerHrChangeHandler(makeTestHandler({ mask: (v) => (Array.from(v).length <= 4 ? v : registry.maskLast4(v)) }));
    await expect(create(MAKER(), { payload: { field: "designation", value: "CEO" } })).rejects.toThrow(/mask/);
    expect(world.hrChangeRequest).toHaveLength(0);
    registry.resetHrChangeHandlersForTests();
    registry.registerHrChangeHandler(TEST_HANDLER);
    // "XXXX" contains the value "X", but it is all redaction: allowed.
    await create(MAKER(), { payload: { field: "designation", value: "X" } });
    expect(world.hrChangeRequest[0].afterMasked).toBe("XXXX");
  });

  it("stores a handler's flag code and serves it in the view; a value outside hrChangeFlags is refused before writing", async () => {
    const seen: Array<{ subjectUserId: string; payload: unknown; inTx: boolean }> = [];
    registry.resetHrChangeHandlersForTests();
    registry.registerHrChangeHandler(
      makeTestHandler({
        flag: async (tx, subjectUserId, payload) => {
          seen.push({ subjectUserId, payload, inTx: tx === client });
          return "SHARED_BANK_ACCOUNT";
        }
      })
    );
    // Made by Hal (HR: hr:manage, no hr:approve): the maker's own view never carries the flag (an
    // oracle for "this value is on a colleague's record"); the checker's view does (plan 2 D10).
    const view = await create(actor("hr", "HR"), { subjectUserId: "SUBJECT" });
    expect(world.hrChangeRequest[0].flag).toBe("SHARED_BANK_ACCOUNT");
    expect(view.flag).toBeNull();
    expect((await run(() => svc.getHrChangeRequestView(actor("hr", "HR"), view.id))).flag).toBeNull();
    expect((await run(() => svc.getHrChangeRequestView(actor("checker", "HR_ADMIN"), view.id))).flag).toBe("SHARED_BANK_ACCOUNT");
    // Called once, inside the create's transaction, with the canonical subject id and the parsed payload.
    expect(seen).toEqual([{ subjectUserId: "subject", payload: { field: "designation", value: NEW_VALUE }, inTx: true }]);

    for (const bad of ["Shared with Eve Test", "", 42, "shared_bank_account"]) {
      world.hrChangeRequest.length = 0;
      world.auditLog.length = 0;
      registry.resetHrChangeHandlersForTests();
      registry.registerHrChangeHandler(makeTestHandler({ flag: async () => bad as never }));
      const error = await create().then(
        () => null,
        (e: unknown) => e as Error
      );
      expect(error).toBeInstanceOf(Error);
      expect(error).not.toBeInstanceOf(AppError);
      expect(error!.message).toMatch(/invalid flag/);
      expect(error!.message).not.toContain("Eve");
      expect(world.hrChangeRequest).toHaveLength(0);
      expect(world.auditLog).toHaveLength(0);
    }

    // A handler without a flag stores null.
    world.hrChangeRequest.length = 0;
    registry.resetHrChangeHandlersForTests();
    registry.registerHrChangeHandler(TEST_HANDLER);
    expect((await create()).flag).toBeNull();
    expect(world.hrChangeRequest[0].flag).toBeNull();
  });

  it("an expired but unswept PENDING row no longer blocks: the create expires it (pendingKey cleared, masked audit) and goes ahead (S1)", async () => {
    await create();
    const old = world.hrChangeRequest[0];
    old.expiresAt = new Date(Date.now() - 1000);
    await create();
    expect(world.hrChangeRequest).toHaveLength(2);
    expect(old).toMatchObject({ status: "EXPIRED", pendingKey: null });
    expect(old.decidedAt).toBeInstanceOf(Date);
    const fresh = world.hrChangeRequest[1];
    expect(fresh).toMatchObject({ status: "PENDING", pendingKey: "PROFILE_SENSITIVE:subject:designation" });
    const expired = world.auditLog.filter((a) => a.action === "hr.change_expired");
    expect(expired).toHaveLength(1);
    expect(expired[0]).toMatchObject({
      entity: "HrChangeRequest",
      entityId: old.id,
      metadata: { kind: "PROFILE_SENSITIVE", field: "designation", subjectUserId: "subject", makerId: "maker", beforeMasked: "XXXXtant", afterMasked: "XXXXneer" }
    });
    expect(JSON.stringify(world.auditLog)).not.toContain(NEW_VALUE);
    expect(JSON.stringify(world.auditLog)).not.toContain(OLD_VALUE);
    // A row that has not reached expiresAt still blocks, and is left alone.
    const error = await refusedWith(create());
    expect(error.code).toBe("HR_REQUEST_PENDING");
    expect(fresh.status).toBe("PENDING");
  });

  it("hasPendingSensitiveHrRequest is true only while a sensitive request is PENDING", async () => {
    const pending = () => run(() => svc.hasPendingSensitiveHrRequest("subject"));
    expect(await pending()).toBe(false);
    await create();
    expect(await pending()).toBe(true);
    const row = world.hrChangeRequest[0];
    // Past its expiry it can no longer be approved: no longer pending.
    row.expiresAt = new Date(Date.now() - 1000);
    expect(await pending()).toBe(false);
    row.expiresAt = new Date(Date.now() + 60_000);
    Object.assign(row, { status: "APPROVED", pendingKey: null });
    expect(await pending()).toBe(false);
    // A non-sensitive kind does not count.
    registry.registerHrChangeHandler(makeTestHandler({ kind: "NOTICE_WAIVE", sensitive: false }));
    await create(MAKER(), { kind: "NOTICE_WAIVE" });
    expect(await pending()).toBe(false);
  });

  it("never imports approval delegation", () => {
    const dir = join(__dirname, "../../src/services/hr-change");
    const files: string[] = [];
    const walk = (d: string) => {
      for (const name of readdirSync(d)) {
        const p = join(d, name);
        if (statSync(p).isDirectory()) walk(p);
        else files.push(p);
      }
    };
    walk(dir);
    expect(files.length).toBeGreaterThanOrEqual(5);
    for (const file of files) {
      const src = readFileSync(file, "utf8");
      // The module path and the Prisma accessor: a comment may still name the model to say why not.
      expect(src, file).not.toMatch(/approval-delegation|approvalDelegation/);
    }
  });

  it("offers no generic create: nothing in src registers a handler or exposes createHrChangeRequest on a route in 1b (D1)", () => {
    const routes = readdirSync(join(__dirname, "../../src/controllers")).map((f) => readFileSync(join(__dirname, "../../src/controllers", f), "utf8"));
    for (const src of routes) expect(src).not.toContain("createHrChangeRequest");
  });
});

/**
 * B1: User.id is utf8mb4_unicode_ci, so a lookup by "SUBJECT" finds "subject". From the lookup on,
 * the engine must use the id the DATABASE returned: a raw input id would let a maker make the
 * subject count as "another checker", dodge the pending key, or slip past a handler's self-rule.
 */
describe("canonical ids (B1)", () => {
  const dropChecker = () => {
    world.user.splice(world.user.findIndex((u) => u.id === "checker"), 1);
    world.userRole = world.userRole.filter((r) => r.userId !== "checker");
  };

  it("stores, keys and audits the subject's canonical id when the caller sends it in another case", async () => {
    const view = await create(MAKER(), { subjectUserId: "SUBJECT" });
    const row = world.hrChangeRequest[0];
    expect(row.subjectUserId).toBe("subject");
    expect(row.pendingKey).toBe("PROFILE_SENSITIVE:subject:designation");
    expect(row.beforeMasked).toBe("XXXXtant");
    expect(world.auditLog[0].metadata.subjectUserId).toBe("subject");
    expect(view.subject).toEqual({ id: "subject", name: "Sam Subject", avatarUrl: null });
  });

  it("a subject id sent with a trailing space (PAD SPACE: \"subject \" = \"subject\") is stored and keyed canonically", async () => {
    await create(MAKER(), { subjectUserId: "subject " });
    const row = world.hrChangeRequest[0];
    expect(row.subjectUserId).toBe("subject");
    expect(row.pendingKey).toBe("PROFILE_SENSITIVE:subject:designation");
    expect(world.auditLog[0].metadata.subjectUserId).toBe("subject");
    // ...so it collides with the plain id's request instead of slipping past the pending key.
    expect((await refusedWith(create())).code).toBe("HR_REQUEST_PENDING");
    expect((await refusedWith(create(MAKER(), { subjectUserId: "SUBJECT  " }))).code).toBe("HR_REQUEST_PENDING");
  });

  it("detects the duplicate whatever case the second request uses, hashed keys included", async () => {
    await create();
    expect((await refusedWith(create(MAKER(), { subjectUserId: "Subject" }))).code).toBe("HR_REQUEST_PENDING");
    const longId = `u-${"x".repeat(180)}`;
    addHrUser(world, { id: longId, role: "EMPLOYEE", designation: "Clerk" });
    await create(MAKER(), { subjectUserId: longId });
    expect((await refusedWith(create(MAKER(), { subjectUserId: longId.toUpperCase() }))).code).toBe("HR_REQUEST_PENDING");
    expect(world.hrChangeRequest).toHaveLength(2);
  });

  it("never counts the subject as another checker, whatever case their id is sent in (D7)", async () => {
    dropChecker();
    addHrUser(world, { id: "hrsubj", role: "HR_ADMIN", designation: "HR Lead" });
    const error = await refusedWith(create(MAKER(), { subjectUserId: "HRSUBJ" }));
    expect(error.code).toBe("HR_NO_CHECKER");
    expect(world.hrChangeRequest).toHaveLength(0);
  });

  it("uses the maker's canonical id from the database, never the id the request carried", async () => {
    await create(actor("MAKER", "HR_ADMIN"));
    expect(world.hrChangeRequest[0].makerId).toBe("maker");
    expect(world.auditLog[0].actorId).toBe("maker");
    // ...so the maker is never their own "other checker" either.
    world.hrChangeRequest.length = 0;
    world.auditLog.length = 0;
    dropChecker();
    expect((await refusedWith(create(actor("MAKER", "HR_ADMIN")))).code).toBe("HR_NO_CHECKER");
  });

  it("a maker who is not an active human is not a maker", async () => {
    world.user.find((u) => u.id === "maker")!.status = "INACTIVE";
    expect((await refusedWith(create())).code).toBe("HR_NOT_MAKER");
  });

  it("hands mayMake the canonical ids, so a handler's self-rule holds", async () => {
    const seen: Array<[string, string]> = [];
    registry.registerHrChangeHandler(
      makeTestHandler({
        kind: "PROBATION_EXTEND",
        mayMake: (a, subjectUserId) => (seen.push([a.id, subjectUserId]), a.permissions.includes("hr:manage") && a.id !== subjectUserId)
      })
    );
    addHrUser(world, { id: "hr2", role: "HR", designation: "Recruiter" });
    const error = await refusedWith(create(actor("hr2", "HR"), { kind: "PROBATION_EXTEND", subjectUserId: "HR2" }));
    expect(error.code).toBe("HR_NOT_MAKER");
    expect(seen).toEqual([["hr2", "hr2"]]);
    await create(actor("HR", "HR"), { kind: "PROBATION_EXTEND", subjectUserId: "SUBJECT" });
    expect(seen.at(-1)).toEqual(["hr", "subject"]);
  });

  it("eligibleCheckerIds and hasPendingSensitiveHrRequest ignore the case of the ids they are given", async () => {
    const some = await run(() => svc.eligibleCheckerIds(["MAKER", "Boss"]));
    expect(some.regular).toEqual(["checker"]);
    expect(some.superAdmins).toEqual([]);
    await create();
    await expect(run(() => svc.hasPendingSensitiveHrRequest("SUBJECT"))).resolves.toBe(true);
  });

  it("loadHrCallerFacts answers the canonical id and the held roles", async () => {
    const facts = await run(() => svc.loadHrCallerFacts(actor("CHECKER", "HR_ADMIN")));
    expect(facts.id).toBe("checker");
    expect(facts.heldRoles).toContain("HR_ADMIN");
  });
});

describe("N1: the super-admin fallback needs SUPER_ADMIN to be granted hr:approve", () => {
  it("counts no super admin, and refuses with HR_NO_CHECKER, when SUPER_ADMIN lacks hr:approve", async () => {
    world.user.splice(world.user.findIndex((u) => u.id === "checker"), 1);
    world.userRole = world.userRole.filter((r) => r.userId !== "checker");
    setFallback(world, true);
    world.rolePermission = world.rolePermission.filter((rp) => !(rp.roleId === roleId("SUPER_ADMIN") && rp.permissionId === "perm-hr:approve"));
    await expect(run(() => svc.eligibleCheckerIds([]))).resolves.toEqual({ regular: ["maker"], superAdmins: [] });
    expect((await refusedWith(create())).code).toBe("HR_NO_CHECKER");
  });
});

describe("N3: the tenant client never returns the sealed columns unless asked", () => {
  it("omits payloadEnc and beforeEnc (and the private User fields) by default", () => {
    // toMatchObject: phase 2 adds employeeProfile (pinned by hrms-employee-profile-migration.test.ts).
    expect(TENANT_CLIENT_OMIT).toMatchObject({ user: { dateOfBirth: true, gender: true }, hrChangeRequest: { payloadEnc: true, beforeEnc: true } });
    const src = readFileSync(join(__dirname, "../../src/config/prisma.ts"), "utf8");
    expect(src).toContain("omit: TENANT_CLIENT_OMIT");
  });
});

describe("N4: held roles count only for an active human", () => {
  it("a deactivated, deleted or agent account holding HR_ADMIN holds nothing", async () => {
    addHrUser(world, { id: "off", role: "HR_ADMIN", status: "INACTIVE" });
    addHrUser(world, { id: "gone", role: "HR_ADMIN", deletedAt: new Date() });
    addHrUser(world, { id: "agent", role: "HR_ADMIN", isAgent: true });
    for (const id of ["off", "gone", "agent", "nobody"]) {
      const facts = await run(() => svc.loadHrCallerFacts(actor(id, "HR_ADMIN")));
      expect(facts.heldRoles, id).toEqual([]);
    }
    expect((await run(() => svc.loadHrCallerFacts(actor("checker", "HR_ADMIN")))).heldRoles).toContain("HR_ADMIN");
  });
});

describe("toHrChangeView: the request flag is a fixed code", () => {
  const row = (flag: string | null) => ({
    id: "req-1",
    kind: "PROFILE_SENSITIVE" as const,
    status: "PENDING" as const,
    subjectUserId: "subject",
    makerId: "maker",
    checkerId: null,
    field: "bank",
    fieldLabel: "Bank account",
    reason: "Salary account moved",
    decisionNote: null,
    beforeMasked: null,
    afterMasked: "•••• 1234",
    payloadHash: "a".repeat(64),
    viaFallback: false,
    flag,
    createdAt: new Date("2026-12-01T00:00:00Z"),
    decidedAt: null,
    expiresAt: new Date("2026-12-15T00:00:00Z")
  });
  const caller = (perms: string[]) => ({ id: "viewer", permissions: perms, heldRoles: [], approveRoleNames: [], regularCheckerIds: new Set<string>(), fallbackOn: false });
  const view = (flag: string | null, perms: string[] = ["hr:approve"]) =>
    svc.toHrChangeView(row(flag) as never, new Map(), caller(perms), new Date("2026-12-02T00:00:00Z")).flag;

  it("passes a known code through to a holder of hr:approve", () => {
    expect(view("SHARED_BANK_ACCOUNT")).toBe("SHARED_BANK_ACCOUNT");
    expect(view(null)).toBeNull();
  });

  it("serves no flag to a caller without hr:approve (the maker, an hr:view holder): it would be an oracle (plan 2 D10)", () => {
    for (const perms of [[], ["hr:view"], ["hr:view", "hr:manage", "hr:sensitive:view"]]) expect(view("SHARED_BANK_ACCOUNT", perms), perms.join()).toBeNull();
  });

  it("drops a stored value that is not a known code (free text could name someone)", () => {
    for (const stored of ["Same account as Asha Test", "shared_bank_account", "SHARED_BANK_ACCOUNT ", ""]) expect(view(stored), stored).toBeNull();
  });
});
