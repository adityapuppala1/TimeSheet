/**
 * HRMS phase 2 (plan 2 Task 2): services/hr-profile/profile.service.ts against the in-memory tenant
 * of tests/helpers/hr-change-world.ts, through the REAL tenant context (runInTenant), so every AAD
 * org id comes from requireTenantContext() as in production.
 *
 * The HRMS gate and status are mocked with a mutable core switch (1a's gate has its own tests);
 * getHrKeyRing is wrapped so one test can take the ring away. Invented, masked data only.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppError } from "../../src/middleware/error.js";
import { addHrUser, emptyHrWorld, hrWorldClient, permissionsOf, seedHrRoles, setFallback, type HrChangeWorld } from "../helpers/hr-change-world.js";
import { runInTenant } from "../helpers/tenant-context.js";

const gate = vi.hoisted(() => ({ coreOn: true, keysMissing: false }));

vi.mock("../../src/services/hrms-settings.service.js", async () => {
  const { AppError: Err } = await import("../../src/middleware/error.js");
  const status = () => ({
    entitled: { core: true, documents: false, onboarding: false, offboarding: false, payroll: false },
    enabled: { core: gate.coreOn, documents: false, onboarding: false, offboarding: false, payroll: false },
    documentStorageMb: 0
  });
  return {
    assertHrmsModuleEnabled: vi.fn(async () => {
      if (!gate.coreOn) throw new Err(403, "People (HR) is switched off for this workspace.", { code: "HRMS_MODULE_OFF" });
      return status();
    }),
    getHrmsStatus: vi.fn(async () => status()),
    getHrmsSettings: vi.fn(async () => ({ checkerFallbackToSuperAdmin: false }))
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

const svc = await import("../../src/services/hr-profile/profile.service.js");
const { profileAad, bankDisplay } = await import("../../src/services/hr-profile/profile-fields.js");
const { encryptHrField } = await import("../../src/utils/hr-crypto.js");

const ORG = "org-1";
const PAN = "ABCDE1234F";
const UAN = "100200300400";
const ACCOUNT = "000123456789";
const LEGAL = "Asha Kumari Test";
const DOB = "1990-05-14";
const BANK = { accountNumber: ACCOUNT, ifsc: "TEST0001234", bankName: "Test Bank", accountHolderName: "Asha Kumari" };
const DAY_MS = 24 * 60 * 60 * 1000;

let world: HrChangeWorld;
let client: Record<string, any>;
let calls: string[];
let raw: Array<{ sql: string; values: unknown[] }>;

const actor = (id: string, role: string, extra: string[] = []) => ({ id, role, permissions: [...permissionsOf(role), ...extra], ip: "10.0.0.9" });
const OWNER = () => actor("asha", "EMPLOYEE");
const HR = () => actor("hal", "HR");
const HR_ADMIN = () => actor("hana", "HR_ADMIN");
const OTHER = () => actor("eve", "EMPLOYEE");
const run = <T>(fn: () => Promise<T>) => runInTenant(client as never, fn, ORG);

async function refusedWith(p: Promise<unknown>): Promise<AppError> {
  const error = await p.then(
    () => null,
    (e: unknown) => e
  );
  expect(error, "expected a refusal").toBeInstanceOf(AppError);
  return error as AppError;
}

/** A full profile for Asha, sealed the way the handler (Task 3) writes it. */
function seedAshaProfile(over: Record<string, unknown> = {}) {
  world.employeeProfile.push({
    userId: "asha",
    personalEmail: "asha.personal@example.test",
    currentAddress: { line1: "1 Test Street", line2: null, city: "Testville", state: null, postalCode: "000000", country: "India" },
    permanentAddress: null,
    emergencyContacts: [{ name: "Ravi Test", relationship: "Brother", phone: "+919876543210" }],
    bloodGroup: "O+",
    maritalStatus: "SINGLE",
    nationality: "Indian",
    noticePeriodDays: 30,
    legalName: LEGAL,
    panEnc: encryptHrField(PAN, profileAad(ORG, "asha", "pan")),
    panLast4: PAN.slice(-4),
    aadhaarLast4: "7071",
    uanEnc: encryptHrField(UAN, profileAad(ORG, "asha", "uan")),
    uanLast4: UAN.slice(-4),
    bankAccountEnc: encryptHrField(ACCOUNT, profileAad(ORG, "asha", "bankAccount")),
    bankAccountLast4: ACCOUNT.slice(-4),
    bankAccountIdx: null,
    bankIfsc: BANK.ifsc,
    bankName: BANK.bankName,
    accountHolderName: BANK.accountHolderName,
    previousWorkEmail: null,
    workEmailChangedAt: null,
    updatedById: "hal",
    createdAt: new Date("2026-12-01T00:00:00Z"),
    updatedAt: new Date("2026-12-01T00:00:00Z"),
    ...over
  });
}

