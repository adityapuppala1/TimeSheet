/**
 * User Management CSV: every field the edit form has, both ways. The pure rules
 * (services/user-csv.service.ts) and the route (POST /users/bulk) against the in-memory directory.
 *
 *   - Dates are YYYY-MM-DD and real (no 31 February); a bad one fails its row only.
 *   - The birthday is a super admin's: anyone else's file has it dropped with a warning on the row.
 *   - The export's headers read back: export → import gives the same fields.
 *   - Existing people: an error unless "update existing" is on; then details only, under the same
 *     "may act on" rule as PATCH.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import request from "supertest";
import { runInTenant } from "../helpers/tenant-context.js";
import { createUserDirectoryFake, fakeUser } from "../helpers/fake-user-directory.js";

const actor: { id: string; role: string; permissions: string[] } = { id: "founder", role: "SUPER_ADMIN", permissions: ["users:manage"] };

vi.mock("../../src/services/sign-in-people.js", async (real) => ({ ...(await real<object>()), ...(await import("../helpers/sign-in-people.js")).noSignInRecord }));
vi.mock("../../src/middleware/auth.js", async () => {
  const actual = await vi.importActual<typeof import("../../src/middleware/auth.js")>("../../src/middleware/auth.js");
  return {
    ...actual,
    requireAuth: (req: express.Request, _res: express.Response, next: express.NextFunction) => {
      req.user = { id: actor.id, role: actor.role, name: "A", email: "a@x.io", permissions: actor.permissions } as never;
      next();
    }
  };
});
const audit = vi.fn().mockResolvedValue(undefined);
vi.mock("../../src/services/audit.service.js", () => ({ audit: (...args: unknown[]) => audit(...args), auditTx: vi.fn().mockResolvedValue(undefined) }));
const dispatchTransactional = vi.fn().mockResolvedValue({ ok: true });
vi.mock("../../src/services/notify.service.js", () => ({ dispatchTransactional: (...args: unknown[]) => dispatchTransactional(...args) }));
vi.mock("../../src/services/maintenance.service.js", () => ({ getOnlineSeenByUser: vi.fn().mockResolvedValue(new Map()) }));
vi.mock("../../src/services/plan-limits.service.js", () => ({ getEffectiveSeatLimit: vi.fn().mockResolvedValue(100) }));
vi.mock("../../src/services/billing-sync.service.js", () => ({ syncSubscriptionSeats: vi.fn().mockResolvedValue(undefined) }));
// People (HR) off: a date of birth is written as before. With it on, see hr-dob-bypass.test.ts.
vi.mock("../../src/services/hrms-settings.service.js", () => ({ isHrmsModuleOn: vi.fn().mockResolvedValue(false) }));

/** HR checklists (plan 4a D8): the REAL post-commit hook, spied. Each call records whether a transaction was open and how
 *  many user writes had happened. */
const syncSpy = vi.hoisted(() => ({ calls: [] as Array<{ userId: string; inTx: boolean; writes: number }>, inTx: false, writes: () => 0 }));
vi.mock("../../src/services/hr-checklists/checklist-sync.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../src/services/hr-checklists/checklist-sync.js")>();
  return {
    ...real,
    syncHrChecklistSubjectSafely: vi.fn(async (userId: string) => {
      syncSpy.calls.push({ userId, inTx: syncSpy.inTx, writes: syncSpy.writes() });
      return real.syncHrChecklistSubjectSafely(userId);
    })
  };
});

const csv = await import("../../src/services/user-csv.service.js");
const { userRouter } = await import("../../src/controllers/user.controller.js");
const { errorHandler } = await import("../../src/middleware/error.js");

/** The users router behind a tenant context, for supertest. One copy for every describe below. */
function usersApp(client: Parameters<typeof runInTenant>[0]) {
  const server = express();
  server.use(express.json());
  server.use((req, res, next) => runInTenant(client, async () => next(), "org-1").catch(next));
  server.use("/api/users", userRouter);
  server.use(errorHandler);
  return request(server);
}

const ctx = (actorRole: string) => ({ actorRole, today: "2026-12-10" });
const valid = { name: "Rahul Verma", email: "rahul@x.io", role: "EMPLOYEE" };

