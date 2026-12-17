/**
 * 7.6 Import & export at the boundary, through the real router: only a super admin gets in (the REAL
 * requireSuperAdmin is kept), the plan gates each dataset, a preview writes nothing, an apply writes
 * and audits counts only (never the rows, which hold personal data).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import request from "supertest";

let currentRole = "SUPER_ADMIN";
const entitlements = { attendanceEnabled: true, leaveManagementEnabled: true, attendanceIntegrationsEnabled: false, attendanceAiInsightsEnabled: false, hrPoliciesEnabled: false };
const holidayUpsert = vi.fn().mockResolvedValue({});
const calendarCreate = vi.fn(async ({ data }: { data: { name: string } }) => ({ id: "cal-new", name: data.name }));
const auditFn = vi.fn().mockResolvedValue(undefined);
const existingHoliday = vi.fn().mockResolvedValue(null);
const defaultCount = vi.fn().mockResolvedValue(0);

vi.mock("../../src/middleware/auth.js", async () => {
  const actual = await vi.importActual<typeof import("../../src/middleware/auth.js")>("../../src/middleware/auth.js");
  return {
    ...actual,
    requireAuth: (req: express.Request, _res: express.Response, next: express.NextFunction) => {
      req.user = { id: "u-1", name: "Root", email: "r@x.io", role: currentRole, permissions: [] } as never;
      next();
    }
  };
});

vi.mock("../../src/config/prisma.js", () => ({
  prisma: {
    holidayCalendar: {
      findMany: async () => [{ id: "cal-1", name: "HQ 2026" }],
      count: (...a: unknown[]) => defaultCount(...a),
      create: (...a: unknown[]) => calendarCreate(...(a as [never]))
    },
    holiday: { findUnique: (...a: unknown[]) => existingHoliday(...a), upsert: (...a: unknown[]) => holidayUpsert(...a), findMany: async () => [] }
  }
}));
vi.mock("../../src/config/tenant-context.js", () => ({ requireTenantContext: () => ({ orgId: "org-1" }) }));
vi.mock("../../src/services/plan-limits.service.js", () => ({
  getPlanningEntitlements: async () => ({ ...entitlements }),
  isPlanningCapabilityAllowed: async (_org: string, key: keyof typeof entitlements) => entitlements[key]
}));
vi.mock("../../src/services/audit.service.js", () => ({ audit: (...a: unknown[]) => auditFn(...a) }));

const { dataTransferRouter } = await import("../../src/controllers/data-transfer.controller.js");
const { errorHandler } = await import("../../src/middleware/error.js");

function app() {
  const a = express();
  a.use(express.json({ limit: "2mb" }));
  a.use("/t", dataTransferRouter);
  a.use(errorHandler);
  return a;
}

const CSV = "Calendar,Date,Name,Optional\nHQ 2026,2026-12-25,Christmas,No\nNew Cal,2026-05-01,May Day,Yes\nHQ 2026,2026-02-30,Bad day,No\n";

beforeEach(() => {
  currentRole = "SUPER_ADMIN";
  entitlements.hrPoliciesEnabled = false;
  entitlements.leaveManagementEnabled = true;
  holidayUpsert.mockClear();
  calendarCreate.mockClear();
  auditFn.mockClear();
  existingHoliday.mockReset().mockResolvedValue(null);
  defaultCount.mockReset().mockResolvedValue(0);
});

describe("/api/attendance/transfer", () => {
  it("refuses everyone but a super admin, on every route", async () => {
    for (const role of ["ADMIN", "MANAGER", "EMPLOYEE"]) {
      currentRole = role;
      expect((await request(app()).get("/t/holidays/export")).status).toBe(403);
      expect((await request(app()).post("/t/holidays/preview").send({ content: CSV })).status).toBe(403);
      expect((await request(app()).post("/t/holidays/apply").send({ content: CSV })).status).toBe(403);
    }
    expect(holidayUpsert).not.toHaveBeenCalled();
  });

  it("refuses an unknown dataset and an empty file", async () => {
    expect((await request(app()).post("/t/salaries/preview").send({ content: CSV })).status).toBe(422);
    expect((await request(app()).post("/t/holidays/preview").send({ content: "" })).status).toBe(422);
  });

  it("a preview reports every row and writes nothing", async () => {
    const res = await request(app()).post("/t/holidays/preview").send({ content: CSV }).expect(200);
    expect(res.body.dryRun).toBe(true);
    expect(res.body.counts).toEqual({ total: 3, applied: 2, unchanged: 0, skipped: 0, errors: 1 });
    expect(res.body.rows[2].errors[0]).toContain("not a real date");
    expect(holidayUpsert).not.toHaveBeenCalled();
    expect(calendarCreate).not.toHaveBeenCalled();
    expect(auditFn).not.toHaveBeenCalled();
  });

  it("an apply writes the good rows and audits counts only", async () => {
    const res = await request(app()).post("/t/holidays/apply").send({ content: CSV }).expect(200);
    expect(res.body.counts.applied).toBe(2);
    expect(holidayUpsert).toHaveBeenCalledTimes(2);
    expect(calendarCreate).toHaveBeenCalledTimes(1);
    expect(auditFn).toHaveBeenCalledWith("u-1", "hr.transfer_imported", "Workspace", "holidays", { dataset: "holidays", counts: res.body.counts });
  });

  it("a calendar the import creates becomes the default only when there is none", async () => {
    await request(app()).post("/t/holidays/apply").send({ content: "Calendar,Date,Name\nNew Cal,2026-05-01,May Day\n" });
    expect(calendarCreate.mock.calls[0][0]).toMatchObject({ data: { name: "New Cal", isDefault: true } });
    calendarCreate.mockClear();
    defaultCount.mockResolvedValue(1);
    await request(app()).post("/t/holidays/apply").send({ content: "Calendar,Date,Name\nOther Cal,2026-05-01,May Day\n" });
    expect(calendarCreate.mock.calls[0][0]).toMatchObject({ data: { name: "Other Cal", isDefault: false } });
  });

  it("a row refused on its own is skipped with the reason and the rest still apply", async () => {
    const { AppError } = await import("../../src/middleware/error.js");
    holidayUpsert.mockRejectedValueOnce(new AppError(409, "That day is locked."));
    const res = await request(app()).post("/t/holidays/apply").send({ content: CSV });
    expect(res.status).toBe(200);
    expect(res.body.rows[0]).toMatchObject({ action: "SKIP", errors: ["That day is locked."] });
    expect(res.body.rows[1].action).toBe("CREATE");
    expect(holidayUpsert).toHaveBeenCalledTimes(2);
  });

  it("an unexpected fault stops the import and still leaves an audit row", async () => {
    holidayUpsert.mockRejectedValueOnce(new Error("connection lost"));
    const res = await request(app()).post("/t/holidays/apply").send({ content: CSV });
    expect(res.status).toBe(500);
    expect(auditFn).toHaveBeenCalledWith("u-1", "hr.transfer_imported", "Workspace", "holidays", { dataset: "holidays", aborted: true });
  });

  it("a policy file on a plan without leave skips the leave sections", async () => {
    entitlements.leaveManagementEnabled = false;
    const doc = { format: "timesphere-hr-policy", version: 1, leaveTypes: [{ code: "EL", name: "Earned leave" }], leaveSettings: { leaveEnabled: true } };
    const res = await request(app()).post("/t/policy/preview").send({ content: JSON.stringify(doc) });
    expect(res.status).toBe(200);
    expect(res.body.rows.map((r: { action: string; errors: string[] }) => [r.action, r.errors[0]])).toEqual([
      ["SKIP", "Leave management is not included in this plan."],
      ["SKIP", "Leave management is not included in this plan."]
    ]);
  });

  it("an unchanged holiday is left alone", async () => {
    existingHoliday.mockResolvedValue({ name: "Christmas", isOptional: false });
    const res = await request(app()).post("/t/holidays/apply").send({ content: "Calendar,Date,Name,Optional\nHQ 2026,2026-12-25,Christmas,No\n" }).expect(200);
    expect(res.body.rows[0].action).toBe("UNCHANGED");
    expect(holidayUpsert).not.toHaveBeenCalled();
  });

  it("gates each dataset by the plan", async () => {
    expect((await request(app()).get("/t/wfh/export")).status).toBe(403);
    expect((await request(app()).post("/t/wfh/preview").send({ content: "Name,Date\nA,2026-12-14\n" })).status).toBe(403);
    entitlements.leaveManagementEnabled = false;
    expect((await request(app()).post("/t/leave-balances/preview").send({ content: "Name,Leave type,Balance\nA,EL,3\n" })).status).toBe(403);
  });

  it("attendance is export-only here (the integrations import reads the export)", async () => {
    expect((await request(app()).post("/t/attendance/preview").send({ content: "identifier,date,punch_in\n" })).status).toBe(422);
  });

  it("refuses an export range longer than 400 days or backwards", async () => {
    expect((await request(app()).get("/t/attendance/export?from=2025-01-01&to=2026-12-31")).status).toBe(422);
    expect((await request(app()).get("/t/attendance/export?from=2026-12-31&to=2026-01-01")).status).toBe(422);
  });

  it("refuses a policy file that is not a TimeSphere policy", async () => {
    expect((await request(app()).post("/t/policy/preview").send({ content: "{not json" })).status).toBe(422);
    expect((await request(app()).post("/t/policy/preview").send({ content: JSON.stringify({ format: "other" }) })).status).toBe(422);
  });
});