function pendingRequest(field: string, over: Record<string, unknown> = {}) {
  world.hrChangeRequest.push({
    id: `req-${field}-${world.hrChangeRequest.length}`,
    kind: "PROFILE_SENSITIVE",
    subjectUserId: "asha",
    makerId: "asha",
    field,
    fieldLabel: field,
    status: "PENDING",
    pendingKey: `PROFILE_SENSITIVE:asha:${field}`,
    createdAt: new Date(),
    expiresAt: new Date(Date.now() + 7 * DAY_MS),
    ...over
  });
}

beforeEach(() => {
  world = emptyHrWorld();
  seedHrRoles(world);
  setFallback(world, false);
  gate.coreOn = true;
  gate.keysMissing = false;
  ({ client, calls, raw } = hrWorldClient(world));
  addHrUser(world, {
    id: "asha",
    role: "EMPLOYEE",
    name: "Asha Test",
    email: "asha@example.test",
    employeeCode: "E-001",
    designation: "Engineer",
    department: "Platform",
    joinDate: new Date("2024-04-01T00:00:00Z"),
    phoneNumber: "+919800000001",
    dateOfBirth: new Date(`${DOB}T00:00:00Z`)
  });
  addHrUser(world, { id: "hal", role: "HR", name: "Hal HR", employeeCode: "E-002" });
  addHrUser(world, { id: "hana", role: "HR_ADMIN", name: "Hana Admin", employeeCode: "E-003" });
  addHrUser(world, { id: "eve", role: "EMPLOYEE", name: "Eve Other", employeeCode: "E-004" });
  addHrUser(world, { id: "bot", role: "EMPLOYEE", name: "Asha Bot", isAgent: true });
  addHrUser(world, { id: "gone", role: "EMPLOYEE", name: "Asha Gone", deletedAt: new Date("2026-01-01T00:00:00Z") });
  addHrUser(world, { id: "ivy", role: "EMPLOYEE", name: "Ivy Inactive", status: "INACTIVE" });
});

afterEach(() => {
  vi.clearAllMocks();
});

