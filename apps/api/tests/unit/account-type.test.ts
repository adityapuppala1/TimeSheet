/**
 * The account tag (User.accountType): who may set it, on every route of User Management that can, what is refused, what is audited,
 * the filter, the CSV both ways, and what the edit dialog warns about.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import request from "supertest";
import { createUserDirectoryFake, fakeUser } from "../helpers/fake-user-directory.js";
import { runInTenant } from "../helpers/tenant-context.js";

let actor = { id: "boss", role: "SUPER_ADMIN" };
const audits: Array<{ action: string; id?: string; meta?: Record<string, unknown> }> = [];

vi.mock("../../src/services/sign-in-people.js", async (real) => ({ ...(await real<object>()), ...(await import("../helpers/sign-in-people.js")).noSignInRecord }));
vi.mock("../../src/middleware/auth.js", async () => ({
  ...(await vi.importActual<typeof import("../../src/middleware/auth.js")>("../../src/middleware/auth.js")),
  requireAuth: (req: express.Request, _res: express.Response, next: express.NextFunction) => {
    req.user = { ...actor, name: "Boss", email: "boss@x.io", permissions: ["users:manage"] } as never;
    next();
  },
  requirePermission: () => (_req: express.Request, _res: express.Response, next: express.NextFunction) => next()
}));
vi.mock("../../src/services/audit.service.js", () => ({
  audit: async (_actor: string, action: string, _entity: string, id?: string, meta?: Record<string, unknown>) => void audits.push({ action, id, meta }),
  auditTx: async () => undefined
}));
vi.mock("../../src/services/face.service.js", () => ({ findCoveredUnenrolledUserIds: async () => [], notifyEnrollmentRequired: async () => 0 }));
vi.mock("../../src/services/notify.service.js", () => ({ dispatchTransactional: async () => ({ ok: true }) }));
vi.mock("../../src/services/maintenance.service.js", () => ({ getOnlineSeenByUser: async () => new Map() }));
vi.mock("../../src/services/plan-limits.service.js", () => ({ getEffectiveSeatLimit: async () => 100, isPlanningCapabilityAllowed: async () => false, getPlanningEntitlements: async () => ({}) }));
vi.mock("../../src/services/billing-sync.service.js", () => ({ syncSubscriptionSeats: async () => undefined }));
vi.mock("../../src/services/workspace-directory.service.js", () => ({ rememberWorkspaceMembership: async () => undefined, forgetWorkspaceMembership: async () => undefined, tenantBaseUrl: () => "https://t" }));

const { userRouter } = await import("../../src/controllers/user.controller.js");
const { errorHandler } = await import("../../src/middleware/error.js");
const csv = await import("../../src/services/user-csv.service.js");

const day = (key: string) => new Date(`${key}T00:00:00.000Z`);
const snapshotOf = (userId: string) => JSON.stringify({ report: { rows: [{ userId, name: userId }] } });
let fake: ReturnType<typeof createUserDirectoryFake>;
function app() {
  const server = express();
  server.use(express.json());
  server.use((req, res, next) => runInTenant(fake.client, async () => next(), "org-1").catch(next));
  server.use("/users", userRouter);
  server.use(errorHandler);
  return request(server);
}

beforeEach(() => {
  actor = { id: "boss", role: "SUPER_ADMIN" };
  audits.length = 0;
  fake = createUserDirectoryFake([
    fakeUser({ id: "boss", roleName: "SUPER_ADMIN" }),
    fakeUser({ id: "ada", roleName: "ADMIN" }),
    fakeUser({ id: "emp" }),
    fakeUser({ id: "rex", accountType: "EXTERNAL" }),
    fakeUser({ id: "intake", accountType: "SYSTEM" }),
    fakeUser({ id: "bot", isAgent: true })
  ]);
  Object.assign(fake.raw, {
    leaveRequest: { count: async () => 2, findMany: async () => [{ startDate: day("2026-07-30"), endDate: day("2026-08-02") }] },
    attendanceRosterDay: { count: async () => 5 },
    hrChecklistRun: { count: async () => 1 },
    hrExit: { count: async () => 1 },
    attendanceRegularizationRequest: { count: async () => 3 },
    workFromHomeRequest: { count: async () => 4 },
    compOffRequest: { count: async () => 6 },
    overtimeClaim: { count: async () => 7 },
    hrChangeRequest: { count: async () => 8 },
    hrExpenseClaim: { count: async () => 9 },
    hrAssetIssue: { count: async () => 10 },
    attendanceRecord: { groupBy: async () => [{ workDate: day("2026-10-05") }, { workDate: day("2026-11-05") }] },
    timesheet: { groupBy: async () => [{ workDate: day("2026-09-05") }] },
    hrmsSettings: { findUnique: async () => null, upsert: async () => ({ enabled: false }) },
    payrollMonthLock: { findMany: async () => [{ month: "2026-11" }] },
    // October was locked once with them in it and opened again; the last version of September was without them.
    payrollMonthSnapshot: { findFirst: async (q: { where: { month: string } }) => (q.where.month === "2026-10" ? { report: snapshotOf("emp") } : q.where.month === "2026-09" ? { report: snapshotOf("ada") } : null) }
  });
});

const changes = () => audits.filter((a) => a.action === "user.account_type_changed");

describe("changing the tag", () => {
  it("a super admin moves a person between Employee and External; the audit row holds ids, the field and the two values", async () => {
    await app().patch("/users/emp").send({ accountType: "EXTERNAL" }).expect(200);
    expect(fake.byId("emp")!.accountType).toBe("EXTERNAL");
    await app().patch("/users/emp").send({ accountType: "EMPLOYEE", joinDate: "2026-12-01" }).expect(200);
    expect(changes()).toEqual([
      { action: "user.account_type_changed", id: "emp", meta: { userId: "emp", field: "accountType", from: "EMPLOYEE", to: "EXTERNAL" } },
      { action: "user.account_type_changed", id: "emp", meta: { userId: "emp", field: "accountType", from: "EXTERNAL", to: "EMPLOYEE" } }
    ]);
  });

  it("becoming an employee needs the day they are employed from, in the same save, whatever is stored", async () => {
    fake.byId("rex")!.joinDate = day("2024-01-01");
    for (const body of [{ accountType: "EMPLOYEE" }, { accountType: "EMPLOYEE", joinDate: null }]) {
      const res = await app().patch("/users/rex").send(body);
      expect([res.status, res.body.code]).toEqual([422, "EMPLOYED_FROM_REQUIRED"]);
    }
    expect([fake.byId("rex")!.accountType, changes()]).toEqual(["EXTERNAL", []]);
    await app().patch("/users/rex").send({ accountType: "EMPLOYEE", joinDate: "2026-12-15" }).expect(200);
    expect([fake.byId("rex")!.accountType, fake.byId("rex")!.joinDate]).toEqual(["EMPLOYEE", day("2026-12-15")]);
  });

  it("compares with the type the account has under the lock, not the one read before it", async () => {
    // Somebody else made them External between the first read and the lock.
    const real = fake.raw.$transaction as (work: unknown, opts?: unknown) => Promise<unknown>;
    Object.assign(fake.raw, {
      $transaction: async (work: unknown, opts?: unknown) => {
        fake.byId("emp")!.accountType = "EXTERNAL";
        return real.call(fake.raw, work, opts);
      }
    });
    await app().patch("/users/emp").send({ accountType: "EXTERNAL", name: "Emp" }).expect(200);
    expect(changes()).toEqual([]);
    const back = await app().patch("/users/emp").send({ accountType: "EMPLOYEE" });
    expect([back.status, back.body.code]).toEqual([422, "EMPLOYED_FROM_REQUIRED"]);
  });

  it("an admin is refused, but may still save the rest of a form that sends the stored value back", async () => {
    actor = { id: "ada", role: "ADMIN" };
    const refused = await app().patch("/users/emp").send({ accountType: "EXTERNAL" });
    expect([refused.status, refused.body.code]).toEqual([403, "ACCOUNT_TYPE_FORBIDDEN"]);
    await app().patch("/users/rex").send({ accountType: "EXTERNAL", name: "Rex Two" }).expect(200);
    expect([fake.byId("emp")!.accountType, fake.byId("rex")!.name]).toEqual(["EMPLOYEE", "Rex Two"]);
    expect(changes()).toEqual([]);
  });

  it("System is neither chosen nor changed by hand, and an AI identity keeps its tag", async () => {
    for (const [id, accountType] of [["emp", "SYSTEM"], ["intake", "EMPLOYEE"], ["intake", "EXTERNAL"], ["bot", "EXTERNAL"]]) {
      const res = await app().patch(`/users/${id}`).send({ accountType });
      expect([id, res.status, res.body.code]).toEqual([id, 409, "ACCOUNT_TYPE_SYSTEM"]);
    }
    await app().patch("/users/emp").send({ accountType: "ROBOT" }).expect(422);
    expect(fake.byId("intake")!.accountType).toBe("SYSTEM");
  });
});

describe("a new account", () => {
  const body = { name: "New Person", email: "new@x.io", role: "EMPLOYEE" };
  it("is an employee unless a super admin says External; System is refused", async () => {
    const made = await app().post("/users").send(body).expect(201);
    expect(fake.byId(made.body.id)!.accountType).toBe("EMPLOYEE");
    const ext = await app().post("/users").send({ ...body, email: "ext@x.io", accountType: "EXTERNAL" }).expect(201);
    expect(fake.byId(ext.body.id)!.accountType).toBe("EXTERNAL");
    await app().post("/users").send({ ...body, email: "sys@x.io", accountType: "SYSTEM" }).expect(409);
    actor = { id: "ada", role: "ADMIN" };
    await app().post("/users").send({ ...body, email: "ext2@x.io", accountType: "EXTERNAL" }).expect(403);
  });
});

describe("the warning of the edit dialog", () => {
  it("counts what is open for the person and names every payroll month they drop out of, for super admins only", async () => {
    const { accountTypeImpact } = await import("../../src/services/account-type.service.js");
    const impact = await runInTenant(fake.client, () => accountTypeImpact("emp", new Date("2026-12-26T06:00:00Z")), "org-1");
    expect(impact).toEqual({
      openLeave: 2, rosterDays: 5, openChecklists: 1, openExits: 1, corrections: 3, workFromHome: 4, compOff: 6, overtime: 7, payRequests: 8, expenseClaims: 9, equipment: 10,
      // Not October (its last version holds them) and not November (locked).
      payrollMonths: ["2026-07", "2026-08", "2026-09", "2026-12"]
    });
    const res = await app().get("/users/emp/account-type-impact").expect(200);
    expect(res.body.payrollMonths).toContain("2026-09");
    actor = { id: "ada", role: "ADMIN" };
    await app().get("/users/emp/account-type-impact").expect(403);
  });
});

describe("the CSV", () => {
  const check = (record: Record<string, string>) => csv.checkUserCsvRow({ name: "Ana B", email: "ana@x.io", role: "EMPLOYEE", ...record }, { actorRole: "SUPER_ADMIN", today: "2026-12-26" });

  it("reads the column the export writes; without it a row says nothing about the type", () => {
    expect(csv.userCsvHeader(true)).toContain("Account type");
    expect(check({ "Account type": "External" }).row).toMatchObject({ accountType: "EXTERNAL" });
    expect(check({}).row).not.toHaveProperty("accountType");
    expect(check({ "Account type": "Robot" }).errors).toEqual(['Unknown account type "Robot". Use Employee or External.']);
    expect(csv.profileData(check({ "Account type": "External" }).row!, undefined)).toEqual({});
  });

  it("an upload makes external people for a super admin, never a system account, and changes nobody who exists", async () => {
    const row = (email: string, type?: string) => ({ Name: "Some One", Email: email, Role: "EMPLOYEE", ...(type ? { "Account type": type } : {}) });
    const rows = [row("a@x.io"), row("b@x.io", "External"), row("c@x.io", "System"), row("rex@x.io"), row("emp@x.io", "External")];
    const { results } = (await app().post("/users/bulk").send({ rows, updateExisting: true }).expect(201)).body;
    expect(results.map((r: { success: boolean }) => r.success)).toEqual([true, true, false, true, true]);
    expect(results[2].error).toContain("System accounts are made by the app");
    const typeOf = (email: string) => fake.users.find((u) => u.email === email)?.accountType;
    expect(["a@x.io", "b@x.io", "c@x.io", "rex@x.io", "emp@x.io"].map(typeOf)).toEqual(["EMPLOYEE", "EXTERNAL", undefined, "EXTERNAL", "EMPLOYEE"]);
    expect(results[4].warnings.join(" ")).toContain("account type");

    actor = { id: "ada", role: "ADMIN" };
    const byAdmin = (await app().post("/users/bulk").send({ rows: [row("d@x.io", "External")] }).expect(201)).body.results[0];
    expect([byAdmin.success, byAdmin.error]).toEqual([false, "Only a super admin can set the account type."]);
  });
});
