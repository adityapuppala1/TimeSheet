/**
 * HRMS plan 7 Task 2 (D6, D7, D9, D10): the provider export, the corrections file and bank and PAN, through the real
 * service (payroll-render.ts) on the in-memory tenant, and through the router (hr-payroll-export.controller.ts) mounted
 * behind a fake sign-in. Invented data only; the limiter's store lives for the process, so each test signs in as its own
 * user.
 */
import { createHash, randomUUID } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import request from "supertest";
import { HR_PAYROLL_COLUMN_LABELS } from "@timesheet/shared";
import { addType, addUser, emptyWorld, fakePrisma, matchWhere, type LeaveWorld } from "../helpers/leave-world.js";

let world: LeaveWorld = emptyWorld();
let profiles: Array<Record<string, unknown>> = [];
let client: Record<string, unknown> = fakePrisma(world);
const entitlements: Record<string, boolean> = { leaveManagementEnabled: true, attendanceEnabled: true };
const gate = { moduleOn: true, includeBank: true };
const audits: Array<{ actorId: string | undefined; action: string; entity: string; entityId?: string; metadata?: Record<string, unknown> }> = [];
const notices: Array<Record<string, unknown>> = [];
const checkers = { regular: ["u-hr", "u-chk"], superAdmins: [] as string[] };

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
  isHrmsModuleOn: vi.fn(async () => gate.moduleOn),
  getHrmsSettings: vi.fn(async () => ({ includeBankInPayrollExport: gate.includeBank, payrollExportProfile: "GENERIC" }))
}));
vi.mock("../../src/services/audit.service.js", () => ({
  audit: vi.fn(async (actorId: string | undefined, action: string, entity: string, entityId?: string, metadata?: Record<string, unknown>) => {
    audits.push({ actorId, action, entity, entityId, metadata });
  })
}));
vi.mock("../../src/services/notify.service.js", () => ({
  dispatchNotification: vi.fn(async (args: Record<string, unknown>) => {
    notices.push(args);
  })
}));
vi.mock("../../src/services/hr-change/hr-change.service.js", () => ({
  isHrLockContention: () => false,
  eligibleCheckerIds: vi.fn(async (exclude: readonly string[]) => ({
    regular: checkers.regular.filter((id) => !exclude.includes(id)),
    superAdmins: checkers.superAdmins.filter((id) => !exclude.includes(id))
  }))
}));

const svc = await import("../../src/services/payroll-export.service.js");
const render = await import("../../src/services/hr-payroll/payroll-render.js");
const { formatPayrollNumber } = await import("../../src/services/hr-payroll/payroll-columns.js");
const { hrPayrollExportRouter } = await import("../../src/controllers/hr-payroll-export.controller.js");
const { errorHandler } = await import("../../src/middleware/error.js");
const { encryptHrField } = await import("../../src/utils/hr-crypto.js");
const { profileAad } = await import("../../src/services/hr-profile/profile-fields.js");

const d = (k: string) => new Date(`${k}T00:00:00.000Z`);
const NOW = new Date("2026-12-05T10:00:00Z");
const MONTH = "2026-11";
const ACCOUNT = "123456789012";
const PAN = "ABCDE1234F";

const HR_PAYROLL = ["hr:view", "hr:payroll"];
const HR_SENSITIVE = [...HR_PAYROLL, "hr:sensitive:view"];
const ADMIN = ["users:manage", "settings:manage", "audit:view"];

let currentUser = { id: "u-hr", permissions: HR_SENSITIVE };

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

/** A fresh limiter bucket: a new user id with the same name (the notice reads the actor's name from the users table). */
function as(perms: string[]) {
  const id = randomUUID();
  addUser(world, { id, name: "Meera Test", role: "HR" });
  currentUser = { id, permissions: perms };
}

const actor = (perms = HR_SENSITIVE, id = "u-hr") => ({ id, role: "HR", permissions: perms, ip: "127.0.0.1" });

