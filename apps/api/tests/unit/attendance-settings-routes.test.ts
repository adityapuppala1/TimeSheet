/**
 * V17 A1 — the Attendance & Leave admin routes at the boundary, through the real router.
 *
 * What only the router can answer: that a non-super-admin is refused (the REAL requireSuperAdmin is
 * kept), that a workspace whose plan lacks the entitlement gets a 403 on every write while still
 * being able to READ its locked state, that the AI toggles need their own entitlement, and that
 * validation refuses the shapes a hand-written client gets wrong.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import request from "supertest";

const actor = { id: "sa-1", name: "Root", email: "r@x.io", role: "SUPER_ADMIN", permissions: [] as string[] };
let currentRole = "SUPER_ADMIN";
let currentPermissions: string[] = [];
let storedSettings: Record<string, unknown> = {};

const entitlements = {
  attendanceEnabled: true,
  leaveManagementEnabled: false,
  attendanceIntegrationsEnabled: false,
  attendanceAiInsightsEnabled: false
};

const settingsRow = { id: "global", attendanceEnabled: false, punchInMode: "OFF" };
/** A read is an upsert that updates nothing; `saved()` is the rest. */
const upsert = vi.fn(async (_args: { update: Record<string, unknown> }) => ({ ...settingsRow, ...storedSettings }));
const saved = () => upsert.mock.calls.filter(([args]) => Object.keys(args.update).length > 0);
const holidayCreate = vi.fn();
const calendarFindUnique = vi.fn();
const auditFn = vi.fn().mockResolvedValue(undefined);
let reasonSettingOn = false;
let siteCount = 0;
let reasonOptions: { id: string; enabled: boolean }[] = [];
const optionUpdate = vi.fn(async ({ where, data }: { where: { id: string }; data: object }) => ({ id: where.id, ...data }));
const optionDeleteMany = vi.fn(async () => ({ count: 1 }));

vi.mock("../../src/middleware/auth.js", async () => {
  const actual = await vi.importActual<typeof import("../../src/middleware/auth.js")>("../../src/middleware/auth.js");
  return {
    ...actual,
    requireAuth: (req: express.Request, _res: express.Response, next: express.NextFunction) => {
      req.user = { ...actor, role: currentRole, permissions: currentPermissions } as never;
      next();
    }
  };
});

vi.mock("../../src/config/prisma.js", () => ({
  prisma: {
    globalAttendanceSettings: { upsert: (a: { update: Record<string, unknown> }) => upsert(a), findUnique: async () => ({ id: "global", missedDayReasonEnabled: reasonSettingOn, ...storedSettings }) },
    holidayCalendar: { findUnique: (...a: unknown[]) => calendarFindUnique(...a), findMany: vi.fn().mockResolvedValue([]) },
    user: { count: async () => 42, findMany: async () => [{ id: "emp-1", name: "Asha" }] },
    attendanceSite: {
      count: async () => siteCount,
      findMany: async () => [],
      create: async ({ data }: { data: Record<string, unknown> }) => ({ id: "site-1", enabled: true, ...data })
    },
    holiday: { create: (...a: unknown[]) => holidayCreate(...a) },
    missedReasonOption: {
      findMany: vi.fn().mockResolvedValue([]),
      create: vi.fn(),
      findUnique: async ({ where }: { where: { id: string } }) => reasonOptions.find((o) => o.id === where.id) ?? null,
      count: async ({ where }: { where: { enabled?: boolean; id?: { not: string } } }) =>
        reasonOptions.filter((o) => (where.enabled === undefined || o.enabled === where.enabled) && o.id !== where.id?.not).length,
      update: (...a: unknown[]) => optionUpdate(...a),
      deleteMany: (...a: unknown[]) => optionDeleteMany(...a)
    }
  }
}));

vi.mock("../../src/config/tenant-context.js", () => ({ requireTenantContext: () => ({ orgId: "org-1" }) }));

