/**
 * HRMS phase 5 (plan 5 Task 3, D9; spec C5, C12): with People (HR) and probation on, a probation end date moves only
 * through a PROBATION_EXTEND request that an hr:approve holder decides. The three older paths that wrote it directly:
 *   - the direct extend (POST /api/attendance/probation/:userId/extend) is 409 PROBATION_EXTEND_NEEDS_REQUEST and
 *     writes nothing;
 *   - the user PATCH refuses a CHANGED probationEndDate (409 HR_FIELD_NEEDS_REQUEST, compared with the stored value
 *     under the row lock); the stored value re-sent is accepted;
 *   - the CSV import still writes it on NEW rows (initial data entry), but on an updated row skips a changed value
 *     with a row warning, and the rest of the row saves.
 * With People (HR) off (probationNeedsRequest() false), every path behaves as before. Invented data only.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import request from "supertest";
import { runInTenant } from "../helpers/tenant-context.js";
import { createUserDirectoryFake, fakeUser } from "../helpers/fake-user-directory.js";
import { addHrUser, emptyHrWorld, hrWorldClient, permissionsOf, seedHrRoles, type HrChangeWorld } from "../helpers/hr-change-world.js";

const actor = { id: "founder", role: "SUPER_ADMIN", permissions: ["users:manage"] as string[] };
const gate = vi.hoisted(() => ({ needsRequest: true, calls: 0 }));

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
const audit = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock("../../src/services/sign-in-people.js", async (real) => ({ ...(await real<object>()), ...(await import("../helpers/sign-in-people.js")).noSignInRecord }));
vi.mock("../../src/services/audit.service.js", () => ({ audit, auditTx: vi.fn(async () => undefined) }));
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
vi.mock("../../src/services/attendance-settings.service.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../src/services/attendance-settings.service.js")>();
  return { ...real, getAttendanceSettings: vi.fn(async () => ({ probationEnabled: true, probationMonths: 3, probationReminderDays: 14 })) };
});
// People (HR) core is off for the date-of-birth path (its own test, hr-dob-bypass.test.ts): only the probation
// switch moves here.
vi.mock("../../src/services/hrms-settings.service.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../src/services/hrms-settings.service.js")>();
  return { ...real, isHrmsModuleOn: vi.fn(async () => false) };
});
vi.mock("../../src/services/hr-probation/probation-access.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../src/services/hr-probation/probation-access.js")>();
  return {
    ...real,
    probationNeedsRequest: vi.fn(async () => {
      gate.calls += 1;
      return gate.needsRequest;
    })
  };
});
const extended = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock("../../src/services/hr-probation/probation-notices.js", () => ({ noticeProbationConfirmed: vi.fn(async () => undefined), noticeProbationExtended: extended }));

const { userRouter } = await import("../../src/controllers/user.controller.js");
const { probationRouter } = await import("../../src/controllers/hr-policies.controller.js");
const { errorHandler } = await import("../../src/middleware/error.js");
const { defaultProbationEnd } = await import("../../src/services/probation.service.js");

const day = (k: string) => new Date(`${k}T00:00:00Z`);
const STORED = "2027-01-31";
const NEEDS_REQUEST_PATCH = "With People (HR) on, a probation end date changes through an extension request: People > Probation.";
const NEEDS_REQUEST_EXTEND = "With People (HR) on, an extension needs a second person's approval. Use Request extension.";
const CSV_WARNING = "Probation end not changed: with People (HR) on, it changes through an extension request.";

function app(client: unknown) {
  const server = express();
  server.use(express.json());
  server.use((req, res, next) => runInTenant(client as never, async () => next(), "org-1").catch(next));
  server.use("/api/users", userRouter);
  server.use("/api/attendance/probation", probationRouter);
  server.use(errorHandler);
  return request(server);
}

beforeEach(() => {
  gate.needsRequest = true;
  gate.calls = 0;
  actor.id = "founder";
  actor.role = "SUPER_ADMIN";
  actor.permissions = ["users:manage"];
  audit.mockClear();
  extended.mockClear();
});

describe("the direct extend (POST /api/attendance/probation/:userId/extend)", () => {
  let world: HrChangeWorld;
  let client: Record<string, any>;
  const PERSON = { probationEndDate: null, probationConfirmedAt: null, probationReminderFor: null, managerId: null, timezone: null, employeeCode: null, employmentType: null };
  const asha = () => world.user.find((u) => u.id === "asha")!;
  // Asha joined 1 Oct with 3 months: the probation ends on 31 Dec.
  const extend = (body: Record<string, unknown>) => app(client).post("/api/attendance/probation/asha/extend").send(body);

  beforeEach(() => {
    world = emptyHrWorld();
    seedHrRoles(world);
    addHrUser(world, { id: "asha", role: "EMPLOYEE", ...PERSON, name: "Asha Test", joinDate: day("2026-10-01") });
    addHrUser(world, { id: "ada", role: "ADMIN", ...PERSON, joinDate: null });
    ({ client } = hrWorldClient(world));
    actor.id = "ada";
    actor.role = "ADMIN";
    actor.permissions = permissionsOf("ADMIN");
  });

  it("People (HR) and probation on: POST /attendance/probation/:id/extend is 409 PROBATION_EXTEND_NEEDS_REQUEST and writes nothing", async () => {
    for (const who of [["ada", "ADMIN"], ["hal", "HR"], ["hana", "HR_ADMIN"]]) {
      actor.id = who[0];
      actor.role = who[1];
      actor.permissions = permissionsOf(who[1]);
      const res = await extend({ endDate: "2027-03-31", reason: "Needs more ramp-up time" });
      expect(res.status).toBe(409);
      expect(res.body).toMatchObject({ code: "PROBATION_EXTEND_NEEDS_REQUEST", message: NEEDS_REQUEST_EXTEND });
    }
    expect(asha().probationEndDate).toBeNull();
    expect(audit).not.toHaveBeenCalled();
    expect(extended).not.toHaveBeenCalled();
    // Someone who may not manage probation still gets the 403 first.
    actor.id = "eve";
    actor.role = "EMPLOYEE";
    actor.permissions = [];
    expect((await extend({ endDate: "2027-03-31", reason: "Needs more ramp-up time" })).body.code).toBe("PROBATION_FORBIDDEN");
  });

  it("People (HR) off: the direct extend works exactly as today (ADMIN, the in-app reason, the 422 rules)", async () => {
    gate.needsRequest = false;
    expect((await extend({ endDate: "2026-12-31", reason: "Needs more ramp-up time" })).body).toMatchObject({ code: "PROBATION_END_NOT_LATER" });
    expect((await extend({ endDate: "2099-01-01", reason: "Needs more ramp-up time" })).body).toMatchObject({ code: "PROBATION_END_TOO_FAR" });
    expect(asha().probationEndDate).toBeNull();

    const res = await extend({ endDate: "2027-03-31", reason: "  Needs more ramp-up time  " });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ userId: "asha", endDate: "2027-03-31", extended: true });
    expect(asha().probationEndDate).toEqual(day("2027-03-31"));
    expect(audit).toHaveBeenCalledWith("ada", "hr.probation_extended", "User", "asha", { from: "2026-12-31", to: "2027-03-31", reason: "Needs more ramp-up time" });
    await vi.waitFor(() => expect(extended).toHaveBeenCalledTimes(1));
    expect(extended).toHaveBeenCalledWith({ id: "asha", name: "Asha Test", managerId: null }, { from: "2026-12-31", to: "2027-03-31", reason: "Needs more ramp-up time" });
  });
});

describe("the user PATCH and the CSV import", () => {
  let fake: ReturnType<typeof createUserDirectoryFake>;
  /** The fake directory has no probation end: kept here, merged into reads, taken from writes. */
  let ends: Map<string, Date | null>;
  /** Likewise the join date and the confirmation (review SF1's freeze reads them under the lock). */
  let joins: Map<string, Date | null>;
  let confirmed: Map<string, Date | null>;
  let updates: Array<{ id: string; data: Record<string, unknown> }>;
  /** Runs when the PATCH takes its row lock: what committed while it waited. */
  let onLock: () => void;

  beforeEach(() => {
    updates = [];
    onLock = () => undefined;
    ends = new Map([["asha", day(STORED)]]);
    joins = new Map();
    confirmed = new Map();
    fake = createUserDirectoryFake([fakeUser({ id: "founder", roleName: "SUPER_ADMIN", userRoleNames: [] }), fakeUser({ id: "asha", email: "asha@x.io" })]);
    const raw = fake.raw as unknown as Record<string, any>;
    const findUnique = raw.user.findUnique;
    raw.user.findUnique = vi.fn(async (args: { where: Record<string, unknown> }) => {
      const row = await findUnique(args);
      return row ? { ...row, probationEndDate: ends.get(row.id) ?? null, joinDate: joins.get(row.id) ?? null, probationConfirmedAt: confirmed.get(row.id) ?? null } : null;
    });
    const update = raw.user.update;
    raw.user.update = vi.fn(async (args: { where: { id: string }; data: Record<string, unknown> }) => {
      updates.push({ id: args.where.id, data: args.data });
      if ("probationEndDate" in args.data) ends.set(args.where.id, args.data.probationEndDate as Date | null);
      if ("joinDate" in args.data) joins.set(args.where.id, args.data.joinDate as Date | null);
      return update(args);
    });
    const queryRaw = raw.$queryRaw;
    raw.$queryRaw = vi.fn(async (...args: unknown[]) => {
      onLock();
      return queryRaw(...args);
    });
    raw.hrChangeRequest = { findMany: vi.fn(async () => []) };
    raw.employeeProfile = { findUnique: vi.fn(async () => null), upsert: vi.fn(async () => ({})) };
  });

  const patch = (body: Record<string, unknown>) => app(fake.client).patch("/api/users/asha").send(body);

  it("a user PATCH changing probationEndDate is 409 HR_FIELD_NEEDS_REQUEST; sending the stored value, or no probationEndDate, saves", async () => {
    const refused = await patch({ probationEndDate: "2027-03-31", designation: "Engineer" });
    expect(refused.status).toBe(409);
    expect(refused.body).toMatchObject({ code: "HR_FIELD_NEEDS_REQUEST", message: NEEDS_REQUEST_PATCH });
    expect(updates).toEqual([]);
    // Clearing it is a change too.
    expect((await patch({ probationEndDate: null })).status).toBe(409);
    expect(ends.get("asha")).toEqual(day(STORED));
    expect(gate.calls).toBe(2);

    expect((await patch({ probationEndDate: STORED, designation: "Engineer" })).status).toBe(200);
    expect(ends.get("asha")).toEqual(day(STORED));
    // No probation end sent: the switch is never read.
    gate.calls = 0;
    expect((await patch({ designation: "Lead" })).status).toBe(200);
    expect(gate.calls).toBe(0);
  });

  it("the PATCH compares under its lock: an extension approved while it waited counts as stored", async () => {
    // The approval of an extension to 31 Mar commits while the PATCH waits for the row.
    onLock = () => ends.set("asha", day("2027-03-31"));
    expect((await patch({ probationEndDate: "2027-03-31", designation: "Engineer" })).status).toBe(200);
    // And the value read before the lock (31 Jan) is now a change.
    expect((await patch({ probationEndDate: STORED })).body.code).toBe("HR_FIELD_NEEDS_REQUEST");
  });

  it("CSV import: an existing person's changed probation end is skipped with the warning and the rest of the row saves; a new person's is written", async () => {
    ends.set("bo", day("2027-02-28"));
    fake.users.push(fakeUser({ id: "bo", email: "bo@x.io" }));
    const res = await app(fake.client)
      .post("/api/users/bulk")
      .send({
        rows: [
          { name: "Nina New", email: "nina@x.io", role: "EMPLOYEE", probationEndDate: "2027-04-30" },
          { name: "asha", email: "asha@x.io", role: "EMPLOYEE", probationEndDate: "2027-03-31", designation: "Engineer" },
          { name: "bo", email: "bo@x.io", role: "EMPLOYEE", probationEndDate: "2027-05-31" }
        ],
        updateExisting: true
      });
    expect(res.status).toBe(201);
    const created = (fake.raw.user.create.mock.calls as unknown as Array<[{ data: Record<string, unknown> }]>).map((c) => c[0].data);
    expect(created[0]).toMatchObject({ probationEndDate: day("2027-04-30") });
    expect(res.body.results[1]).toMatchObject({ success: true, action: "updated", warnings: [CSV_WARNING] });
    expect(res.body.results[2]).toMatchObject({ success: true, action: "updated", warnings: [CSV_WARNING] });
    expect(updates.find((u) => u.id === "asha")!.data).toEqual({ designation: "Engineer" });
    expect(updates.some((u) => u.id === "bo")).toBe(false);
    expect(ends.get("asha")).toEqual(day(STORED));
    expect(ends.get("bo")).toEqual(day("2027-02-28"));
    // Read once for the whole file.
    expect(gate.calls).toBe(1);

    // The stored value in the file is no change: no warning, and it is not written either.
    updates = [];
    const same = await app(fake.client)
      .post("/api/users/bulk")
      .send({ rows: [{ name: "asha", email: "asha@x.io", role: "EMPLOYEE", probationEndDate: STORED }], updateExisting: true });
    expect(same.body.results[0]).toMatchObject({ success: true, action: "updated" });
    expect(same.body.results[0].warnings).toBeUndefined();
    expect(updates).toEqual([]);
  });

  describe("a join-date edit freezes the probation end in force (review SF1)", () => {
    // Asha joined 30 days ago with no explicit end: her default end is in force. Moving her join date must not move it.
    const keyOf = (d: Date) => d.toISOString().slice(0, 10);
    const daysAgo = (n: number) => keyOf(new Date(Date.now() - n * 86_400_000));
    const OLD_JOIN = daysAgo(30);
    const NEW_JOIN = daysAgo(16);
    const FROZEN = () => defaultProbationEnd(OLD_JOIN, 3);
    const FROZEN_AUDIT = ["founder", "hr.probation_end_frozen", "User", "asha", { field: "probationEndDate", cause: "joinDate" }];
    const frozenAudits = () => audit.mock.calls.filter((c) => (c as unknown[])[1] === "hr.probation_end_frozen");
    const importJoin = (joinDate: string) =>
      app(fake.client)
        .post("/api/users/bulk")
        .send({ rows: [{ name: "asha", email: "asha@x.io", role: "EMPLOYEE", joinDate, designation: "Engineer" }], updateExisting: true });

    beforeEach(() => {
      ends.set("asha", null);
      joins.set("asha", day(OLD_JOIN));
    });

    it("the PATCH writes the new join date with the end the OLD one put in force, under its lock, and audits field names only", async () => {
      const res = await patch({ joinDate: NEW_JOIN });
      expect(res.status).toBe(200);
      expect(updates).toHaveLength(1);
      expect(updates[0].data).toMatchObject({ joinDate: day(NEW_JOIN), probationEndDate: day(FROZEN()) });
      expect(joins.get("asha")).toEqual(day(NEW_JOIN));
      expect(ends.get("asha")).toEqual(day(FROZEN()));
      expect(frozenAudits()).toEqual([FROZEN_AUDIT]);
      expect(gate.calls).toBe(1);
      // Moving the end now still needs an extension request.
      expect((await patch({ probationEndDate: daysAgo(-200) })).body.code).toBe("HR_FIELD_NEEDS_REQUEST");
      // The same join date again: no change, nothing frozen twice.
      audit.mockClear();
      updates = [];
      expect((await patch({ joinDate: NEW_JOIN })).status).toBe(200);
      expect(updates[0].data).not.toHaveProperty("probationEndDate");
      expect(frozenAudits()).toEqual([]);
    });

    it("the PATCH leaves the end alone with People (HR) off, for a confirmed person, with an explicit end, or a long-settled probation", async () => {
      gate.needsRequest = false;
      expect((await patch({ joinDate: NEW_JOIN })).status).toBe(200);
      expect(updates.at(-1)!.data).not.toHaveProperty("probationEndDate");
      expect(ends.get("asha")).toBeNull();

      gate.needsRequest = true;
      joins.set("asha", day(OLD_JOIN));
      confirmed.set("asha", day(daysAgo(1)));
      expect((await patch({ joinDate: NEW_JOIN })).status).toBe(200);
      expect(updates.at(-1)!.data).not.toHaveProperty("probationEndDate");

      confirmed.set("asha", null);
      joins.set("asha", day(OLD_JOIN));
      ends.set("asha", day(STORED));
      expect((await patch({ joinDate: NEW_JOIN })).status).toBe(200);
      expect(updates.at(-1)!.data).not.toHaveProperty("probationEndDate");
      expect(ends.get("asha")).toEqual(day(STORED));

      // Joined years ago, never confirmed or set by hand: settled, no probation in force to protect.
      ends.set("asha", null);
      joins.set("asha", day("2019-03-01"));
      expect((await patch({ joinDate: "2019-04-01" })).status).toBe(200);
      expect(updates.at(-1)!.data).not.toHaveProperty("probationEndDate");
      expect(ends.get("asha")).toBeNull();
      expect(frozenAudits()).toEqual([]);
    });

    it("the CSV import freezes it the same way, under the row lock; HRMS off, confirmed or an explicit end leave it alone", async () => {
      const raw = fake.raw as unknown as Record<string, any>;
      const res = await importJoin(NEW_JOIN);
      expect(res.body.results[0]).toMatchObject({ success: true, action: "updated" });
      expect(res.body.results[0].warnings).toBeUndefined();
      expect(updates).toEqual([{ id: "asha", data: { designation: "Engineer", joinDate: day(NEW_JOIN), probationEndDate: day(FROZEN()) } }]);
      expect(raw.$queryRaw).toHaveBeenCalledTimes(1);
      expect(frozenAudits()).toEqual([FROZEN_AUDIT]);
      expect(gate.calls).toBe(1);

      for (const setup of [
        () => (gate.needsRequest = false),
        () => confirmed.set("asha", day(daysAgo(1))),
        () => ends.set("asha", day(STORED))
      ]) {
        gate.needsRequest = true;
        confirmed.set("asha", null);
        ends.set("asha", null);
        joins.set("asha", day(OLD_JOIN));
        setup();
        const endBefore = ends.get("asha");
        updates = [];
        audit.mockClear();
        expect((await importJoin(NEW_JOIN)).body.results[0]).toMatchObject({ success: true, action: "updated" });
        expect(updates[0].data).toEqual({ designation: "Engineer", joinDate: day(NEW_JOIN) });
        expect(ends.get("asha")).toEqual(endBefore);
        expect(frozenAudits()).toEqual([]);
      }
    });
  });

  it("with People (HR) off, the PATCH and the CSV write probationEndDate as before", async () => {
    gate.needsRequest = false;
    expect((await patch({ probationEndDate: "2027-03-31" })).status).toBe(200);
    expect(ends.get("asha")).toEqual(day("2027-03-31"));

    const res = await app(fake.client)
      .post("/api/users/bulk")
      .send({ rows: [{ name: "asha", email: "asha@x.io", role: "EMPLOYEE", probationEndDate: "2027-04-30" }], updateExisting: true });
    expect(res.body.results[0]).toMatchObject({ success: true, action: "updated" });
    expect(res.body.results[0].warnings).toBeUndefined();
    expect(ends.get("asha")).toEqual(day("2027-04-30"));

    // A file whose updated rows carry no probation end, or that only creates people, never reads the switch.
    gate.calls = 0;
    await app(fake.client)
      .post("/api/users/bulk")
      .send({ rows: [{ name: "asha", email: "asha@x.io", role: "EMPLOYEE", designation: "Lead" }], updateExisting: true });
    await app(fake.client).post("/api/users/bulk").send({ rows: [{ name: "Nina New", email: "nina@x.io", role: "EMPLOYEE", probationEndDate: "2027-04-30" }] });
    expect(gate.calls).toBe(0);
  });
});
