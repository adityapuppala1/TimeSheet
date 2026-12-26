/**
 * HRMS plan 7 Task 2 (D11): the full and final (F&F) inputs file for the month's leavers. Days only: never an amount, a
 * reason or an interview. Through the real service (payroll-fnf.ts) on the in-memory tenant and through the router.
 * Invented data only.
 */
import { randomUUID } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import request from "supertest";
import { addType, addUser, emptyWorld, fakePrisma, matchWhere, type LeaveWorld } from "../helpers/leave-world.js";

let world: LeaveWorld = emptyWorld();
let exits: Array<Record<string, unknown>> = [];
let client: Record<string, unknown> = fakePrisma(world);
const entitlements: Record<string, boolean> = { leaveManagementEnabled: true, attendanceEnabled: true, hrPoliciesEnabled: true };
const gate = { payrollOn: true, offboardingOn: true, encashCap: 30 as number | null };
const audits: Array<{ actorId: string | undefined; action: string; entity: string; entityId?: string; metadata?: Record<string, unknown> }> = [];
const forecastCalls: Array<{ ids: string[]; asOf?: string }> = [];

vi.mock("../../src/config/prisma.js", () => ({ prisma: new Proxy({}, { get: (_t, key: string) => client[key] }) }));
vi.mock("../../src/config/tenant-context.js", () => ({
  requireTenantContext: () => ({ orgId: "org-1", orgSlug: "acme" }),
  tenantContext: { getStore: () => ({ orgId: "org-1", orgSlug: "acme" }) }
}));
vi.mock("../../src/services/plan-limits.service.js", () => ({
  isPlanningCapabilityAllowed: async (_org: string, cap: string) => Boolean(entitlements[cap]),
  getPlanningEntitlements: async () => ({ ...entitlements })
}));
vi.mock("../../src/services/planning.service.js", () => ({
  getPlanningSettings: async () => ({ workingDays: [1, 2, 3, 4, 5], defaultWeeklyCapacityHours: 40 })
}));
vi.mock("../../src/services/attendance-late-mark.service.js", () => ({ lateMarkMonthSummary: async () => [] }));
vi.mock("../../src/services/hrms-settings.service.js", () => ({
  isHrmsModuleOn: vi.fn(async (m: string) => (m === "offboarding" ? gate.offboardingOn : gate.payrollOn)),
  getHrmsSettings: vi.fn(async () => ({ includeBankInPayrollExport: false, payrollExportProfile: "GENERIC" }))
}));
vi.mock("../../src/services/audit.service.js", () => ({
  audit: vi.fn(async (actorId: string | undefined, action: string, entity: string, entityId?: string, metadata?: Record<string, unknown>) => {
    audits.push({ actorId, action, entity, entityId, metadata });
  })
}));
vi.mock("../../src/services/notify.service.js", () => ({ dispatchNotification: vi.fn(async () => undefined) }));
vi.mock("../../src/services/hr-change/hr-change.service.js", () => ({ isHrLockContention: () => false, eligibleCheckerIds: vi.fn(async () => ({ regular: [], superAdmins: [] })) }));
// The encashable figure is leave-liability.service.ts's own (pinned in its tests); here it is a fixture per person.
vi.mock("../../src/services/leave-liability.service.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../src/services/leave-liability.service.js")>();
  return {
    ...real,
    computeForecasts: vi.fn(async (people: Array<{ id: string }>, _cfg: unknown, opts: { asOf?: string }) => {
      forecastCalls.push({ ids: people.map((p) => p.id), asOf: opts.asOf });
      return new Map(people.map((p) => [p.id, { encashable: p.id === "u-asha" ? 6.5 : 0 }]));
    })
  };
});
vi.mock("../../src/services/leave.service.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../src/services/leave.service.js")>();
  return { ...real, isLeaveOn: async () => true };
});

const fnf = await import("../../src/services/hr-payroll/payroll-fnf.js");
const { hrPayrollExportRouter } = await import("../../src/controllers/hr-payroll-export.controller.js");
const { errorHandler } = await import("../../src/middleware/error.js");

const d = (k: string) => new Date(`${k}T00:00:00.000Z`);
const NOW = new Date("2026-12-05T10:00:00Z");
const MONTH = "2026-11";
let currentUser = { id: randomUUID(), permissions: ["hr:payroll"] };