describe("getHrProfileView", () => {
  it("the owner's view masks the sensitive fields; no plaintext of PAN, UAN, account, legal name or DOB appears in JSON.stringify(view)", async () => {
    seedAshaProfile();
    const view = await run(() => svc.getHrProfileView(OWNER(), "asha"));
    expect(view.sensitive).toEqual({
      legalName: { masked: "XXXXTest", pending: false },
      dateOfBirth: { masked: "XXXX-05-14", pending: false },
      pan: { masked: "XXXX234F", pending: false },
      aadhaarLast4: { masked: "XXXX71", pending: false },
      uan: { masked: "XXXX0400", pending: false },
      esiNumber: { masked: null, pending: false },
      bank: { masked: "XXXX6789", pending: false }
    });
    const json = JSON.stringify(view);
    for (const secret of [PAN, UAN, ACCOUNT, LEGAL, DOB, BANK.ifsc, BANK.bankName, BANK.accountHolderName, "7071"]) {
      expect(json, secret).not.toContain(secret);
    }
    // The ciphertext columns never reach a view either.
    expect(json).not.toMatch(/v1:[\w-]+:[\w-]+:/);
    expect(view.can).toEqual({ edit: true, editNoticePeriod: false, requestChange: true, reveal: true });
    expect(view).toMatchObject({
      userId: "asha",
      name: "Asha Test",
      workEmail: "asha@example.test",
      employeeCode: "E-001",
      joinDate: "2024-04-01",
      personalEmail: "asha.personal@example.test",
      bloodGroup: "O+",
      noticePeriodDays: 30,
      moduleEnabled: true,
      updatedAt: "2026-12-01T00:00:00.000Z"
    });
    expect(view.emergencyContacts).toHaveLength(1);
  });

  it("hr:view without hr:sensitive:view sees the same masks and can.reveal false", async () => {
    seedAshaProfile();
    const mine = await run(() => svc.getHrProfileView(OWNER(), "asha"));
    const hr = await run(() => svc.getHrProfileView(HR(), "asha"));
    expect(hr.sensitive).toEqual(mine.sensitive);
    expect(hr.can).toEqual({ edit: true, editNoticePeriod: true, requestChange: true, reveal: false });
    const admin = await run(() => svc.getHrProfileView(HR_ADMIN(), "asha"));
    expect(admin.sensitive).toEqual(mine.sensitive);
    expect(admin.can.reveal).toBe(true);
  });

  it("via 'hr' (the /people routes) drops the owner shortcut: HR's own row offers only what HR's keys allow", async () => {
    // hal holds hr:view + hr:manage but not hr:sensitive:view.
    const mine = await run(() => svc.getHrProfileView(HR(), "hal"));
    expect(mine.can).toEqual({ edit: true, editNoticePeriod: false, requestChange: true, reveal: true });
    const viaHr = await run(() => svc.getHrProfileView(HR(), "hal", "hr"));
    expect(viaHr.can).toEqual({ edit: true, editNoticePeriod: false, requestChange: true, reveal: false });
    // A holder of hr:view alone, on their own row through /people: nothing the hr:manage /
    // hr:sensitive:view gates would refuse.
    const viewOnly = { id: "eve", role: "EMPLOYEE", permissions: ["hr:view"], ip: "10.0.0.9" };
    const selfView = await run(() => svc.getHrProfileView(viewOnly, "eve", "hr"));
    expect(selfView.can).toEqual({ edit: false, editNoticePeriod: false, requestChange: false, reveal: false });
    // Someone else's row is the same either way.
    const other = await run(() => svc.getHrProfileView(HR_ADMIN(), "asha", "hr"));
    expect(other.can).toEqual((await run(() => svc.getHrProfileView(HR_ADMIN(), "asha"))).can);
    // The save's returned view follows the same route family.
    const saved = await run(() => svc.updateHrProfile(HR(), "hal", { bloodGroup: "A+" }, "hr"));
    expect(saved.can.reveal).toBe(false);
  });

  it("a third user (no hr:view, not the owner) gets 404, the same as an unknown id", async () => {
    seedAshaProfile();
    const third = await refusedWith(run(() => svc.getHrProfileView(OTHER(), "asha")));
    const unknown = await refusedWith(run(() => svc.getHrProfileView(HR(), "nobody")));
    for (const e of [third, unknown]) {
      expect(e.statusCode).toBe(404);
      expect(e.code).toBe("HR_PERSON_NOT_FOUND");
      expect(e.message).toBe("Person not found");
    }
    // An AI agent and a deleted user are not people with an HR record.
    expect((await refusedWith(run(() => svc.getHrProfileView(HR(), "bot")))).code).toBe("HR_PERSON_NOT_FOUND");
    expect((await refusedWith(run(() => svc.getHrProfileView(HR(), "gone")))).code).toBe("HR_PERSON_NOT_FOUND");
    // A re-cased id is still the owner (B1: the database's canonical id is compared).
    const view = await run(() => svc.getHrProfileView(OWNER(), "ASHA"));
    expect(view.userId).toBe("asha");
  });

  it("a person with no profile row reads as all-null, with emergencyContacts []", async () => {
    const view = await run(() => svc.getHrProfileView(HR(), "eve"));
    expect(view.emergencyContacts).toEqual([]);
    expect(view.personalEmail).toBeNull();
    expect(view.currentAddress).toBeNull();
    expect(view.noticePeriodDays).toBeNull();
    expect(view.updatedAt).toBeNull();
    for (const s of Object.values(view.sensitive)) expect(s).toEqual({ masked: null, pending: false });
  });

  it("pending is true only for a field with an unexpired PENDING PROFILE_SENSITIVE request", async () => {
    seedAshaProfile();
    pendingRequest("pan");
    pendingRequest("uan", { expiresAt: new Date(Date.now() - 1000) });
    pendingRequest("bank", { status: "APPROVED", pendingKey: null });
    pendingRequest("legalName", { kind: "LWD_CHANGE", pendingKey: "LWD_CHANGE:asha:legalName" });
    pendingRequest("aadhaarLast4", { subjectUserId: "eve", pendingKey: "PROFILE_SENSITIVE:eve:aadhaarLast4" });
    const view = await run(() => svc.getHrProfileView(OWNER(), "asha"));
    const pending = Object.fromEntries(Object.entries(view.sensitive).map(([k, v]) => [k, v.pending]));
    expect(pending).toEqual({ legalName: false, dateOfBirth: false, pan: true, aadhaarLast4: false, uan: false, esiNumber: false, bank: false });
  });
});