describe("looksLikeEmail (the no-backtracking email check)", () => {
  it("agrees with the old pattern on the cases that matter", () => {
    const old = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    for (const s of ["a@b.co", "first.last@sub.example.org", "a@b.c.", "a@.bc", "a@bc.", "@b.co", "a@@b.co", "a b@c.de", "a@b", "", "x@y.z"]) {
      expect(csv.looksLikeEmail(s), s).toBe(old.test(s));
    }
    expect(csv.looksLikeEmail(`${"a".repeat(186)}@b.com`)).toBe(false);
  });
});

describe("one row", () => {
  it("takes every field the edit form has, under the export's headers or the template's keys", () => {
    const check = csv.checkUserCsvRow(
      {
        "Full name": "Rahul Verma",
        "E-mail": "rahul@x.io",
        Role: "team lead",
        Status: "Pending verification",
        Designation: "Backend Engineer",
        managerEmail: "mgr@x.io",
        "Employee ID": "EMP-7",
        Phone: "+65 8123 4567",
        "Employment type": "part-time",
        Site: "Chennai",
        "Join date": "2021-02-28",
        DOB: "1990-12-24",
        GitHub: "@rahulv",
        "Face verification": "Required",
        Online: "Offline",
        "Some column we never heard of": "ignored"
      },
      ctx("SUPER_ADMIN")
    );
    expect(check.errors).toEqual([]);
    expect(check.row).toEqual({
      name: "Rahul Verma",
      email: "rahul@x.io",
      role: "TEAM_LEAD",
      status: "PENDING_VERIFICATION",
      designation: "Backend Engineer",
      managerEmail: "mgr@x.io",
      employeeCode: "EMP-7",
      phoneNumber: "+6581234567",
      employmentType: "PART_TIME",
      workSite: "Chennai",
      joinDate: "2021-02-28",
      dateOfBirth: "1990-12-24",
      githubUsername: "rahulv",
      faceVerificationRequired: true
    });
  });

  it("reads gender in the spellings HR files use, and refuses anything else (7.6)", () => {
    const one = (value: string) => csv.checkUserCsvRow({ Name: "Asha", Email: "a@x.io", Role: "employee", Gender: value }, ctx("ADMIN"));
    expect(one("F").errors).toEqual([]);
    expect(one("F").row?.gender).toBe("FEMALE");
    expect(one("female").row?.gender).toBe("FEMALE");
    expect(one("Male").row?.gender).toBe("MALE");
    expect(one("m").row?.gender).toBe("MALE");
    expect(one("Other").row?.gender).toBe("OTHER");
    expect(csv.checkUserCsvRow({ Name: "Asha", Email: "a@x.io", Role: "employee", Sex: "M" }, ctx("ADMIN")).row?.gender).toBe("MALE");
    expect(one("unknown").errors.join(" ")).toMatch(/Unknown gender/);
    expect(csv.profileData({ name: "A", email: "a@x.io", role: "EMPLOYEE", gender: "FEMALE" }, undefined)).toEqual({ gender: "FEMALE" });
  });

  it("refuses dates that are not real or not YYYY-MM-DD, and a birthday in the future", () => {
    for (const joinDate of ["2026-02-30", "10/12/2021", "2021-13-01", "1899-12-31"]) {
      const check = csv.checkUserCsvRow({ ...valid, joinDate }, ctx("SUPER_ADMIN"));
      expect(check.row).toBeNull();
      expect(check.errors.join(" ")).toMatch(/Join date .* not a real date/);
    }
    expect(csv.checkUserCsvRow({ ...valid, dateOfBirth: "2027-01-01" }, ctx("SUPER_ADMIN")).errors).toContain("Date of birth cannot be in the future.");
    expect(csv.checkUserCsvRow({ ...valid, joinDate: "2024-02-29" }, ctx("SUPER_ADMIN")).errors).toEqual([]);
  });

  it("drops a birthday from anyone but a super admin, with a warning, and keeps the rest of the row", () => {
    const check = csv.checkUserCsvRow({ ...valid, dateOfBirth: "1990-12-24", joinDate: "2021-01-01" }, ctx("ADMIN"));
    expect(check.errors).toEqual([]);
    expect(check.row).not.toHaveProperty("dateOfBirth");
    expect(check.row?.joinDate).toBe("2021-01-01");
    expect(check.warnings.join(" ")).toMatch(/only a super admin/);
  });

  it("refuses an unknown role, status, employment type and phone, each by name", () => {
    const check = csv.checkUserCsvRow({ ...valid, role: "OWNER", status: "GONE", employmentType: "FREELANCE", phoneNumber: "98765" }, ctx("SUPER_ADMIN"));
    expect(check.row).toBeNull();
    expect(check.errors).toHaveLength(4);
  });

  it("flags a repeated email or employee ID inside one file", () => {
    const rows = [
      { ...valid, employeeCode: "E1" },
      { ...valid, email: "RAHUL@x.io" },
      { ...valid, email: "other@x.io", employeeCode: "E1" }
    ].map((r) => csv.checkUserCsvRow(r, ctx("ADMIN")).row);
    expect([...csv.duplicateInFile(rows).keys()]).toEqual([1, 2]);
  });
});

