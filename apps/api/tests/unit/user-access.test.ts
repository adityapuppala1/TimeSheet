/**
 * HRMS phase 6 (plan 6 D8; spec C6): access revocation, extracted from user.controller.ts#endSessionsOf into
 * services/user-access.service.ts.
 *
 *   - revokeUserAccess(userId, cause) runs AFTER a commit, never throws and is idempotent. It revokes every live session,
 *     deletes the private calendar feed token and every unused password-reset token, revokes the person's MCP credentials
 *     (they act AS the person), and revokes the approval delegations where the person is the delegate or the delegator
 *     whose window has not ended (revokedById null: the system).
 *   - The bulk DEACTIVATE, the bulk DELETE and the single DELETE call it in place of the old session-only revoke.
 *   - The user PATCH that sets status INACTIVE now calls it too, after its commit (a deliberate behaviour change: until
 *     now that path left the person's sessions alive). A PATCH that keeps the person ACTIVE does not.
 *
 * Invented data only.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import request from "supertest";
import { runInTenant } from "../helpers/tenant-context.js";
import { createUserDirectoryFake, fakeUser } from "../helpers/fake-user-directory.js";
import { emptyHrWorld, hrWorldClient, type HrChangeWorld } from "../helpers/hr-change-world.js";

const actor = { id: "founder", role: "SUPER_ADMIN", permissions: ["users:manage"] as string[] };
const spy = vi.hoisted(() => ({ callThrough: true, events: [] as string[] }));

vi.mock("../../src/services/sign-in-people.js", async (real) => ({ ...(await real<object>()), ...(await import("../helpers/sign-in-people.js")).noSignInRecord }));
vi.mock("../../src/middleware/auth.js", async () => {
  const actual = await vi.importActual<typeof import("../../src/middleware/auth.js")>("../../src/middleware/auth.js");
  return {
    ...actual,
    requireAuth: (req: express.Request, _res: express.Response, next: express.NextFunction) => {
      req.user = { ...actor, name: "Actor", email: "actor@x.io" } as never;
      next();
    },
    requirePermission: () => (_req: express.Request, _res: express.Response, next: express.NextFunction) => next()
  };
});
vi.mock("../../src/services/audit.service.js", () => ({ audit: vi.fn(async () => undefined), auditTx: vi.fn(async () => undefined) }));
vi.mock("../../src/services/face.service.js", () => ({
  findCoveredUnenrolledUserIds: vi.fn().mockResolvedValue([]),
  notifyEnrollmentRequired: vi.fn().mockResolvedValue(0)
}));
vi.mock("../../src/services/notify.service.js", () => ({ dispatchTransactional: vi.fn().mockResolvedValue({ ok: true }) }));
vi.mock("../../src/services/maintenance.service.js", () => ({ getOnlineSeenByUser: vi.fn().mockResolvedValue(new Map()) }));
vi.mock("../../src/services/plan-limits.service.js", () => ({
  getEffectiveSeatLimit: vi.fn().mockResolvedValue(100),
  isPlanningCapabilityAllowed: vi.fn().mockResolvedValue(true)
}));
vi.mock("../../src/services/billing-sync.service.js", () => ({ syncSubscriptionSeats: vi.fn().mockResolvedValue(undefined) }));
vi.mock("../../src/services/workspace-directory.service.js", () => ({
  rememberWorkspaceMembership: vi.fn().mockResolvedValue(undefined),
  forgetWorkspaceMembership: vi.fn().mockResolvedValue(undefined),
  tenantBaseUrl: () => "https://acme.timesphere.test"
}));
vi.mock("../../src/services/hrms-settings.service.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../src/services/hrms-settings.service.js")>();
  return { ...real, isHrmsModuleOn: vi.fn(async () => false) };
});
// The real revokeUserAccess, wrapped so the controller's calls can be counted and ordered against the commit.
vi.mock("../../src/services/user-access.service.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../src/services/user-access.service.js")>();
  return {
    ...real,
    revokeUserAccess: vi.fn(async (userId: string, cause: Parameters<typeof real.revokeUserAccess>[1]) => {
      spy.events.push(`revoke:${userId}:${cause}`);
      if (spy.callThrough) await real.revokeUserAccess(userId, cause);
    })
  };
});

const { revokeUserAccess, deactivateUserTx } = await import("../../src/services/user-access.service.js");
const { userRouter } = await import("../../src/controllers/user.controller.js");
const { errorHandler } = await import("../../src/middleware/error.js");
const { todayKeyFor } = await import("../../src/services/attendance-day-status.js");
const { serverTimezone } = await import("../../src/config/env.js");

const revokeSpy = vi.mocked(revokeUserAccess);

const DAY_MS = 86_400_000;
const TODAY = todayKeyFor(new Date(), null, serverTimezone);
const dayOffset = (n: number) => new Date(new Date(`${TODAY}T00:00:00Z`).getTime() + n * DAY_MS);
const EARLIER = new Date("2026-01-02T00:00:00Z");

type Row = Record<string, any>;
type AccessWorld = HrChangeWorld & { buddyPrivatePerson: Row[]; session: Row[]; calendarFeedToken: Row[]; pushDevice: Row[]; deviceKey: Row[]; passwordResetToken: Row[]; approvalDelegation: Row[]; mcpCredential: Row[] };

/** The HR world plus the five credential tables (a local extension: the shared world changes only in Task 1). */
function accessWorld(): AccessWorld {
  const world = Object.assign(emptyHrWorld(), {
    // Nobody here ever set up Private chat; who did: tests/integration/buddy-private-ends.integration.test.ts.
    buddyPrivatePerson: [] as Row[],
    session: [] as Row[],
    calendarFeedToken: [] as Row[],
    pushDevice: [] as Row[],
    deviceKey: [] as Row[],
    passwordResetToken: [] as Row[],
    approvalDelegation: [] as Row[],
    mcpCredential: [] as Row[]
  });
  world.user.push(
    { id: "asha", name: "Asha Test", status: "ACTIVE", deletedAt: null },
    { id: "ravi", name: "Ravi Test", status: "ACTIVE", deletedAt: null }
  );
  world.session.push(
    { id: "s-asha-live", userId: "asha", revokedAt: null },
    { id: "s-asha-old", userId: "asha", revokedAt: EARLIER },
    { id: "s-ravi-live", userId: "ravi", revokedAt: null }
  );
  world.pushDevice.push({ id: "phone-asha", userId: "asha" }, { id: "phone-ravi", userId: "ravi" });
  world.deviceKey.push({ id: "key-asha", userId: "asha" }, { id: "key-ravi", userId: "ravi" });
  world.calendarFeedToken.push({ id: "feed-asha", userId: "asha", tokenHash: "h1" }, { id: "feed-ravi", userId: "ravi", tokenHash: "h2" });
  world.passwordResetToken.push(
    { id: "reset-asha-unused", userId: "asha", usedAt: null },
    { id: "reset-asha-used", userId: "asha", usedAt: EARLIER },
    { id: "reset-ravi-unused", userId: "ravi", usedAt: null }
  );
  const delegation = (id: string, delegatorId: string, delegateId: string, start: number, end: number, extra: Row = {}) => ({
    id,
    delegatorId,
    delegateId,
    startDate: dayOffset(start),
    endDate: dayOffset(end),
    createdById: delegatorId,
    revokedAt: null,
    revokedById: null,
    ...extra
  });
  world.approvalDelegation.push(
    delegation("d-asha-gives-now", "asha", "ravi", -3, 4),
    delegation("d-asha-gets-later", "ravi", "asha", 5, 9),
    delegation("d-asha-ends-today", "asha", "meera", -5, 0),
    delegation("d-asha-ended", "asha", "ravi", -9, -2),
    delegation("d-asha-revoked", "asha", "ravi", -1, 3, { revokedAt: EARLIER, revokedById: "ravi" }),
    delegation("d-ravi-meera", "ravi", "meera", -1, 3)
  );
  world.mcpCredential.push(
    { id: "mcp-asha", userId: "asha", revokedAt: null },
    { id: "mcp-asha-old", userId: "asha", revokedAt: EARLIER },
    { id: "mcp-ravi", userId: "ravi", revokedAt: null }
  );
  return world as AccessWorld;
}