describe("updateHrProfile", () => {
  it("saves low-risk fields, normalises emergency phones to E.164, and audits field names only, no values", async () => {
    const view = await run(() =>
      svc.updateHrProfile(OWNER(), "asha", {
        personalEmail: "  Asha.Personal@Example.TEST ",
        emergencyContacts: [{ name: "Ravi Test", relationship: "Brother", phone: "+91 98765 43210" }],
        bloodGroup: "B+",
        currentAddress: { line1: "1 Test Street", line2: "", city: "Testville", state: null, postalCode: null, country: "India" }
      })
    );
    expect(view.personalEmail).toBe("asha.personal@example.test");
    expect(view.emergencyContacts).toEqual([{ name: "Ravi Test", relationship: "Brother", phone: "+919876543210" }]);
    expect(view.bloodGroup).toBe("B+");
    expect(view.currentAddress).toEqual({ line1: "1 Test Street", line2: null, city: "Testville", state: null, postalCode: null, country: "India" });

    const row = world.employeeProfile.find((r) => r.userId === "asha");
    expect(row?.updatedById).toBe("asha");
    expect(row?.emergencyContacts).toEqual([{ name: "Ravi Test", relationship: "Brother", phone: "+919876543210" }]);

    const audits = world.auditLog.filter((a) => a.action === "hr.profile_updated");
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({ actorId: "asha", entity: "EmployeeProfile", entityId: "asha", ipAddress: "10.0.0.9" });
    expect(audits[0].metadata).toEqual({ subjectUserId: "asha", fields: ["bloodGroup", "currentAddress", "emergencyContacts", "personalEmail"] });
    const json = JSON.stringify(audits[0]);
    for (const value of ["asha.personal", "Ravi", "9876543210", "Test Street", "B+"]) expect(json, value).not.toContain(value);
  });

  it("refuses an emergency phone without a country code with a fixed message, and writes nothing", async () => {
    const e = await refusedWith(run(() => svc.updateHrProfile(OWNER(), "asha", { emergencyContacts: [{ name: "Ravi Test", relationship: "Brother", phone: "81234 00000" }] })));
    expect(e.statusCode).toBe(422);
    expect(e.code).toBe("HR_PHONE_INVALID");
    expect(e.message).not.toContain("81234");
    expect(world.employeeProfile).toHaveLength(0);
    expect(world.auditLog).toHaveLength(0);
  });

  it("null clears a field and an empty list clears the emergency contacts", async () => {
    seedAshaProfile();
    const view = await run(() => svc.updateHrProfile(OWNER(), "asha", { currentAddress: null, emergencyContacts: [], nationality: null }));
    expect(view.currentAddress).toBeNull();
    expect(view.emergencyContacts).toEqual([]);
    expect(view.nationality).toBeNull();
    // The sensitive columns were not touched by a low-risk save.
    const row = world.employeeProfile.find((r) => r.userId === "asha");
    expect(row?.legalName).toBe(LEGAL);
    expect(row?.panLast4).toBe("234F");
  });

  it("the owner cannot set noticePeriodDays; hr:manage can", async () => {
    const e = await refusedWith(run(() => svc.updateHrProfile(OWNER(), "asha", { noticePeriodDays: 0 })));
    expect(e.statusCode).toBe(403);
    expect(e.code).toBe("HR_NOTICE_PERIOD_HR_ONLY");
    expect(e.message).toBe("Only HR can set a notice period.");
    expect(world.employeeProfile).toHaveLength(0);

    const view = await run(() => svc.updateHrProfile(HR(), "asha", { noticePeriodDays: 60 }));
    expect(view.noticePeriodDays).toBe(60);
    // The row was created by HR's save, and records who.
    expect(world.employeeProfile.find((r) => r.userId === "asha")?.updatedById).toBe("hal");
  });

  it("an HR holder cannot set their OWN noticePeriodDays (403, nothing written, can.editNoticePeriod false); another HR user can", async () => {
    const own = await refusedWith(run(() => svc.updateHrProfile(HR(), "hal", { noticePeriodDays: 0 })));
    expect(own.statusCode).toBe(403);
    expect(own.code).toBe("HR_NOTICE_PERIOD_HR_ONLY");
    expect(own.message).toBe("Someone else in HR must set your notice period.");
    expect(world.employeeProfile).toHaveLength(0);
    expect(world.auditLog).toHaveLength(0);
    // The rest of their own low-risk record is still theirs to save.
    const mine = await run(() => svc.updateHrProfile(HR(), "hal", { bloodGroup: "A+" }));
    expect(mine.can).toMatchObject({ edit: true, editNoticePeriod: false });

    const byOther = await run(() => svc.updateHrProfile(HR_ADMIN(), "hal", { noticePeriodDays: 90 }));
    expect(byOther.noticePeriodDays).toBe(90);
    expect(byOther.can.editNoticePeriod).toBe(true);
    expect(world.employeeProfile.find((r) => r.userId === "hal")?.updatedById).toBe("hana");
  });

  it("a save lost to lock contention is 409 HR_PROFILE_BUSY, never a 500, and writes nothing", async () => {
    const queryRaw = client.$queryRaw;
    client.$queryRaw = async () => {
      throw Object.assign(new Error("Raw query failed"), { code: "P2010", meta: { driverAdapterError: { cause: { originalCode: "1213", kind: "mysql" } } } });
    };
    const deadlock = await refusedWith(run(() => svc.updateHrProfile(HR(), "asha", { bloodGroup: "A+" })));
    client.$queryRaw = queryRaw;
    expect(deadlock).toMatchObject({ statusCode: 409, code: "HR_PROFILE_BUSY", message: "Someone else is changing this profile. Try again." });

    const upsert = client.employeeProfile.upsert;
    client.employeeProfile.upsert = async () => {
      throw Object.assign(new Error("Transaction already closed"), { code: "P2028" });
    };
    const timedOut = await refusedWith(run(() => svc.updateHrProfile(OWNER(), "asha", { bloodGroup: "A+" })));
    client.employeeProfile.upsert = upsert;
    expect(timedOut.code).toBe("HR_PROFILE_BUSY");
    expect(world.employeeProfile).toHaveLength(0);
    expect(world.auditLog).toHaveLength(0);

    // Anything else passes through unchanged.
    client.employeeProfile.upsert = async () => {
      throw Object.assign(new Error("Unique constraint failed"), { code: "P2002" });
    };
    await expect(run(() => svc.updateHrProfile(OWNER(), "asha", { bloodGroup: "A+" }))).rejects.toMatchObject({ code: "P2002" });
    client.employeeProfile.upsert = upsert;
  });

  it("someone who is neither the owner nor hr:manage is refused: 404 without hr:view, 403 HR_PROFILE_FORBIDDEN with it", async () => {
    const other = await refusedWith(run(() => svc.updateHrProfile(OTHER(), "asha", { bloodGroup: "A+" })));
    expect(other.statusCode).toBe(404);
    const viewOnly = { id: "hal", role: "HR", permissions: ["hr:view"], ip: "10.0.0.9" };
    const e = await refusedWith(run(() => svc.updateHrProfile(viewOnly, "asha", { bloodGroup: "A+" })));
    expect(e.statusCode).toBe(403);
    expect(e.code).toBe("HR_PROFILE_FORBIDDEN");
    expect(world.employeeProfile).toHaveLength(0);
  });

  it("keeps a parent's name and, from HR only, a skill category, and clears them", async () => {
    await expect(run(() => svc.updateHrProfile(OWNER(), "asha", { skillCategory: "SKILLED" }))).rejects.toMatchObject({ statusCode: 403, code: "HR_SKILL_CATEGORY_HR_ONLY" });
    await run(() => svc.updateHrProfile(HR(), "asha", { parentName: "Ravi", skillCategory: "SKILLED" }));
    expect(world.employeeProfile[0]).toMatchObject({ parentName: "Ravi", skillCategory: "SKILLED" });
    expect(JSON.stringify(world.auditLog)).not.toContain("Ravi");
    await run(() => svc.updateHrProfile(HR(), "asha", { nationality: "Indian", parentName: null, skillCategory: null }));
    expect(world.employeeProfile[0]).toMatchObject({ nationality: "Indian", parentName: null, skillCategory: null });
  });

  it("refuses an unknown or sensitive key (strict schema)", async () => {
    await expect(run(() => svc.updateHrProfile(OWNER(), "asha", { legalName: "Someone Else" }))).rejects.toMatchObject({ name: "ZodError" });
    await expect(run(() => svc.updateHrProfile(OWNER(), "asha", { pan: PAN }))).rejects.toMatchObject({ name: "ZodError" });
    expect(world.employeeProfile).toHaveLength(0);
  });

  it("updateHrProfile refuses with 403 HRMS_MODULE_OFF while core is off; the view still answers with moduleEnabled false", async () => {
    seedAshaProfile();
    gate.coreOn = false;
    const e = await refusedWith(run(() => svc.updateHrProfile(OWNER(), "asha", { bloodGroup: "A+" })));
    expect(e.statusCode).toBe(403);
    expect(e.code).toBe("HRMS_MODULE_OFF");
    expect(world.employeeProfile[0].bloodGroup).toBe("O+");
    const view = await run(() => svc.getHrProfileView(OWNER(), "asha"));
    expect(view.moduleEnabled).toBe(false);
    expect(view.can).toEqual({ edit: false, editNoticePeriod: false, requestChange: false, reveal: true });
    expect(view.sensitive.pan.masked).toBe("XXXX234F");
  });

  it("updateHrProfile locks the subject's User row before the upsert", async () => {
    await run(() => svc.updateHrProfile(HR(), "asha", { bloodGroup: "A+" }));
    const lockAt = calls.indexOf("$queryRaw");
    const upsertAt = calls.indexOf("employeeProfile.upsert");
    expect(lockAt).toBeGreaterThan(-1);
    expect(upsertAt).toBeGreaterThan(lockAt);
    const lock = raw.find((s) => /FOR UPDATE/.test(s.sql));
    expect(lock?.sql).toMatch(/FROM `User` WHERE id IN \(\?\) ORDER BY id FOR UPDATE/);
    // The subject and the actor (whose row the audit insert share-locks), ascending, one statement.
    expect(lock?.values).toEqual(["asha", "hal"]);
  });

  it("lockProfileSubject locks one User row FOR UPDATE; with an actorId, both rows ascending in one statement", async () => {
    await run(() => svc.lockProfileSubject(client as never, "asha"));
    expect(raw).toHaveLength(1);
    expect(raw[0].sql).toMatch(/SELECT id FROM `User` WHERE id = \? FOR UPDATE/);
    expect(raw[0].values).toEqual(["asha"]);

    await run(() => svc.lockProfileSubject(client as never, "hana", "asha"));
    expect(raw[1].sql).toMatch(/FROM `User` WHERE id IN \(\?\) ORDER BY id FOR UPDATE/);
    expect(raw[1].values).toEqual(["asha", "hana"]);
    // The actor being the subject is the single-row form.
    await run(() => svc.lockProfileSubject(client as never, "asha", "asha"));
    expect(raw[2].sql).toMatch(/WHERE id = \? FOR UPDATE/);
  });

  it("the owner's own save locks only their row", async () => {
    await run(() => svc.updateHrProfile(OWNER(), "asha", { bloodGroup: "A+" }));
    const locks = raw.filter((s) => /FOR UPDATE/.test(s.sql));
    expect(locks).toHaveLength(1);
    expect(locks[0].values).toEqual(["asha"]);
  });
});

