/**
 * The createUser extraction (HRMS plan 4b, D6/D7; spec C6): services/user-create.service.ts.
 *
 * Two halves:
 *  - "POST /users (characterisation)" pins what the route answered BEFORE the extraction (status, exact message,
 *    response keys, the welcome mail, the audit rows, the order the checks run in) and must keep answering after it.
 *    It was written and run green against the old controller first.
 *  - the service itself: prepare (every check, no write), insertUserTx (the writes, in the caller's transaction),
 *    finishUserCreate (after the commit, never throws) and the set-password-link credential with the user.invite mail.
 *
 * Masked data only ("Asha Test", example.com). Prisma is an in-memory fake that records the ORDER of its calls and
 * whether each write happened inside $transaction.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import request from "supertest";
import type { PrismaClient } from "@prisma/client";
import { runInTenant } from "../helpers/tenant-context.js";

let actor: { id: string; role: string } = { id: "actor-sa", role: "SUPER_ADMIN" };

vi.mock("../../src/services/sign-in-people.js", async (real) => ({ ...(await real<object>()), ...(await import("../helpers/sign-in-people.js")).noSignInRecord }));
vi.mock("../../src/middleware/auth.js", async () => {
  const actual = await vi.importActual<typeof import("../../src/middleware/auth.js")>("../../src/middleware/auth.js");
  return {
    ...actual,
    requireAuth: (req: express.Request, _res: express.Response, next: express.NextFunction) => {
      req.user = { ...actor, name: "Actor", email: "actor@example.com", permissions: ["users:manage"] } as never;
      next();
    },
    requirePermission: () => (_req: express.Request, _res: express.Response, next: express.NextFunction) => next()
  };
});

/** Every operation, in order: "user.create@tx" when it ran inside $transaction. */
const log: string[] = [];
let inTx = false;
const at = (name: string) => log.push(inTx ? `${name}@tx` : name);

const audit = vi.fn(async (_actorId: unknown, action: string) => {
  at(`audit:${action}`);
});
const auditTx = vi.fn(async (_tx: unknown, _actorId: unknown, action: string) => {
  at(`audit:${action}`);
});
vi.mock("../../src/services/audit.service.js", () => ({ audit, auditTx }));
vi.mock("../../src/services/face.service.js", () => ({
  findCoveredUnenrolledUserIds: vi.fn().mockResolvedValue([]),
  notifyEnrollmentRequired: vi.fn().mockResolvedValue(0)
}));
const dispatchTransactional = vi.fn();
vi.mock("../../src/services/notify.service.js", () => ({ dispatchTransactional }));
vi.mock("../../src/services/maintenance.service.js", () => ({ getOnlineSeenByUser: vi.fn().mockResolvedValue(new Map()) }));
let seatLimit = 100;
let hrmsCore = true;
vi.mock("../../src/services/plan-limits.service.js", () => ({
  getEffectiveSeatLimit: vi.fn(async () => seatLimit),
  isPlanningCapabilityAllowed: vi.fn(async (_org: string, key: string) => key === "hrmsCoreEnabled" && hrmsCore)
}));
const syncSubscriptionSeats = vi.fn(async () => {
  at("seats.sync");
});
vi.mock("../../src/services/billing-sync.service.js", () => ({ syncSubscriptionSeats }));
const rememberWorkspaceMembership = vi.fn(async () => {
  at("membership");
});
vi.mock("../../src/services/workspace-directory.service.js", () => ({
  rememberWorkspaceMembership,
  forgetWorkspaceMembership: vi.fn(async () => undefined),
  tenantBaseUrl: () => "https://acme.timesphere.test"
}));
const LINK = "https://acme.timesphere.test/reset-password?token=t&welcome=1";
const issueSetPasswordLink = vi.fn(async () => LINK);
vi.mock("../../src/services/set-password-link.service.js", () => ({ issueSetPasswordLink }));
/** The workspace's sign-in policy (OrgAuthMethod); null is the default: passwords allowed. */
let authMethod: { passwordLoginEnabled: boolean; requireSsoOnly: boolean } | null = null;
vi.mock("../../src/config/control-prisma.js", () => ({
  controlPrisma: {
    organization: { findUnique: vi.fn(async () => ({ name: "Acme" })) },
    orgAuthMethod: { findUnique: vi.fn(async () => authMethod) },
    orgUserDirectory: { upsert: vi.fn(), deleteMany: vi.fn() }
  }
}));
// bcrypt at cost 12 is ~0.3 s a call; the hash FORMAT is pinned in user-create-password.test.ts.
const hashPassword = vi.fn(async (plain: string) => `$2b$04$fake.${plain.length}`);
vi.mock("../../src/utils/security.js", async () => {
  const actual = await vi.importActual<typeof import("../../src/utils/security.js")>("../../src/utils/security.js");
  return { ...actual, hashPassword };
});

const { userRouter } = await import("../../src/controllers/user.controller.js");
const { errorHandler } = await import("../../src/middleware/error.js");

