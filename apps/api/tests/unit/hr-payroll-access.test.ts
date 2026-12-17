/**
 * HRMS phase 7, Task 1: who runs payroll (plan 7 D2, D19) and the payroll switch turning the month lock on.
 *
 *   - Module off: assertPayrollAccess is the existing assertPayrollRole, byte for byte (ADMIN and SUPER_ADMIN).
 *   - Module on: the hr:payroll key on the active role; an ADMIN without it is 403 HR_PAYROLL_FORBIDDEN, and the legacy
 *     direct lock and unlock under /api/leave/payroll* are 409s.
 *   - Saving HR settings with payroll switched on turns GlobalAttendanceSettings.payrollLockEnabled on, audited in the
 *     same hr.settings_updated row; switching payroll off never turns the lock off.
 *
 * The control plane and the database are mocked; all people are invented.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { beforeEach, describe, expect, it, vi } from "vitest";

type Row = Record<string, unknown> & { id: string };

let hrRow: Row;
let attendanceRow: { id: string; payrollLockEnabled: boolean } | null;
const attendanceUpserts = vi.fn();
const auditFn = vi.fn().mockResolvedValue(undefined);
let lockWriteFails = false;
let plan: Record<string, unknown>;

const ENTERPRISE = {
  hrmsCoreEnabled: true,
  hrmsDocumentsEnabled: true,
  hrmsOnboardingEnabled: true,
  hrmsOffboardingEnabled: true,
  hrmsPayrollEnabled: true,
  attendanceEnabled: true,
  hrDocumentStorageMb: 2048
};

function freshRow(): Row {
  return {
    id: "global",
    enabled: true,
    documentsEnabled: false,
    onboardingEnabled: false,
    offboardingEnabled: false,
    payrollEnabled: false,
    noticeDaysByType: {},
    probationReviewCheckpoints: [30, 60, 90],
    includeBankInPayrollExport: false,
    checkerFallbackToSuperAdmin: false,
    hrRecordRetentionYears: 8,
    payrollExportProfile: "GENERIC",
    updatedById: "hra-1",
    createdAt: new Date("2026-12-14T00:00:00.000Z"),
    updatedAt: new Date("2026-12-14T00:00:00.000Z")
  };
}

vi.mock("../../src/config/prisma.js", () => ({
  prisma: {
    hrmsSettings: {
      upsert: async () => hrRow,
      findUnique: async () => hrRow,
      update: async ({ data }: { data: Record<string, unknown> }) => {
        hrRow = { ...hrRow, ...data };
        return hrRow;
      }
    },
    globalAttendanceSettings: {
      findUnique: async () => (attendanceRow ? { payrollLockEnabled: attendanceRow.payrollLockEnabled } : null),
      upsert: async (args: { update: { payrollLockEnabled: boolean } }) => {
        attendanceUpserts(args);
        if (lockWriteFails) throw new Error("connection lost");
        attendanceRow = { id: "global", payrollLockEnabled: args.update.payrollLockEnabled };
        return attendanceRow;
      }
    }
  }
}));
vi.mock("../../src/config/tenant-context.js", () => ({ requireTenantContext: () => ({ orgId: "org-1" }) }));
vi.mock("../../src/services/plan-limits.service.js", () => ({ getPlanningEntitlements: async () => ({ ...plan }) }));
vi.mock("../../src/utils/hr-crypto.js", () => ({ hrKeyRingConfigured: () => true }));
vi.mock("../../src/services/audit.service.js", () => ({ audit: (...a: unknown[]) => auditFn(...a) }));

const { saveHrmsSettings, getHrmsSettings, forgetHrmsStatus } = await import("../../src/services/hrms-settings.service.js");
const access = await import("../../src/services/hr-payroll/payroll-access.js");
const { payrollComputeOptions, publicPayrollComputeOptions } = await import("../../src/services/hr-payroll/payroll-options.js");
const { assertPayrollRole } = await import("../../src/services/payroll-lock.service.js");
const { validateAttendanceSettings } = await import("../../src/services/settings-save.service.js");

const OFF = { hrms: false } as const;
const ON = { hrms: true } as const;

/** The thrown error (or null), as a comparable object. */
function caught(fn: () => void): { status?: number; code?: string; message?: string } | null {
  try {
    fn();
    return null;
  } catch (e) {
    const err = e as { statusCode?: number; code?: string; message?: string };
    return { status: err.statusCode, code: err.code, message: err.message };
  }
}

