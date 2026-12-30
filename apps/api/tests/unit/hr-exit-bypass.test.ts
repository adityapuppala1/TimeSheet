/**
 * HRMS phase 6 (plan 6 Task 4; spec C12, C11): with People (HR) offboarding on, a person's last working day moves only
 * through People > Exits (an accepted exit, or an LWD_CHANGE request an hr:approve holder decides). The two older paths
 * that wrote User.lastWorkingDate directly:
 *   - the user PATCH refuses a CHANGED lastWorkingDate (409 HR_FIELD_NEEDS_REQUEST, compared with the stored value under
 *     the row lock); the stored value re-sent, or none, saves;
 *   - the CSV import writes it on NEW rows (initial data entry), but on an updated row skips a changed value with a row
 *     warning, and the rest of the row saves.
 * With offboarding off (isHrmsModuleOn("offboarding") false), both behave as before. The switch is a control-plane read:
 * once per PATCH or file, before any transaction, and only when a last working day was sent. Invented data only.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import request from "supertest";
import { runInTenant } from "../helpers/tenant-context.js";
import { createUserDirectoryFake, fakeUser } from "../helpers/fake-user-directory.js";

const actor = { id: "founder", role: "SUPER_ADMIN", permissions: ["users:manage"] as string[] };
const gate = vi.hoisted(() => ({ offboarding: true, calls: [] as string[] }));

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
vi.mock("../../src/services/sign-in-people.js", async (real) => ({ ...(await real<object>()), ...(await import("../helpers/sign-in-people.js")).noSignInRecord }));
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
// Only the offboarding switch moves here: core (the date of birth) and probation have their own bypass tests.
vi.mock("../../src/services/hrms-settings.service.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../src/services/hrms-settings.service.js")>();
  return {
    ...real,
    isHrmsModuleOn: vi.fn(async (module: string) => {
      gate.calls.push(module);
      return module === "offboarding" ? gate.offboarding : false;
    })
  };
});
vi.mock("../../src/services/hr-probation/probation-access.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  probationNeedsRequest: vi.fn(async () => false)
}));
vi.mock("../../src/services/user-access.service.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  revokeUserAccess: vi.fn(async () => undefined)
}));

const { userRouter } = await import("../../src/controllers/user.controller.js");
const { errorHandler } = await import("../../src/middleware/error.js");

const day = (k: string) => new Date(`${k}T00:00:00Z`);
const STORED = "2027-02-28";
const NEEDS_EXIT = "With People (HR) offboarding on, a last working day changes through People > Exits.";
const CSV_WARNING = "Last working day not changed: with People (HR) offboarding on, it changes through People > Exits.";

const offboardingReads = () => gate.calls.filter((m) => m === "offboarding").length;

function app(client: unknown) {
  const server = express();
  server.use(express.json());
  server.use((req, res, next) => runInTenant(client as never, async () => next(), "org-1").catch(next));
  server.use("/api/users", userRouter);
  server.use(errorHandler);
  return request(server);
}

let fake: ReturnType<typeof createUserDirectoryFake>;
/** The fake directory has no last working day: kept here, merged into reads, taken from writes. */
let lastDays: Map<string, Date | null>;
let updates: Array<{ id: string; data: Record<string, unknown> }>;
/** Runs when a write takes its row lock: what committed while it waited. */
let onLock: () => void;
/** The people with an open (SUBMITTED or ACCEPTED) exit: the only HrExit read the PATCH makes (review SF2). */
let openExits: Set<string>;