beforeEach(() => {
  world = emptyWorld();
  client = fakePrisma(world);
  profiles = [];
  audits.length = 0;
  notices.length = 0;
  Object.assign(gate, { moduleOn: true, includeBank: true });
  client.workFromHomeRequest = { findMany: async () => [] };
  client.employeeProfile = { findMany: async (args: { where: Record<string, unknown> }) => profiles.filter((r) => matchWhere(r, args.where, world)) };
  world.settings.attendanceEnabled = true;
  addType(world, { code: "PL", name: "Privilege leave", isPaid: true });
  addUser(world, { id: "u-asha", name: "Asha Test", employeeCode: "E1", joinDate: d("2025-01-06") });
  addUser(world, { id: "u-kiran", name: "=Kiran Test", employeeCode: "E2", joinDate: d("2026-11-10") });
  addUser(world, { id: "u-hr", name: "Meera Test", employeeCode: "E9", role: "HR" });
  addUser(world, { id: "u-chk", name: "Ravi Test", employeeCode: "E8", role: "HR" });
  world.leaveRequest.push({ id: "l1", userId: "u-asha", leaveTypeId: "type-PL", startDate: d("2026-11-04"), endDate: d("2026-11-04"), startHalf: "FULL", endHalf: "FULL", status: "APPROVED", days: 1, leaveYear: 2026 });
  profiles.push({
    userId: "u-asha",
    bankAccountEnc: encryptHrField(ACCOUNT, profileAad("org-1", "u-asha", "bankAccount")),
    bankIfsc: "HDFC0001234",
    bankName: "Test Bank",
    accountHolderName: "Asha Test",
    panEnc: encryptHrField(PAN, profileAad("org-1", "u-asha", "pan"))
  });
});

/** Lock the month at `version` with a snapshot of the given report (the shape payroll-lock.service.ts stores). */
async function lockAt(version: number, edit?: (r: Awaited<ReturnType<typeof svc.computePayrollMonth>>) => void) {
  const month = await svc.computePayrollMonth(MONTH, { now: NOW, leavers: true, hrColumns: true });
  edit?.(month);
  const id = `snap-${version}`;
  world.payrollMonthSnapshot!.push({ id, month: MONTH, version, report: JSON.stringify(month), summaryCsv: "", registerCsv: "", contentHash: "h".repeat(64), rowCount: month.report.rows.length, pendingItems: 0, forced: false, lockedById: "u-chk", lockedAt: NOW });
  const lock = world.payrollMonthLock!.find((r) => r.month === MONTH);
  if (lock) Object.assign(lock, { status: "LOCKED", version, snapshotId: id });
  else world.payrollMonthLock!.push({ id: "lock-1", month: MONTH, status: "LOCKED", version, snapshotId: id, lockedById: "u-chk", lockedAt: NOW });
  return month;
}

const lines = (body: string) => body.replace(/^\uFEFF/, "").split("\r\n");
const input = (over: Partial<Parameters<typeof render.renderPayrollCsv>[0]> = {}) => ({ month: MONTH, profile: "GENERIC" as const, withBank: false, corrections: false, version: null, actor: actor(), now: NOW, ...over });