const input = (over: Record<string, unknown> = {}) => {
  const rest: Record<string, unknown> = hrRow;
  return {
    enabled: rest.enabled,
    documentsEnabled: rest.documentsEnabled,
    onboardingEnabled: rest.onboardingEnabled,
    offboardingEnabled: rest.offboardingEnabled,
    payrollEnabled: rest.payrollEnabled,
    noticeDaysByType: rest.noticeDaysByType,
    probationReviewCheckpoints: rest.probationReviewCheckpoints,
    includeBankInPayrollExport: rest.includeBankInPayrollExport,
    checkerFallbackToSuperAdmin: rest.checkerFallbackToSuperAdmin,
    ...over
  };
};

beforeEach(() => {
  hrRow = freshRow();
  attendanceRow = { id: "global", payrollLockEnabled: false };
  lockWriteFails = false;
  plan = { ...ENTERPRISE };
  attendanceUpserts.mockClear();
  auditFn.mockClear();
  forgetHrmsStatus("org-1");
});

describe("assertPayrollAccess (D2)", () => {
  it("module off: ADMIN and SUPER_ADMIN pass, HR without ADMIN is refused, exactly as assertPayrollRole", () => {
    const cases = [
      { role: "ADMIN", permissions: [] },
      { role: "SUPER_ADMIN", permissions: ["hr:payroll"] },
      { role: "HR", permissions: ["hr:view", "hr:payroll"] },
      { role: "HR_ADMIN", permissions: ["hr:payroll", "hr:approve"] },
      { role: "EMPLOYEE", permissions: [] }
    ];
    for (const actor of cases) {
      expect(caught(() => access.assertPayrollAccess(actor, OFF)), actor.role).toEqual(caught(() => assertPayrollRole(actor)));
    }
    expect(caught(() => access.assertPayrollAccess({ role: "ADMIN", permissions: [] }, OFF))).toBeNull();
    expect(caught(() => access.assertPayrollAccess({ role: "HR", permissions: ["hr:payroll"] }, OFF))).toMatchObject({ status: 403 });
    // Off, the computation is built exactly as before.
    expect(payrollComputeOptions(OFF)).toEqual({ leavers: false, hrColumns: false });
    expect(caught(() => access.assertLegacyLockAllowed(OFF))).toBeNull();
    expect(caught(() => access.assertLegacyUnlockAllowed(OFF))).toBeNull();
  });

  it("module on: hr:payroll passes, ADMIN without it is 403 HR_PAYROLL_FORBIDDEN", () => {
    expect(caught(() => access.assertPayrollAccess({ role: "HR", permissions: ["hr:view", "hr:payroll"] }, ON))).toBeNull();
    expect(caught(() => access.assertPayrollAccess({ role: "SUPER_ADMIN", permissions: ["hr:payroll"] }, ON))).toBeNull();
    for (const actor of [{ role: "ADMIN", permissions: ["users:manage"] }, { role: "MANAGER", permissions: ["hr:view"] }, { role: "SUPER_ADMIN" }]) {
      expect(caught(() => access.assertPayrollAccess(actor, ON)), actor.role).toEqual({ status: 403, code: "HR_PAYROLL_FORBIDDEN", message: "Payroll is run by HR in People > Payroll." });
    }
    // On, the month lists leavers and carries the HR columns; the public API never the columns.
    expect(payrollComputeOptions(ON)).toEqual({ leavers: true, hrColumns: true });
    expect(publicPayrollComputeOptions(ON)).toEqual({ leavers: true, hrColumns: false });
    expect(publicPayrollComputeOptions(OFF)).toEqual({ leavers: false, hrColumns: false });
  });

  it("module on: the legacy lock is 409 PAYROLL_LOCK_NEEDS_APPROVAL and the legacy unlock 409 PAYROLL_REOPEN_NEEDS_REQUEST", () => {
    expect(caught(() => access.assertLegacyLockAllowed(ON))).toEqual({ status: 409, code: "PAYROLL_LOCK_NEEDS_APPROVAL", message: "Send the month for lock approval in People > Payroll." });
    expect(caught(() => access.assertLegacyUnlockAllowed(ON))).toEqual({ status: 409, code: "PAYROLL_REOPEN_NEEDS_REQUEST", message: "Ask to re-open the month in People > Payroll." });

    // Every /api/leave/payroll* route reads the mode and gates through assertPayrollAccess; lock and unlock add the
    // legacy refusals; no route keeps the old role check.
    const src = readFileSync(path.resolve(fileURLToPath(new URL("../../src/controllers/leave.controller.ts", import.meta.url))), "utf8");
    const routes = [...src.matchAll(/leaveRouter\.(get|post)\("(\/payroll[^"]*)"[\s\S]*?\n\}\);/g)];
    expect(routes.map((m) => m[2])).toEqual(["/payroll", "/payroll/register", "/payroll/lock", "/payroll/lock", "/payroll/unlock"]);
    for (const [body, , route] of routes) {
      expect(body, route).toMatch(/assertPayrollAccess\(req\.user!, (mode|await payrollModeOf\(\))\)/);
      expect(body, route).not.toMatch(/assertPayrollRole/);
    }
    const [, , , lock, unlock] = routes.map((m) => m[0]);
    expect(lock).toMatch(/assertLegacyLockAllowed\(mode\)/);
    expect(unlock).toMatch(/assertLegacyUnlockAllowed\(mode\)/);
    expect(src).not.toMatch(/assertPayrollRole/);
  });

  it("payrollModeOf reads the payroll module (plan, core and the switch)", async () => {
    expect(await access.payrollModeOf()).toEqual({ hrms: false });
    hrRow = { ...hrRow, payrollEnabled: true };
    forgetHrmsStatus("org-1");
    expect(await access.payrollModeOf()).toEqual({ hrms: true });
    hrRow = { ...hrRow, enabled: false };
    forgetHrmsStatus("org-1");
    expect(await access.payrollModeOf()).toEqual({ hrms: false });
  });
});

describe("the payroll switch and the month lock (D2)", () => {
  it("saving HR settings with payroll turned on turns the payroll month lock on, audited; turning payroll off leaves it on", async () => {
    const view = await saveHrmsSettings({ id: "hra-1", ip: "10.0.0.9" }, input({ payrollEnabled: true }));
    expect(view.payrollEnabled).toBe(true);
    expect(attendanceRow).toEqual({ id: "global", payrollLockEnabled: true });
    expect(attendanceUpserts).toHaveBeenCalledWith({ where: { id: "global" }, update: { payrollLockEnabled: true }, create: { id: "global", payrollLockEnabled: true } });
    expect(auditFn).toHaveBeenCalledTimes(1);
    const [actorId, action, , , metadata] = auditFn.mock.calls[0];
    expect([actorId, action]).toEqual(["hra-1", "hr.settings_updated"]);
    expect(metadata).toEqual({
      changed: ["payrollEnabled"],
      switches: { payrollEnabled: { from: false, to: true }, payrollLockEnabled: { from: false, to: true } }
    });

    // Off again: the lock stays on, and nothing about it is audited.
    attendanceUpserts.mockClear();
    auditFn.mockClear();
    await saveHrmsSettings({ id: "hra-1" }, input({ payrollEnabled: false }));
    expect(attendanceRow).toEqual({ id: "global", payrollLockEnabled: true });
    expect(attendanceUpserts).not.toHaveBeenCalled();
    expect(auditFn.mock.calls[0][4]).toEqual({ changed: ["payrollEnabled"], switches: { payrollEnabled: { from: true, to: false } } });

    // On again with the lock already on: no write, no lock switch in the audit.
    auditFn.mockClear();
    await saveHrmsSettings({ id: "hra-1" }, input({ payrollEnabled: true }));
    expect(attendanceUpserts).not.toHaveBeenCalled();
    expect(auditFn.mock.calls[0][4]).toEqual({ changed: ["payrollEnabled"], switches: { payrollEnabled: { from: false, to: true } } });
  });

  it("SF1: the MODULE turning on locks, not the raw switch: core switched on with payroll already on turns the lock on", async () => {
    hrRow = { ...hrRow, enabled: false, payrollEnabled: true };
    await saveHrmsSettings({ id: "hra-1" }, input({ enabled: true }));
    expect(attendanceRow).toEqual({ id: "global", payrollLockEnabled: true });
    expect(auditFn.mock.calls[0][4]).toEqual({
      changed: ["enabled"],
      switches: { enabled: { from: false, to: true }, payrollLockEnabled: { from: false, to: true } }
    });
  });

  it("SF1: core switched on while the plan has no payroll leaves the lock alone (the module stays off)", async () => {
    plan = { ...ENTERPRISE, hrmsPayrollEnabled: false };
    hrRow = { ...hrRow, enabled: false, payrollEnabled: true };
    await saveHrmsSettings({ id: "hra-1" }, input({ enabled: true }));
    expect(attendanceUpserts).not.toHaveBeenCalled();
    expect(attendanceRow).toEqual({ id: "global", payrollLockEnabled: false });
  });

  it("SF2: a failed lock write after the HR settings commit is still audited, then rethrown", async () => {
    lockWriteFails = true;
    await expect(saveHrmsSettings({ id: "hra-1" }, input({ payrollEnabled: true }))).rejects.toThrow("connection lost");
    expect(hrRow.payrollEnabled).toBe(true);
    expect(auditFn).toHaveBeenCalledTimes(1);
    expect(auditFn.mock.calls[0][4]).toEqual({ changed: ["payrollEnabled"], switches: { payrollEnabled: { from: false, to: true } } });
  });

  it("SF1: the attendance settings save refuses turning the month lock off while HR payroll is on (409)", async () => {
    hrRow = { ...hrRow, payrollEnabled: true };
    forgetHrmsStatus("org-1");
    await expect(validateAttendanceSettings({ payrollLockEnabled: false })).rejects.toMatchObject({
      statusCode: 409,
      code: "PAYROLL_LOCK_REQUIRED",
      message: "The payroll month lock stays on while HR payroll is on. Switch payroll off in People settings first."
    });
    // On stays allowed; and with the module off (switch or plan) the lock may be turned off as before.
    await expect(validateAttendanceSettings({ payrollLockEnabled: true })).resolves.toBeDefined();
    // A lapsed plan entitlement with the stored switch still on: the guard keeps enforcing the lock, so the save refuses too.
    plan = { ...ENTERPRISE, hrmsPayrollEnabled: false };
    forgetHrmsStatus("org-1");
    await expect(validateAttendanceSettings({ payrollLockEnabled: false })).rejects.toMatchObject({ statusCode: 409, code: "PAYROLL_LOCK_REQUIRED" });
    plan = { ...ENTERPRISE };
    hrRow = { ...hrRow, payrollEnabled: false };
    await expect(validateAttendanceSettings({ payrollLockEnabled: false })).resolves.toBeDefined();
  });

  it("with no attendance settings row yet, switching payroll on creates it with the lock on", async () => {
    attendanceRow = null;
    await saveHrmsSettings({ id: "hra-1" }, input({ payrollEnabled: true }));
    expect(attendanceRow).toEqual({ id: "global", payrollLockEnabled: true });
  });

  it("the export profile: parsed, saved, served, kept when absent, and read as GENERIC when stored wrong", async () => {
    expect((await getHrmsSettings()).payrollExportProfile).toBe("GENERIC");
    const saved = await saveHrmsSettings({ id: "hra-1" }, input({ payrollExportProfile: "KEKA" }));
    expect(saved.payrollExportProfile).toBe("KEKA");
    expect(auditFn.mock.calls[0][4]).toEqual({ changed: ["payrollExportProfile"], switches: {} });
    // A save without it keeps the stored one.
    auditFn.mockClear();
    const kept = await saveHrmsSettings({ id: "hra-1" }, input({ checkerFallbackToSuperAdmin: true }));
    expect(kept.payrollExportProfile).toBe("KEKA");
    await expect(saveHrmsSettings({ id: "hra-1" }, input({ payrollExportProfile: "SAP" }))).rejects.toMatchObject({ name: "ZodError" });
    await expect(saveHrmsSettings({ id: "hra-1" }, input({ payrollExportProfile: "keka" }))).rejects.toMatchObject({ name: "ZodError" });
    hrRow = { ...hrRow, payrollExportProfile: "SOMETHING" };
    expect((await getHrmsSettings()).payrollExportProfile).toBe("GENERIC");
  });
});