beforeEach(() => {
  gate.offboarding = true;
  gate.calls = [];
  actor.id = "founder";
  actor.role = "SUPER_ADMIN";
  actor.permissions = ["users:manage"];
  updates = [];
  onLock = () => undefined;
  lastDays = new Map([["asha", day(STORED)]]);
  openExits = new Set(["asha"]);
  fake = createUserDirectoryFake([fakeUser({ id: "founder", roleName: "SUPER_ADMIN", userRoleNames: [] }), fakeUser({ id: "asha", email: "asha@x.io" })]);
  const raw = fake.raw as unknown as Record<string, any>;
  const findUnique = raw.user.findUnique;
  raw.user.findUnique = vi.fn(async (args: { where: Record<string, unknown> }) => {
    const row = await findUnique(args);
    return row ? { ...row, lastWorkingDate: lastDays.get(row.id) ?? null, probationEndDate: null, joinDate: null, probationConfirmedAt: null } : null;
  });
  const update = raw.user.update;
  raw.user.update = vi.fn(async (args: { where: { id: string }; data: Record<string, unknown> }) => {
    updates.push({ id: args.where.id, data: args.data });
    if ("lastWorkingDate" in args.data) lastDays.set(args.where.id, args.data.lastWorkingDate as Date | null);
    return update(args);
  });
  const queryRaw = raw.$queryRaw;
  raw.$queryRaw = vi.fn(async (...args: unknown[]) => {
    onLock();
    return queryRaw(...args);
  });
  raw.hrChangeRequest = { findMany: vi.fn(async () => []) };
  raw.employeeProfile = { findUnique: vi.fn(async () => null), upsert: vi.fn(async () => ({})) };
  raw.hrExit = {
    count: vi.fn(async (args: { where: { userId: string; status: { in: string[] } } }) => {
      expect(args.where.status.in).toEqual(["SUBMITTED", "ACCEPTED"]);
      return openExits.has(args.where.userId) ? 1 : 0;
    })
  };
});

const patch = (body: Record<string, unknown>) => app(fake.client).patch("/api/users/asha").send(body);
const importRows = (rows: Array<Record<string, unknown>>) => app(fake.client).post("/api/users/bulk").send({ rows, updateExisting: true });

describe("the user PATCH", () => {
  it("offboarding on: a PATCH changing lastWorkingDate is 409 HR_FIELD_NEEDS_REQUEST; the stored value or none saves", async () => {
    const refused = await patch({ lastWorkingDate: "2027-03-31", designation: "Engineer" });
    expect(refused.status).toBe(409);
    expect(refused.body).toMatchObject({ code: "HR_FIELD_NEEDS_REQUEST", message: NEEDS_EXIT });
    expect(updates).toEqual([]);
    // Clearing it while an exit is open is a change too, and so is setting one where none is stored.
    expect((await patch({ lastWorkingDate: null })).status).toBe(409);
    lastDays.delete("asha");
    expect((await patch({ lastWorkingDate: "2027-03-31" })).status).toBe(409);
    lastDays.set("asha", day(STORED));
    expect(lastDays.get("asha")).toEqual(day(STORED));
    expect(offboardingReads()).toBe(3);

    expect((await patch({ lastWorkingDate: STORED, designation: "Engineer" })).status).toBe(200);
    expect(lastDays.get("asha")).toEqual(day(STORED));
    // No last working day sent: the switch is never read.
    gate.calls = [];
    expect((await patch({ designation: "Lead" })).status).toBe(200);
    expect(offboardingReads()).toBe(0);
  });

  it("clearing the last working day saves when there is no open exit, read under the lock (review SF2)", async () => {
    openExits.clear();
    const raw = fake.raw as unknown as Record<string, any>;
    const res = await patch({ lastWorkingDate: null });
    expect(res.status).toBe(200);
    expect(lastDays.get("asha")).toBeNull();
    // The open-exit read came after the row lock.
    expect(raw.hrExit.count.mock.invocationCallOrder[0]).toBeGreaterThan(raw.$queryRaw.mock.invocationCallOrder[0]);

    // An exit accepted while the PATCH waited for the lock counts: refused.
    lastDays.set("asha", day(STORED));
    onLock = () => openExits.add("asha");
    expect((await patch({ lastWorkingDate: null })).body.code).toBe("HR_FIELD_NEEDS_REQUEST");
    expect(lastDays.get("asha")).toEqual(day(STORED));
    // Setting a different day is still refused with no open exit: only clearing is allowed.
    openExits.clear();
    onLock = () => undefined;
    expect((await patch({ lastWorkingDate: "2027-05-31" })).body.code).toBe("HR_FIELD_NEEDS_REQUEST");
  });

  it("the PATCH compares under its lock: an LWD_CHANGE approved while it waited counts as stored", async () => {
    // The approval of a move to 31 Mar commits while the PATCH waits for the row.
    onLock = () => lastDays.set("asha", day("2027-03-31"));
    expect((await patch({ lastWorkingDate: "2027-03-31", designation: "Engineer" })).status).toBe(200);
    // And the value read before the lock (28 Feb) is now a change.
    expect((await patch({ lastWorkingDate: STORED })).body.code).toBe("HR_FIELD_NEEDS_REQUEST");
  });

  it("offboarding off: the PATCH writes lastWorkingDate as before", async () => {
    gate.offboarding = false;
    expect((await patch({ lastWorkingDate: "2027-03-31" })).status).toBe(200);
    expect(lastDays.get("asha")).toEqual(day("2027-03-31"));
    expect((await patch({ lastWorkingDate: null })).status).toBe(200);
    expect(lastDays.get("asha")).toBeNull();
  });
});