vi.mock("../../src/services/plan-limits.service.js", () => ({
  getPlanningEntitlements: async () => ({ ...entitlements }),
  isPlanningCapabilityAllowed: async (_org: string, key: keyof typeof entitlements) => entitlements[key]
}));

vi.mock("../../src/services/audit.service.js", () => ({ audit: (...a: unknown[]) => auditFn(...a) }));

const deleteShift = vi.fn();
vi.mock("../../src/services/attendance-roster/switch-off.js", async (importOriginal) => ({ ...(await importOriginal<object>()), deleteShiftOffRoster: (id: string) => deleteShift(id) }));

const { attendanceSettingsRouter } = await import("../../src/controllers/attendance-settings.controller.js");
const { errorHandler } = await import("../../src/middleware/error.js");
const { attendanceSettingsBody, isoDate } = await import("../../src/services/attendance-settings.service.js");

function app() {
  const a = express();
  a.use(express.json());
  a.use("/a", attendanceSettingsRouter);
  a.use(errorHandler);
  return a;
}

beforeEach(() => {
  currentRole = "SUPER_ADMIN";
  currentPermissions = [];
  storedSettings = {};
  entitlements.attendanceEnabled = true;
  entitlements.attendanceAiInsightsEnabled = false;
  upsert.mockClear();
  holidayCreate.mockReset();
  calendarFindUnique.mockReset();
  auditFn.mockClear();
  reasonSettingOn = false;
  siteCount = 0;
  reasonOptions = [];
  optionUpdate.mockClear();
  optionDeleteMany.mockClear();
});

describe("attendance settings validation", () => {
  it("accepts a partial update and refuses unknown keys", () => {
    expect(attendanceSettingsBody.safeParse({ punchInMode: "MANDATORY" }).success).toBe(true);
    expect(attendanceSettingsBody.safeParse({ punchInMode: "SOMETIMES" }).success).toBe(false);
    expect(attendanceSettingsBody.safeParse({ surprise: true }).success).toBe(false);
  });

  it("refuses strings where numbers belong, because nothing coerces", () => {
    expect(attendanceSettingsBody.safeParse({ punchInReminderHour: "11" }).success).toBe(false);
    expect(attendanceSettingsBody.safeParse({ punchInReminderHour: 24 }).success).toBe(false);
    expect(attendanceSettingsBody.safeParse({ minGroupSize: 2 }).success).toBe(false);
  });

  it("refuses dates that are not real calendar days", () => {
    expect(isoDate.safeParse("2027-01-26").success).toBe(true);
    expect(isoDate.safeParse("2027-02-30").success).toBe(false);
    expect(isoDate.safeParse("26/01/2027").success).toBe(false);
  });
});

describe("DELETE /shifts/:id", () => {
  it("records how many plans lost the shift, and records nothing for a shift that is not there", async () => {
    deleteShift.mockResolvedValueOnce({ draftWeeks: 2, teamNeeds: 1 });
    await request(app()).delete("/a/shifts/s-1").expect(204);
    expect(auditFn.mock.calls).toEqual([["sa-1", "attendance.shift_deleted", "AttendanceShift", "s-1", { draftWeeks: 2, teamNeeds: 1 }]]);
    deleteShift.mockResolvedValueOnce(null);
    await request(app()).delete("/a/shifts/s-2").expect(404);
    expect(auditFn).toHaveBeenCalledTimes(1);
  });
});