/* ------------------------------------------------------------------ *
 * The fake tenant database
 * ------------------------------------------------------------------ */

const ACTIVE = { status: "ACTIVE", deletedAt: null };
let existingByEmail: Map<string, { deletedAt: Date | null }>;
let takenCodes: Set<string>;
let people: Array<{ id: string; email: string; managerId: string | null; status: string; deletedAt: Date | null }>;
let sites: Set<string>;
let activeSeats = 3;
let createError: unknown = null;
let client: PrismaClient & { $transaction: ReturnType<typeof vi.fn> };

function freshClient() {
  const c = {
    user: {
      findUnique: vi.fn(async ({ where }: { where: { email: string } }) => {
        at("user.findUnique:email");
        return existingByEmail.get(where.email) ?? null;
      }),
      findFirst: vi.fn(async ({ where }: { where: { employeeCode: string } }) => {
        at("user.findFirst:employeeCode");
        return takenCodes.has(where.employeeCode) ? { id: "holder" } : null;
      }),
      findMany: vi.fn(async () => {
        at("user.findMany:reporting");
        return people;
      }),
      count: vi.fn(async () => {
        at("user.count:seats");
        return activeSeats;
      }),
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        at("user.create");
        if (createError) throw createError;
        return { id: "new-1", createdAt: new Date("2026-12-15T00:00:00Z"), mfaSecret: "SECRET", ...data };
      })
    },
    role: {
      findUniqueOrThrow: vi.fn(async ({ where }: { where: { name: string } }) => {
        at("role.findUniqueOrThrow");
        return { id: `role-${where.name}`, name: where.name };
      }),
      findMany: vi.fn(async ({ where }: { where: { name: { in: string[] } } }) => where.name.in.map((name) => ({ id: `role-${name}` })))
    },
    userRole: {
      deleteMany: vi.fn(async () => {
        at("userRole.deleteMany");
        return { count: 0 };
      }),
      createMany: vi.fn(async ({ data }: { data: unknown[] }) => {
        at("userRole.createMany");
        return { count: data.length };
      })
    },
    attendanceSite: {
      findUnique: vi.fn(async ({ where }: { where: { id: string } }) => {
        at("attendanceSite.findUnique");
        return sites.has(where.id) ? { id: where.id } : null;
      })
    },
    $transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => {
      inTx = true;
      try {
        return await fn(c);
      } finally {
        inTx = false;
      }
    })
  };
  return c as unknown as PrismaClient & { $transaction: ReturnType<typeof vi.fn> };
}

function app() {
  const server = express();
  server.use(express.json());
  server.use((req, res, next) => runInTenant(client, async () => next(), "org-1").catch(next));
  server.use("/api/users", userRouter);
  server.use(errorHandler);
  return request(server);
}

const BODY = { name: "Asha Test", email: "asha.test@example.com", role: "EMPLOYEE" };
const post = (body: Record<string, unknown> = {}) => app().post("/api/users").send({ ...BODY, ...body });
const createdData = () => vi.mocked(client.user.create).mock.calls[0][0].data as Record<string, unknown>;
const auditActions = () => log.filter((entry) => entry.startsWith("audit:")).map((entry) => entry.replace(/@tx$/, ""));
const wroteNothing = () => {
  expect(client.user.create).not.toHaveBeenCalled();
  expect(client.userRole.createMany).not.toHaveBeenCalled();
  expect(audit).not.toHaveBeenCalled();
  expect(auditTx).not.toHaveBeenCalled();
  expect(dispatchTransactional).not.toHaveBeenCalled();
};

beforeEach(() => {
  vi.clearAllMocks();
  log.length = 0;
  inTx = false;
  actor = { id: "actor-sa", role: "SUPER_ADMIN" };
  seatLimit = 100;
  activeSeats = 3;
  hrmsCore = true;
  authMethod = null;
  createError = null;
  existingByEmail = new Map();
  takenCodes = new Set();
  sites = new Set(["site-1"]);
  people = [
    { id: "mgr-1", email: "ravi.test@example.com", managerId: null, ...ACTIVE },
    { id: "mgr-off", email: "off@example.com", managerId: null, status: "INACTIVE", deletedAt: null }
  ];
  dispatchTransactional.mockResolvedValue({ ok: true, status: "SENT", emailLogId: "log-1" });
  client = freshClient();
});

/* ================================================================== *
 * POST /users (characterisation)
 * ================================================================== */