describe("export → import", () => {
  const person = {
    name: "Asha Rao",
    email: "asha@x.io",
    role: "MANAGER",
    alsoGrants: "EMPLOYEE",
    status: "ACTIVE",
    designation: "Engineering Manager, Platform",
    managerName: "Boss",
    managerEmail: "boss@x.io",
    employeeCode: "EMP-1",
    phoneNumber: "+919876543210",
    employmentType: "FULL_TIME",
    siteName: "HQ",
    joinDate: new Date("2016-12-11T00:00:00Z"),
    gender: "FEMALE",
    dateOfBirth: new Date("1985-12-29T00:00:00Z"),
    githubUsername: "asharao",
    faceVerificationRequired: false,
    online: true,
    firstLoginAt: null,
    lastLoginAt: new Date("2026-12-01T10:00:00Z")
  };

  /** A minimal RFC 4180 reader, so the round trip goes through real CSV text. */
  function parseLine(line: string): string[] {
    const out: string[] = [];
    let cur = "";
    let quoted = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (quoted) {
        if (ch === '"' && line[i + 1] === '"') {
          cur += '"';
          i++;
        }
        else if (ch === '"') quoted = false;
        else cur += ch;
      } else if (ch === '"') quoted = true;
      else if (ch === ",") {
        out.push(cur);
        cur = "";
      }
      else cur += ch;
    }
    out.push(cur);
    return out;
  }

  async function roundTrip(isSuperAdmin: boolean) {
    const { csvCell } = await import("../../src/utils/csv.js");
    const header = csv.userCsvHeader(isSuperAdmin);
    const text = [header.map(csvCell).join(","), csv.userCsvCells(person, isSuperAdmin).map(csvCell).join(",")];
    const [keys, values] = text.map(parseLine);
    return csv.checkUserCsvRow(Object.fromEntries(keys.map((k, i) => [k, values[i]])), ctx(isSuperAdmin ? "SUPER_ADMIN" : "ADMIN"));
  }

  it("reads back every importable field a super admin's file carries", async () => {
    const check = await roundTrip(true);
    expect(check.errors).toEqual([]);
    expect(check.warnings).toEqual([]);
    expect(check.row).toEqual({
      name: "Asha Rao",
      email: "asha@x.io",
      role: "MANAGER",
      status: "ACTIVE",
      designation: "Engineering Manager, Platform",
      managerEmail: "boss@x.io",
      employeeCode: "EMP-1",
      phoneNumber: "+919876543210",
      employmentType: "FULL_TIME",
      workSite: "HQ",
      joinDate: "2016-12-11",
      gender: "FEMALE",
      dateOfBirth: "1985-12-29",
      githubUsername: "asharao",
      faceVerificationRequired: false
    });
  });

  it("has no birthday column for anyone else", async () => {
    expect(csv.userCsvHeader(false)).not.toContain("Date of birth");
    const check = await roundTrip(false);
    expect(check.row).not.toHaveProperty("dateOfBirth");
    expect(check.row?.joinDate).toBe("2016-12-11");
  });
});