describe("/api/attendance/admin permissions and entitlement", () => {
  it("/impact names how many people a change touches, for super admins only", async () => {
    currentRole = "SUPER_ADMIN";
    expect((await request(app()).get("/a/impact").expect(200)).body).toEqual({ people: 42 });
    currentRole = "EMPLOYEE";
    await request(app()).get("/a/impact").expect(403);
  });

  it("refuses anyone who is not a super admin", async () => {
    currentRole = "EMPLOYEE";
    await request(app()).get("/a/settings").expect(403);
    await request(app()).put("/a/settings").send({ attendanceEnabled: true }).expect(403);
    expect(upsert).not.toHaveBeenCalled();
  });

  it("an HR Admin with hr:config runs this tab; without the key, and in every other role, it is closed", async () => {
    currentRole = "HR_ADMIN";
    await request(app()).get("/a/settings").expect(403);
    currentPermissions = ["hr:config"];
    await request(app()).get("/a/settings").expect(200);
    await request(app()).put("/a/settings").send({ punchInReminderHour: 10 }).expect(200);
    expect((await request(app()).get("/a/people").expect(200)).body).toEqual({ items: [{ id: "emp-1", name: "Asha" }] });
    for (const role of ["ADMIN", "HR", "MANAGER"]) {
      currentRole = role;
      await request(app()).put("/a/settings").send({ punchInReminderHour: 10 }).expect(403);
      await request(app()).get("/a/people").expect(403);
    }
  });

  it("an HR Admin's save takes the other fields with the AI switches unchanged, and refuses a changed one", async () => {
    entitlements.attendanceAiInsightsEnabled = true;
    storedSettings = { aiInsightsSelf: true, aiInsightsOrg: false, aiInsightsFrequency: "WEEKLY", aiAttendanceSummaryEnabled: false };
    currentRole = "HR_ADMIN";
    currentPermissions = ["hr:config"];
    const same = { punchInReminderHour: 10, aiInsightsSelf: true, aiInsightsOrg: false, aiInsightsFrequency: "WEEKLY", aiAttendanceSummaryEnabled: false };
    await request(app()).put("/a/settings").send(same).expect(200);
    // Not written at all, so a super admin's change a moment earlier is never put back.
    expect(Object.keys(saved()[0][0].update).sort()).toEqual(["locationConsentText", "punchInReminderHour", "updatedById"]);
    upsert.mockClear();
    for (const change of [{ aiInsightsSelf: false }, { aiInsightsManager: true }, { aiInsightsOrg: true }, { aiInsightsFrequency: "DAILY" }, { aiAttendanceSummaryEnabled: true }]) {
      const refused = await request(app()).put("/a/settings").send({ punchInReminderHour: 11, ...change });
      expect([refused.status, refused.body.code]).toEqual([403, "SETTING_SUPER_ADMIN_ONLY"]);
    }
    expect(saved()).toEqual([]);
    currentRole = "SUPER_ADMIN";
    await request(app()).put("/a/settings").send({ aiAttendanceSummaryEnabled: true }).expect(200);
  });

  it("an HR Admin never changes what needs approval, nor switches the payroll month lock off", async () => {
    storedSettings = { wfhRequiresApproval: true, overtimeRequireApproval: true, payrollLockEnabled: true };
    currentRole = "HR_ADMIN";
    currentPermissions = ["hr:config"];
    for (const change of [{ wfhRequiresApproval: false }, { overtimeRequireApproval: false }, { payrollLockEnabled: false }]) {
      const refused = await request(app()).put("/a/settings").send({ punchInReminderHour: 11, ...change });
      expect([refused.status, refused.body.code]).toEqual([403, "SETTING_SUPER_ADMIN_ONLY"]);
    }
    expect(saved()).toEqual([]);
    await request(app()).put("/a/settings").send({ punchInReminderHour: 11, wfhRequiresApproval: true, payrollLockEnabled: true }).expect(200);
    // Switching the lock ON is theirs; an off that is already off is not written.
    storedSettings = { payrollLockEnabled: false };
    upsert.mockClear();
    await request(app()).put("/a/settings").send({ payrollLockEnabled: false, punchInReminderHour: 9 }).expect(200);
    expect(Object.keys(saved()[0][0].update)).not.toContain("payrollLockEnabled");
  });

  it("lets a super admin read the locked state when the plan lacks attendance", async () => {
    entitlements.attendanceEnabled = false;
    const res = await request(app()).get("/a/settings").expect(200);
    expect(res.body.entitlements.attendanceEnabled).toBe(false);
    expect(res.body.effective).toBe(false);
  });

  it("403s every write when the plan lacks attendance", async () => {
    entitlements.attendanceEnabled = false;
    await request(app()).put("/a/settings").send({ attendanceEnabled: true }).expect(403);
    await request(app()).post("/a/calendars").send({ name: "India" }).expect(403);
    await request(app()).post("/a/missed-reasons").send({ code: "X_Y", label: "x" }).expect(403);
    expect(upsert).not.toHaveBeenCalled();
  });

  it("7.0.0: a work-site rule needs location on and at least one site", async () => {
    // The mocked current settings have no locationMode, so it is sent explicitly.
    await request(app()).put("/a/settings").send({ requireSite: "BLOCK", locationMode: "OFF" }).expect(409);
    await request(app()).put("/a/settings").send({ requireSite: "ALLOW_FLAGGED", locationMode: "OPTIONAL" }).expect(409);
    siteCount = 1;
    await request(app()).put("/a/settings").send({ requireSite: "BLOCK", locationMode: "REQUIRED" }).expect(200);
    await request(app()).put("/a/settings").send({ requireSite: "OFF" }).expect(200);
    expect(attendanceSettingsBody.safeParse({ requireSite: "SOMETIMES" }).success).toBe(false);
  });

  it("7.0.0: work sites are numbers only, and the audit row never carries the centre", async () => {
    await request(app()).post("/a/sites").send({ name: "HQ", latitude: "51.5", longitude: -0.12, radiusM: 100 }).expect(422);
    const res = await request(app()).post("/a/sites").send({ name: "HQ", latitude: 51.5, longitude: -0.12, radiusM: 100 }).expect(201);
    expect(res.body).toMatchObject({ name: "HQ", latitude: 51.5, radiusM: 100 });
    const call = auditFn.mock.calls.find((c) => c[1] === "attendance.site_created")!;
    expect(JSON.stringify(call[4])).not.toMatch(/51\.5|0\.12/);
  });

  it("7.0.0: a calendar scoped to a site that does not exist is refused with 422", async () => {
    const res = await request(app()).post("/a/calendars").send({ name: "Ghost", scopeSiteIds: ["no-such-site"] });
    expect(res.status).toBe(422);
    expect(JSON.stringify(res.body)).toContain("no-such-site");
  });

  it("saves and audits when entitled", async () => {
    await request(app()).put("/a/settings").send({ attendanceEnabled: true, punchInReminderHour: 10 }).expect(200);
    expect(saved()).toHaveLength(1);
    expect(auditFn).toHaveBeenCalledWith("sa-1", "attendance.settings_updated", "GlobalAttendanceSettings", "global", { changed: ["attendanceEnabled", "punchInReminderHour"] });
  });

  it("needs the AI entitlement to turn an AI insight on, but not to turn one off", async () => {
    expect((await request(app()).put("/a/settings").send({ aiInsightsSelf: true })).status).toBe(403);
    expect((await request(app()).put("/a/settings").send({ aiInsightsSelf: false })).status).toBe(200);
    entitlements.attendanceAiInsightsEnabled = true;
    expect((await request(app()).put("/a/settings").send({ aiInsightsOrg: true })).status).toBe(200);
  });

  it("7.x punch-out: bounded, super admin only, and an auto-close before the reminder is refused", async () => {
    await request(app()).put("/a/settings").send({ autoPunchOutAfterMinutes: 10 }).expect(422);
    await request(app()).put("/a/settings").send({ punchOutReminderAfterMinutes: 721 }).expect(422);
    const clash = await request(app())
      .put("/a/settings")
      .send({ punchOutReminderEnabled: true, punchOutReminderAfterMinutes: 60, autoPunchOutEnabled: true, autoPunchOutAfterMinutes: 45 })
      .expect(422);
    expect(clash.body.error ?? clash.body.message).toMatch(/after the punch-out reminder/);
    expect(upsert).not.toHaveBeenCalled();
    await request(app()).put("/a/settings").send({ punchOutReminderEnabled: true, punchOutReminderAfterMinutes: 30, autoPunchOutEnabled: true, autoPunchOutAfterMinutes: 240 }).expect(200);
    currentRole = "ADMIN";
    await request(app()).put("/a/settings").send({ autoPunchOutEnabled: true }).expect(403);
  });

  it("422s a malformed settings body before touching the database", async () => {
    await request(app()).put("/a/settings").send({ punchInReminderHour: "11" }).expect(422);
    expect(upsert).not.toHaveBeenCalled();
  });
});