describe("POST /users (characterisation)", () => {
  it("creates the account: 201, no secrets, a generated password once, and the welcome mail result", async () => {
    const res = await post();
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ id: "new-1", name: "Asha Test", email: "asha.test@example.com", status: "ACTIVE", roleId: "role-EMPLOYEE" });
    expect(res.body.passwordHash).toBeUndefined();
    expect(res.body.mfaSecret).toBeUndefined();
    expect(typeof res.body.generatedPassword).toBe("string");
    expect(res.body.generatedPassword.length).toBeGreaterThanOrEqual(12);
    expect(res.body.welcomeEmail).toEqual({ sent: true, status: "SENT", errorMessage: null, emailLogId: "log-1" });
  });

  it("writes exactly the account row it always wrote, and ignores keys the route does not take (joinDate, siteId, employmentType)", async () => {
    await post({ managerId: "4f1e1b8e-0000-4000-8000-000000000001", designation: "Analyst", department: "Finance", joinDate: "2026-12-01", siteId: "site-1", employmentType: "INTERN", mustChangePassword: false, status: "INACTIVE" }).expect(422);
    // ^ an unknown manager uuid: refused before any write. Now the same with a real manager.
    people.push({ id: "4f1e1b8e-0000-4000-8000-000000000001", email: "m2@example.com", managerId: null, ...ACTIVE });
    await post({ managerId: "4f1e1b8e-0000-4000-8000-000000000001", designation: "Analyst", department: "Finance", joinDate: "2026-12-01", siteId: "site-1", employmentType: "INTERN", mustChangePassword: false, status: "INACTIVE", faceVerificationRequired: true, githubUsername: "asha-t" }).expect(201);
    const data = createdData();
    expect(data).toEqual({
      name: "Asha Test",
      email: "asha.test@example.com",
      roleId: "role-EMPLOYEE",
      status: "ACTIVE",
      passwordHash: expect.stringMatching(/^\$2b\$04\$fake\./),
      mustChangePassword: true,
      managerId: "4f1e1b8e-0000-4000-8000-000000000001",
      designation: "Analyst",
      faceVerificationRequired: true,
      githubUsername: "asha-t",
      department: "Finance",
      notificationPreference: { create: {} }
    });
  });

  it("an admin-typed password is used, checked by the policy, and not returned", async () => {
    const res = await post({ password: "Chosen#Pass99x" });
    expect(res.status).toBe(201);
    expect(res.body.generatedPassword).toBeNull();
    expect(hashPassword).toHaveBeenCalledWith("Chosen#Pass99x");
    const weak = await post({ password: "password" });
    expect(weak.status).toBe(422);
  });

  it("gives the account its held roles: `roles` when a super admin sends them, else exactly `role`", async () => {
    await post().expect(201);
    expect(vi.mocked(client.userRole.createMany).mock.calls[0][0]).toEqual({ data: [{ userId: "new-1", roleId: "role-EMPLOYEE" }] });
    client = freshClient();
    await post({ role: "MANAGER", roles: ["MANAGER", "EMPLOYEE"] }).expect(201);
    expect(vi.mocked(client.userRole.createMany).mock.calls[0][0]).toEqual({
      data: [
        { userId: "new-1", roleId: "role-MANAGER" },
        { userId: "new-1", roleId: "role-EMPLOYEE" }
      ]
    });
  });

  it("mails the welcome template to the new address, not marked sensitive, and audits user.created then user.welcome_sent", async () => {
    await post().expect(201);
    expect(dispatchTransactional).toHaveBeenCalledTimes(1);
    const args = dispatchTransactional.mock.calls[0][0];
    expect(args).toMatchObject({ to: "asha.test@example.com", templateKey: "welcome", vars: { name: "Asha Test", appUrl: "https://acme.timesphere.test" } });
    expect(args.fallback.subject).toBe("Welcome to TimeSphere");
    expect(args.sensitive).toBeUndefined();
    expect(auditActions()).toEqual(["audit:user.created", "audit:user.welcome_sent"]);
    expect(issueSetPasswordLink).not.toHaveBeenCalled();
  });

  it("after the write: the seat sync, then the workspace membership, then the mail", async () => {
    await post().expect(201);
    const after = log.filter((e) => ["seats.sync", "membership"].includes(e) || e.startsWith("audit:user.welcome"));
    expect(after).toEqual(["seats.sync", "membership", "audit:user.welcome_sent"]);
    expect(rememberWorkspaceMembership).toHaveBeenCalledWith("org-1", "asha.test@example.com");
  });

  it("a failed welcome mail still creates the account (201) and audits user.welcome_failed with the reason", async () => {
    dispatchTransactional.mockResolvedValue({ ok: false, status: "FAILED", errorMessage: "smtp down" });
    const res = await post();
    expect(res.status).toBe(201);
    expect(res.body.welcomeEmail).toEqual({ sent: false, status: "FAILED", errorMessage: "smtp down", emailLogId: null });
    expect(auditActions()).toEqual(["audit:user.created", "audit:user.welcome_failed"]);
    const failed = [...audit.mock.calls, ...auditTx.mock.calls.map((c) => c.slice(1))].find((c) => c[1] === "user.welcome_failed");
    expect(failed?.[4]).toEqual({ error: "smtp down" });
  });

  describe("the refusals keep their status and their exact text", () => {
    it("`roles` from a non-super-admin is 403; `roles` without `role` in it is 422", async () => {
      actor = { id: "actor-admin", role: "ADMIN" };
      const notSa = await post({ roles: ["EMPLOYEE"] });
      expect(notSa.status).toBe(403);
      expect(notSa.body.message).toBe("Only a super admin can grant more than one role.");
      actor = { id: "actor-sa", role: "SUPER_ADMIN" };
      const shape = await post({ role: "EMPLOYEE", roles: ["MANAGER"] });
      expect(shape.status).toBe(422);
      expect(shape.body.message).toBe("The active role must be one of the granted roles.");
      wroteNothing();
    });

    it("an ADMIN cannot create a super admin, an HR or an HR admin; HR roles need the plan's HRMS core", async () => {
      actor = { id: "actor-admin", role: "ADMIN" };
      expect((await post({ role: "SUPER_ADMIN" })).body).toMatchObject({ message: "Only a super admin can grant super admin." });
      expect((await post({ role: "HR" })).body).toMatchObject({ message: "Only a super admin or an HR admin can grant HR." });
      expect((await post({ role: "HR_ADMIN" })).status).toBe(403);
      actor = { id: "actor-sa", role: "SUPER_ADMIN" };
      hrmsCore = false;
      const noPlan = await post({ role: "HR" });
      expect(noPlan.status).toBe(403);
      expect(noPlan.body.message).toBe("HR roles need HRMS core, which is not included in this workspace's plan.");
      wroteNothing();
    });

    it("a full plan is 402 with the create route's own wording", async () => {
      seatLimit = 3;
      const res = await post();
      expect(res.status).toBe(402);
      expect(res.body.message).toBe("Seat limit reached (3 seats on the current plan). Contact your platform administrator to add more seats.");
      wroteNothing();
    });

    it("a taken email is 409; a deleted account's email is 409 with its own text", async () => {
      existingByEmail.set("asha.test@example.com", { deletedAt: null });
      const taken = await post();
      expect(taken.status).toBe(409);
      expect(taken.body.message).toBe("A user with this email already exists.");
      existingByEmail.set("asha.test@example.com", { deletedAt: new Date() });
      const deleted = await post();
      expect(deleted.status).toBe(409);
      expect(deleted.body.message).toBe("This email belongs to a deleted account (kept for audit history), so it can't be reused.");
      wroteNothing();
    });

    it("an unknown or inactive manager is 422 with the reporting-line text", async () => {
      const unknown = await post({ managerId: "4f1e1b8e-0000-4000-8000-0000000000ff" });
      expect(unknown.status).toBe(422);
      expect(unknown.body.message).toBe("Manager not found");
      people.push({ id: "4f1e1b8e-0000-4000-8000-0000000000aa", email: "x@example.com", managerId: null, status: "INACTIVE", deletedAt: null });
      const inactive = await post({ managerId: "4f1e1b8e-0000-4000-8000-0000000000aa" });
      expect(inactive.status).toBe(422);
      expect(inactive.body.message).toBe("That manager's account is not active — choose someone who is.");
      wroteNothing();
    });

    it("a taken employee ID is 409 quoting it (the admin typed it); a bad phone is 422 with the CSV's text", async () => {
      takenCodes.add("E-100");
      const taken = await post({ employeeCode: "E-100" });
      expect(taken.status).toBe(409);
      expect(taken.body.message).toBe('Employee ID "E-100" is already used by someone else.');
      const phone = await post({ phoneNumber: "call me maybe" });
      expect(phone.status).toBe(422);
      wroteNothing();
    });

    it("a unique clash at the insert (a race past the lookup) is the same employee-ID 409, never a 500", async () => {
      createError = Object.assign(new Error("Unique constraint failed"), { code: "P2002" });
      const res = await post({ employeeCode: "E-200" });
      expect(res.status).toBe(409);
      expect(res.body.message).toBe('Employee ID "E-200" is already used by someone else.');
      expect(dispatchTransactional).not.toHaveBeenCalled();
    });
  });

  describe("the checks run in POST /users' order", () => {
    it("the password policy before the seat; the seat before the email; the email before the manager; the manager before the employee ID", async () => {
      seatLimit = 3;
      expect((await post({ password: "password" })).status).toBe(422);
      expect((await post()).status).toBe(402);
      seatLimit = 100;
      existingByEmail.set("asha.test@example.com", { deletedAt: null });
      expect((await post({ managerId: "4f1e1b8e-0000-4000-8000-0000000000ff" })).status).toBe(409);
      existingByEmail.clear();
      takenCodes.add("E-1");
      const managerFirst = await post({ managerId: "4f1e1b8e-0000-4000-8000-0000000000ff", employeeCode: "E-1" });
      expect(managerFirst.status).toBe(422);
      expect(managerFirst.body.message).toBe("Manager not found");
    });

    it("the grant check runs before the seat count is read", async () => {
      actor = { id: "actor-admin", role: "ADMIN" };
      seatLimit = 3;
      expect((await post({ role: "SUPER_ADMIN" })).status).toBe(403);
      expect(client.user.count).not.toHaveBeenCalled();
    });
  });
});