describe("POST /users/bulk", () => {
  let fake: ReturnType<typeof createUserDirectoryFake>;
  beforeEach(() => {
    actor.id = "founder";
    actor.role = "SUPER_ADMIN";
    audit.mockClear();
    dispatchTransactional.mockClear();
    fake = createUserDirectoryFake([
      fakeUser({ id: "founder", roleName: "SUPER_ADMIN" }),
      fakeUser({ id: "admin", roleName: "ADMIN" }),
      fakeUser({ id: "dev", name: "Dev", email: "dev@x.io", roleName: "EMPLOYEE" })
    ]);
  });
  const app = () => usersApp(fake.client);
  const createData = () => fake.raw.user.create.mock.calls.map((c) => (c[0] as { data: Record<string, unknown> }).data);

  it("creates a valid row with its new fields, fails a bad date on its own row, and audits once", async () => {
    const res = await app()
      .post("/api/users/bulk")
      .send({ rows: [{ ...valid, joinDate: "2021-12-10", employeeCode: "E9", employmentType: "INTERN" }, { name: "Bad Date", email: "bad@x.io", role: "EMPLOYEE", joinDate: "2021-02-31" }] });
    expect(res.status).toBe(201);
    expect(res.body.results[0]).toMatchObject({ success: true, action: "created" });
    expect(res.body.results[1]).toMatchObject({ success: false, email: "bad@x.io" });
    expect(res.body.results[1].error).toMatch(/not a real date/);
    expect(createData()).toHaveLength(1);
    expect(createData()[0]).toMatchObject({ joinDate: new Date("2021-12-10T00:00:00Z"), employeeCode: "E9", employmentType: "INTERN" });
    expect(audit).toHaveBeenCalledTimes(1);
    expect(audit.mock.calls[0][1]).toBe("user.bulk_imported");
    expect(audit.mock.calls[0][4]).toMatchObject({ total: 2, created: 1, failed: 1 });
  });

  it("never writes a birthday from an admin's file, and says so on the row", async () => {
    actor.id = "admin";
    actor.role = "ADMIN";
    const res = await app()
      .post("/api/users/bulk")
      .send({ rows: [{ ...valid, dateOfBirth: "1990-12-24" }] });
    expect(res.body.results[0].success).toBe(true);
    expect(res.body.results[0].warnings.join(" ")).toMatch(/only a super admin/);
    expect(createData()[0]).not.toHaveProperty("dateOfBirth");
  });

  it("writes a super admin's birthday, and keeps the date out of the audit row", async () => {
    await app()
      .post("/api/users/bulk")
      .send({ rows: [{ ...valid, dateOfBirth: "1990-12-24" }] });
    expect(createData()[0]).toMatchObject({ dateOfBirth: new Date("1990-12-24T00:00:00Z") });
    expect(JSON.stringify(audit.mock.calls)).not.toContain("1990");
  });

  it("reports an existing email unless asked to update; then fills in details only", async () => {
    const row = { name: "Dev Renamed", email: "dev@x.io", role: "MANAGER", joinDate: "2020-05-04", designation: "Staff Engineer" };
    const first = await app().post("/api/users/bulk").send({ rows: [row] });
    expect(first.body.results[0]).toMatchObject({ success: false });
    expect(first.body.results[0].error).toMatch(/already exists/);
    expect(fake.raw.user.update).not.toHaveBeenCalled();

    const second = await app().post("/api/users/bulk").send({ rows: [row], updateExisting: true });
    expect(second.body.results[0]).toMatchObject({ success: true, action: "updated", userId: "dev" });
    expect(second.body.results[0].warnings.join(" ")).toMatch(/name, role .* not changed/);
    const data = (fake.raw.user.update.mock.calls[0][0] as { data: Record<string, unknown> }).data;
    expect(data).toEqual({ designation: "Staff Engineer", joinDate: new Date("2020-05-04T00:00:00Z") });
    expect(fake.byId("dev")).toMatchObject({ name: "Dev", roleName: "EMPLOYEE" });
    expect(dispatchTransactional).not.toHaveBeenCalled(); // no welcome mail for an update
  });

  it("lets an admin update nobody they could not edit by hand: a super admin's row is refused", async () => {
    actor.id = "admin";
    actor.role = "ADMIN";
    const res = await app()
      .post("/api/users/bulk")
      .send({ rows: [{ name: "founder", email: "founder@x.io", role: "SUPER_ADMIN", designation: "Owner" }], updateExisting: true });
    expect(res.body.results[0]).toMatchObject({ success: false });
    expect(res.body.results[0].error).toMatch(/super admin/i);
    expect(fake.raw.user.update).not.toHaveBeenCalled();
  });
});

