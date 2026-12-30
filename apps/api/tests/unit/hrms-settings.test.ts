/**
 * HRMS phase 1a, Task 6: the workspace switch (`HrmsSettings`) and the entitlement-aware status.
 *
 * Pure: computeHrmsStatus (what the plan includes, what is switched on, and the two dependency
 * rules: sub-modules need core, payroll also needs attendance).
 * Service: getHrmsSettings (lazy single row; corrupt JSON reads as defaults, Review Focus 4) and
 * saveHrmsSettings (only a false-to-true switch needs the plan, Review Focus 3; audited with key
 * names only).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ZodError } from "zod";
import { HRMS_MODULES_NOT_READY } from "@timesheet/shared";

type Row = Record<string, unknown> & { id: string };

function freshRow(): Row {
  return {
    id: "global",
    enabled: false,
    documentsEnabled: false,
    onboardingEnabled: false,
    offboardingEnabled: false,
    payrollEnabled: false,
    positionsEnabled: false,
    hiringEnabled: false,
    performanceEnabled: false,
    helpdeskEnabled: false,
    expensesEnabled: false,
    assetsEnabled: false,
    payEnabled: false,
    announcementsEnabled: false,
    surveysEnabled: false,
    trainingEnabled: false,
    benefitsEnabled: false,
    learningEnabled: false,
    salaryEnabled: false,
    connectorsEnabled: false,
    positionRequired: false,
    overBudgetRule: "ANYONE",
    noticeDaysByType: null,
    probationReviewCheckpoints: null,
    includeBankInPayrollExport: false,
    checkerFallbackToSuperAdmin: false,
    updatedById: null,
    createdAt: new Date("2026-12-14T00:00:00.000Z"),
    updatedAt: new Date("2026-12-14T00:00:00.000Z")
  };
}

let row: Row = freshRow();
const upsert = vi.fn(async () => row);
const update = vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
  row = { ...row, ...data, updatedAt: new Date("2026-12-14T10:00:00.000Z") };
  return row;
});
const auditFn = vi.fn().mockResolvedValue(undefined);
const entitlementsCalls = vi.fn();
let keyRingConfigured = true;

const TEAM = {
  hrmsCoreEnabled: true,
  hrmsDocumentsEnabled: true,
  hrmsOnboardingEnabled: true,
  hrmsOffboardingEnabled: false,
  hrmsPayrollEnabled: false,
  hrmsPositionsEnabled: false,
  hrmsHiringEnabled: true,
  hrmsPerformanceEnabled: false,
  hrmsHelpdeskEnabled: false,
  hrmsExpensesEnabled: false,
  hrmsAssetsEnabled: false,
  hrmsPayEnabled: false,
  hrmsAnnouncementsEnabled: false,
  hrmsSurveysEnabled: false,
  hrmsTrainingEnabled: false,
  hrmsBenefitsEnabled: false,
  hrmsLearningEnabled: false,
  hrmsSalaryEnabled: false,
  hrmsConnectorsEnabled: false,
  attendanceEnabled: true,
  hrDocumentStorageMb: 2048
};
const STARTER = { ...TEAM, hrmsCoreEnabled: false, hrmsDocumentsEnabled: false, hrmsOnboardingEnabled: false, hrmsHiringEnabled: false, hrDocumentStorageMb: 0 };
let entitlements: typeof TEAM = { ...TEAM };

vi.mock("../../src/config/prisma.js", () => ({
  prisma: {
    hrmsSettings: {
      upsert: (...a: unknown[]) => upsert(...(a as [])),
      findUnique: async () => row,
      update: (...a: unknown[]) => update(...(a as [{ data: Record<string, unknown> }]))
    }
  }
}));
vi.mock("../../src/config/tenant-context.js", () => ({ requireTenantContext: () => ({ orgId: "org-1" }) }));
vi.mock("../../src/services/plan-limits.service.js", () => ({
  getPlanningEntitlements: async (orgId: string) => {
    entitlementsCalls(orgId);
    return { ...entitlements };
  }
}));
vi.mock("../../src/utils/hr-crypto.js", () => ({ hrKeyRingConfigured: () => keyRingConfigured }));
vi.mock("../../src/services/audit.service.js", () => ({ audit: (...a: unknown[]) => auditFn(...a) }));

const {
  computeHrmsStatus,
  getHrmsSettings,
  saveHrmsSettings,
  getHrmsStatus,
  getHrmsStatusCached,
  forgetHrmsStatus,
  assertHrmsModuleEnabled,
  HRMS_SETTINGS_ID
} = await import(
  "../../src/services/hrms-settings.service.js"
);
const { AppError } = await import("../../src/middleware/error.js");

const ALL_ON = {
  enabled: true,
  documentsEnabled: true,
  onboardingEnabled: true,
  offboardingEnabled: true,
  payrollEnabled: true,
  positionsEnabled: true,
  hiringEnabled: true,
  performanceEnabled: false,
  helpdeskEnabled: false,
  expensesEnabled: false,
  assetsEnabled: false,
  payEnabled: false,
  announcementsEnabled: false,
  surveysEnabled: false,
  trainingEnabled: false,
  benefitsEnabled: false,
  learningEnabled: false,
  salaryEnabled: false,
  connectorsEnabled: false,
  noticeDaysByType: {},
  probationReviewCheckpoints: [30, 60, 90],
  includeBankInPayrollExport: false,
  checkerFallbackToSuperAdmin: false
};
const ALL_OFF = { ...ALL_ON, enabled: false, documentsEnabled: false, onboardingEnabled: false, offboardingEnabled: false, payrollEnabled: false, positionsEnabled: false, hiringEnabled: false };

beforeEach(() => {
  row = freshRow();
  keyRingConfigured = true;
  entitlements = { ...TEAM };
  upsert.mockClear();
  update.mockClear();
  auditFn.mockClear();
  entitlementsCalls.mockClear();
  forgetHrmsStatus("org-1");
});

describe("computeHrmsStatus", () => {
  it("TEAM-like entitlements with every switch on: offboarding and payroll stay off", () => {
    const s = computeHrmsStatus(TEAM, ALL_ON);
    expect(s.entitled).toEqual({ core: true, documents: true, onboarding: true, offboarding: false, payroll: false, positions: false, hiring: true, performance: false, helpdesk: false, expenses: false, assets: false, pay: false, announcements: false, surveys: false, training: false, benefits: false, connectors: false, learning: false, salary: false });
    expect(s.enabled).toEqual({ core: true, documents: true, onboarding: true, offboarding: false, payroll: false, positions: false, hiring: true, performance: false, helpdesk: false, expenses: false, assets: false, pay: false, announcements: false, surveys: false, training: false, benefits: false, connectors: false, learning: false, salary: false });
    expect(s.documentStorageMb).toBe(2048);
  });

  it("core switched off: every module reads not enabled, entitlement unchanged", () => {
    const s = computeHrmsStatus(TEAM, { ...ALL_ON, enabled: false });
    expect(s.entitled).toEqual({ core: true, documents: true, onboarding: true, offboarding: false, payroll: false, positions: false, hiring: true, performance: false, helpdesk: false, expenses: false, assets: false, pay: false, announcements: false, surveys: false, training: false, benefits: false, connectors: false, learning: false, salary: false });
    expect(Object.values(s.enabled).every((v) => v === false)).toBe(true);
  });

  it("an override granting documents without core is not entitled", () => {
    const s = computeHrmsStatus({ ...STARTER, hrmsDocumentsEnabled: true, hrDocumentStorageMb: 500 }, ALL_ON);
    expect(s.entitled.core).toBe(false);
    expect(s.entitled.documents).toBe(false);
    expect(s.enabled.documents).toBe(false);
    // No documents module, no storage to speak of.
    expect(s.documentStorageMb).toBe(0);
  });

  it("payroll needs the attendance entitlement as well as core", () => {
    const enterprise = { ...TEAM, hrmsOffboardingEnabled: true, hrmsPayrollEnabled: true };
    expect(computeHrmsStatus(enterprise, ALL_ON).entitled.payroll).toBe(true);
    const noAttendance = computeHrmsStatus({ ...enterprise, attendanceEnabled: false }, ALL_ON);
    expect(noAttendance.entitled.payroll).toBe(false);
    expect(noAttendance.enabled.payroll).toBe(false);
    expect(noAttendance.entitled.offboarding).toBe(true);
  });
});

describe("getHrmsSettings", () => {
  it("returns defaults (off, {} notice days, [30,60,90]) when the row is new", async () => {
    const view = await getHrmsSettings();
    // Plan 6 D10: the retention period reads 8 (the column default) for a row that has none; plan 7 D9: the export
    // profile reads GENERIC.
    // Gap fix A5: the access log keep period reads 7 (the column default) for a row that has none.
    expect(view).toEqual({ ...ALL_OFF, hrRecordRetentionYears: 8, payrollExportProfile: "GENERIC", accessLogRetentionYears: 7, positionRequired: false, overBudgetRule: "ANYONE", updatedAt: null, encryptionKeysConfigured: true });
    // The single-row upsert on the fixed id: two first reads can never make two rows.
    expect(upsert).toHaveBeenCalledWith({ where: { id: HRMS_SETTINGS_ID }, update: {}, create: { id: HRMS_SETTINGS_ID } });
    expect(HRMS_SETTINGS_ID).toBe("global");
  });

  it("returns defaults for corrupt JSON columns instead of throwing (Review Focus 4)", async () => {
    row = { ...freshRow(), noticeDaysByType: "x", probationReviewCheckpoints: { a: 1 } };
    const view = await getHrmsSettings();
    expect(view.noticeDaysByType).toEqual({});
    expect(view.probationReviewCheckpoints).toEqual([30, 60, 90]);

    for (const [notice, checkpoints] of [
      [[1, 2], "nope"],
      [{ FULL_TIME: "30" }, [90, 30]],
      [{ WIZARD: 3 }, [1, 2, 3, 4, 5, 6, 7]],
      [42, null]
    ] as const) {
      row = { ...freshRow(), noticeDaysByType: notice, probationReviewCheckpoints: checkpoints };
      const v = await getHrmsSettings();
      expect(v.noticeDaysByType).toEqual({});
      expect(v.probationReviewCheckpoints).toEqual([30, 60, 90]);
    }
  });

  it("reads stored values back and reports when they were last saved", async () => {
    row = {
      ...freshRow(),
      enabled: true,
      noticeDaysByType: { FULL_TIME: 30, INTERN: 7 },
      probationReviewCheckpoints: [45, 90],
      updatedById: "u-1",
      updatedAt: new Date("2026-12-14T09:00:00.000Z")
    };
    const view = await getHrmsSettings();
    expect(view.enabled).toBe(true);
    expect(view.noticeDaysByType).toEqual({ FULL_TIME: 30, INTERN: 7 });
    expect(view.probationReviewCheckpoints).toEqual([45, 90]);
    expect(view.updatedAt).toBe("2026-12-14T09:00:00.000Z");
  });
});

describe("saveHrmsSettings", () => {
  it("refuses switching core on when the plan lacks hrmsCoreEnabled, with HRMS_NOT_IN_PLAN", async () => {
    entitlements = { ...STARTER };
    const err = await saveHrmsSettings({ id: "sa-1", role: "SUPER_ADMIN" }, { ...ALL_OFF, enabled: true }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AppError);
    expect(err).toMatchObject({ statusCode: 403, code: "HRMS_NOT_IN_PLAN", message: "People (HR) is not included in this plan." });
    expect(update).not.toHaveBeenCalled();
    expect(auditFn).not.toHaveBeenCalled();
  });

  it("refuses a sub-module the plan lacks, by name", async () => {
    row = { ...freshRow(), enabled: true };
    const err = await saveHrmsSettings({ id: "sa-1", role: "SUPER_ADMIN" }, { ...ALL_OFF, enabled: true, payrollEnabled: true }).catch((e: unknown) => e);
    expect(err).toMatchObject({ statusCode: 403, code: "HRMS_NOT_IN_PLAN" });
    expect((err as Error).message).toMatch(/is not included in this plan\.$/);
    expect(update).not.toHaveBeenCalled();
  });

  it("refuses a sub-module on while core is off, with HRMS_CORE_OFF", async () => {
    const err = await saveHrmsSettings({ id: "sa-1", role: "SUPER_ADMIN" }, { ...ALL_OFF, documentsEnabled: true }).catch((e: unknown) => e);
    expect(err).toMatchObject({ statusCode: 422, code: "HRMS_CORE_OFF", message: "Switch on People (HR) first." });
    expect(update).not.toHaveBeenCalled();
  });

  it("accepts a save that keeps enabled=true after a downgrade, and lets it be switched off (Review Focus 3)", async () => {
    row = { ...freshRow(), enabled: true, documentsEnabled: true, updatedById: "sa-1" };
    entitlements = { ...STARTER };

    const kept = await saveHrmsSettings({ id: "sa-1", role: "SUPER_ADMIN" }, { ...ALL_OFF, enabled: true, documentsEnabled: true, noticeDaysByType: { FULL_TIME: 60 } });
    expect(kept.enabled).toBe(true);
    expect(kept.noticeDaysByType).toEqual({ FULL_TIME: 60 });

    // Turning core off while the sub-module switch is carried unchanged is a turn-off: accepted.
    const off = await saveHrmsSettings({ id: "sa-1", role: "SUPER_ADMIN" }, { ...ALL_OFF, enabled: false, documentsEnabled: true, noticeDaysByType: { FULL_TIME: 60 } });
    expect(off.enabled).toBe(false);

    const allOff = await saveHrmsSettings({ id: "sa-1", role: "SUPER_ADMIN" }, { ...ALL_OFF, noticeDaysByType: { FULL_TIME: 60 } });
    expect(allOff.documentsEnabled).toBe(false);
    expect(update).toHaveBeenCalledTimes(3);
  });

  it("turning things off never needs the control plane, so it works while the plan read is failing", async () => {
    row = { ...freshRow(), enabled: true };
    await saveHrmsSettings({ id: "sa-1", role: "SUPER_ADMIN" }, ALL_OFF);
    expect(entitlementsCalls).not.toHaveBeenCalled();
  });

  it("refuses checkpoints that are not strictly increasing, a notice of 400 days and an unknown key", async () => {
    for (const body of [
      { ...ALL_OFF, probationReviewCheckpoints: [30, 30, 90] },
      { ...ALL_OFF, probationReviewCheckpoints: [90, 60] },
      { ...ALL_OFF, probationReviewCheckpoints: [0] },
      { ...ALL_OFF, probationReviewCheckpoints: [1, 2, 3, 4, 5, 6, 7] },
      { ...ALL_OFF, noticeDaysByType: { FULL_TIME: 400 } },
      { ...ALL_OFF, noticeDaysByType: { FULL_TIME: 1.5 } },
      { ...ALL_OFF, noticeDaysByType: { WIZARD: 10 } },
      { ...ALL_OFF, surprise: true },
      { ...ALL_OFF, enabled: "true" },
      { enabled: false },
      null,
      "x"
    ]) {
      await expect(saveHrmsSettings({ id: "sa-1", role: "SUPER_ADMIN" }, body)).rejects.toBeInstanceOf(ZodError);
    }
    expect(update).not.toHaveBeenCalled();
  });

  it("stores the PARSED values, not the raw body", async () => {
    await saveHrmsSettings({ id: "sa-1", role: "SUPER_ADMIN" }, { ...ALL_OFF, noticeDaysByType: { FULL_TIME: 30, CONTRACT: 15 }, probationReviewCheckpoints: [30, 90] });
    const data = update.mock.calls[0][0].data;
    expect(data).toMatchObject({
      noticeDaysByType: { FULL_TIME: 30, CONTRACT: 15 },
      probationReviewCheckpoints: [30, 90],
      updatedById: "sa-1"
    });
    expect(data).not.toHaveProperty("updatedAt");
    expect(data).not.toHaveProperty("id");
  });

  it("audits hr.settings_updated with the names of what changed, never a value", async () => {
    await saveHrmsSettings(
      { id: "hra-1", role: "SUPER_ADMIN" },
      { ...ALL_OFF, enabled: true, noticeDaysByType: { FULL_TIME: 45 }, probationReviewCheckpoints: [45, 90], includeBankInPayrollExport: true }
    );
    expect(auditFn).toHaveBeenCalledTimes(1);
    const [actorId, action, entity, entityId, metadata] = auditFn.mock.calls[0];
    expect([actorId, action, entity, entityId]).toEqual(["hra-1", "hr.settings_updated", "HrmsSettings", "global"]);
    expect(metadata).toEqual({
      changed: ["enabled", "noticeDaysByType", "probationReviewCheckpoints", "includeBankInPayrollExport"]
    });
    // No policy values: not the notice days, not the checkpoints.
    expect(JSON.stringify(metadata)).not.toContain("45");
    expect(JSON.stringify(metadata)).not.toContain("90");
  });

  it("an audit failure is not swallowed, and the status cache is already dropped (house convention: update, then audit)", async () => {
    row = { ...freshRow(), enabled: true };
    expect((await getHrmsStatusCached()).enabled.core).toBe(true);
    auditFn.mockRejectedValueOnce(new Error("audit down"));
    await expect(saveHrmsSettings({ id: "sa-1", role: "SUPER_ADMIN" }, ALL_OFF)).rejects.toThrow("audit down");
    expect(update).toHaveBeenCalledTimes(1);
    // The committed switch-off is visible at once, not after the TTL.
    expect((await getHrmsStatusCached()).enabled.core).toBe(false);
  });

  it("a save that changes nothing writes nothing and audits nothing", async () => {
    row = { ...freshRow(), noticeDaysByType: { INTERN: 7 }, updatedById: "sa-1" };
    const view = await saveHrmsSettings({ id: "sa-1", role: "SUPER_ADMIN" }, { ...ALL_OFF, noticeDaysByType: { INTERN: 7 } });
    expect(view.noticeDaysByType).toEqual({ INTERN: 7 });
    expect(update).not.toHaveBeenCalled();
    expect(auditFn).not.toHaveBeenCalled();
  });
});

describe("outside services", () => {
  const sold = { ...TEAM, hrmsConnectorsEnabled: true };

  it("need hiring, in the plan and in the workspace", () => {
    const on = { ...ALL_ON, connectorsEnabled: true };
    expect(computeHrmsStatus(sold, on).enabled).toMatchObject({ hiring: true, connectors: true });
    expect(computeHrmsStatus({ ...sold, hrmsHiringEnabled: false }, on).entitled.connectors).toBe(false);
    expect(computeHrmsStatus(sold, { ...on, hiringEnabled: false })).toMatchObject({ entitled: { connectors: true }, enabled: { connectors: false } });
    expect(computeHrmsStatus(sold, ALL_ON).enabled.connectors).toBe(false);
  });
});

describe("modules that are not built yet", () => {
  const SWITCHES = { performance: "performanceEnabled", helpdesk: "helpdeskEnabled", expenses: "expensesEnabled", assets: "assetsEnabled", pay: "payEnabled", announcements: "announcementsEnabled", surveys: "surveysEnabled", training: "trainingEnabled", benefits: "benefitsEnabled", connectors: "connectorsEnabled", learning: "learningEnabled", salary: "salaryEnabled" } as const;

  it("are in the plan when it sells them, and on only when switched on", () => {
    const sold = { ...TEAM, hrmsPerformanceEnabled: true, hrmsHelpdeskEnabled: true, hrmsExpensesEnabled: true, hrmsAssetsEnabled: true, hrmsPayEnabled: true };
    const s = computeHrmsStatus(sold, { ...ALL_ON, assetsEnabled: true });
    expect(s.entitled).toMatchObject({ performance: true, helpdesk: true, expenses: true, assets: true });
    expect(s.enabled).toMatchObject({ performance: false, helpdesk: false, expenses: false, assets: true });
  });

  it("cannot be switched on, whatever the plan and the key ring say", async () => {
    for (const module of HRMS_MODULES_NOT_READY) {
      row = { ...freshRow(), enabled: true };
      const key = SWITCHES[module as keyof typeof SWITCHES];
      const err = await saveHrmsSettings({ id: "sa-1", role: "SUPER_ADMIN" }, { ...ALL_OFF, enabled: true, [key]: true }).catch((e: unknown) => e);
      expect(err, module).toMatchObject({ statusCode: 409, code: "HRMS_MODULE_NOT_READY" });
    }
    expect(update).not.toHaveBeenCalled();
    expect(entitlementsCalls).not.toHaveBeenCalled();
  });
});

describe("saveHrmsSettings without an HR key ring", () => {
  it("refuses switching core on without a key ring, with HR_KEYS_MISSING, before asking the plan", async () => {
    keyRingConfigured = false;
    const err = await saveHrmsSettings({ id: "sa-1", role: "SUPER_ADMIN" }, { ...ALL_OFF, enabled: true }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AppError);
    expect(err).toMatchObject({ statusCode: 409, code: "HR_KEYS_MISSING", message: "Set HR_DATA_KEYS on the server before switching on People (HR)." });
    expect(entitlementsCalls).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
  });

  it("refuses switching ANY module on without a key ring (core already on), naming it, before asking the plan", async () => {
    row = { ...freshRow(), enabled: true, updatedById: "sa-0" };
    keyRingConfigured = false;
    for (const [field, label] of [
      ["documentsEnabled", "HR documents"],
      ["onboardingEnabled", "Onboarding"],
      ["offboardingEnabled", "Offboarding"],
      ["payrollEnabled", "Payroll hand-off"]
    ] as const) {
      const err = await saveHrmsSettings({ id: "sa-1", role: "SUPER_ADMIN" }, { ...ALL_OFF, enabled: true, [field]: true }).catch((e: unknown) => e);
      expect(err, field).toBeInstanceOf(AppError);
      expect(err, field).toMatchObject({ statusCode: 409, code: "HR_KEYS_MISSING", message: `Set HR_DATA_KEYS on the server before switching on ${label}.` });
    }
    expect(entitlementsCalls).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
  });

  it("still saves other fields while core stays on without a ring, and lets core be switched off", async () => {
    row = { ...freshRow(), enabled: true, updatedById: "sa-0" };
    keyRingConfigured = false;
    const kept = await saveHrmsSettings({ id: "sa-1", role: "SUPER_ADMIN" }, { ...ALL_OFF, enabled: true, noticeDaysByType: { FULL_TIME: 30 } });
    expect(kept.noticeDaysByType).toEqual({ FULL_TIME: 30 });
    const off = await saveHrmsSettings({ id: "sa-1", role: "SUPER_ADMIN" }, ALL_OFF);
    expect(off.enabled).toBe(false);
  });

  it("reports encryptionKeysConfigured in the view", async () => {
    expect((await getHrmsSettings()).encryptionKeysConfigured).toBe(true);
    keyRingConfigured = false;
    expect((await getHrmsSettings()).encryptionKeysConfigured).toBe(false);
  });
});

describe("shared canViewHrms / canConfigureHrms", () => {
  it("the key only (SUPER_ADMIN through its seeded grant); never the role name, never a signed-out caller", async () => {
    const { canViewHrms, canConfigureHrms, hrmsModules, HRMS_DEFAULT_CHECKPOINTS } = await import("@timesheet/shared");
    expect(hrmsModules).toEqual(["core", "documents", "onboarding", "offboarding", "payroll", "positions", "hiring", "performance", "helpdesk", "expenses", "assets", "pay", "announcements", "surveys", "training", "connectors", "benefits", "learning", "salary"]);
    expect(HRMS_DEFAULT_CHECKPOINTS).toEqual([30, 60, 90]);
    expect(canViewHrms({ role: "SUPER_ADMIN", permissions: [] })).toBe(false);
    expect(canViewHrms({ role: "SUPER_ADMIN", permissions: ["hr:view", "hr:config"] })).toBe(true);
    expect(canViewHrms({ role: "SUPER_ADMIN" } as never)).toBe(false);
    expect(canViewHrms({ role: "HR", permissions: ["hr:view"] })).toBe(true);
    expect(canViewHrms({ role: "ADMIN", permissions: ["users:manage", "audit:view"] })).toBe(false);
    expect(canViewHrms(null)).toBe(false);
    expect(canViewHrms(undefined)).toBe(false);
    expect(canConfigureHrms({ role: "SUPER_ADMIN", permissions: [] })).toBe(false);
    expect(canConfigureHrms({ role: "SUPER_ADMIN", permissions: ["hr:view", "hr:config"] })).toBe(true);
    expect(canConfigureHrms({ role: "SUPER_ADMIN", permissions: ["hr:configure"] })).toBe(false);
    expect(canConfigureHrms({ role: "HR_ADMIN", permissions: ["hr:view", "hr:config"] })).toBe(true);
    expect(canConfigureHrms({ role: "HR", permissions: ["hr:view", "hr:manage"] })).toBe(false);
    expect(canConfigureHrms(null)).toBe(false);
  });
});

describe("getHrmsStatus", () => {
  it("combines this org's entitlements with the stored switches", async () => {
    row = { ...freshRow(), enabled: true, documentsEnabled: true };
    const status = await getHrmsStatus();
    expect(entitlementsCalls).toHaveBeenCalledWith("org-1");
    expect(status.enabled).toEqual({ core: true, documents: true, onboarding: false, offboarding: false, payroll: false, positions: false, hiring: false, performance: false, helpdesk: false, expenses: false, assets: false, pay: false, announcements: false, surveys: false, training: false, benefits: false, connectors: false, learning: false, salary: false });
  });

  it("fails closed: a control-plane error is not read as 'entitled'", async () => {
    entitlementsCalls.mockImplementationOnce(() => {
      throw new Error("control plane down");
    });
    await expect(getHrmsStatus()).rejects.toThrow("control plane down");
  });
});

describe("getHrmsStatusCached (/api/hr/status)", () => {
  it("serves one tenant's status from cache within the TTL, re-reads after it", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(new Date("2026-12-14T10:00:00.000Z"));
      await getHrmsStatusCached();
      await getHrmsStatusCached();
      expect(entitlementsCalls).toHaveBeenCalledTimes(1);
      vi.setSystemTime(new Date("2026-12-14T10:01:00.000Z"));
      await getHrmsStatusCached();
      expect(entitlementsCalls).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("a successful save drops the cache, so the next status read sees it", async () => {
    expect((await getHrmsStatusCached()).enabled.core).toBe(false);
    await saveHrmsSettings({ id: "sa-1", role: "SUPER_ADMIN" }, { ...ALL_OFF, enabled: true });
    expect((await getHrmsStatusCached()).enabled.core).toBe(true);
  });

  it("never caches a failure", async () => {
    entitlementsCalls.mockImplementationOnce(() => {
      throw new Error("control plane down");
    });
    await expect(getHrmsStatusCached()).rejects.toThrow("control plane down");
    expect((await getHrmsStatusCached()).entitled.core).toBe(true);
  });
});

describe("assertHrmsModuleEnabled", () => {
  it("passes when the module is entitled and switched on (core too)", async () => {
    row = { ...freshRow(), enabled: true, documentsEnabled: true };
    await expect(assertHrmsModuleEnabled("core")).resolves.toMatchObject({ enabled: { core: true, documents: true } });
    await expect(assertHrmsModuleEnabled("documents")).resolves.toBeDefined();
  });

  it("403 HRMS_NOT_IN_PLAN when the plan lacks the module", async () => {
    row = { ...freshRow(), enabled: true, offboardingEnabled: true };
    await expect(assertHrmsModuleEnabled("offboarding")).rejects.toMatchObject({
      statusCode: 403,
      code: "HRMS_NOT_IN_PLAN",
      message: "Offboarding is not included in this plan."
    });
  });

  it("403 HRMS_MODULE_OFF when entitled but switched off", async () => {
    row = { ...freshRow(), enabled: true };
    await expect(assertHrmsModuleEnabled("onboarding")).rejects.toMatchObject({ statusCode: 403, code: "HRMS_MODULE_OFF" });
  });

  it("a sub-module needs core: core off (or not in the plan) refuses it, naming People (HR)", async () => {
    row = { ...freshRow(), enabled: false, documentsEnabled: true };
    await expect(assertHrmsModuleEnabled("documents")).rejects.toMatchObject({
      statusCode: 403,
      code: "HRMS_MODULE_OFF",
      message: expect.stringMatching(/^People \(HR\)/)
    });
    entitlements = { ...STARTER, hrmsDocumentsEnabled: true };
    row = { ...freshRow(), enabled: true, documentsEnabled: true };
    await expect(assertHrmsModuleEnabled("documents")).rejects.toMatchObject({
      code: "HRMS_NOT_IN_PLAN",
      message: "People (HR) is not included in this plan."
    });
  });

  it("is never served from the /status cache: a plan change is enforced on the next call", async () => {
    row = { ...freshRow(), enabled: true };
    await getHrmsStatusCached();
    entitlements = { ...STARTER };
    await expect(assertHrmsModuleEnabled("core")).rejects.toMatchObject({ code: "HRMS_NOT_IN_PLAN" });
  });

  it("inside a transaction: reuses the plan read before it (no control-plane call) and reads only the switches through tx", async () => {
    row = { ...freshRow(), enabled: true, documentsEnabled: true };
    const plan = await assertHrmsModuleEnabled("documents");
    expect(entitlementsCalls).toHaveBeenCalledTimes(1);
    const txFindUnique = vi.fn(async () => ({ enabled: true, documentsEnabled: true, onboardingEnabled: false, offboardingEnabled: false, payrollEnabled: false }));
    const tx = { hrmsSettings: { findUnique: txFindUnique } } as never;
    await expect(assertHrmsModuleEnabled("documents", { tx, plan })).resolves.toMatchObject({ enabled: { core: true, documents: true }, documentStorageMb: 2048 });
    expect(entitlementsCalls).toHaveBeenCalledTimes(1);
    expect(txFindUnique).toHaveBeenCalledTimes(1);
    // A switch turned off and committed while the transaction waited is seen through tx.
    txFindUnique.mockResolvedValueOnce({ enabled: true, documentsEnabled: false, onboardingEnabled: false, offboardingEnabled: false, payrollEnabled: false });
    await expect(assertHrmsModuleEnabled("documents", { tx, plan })).rejects.toMatchObject({ code: "HRMS_MODULE_OFF" });
    // No settings row reads as every switch off; the plan decides HRMS_NOT_IN_PLAN without a new read.
    txFindUnique.mockResolvedValueOnce(null as never);
    await expect(assertHrmsModuleEnabled("core", { tx, plan })).rejects.toMatchObject({ code: "HRMS_MODULE_OFF" });
    await expect(assertHrmsModuleEnabled("offboarding", { tx, plan })).rejects.toMatchObject({ code: "HRMS_NOT_IN_PLAN" });
    expect(entitlementsCalls).toHaveBeenCalledTimes(1);
  });

  it("fails closed on a control-plane error", async () => {
    row = { ...freshRow(), enabled: true };
    entitlementsCalls.mockImplementationOnce(() => {
      throw new Error("control plane down");
    });
    await expect(assertHrmsModuleEnabled("core")).rejects.toThrow("control plane down");
  });
});

describe("gap fix A5: the data access log keep period", () => {
  it("reads the stored value; anything outside 1-50 reads as the default 7", async () => {
    row = { ...freshRow(), accessLogRetentionYears: 3 };
    expect((await getHrmsSettings()).accessLogRetentionYears).toBe(3);
    for (const bad of [0, 51, 2.5, "9", null]) {
      row = { ...freshRow(), accessLogRetentionYears: bad };
      expect((await getHrmsSettings()).accessLogRetentionYears, String(bad)).toBe(7);
    }
  });

  it("a save may set it (1-50, a whole number from a number only) and is audited with {from, to}; a save without it keeps the stored one", async () => {
    row = { ...freshRow(), accessLogRetentionYears: 7 };
    const saved = await saveHrmsSettings({ id: "sa-1", role: "SUPER_ADMIN" }, { ...ALL_OFF, accessLogRetentionYears: 2 });
    expect(saved.accessLogRetentionYears).toBe(2);
    expect(update.mock.calls[0][0].data).toMatchObject({ accessLogRetentionYears: 2 });
    expect(auditFn.mock.calls[0][1]).toBe("hr.settings_updated");
    // Final review fix: a workspace keep period, not about any person, so "who shortened the access log" is answerable.
    expect(auditFn.mock.calls[0][4]).toEqual({ changed: ["accessLogRetentionYears"] });
    update.mockClear();
    expect((await saveHrmsSettings({ id: "sa-1", role: "SUPER_ADMIN" }, { ...ALL_OFF })).accessLogRetentionYears).toBe(2);
    expect(update).not.toHaveBeenCalled();
    for (const bad of [0, 51, 1.5, "3"]) {
      await expect(saveHrmsSettings({ id: "sa-1", role: "SUPER_ADMIN" }, { ...ALL_OFF, accessLogRetentionYears: bad }), String(bad)).rejects.toBeInstanceOf(ZodError);
    }
  });
});
