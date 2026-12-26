/** "Entitlements by tier" sends what the operator changed, and never a module: those are saved by the Modules table. */
import { PLAN_REPLACED_COLUMNS } from "@timesheet/shared";
import { describe, expect, it } from "vitest";
import { OTHER_CAPABILITIES, changedFields, draftFromRow } from "../../src/pages/platform-admin/plan-tier-draft";
import { PLAN_CAPABILITIES, PLAN_QUOTAS, type PlanTierLimitRow } from "../../src/services/platform-admin-api";

const row = {
  tier: "TEAM", version: "v1", seatLimit: 25, aiMonthlyBudgetCeilingUsd: "50.00", allowedSsoProviders: ["GOOGLE"], allowedChatPlatforms: [], listPricePerSeatMinor: null,
  ...Object.fromEntries(PLAN_CAPABILITIES.map((c) => [c.key, true])),
  ...Object.fromEntries(PLAN_QUOTAS.map((q) => [q.key, 5]))
} as unknown as PlanTierLimitRow;

describe("what a save of one plan sends", () => {
  it("is nothing when nothing changed", () => {
    expect(changedFields(draftFromRow(row), draftFromRow(row))).toEqual({});
  });

  it("is only the fields that changed; an emptied price is cleared, not zero", () => {
    const from = draftFromRow({ ...row, listPricePerSeatMinor: 800 } as PlanTierLimitRow);
    expect(changedFields(from, { ...from, seatLimit: "30", listPrice: "", capabilities: { ...from.capabilities, hrPoliciesEnabled: false } })).toEqual({ seatLimit: 30, listPricePerSeatMinor: null, hrPoliciesEnabled: false });
  });

  it("offers no switch that the Modules table saves", () => {
    expect(OTHER_CAPABILITIES.length).toBeGreaterThan(0);
    expect(OTHER_CAPABILITIES.filter((c) => PLAN_REPLACED_COLUMNS.includes(c.key))).toEqual([]);
  });
});