/* ================================================================== *
 * The service (plan 4b D6, D7)
 * ================================================================== */

const { prepareUserCreate, insertUserTx, finishUserCreate, createUser, ANY_ROLE } = await import("../../src/services/user-create.service.js");

const SA = { id: "actor-sa", role: "SUPER_ADMIN" };
const INPUT = { name: "Asha Test", email: "asha.test@example.com", role: "EMPLOYEE" as const };
const inTenant = <T>(fn: () => Promise<T>) => runInTenant(client, fn, "org-1");
const temp = { credential: "temporary-password" as const, allowedRoles: ANY_ROLE };
const link = { credential: "set-password-link" as const, allowedRoles: ANY_ROLE };
const refusal = async (promise: Promise<unknown>) => {
  try {
    await promise;
  } catch (error) {
    return error as { statusCode: number; message: string; code?: string };
  }
  throw new Error("expected a refusal");
};
const p2002 = (meta: Record<string, unknown>) => Object.assign(new Error("Unique constraint failed"), { code: "P2002", meta });

describe("prepareUserCreate", () => {
  it("prepareUserCreate runs grant, password policy, seat, email, manager and profile-field checks in POST /users' order and writes nothing", async () => {
    const prepared = await inTenant(() =>
      prepareUserCreate(SA, { ...INPUT, managerId: "mgr-1", employeeCode: "E-7", department: "Finance", password: "Chosen#Pass99x" }, temp)
    );
    expect(log).toEqual(["user.count:seats", "user.findUnique:email", "role.findUniqueOrThrow", "user.findMany:reporting", "user.findFirst:employeeCode"]);
    expect(client.$transaction).not.toHaveBeenCalled();
    wroteNothing();
    expect(prepared.generatedPassword).toBeNull();
    expect(prepared.data).toMatchObject({ email: "asha.test@example.com", roleId: "role-EMPLOYEE", managerId: "mgr-1", employeeCode: "E-7", department: "Finance", mustChangePassword: true });

    // The policy refuses before the seat count is read; the grant refuses before the policy.
    log.length = 0;
    expect((await refusal(inTenant(() => prepareUserCreate(SA, { ...INPUT, password: "password" }, temp)))).statusCode).toBe(422);
    expect(log).toEqual([]);
    expect((await refusal(inTenant(() => prepareUserCreate({ id: "a", role: "ADMIN" }, { ...INPUT, role: "SUPER_ADMIN", password: "password" }, temp)))).statusCode).toBe(403);
  });

  it("allowedRoles ['EMPLOYEE'] refuses MANAGER, HR and a roles array with 403 USER_ROLE_NOT_ALLOWED", async () => {
    const only = { ...link, allowedRoles: ["EMPLOYEE"] as const };
    for (const input of [
      { ...INPUT, role: "MANAGER" as const },
      { ...INPUT, role: "HR" as const },
      { ...INPUT, roles: ["EMPLOYEE" as const, "MANAGER" as const] }
    ]) {
      const error = await refusal(inTenant(() => prepareUserCreate(SA, input, only)));
      expect(error).toMatchObject({ statusCode: 403, code: "USER_ROLE_NOT_ALLOWED", message: "This account can only be created as an Employee." });
    }
    expect(log).toEqual([]);
    await expect(inTenant(() => prepareUserCreate(SA, INPUT, only))).resolves.toBeTruthy();
  });

  it("an HR or HR_ADMIN actor limited to ['EMPLOYEE'] cannot create an ADMIN, a MANAGER or an HR account", async () => {
    const only = { ...link, allowedRoles: ["EMPLOYEE"] as const };
    for (const hrActor of [{ id: "hr-1", role: "HR" }, { id: "hra-1", role: "HR_ADMIN" }]) {
      for (const role of ["ADMIN", "MANAGER", "HR"] as const) {
        const error = await refusal(inTenant(() => prepareUserCreate(hrActor, { ...INPUT, role }, only)));
        expect(error).toMatchObject({ statusCode: 403, code: "USER_ROLE_NOT_ALLOWED" });
      }
      await expect(inTenant(() => prepareUserCreate(hrActor, INPUT, only))).resolves.toBeTruthy();
    }
  });

  it("the `roles` rules are the service's own: a non-super-admin's `roles` is 403, `roles` without `role` is 422, before any other check", async () => {
    const notSa = await refusal(inTenant(() => prepareUserCreate({ id: "a", role: "ADMIN" }, { ...INPUT, roles: ["EMPLOYEE"] }, temp)));
    expect(notSa).toMatchObject({ statusCode: 403, message: "Only a super admin can grant more than one role." });
    // Before allowedRoles too: an HR caller sending `roles` hears the roles rule, not the role list.
    const hr = await refusal(inTenant(() => prepareUserCreate({ id: "hr-1", role: "HR" }, { ...INPUT, roles: ["EMPLOYEE"] }, { ...link, allowedRoles: ["EMPLOYEE"] })));
    expect(hr).toMatchObject({ statusCode: 403, message: "Only a super admin can grant more than one role." });
    const shape = await refusal(inTenant(() => prepareUserCreate(SA, { ...INPUT, role: "EMPLOYEE", roles: ["MANAGER"] }, temp)));
    expect(shape).toMatchObject({ statusCode: 422, message: "The active role must be one of the granted roles." });
    expect(log).toEqual([]);
  });

  it("set-password-link refuses a typed password with 422 USER_PASSWORD_NOT_ALLOWED, without checking or hashing it", async () => {
    const error = await refusal(inTenant(() => prepareUserCreate(SA, { ...INPUT, password: "Chosen#Pass99x" }, link)));
    expect(error).toMatchObject({ statusCode: 422, code: "USER_PASSWORD_NOT_ALLOWED" });
    expect(error.message).not.toContain("Chosen");
    expect(hashPassword).not.toHaveBeenCalled();
    expect(log).toEqual([]);
  });

  it("the seat refusal is 402 with code USER_SEAT_LIMIT and the caller's message when given", async () => {
    seatLimit = 3;
    const own = await refusal(inTenant(() => prepareUserCreate(SA, INPUT, { ...temp, seatMessage: ({ limit }) => `Full at ${limit}.` })));
    expect(own).toMatchObject({ statusCode: 402, code: "USER_SEAT_LIMIT", message: "Full at 3." });
    const plain = await refusal(inTenant(() => prepareUserCreate(SA, INPUT, temp)));
    expect(plain).toMatchObject({ statusCode: 402, code: "USER_SEAT_LIMIT" });
    expect(plain.message).toMatch(/^Seat limit reached \(3 seats on the current plan, all in use\)/);
    const viaRoute = await post();
    expect(viaRoute.body.code).toBe("USER_SEAT_LIMIT");
  });

  it("a taken email is 409 USER_EMAIL_TAKEN; a deleted account's is USER_EMAIL_DELETED; a taken employee ID is USER_EMPLOYEE_CODE_TAKEN, with today's texts", async () => {
    existingByEmail.set("asha.test@example.com", { deletedAt: null });
    expect(await refusal(inTenant(() => prepareUserCreate(SA, INPUT, temp)))).toMatchObject({ statusCode: 409, code: "USER_EMAIL_TAKEN", message: "A user with this email already exists." });
    expect((await post()).body).toEqual({ message: "A user with this email already exists.", code: "USER_EMAIL_TAKEN" });
    existingByEmail.set("asha.test@example.com", { deletedAt: new Date() });
    expect(await refusal(inTenant(() => prepareUserCreate(SA, INPUT, temp)))).toMatchObject({
      statusCode: 409,
      code: "USER_EMAIL_DELETED",
      message: "This email belongs to a deleted account (kept for audit history), so it can't be reused."
    });
    existingByEmail.clear();
    takenCodes.add("E-1");
    expect(await refusal(inTenant(() => prepareUserCreate(SA, { ...INPUT, employeeCode: "E-1" }, temp)))).toMatchObject({
      statusCode: 409,
      code: "USER_EMPLOYEE_CODE_TAKEN",
      message: 'Employee ID "E-1" is already used by someone else.'
    });
  });

  it("joinDate, siteId and employmentType are written when given; an unknown site is 422 USER_SITE_INVALID", async () => {
    const prepared = await inTenant(() => prepareUserCreate(SA, { ...INPUT, joinDate: "2026-12-21", siteId: "site-1", employmentType: "FULL_TIME" }, link));
    expect(prepared.data).toMatchObject({ joinDate: new Date("2026-12-21T00:00:00Z"), siteId: "site-1", employmentType: "FULL_TIME" });
    expect(await refusal(inTenant(() => prepareUserCreate(SA, { ...INPUT, siteId: "gone" }, link)))).toMatchObject({
      statusCode: 422,
      code: "USER_SITE_INVALID",
      message: "Choose a site from the list."
    });
    expect(await refusal(inTenant(() => prepareUserCreate(SA, { ...INPUT, joinDate: "2026-02-30" }, link)))).toMatchObject({ statusCode: 422, code: "USER_JOIN_DATE_INVALID" });
    expect(await refusal(inTenant(() => prepareUserCreate(SA, { ...INPUT, employmentType: "SEASONAL" as never }, link)))).toMatchObject({
      statusCode: 422,
      code: "USER_EMPLOYMENT_TYPE_INVALID"
    });
    // Absent, they write nothing: the row is exactly POST /users' row.
    const plain = await inTenant(() => prepareUserCreate(SA, INPUT, temp));
    expect("siteId" in plain.data || "employmentType" in plain.data || "joinDate" in plain.data).toBe(false);
  });
});

