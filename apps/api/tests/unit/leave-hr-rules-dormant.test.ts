/**
 * 7.6: a leave type's HR rules (calendar days, notice, purposes) apply only while the plan includes HR
 * policies. After a downgrade they lie dormant, kept for an upgrade, never enforced.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const allowed = vi.fn();
vi.mock("../../src/config/prisma.js", () => ({ prisma: {} }));
vi.mock("../../src/config/tenant-context.js", () => ({ requireTenantContext: () => ({ orgId: "org-1" }) }));
vi.mock("../../src/services/plan-limits.service.js", () => ({ isPlanningCapabilityAllowed: (...a: unknown[]) => allowed(...a) }));

const { withLiveHrRules } = await import("../../src/services/leave.service.js");

const ruled = { code: "EL", countCalendarDays: true, minNoticeWorkingDays: 3, purposes: [{ label: "Vacation", unplanned: false }] };

beforeEach(() => allowed.mockReset());

describe("withLiveHrRules", () => {
  it("keeps the rules while the plan includes HR policies", async () => {
    allowed.mockResolvedValue(true);
    expect(await withLiveHrRules(ruled)).toEqual(ruled);
    expect(allowed).toHaveBeenCalledWith("org-1", "hrPoliciesEnabled");
  });

  it("makes them dormant when the plan lacks HR policies", async () => {
    allowed.mockResolvedValue(false);
    expect(await withLiveHrRules(ruled)).toEqual({ code: "EL", countCalendarDays: false, minNoticeWorkingDays: null, purposes: null });
  });

  it("never asks the plan about a type with no HR rule", async () => {
    const plain = { code: "CL", countCalendarDays: false, minNoticeWorkingDays: null, purposes: null };
    expect(await withLiveHrRules(plain)).toBe(plain);
    expect(allowed).not.toHaveBeenCalled();
  });
});