function app() {
  const a = express();
  a.use((req, _res, next) => {
    req.user = { id: currentUser.id, name: "Meera Test", email: "m@example.test", role: "HR", permissions: [...currentUser.permissions] } as never;
    next();
  });
  a.use("/api/hr/payroll", hrPayrollExportRouter);
  a.use(errorHandler);
  return a;
}

beforeEach(() => {
  world = emptyWorld();
  client = fakePrisma(world);
  exits = [];
  audits.length = 0;
  forecastCalls.length = 0;
  Object.assign(gate, { payrollOn: true, offboardingOn: true, encashCap: 30 });
  client.workFromHomeRequest = { findMany: async () => [] };
  client.hrExit = { findMany: async (args: { where: Record<string, unknown> }) => exits.filter((r) => matchWhere(r, args.where, world)) };
  Object.assign(world.settings, { attendanceEnabled: true, leaveLiabilityEnabled: false, exitEncashmentMaxDays: 30 });
  addType(world, { code: "PL", isPaid: true });
  // Asha resigned and left on the 18th (deactivated): a leaver with an accepted exit.
  addUser(world, { id: "u-asha", name: "Asha Test", employeeCode: "E1", status: "INACTIVE", joinDate: d("2025-01-06"), lastWorkingDate: d("2026-11-18"), updatedAt: d("2026-11-20") });
  // Ravi's last day is the 27th, still active (serving notice): a leaver by D8, no exit record.
  addUser(world, { id: "u-ravi", name: "Ravi Test", employeeCode: "E2", joinDate: d("2024-04-01"), lastWorkingDate: d("2026-11-27") });
  // Kiran's exit is signed off: not in the file.
  addUser(world, { id: "u-kiran", name: "Kiran Test", employeeCode: "E3", status: "INACTIVE", joinDate: d("2024-04-01"), lastWorkingDate: d("2026-11-10"), updatedAt: d("2026-11-20") });
  // Meera stays.
  addUser(world, { id: "u-meera", name: "Meera Test", employeeCode: "E4", joinDate: d("2024-04-01") });
  exits.push(
    { id: "x1", userId: "u-asha", type: "RESIGNATION", status: "COMPLETED", noticeDays: 30, policyLastDay: d("2026-11-25"), lastWorkingDate: d("2026-11-18"), fnfStatus: "HANDED_OFF", reasonEnc: "cipher-reason", interviewEnc: "cipher-interview" },
    { id: "x2", userId: "u-kiran", type: "TERMINATION", status: "COMPLETED", noticeDays: 0, policyLastDay: d("2026-11-10"), lastWorkingDate: d("2026-11-10"), fnfStatus: "SIGNED_OFF" },
    // Withdrawn and out-of-month exits never count.
    { id: "x3", userId: "u-meera", type: "RESIGNATION", status: "WITHDRAWN", noticeDays: 30, policyLastDay: d("2026-11-29"), lastWorkingDate: d("2026-11-29"), fnfStatus: "PENDING" }
  );
});

const lines = (body: string) => body.replace(/^﻿/, "").split("\r\n").filter(Boolean);