describe("insertUserTx and the one transaction (the deliberate change)", () => {
  it("insertUserTx writes the user, its held roles and user.created in the caller's transaction; a P2002 on the employee-code index maps to USER_EMPLOYEE_CODE_TAKEN and on another index rethrows", async () => {
    const prepared = await inTenant(() => prepareUserCreate(SA, { ...INPUT, employeeCode: "E-9" }, temp));
    log.length = 0;
    const user = await inTenant(() => client.$transaction((tx: never) => insertUserTx(tx, prepared, { id: "actor-sa" })) as Promise<{ id: string }>);
    expect(user.id).toBe("new-1");
    expect(log).toEqual(["user.create@tx", "userRole.deleteMany@tx", "userRole.createMany@tx", "audit:user.created@tx"]);
    expect(auditTx).toHaveBeenCalledWith(expect.anything(), "actor-sa", "user.created", "User", "new-1");
    expect(vi.mocked(client.user.create).mock.calls[0][0].data).toMatchObject({ notificationPreference: { create: {} } });

    const insert = () => inTenant(() => client.$transaction((tx: never) => insertUserTx(tx, prepared, { id: "actor-sa" })));
    createError = p2002({ driverAdapterError: { cause: { constraint: { index: "User_employeeCode_key" } } } });
    expect(await refusal(insert())).toMatchObject({ statusCode: 409, code: "USER_EMPLOYEE_CODE_TAKEN" });
    createError = p2002({ target: ["email"] });
    expect(await refusal(insert())).toMatchObject({ statusCode: 409, code: "USER_EMAIL_TAKEN" });
    const other = p2002({ target: "User_scimExternalId_key" });
    createError = other;
    expect(await refusal(insert())).toBe(other);

    // No index named: POST /users keeps its old rule (the employee-code 409); strictIndex (conversion) rethrows it.
    const unnamed = p2002({});
    createError = unnamed;
    expect(await refusal(insert())).toMatchObject({ statusCode: 409, code: "USER_EMPLOYEE_CODE_TAKEN" });
    const strict = await refusal(inTenant(() => client.$transaction((tx: never) => insertUserTx(tx, prepared, { id: "actor-sa" }, { strictIndex: true }))));
    expect(strict).toBe(unnamed);
  });

  it("POST /users commits the user, its held roles and user.created together, and mails only after the commit", async () => {
    await post().expect(201);
    expect(client.$transaction).toHaveBeenCalledTimes(1);
    expect(log.filter((e) => e.endsWith("@tx"))).toEqual(["user.create@tx", "userRole.deleteMany@tx", "userRole.createMany@tx", "audit:user.created@tx"]);
    expect(log.filter((e) => ["seats.sync", "membership", "audit:user.welcome_sent"].includes(e))).toEqual(["seats.sync", "membership", "audit:user.welcome_sent"]);
  });

  it("a failed audit write fails the create inside the transaction: nothing after the commit runs", async () => {
    auditTx.mockRejectedValueOnce(new Error("audit table gone"));
    const res = await post();
    expect(res.status).toBe(500);
    expect(syncSubscriptionSeats).not.toHaveBeenCalled();
    expect(rememberWorkspaceMembership).not.toHaveBeenCalled();
    expect(dispatchTransactional).not.toHaveBeenCalled();
  });
});