describe("revealHrProfileField", () => {
  it("reveal: the owner and hr:sensitive:view get the value; hr:view alone gets 403; each reveal writes hr.profile_revealed without the value", async () => {
    seedAshaProfile();
    expect(await run(() => svc.revealHrProfileField(OWNER(), "asha", { field: "pan" }))).toEqual({ field: "pan", value: PAN });
    expect(await run(() => svc.revealHrProfileField(HR_ADMIN(), "asha", { field: "bank" }))).toEqual({ field: "bank", value: bankDisplay(BANK) });
    expect(await run(() => svc.revealHrProfileField(OWNER(), "asha", { field: "dateOfBirth" }))).toEqual({ field: "dateOfBirth", value: DOB });
    expect(await run(() => svc.revealHrProfileField(HR_ADMIN(), "asha", { field: "uan" }))).toEqual({ field: "uan", value: UAN });

    const forbidden = await refusedWith(run(() => svc.revealHrProfileField(HR(), "asha", { field: "pan" })));
    expect(forbidden.statusCode).toBe(403);
    expect(forbidden.code).toBe("HR_REVEAL_FORBIDDEN");
    // Someone who may not see the record at all gets the same 404 as an unknown id.
    expect((await refusedWith(run(() => svc.revealHrProfileField(OTHER(), "asha", { field: "pan" })))).statusCode).toBe(404);

    const audits = world.auditLog.filter((a) => a.action === "hr.profile_revealed");
    expect(audits.map((a) => [a.actorId, a.metadata])).toEqual([
      ["asha", { subjectUserId: "asha", field: "pan" }],
      ["hana", { subjectUserId: "asha", field: "bank" }],
      ["asha", { subjectUserId: "asha", field: "dateOfBirth" }],
      ["hana", { subjectUserId: "asha", field: "uan" }]
    ]);
    const json = JSON.stringify(world.auditLog);
    for (const secret of [PAN, UAN, ACCOUNT, DOB]) expect(json).not.toContain(secret);
  });

  it("hr:sensitive:view WITHOUT hr:view revealing someone else's field gets 404, and nothing is audited", async () => {
    seedAshaProfile();
    const sensitiveOnly = { id: "eve", role: "EMPLOYEE", permissions: ["hr:sensitive:view"], ip: "10.0.0.9" };
    const e = await refusedWith(run(() => svc.revealHrProfileField(sensitiveOnly, "asha", { field: "pan" })));
    expect(e.statusCode).toBe(404);
    expect(e.code).toBe("HR_PERSON_NOT_FOUND");
    expect(world.auditLog.filter((a) => a.action === "hr.profile_revealed")).toHaveLength(0);
  });

  it("reveal of an unset field answers null, and an unknown field is a validation error", async () => {
    expect(await run(() => svc.revealHrProfileField(OWNER(), "asha", { field: "pan" }))).toEqual({ field: "pan", value: null });
    await expect(run(() => svc.revealHrProfileField(OWNER(), "asha", { field: "aadhaar" }))).rejects.toMatchObject({ name: "ZodError" });
    await expect(run(() => svc.revealHrProfileField(OWNER(), "asha", { field: "pan", extra: 1 }))).rejects.toMatchObject({ name: "ZodError" });
  });

  it("reveal answers 503 HR_KEYS_MISSING without a ring for an encrypted field, and still answers legalName (plain) with a ring absent", async () => {
    seedAshaProfile();
    gate.keysMissing = true;
    for (const field of ["pan", "uan", "bank"] as const) {
      const e = await refusedWith(run(() => svc.revealHrProfileField(OWNER(), "asha", { field })));
      expect(e.statusCode).toBe(503);
      expect(e.code).toBe("HR_KEYS_MISSING");
    }
    expect(world.auditLog.filter((a) => a.action === "hr.profile_revealed")).toHaveLength(0);
    expect(await run(() => svc.revealHrProfileField(OWNER(), "asha", { field: "legalName" }))).toEqual({ field: "legalName", value: LEGAL });
    expect(await run(() => svc.revealHrProfileField(OWNER(), "asha", { field: "aadhaarLast4" }))).toEqual({ field: "aadhaarLast4", value: "7071" });
  });

  it("readSensitiveDisplay binds a ciphertext to its own row: a PAN copied onto another person fails to decrypt", async () => {
    seedAshaProfile();
    world.employeeProfile.push({ ...world.employeeProfile[0], userId: "eve" });
    await expect(run(() => svc.readSensitiveDisplay(client as never, "asha", "pan"))).resolves.toBe(PAN);
    await expect(run(() => svc.readSensitiveDisplay(client as never, "eve", "pan"))).rejects.toMatchObject({ code: "HR_DECRYPT_FAILED" });
  });
});

