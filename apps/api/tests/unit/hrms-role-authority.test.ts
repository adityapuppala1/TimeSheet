/**
 * Who may grant the HRMS roles, and who may act on the people who hold them (HRMS phase 1a, spec 3.1
 * and correction C2).
 *
 * THE RULES THIS PINS:
 *  - HR_ADMIN is granted by a SUPER_ADMIN only; HR by a SUPER_ADMIN or an HR_ADMIN. An ADMIN may grant
 *    neither: running the workspace and reading people's HR records are separate duties.
 *  - Nobody grants themselves HR or HR_ADMIN, not even a super admin.
 *  - Both roles need the plan's `hrmsCoreEnabled`; the entitlement is read only when a role is NEWLY
 *    granted, so the edit dialog echoing roles an account already holds still saves after a downgrade.
 *  - An ADMIN cannot reset the password of, edit, delete, force-logout or bulk-act on an HR holder:
 *    otherwise it resets an HR user's password, receives it in plaintext and reads HR data.
 *  - The CSV import applies the same rules per row, reading the entitlement once per file.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import request from "supertest";
import { runInTenant } from "../helpers/tenant-context.js";
import { createUserDirectoryFake, fakeUser } from "../helpers/fake-user-directory.js";

let actor: { id: string; role: string } = { id: "founder", role: "SUPER_ADMIN" };
let hrmsCore = true;
const capability = vi.fn(async (_org: string, key: string) => key === "hrmsCoreEnabled" && hrmsCore);

vi.mock("../../src/services/sign-in-people.js", async (real) => ({ ...(await real<object>()), ...(await import("../helpers/sign-in-people.js")).noSignInRecord }));
vi.mock("../../src/middleware/auth.js", async () => {
  const actual = await vi.importActual<typeof import("../../src/middleware/auth.js")>("../../src/middleware/auth.js");
  return {
    ...actual,
    requireAuth: (req: express.Request, _res: express.Response, next: express.NextFunction) => {
      req.user = { ...actor, name: "Actor", email: "actor@x.io", permissions: ["users:manage"] } as never;
      next();
    },
    requirePermission: () => (_req: express.Request, _res: express.Response, next: express.NextFunction) => next()
  };
});
vi.mock("../../src/services/audit.service.js", () => ({ audit: vi.fn().mockResolvedValue(undefined), auditTx: vi.fn().mockResolvedValue(undefined) }));
vi.mock("../../src/services/face.service.js", () => ({
  findCoveredUnenrolledUserIds: vi.fn().mockResolvedValue([]),
  notifyEnrollmentRequired: vi.fn().mockResolvedValue(0)
}));
vi.mock("../../src/services/notify.service.js", () => ({ dispatchTransactional: vi.fn().mockResolvedValue({ ok: true }) }));
vi.mock("../../src/services/maintenance.service.js", () => ({ getOnlineSeenByUser: vi.fn().mockResolvedValue(new Map()) }));
vi.mock("../../src/services/plan-limits.service.js", () => ({
  getEffectiveSeatLimit: vi.fn().mockResolvedValue(100),
  isPlanningCapabilityAllowed: (org: string, key: string) => capability(org, key)
}));
vi.mock("../../src/services/billing-sync.service.js", () => ({ syncSubscriptionSeats: vi.fn().mockResolvedValue(undefined) }));
vi.mock("../../src/services/workspace-directory.service.js", () => ({
  rememberWorkspaceMembership: vi.fn().mockResolvedValue(undefined),
  forgetWorkspaceMembership: vi.fn().mockResolvedValue(undefined),
  tenantBaseUrl: () => "https://acme.timesphere.test"
}));
const SET_PASSWORD_URL = "https://acme.timesphere.test/reset-password?token=t&welcome=1";
const issueSetPasswordLink = vi.fn(async () => SET_PASSWORD_URL);
vi.mock("../../src/services/set-password-link.service.js", () => ({ issueSetPasswordLink }));

const { userRouter } = await import("../../src/controllers/user.controller.js");
const { grantRefusal } = await import("../../src/services/user-authority.service.js");
const { errorHandler } = await import("../../src/middleware/error.js");
const { dispatchTransactional } = await import("../../src/services/notify.service.js");
const { audit } = await import("../../src/services/audit.service.js");

let fake: ReturnType<typeof createUserDirectoryFake>;

function app() {
  const server = express();
  server.use(express.json());
  server.use((req, res, next) => runInTenant(fake.client, async () => next(), "org-1").catch(next));
  server.use("/api/users", userRouter);
  server.use(errorHandler);
  return request(server);
}

const founder = fakeUser({ id: "founder", roleName: "SUPER_ADMIN", userRoleNames: [] });
const sa2 = fakeUser({ id: "sa2", roleName: "SUPER_ADMIN" });
const admin = fakeUser({ id: "actor-admin", roleName: "ADMIN" });
const emp = fakeUser({ id: "emp", roleName: "EMPLOYEE" });
const hrPerson = fakeUser({ id: "hrPerson", roleName: "HR", userRoleNames: ["EMPLOYEE", "HR"] });
const hrAdmin = fakeUser({ id: "hrAdmin", roleName: "HR_ADMIN" });

const asSuperAdmin = () => (actor = { id: "founder", role: "SUPER_ADMIN" });
const asAdmin = () => (actor = { id: "actor-admin", role: "ADMIN" });

beforeEach(() => {
  hrmsCore = true;
  capability.mockClear();
  issueSetPasswordLink.mockClear();
  vi.mocked(dispatchTransactional).mockClear();
  asSuperAdmin();
  fake = createUserDirectoryFake([founder, sa2, admin, emp, hrPerson, hrAdmin]);
});

describe("granting HR roles", () => {
  it("a SUPER_ADMIN may grant HR and HR_ADMIN to someone else when the plan includes HRMS core", async () => {
    const patched = await app().patch("/api/users/emp").send({ role: "HR" });
    expect(patched.status).toBe(200);
    expect(fake.byId("emp")!.roleName).toBe("HR");

    const created = await app().post("/api/users").send({ name: "New HR Admin", email: "hra@x.io", role: "HR_ADMIN" });
    expect(created.status).toBe(201);
    expect(fake.users.find((u) => u.email === "hra@x.io")!.roleName).toBe("HR_ADMIN");
  });

  it("an ADMIN may grant neither HR nor HR_ADMIN, on create or on edit", async () => {
    asAdmin();
    for (const role of ["HR", "HR_ADMIN"]) {
      const created = await app().post("/api/users").send({ name: "Would Be", email: `${role.toLowerCase()}@x.io`, role });
      expect(created.status).toBe(403);
      expect(created.body.message).toMatch(/super admin/i);
      const patched = await app().patch("/api/users/emp").send({ role });
      expect(patched.status).toBe(403);
      expect(patched.body.message).toMatch(/super admin/i);
    }
    expect(fake.raw.user.create).not.toHaveBeenCalled();
    expect(fake.raw.user.update).not.toHaveBeenCalled();
    expect(fake.byId("emp")!.roleName).toBe("EMPLOYEE");
  });

  it("an ADMIN cannot grant itself HR either", async () => {
    asAdmin();
    const res = await app().patch("/api/users/actor-admin").send({ role: "HR" });
    expect(res.status).toBe(403);
    expect(fake.byId("actor-admin")!.roleName).toBe("ADMIN");
  });

  it("a super admin gives themselves HR and HR_ADMIN: its own audit row with the new role names only, and no re-keying of their account", async () => {
    vi.mocked(audit).mockClear();
    actor = { id: "sa2", role: "SUPER_ADMIN" };
    const passwordBefore = fake.byId("sa2")!.passwordHash;
    const res = await app()
      .patch("/api/users/sa2")
      .send({ role: "SUPER_ADMIN", roles: ["SUPER_ADMIN", "HR", "HR_ADMIN"] });
    expect(res.status).toBe(200);
    expect(res.body.rekey).toBeUndefined();
    expect([...fake.byId("sa2")!.userRoleNames].sort()).toEqual(["HR", "HR_ADMIN", "SUPER_ADMIN"]);
    expect(fake.byId("sa2")!.passwordHash).toBe(passwordBefore);
    expect(issueSetPasswordLink).not.toHaveBeenCalled();
    const own = vi.mocked(audit).mock.calls.filter((call) => call[1] === "user.self_role_granted");
    expect(own).toEqual([["sa2", "user.self_role_granted", "User", "sa2", { roles: ["HR", "HR_ADMIN"] }]]);

    // Saving again grants nothing new, and an edit of somebody else is never a self-grant.
    await app().patch("/api/users/sa2").send({ role: "SUPER_ADMIN", roles: ["SUPER_ADMIN", "HR", "HR_ADMIN"] });
    await app().patch("/api/users/emp").send({ role: "HR" });
    expect(vi.mocked(audit).mock.calls.filter((call) => call[1] === "user.self_role_granted")).toHaveLength(1);
  });

  it("a super admin takes a role off their own account again, any but super admin, under its own audit action", async () => {
    vi.mocked(audit).mockClear();
    actor = { id: "sa2", role: "SUPER_ADMIN" };
    const save = (roles: string[], role = "SUPER_ADMIN") => app().patch("/api/users/sa2").send({ role, roles });
    const removed = () => vi.mocked(audit).mock.calls.filter((call) => call[1] === "user.self_role_removed");
    await save(["SUPER_ADMIN", "HR", "HR_ADMIN"]);
    expect(removed()).toEqual([]);
    expect((await save(["SUPER_ADMIN", "HR"])).status).toBe(200);
    expect([...fake.byId("sa2")!.userRoleNames].sort()).toEqual(["HR", "SUPER_ADMIN"]);
    expect(removed()).toEqual([["sa2", "user.self_role_removed", "User", "sa2", { roles: ["HR_ADMIN"] }]]);

    const lost = await save(["HR"], "HR");
    expect(lost.status).toBe(422);
    expect(lost.body.message).toBe("You can't remove the super admin role from your own account. Ask another super admin if it really should be done.");
    expect([...fake.byId("sa2")!.userRoleNames].sort()).toEqual(["HR", "SUPER_ADMIN"]);
  });

  it("the plan still counts when a super admin grants themselves, and a super admin acting as another role grants nothing", async () => {
    hrmsCore = false;
    actor = { id: "sa2", role: "SUPER_ADMIN" };
    const noPlan = await app().patch("/api/users/sa2").send({ role: "SUPER_ADMIN", roles: ["SUPER_ADMIN", "HR"] });
    expect(noPlan.status).toBe(403);
    expect(noPlan.body.message).toMatch(/plan/i);
    hrmsCore = true;
    actor = { id: "sa2", role: "ADMIN" };
    expect((await app().patch("/api/users/sa2").send({ role: "SUPER_ADMIN", roles: ["SUPER_ADMIN", "HR"] })).status).toBe(403);
    expect(grantRefusal({ id: "hrAdmin", role: "HR_ADMIN" }, ["HR"], { targetId: "hrAdmin", alreadyHeld: ["HR_ADMIN"], hrmsCoreEnabled: true })).toMatch(/yourself/);
  });

  it("both roles are refused while the plan lacks HRMS core, with a message that names the plan", async () => {
    hrmsCore = false;
    for (const role of ["HR", "HR_ADMIN"]) {
      const res = await app().patch("/api/users/emp").send({ role });
      expect(res.status).toBe(403);
      expect(res.body.message).toMatch(/plan/i);
    }
    const created = await app().post("/api/users").send({ name: "New HR", email: "newhr@x.io", role: "HR" });
    expect(created.status).toBe(403);
    expect(created.body.message).toMatch(/plan/i);
    expect(fake.raw.user.create).not.toHaveBeenCalled();
    expect(fake.byId("emp")!.roleName).toBe("EMPLOYEE");
  });

  it("an HR role in the `roles` array is a grant too, and is refused without HRMS core", async () => {
    hrmsCore = false;
    const res = await app()
      .patch("/api/users/emp")
      .send({ role: "EMPLOYEE", roles: ["EMPLOYEE", "HR"] });
    expect(res.status).toBe(403);
    expect(res.body.message).toMatch(/plan/i);
    expect(fake.byId("emp")!.userRoleNames).toEqual(["EMPLOYEE"]);
  });

  it("re-sending roles an account already holds is not a grant, even after a downgrade (Review Focus 1)", async () => {
    hrmsCore = false;
    const res = await app()
      .patch("/api/users/hrPerson")
      .send({ name: "Renamed", role: "HR", roles: ["EMPLOYEE", "HR"] });
    expect(res.status).toBe(200);
    expect(fake.byId("hrPerson")!.name).toBe("Renamed");
    expect(capability).not.toHaveBeenCalled();

    const single = await app().patch("/api/users/hrAdmin").send({ name: "Renamed Too", role: "HR_ADMIN" });
    expect(single.status).toBe(200);
    expect(fake.byId("hrAdmin")!.name).toBe("Renamed Too");
  });

  it("reads the entitlement only when an HR role is newly granted", async () => {
    const res = await app().patch("/api/users/emp").send({ role: "MANAGER" });
    expect(res.status).toBe(200);
    expect(capability).not.toHaveBeenCalled();
    const created = await app().post("/api/users").send({ name: "Plain Person", email: "plain@x.io", role: "EMPLOYEE" });
    expect(created.status).toBe(201);
    expect(capability).not.toHaveBeenCalled();
  });
});

describe("RECRUITER follows the HR rule (programme phase 3 D2)", () => {
  it("a SUPER_ADMIN or an HR_ADMIN grants it, an ADMIN does not, a super admin may take it on, and not without HRMS core", async () => {
    const grant = async (id = "emp") => (await app().patch(`/api/users/${id}`).send({ role: "RECRUITER" })).status;
    asAdmin();
    expect(await grant()).toBe(403);
    expect(await grant("actor-admin")).toBe(403);
    actor = { id: "sa2", role: "SUPER_ADMIN" };
    expect((await app().patch("/api/users/sa2").send({ role: "SUPER_ADMIN", roles: ["SUPER_ADMIN", "RECRUITER"] })).status).toBe(200);
    hrmsCore = false;
    expect(await grant()).toBe(403);
    expect(fake.byId("emp")!.roleName).toBe("EMPLOYEE");
    hrmsCore = true;
    expect(await grant()).toBe(200);
    expect(fake.byId("emp")!.roleName).toBe("RECRUITER");
    // Now a holder: an ADMIN can no longer change the account.
    asAdmin();
    expect((await app().patch("/api/users/emp").send({ name: "Renamed", role: "RECRUITER" })).status).toBe(403);
  });
});

describe("HR accounts are a super admin's to change (Review Focus 2)", () => {
  it("an ADMIN cannot reset an HR_ADMIN's or an HR holder's password, and no password comes back", async () => {
    asAdmin();
    for (const id of ["hrAdmin", "hrPerson"]) {
      const res = await app().post(`/api/users/${id}/reset-password`).send({});
      expect(res.status).toBe(403);
      expect(res.body.message).toMatch(/HR account/i);
      expect(res.body.generatedPassword).toBeUndefined();
    }
    expect(fake.raw.user.update).not.toHaveBeenCalled();
    expect(fake.raw.session.updateMany).not.toHaveBeenCalled();
  });

  it("an ADMIN cannot PATCH, DELETE or force-logout an HR holder", async () => {
    asAdmin();
    for (const id of ["hrPerson", "hrAdmin"]) {
      expect((await app().patch(`/api/users/${id}`).send({ name: "Changed" })).status).toBe(403);
      expect((await app().patch(`/api/users/${id}`).send({ email: "attacker@evil.example" })).status).toBe(403);
      expect((await app().patch(`/api/users/${id}`).send({ role: "EMPLOYEE" })).status).toBe(403);
      expect((await app().delete(`/api/users/${id}`)).status).toBe(403);
      expect((await app().post(`/api/users/${id}/force-logout`)).status).toBe(403);
    }
    expect(fake.raw.user.update).not.toHaveBeenCalled();
    expect(fake.raw.session.updateMany).not.toHaveBeenCalled();
    expect(fake.byId("hrPerson")!.roleName).toBe("HR");
  });

  it("an ADMIN cannot act on someone who holds HR through a UserRole grant while switched into EMPLOYEE", async () => {
    asAdmin();
    fake = createUserDirectoryFake([founder, admin, fakeUser({ id: "dormantHr", roleName: "EMPLOYEE", userRoleNames: ["EMPLOYEE", "HR"] })]);
    const res = await app().post("/api/users/dormantHr/reset-password").send({});
    expect(res.status).toBe(403);
    expect(res.body.generatedPassword).toBeUndefined();
  });

  it("bulk actions from an ADMIN skip HR and HR_ADMIN holders and name why", async () => {
    asAdmin();
    const res = await app()
      .post("/api/users/bulk-action")
      .send({ action: "RESET_PASSWORD", userIds: ["hrPerson", "hrAdmin", "emp"] });
    expect(res.status).toBe(200);
    expect(res.body.applied).toBe(1);
    expect(res.body.skipped).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: "hrPerson", reason: expect.stringMatching(/HR account/i) }),
        expect.objectContaining({ id: "hrAdmin", reason: expect.stringMatching(/HR account/i) })
      ])
    );
    expect(res.body.generatedPasswords.map((p: { id: string }) => p.id)).toEqual(["emp"]);

    const deactivate = await app().post("/api/users/bulk-action").send({ action: "DEACTIVATE", userIds: ["hrPerson", "hrAdmin"] });
    expect(deactivate.body.applied).toBe(0);
    expect(fake.byId("hrPerson")!.status).toBe("ACTIVE");
    expect(fake.byId("hrAdmin")!.status).toBe("ACTIVE");
  });

  it("a SUPER_ADMIN may still act on an HR_ADMIN", async () => {
    const reset = await app().post("/api/users/hrAdmin/reset-password").send({});
    expect(reset.status).toBe(200);
    expect(reset.body.generatedPassword).toEqual(expect.any(String));
    const patched = await app().patch("/api/users/hrAdmin").send({ name: "Renamed HR Admin" });
    expect(patched.status).toBe(200);
    const demoted = await app().patch("/api/users/hrPerson").send({ role: "EMPLOYEE", roles: ["EMPLOYEE"] });
    expect(demoted.status).toBe(200);
    expect(fake.byId("hrPerson")!.userRoleNames).toEqual(["EMPLOYEE"]);
  });
});

describe("a NEWLY granted HR role re-keys the account (separation of duties)", () => {
  const expectSecured = (id: string) => {
    expect(fake.raw.session.updateMany).toHaveBeenCalledWith({ where: { userId: id, revokedAt: null }, data: { revokedAt: expect.any(Date) } });
    expect(fake.byId(id)!.mustChangePassword).toBe(true);
    expect(issueSetPasswordLink).toHaveBeenCalledWith(expect.objectContaining({ id }), 72 * 60 * 60 * 1000);
    expect(dispatchTransactional).toHaveBeenCalledWith(
      expect.objectContaining({ to: `${id}@x.io`, sensitive: true, vars: expect.objectContaining({ resetUrl: SET_PASSWORD_URL }) })
    );
    // "hr."-prefixed, so the /api/audit filter hides it from callers without hr:view.
    expect(audit).toHaveBeenCalledWith(expect.any(String), "hr.grant_rekeyed", "User", id, expect.anything());
  };

  it("granting HR on edit ends every session, sets mustChangePassword and mails a set-password link", async () => {
    const res = await app().patch("/api/users/emp").send({ role: "HR" });
    expect(res.status).toBe(200);
    expect(fake.byId("emp")!.roleName).toBe("HR");
    expectSecured("emp");
  });

  it("granting HR replaces the stored password, so a password an admin already knew stops working", async () => {
    const before = fake.byId("emp")!.passwordHash;
    expect((await app().patch("/api/users/emp").send({ role: "HR" })).status).toBe(200);
    const after = fake.byId("emp")!.passwordHash;
    expect(after).toBeTruthy();
    expect(after).not.toBe(before);
  });

  it("granting HR_ADMIN through the `roles` array does the same", async () => {
    const res = await app()
      .patch("/api/users/emp")
      .send({ role: "EMPLOYEE", roles: ["EMPLOYEE", "HR_ADMIN"] });
    expect(res.status).toBe(200);
    expectSecured("emp");
  });

  it("says in the response whether the set-password link went out", async () => {
    const res = await app().patch("/api/users/emp").send({ role: "HR" });
    expect(res.status).toBe(200);
    expect(res.body.rekey).toEqual({ linkSent: true });
    // No new HR role, no re-key, nothing to report.
    const plain = await app().patch("/api/users/emp").send({ name: "Renamed" });
    expect(plain.status).toBe(200);
    expect(plain.body).not.toHaveProperty("rekey");
  });

  it("a re-key that fails after the grant committed still answers 200, with linkSent false, and is audited", async () => {
    issueSetPasswordLink.mockRejectedValueOnce(new Error("token table locked"));
    const res = await app().patch("/api/users/emp").send({ role: "HR" });
    expect(res.status).toBe(200);
    expect(res.body.rekey).toEqual({ linkSent: false });
    expect(fake.byId("emp")!.roleName).toBe("HR");
    expect(audit).toHaveBeenCalledWith(expect.any(String), "hr.grant_rekeyed", "User", "emp", expect.objectContaining({ linkSent: false }));
  });

  it("a refused send is linkSent false too", async () => {
    vi.mocked(dispatchTransactional).mockResolvedValueOnce({ ok: false, errorMessage: "SMTP down" } as never);
    const res = await app().patch("/api/users/emp").send({ role: "HR" });
    expect(res.status).toBe(200);
    expect(res.body.rekey).toEqual({ linkSent: false });
  });

  it("re-sending HR roles the account already holds, or granting a non-HR role, re-keys nothing", async () => {
    expect((await app().patch("/api/users/hrPerson").send({ name: "Renamed", role: "HR", roles: ["EMPLOYEE", "HR"] })).status).toBe(200);
    expect((await app().patch("/api/users/hrAdmin").send({ name: "Renamed Too", role: "HR_ADMIN" })).status).toBe(200);
    expect((await app().patch("/api/users/emp").send({ role: "MANAGER" })).status).toBe(200);
    expect(fake.raw.session.updateMany).not.toHaveBeenCalled();
    expect(issueSetPasswordLink).not.toHaveBeenCalled();
    expect(dispatchTransactional).not.toHaveBeenCalled();
    for (const id of ["hrPerson", "hrAdmin", "emp"]) {
      expect(fake.byId(id)!.mustChangePassword).toBeUndefined();
      expect(fake.byId(id)!.passwordHash).toBeUndefined();
    }
  });
});

describe("PATCH re-checks the target under a row lock (TOCTOU)", () => {
  it("locks the User row and refuses with 409 when the held roles changed after the guard read", async () => {
    asAdmin();
    // A super admin's grant of HR commits between this ADMIN's guard read and its write.
    fake.raw.$queryRaw.mockImplementationOnce(async () => {
      Object.assign(fake.byId("emp")!, { roleName: "HR", userRoleNames: ["HR"] });
      return [];
    });
    const res = await app().patch("/api/users/emp").send({ email: "attacker@evil.example" });
    expect(res.status).toBe(409);
    const [sql] = fake.raw.$queryRaw.mock.calls[0] as unknown as [TemplateStringsArray];
    expect(sql.join("?")).toMatch(/FOR UPDATE/);
    expect(fake.raw.user.update).not.toHaveBeenCalled();
    expect(fake.byId("emp")!.email).toBe("emp@x.io");
  });

  /** A super admin's grant of HR to `id` commits between the ADMIN's guard read and its write. */
  const grantHrDuringLock = (id: string) =>
    fake.raw.$queryRaw.mockImplementationOnce(async () => {
      Object.assign(fake.byId(id)!, { roleName: "HR", userRoleNames: ["HR"] });
      return [];
    });
  const lockedRowSql = () => (fake.raw.$queryRaw.mock.calls[0] as unknown as [TemplateStringsArray])[0].join("?");

  it("reset-password re-checks under the row lock: 409, no password back, the stored hash untouched", async () => {
    asAdmin();
    grantHrDuringLock("emp");
    const res = await app().post("/api/users/emp/reset-password").send({});
    expect(res.status).toBe(409);
    expect(res.body.generatedPassword).toBeUndefined();
    expect(lockedRowSql()).toMatch(/FOR UPDATE/);
    expect(fake.raw.user.update).not.toHaveBeenCalled();
    expect(fake.byId("emp")!.passwordHash).toBeUndefined();
    expect(fake.raw.session.updateMany).not.toHaveBeenCalled();
  });

  it("bulk RESET_PASSWORD skips, with a reason, a person who became HR mid-batch, and still resets the rest", async () => {
    asAdmin();
    fake = createUserDirectoryFake([founder, admin, emp, fakeUser({ id: "emp2" })]);
    grantHrDuringLock("emp");
    const res = await app().post("/api/users/bulk-action").send({ action: "RESET_PASSWORD", userIds: ["emp", "emp2"] });
    expect(res.status).toBe(200);
    expect(res.body.applied).toBe(1);
    expect(res.body.skipped).toEqual([expect.objectContaining({ id: "emp", reason: expect.stringMatching(/HR account/i) })]);
    expect(res.body.generatedPasswords.map((p: { id: string }) => p.id)).toEqual(["emp2"]);
    expect(lockedRowSql()).toMatch(/FOR UPDATE/);
    expect(fake.byId("emp")!.passwordHash).toBeUndefined();
    expect(fake.byId("emp2")!.passwordHash).toBeTruthy();
    expect(fake.raw.session.updateMany).not.toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ userId: "emp" }) }));
  });

  it("DELETE re-checks under the row lock: 409 and the account stays", async () => {
    asAdmin();
    grantHrDuringLock("emp");
    const res = await app().delete("/api/users/emp");
    expect(res.status).toBe(409);
    expect(lockedRowSql()).toMatch(/FOR UPDATE/);
    expect(fake.byId("emp")!.deletedAt).toBeNull();
  });

  it("bulk DEACTIVATE, ACTIVATE and DELETE skip a person who became HR mid-batch", async () => {
    asAdmin();
    for (const action of ["DEACTIVATE", "DELETE", "ACTIVATE"]) {
      fake = createUserDirectoryFake([founder, admin, fakeUser({ id: "emp", status: action === "ACTIVATE" ? "INACTIVE" : "ACTIVE" })]);
      grantHrDuringLock("emp");
      const res = await app().post("/api/users/bulk-action").send({ action, userIds: ["emp"] });
      expect(res.status).toBe(200);
      expect(res.body.applied).toBe(0);
      expect(res.body.skipped).toEqual([expect.objectContaining({ id: "emp", reason: expect.stringMatching(/HR account/i) })]);
      expect(fake.raw.user.update).not.toHaveBeenCalled();
    }
  });

  it("writes the user row and the held roles inside one transaction", async () => {
    const res = await app()
      .patch("/api/users/emp")
      .send({ role: "MANAGER", roles: ["MANAGER", "TEAM_LEAD"] });
    expect(res.status).toBe(200);
    expect(fake.raw.$transaction).toHaveBeenCalledTimes(1);
    expect(fake.byId("emp")!.userRoleNames.sort()).toEqual(["MANAGER", "TEAM_LEAD"]);
  });
});