describe("the F&F inputs file (D11)", () => {
  it("lists leavers and open-F&F exits of the month with last day, notice short-by, encashable days, paid and LOP days; never a reason or an amount", async () => {
    const out = await fnf.renderFnfCsv(MONTH, NOW);
    expect(out.filename).toBe("payroll-2026-11-fnf.csv");
    expect(out.rows).toBe(2);
    const [head, ...body] = lines(out.body);
    expect(head).toBe("Employee code,Name,Join date,Last working day,Exit type,Notice days,Policy last day,Notice short by (days),Encashable leave days,Paid days,Loss of pay days,F&F status");
    expect(body[0]).toBe("E1,Asha Test,2025-01-06,2026-11-18,Resignation,30,2026-11-25,7,6.5,18,0,Handed off");
    // Ravi: a D8 leaver with no exit record, exit columns blank.
    expect(body[1]).toBe("E2,Ravi Test,2024-04-01,2026-11-27,,,,,0,30,0,");
    expect(out.body).not.toMatch(/cipher|reason|interview|₹|INR|amount/i);
    // The encashable figure is read as of each person's last working day.
    expect(forecastCalls.map((c) => c.asOf).sort()).toEqual(["2026-11-18", "2026-11-27"]);
  });

  it("keeps the line of a leaver who is no longer tagged as an employee, and says so on it", async () => {
    Object.assign(world.users.find((u) => u.id === "u-asha")!, { accountType: "EXTERNAL" });
    const out = await fnf.renderFnfCsv(MONTH, NOW);
    expect(out.rows).toBe(2);
    const asha = l(lines(out.body), "E1").split(",");
    expect([asha[1], asha.at(-1)]).toEqual(["Asha Test", "Handed off (not tagged as an employee)"]);
    expect(l(lines(out.body), "E2").split(",").at(-1)).toBe("");
  });

  it("offboarding off: exit columns blank, leavers from D8 only; audited hr.payroll_fnf_exported", async () => {
    gate.offboardingOn = false;
    const out = await fnf.exportFnfCsv({ id: "u-hr", role: "HR", permissions: ["hr:payroll"] }, MONTH, NOW);
    const body = lines(out.body).slice(1);
    // Kiran's signed-off exit is not read with offboarding off: he is a D8 leaver like the others.
    expect(body.map((l) => l.split(",")[0])).toEqual(["E1", "E2", "E3"]);
    for (const l of body) expect(l.split(",").slice(4, 8)).toEqual(["", "", "", ""]);
    expect(l(body, "E1").split(",").at(-1)).toBe("");
    expect(audits).toEqual([{ actorId: "u-hr", action: "hr.payroll_fnf_exported", entity: "PayrollReport", entityId: MONTH, metadata: { month: MONTH, rows: 3 } }]);
    // No encashment rule: the column is blank.
    world.settings.exitEncashmentMaxDays = null;
    const noRule = await fnf.renderFnfCsv(MONTH, NOW);
    expect(lines(noRule.body)[1].split(",")[8]).toBe("");
  });

  it("a month locked before leavers were listed: the live D8 leavers it lacks are merged in, and the file says so", async () => {
    const svc = await import("../../src/services/payroll-export.service.js");
    // The pre-HRMS snapshot: no leavers, no HR columns (Asha and Kiran, deactivated, are not in it).
    const month = await svc.computePayrollMonth(MONTH, { now: NOW });
    world.payrollMonthSnapshot!.push({ id: "snap-1", month: MONTH, version: 1, report: JSON.stringify(month), summaryCsv: "", registerCsv: "", contentHash: "h".repeat(64), rowCount: month.report.rows.length, pendingItems: 0, forced: false, lockedById: "u-meera", lockedAt: NOW });
    world.payrollMonthLock!.push({ id: "lock-1", month: MONTH, status: "LOCKED", version: 1, snapshotId: "snap-1", lockedById: "u-meera", lockedAt: NOW });
    const out = await fnf.renderFnfCsv(MONTH, NOW);
    const all = lines(out.body);
    expect(out.rows).toBe(2);
    // Asha (merged from live, paid days 18) and Ravi (in the snapshot, a leaver by his last working day now).
    expect(all[1]).toBe("E1,Asha Test,2025-01-06,2026-11-18,Resignation,30,2026-11-25,7,6.5,18,0,Handed off");
    expect(all[2].startsWith("E2,Ravi Test,")).toBe(true);
    expect(all.slice(-2)).toEqual(["Notes", fnf.liveLeaversNote(1)]);
    expect(fnf.liveLeaversNote(1)).not.toMatch(/Asha|E1/);
    // A month locked the HRMS way, or live: no note.
    expect(lines((await fnf.renderFnfCsv("2026-10", NOW)).body)).not.toContain("Notes");
  });

  it("is served at /:month/fnf.csv to hr:payroll only", async () => {
    currentUser = { id: randomUUID(), permissions: ["users:manage"] };
    expect((await request(app()).get(`/api/hr/payroll/${MONTH}/fnf.csv`)).body.code).toBe("HR_PAYROLL_FORBIDDEN");
    currentUser = { id: randomUUID(), permissions: ["hr:payroll"] };
    const ok = await request(app()).get(`/api/hr/payroll/${MONTH}/fnf.csv`);
    expect(ok.status).toBe(200);
    expect(ok.headers["content-disposition"]).toBe('attachment; filename="payroll-2026-11-fnf.csv"');
    expect(ok.headers["cache-control"]).toBe("no-store");
    expect(audits.at(-1)?.action).toBe("hr.payroll_fnf_exported");
  });
});

function l(body: string[], code: string): string {
  return body.find((x) => x.startsWith(`${code},`))!;
}
