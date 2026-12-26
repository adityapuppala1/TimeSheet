// @vitest-environment jsdom
/** HR reports on a custom dashboard, and "HR data uses" in the AI tab. Invented figures only. */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, createElement, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router";
import type { HrReportView } from "@timesheet/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HrDataProviderField } from "../../src/components/ai-settings/HrDataProviderField";
import { HrReportTile } from "../../src/components/dashboards/HrReportTile";
import { tileSpan } from "../../src/lib/dashboard-grid";
import type { AIProviderConfigRow } from "../../src/services/api";

let root: Root | undefined;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
});
afterEach(() => {
  if (root) act(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = "";
});
function mount(node: ReactElement) {
  const host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(createElement(QueryClientProvider, { client: new QueryClient() }, createElement(MemoryRouter, null, node))));
}
const text = () => document.body.textContent ?? "";

const view = (groups: number, more: Partial<HrReportView> = {}) =>
  ({
    key: "HEADCOUNT", filters: {}, periodText: "December 2026", day: "2026-12-26", generatedAt: "2026-12-26T09:00:00Z", source: "OK", notes: ["SMALL_GROUPS"],
    summary: [{ label: "People", value: 1200, kind: "NUMBER" }, { label: "Attrition", value: null, kind: "PERCENT" }],
    chart: { kind: "BARS", labelColumn: "group", valueColumns: ["people"] },
    columns: [{ key: "group", label: "Department", kind: "TEXT" }, { key: "people", label: "People", kind: "NUMBER" }],
    rows: [...Array.from({ length: groups }, (_, i) => ({ kind: "ROW", cells: [`Dept ${i + 1}`, 50 - i] })), { kind: "TOTAL", cells: ["Total", 1200] }],
    can: { csv: true, schedule: true, ask: true }, ...more
  }) as unknown as HrReportView;

describe("an HR report as a tile", () => {
  it("shows the figures, the first groups, the small-groups note and the way to the report", () => {
    mount(createElement(HrReportTile, { title: "HR: Headcount", report: view(9) }));
    expect(text()).toContain("1,200");
    expect(text()).toContain("Attrition-");
    expect(text()).toContain("Dept 5");
    expect(text()).not.toContain("Dept 6");
    expect(text()).toContain("4 more in the report.");
    expect(text()).toContain("Groups of fewer than five people are shown together");
    expect(document.querySelector("a")?.getAttribute("href")).toBe("/app/people/reports/HEADCOUNT");
    expect(text()).not.toContain("Total");
  });

  it("with two figures a group shows two groups, and of months the latest", () => {
    const columns = [{ key: "group", label: "Month", kind: "TEXT" }, { key: "joined", label: "Joined", kind: "NUMBER" }, { key: "left", label: "Left", kind: "NUMBER" }];
    const rows = Array.from({ length: 12 }, (_, i) => ({ kind: "ROW", cells: [`Month ${i + 1}`, i, 1] }));
    mount(createElement(HrReportTile, { title: "HR: Joiners and leavers", report: view(0, { columns, rows, chart: { kind: "BARS", labelColumn: "group", valueColumns: ["joined", "left"] } } as never) }));
    expect([...document.querySelectorAll("h3")].slice(-2).map((h) => h.textContent)).toEqual(["Month 11", "Month 12"]);
    expect(text()).toContain("Latest months: 2. 10 more in the report.");
  });

  it("with too few people, says so and draws nothing", () => {
    mount(createElement(HrReportTile, { title: "HR: Headcount", report: view(0, { rows: [], summary: [], notes: ["TOO_FEW"] }) }));
    expect(text()).toContain("fewer than five people here");
    expect(text()).not.toContain("No figures to draw");
  });
});

it("every row of the board is full, whatever the number of tiles", () => {
  /** Six columns on a wide screen, two on a tablet. */
  const rowsOf = (spans: number[], columns: number) => {
    let filled = 0;
    for (const span of spans) {
      expect((filled % columns) + span).toBeLessThanOrEqual(columns);
      filled += span;
    }
    return filled % columns;
  };
  for (let count = 2; count <= 24; count++) {
    const spans = Array.from({ length: count }, (_, i) => tileSpan(i, count));
    expect(rowsOf(spans.map((s) => (s.includes("xl:col-span-3") ? 3 : 2)), 6), `${count} wide`).toBe(0);
    expect(rowsOf(spans.map((s) => (s.includes("sm:col-span-2") ? 2 : 1)), 2), `${count} tablet`).toBe(0);
  }
});

describe("HR data uses", () => {
  const row = (id: string, enabled = true) => ({ id, provider: "ANTHROPIC", label: id, baseUrl: null, model: "m1", enabled, priority: 0 }) as unknown as AIProviderConfigRow;
  it("reads as the same as the rest until one is chosen", () => {
    mount(createElement(HrDataProviderField, { rows: [row("Main")], chosenId: null, readOnly: false }));
    expect(document.querySelector('[role="combobox"]')?.textContent).toBe("Same as the rest");
    expect(text()).not.toContain("stopped");
  });
  it.each([["switched off", [row("Own", false)], "Own (m1)"], ["removed", [row("Main")], "A provider that was removed"]])("says HR AI is stopped when the provider is %s", (_how, rows, shown) => {
    mount(createElement(HrDataProviderField, { rows, chosenId: rows[0]!.enabled ? "gone" : "Own", readOnly: false }));
    expect(document.querySelector('[role="combobox"]')?.textContent).toBe(shown);
    expect(text()).toContain("AI for HR data is stopped");
  });
  it("cannot be changed read-only", () => {
    mount(createElement(HrDataProviderField, { rows: [row("Main")], chosenId: null, readOnly: true }));
    expect(document.querySelector<HTMLButtonElement>('[role="combobox"]')?.disabled).toBe(true);
  });
});