describe("POST /users/:id/resend-welcome", () => {
  it("an ADMIN cannot resend the welcome email to an HR holder (parity with bulk)", async () => {
    asAdmin();
    for (const id of ["hrPerson", "hrAdmin"]) {
      const res = await app().post(`/api/users/${id}/resend-welcome`);
      expect(res.status).toBe(403);
      expect(res.body.message).toMatch(/HR account/i);
    }
    expect(dispatchTransactional).not.toHaveBeenCalled();
  });

  it("a SUPER_ADMIN still may, and an ADMIN still may for an employee", async () => {
    expect((await app().post("/api/users/hrPerson/resend-welcome")).status).toBe(200);
    asAdmin();
    expect((await app().post("/api/users/emp/resend-welcome")).status).toBe(200);
  });
});

describe("POST /users/bulk (CSV import)", () => {
  it("refuses an HR_ADMIN row and an 'HR admin' row from an ADMIN by name, and still creates the other rows", async () => {
    asAdmin();
    const res = await app()
      .post("/api/users/bulk")
      .send({
        rows: [
          { name: "Hra One", email: "hra1@x.io", role: "HR_ADMIN" },
          { name: "Hra Two", email: "hra2@x.io", role: "HR admin" },
          { name: "Hr Three", email: "hr3@x.io", role: "HR" },
          { name: "Plain Person", email: "plain@x.io", role: "EMPLOYEE" }
        ]
      });
    expect(res.status).toBe(201);
    const byEmail = (email: string) => res.body.results.find((r: { email: string }) => r.email === email);
    expect(byEmail("hra1@x.io")).toEqual(expect.objectContaining({ success: false, error: "Only a super admin can grant HR admin." }));
    expect(byEmail("hra2@x.io")).toEqual(expect.objectContaining({ success: false, error: "Only a super admin can grant HR admin." }));
    expect(byEmail("hr3@x.io")).toEqual(expect.objectContaining({ success: false, error: expect.stringMatching(/super admin/i) }));
    expect(byEmail("plain@x.io")).toEqual(expect.objectContaining({ success: true, action: "created" }));
    for (const email of ["hra1@x.io", "hra2@x.io", "hr3@x.io"]) expect(fake.users.find((u) => u.email === email)).toBeUndefined();
  });

  it("refuses HR rows when the plan lacks HRMS core, even from a super admin", async () => {
    hrmsCore = false;
    const res = await app()
      .post("/api/users/bulk")
      .send({
        rows: [
          { name: "Hr One", email: "hr1@x.io", role: "HR" },
          { name: "Plain Person", email: "plain@x.io", role: "EMPLOYEE" }
        ]
      });
    expect(res.status).toBe(201);
    expect(res.body.results[0]).toEqual(expect.objectContaining({ success: false, error: expect.stringMatching(/plan/i) }));
    expect(res.body.results[1]).toEqual(expect.objectContaining({ success: true }));
    expect(fake.users.find((u) => u.email === "hr1@x.io")).toBeUndefined();
  });

  it("a super admin's HR rows are created when the plan includes HRMS core", async () => {
    const res = await app()
      .post("/api/users/bulk")
      .send({ rows: [{ name: "Hr One", email: "hr1@x.io", role: "HR" }] });
    expect(res.status).toBe(201);
    expect(res.body.results[0]).toEqual(expect.objectContaining({ success: true, action: "created" }));
    expect(fake.users.find((u) => u.email === "hr1@x.io")!.userRoleNames).toEqual(["HR"]);
  });

  it("reads the entitlement once per file, not once per row", async () => {
    const res = await app()
      .post("/api/users/bulk")
      .send({
        rows: [
          { name: "Hr One", email: "hr1@x.io", role: "HR" },
          { name: "Hr Two", email: "hr2@x.io", role: "HR" },
          { name: "Hr Three", email: "hr3@x.io", role: "HR_ADMIN" }
        ]
      });
    expect(res.status).toBe(201);
    expect(capability).toHaveBeenCalledTimes(1);
  });

  it("does not read the entitlement for a file with no HR rows", async () => {
    const res = await app()
      .post("/api/users/bulk")
      .send({ rows: [{ name: "Plain Person", email: "plain@x.io", role: "EMPLOYEE" }] });
    expect(res.status).toBe(201);
    expect(capability).not.toHaveBeenCalled();
  });

  it("an ADMIN's update row for an existing HR holder is refused for that row only", async () => {
    asAdmin();
    const res = await app()
      .post("/api/users/bulk")
      .send({
        updateExisting: true,
        rows: [
          { name: "hrPerson", email: "hrPerson@x.io", role: "HR", designation: "Changed by admin" },
          { name: "emp", email: "emp@x.io", role: "EMPLOYEE", designation: "Engineer" }
        ]
      });
    expect(res.status).toBe(201);
    expect(res.body.results[0]).toEqual(expect.objectContaining({ success: false, error: expect.stringMatching(/HR account/i) }));
    expect(res.body.results[1]).toEqual(expect.objectContaining({ success: true, action: "updated" }));
    expect(fake.raw.user.update).not.toHaveBeenCalledWith(expect.objectContaining({ where: { id: "hrPerson" } }));
  });
});