describe("the set-password-link credential and the user.invite mail (D7)", () => {
  it("set-password-link: a random unseen hash, mustChangePassword false, no generatedPassword, a user.invite mail with a 72-hour link marked sensitive", async () => {
    const result = await inTenant(() => createUser(SA, INPUT, { ...link, allowedRoles: ["EMPLOYEE"] }));
    expect(result.generatedPassword).toBeNull();
    expect(hashPassword).toHaveBeenCalledTimes(1);
    expect(hashPassword.mock.calls[0][0]).toHaveLength(48);
    expect(createdData()).toMatchObject({ mustChangePassword: false, passwordHash: "$2b$04$fake.48" });
    expect(issueSetPasswordLink).toHaveBeenCalledWith(expect.objectContaining({ id: "new-1" }), 72 * 60 * 60 * 1000);
    expect(dispatchTransactional).toHaveBeenCalledTimes(1);
    const args = dispatchTransactional.mock.calls[0][0];
    expect(args).toMatchObject({
      to: "asha.test@example.com",
      templateKey: "user.invite",
      sensitive: true,
      vars: { name: "Asha Test", workspaceName: "Acme", actionUrl: LINK, actionLabel: "Choose your password" }
    });
    expect(args.fallback.subject).toBe("Your Acme account is ready");
    expect(args.fallback.html).toContain("your account is ready. Choose your password to get started.");
    expect(result.welcomeEmail).toEqual({ sent: true, status: "SENT", errorMessage: null, emailLogId: "log-1" });
    expect(auditActions()).toEqual(["audit:user.created", "audit:user.welcome_sent"]);
    expect(audit.mock.calls.find((c) => c[1] === "user.welcome_sent")?.[4]).toEqual({ template: "user.invite", status: "SENT" });
  });

  it("set-password-link in an SSO-only workspace: the login URL and 'Sign in with your company account', and no link issued", async () => {
    authMethod = { passwordLoginEnabled: true, requireSsoOnly: true };
    await inTenant(() => createUser(SA, INPUT, link));
    expect(issueSetPasswordLink).not.toHaveBeenCalled();
    expect(dispatchTransactional.mock.calls[0][0].vars).toMatchObject({ actionUrl: "https://acme.timesphere.test/login", actionLabel: "Sign in with your company account" });
    authMethod = { passwordLoginEnabled: false, requireSsoOnly: false };
    dispatchTransactional.mockClear();
    client = freshClient();
    await inTenant(() => createUser(SA, INPUT, link));
    expect(issueSetPasswordLink).not.toHaveBeenCalled();
    expect(dispatchTransactional.mock.calls[0][0].vars.actionUrl).toBe("https://acme.timesphere.test/login");
  });
});