describe("the export file (D7, D9)", () => {
  it("GENERIC columns follow HR_PAYROLL_COLUMNS; overtime and late marks appear only when their features are on", async () => {
    const out = await render.renderPayrollCsv(input());
    const L = HR_PAYROLL_COLUMN_LABELS;
    expect(lines(out.body)[0]).toBe([L.employeeCode, L.name, L.joinDate, L.lastWorkingDate, L.status, L.calendarDays, L.workingDays, L.paidDays, L.lopDays, "Privilege leave", L.halfDays, L.wfhDays].join(","));
    expect(out.rows).toBe(4);
    expect(out.version).toBeNull();
    // A locked month whose report had overtime and late marks on carries both columns.
    await lockAt(1, (m) => {
      m.report.overtime = { basis: "APPROVED" };
      m.report.rules.lateMarks = true;
      for (const r of m.report.rows) Object.assign(r, { overtimeHours: 1.5, lateCount: 2 });
    });
    const locked = await render.renderPayrollCsv(input());
    expect(lines(locked.body)[0]).toContain(`Privilege leave,${L.halfDays},${L.overtimeHours},${L.lateMarks},${L.wfhDays}`);
    expect(locked.version).toBe(1);
    expect(locked.filename).toBe("payroll-2026-11-generic-v1.csv");
  });

  it("numbers print as 12, 12.5, 7.25; never -0, an exponent or a thousands separator", () => {
    expect(formatPayrollNumber(12)).toBe("12");
    expect(formatPayrollNumber(12.5)).toBe("12.5");
    expect(formatPayrollNumber(7.25)).toBe("7.25");
    expect(formatPayrollNumber(7.2)).toBe("7.2");
    expect(formatPayrollNumber(0.1 + 0.2)).toBe("0.3");
    expect(formatPayrollNumber(-0)).toBe("0");
    expect(formatPayrollNumber(-0.001)).toBe("0");
    expect(formatPayrollNumber(-2.5)).toBe("-2.5");
    expect(formatPayrollNumber(1e-7)).toBe("0");
    expect(formatPayrollNumber(1234567.891)).toBe("1234567.89");
    expect(formatPayrollNumber(1e21)).not.toMatch(/e/i);
    expect(formatPayrollNumber(Number.NaN)).toBe("");
  });

  it("a locked month re-exports the same bytes for the same profile; the sha256 is in hr.payroll_exported", async () => {
    await lockAt(1);
    const a = await render.exportPayrollCsv(actor(), input());
    // Live data changes after the lock: the locked export does not.
    world.leaveRequest.push({ id: "l2", userId: "u-asha", leaveTypeId: "type-PL", startDate: d("2026-11-05"), endDate: d("2026-11-05"), startHalf: "FULL", endHalf: "FULL", status: "APPROVED", days: 1, leaveYear: 2026 });
    const b = await render.exportPayrollCsv(actor(), input());
    expect(b.body).toBe(a.body);
    expect(b.sha256).toBe(a.sha256);
    expect(a.sha256).toBe(createHash("sha256").update(Buffer.from(a.body, "utf8")).digest("hex"));
    const rows = audits.filter((x) => x.action === "hr.payroll_exported");
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ actorId: "u-hr", entity: "PayrollReport", entityId: MONTH });
    expect(rows[0].metadata).toEqual({ month: MONTH, version: 1, profile: "GENERIC", rows: 4, corrections: false, exportSha256: a.sha256 });
    // An older version by number.
    await lockAt(3);
    const v1 = await render.renderPayrollCsv(input({ version: 1 }));
    expect(v1.body).toBe(a.body);
    await expect(render.renderPayrollCsv(input({ version: 2 }))).rejects.toMatchObject({ statusCode: 404, code: "HR_PAYROLL_VERSION_NOT_FOUND" });
  });

  it("every cell goes through csvCell: a name starting with = is neutralised; UTF-8 BOM and CRLF", async () => {
    const out = await render.renderPayrollCsv(input());
    expect(out.body.startsWith("﻿")).toBe(true);
    expect(out.body.endsWith("\r\n")).toBe(true);
    expect(out.body.replace(/\r\n/g, "")).not.toContain("\n");
    const kiran = lines(out.body).find((l) => l.startsWith("E2,"))!;
    expect(kiran.split(",")[1]).toBe("'=Kiran Test");
    expect(kiran.split(",")[4]).toBe("NEW");
  });
});