describe("holidays", () => {
  it("stores the date as midnight UTC and returns the calendar day", async () => {
    calendarFindUnique.mockResolvedValue({ id: "cal-1" });
    holidayCreate.mockImplementation(async ({ data }: { data: { date: Date } }) => ({ id: "h-1", ...data }));
    const res = await request(app()).post("/a/calendars/cal-1/holidays").send({ date: "2027-01-26", name: "Republic Day" }).expect(201);
    expect((holidayCreate.mock.calls[0][0] as { data: { date: Date } }).data.date.toISOString()).toBe("2027-01-26T00:00:00.000Z");
    expect(res.body.date).toBe("2027-01-26");
  });

  it("answers a duplicate date with 409, not a 500", async () => {
    calendarFindUnique.mockResolvedValue({ id: "cal-1" });
    holidayCreate.mockRejectedValue(Object.assign(new Error("dup"), { code: "P2002" }));
    expect((await request(app()).post("/a/calendars/cal-1/holidays").send({ date: "2027-01-26", name: "Dup" })).status).toBe(409);
  });

  it("404s a holiday on a calendar that does not exist", async () => {
    calendarFindUnique.mockResolvedValue(null);
    expect((await request(app()).post("/a/calendars/nope/holidays").send({ date: "2027-01-26", name: "x" })).status).toBe(404);
  });
});