describe("finishUserCreate", () => {
  const USER = { id: "new-1", name: "Asha Test", email: "asha.test@example.com" };

  it("finishUserCreate never throws: a failed seat sync, membership write or mail is reported and logged by user id and code, never by email", async () => {
    const logged: string[] = [];
    const capture = (...args: unknown[]) => logged.push(args.map(String).join(" "));
    const spies = [vi.spyOn(console, "error").mockImplementation(capture), vi.spyOn(console, "warn").mockImplementation(capture), vi.spyOn(console, "info").mockImplementation(capture)];
    try {
      syncSubscriptionSeats.mockRejectedValueOnce(Object.assign(new Error("stripe down for asha.test@example.com"), { code: "ESTRIPE" }));
      rememberWorkspaceMembership.mockRejectedValueOnce(new Error("control plane asha.test@example.com"));
      dispatchTransactional.mockRejectedValueOnce(Object.assign(new Error("550 asha.test@example.com unknown"), { code: "EENVELOPE" }));
      audit.mockRejectedValueOnce(new Error("audit down"));
      const prepared = await inTenant(() => prepareUserCreate(SA, INPUT, link));
      const result = await inTenant(() => finishUserCreate(prepared, USER, "actor-sa"));
      expect(result.welcomeEmail).toEqual({ sent: false, status: null, errorMessage: "The email could not be sent.", emailLogId: null });

      // A mail that comes back refused (not thrown) is reported with the fixed text too, never the SMTP reply.
      dispatchTransactional.mockResolvedValueOnce({ ok: false, status: "FAILED", errorMessage: "550 asha.test@example.com unknown" });
      const refused = await inTenant(() => finishUserCreate(prepared, USER, "actor-sa"));
      expect(refused.welcomeEmail).toEqual({ sent: false, status: "FAILED", errorMessage: "The email could not be sent.", emailLogId: null });
      const failedAudit = audit.mock.calls.filter((c) => c[1] === "user.welcome_failed").at(-1);
      expect(JSON.stringify(failedAudit)).not.toContain("asha.test");

      expect(logged.length).toBeGreaterThanOrEqual(4);
      expect(logged.join("\n")).not.toContain("asha.test@example.com");
      expect(logged.join("\n")).toContain("new-1");
      expect(logged.join("\n")).toContain("ESTRIPE");
      expect(logged.join("\n")).toContain("EENVELOPE");
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  });

  it("the invite log tells 'mail not attempted' (link or policy failed) from 'mail send failed', by user id and code only", async () => {
    const logged: string[] = [];
    const capture = (...args: unknown[]) => logged.push(args.map(String).join(" "));
    const spies = [vi.spyOn(console, "error").mockImplementation(capture), vi.spyOn(console, "warn").mockImplementation(capture)];
    try {
      const prepared = await inTenant(() => prepareUserCreate(SA, INPUT, link));
      issueSetPasswordLink.mockRejectedValueOnce(Object.assign(new Error("token store asha.test@example.com"), { code: "P1001" }));
      const notAttempted = await inTenant(() => finishUserCreate(prepared, USER, "actor-sa"));
      expect(dispatchTransactional).not.toHaveBeenCalled();
      expect(notAttempted.welcomeEmail).toEqual({ sent: false, status: "NOT_ATTEMPTED", errorMessage: "The email could not be sent.", emailLogId: null });
      expect(logged.at(-1)).toMatch(/^\[user\.invite\] mail NOT attempted for user new-1 .*: P1001$/);

      dispatchTransactional.mockRejectedValueOnce(Object.assign(new Error("550 asha.test@example.com"), { code: "EENVELOPE" }));
      await inTenant(() => finishUserCreate(prepared, USER, "actor-sa"));
      expect(logged.at(-1)).toBe("[user.invite] mail send FAILED for user new-1: EENVELOPE");
      expect(logged.join("\n")).not.toContain("asha.test@example.com");
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  });

  it("createUser for POST /users returns generatedPassword and the welcome mail result exactly as before", async () => {
    const result = await inTenant(() => createUser(SA, INPUT, temp));
    expect(typeof result.generatedPassword).toBe("string");
    expect(hashPassword).toHaveBeenCalledWith(result.generatedPassword);
    expect(result.user).toMatchObject({ id: "new-1", email: "asha.test@example.com", mustChangePassword: true });
    expect((result.user as Record<string, unknown>).passwordHash).toBeUndefined();
    expect(result.welcomeEmail).toEqual({ sent: true, status: "SENT", errorMessage: null, emailLogId: "log-1" });
    expect(dispatchTransactional.mock.calls[0][0].templateKey).toBe("welcome");
    expect(issueSetPasswordLink).not.toHaveBeenCalled();
  });
});