describe("the Department column", () => {
  it("is read under its header and aliases, trimmed, and written by the export", () => {
    for (const header of ["Department", "department", "Dept", "Team"]) {
      const check = csv.checkUserCsvRow({ ...valid, [header]: "  Engineering  " }, ctx("ADMIN"));
      expect(check.row?.department, header).toBe("Engineering");
    }
    expect(csv.userCsvHeader(false)).toContain("Department");
    const person = { name: "A", email: "a@x.io", role: "EMPLOYEE", alsoGrants: "", status: "ACTIVE", designation: null, department: "Finance", managerName: null, managerEmail: null, employeeCode: null, phoneNumber: null, employmentType: null, siteName: null, joinDate: null, githubUsername: null, faceVerificationRequired: false, online: false, firstLoginAt: null, lastLoginAt: null };
    const header = csv.userCsvHeader(false);
    expect(csv.userCsvCells(person, false)[header.indexOf("Department")]).toBe("Finance");
    expect(csv.profileData(csv.checkUserCsvRow({ ...valid, Department: "Ops" }, ctx("ADMIN")).row!, undefined)).toMatchObject({ department: "Ops" });
  });

  it("refuses a department over 80 characters, on that row only", () => {
    const check = csv.checkUserCsvRow({ ...valid, Department: "x".repeat(81) }, ctx("ADMIN"));
    expect(check.row).toBeNull();
    expect(check.errors.join(" ")).toMatch(/Department is too long \(80/);
    expect(csv.checkUserCsvRow({ ...valid, Department: "x".repeat(80) }, ctx("ADMIN")).row?.department).toHaveLength(80);
  });
});

describe("cleanProfileFields (the dialog uses the CSV's rules)", () => {
  it("trims, normalises the phone, clears on empty, and leaves absent keys out", () => {
    expect(csv.cleanProfileFields({ department: " Ops ", employeeCode: " E1 ", phoneNumber: "+1 415 555 2671" })).toEqual({
      data: { department: "Ops", employeeCode: "E1", phoneNumber: "+14155552671" },
      errors: []
    });
    expect(csv.cleanProfileFields({ department: "", employeeCode: null, phoneNumber: "  " }).data).toEqual({ department: null, employeeCode: null, phoneNumber: null });
    expect(csv.cleanProfileFields({}).data).toEqual({});
  });

  it("answers with the CSV's own messages", () => {
    const { errors } = csv.cleanProfileFields({ department: "d".repeat(81), employeeCode: "e".repeat(65), phoneNumber: "not a phone" });
    expect(errors).toHaveLength(3);
    expect(errors.join(" ")).toMatch(/Department is too long/);
    expect(errors.join(" ")).toMatch(/Employee ID is too long/);
    expect(errors.join(" ")).toMatch(/^.*Phone: /m);
  });
});

describe("PATCH /users/:id and POST /users: department, employee ID and phone", () => {
  let fake: ReturnType<typeof createUserDirectoryFake>;
  beforeEach(() => {
    actor.id = "founder";
    actor.role = "SUPER_ADMIN";
    actor.permissions = ["users:manage"];
    audit.mockClear();
    fake = createUserDirectoryFake([
      fakeUser({ id: "founder", roleName: "SUPER_ADMIN" }),
      fakeUser({ id: "admin", roleName: "ADMIN" }),
      fakeUser({ id: "dev", name: "Dev", email: "dev@x.io", roleName: "EMPLOYEE" })
    ]);
    // employeeCode "TAKEN" belongs to someone other than whoever is asked about.
    (fake.raw.user as Record<string, unknown>).findFirst = vi.fn(async ({ where }: { where: { employeeCode?: string } }) => (where.employeeCode === "TAKEN" ? { id: "other" } : null));
  });
  const app = () => usersApp(fake.client);
  const updateData = () => (fake.raw.user.update.mock.calls[0][0] as { data: Record<string, unknown> }).data;

  it("saves cleaned values and audits the update", async () => {
    const res = await app().patch("/api/users/dev").send({ department: " Engineering ", employeeCode: " E-42 ", phoneNumber: "+44 20 7946 0958" });
    expect(res.status).toBe(200);
    expect(updateData()).toMatchObject({ department: "Engineering", employeeCode: "E-42", phoneNumber: "+442079460958" });
    expect(audit.mock.calls.find((c) => c[1] === "user.updated")).toBeTruthy();
  });

  it("clears with an empty value", async () => {
    await app().patch("/api/users/dev").send({ department: "", employeeCode: "", phoneNumber: null });
    expect(updateData()).toMatchObject({ department: null, employeeCode: null, phoneNumber: null });
  });

  it("refuses a bad phone, an overlong department or employee ID with 422, and writes nothing", async () => {
    for (const body of [{ phoneNumber: "call me maybe" }, { department: "d".repeat(81) }, { employeeCode: "e".repeat(65) }]) {
      const res = await app().patch("/api/users/dev").send(body);
      expect(res.status, JSON.stringify(body)).toBe(422);
    }
    expect(fake.raw.user.update).not.toHaveBeenCalled();
  });

  it("refuses an employee ID someone else already has with 409, on update and on create", async () => {
    expect((await app().patch("/api/users/dev").send({ employeeCode: "TAKEN" })).status).toBe(409);
    expect(fake.raw.user.update).not.toHaveBeenCalled();
    const created = await app().post("/api/users").send({ name: "New Person", email: "new@x.io", role: "EMPLOYEE", employeeCode: "TAKEN" });
    expect(created.status).toBe(409);
    expect(fake.raw.user.create).not.toHaveBeenCalled();
  });

  it("maps a unique-index race on the write to the same 409", async () => {
    fake.raw.user.update.mockRejectedValueOnce(Object.assign(new Error("unique"), { code: "P2002" }));
    expect((await app().patch("/api/users/dev").send({ employeeCode: "E-7" })).status).toBe(409);
  });

  it("invite: creates with department, employee ID and phone", async () => {
    const res = await app().post("/api/users").send({ name: "New Person", email: "new@x.io", role: "EMPLOYEE", department: "Sales", employeeCode: "E-9", phoneNumber: "+1 415 555 2671" });
    expect(res.status).toBe(201);
    expect((fake.raw.user.create.mock.calls[0][0] as { data: Record<string, unknown> }).data).toMatchObject({ department: "Sales", employeeCode: "E-9", phoneNumber: "+14155552671" });
  });

  it("RBAC: no USERS_MANAGE is a 403 and nothing is written", async () => {
    actor.id = "dev";
    actor.role = "EMPLOYEE";
    actor.permissions = [];
    expect((await app().patch("/api/users/dev").send({ employeeCode: "E-1", phoneNumber: "+14155552671", department: "X" })).status).toBe(403);
    expect((await app().post("/api/users").send({ name: "New Person", email: "new@x.io", role: "EMPLOYEE", employeeCode: "E-1" })).status).toBe(403);
    expect(fake.raw.user.update).not.toHaveBeenCalled();
    expect(fake.raw.user.create).not.toHaveBeenCalled();
  });

  it("RBAC: an admin cannot edit a super admin's employee ID or phone", async () => {
    actor.id = "admin";
    actor.role = "ADMIN";
    const res = await app().patch("/api/users/founder").send({ employeeCode: "E-1", phoneNumber: "+14155552671" });
    expect(res.status).toBe(403);
    expect(fake.raw.user.update).not.toHaveBeenCalled();
  });
});

describe("PATCH /users/:id: what the user.updated audit row keeps", () => {
  let fake: ReturnType<typeof createUserDirectoryFake>;
  beforeEach(() => {
    actor.id = "founder";
    actor.role = "SUPER_ADMIN";
    actor.permissions = ["users:manage"];
    audit.mockClear();
    fake = createUserDirectoryFake([fakeUser({ id: "founder", roleName: "SUPER_ADMIN" }), fakeUser({ id: "dev", name: "Dev", email: "dev@x.io", roleName: "EMPLOYEE" })]);
  });
  const auditedPatch = () => audit.mock.calls.find((c) => c[1] === "user.updated")?.[4] as Record<string, unknown>;

  it("records that HR fields changed, never their values (audit rows are read far more widely than a profile)", async () => {
    const res = await usersApp(fake.client).patch("/api/users/dev").send({
      designation: "Engineer",
      dateOfBirth: "1990-04-02",
      gender: "FEMALE",
      probationEndDate: "2027-01-31",
      lastWorkingDate: "2027-03-31",
      employmentType: "CONTRACT",
      workMode: null
    });
    expect(res.status).toBe(200);
    const meta = auditedPatch();
    expect(meta).toEqual({
      designation: "Engineer",
      dateOfBirthSet: true,
      genderSet: true,
      probationEndDateSet: true,
      lastWorkingDateSet: true,
      employmentTypeSet: true,
      workModeSet: false
    });
    const serialized = JSON.stringify(meta);
    for (const secret of ["1990-04-02", "FEMALE", "2027-01-31", "2027-03-31", "CONTRACT"]) expect(serialized).not.toContain(secret);
  });

  it("keeps only known patch fields: an unknown body key never reaches the audit row", async () => {
    // validate() discards its parse, so the raw body (extra keys and all) is what the handler sees.
    const res = await usersApp(fake.client).patch("/api/users/dev").send({ designation: "Lead", salary: 123456, notes: "private" });
    expect(res.status).toBe(200);
    expect(auditedPatch()).toEqual({ designation: "Lead" });
  });
});

describe("HR checklists: the post-commit subject sync (plan 4a D8)", () => {
  const ID = {
    dev: "0b6c2a1e-1111-4a1a-8a1a-000000000001",
    lead: "0b6c2a1e-1111-4a1a-8a1a-000000000002",
    boss: "0b6c2a1e-1111-4a1a-8a1a-000000000003"
  };
  let fake: ReturnType<typeof createUserDirectoryFake>;
  let findOpenRuns: ReturnType<typeof vi.fn>;
  let logged: string[];
  beforeEach(() => {
    actor.id = "founder";
    actor.role = "SUPER_ADMIN";
    actor.permissions = ["users:manage"];
    audit.mockClear();
    fake = createUserDirectoryFake([
      fakeUser({ id: "founder", roleName: "SUPER_ADMIN" }),
      fakeUser({ id: ID.dev, name: "Dev", email: "dev@x.io", roleName: "EMPLOYEE", managerId: ID.boss }),
      fakeUser({ id: ID.lead, name: "Lead", email: "lead@x.io", roleName: "MANAGER" }),
      fakeUser({ id: ID.boss, name: "Boss", email: "boss@x.io", roleName: "MANAGER" })
    ]);
    // The person has no open checklist: the sync's one read answers nothing to do.
    findOpenRuns = vi.fn(async () => []);
    (fake.raw as Record<string, unknown>).hrChecklistRun = { findMany: findOpenRuns };
    const transaction = fake.raw.$transaction;
    (fake.raw as Record<string, unknown>).$transaction = vi.fn(async (...args: unknown[]) => {
      syncSpy.inTx = true;
      try {
        return await (transaction as (...a: unknown[]) => Promise<unknown>)(...args);
      } finally {
        syncSpy.inTx = false;
      }
    });
    syncSpy.calls = [];
    syncSpy.inTx = false;
    syncSpy.writes = () => fake.raw.user.update.mock.calls.length;
    logged = [];
    vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
      logged.push(args.map(String).join(" "));
    });
  });
  const app = () => usersApp(fake.client);

  it("a PATCH with joinDate or managerId calls the sync once after the transaction committed; one without them never calls it; a sync failure still returns 200", async () => {
    for (const body of [{ joinDate: "2026-12-19" }, { managerId: ID.lead }, { managerId: null }, { joinDate: null, designation: "Engineer" }]) {
      syncSpy.calls = [];
      const writesBefore = fake.raw.user.update.mock.calls.length;
      const res = await app().patch(`/api/users/${ID.dev}`).send(body);
      expect(res.status, JSON.stringify(body)).toBe(200);
      // Once, for the person, after their row was written and outside any transaction.
      expect(syncSpy.calls, JSON.stringify(body)).toEqual([{ userId: ID.dev, inTx: false, writes: writesBefore + 1 }]);
    }
    expect(findOpenRuns).toHaveBeenCalledTimes(4);

    syncSpy.calls = [];
    expect((await app().patch(`/api/users/${ID.dev}`).send({ designation: "Lead Engineer", department: "Test" })).status).toBe(200);
    expect(syncSpy.calls).toEqual([]);

    // The sync fails: the save stands, and the log line carries the id and a code only.
    findOpenRuns.mockRejectedValueOnce(Object.assign(new Error("Lost connection reading Dev (dev@x.io)"), { code: "P1001" }));
    const res = await app().patch(`/api/users/${ID.dev}`).send({ joinDate: "2026-12-20" });
    expect(res.status).toBe(200);
    expect((fake.raw.user.update.mock.calls.at(-1)![0] as { data: Record<string, unknown> }).data).toMatchObject({ joinDate: new Date("2026-12-20T00:00:00Z") });
    expect(logged).toContain(`[hr-checklist-sync] ${ID.dev}: P1001`);
    expect(logged.join("\n")).not.toMatch(/dev@x\.io|Lost connection/);
  });

  it("a refused PATCH never syncs", async () => {
    // A manager who reports to the person: a loop, refused before anything is written.
    fake.byId(ID.lead)!.managerId = ID.dev;
    const res = await app().patch(`/api/users/${ID.dev}`).send({ managerId: ID.lead, joinDate: "2026-12-19" });
    expect(res.status).toBe(422);
    expect(syncSpy.calls).toEqual([]);
  });

  it("an import that changes a join date or a manager calls the sync for that person after the write", async () => {
    const joinOnly = await app()
      .post("/api/users/bulk")
      .send({ rows: [{ name: "Dev", email: "dev@x.io", role: "EMPLOYEE", joinDate: "2026-12-19" }], updateExisting: true });
    expect(joinOnly.body.results[0]).toMatchObject({ success: true, action: "updated" });
    expect(syncSpy.calls).toEqual([{ userId: ID.dev, inTx: false, writes: 1 }]);

    // Details without a join date or a manager: no sync.
    syncSpy.calls = [];
    await app()
      .post("/api/users/bulk")
      .send({ rows: [{ name: "Dev", email: "dev@x.io", role: "EMPLOYEE", designation: "Engineer" }], updateExisting: true });
    expect(syncSpy.calls).toEqual([]);

    // A new manager in pass 2: synced after the link is written.
    syncSpy.calls = [];
    const writes = fake.raw.user.update.mock.calls.length;
    const linked = await app()
      .post("/api/users/bulk")
      .send({ rows: [{ name: "Dev", email: "dev@x.io", role: "EMPLOYEE", managerEmail: "lead@x.io" }], updateExisting: true });
    expect(linked.body.results[0]).toMatchObject({ success: true });
    expect(linked.body.results[0].error).toBeUndefined();
    expect(fake.byId(ID.dev)!.managerId).toBe(ID.lead);
    expect(syncSpy.calls).toEqual([{ userId: ID.dev, inTx: false, writes: writes + 1 }]);

    // The same manager again links nothing, so nothing is synced.
    syncSpy.calls = [];
    await app()
      .post("/api/users/bulk")
      .send({ rows: [{ name: "Dev", email: "dev@x.io", role: "EMPLOYEE", managerEmail: "lead@x.io" }], updateExisting: true });
    expect(syncSpy.calls).toEqual([]);

    // A failing sync never fails the row.
    syncSpy.calls = [];
    findOpenRuns.mockRejectedValueOnce(Object.assign(new Error("busy"), { code: "HR_REQUEST_BUSY" }));
    const failed = await app()
      .post("/api/users/bulk")
      .send({ rows: [{ name: "Dev", email: "dev@x.io", role: "EMPLOYEE", joinDate: "2026-12-21" }], updateExisting: true });
    expect(failed.body.results[0]).toMatchObject({ success: true, action: "updated" });
    expect(failed.body.results[0].error).toBeUndefined();
    expect(logged).toContain(`[hr-checklist-sync] ${ID.dev}: HR_REQUEST_BUSY`);
  });
});
