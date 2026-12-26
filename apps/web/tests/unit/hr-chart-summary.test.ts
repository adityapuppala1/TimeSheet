// @vitest-environment jsdom
import type { HrReportView } from "@timesheet/shared";
import { describe, expect, it } from "vitest";
import { chartSummary } from "../../src/components/people/insights/ReportChartCard";

const report = (rows: [string, number][]) =>
  ({
    key: "source_mix",
    columns: [{ key: "team", label: "Team" }, { key: "filled", label: "Filled" }],
    rows: rows.map((cells) => ({ kind: "ROW", cells })),
    chart: { kind: "BAR", labelColumn: "team", valueColumns: ["filled"] }
  }) as unknown as HrReportView;

describe("the sentence above an HR chart", () => {
  it("names the largest bar", () => {
    expect(chartSummary(report([["Design", 1], ["Engineering", 3]]))).toBe("Most filled: Engineering (3).");
  });
  it("names nobody when every bar is 0", () => {
    expect(chartSummary(report([["No department", 0], ["Design", 0]]))).toBe("Filled: 0 so far.");
  });
  it("says when there is nothing to draw", () => {
    expect(chartSummary(report([]))).toBe("No figures to draw.");
  });
});