describe("missed-day reason options can never all be off while the rule is on", () => {
  it("409s disabling or deleting the last enabled option while the rule is on", async () => {
    reasonSettingOn = true;
    reasonOptions = [{ id: "r1", enabled: true }, { id: "r2", enabled: false }];
    const put = await request(app()).put("/a/missed-reasons/r1").send({ enabled: false }).expect(409);
    expect(put.body.message).toMatch(/last enabled reason/i);
    await request(app()).delete("/a/missed-reasons/r1").expect(409);
    expect(optionUpdate).not.toHaveBeenCalled();
    expect(optionDeleteMany).not.toHaveBeenCalled();
  });

  it("allows it when another option stays enabled, or when the rule is off", async () => {
    reasonSettingOn = true;
    reasonOptions = [{ id: "r1", enabled: true }, { id: "r2", enabled: true }];
    await request(app()).put("/a/missed-reasons/r1").send({ enabled: false }).expect(200);
    reasonOptions = [{ id: "r1", enabled: true }];
    reasonSettingOn = false;
    await request(app()).delete("/a/missed-reasons/r1").expect(204);
  });

  it("409s turning the rule on with zero enabled options", async () => {
    reasonOptions = [{ id: "r1", enabled: false }];
    const res = await request(app()).put("/a/settings").send({ missedDayReasonEnabled: true }).expect(409);
    expect(res.body.message).toMatch(/enable at least one/i);
    expect(upsert).not.toHaveBeenCalled();
    reasonOptions = [{ id: "r1", enabled: true }];
    await request(app()).put("/a/settings").send({ missedDayReasonEnabled: true }).expect(200);
  });
});