describe("bank and PAN (D10)", () => {
  it("bank columns are absent without bank=1, 403 without the setting or hr:sensitive:view, and present and decrypted with all three", async () => {
    as(HR_SENSITIVE);
    const plain = await request(app()).get(`/api/hr/payroll/${MONTH}/export.csv?profile=generic`);
    expect(plain.status).toBe(200);
    expect(plain.text).not.toContain(ACCOUNT);
    expect(plain.text).not.toContain("IFSC");
    expect(plain.headers["cache-control"]).toBe("no-store");
    expect(plain.headers["content-type"]).toMatch(/^text\/csv/);
    expect(plain.headers["content-disposition"]).toBe('attachment; filename="payroll-2026-11-generic.csv"');

    as(HR_PAYROLL);
    const noKey = await request(app()).get(`/api/hr/payroll/${MONTH}/export.csv?profile=GENERIC&bank=1`);
    expect(noKey.status).toBe(403);
    expect(noKey.body).toMatchObject({ code: "HR_PAYROLL_BANK_FORBIDDEN", message: "Exporting bank details needs the workspace setting and sensitive-field access." });

    as(HR_SENSITIVE);
    gate.includeBank = false;
    const noSetting = await request(app()).get(`/api/hr/payroll/${MONTH}/export.csv?profile=GENERIC&bank=1`);
    expect(noSetting.status).toBe(403);
    expect(noSetting.body.code).toBe("HR_PAYROLL_BANK_FORBIDDEN");

    gate.includeBank = true;
    const ok = await request(app()).get(`/api/hr/payroll/${MONTH}/export.csv?profile=GENERIC&bank=1`);
    expect(ok.status).toBe(200);
    const head = lines(ok.text)[0].split(",");
    expect(head.slice(-5)).toEqual(["Bank account number", "IFSC", "Bank name", "Account holder name", "PAN"]);
    const asha = lines(ok.text).find((l) => l.startsWith("E1,"))!.split(",");
    expect(asha.slice(-5)).toEqual([ACCOUNT, "HDFC0001234", "Test Bank", "Asha Test", PAN]);
    // No profile: empty cells, not absent.
    expect(lines(ok.text).find((l) => l.startsWith("E2,"))!.split(",").slice(-5)).toEqual(["", "", "", "", ""]);
  });

  it("a bank export is audited hr.payroll_sensitive_exported with counts only and tells the other hr:approve holders in-app", async () => {
    await render.exportPayrollCsv(actor(), input({ withBank: true }));
    const sensitive = audits.find((x) => x.action === "hr.payroll_sensitive_exported")!;
    expect(sensitive).toMatchObject({ actorId: "u-hr", entity: "PayrollReport", entityId: MONTH });
    expect(sensitive.metadata).toEqual({ month: MONTH, version: null, profile: "GENERIC", rows: 4 });
    await vi.waitFor(() => expect(notices).toHaveLength(1));
    expect(notices[0]).toMatchObject({ userId: "u-chk", category: "hr.payroll", body: "Meera Test exported bank details for November 2026." });
    expect(notices[0].email).toBeUndefined();
    // Without bank, no sensitive audit and no notice.
    audits.length = 0;
    notices.length = 0;
    await render.exportPayrollCsv(actor(), input());
    expect(audits.map((x) => x.action)).toEqual(["hr.payroll_exported"]);
    expect(notices).toHaveLength(0);
  });

  it("exportPayrollCsv re-checks the bank gate itself: no hr:sensitive:view, or the setting off, is 403 before any file or audit", async () => {
    const refused = (p: Promise<unknown>) => p.then(() => null, (e: { statusCode?: number; code?: string }) => [e.statusCode, e.code]);
    expect(await refused(render.exportPayrollCsv(actor(HR_PAYROLL), input({ withBank: true })))).toEqual([403, "HR_PAYROLL_BANK_FORBIDDEN"]);
    gate.includeBank = false;
    expect(await refused(render.exportPayrollCsv(actor(), input({ withBank: true })))).toEqual([403, "HR_PAYROLL_BANK_FORBIDDEN"]);
    expect(audits).toHaveLength(0);
    expect(notices).toHaveLength(0);
    // Without bank the setting is not needed.
    expect((await render.exportPayrollCsv(actor(HR_PAYROLL), input())).rows).toBe(4);
  });

  it("no audit row, log line or error message contains a bank number, a PAN or a figure", async () => {
    const logged: string[] = [];
    const capture = (...args: unknown[]) => void logged.push(args.map(String).join(" "));
    const spies = [vi.spyOn(console, "error").mockImplementation(capture), vi.spyOn(console, "warn").mockImplementation(capture), vi.spyOn(console, "log").mockImplementation(capture)];
    await render.exportPayrollCsv(actor(), input({ withBank: true }));
    // A damaged ciphertext refuses the whole file with a fixed message (never blank bank cells, never the value).
    profiles[0].panEnc = String(profiles[0].panEnc).slice(0, -6) + "AAAAAA";
    const error = await render.exportPayrollCsv(actor(), input({ withBank: true })).catch((e: unknown) => e as Error & { code?: string; statusCode?: number });
    expect(error).toMatchObject({ statusCode: 503, code: "HR_PAYROLL_BANK_UNREADABLE" });
    for (const s of spies) s.mockRestore();
    const text = JSON.stringify(audits) + logged.join("\n") + String(error.message) + JSON.stringify(notices);
    for (const secret of [ACCOUNT, PAN, "HDFC0001234", "Test Bank", "Asha Test"]) expect(text).not.toContain(secret);
    // hr.payroll_lock_enforced (Task 3 review: payrollModeOf turns the stored lock flag on) carries only a switch.
    for (const row of audits.filter((a) => a.action !== "hr.payroll_lock_enforced")) for (const key of Object.keys(row.metadata ?? {})) expect(["month", "version", "profile", "rows", "corrections", "exportSha256"]).toContain(key);
  });
});

