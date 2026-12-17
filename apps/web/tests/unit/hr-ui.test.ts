import { describe, expect, it } from "vitest";
import { quarterKey, quotaLine, recentQuarters, wfhCancellable, wfhRangeLine } from "../../src/lib/hr-ui";

describe("hr-ui", () => {
  it("names quarters", () => {
    expect(quarterKey("2026-12-13")).toBe("2026-Q4");
    expect(quarterKey("2026-01-01")).toBe("2026-Q1");
    expect(recentQuarters("2026-02-10", 3)).toEqual(["2026-Q1", "2025-Q4", "2025-Q3"]);
  });
  it("describes quota and range", () => {
    expect(quotaLine({ quota: 6, approved: 2, pending: 1 })).toBe("2 of 6 days used, 1 pending");
    expect(quotaLine({ quota: 1, approved: 0, pending: 0 })).toBe("0 of 1 day used");
    expect(wfhRangeLine({ startDate: "2026-12-03", endDate: "2026-12-03", days: 1 })).toBe("3 Dec · 1 day");
  });
  it("only cancels pending or future approved", () => {
    expect(wfhCancellable({ status: "PENDING", startDate: "2026-01-01" }, "2026-12-13")).toBe(true);
    expect(wfhCancellable({ status: "APPROVED", startDate: "2026-12-14" }, "2026-12-13")).toBe(true);
    expect(wfhCancellable({ status: "APPROVED", startDate: "2026-12-13" }, "2026-12-13")).toBe(false);
    expect(wfhCancellable({ status: "REJECTED", startDate: "2026-12-20" }, "2026-12-13")).toBe(false);
  });
});