describe("the CSV import", () => {
  it("CSV: an existing person's changed last working day is skipped with the warning; the row's other fields save; a new person's is written", async () => {
    lastDays.set("bo", day("2027-01-31"));
    fake.users.push(fakeUser({ id: "bo", email: "bo@x.io" }));
    const res = await importRows([
      { name: "Nina New", email: "nina@x.io", role: "EMPLOYEE", lastWorkingDate: "2027-06-30" },
      { name: "asha", email: "asha@x.io", role: "EMPLOYEE", lastWorkingDate: "2027-03-31", designation: "Engineer" },
      { name: "bo", email: "bo@x.io", role: "EMPLOYEE", lastWorkingDate: "2027-05-31" }
    ]);
    expect(res.status).toBe(201);
    const created = (fake.raw.user.create.mock.calls as unknown as Array<[{ data: Record<string, unknown> }]>).map((c) => c[0].data);
    expect(created[0]).toMatchObject({ lastWorkingDate: day("2027-06-30") });
    expect(res.body.results[1]).toMatchObject({ success: true, action: "updated", warnings: [CSV_WARNING] });
    expect(res.body.results[2]).toMatchObject({ success: true, action: "updated", warnings: [CSV_WARNING] });
    expect(updates.find((u) => u.id === "asha")!.data).toEqual({ designation: "Engineer" });
    expect(updates.some((u) => u.id === "bo")).toBe(false);
    expect(lastDays.get("asha")).toEqual(day(STORED));
    expect(lastDays.get("bo")).toEqual(day("2027-01-31"));
    // Read once for the whole file.
    expect(offboardingReads()).toBe(1);

    // The stored value in the file is no change: no warning, and it is not written either.
    updates = [];
    const same = await importRows([{ name: "asha", email: "asha@x.io", role: "EMPLOYEE", lastWorkingDate: STORED }]);
    expect(same.body.results[0]).toMatchObject({ success: true, action: "updated" });
    expect(same.body.results[0].warnings).toBeUndefined();
    expect(updates).toEqual([]);
  });

  it("offboarding off: the CSV writes lastWorkingDate as before", async () => {
    gate.offboarding = false;
    const res = await importRows([{ name: "asha", email: "asha@x.io", role: "EMPLOYEE", lastWorkingDate: "2027-04-30" }]);
    expect(res.body.results[0]).toMatchObject({ success: true, action: "updated" });
    expect(res.body.results[0].warnings).toBeUndefined();
    expect(lastDays.get("asha")).toEqual(day("2027-04-30"));

    // A file whose updated rows carry no last working day, or that only creates people, never reads the switch.
    gate.calls = [];
    await importRows([{ name: "asha", email: "asha@x.io", role: "EMPLOYEE", designation: "Lead" }]);
    await app(fake.client).post("/api/users/bulk").send({ rows: [{ name: "Nina New", email: "nina@x.io", role: "EMPLOYEE", lastWorkingDate: "2027-04-30" }] });
    expect(offboardingReads()).toBe(0);
  });
});