describe("corrections (D6, D7)", () => {
  it("corrections=1 lists only changed rows between v2 and v1 with integer-exact deltas; v1 is 422 HR_PAYROLL_NO_PREVIOUS_VERSION", async () => {
    await lockAt(1, (m) => {
      m.report.overtime = { basis: "APPROVED" };
      for (const r of m.report.rows) r.overtimeHours = 0.3;
    });
    await expect(render.renderPayrollCsv(input({ corrections: true }))).rejects.toMatchObject({ statusCode: 422, code: "HR_PAYROLL_NO_PREVIOUS_VERSION" });
    await lockAt(2, (m) => {
      m.report.overtime = { basis: "APPROVED" };
      for (const r of m.report.rows) r.overtimeHours = 0.1 + 0.2;
      const asha = m.report.rows.find((r) => r.userId === "u-asha")!;
      asha.payableDays = 28.5;
      asha.lossOfPayDays = 1.5;
      asha.leave = { PL: 2.5 };
      asha.overtimeHours = 2.05;
      // Kiran is no longer in version 2.
      m.report.rows = m.report.rows.filter((r) => r.userId !== "u-kiran");
    });
    const out = await render.renderPayrollCsv(input({ corrections: true }));
    expect(out.filename).toBe("payroll-2026-11-generic-v2-corrections.csv");
    expect(out.rows).toBe(2);
    const [head, ...body] = lines(out.body).filter(Boolean);
    const cols = head.split(",");
    expect(cols[0]).toBe("Change");
    expect(cols).toContain("Paid days change");
    expect(cols).toContain("Overtime hours change");
    expect(cols).not.toContain("Name change");
    const cell = (line: string, name: string) => line.split(",")[cols.indexOf(name)];
    const asha = body.find((l) => l.includes(",E1,"))!;
    expect(cell(asha, "Change")).toBe("Changed");
    expect(cell(asha, "Paid days")).toBe("28.5");
    expect(cell(asha, "Paid days change")).toBe("-1.5");
    expect(cell(asha, "Loss of pay days change")).toBe("1.5");
    expect(cell(asha, "Privilege leave change")).toBe("1.5");
    expect(cell(asha, "Overtime hours change")).toBe("1.75");
    const kiran = body.find((l) => l.includes(",E2,"))!;
    expect(cell(kiran, "Change")).toBe("Removed");
    // Only the changed and removed people: nobody whose figures are the same (0.1 + 0.2 equals 0.3 in centi-hours).
    expect(body.find((l) => l.includes(",E9,"))).toBeUndefined();
    await expect(render.renderPayrollCsv(input({ corrections: true, version: 1 }))).rejects.toMatchObject({ statusCode: 422, code: "HR_PAYROLL_NO_PREVIOUS_VERSION" });
    // An open month has no corrections file.
    world.payrollMonthLock![0].status = "UNLOCKED";
    await expect(render.renderPayrollCsv(input({ corrections: true }))).rejects.toMatchObject({ statusCode: 422, code: "HR_PAYROLL_NO_PREVIOUS_VERSION" });
  });
});

