/**
 * HRMS phase 2 (plan 2 Task 4, D9; spec C9): with People (HR) on, a date of birth changes only
 * through a PROFILE_SENSITIVE request. The three older paths that wrote it directly:
 *   - the celebrations self-edit refuses a CHANGED date (409 HR_FIELD_NEEDS_REQUEST); the opt-out,
 *     and the stored date re-sent, still save;
 *   - the user PATCH refuses a CHANGED date (the edit dialog sends it only on change); the stored
 *     value re-sent is accepted;
 *   - the CSV import still sets it on NEW rows (initial data entry), but on an updated row skips a
 *     changed value with a row warning instead of failing the row.
 * With People (HR) off, every path behaves as before. The "is core on" read runs once per request
 * (once per CSV file), and only when a date of birth is present. Invented data only.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import request from "supertest";
import { runInTenant } from "../helpers/tenant-context.js";
import { createUserDirectoryFake, fakeUser } from "../helpers/fake-user-directory.js";

const actor = { id: "founder", role: "SUPER_ADMIN" };
const hrmsCore = vi.hoisted(() => ({ on: true, calls: 0 }));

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
vi.mock("../../src/services/sign-in-people.js", async (real) => ({ ...(await real<object>()), ...(await import("../helpers/sign-in-people.js")).noSignInRecord }));
vi.mock("../../src/services/audit.service.js", () => ({ audit: vi.fn().mockResolvedValue(undefined), auditTx: vi.fn().mockResolvedValue(undefined) }));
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
vi.mock("../../src/services/leave-capacity.service.js", () => ({ attendanceOrLeaveOn: async () => true }));
vi.mock("../../src/services/attendance-settings.service.js", async (importOriginal) => ({ ...(await importOriginal<object>()), getAttendanceSettings: async () => ({ celebrationsEnabled: true }) }));
vi.mock("../../src/services/hrms-settings.service.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../src/services/hrms-settings.service.js")>();
  return {
    ...real,
    isHrmsModuleOn: vi.fn(async (module: string) => {
      hrmsCore.calls += 1;
      if (module !== "core") throw new Error(`unexpected module ${module}`);
      return hrmsCore.on;
    })
  };
});

const { userRouter } = await import("../../src/controllers/user.controller.js");
const { errorHandler } = await import("../../src/middleware/error.js");
const celebrations = await import("../../src/services/celebrations.service.js");

const day = (k: string) => new Date(`${k}T00:00:00Z`);
const STORED = "1990-03-14";
const NEEDS_REQUEST_PATCH = "With People (HR) on, a date of birth changes through an HR request: People > the person's HR profile.";
const NEEDS_REQUEST_SELF = "Your date of birth is part of your HR profile. Change it from My HR profile, where HR approves it.";
const CSV_WARNING = "Date of birth not changed: with People (HR) on, it changes through an HR request.";

let fake: ReturnType<typeof createUserDirectoryFake>;
/** The fake directory has no date of birth: kept here, merged into reads, taken from writes. */
let dob: Map<string, Date | null>;
let updates: Array<{ id: string; data: Record<string, unknown> }>;

function withDateOfBirth(raw: Record<string, any>) {
  const findUnique = raw.user.findUnique;
  raw.user.findUnique = vi.fn(async (args: { where: Record<string, unknown> }) => {
    const row = await findUnique(args);
    return row ? { ...row, dateOfBirth: dob.get(row.id) ?? null } : null;
  });
  const update = raw.user.update;
  raw.user.update = vi.fn(async (args: { where: { id: string }; data: Record<string, unknown> }) => {
    updates.push({ id: args.where.id, data: args.data });
    if ("dateOfBirth" in args.data) dob.set(args.where.id, args.data.dateOfBirth as Date | null);
    const row = await update(args);
    return { ...row, dateOfBirth: dob.get(args.where.id) ?? null };
  });
  raw.hrChangeRequest = { findMany: vi.fn(async () => []) };
  raw.employeeProfile = { findUnique: vi.fn(async () => null), upsert: vi.fn(async () => ({})) };
}

function app() {
  const server = express();
  server.use(express.json());
  server.use((req, res, next) => runInTenant(fake.client, async () => next(), "org-1").catch(next));
  server.use("/api/users", userRouter);
  server.use(errorHandler);
  return request(server);
}