describe("assertDateOfBirthNotInFuture", () => {
  it("accepts today and earlier, refuses a later day with a fixed message", () => {
    const now = new Date("2026-12-14T06:00:00Z");
    expect(() => svc.assertDateOfBirthNotInFuture("1990-05-14", now)).not.toThrow();
    let error: unknown = null;
    try {
      svc.assertDateOfBirthNotInFuture("2099-01-01", now);
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(AppError);
    expect((error as AppError).code).toBe("HR_DOB_FUTURE");
    expect((error as AppError).message).not.toContain("2099");
  });
});

describe("listHrDirectory", () => {
  it("directory: hr:view only, excludes agents and deleted users, searches name/email/employee code, pages by keyset", async () => {
    const e = await refusedWith(run(() => svc.listHrDirectory(OWNER(), {})));
    expect(e.statusCode).toBe(403);

    const all = await run(() => svc.listHrDirectory(HR(), {}));
    expect(all.items.map((i) => i.id)).toEqual(["asha", "eve", "hal", "hana"]);
    expect(all.nextCursor).toBeNull();
    expect(all.items[0]).toEqual({
      id: "asha",
      name: "Asha Test",
      avatarUrl: null,
      workEmail: "asha@example.test",
      employeeCode: "E-001",
      designation: "Engineer",
      department: "Platform",
      status: "ACTIVE",
      accountType: "EMPLOYEE"
    });
    // Nothing sensitive is ever in a directory row.
    expect(JSON.stringify(all)).not.toContain(DOB);

    const withInactive = await run(() => svc.listHrDirectory(HR(), { includeInactive: "true" }));
    expect(withInactive.items.map((i) => i.id)).toEqual(["asha", "eve", "hal", "hana", "ivy"]);

    expect((await run(() => svc.listHrDirectory(HR(), { search: "asha" }))).items.map((i) => i.id)).toEqual(["asha"]);
    expect((await run(() => svc.listHrDirectory(HR(), { search: "eve@example" }))).items.map((i) => i.id)).toEqual(["eve"]);
    expect((await run(() => svc.listHrDirectory(HR(), { search: "e-003" }))).items.map((i) => i.id)).toEqual(["hana"]);

    const first = await run(() => svc.listHrDirectory(HR(), { take: "2" }));
    expect(first.items.map((i) => i.id)).toEqual(["asha", "eve"]);
    expect(first.nextCursor).toBe("eve");
    const second = await run(() => svc.listHrDirectory(HR(), { take: "2", cursor: first.nextCursor }));
    expect(second.items.map((i) => i.id)).toEqual(["hal", "hana"]);
    expect(second.nextCursor).toBeNull();
  });

  it("directory: employees by default; external and system accounts only when asked for, tagged, and never an AI identity", async () => {
    addHrUser(world, { id: "auditor", role: "EMPLOYEE", name: "Zed Auditor", accountType: "EXTERNAL" });
    addHrUser(world, { id: "intake", role: "EMPLOYEE", name: "Zed Intake", accountType: "SYSTEM" });
    const search = "zed";
    expect((await run(() => svc.listHrDirectory(HR(), { search }))).items).toEqual([]);
    expect((await run(() => svc.listHrDirectory(HR(), { search, includeInactive: "true" }))).items).toEqual([]);
    const shown = await run(() => svc.listHrDirectory(HR(), { search, includeNonEmployees: "true" }));
    expect(shown.items.map((i) => [i.id, i.accountType])).toEqual([["auditor", "EXTERNAL"], ["intake", "SYSTEM"]]);
    expect((await run(() => svc.listHrDirectory(HR(), { search: "bot", includeNonEmployees: "true", includeInactive: "true" }))).items).toEqual([]);
  });

  it("directory: refuses a bad take or an unknown cursor", async () => {
    await expect(run(() => svc.listHrDirectory(HR(), { take: "0" }))).rejects.toMatchObject({ name: "ZodError" });
    await expect(run(() => svc.listHrDirectory(HR(), { take: "51" }))).rejects.toMatchObject({ name: "ZodError" });
    await expect(run(() => svc.listHrDirectory(HR(), { bogus: "1" }))).rejects.toMatchObject({ name: "ZodError" });
    const e = await refusedWith(run(() => svc.listHrDirectory(HR(), { cursor: "nobody" })));
    expect(e.code).toBe("HR_CURSOR_INVALID");
  });
});
