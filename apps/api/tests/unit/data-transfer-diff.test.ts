/**
 * Policy import compares the file with what is stored: an unedited export previews as UNCHANGED and
 * applies nothing; an edited item is an UPDATE that names, and writes, only what changed.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const w = {
  typeUpdate: vi.fn().mockResolvedValue({}),
  calUpdate: vi.fn().mockResolvedValue({}),
  calCreate: vi.fn().mockResolvedValue({ id: "cal-x" }),
  holidayUpsert: vi.fn().mockResolvedValue({}),
  txn: vi.fn().mockResolvedValue([]),
  saveAtt: vi.fn().mockResolvedValue({}),
  saveLeave: vi.fn().mockResolvedValue({}),
  validateAtt: vi.fn().mockResolvedValue({}),
  validateLeave: vi.fn().mockResolvedValue(undefined),
  adjust: vi.fn().mockResolvedValue({}),
  getBalances: vi.fn(),
  optInCreate: vi.fn().mockResolvedValue({})
};
const settingsRow: Record<string, unknown> = { attendanceEnabled: true, punchInMode: "OPTIONAL", leaveEnabled: true, leaveYearStartMonth: 4, locationConsentText: null, updatedById: "u" };
let storedTypes: Array<Record<string, unknown>> = [];
let storedCalendars: Array<Record<string, unknown>> = [];
let optionalHolidays: Array<Record<string, unknown>> = [];

vi.mock("../../src/config/prisma.js", () => ({
  prisma: {
    leaveType: { findMany: async () => storedTypes, update: (...a: unknown[]) => w.typeUpdate(...a), create: async () => ({}) },
    holidayCalendar: {
      findMany: async () => storedCalendars,
      findUnique: async ({ where }: { where: { name: string } }) => storedCalendars.find((c) => c.name === where.name) ?? null,
      update: (...a: unknown[]) => w.calUpdate(...a),
      updateMany: (...a: unknown[]) => w.calUpdate(...a),
      create: (...a: unknown[]) => w.calCreate(...a),
      count: async () => 1
    },
    holiday: { upsert: (...a: unknown[]) => w.holidayUpsert(...a), findMany: async () => optionalHolidays, findUnique: async () => null },
    user: { findFirst: async () => ({ id: "other-admin" }), findMany: async () => [{ id: "p1", name: "Asha", email: "asha@x.io", employeeCode: "E1", holidayCalendarId: null }] },
    holidayOptIn: { findUnique: async () => null, create: (...a: unknown[]) => w.optInCreate(...a) },
    globalAttendanceSettings: { upsert: async () => settingsRow, findUnique: async () => settingsRow },
    $transaction: (...a: unknown[]) => w.txn(...a)
  }
}));
vi.mock("../../src/config/tenant-context.js", () => ({ requireTenantContext: () => ({ orgId: "org-1" }) }));
vi.mock("../../src/services/audit.service.js", () => ({ audit: vi.fn() }));
vi.mock("../../src/services/settings-save.service.js", () => ({
  saveAttendanceSettings: (...a: unknown[]) => w.saveAtt(...a),
  saveLeaveSettings: (...a: unknown[]) => w.saveLeave(...a),
  validateAttendanceSettings: (...a: unknown[]) => w.validateAtt(...a),
  validateLeaveSettings: (...a: unknown[]) => w.validateLeave(...a)
}));
vi.mock("../../src/services/leave.service.js", async (orig) => ({
  ...(await orig<typeof import("../../src/services/leave.service.js")>()),
  getBalances: (...a: unknown[]) => w.getBalances(...a),
  adjustBalance: (...a: unknown[]) => w.adjust(...a)
}));

const { exportPolicy, transferPolicy, transferBalances, transferOptIns, canonicalValue } = await import("../../src/services/data-transfer.service.js");

const day = (s: string) => new Date(`${s}T00:00:00.000Z`);
const typeRow = { id: "t1", code: "EL", name: "Earned Leave", colour: "primary", annualQuota: 18, accrual: "YEARLY_UPFRONT", carryForwardMax: 5, allowHalfDay: true, isPaid: true, requiresApproval: true, requiresDocumentAfterDays: null, allowNegative: false, enabled: true, sortOrder: 1, scopeEmploymentTypes: null, scopeGenders: null, sandwichRule: false };
const calRow = {
  id: "c1",
  name: "HQ",
  description: "Head office",
  isDefault: true,
  maxOptionalPerYear: 2,
  scopeEmploymentTypes: null,
  holidays: [{ date: day("2026-01-26"), name: "Republic Day", isOptional: false }]
};

beforeEach(() => {
  Object.values(w).forEach((f) => f.mockClear());
  storedTypes = [{ ...typeRow }];
  storedCalendars = [{ ...calRow, holidays: calRow.holidays.map((h) => ({ ...h })) }];
});

const noWrites = () => {
  for (const f of Object.values(w)) expect(f).not.toHaveBeenCalled();
};

describe("policy import diff", () => {
  it("an export previewed straight back is all UNCHANGED, and applying it writes nothing", async () => {
    const doc = JSON.parse(JSON.stringify(await exportPolicy().catch(() => null))) as never;
    // exportPolicy reads through the mocked prisma (calendars and types); settings through the mocked getter.
    expect(doc).toBeTruthy();
    for (const dry of [true, false]) {
      const res = await transferPolicy("u-1", doc, dry, true);
      expect(res.rows.map((r) => r.action)).toEqual(["UNCHANGED", "UNCHANGED", "UNCHANGED", "UNCHANGED"]);
      expect(res.counts.unchanged).toBe(4);
    }
    noWrites();
  });

  it("one changed quota is an UPDATE naming annualQuota, and only that key is written", async () => {
    const doc = { format: "timesphere-hr-policy", version: 1, leaveTypes: [{ ...typeRow, annualQuota: 20 }] };
    const preview = await transferPolicy("u-1", doc, true, true);
    expect(preview.rows[0]).toMatchObject({ action: "UPDATE", detail: "Earned Leave — changes: annualQuota" });
    expect(w.typeUpdate).not.toHaveBeenCalled();
    await transferPolicy("u-1", doc, false, true);
    const { data } = w.typeUpdate.mock.calls[0][0] as { data: Record<string, unknown> };
    expect(Object.keys(data).filter((k) => data[k] !== undefined)).toEqual(["annualQuota"]);
  });

  it("an empty scope list and a null scope are the same, and list order does not count", async () => {
    storedTypes = [{ ...typeRow, scopeEmploymentTypes: ["PART_TIME", "FULL_TIME"] }];
    const same = await transferPolicy("u-1", { format: "timesphere-hr-policy", version: 1, leaveTypes: [{ code: "EL", name: "Earned Leave", scopeEmploymentTypes: ["FULL_TIME", "PART_TIME"], scopeGenders: [] }] }, true, true);
    expect(same.rows[0].action).toBe("UNCHANGED");
    storedTypes = [{ ...typeRow }];
    const empty = await transferPolicy("u-1", { format: "timesphere-hr-policy", version: 1, leaveTypes: [{ code: "EL", name: "Earned Leave", scopeEmploymentTypes: [] }] }, true, true);
    expect(empty.rows[0].action).toBe("UNCHANGED");
  });

  it("a calendar with one new holiday is an UPDATE, and only the new holiday is written", async () => {
    const doc = {
      format: "timesphere-hr-policy",
      version: 1,
      holidayCalendars: [{ name: "HQ", description: "Head office", isDefault: true, maxOptionalPerYear: 2, scopeEmploymentTypes: null, holidays: [{ date: "2026-01-26", name: "Republic Day", isOptional: false }, { date: "2026-08-15", name: "Independence Day", isOptional: false }] }]
    };
    const preview = await transferPolicy("u-1", doc, true, true);
    expect(preview.rows[0].action).toBe("UPDATE");
    expect(preview.rows[0].detail).toContain("1 holiday(s) new");
    expect(w.holidayUpsert).not.toHaveBeenCalled();
    await transferPolicy("u-1", doc, false, true);
    expect(w.holidayUpsert).toHaveBeenCalledTimes(1);
    expect(w.calUpdate).not.toHaveBeenCalled();
  });

  it("a settings section with one changed key is an UPDATE naming it, and saves only that key", async () => {
    const doc = { format: "timesphere-hr-policy", version: 1, attendanceSettings: { attendanceEnabled: true, punchInMode: "MANDATORY" }, leaveSettings: { leaveEnabled: true } };
    const preview = await transferPolicy("u-1", doc, true, true);
    expect(preview.rows.map((r) => [r.subject, r.action, r.detail])).toEqual([
      ["Attendance settings", "UPDATE", "changes: punchInMode"],
      ["Leave settings", "UNCHANGED", "1 setting(s)"]
    ]);
    expect(w.saveAtt).not.toHaveBeenCalled();
    await transferPolicy("u-1", doc, false, true);
    expect(w.saveAtt).toHaveBeenCalledWith("u-1", { punchInMode: "MANDATORY" });
    expect(w.saveLeave).not.toHaveBeenCalled();
  });

  it("a calendar that leaves out description and maxOptionalPerYear is UNCHANGED, and apply does not wipe them", async () => {
    const doc = { format: "timesphere-hr-policy", version: 1, holidayCalendars: [{ name: "HQ", holidays: [{ date: "2026-01-26", name: "Republic Day", isOptional: false }] }] };
    for (const dry of [true, false]) expect((await transferPolicy("u-1", doc, dry, true)).rows[0].action).toBe("UNCHANGED");
    noWrites();
  });

  it("a renamed holiday and an optional-flag change are each an UPDATE that writes only that holiday", async () => {
    const cal = (h: Record<string, unknown>) => ({ format: "timesphere-hr-policy", version: 1, holidayCalendars: [{ name: "HQ", holidays: [{ date: "2026-01-26", ...h }] }] });
    const renamed = await transferPolicy("u-1", cal({ name: "Republic Day (India)", isOptional: false }), false, true);
    expect(renamed.rows[0]).toMatchObject({ action: "UPDATE", detail: "1 renamed" });
    expect(w.holidayUpsert).toHaveBeenCalledTimes(1);
    w.holidayUpsert.mockClear();
    const flagged = await transferPolicy("u-1", cal({ name: "Republic Day", isOptional: true }), false, true);
    expect(flagged.rows[0]).toMatchObject({ action: "UPDATE", detail: "1 optional flag changed" });
    expect(w.holidayUpsert).toHaveBeenCalledTimes(1);
    expect(w.calUpdate).not.toHaveBeenCalled();
  });

  it("two incoming holidays on one date count once as new, and the last one wins like the upserts do", async () => {
    const doc = { format: "timesphere-hr-policy", version: 1, holidayCalendars: [{ name: "HQ", holidays: [{ date: "2026-08-15", name: "A", isOptional: false }, { date: "2026-08-15", name: "B", isOptional: false }] }] };
    const res = await transferPolicy("u-1", doc, false, true);
    expect(res.rows[0].detail).toContain("1 holiday(s) new");
    expect(w.holidayUpsert).toHaveBeenCalledTimes(1);
    expect(w.holidayUpsert.mock.calls[0][0].create.name).toBe("B");
  });

  it("an empty string in a nullable text setting equals the stored NULL", async () => {
    expect(canonicalValue("locationConsentText", "")).toBe(canonicalValue("locationConsentText", null));
    const doc = { format: "timesphere-hr-policy", version: 1, attendanceSettings: { locationConsentText: "" } };
    expect((await transferPolicy("u-1", doc, true, true)).rows[0].action).toBe("UNCHANGED");
  });

  it("a preview runs the save-time checks, so it says SKIP where apply would", async () => {
    const { AppError } = await import("../../src/middleware/error.js");
    w.validateAtt.mockRejectedValueOnce(new AppError(403, "HR policies are not included in this plan."));
    const doc = { format: "timesphere-hr-policy", version: 1, attendanceSettings: { punchInMode: "MANDATORY" } };
    const res = await transferPolicy("u-1", doc, true, true);
    expect(res.rows[0]).toMatchObject({ action: "SKIP", errors: ["HR policies are not included in this plan."] });
    expect(w.saveAtt).not.toHaveBeenCalled();
  });

  it("a blank year and the current year for the same person and type are one duplicate, not two adjustments", async () => {
    w.getBalances.mockResolvedValue({ leaveYear: 2026, balances: [{ leaveType: { id: "t1" }, balance: 10 }] });
    const csv = "Email,Leave type,Leave year,Balance\nasha@x.io,EL,,12\nasha@x.io,EL,2026,14\n";
    const res = await transferBalances("u-1", csv, false);
    expect(res.rows.map((r) => r.action)).toEqual(["ADJUST", "SKIP"]);
    expect(res.rows[1].errors[0]).toContain("twice");
    expect(w.adjust).toHaveBeenCalledTimes(1);
  });

  it("a preview refuses your own balance where apply would, because another administrator is there to adjust it", async () => {
    w.getBalances.mockResolvedValue({ leaveYear: 2026, balances: [{ leaveType: { id: "t1" }, balance: 10 }] });
    const csv = "Email,Leave type,Leave year,Balance\nasha@x.io,EL,,12\n";
    const res = await transferBalances("p1", csv, true);
    expect(res.rows[0]).toMatchObject({ action: "SKIP", errors: ["You can't adjust your own balance. Ask another super admin or HR admin."] });
  });

  it("a fault on a balance row keeps its full subject, with the leave type", async () => {
    const { AppError } = await import("../../src/middleware/error.js");
    w.getBalances.mockRejectedValue(new AppError(409, "Balance is locked."));
    const res = await transferBalances("u-1", "Email,Leave type,Balance\nasha@x.io,EL,12\n", true);
    expect(res.rows[0].subject).toBe("Asha · EL");
    expect(res.rows[0].action).toBe("SKIP");
  });

  it("duplicate optional-holiday rows preview as they apply: the second is UNCHANGED", async () => {
    optionalHolidays = [{ id: "h1", date: day("2026-03-04"), name: "Holi", calendarId: "c1", calendar: { name: "HQ", isDefault: true } }];
    const csv = "Email,Calendar,Date\nasha@x.io,HQ,2026-03-04\nasha@x.io,HQ,2026-03-04\n";
    const res = await transferOptIns(csv, true);
    expect(res.rows.map((r) => r.action)).toEqual(["CREATE", "UNCHANGED"]);
    optionalHolidays = [];
  });
});