const asTenant = <T>(fn: () => Promise<T>) => runInTenant(fake.client, fn, "org-1");
const NOW = new Date("2026-12-14T06:00:00Z");

beforeEach(() => {
  hrmsCore.on = true;
  hrmsCore.calls = 0;
  actor.id = "founder";
  actor.role = "SUPER_ADMIN";
  updates = [];
  dob = new Map([["asha", day(STORED)]]);
  fake = createUserDirectoryFake([fakeUser({ id: "founder", roleName: "SUPER_ADMIN", userRoleNames: [] }), fakeUser({ id: "admin", roleName: "ADMIN" }), fakeUser({ id: "asha", email: "asha@x.io" })]);
  withDateOfBirth(fake.raw as unknown as Record<string, any>);
});

describe("the celebrations self-edit", () => {
  it("celebrations self-edit refuses a date of birth change with HR_FIELD_NEEDS_REQUEST while core is on, and still saves the opt-out", async () => {
    const refused = await asTenant(() => celebrations.updateMyCelebrationProfile("asha", { dateOfBirth: "1991-04-02", celebrationsOptOut: true }, NOW)).catch((e: unknown) => e);
    expect(refused).toMatchObject({ statusCode: 409, code: "HR_FIELD_NEEDS_REQUEST", message: NEEDS_REQUEST_SELF });
    expect(updates).toEqual([]);
    // Clearing it is a change too.
    await expect(asTenant(() => celebrations.updateMyCelebrationProfile("asha", { dateOfBirth: null }, NOW))).rejects.toMatchObject({ code: "HR_FIELD_NEEDS_REQUEST" });
    expect(hrmsCore.calls).toBe(2);

    // The opt-out alone saves, and never asks whether core is on.
    hrmsCore.calls = 0;
    await asTenant(() => celebrations.updateMyCelebrationProfile("asha", { celebrationsOptOut: true }, NOW));
    expect(updates).toEqual([{ id: "asha", data: { celebrationsOptOut: true } }]);
    expect(hrmsCore.calls).toBe(0);

    // The stored date re-sent with the opt-out: the opt-out saves; the date is not written.
    updates = [];
    const view = await asTenant(() => celebrations.updateMyCelebrationProfile("asha", { dateOfBirth: STORED, celebrationsOptOut: false }, NOW));
    expect(updates).toEqual([{ id: "asha", data: { celebrationsOptOut: false } }]);
    expect(view.dateOfBirth).toBe(STORED);
    // The stored date alone: nothing to write, and no "Nothing to change" error.
    updates = [];
    await expect(asTenant(() => celebrations.updateMyCelebrationProfile("asha", { dateOfBirth: STORED }, NOW))).resolves.toMatchObject({ dateOfBirth: STORED });
    expect(updates).toEqual([]);
  });

  it("celebrations self-edit changes the date of birth as before while core is off", async () => {
    hrmsCore.on = false;
    await asTenant(() => celebrations.updateMyCelebrationProfile("asha", { dateOfBirth: "1991-04-02" }, NOW));
    expect(updates).toEqual([{ id: "asha", data: { dateOfBirth: day("1991-04-02") } }]);
    expect(dob.get("asha")).toEqual(day("1991-04-02"));
  });

  it("a future date is still 422 first, before any core read", async () => {
    await expect(asTenant(() => celebrations.updateMyCelebrationProfile("asha", { dateOfBirth: "2030-01-01" }, NOW))).rejects.toMatchObject({ statusCode: 422 });
    expect(hrmsCore.calls).toBe(0);
  });
});