const byId = (rows: Row[], id: string) => rows.find((r) => r.id === id)!;

beforeEach(() => {
  spy.callThrough = true;
  spy.events = [];
  revokeSpy.mockClear();
  actor.id = "founder";
  actor.role = "SUPER_ADMIN";
  actor.permissions = ["users:manage"];
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("revokeUserAccess", () => {
  it("revokeUserAccess revokes sessions, deletes the calendar feed token and unused reset tokens, and revokes current and future delegations either way", async () => {
    const world = accessWorld();
    const { client } = hrWorldClient(world);
    await runInTenant(client as never, () => revokeUserAccess("asha", "exit"));

    // Sessions: every live one of hers revoked; an already-revoked one keeps its time; Ravi's untouched.
    expect(byId(world.session, "s-asha-live").revokedAt).toBeInstanceOf(Date);
    expect(byId(world.session, "s-asha-old").revokedAt).toEqual(EARLIER);
    expect(byId(world.session, "s-ravi-live").revokedAt).toBeNull();
    // The feed token is deleted (revoking a feed deletes its row), only hers.
    expect(world.calendarFeedToken.map((r) => r.id)).toEqual(["feed-ravi"]);
    expect(world.pushDevice.map((r) => r.id)).toEqual(["phone-ravi"]);
    expect(world.deviceKey.map((r) => r.id)).toEqual(["key-ravi"]);
    // Unused reset links are deleted; a used one stays (history); Ravi's stays.
    expect(world.passwordResetToken.map((r) => r.id).sort()).toEqual(["reset-asha-used", "reset-ravi-unused"]);
    // MCP credentials act AS the person: hers are revoked.
    expect(byId(world.mcpCredential, "mcp-asha").revokedAt).toBeInstanceOf(Date);
    expect(byId(world.mcpCredential, "mcp-asha-old").revokedAt).toEqual(EARLIER);
    expect(byId(world.mcpCredential, "mcp-ravi").revokedAt).toBeNull();
    // Delegations: current, future and ending-today ones, whichever side she is on, revoked by the system.
    for (const id of ["d-asha-gives-now", "d-asha-gets-later", "d-asha-ends-today"]) {
      expect(byId(world.approvalDelegation, id)).toMatchObject({ revokedAt: expect.any(Date), revokedById: null });
    }
    // An ended window is history; one already revoked keeps who revoked it; someone else's is untouched.
    expect(byId(world.approvalDelegation, "d-asha-ended")).toMatchObject({ revokedAt: null, revokedById: null });
    expect(byId(world.approvalDelegation, "d-asha-revoked")).toMatchObject({ revokedAt: EARLIER, revokedById: "ravi" });
    expect(byId(world.approvalDelegation, "d-ravi-meera")).toMatchObject({ revokedAt: null });
    // The User row itself is not its business (deactivateUserTx is).
    expect(byId(world.user, "asha").status).toBe("ACTIVE");
  });

  it("it never throws: one failing step is logged by user id and code and the rest still run; a second call changes nothing", async () => {
    const world = accessWorld();
    const { client } = hrWorldClient(world);
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const realDelete = client.calendarFeedToken.deleteMany;
    client.calendarFeedToken.deleteMany = async () => {
      throw Object.assign(new Error("connection lost while deleting Asha Test's feed"), { code: "P1001" });
    };
    await expect(runInTenant(client as never, () => revokeUserAccess("asha", "admin"))).resolves.toBeUndefined();

    expect(byId(world.session, "s-asha-live").revokedAt).toBeInstanceOf(Date);
    expect(world.passwordResetToken.some((r) => r.id === "reset-asha-unused")).toBe(false);
    expect(byId(world.approvalDelegation, "d-asha-gives-now").revokedAt).toBeInstanceOf(Date);
    expect(byId(world.mcpCredential, "mcp-asha").revokedAt).toBeInstanceOf(Date);
    expect(world.calendarFeedToken.map((r) => r.id).sort()).toEqual(["feed-asha", "feed-ravi"]);
    expect(errors).toHaveBeenCalledTimes(1);
    const line = String(errors.mock.calls[0][0]);
    expect(line).toContain("asha");
    expect(line).toContain("P1001");
    expect(line).not.toContain("Asha Test");
    expect(line).not.toContain("connection lost");

    // Second call (the failed step now works): it finishes the job, and a third changes nothing at all.
    client.calendarFeedToken.deleteMany = realDelete;
    await runInTenant(client as never, () => revokeUserAccess("asha", "admin"));
    expect(world.calendarFeedToken.map((r) => r.id)).toEqual(["feed-ravi"]);
    const settled = structuredClone(world);
    await runInTenant(client as never, () => revokeUserAccess("asha", "admin"));
    expect(world).toEqual(settled);
    expect(errors).toHaveBeenCalledTimes(1);

    // Even an unknown person is a quiet no-op.
    await expect(runInTenant(client as never, () => revokeUserAccess("nobody", "exit"))).resolves.toBeUndefined();
    expect(world).toEqual(settled);
  });

  it("deactivateUserTx writes INACTIVE once: already INACTIVE, deleted or unknown is no change", async () => {
    const world = accessWorld();
    world.user.push({ id: "gone", status: "INACTIVE", deletedAt: EARLIER }, { id: "idle", status: "INACTIVE", deletedAt: null });
    const { client } = hrWorldClient(world);
    const run = (id: string) => runInTenant(client as never, () => client.$transaction((tx: never) => deactivateUserTx(tx, id)));
    expect(await run("asha")).toEqual({ changed: true });
    expect(byId(world.user, "asha").status).toBe("INACTIVE");
    expect(await run("asha")).toEqual({ changed: false });
    expect(await run("idle")).toEqual({ changed: false });
    expect(await run("gone")).toEqual({ changed: false });
    expect(await run("nobody")).toEqual({ changed: false });
    // It never touches the sessions: revocation is after the commit.
    expect(byId(world.session, "s-asha-live").revokedAt).toBeNull();
  });
});

describe("the user routes", () => {
  let fake: ReturnType<typeof createUserDirectoryFake>;
  let erasedUserIds = new Set<string>();

  const app = () => {
    const server = express();
    server.use(express.json());
    server.use((req, res, next) => runInTenant(fake.client, async () => next(), "org-1").catch(next));
    server.use("/api/users", userRouter);
    server.use(errorHandler);
    return request(server);
  };

  beforeEach(() => {
    spy.callThrough = false;
    fake = createUserDirectoryFake([
      fakeUser({ id: "founder", roleName: "SUPER_ADMIN", userRoleNames: [] }),
      fakeUser({ id: "asha", email: "asha@x.io" }),
      fakeUser({ id: "bo", email: "bo@x.io" })
    ]);
    const raw = fake.raw as unknown as Record<string, any>;
    raw.hrChangeRequest = { findMany: vi.fn(async () => []) };
    raw.employeeProfile = { findUnique: vi.fn(async () => null), upsert: vi.fn(async () => ({})) };
    // Plan 6 D20: the retention cases the reactivation guard reads (none erased unless a test says so).
    erasedUserIds = new Set<string>();
    raw.hrRetentionCase = {
      findFirst: vi.fn(async (args: { where: { subjectUserId: string; lastErasedAt: unknown } }) => {
        expect(args.where.lastErasedAt).toEqual({ not: null });
        return erasedUserIds.has(args.where.subjectUserId) ? { id: `case-${args.where.subjectUserId}` } : null;
      })
    };
    // The commit, as an event: revocation must come after it.
    const transaction = raw.$transaction;
    raw.$transaction = vi.fn(async (arg: unknown, ...rest: unknown[]) => {
      const out = await transaction(arg, ...rest);
      spy.events.push("commit");
      return out;
    });
  });

  it("the bulk DEACTIVATE, the bulk DELETE and the single DELETE call it", async () => {
    const deactivated = await app().post("/api/users/bulk-action").send({ action: "DEACTIVATE", userIds: ["asha"] });
    expect(deactivated.status).toBe(200);
    expect(deactivated.body.applied).toBe(1);
    expect(fake.byId("asha")!.status).toBe("INACTIVE");
    expect(spy.events).toEqual(["commit", "revoke:asha:bulk"]);

    spy.events = [];
    const deleted = await app().post("/api/users/bulk-action").send({ action: "DELETE", userIds: ["bo"] });
    expect(deleted.body.applied).toBe(1);
    expect(spy.events).toEqual(["commit", "revoke:bo:delete"]);

    spy.events = [];
    expect((await app().delete("/api/users/asha")).status).toBe(204);
    expect(spy.events).toEqual(["commit", "revoke:asha:delete"]);

    // A force-logout or a password reset ends sessions only: no feed, delegation or reset-link changes.
    revokeSpy.mockClear();
    fake.users.push(fakeUser({ id: "kiran", email: "kiran@x.io" }));
    await app().post("/api/users/bulk-action").send({ action: "FORCE_LOGOUT", userIds: ["kiran"] });
    await app().post("/api/users/bulk-action").send({ action: "RESET_PASSWORD", userIds: ["kiran"] });
    expect(revokeSpy).not.toHaveBeenCalled();
    expect(fake.raw.session.updateMany).toHaveBeenCalledWith({ where: { userId: "kiran", revokedAt: null }, data: { revokedAt: expect.any(Date) } });
  });

  it("a PATCH setting status INACTIVE now revokes access after its commit; a PATCH that keeps ACTIVE does not (D8 behaviour change)", async () => {
    const res = await app().patch("/api/users/asha").send({ status: "INACTIVE" });
    expect(res.status).toBe(200);
    expect(fake.byId("asha")!.status).toBe("INACTIVE");
    expect(spy.events).toEqual(["commit", "revoke:asha:admin"]);

    spy.events = [];
    expect((await app().patch("/api/users/bo").send({ designation: "Engineer" })).status).toBe(200);
    expect((await app().patch("/api/users/bo").send({ status: "ACTIVE" })).status).toBe(200);
    expect(spy.events).toEqual(["commit", "commit"]);
    expect(revokeSpy).toHaveBeenCalledTimes(1);

    // Review NIT: any status that is not ACTIVE revokes (PENDING_VERIFICATION too).
    revokeSpy.mockClear();
    spy.events = [];
    expect((await app().patch("/api/users/bo").send({ status: "PENDING_VERIFICATION" })).status).toBe(200);
    expect(spy.events).toEqual(["commit", "revoke:bo:admin"]);

    // A refused PATCH (the last super admin) revokes nothing.
    revokeSpy.mockClear();
    actor.id = "someone-else";
    expect((await app().patch("/api/users/founder").send({ status: "INACTIVE" })).status).not.toBe(200);
    expect(revokeSpy).not.toHaveBeenCalled();
  });
  it("a reactivation (PATCH or bulk ACTIVATE) revokes the old credentials BEFORE its write (review SF1)", async () => {
    fake.byId("asha")!.status = "INACTIVE";
    fake.byId("bo")!.status = "INACTIVE";
    expect((await app().patch("/api/users/asha").send({ status: "ACTIVE" })).status).toBe(200);
    expect(fake.byId("asha")!.status).toBe("ACTIVE");
    expect(spy.events).toEqual(["revoke:asha:admin", "commit"]);

    spy.events = [];
    const activated = await app().post("/api/users/bulk-action").send({ action: "ACTIVATE", userIds: ["bo"] });
    expect(activated.body.applied).toBe(1);
    expect(fake.byId("bo")!.status).toBe("ACTIVE");
    expect(spy.events).toEqual(["revoke:bo:bulk", "commit"]);

    // An edit of someone already ACTIVE that re-sends ACTIVE is no reactivation.
    spy.events = [];
    expect((await app().patch("/api/users/asha").send({ status: "ACTIVE", designation: "Engineer" })).status).toBe(200);
    expect(spy.events).toEqual(["commit"]);
  });

  it("plan 6 D20: an erased former employee is never reactivated: PATCH is 409 HR_PERSON_ERASED, bulk ACTIVATE skips them, nothing is written", async () => {
    fake.byId("asha")!.status = "INACTIVE";
    fake.byId("bo")!.status = "INACTIVE";
    erasedUserIds = new Set(["asha", "bo"]);
    const patched = await app().patch("/api/users/asha").send({ status: "ACTIVE" });
    expect(patched.status).toBe(409);
    expect(patched.body.code).toBe("HR_PERSON_ERASED");
    expect(patched.body.message).toBe("This person's HR data was erased under the retention policy, so the account can't be reactivated.");
    expect(fake.byId("asha")!.status).toBe("INACTIVE");
    const activated = await app().post("/api/users/bulk-action").send({ action: "ACTIVATE", userIds: ["bo"] });
    expect(activated.body.applied).toBe(0);
    expect(JSON.stringify(activated.body.skipped)).toContain("erased under the retention policy");
    expect(fake.byId("bo")!.status).toBe("INACTIVE");
    // Any other edit of an erased person still saves: only a reactivation is refused.
    const edited = await app().patch("/api/users/asha").send({ designation: "Engineer" });
    expect(edited.status).toBe(200);
    expect(fake.byId("asha")!.status).toBe("INACTIVE");
  });
});