describe("the routes", () => {
  it("ADMIN without hr:payroll is 403; the 31st export in an hour is 429", async () => {
    as(ADMIN);
    for (const moduleOn of [true, false]) {
      gate.moduleOn = moduleOn;
      const res = await request(app()).get(`/api/hr/payroll/${MONTH}/export.csv?profile=GENERIC`);
      expect(res.status).toBe(403);
      expect(res.body.code).toBe("HR_PAYROLL_FORBIDDEN");
    }
    gate.moduleOn = true;
    as(HR_PAYROLL);
    for (let i = 0; i < 30; i++) expect((await request(app()).get(`/api/hr/payroll/${MONTH}/export.csv?profile=GENERIC`)).status).toBe(200);
    const over = await request(app()).get(`/api/hr/payroll/${MONTH}/export.csv?profile=GENERIC`);
    expect(over.status).toBe(429);
    expect(over.body.code).toBe("HR_PAYROLL_EXPORT_LIMIT");
    // A sensitive export has its own, smaller allowance.
    as(HR_SENSITIVE);
    for (let i = 0; i < 10; i++) expect((await request(app()).get(`/api/hr/payroll/${MONTH}/export.csv?profile=GENERIC&bank=1`)).status).toBe(200);
    expect((await request(app()).get(`/api/hr/payroll/${MONTH}/export.csv?profile=GENERIC&bank=1`)).body.code).toBe("HR_PAYROLL_EXPORT_LIMIT");
    expect((await request(app()).get(`/api/hr/payroll/${MONTH}/export.csv?profile=GENERIC`)).status).toBe(200);
  }, 30_000);

  it("refuses a bad month, an unknown profile and a bad flag with fixed messages; reads still work with the module off", async () => {
    as(HR_PAYROLL);
    const badMonth = await request(app()).get("/api/hr/payroll/2026-13/export.csv?profile=GENERIC");
    expect(badMonth.status).toBe(422);
    expect(badMonth.body.code).toBe("HR_PAYROLL_MONTH_INVALID");
    const badProfile = await request(app()).get(`/api/hr/payroll/${MONTH}/export.csv?profile=%3Dcmd`);
    expect(badProfile.status).toBe(422);
    expect(badProfile.body).toMatchObject({ code: "HR_PAYROLL_PROFILE_INVALID", message: "Choose one of the export formats." });
    const noProfile = await request(app()).get(`/api/hr/payroll/${MONTH}/export.csv`);
    expect(noProfile.body.code).toBe("HR_PAYROLL_PROFILE_INVALID");
    const badFlag = await request(app()).get(`/api/hr/payroll/${MONTH}/export.csv?profile=GENERIC&corrections=2`);
    expect(badFlag.status).toBe(422);
    expect(badFlag.body.code).toBe("HR_PAYROLL_EXPORT_INVALID");
    expect(badFlag.body.message).not.toContain("2");
    const extra = await request(app()).get(`/api/hr/payroll/${MONTH}/export.csv?profile=GENERIC&userId=u-asha`);
    expect(extra.status).toBe(422);
    gate.moduleOn = false;
    const off = await request(app()).get(`/api/hr/payroll/${MONTH}/export.csv?profile=keka`);
    expect(off.status).toBe(200);
    expect(off.headers["content-disposition"]).toBe('attachment; filename="payroll-2026-11-keka.csv"');
    const register = await request(app()).get(`/api/hr/payroll/${MONTH}/register.csv`);
    expect(register.status).toBe(200);
    expect(register.text).toContain("Legend");
    expect(audits.at(-1)).toMatchObject({ action: "hr.payroll_exported", metadata: { month: MONTH, file: "register" } });
    // A path the router does not serve passes through untouched.
    expect((await request(app()).get(`/api/hr/payroll/${MONTH}`)).status).toBe(404);
  });
});