describe("the user PATCH", () => {
  it("user PATCH refuses a changed dateOfBirth while core is on and accepts the stored value re-sent", async () => {
    const refused = await app().patch("/api/users/asha").send({ dateOfBirth: "1991-04-02", designation: "Engineer" });
    expect(refused.status).toBe(409);
    expect(refused.body).toMatchObject({ code: "HR_FIELD_NEEDS_REQUEST", message: NEEDS_REQUEST_PATCH });
    expect(updates).toEqual([]);
    expect(dob.get("asha")).toEqual(day(STORED));
    // Clearing it is a change too.
    expect((await app().patch("/api/users/asha").send({ dateOfBirth: null })).status).toBe(409);

    const resent = await app().patch("/api/users/asha").send({ dateOfBirth: STORED, designation: "Engineer" });
    expect(resent.status).toBe(200);
    expect(dob.get("asha")).toEqual(day(STORED));
  });

  it("changes it as before while core is off; reads the switch once, and only when a date of birth is sent", async () => {
    await app().patch("/api/users/asha").send({ designation: "Engineer" }).expect(200);
    expect(hrmsCore.calls).toBe(0);
    hrmsCore.on = false;
    await app().patch("/api/users/asha").send({ dateOfBirth: "1991-04-02" }).expect(200);
    expect(dob.get("asha")).toEqual(day("1991-04-02"));
    expect(hrmsCore.calls).toBe(1);
  });

  it("a person with no stored date: setting one is a change, refused while core is on", async () => {
    dob.set("asha", null);
    expect((await app().patch("/api/users/asha").send({ dateOfBirth: "1991-04-02" })).body.code).toBe("HR_FIELD_NEEDS_REQUEST");
    expect((await app().patch("/api/users/asha").send({ dateOfBirth: null })).status).toBe(200);
  });

  it("an admin still gets the super-admin refusal first (403), before any core read", async () => {
    actor.id = "admin";
    actor.role = "ADMIN";
    const res = await app().patch("/api/users/asha").send({ dateOfBirth: "1991-04-02" });
    expect(res.status).toBe(403);
    expect(hrmsCore.calls).toBe(0);
  });
});

describe("the CSV import", () => {
  const rows = [
    { name: "Nina New", email: "nina@x.io", role: "EMPLOYEE", dateOfBirth: "1995-06-01" },
    { name: "asha", email: "asha@x.io", role: "EMPLOYEE", dateOfBirth: "1991-04-02", designation: "Engineer" }
  ];
  const createData = () => (fake.raw.user.create.mock.calls as unknown as Array<[{ data: Record<string, unknown> }]>).map((c) => c[0].data);

  it("CSV import sets dateOfBirth on new rows, and skips a changed one on an updated row with the warning, while core is on", async () => {
    dob.set("bo", day("1980-01-01"));
    fake.users.push(fakeUser({ id: "bo", email: "bo@x.io" }));
    const res = await app()
      .post("/api/users/bulk")
      .send({ rows: [...rows, { name: "bo", email: "bo@x.io", role: "EMPLOYEE", dateOfBirth: "1981-01-01" }], updateExisting: true });
    expect(res.status).toBe(201);
    expect(createData()[0]).toMatchObject({ dateOfBirth: day("1995-06-01") });
    expect(res.body.results[1]).toMatchObject({ success: true, action: "updated", warnings: [CSV_WARNING] });
    expect(res.body.results[2]).toMatchObject({ success: true, action: "updated", warnings: [CSV_WARNING] });
    // The rest of the row saved; the date did not.
    expect(updates.find((u) => u.id === "asha")!.data).toEqual({ designation: "Engineer" });
    expect(updates.some((u) => u.id === "bo")).toBe(false);
    expect(dob.get("asha")).toEqual(day(STORED));
    expect(dob.get("bo")).toEqual(day("1980-01-01"));
    // Read once for the whole file.
    expect(hrmsCore.calls).toBe(1);
  });

  it("the stored date in the file is no change: no warning, nothing written", async () => {
    const res = await app()
      .post("/api/users/bulk")
      .send({ rows: [{ name: "asha", email: "asha@x.io", role: "EMPLOYEE", dateOfBirth: STORED }], updateExisting: true });
    expect(res.body.results[0]).toMatchObject({ success: true, action: "updated" });
    expect(res.body.results[0].warnings).toBeUndefined();
    expect(updates).toEqual([]);
  });

  it("while core is off the updated row's date is written as before; a file with no date never reads the switch", async () => {
    await app()
      .post("/api/users/bulk")
      .send({ rows: [{ name: "asha", email: "asha@x.io", role: "EMPLOYEE", designation: "Lead" }], updateExisting: true });
    expect(hrmsCore.calls).toBe(0);
    // New rows only: the initial entry never asks either.
    await app().post("/api/users/bulk").send({ rows: [rows[0]] });
    expect(hrmsCore.calls).toBe(0);

    hrmsCore.on = false;
    const res = await app().post("/api/users/bulk").send({ rows: [rows[1]], updateExisting: true });
    expect(res.body.results[0].warnings).toBeUndefined();
    expect(dob.get("asha")).toEqual(day("1991-04-02"));
  });
});
