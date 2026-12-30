/** Task 8: the People (HR) module switch rows, as the settings card renders them. */
import { describe, expect, it } from "vitest";
import { HRMS_MODULES_NOT_READY, hrmsModules, type HrmsSettingsView, type HrmsStatus } from "@timesheet/shared";
import { hrmsSwitchRows, parseCheckpoints } from "../../src/lib/hrms-settings-rows";

const settings: HrmsSettingsView = {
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
  noticeDaysByType: {},
  probationReviewCheckpoints: [30, 60, 90],
  includeBankInPayrollExport: false,
  checkerFallbackToSuperAdmin: false,
  updatedAt: null
};
const status = (entitled: Partial<HrmsStatus["entitled"]>, enabled: Partial<HrmsStatus["enabled"]> = {}): HrmsStatus => ({
  entitled: { core: true, documents: true, onboarding: true, offboarding: false, payroll: false, positions: false, hiring: false, performance: true, helpdesk: true, expenses: true, assets: true, pay: false, announcements: true, surveys: false, training: false, benefits: false, connectors: false, learning: false, salary: false, ...entitled },
  enabled: { core: false, documents: false, onboarding: false, offboarding: false, payroll: false, positions: false, hiring: false, performance: false, helpdesk: false, expenses: false, assets: false, pay: false, announcements: false, surveys: false, training: false, benefits: false, connectors: false, learning: false, salary: false, ...enabled },
  documentStorageMb: 0
});
const row = (rows: ReturnType<typeof hrmsSwitchRows>, key: string) => rows.find((r) => r.key === key)!;

describe("hrmsSwitchRows", () => {
  it("shows no switch for a module that is not built yet, even when the plan includes it", () => {
    const rows = hrmsSwitchRows(status({}), { ...settings, enabled: true });
    expect(rows).toHaveLength(hrmsModules.length - HRMS_MODULES_NOT_READY.length);
    for (const module of HRMS_MODULES_NOT_READY) expect(rows.map((r) => r.key)).not.toContain(`${module}Enabled`);
  });

  it("marks a module the plan lacks 'Not in your plan' and disabled", () => {
    const r = row(hrmsSwitchRows(status({}), { ...settings, enabled: true }), "payrollEnabled");
    expect(r.entitled).toBe(false);
    expect(r.disabledReason).toBe("Not in your plan");
  });

  it("marks sub-modules 'Switch on People (HR) first' while core is off", () => {
    const rows = hrmsSwitchRows(status({}), settings);
    expect(row(rows, "documentsEnabled").disabledReason).toBe("Switch on People (HR) first");
    expect(row(rows, "onboardingEnabled").disabledReason).toBe("Switch on People (HR) first");
    expect(row(rows, "enabled").disabledReason).toBeNull();
  });

  it("leaves an entitled module enabled for editing once core is on", () => {
    const r = row(hrmsSwitchRows(status({}), { ...settings, enabled: true }), "documentsEnabled");
    expect(r.disabledReason).toBeNull();
    expect(r.entitled).toBe(true);
  });

  it("keeps a switch that is already on editable so it can be turned off after a downgrade", () => {
    const r = row(hrmsSwitchRows(status({ documents: false }), { ...settings, enabled: true, documentsEnabled: true }), "documentsEnabled");
    expect(r.checked).toBe(true);
    expect(r.disabledReason).toBeNull();
  });

  it("says core is not in the plan when the plan lacks it", () => {
    const rows = hrmsSwitchRows(status({ core: false, documents: false, onboarding: false }), settings);
    expect(row(rows, "enabled").disabledReason).toBe("Not in your plan");
  });
});

describe("parseCheckpoints", () => {
  it("parses a comma list", () => expect(parseCheckpoints("30, 60,90")).toEqual({ ok: true, days: [30, 60, 90] }));
  it("allows an empty list", () => expect(parseCheckpoints("  ")).toEqual({ ok: true, days: [] }));
  it("refuses non-increasing, out of range, too many and non-numbers", () => {
    expect(parseCheckpoints("60,30").ok).toBe(false);
    expect(parseCheckpoints("0,30").ok).toBe(false);
    expect(parseCheckpoints("731").ok).toBe(false);
    expect(parseCheckpoints("1,2,3,4,5,6,7").ok).toBe(false);
    expect(parseCheckpoints("30,abc").ok).toBe(false);
    expect(parseCheckpoints("30.5").ok).toBe(false);
  });
});
