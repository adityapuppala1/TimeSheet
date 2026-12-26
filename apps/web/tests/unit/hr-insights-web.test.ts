// @vitest-environment jsdom
/** Programme phase 9, web: the HR dashboard's card states, reports with filters in the address, the small cards and who sees what. Invented data only. */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, createElement, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter, Route, Routes, useLocation } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ForYouCard, TeamNowCard } from "../../src/components/people/insights/PersonalCards";
import { filtersFromParams, withFilter } from "../../src/components/people/insights/logic";
import { PeopleDashboardPage } from "../../src/pages/PeopleDashboard";
import { PeopleReportPage, PeopleReportsPage } from "../../src/pages/PeopleReports";
import { useAuthStore } from "../../src/store/auth";

const get = vi.fn();
const post = vi.fn();
vi.mock("../../src/services/api", async (original) => ({
  ...(await original<typeof import("../../src/services/api")>()),
  api: { get: (...a: unknown[]) => get(...a), post: (...a: unknown[]) => post(...a), put: vi.fn(), delete: vi.fn() },
  fileUrl: () => null
}));

let root: Root | undefined;
let address = "";
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  get.mockReset();
  post.mockReset();
  useAuthStore.setState({ user: { id: "me1", role: "HR_ADMIN", permissions: ["hr:view", "hr:config"] } as never, hydrated: true } as never);
});
afterEach(() => {
  if (root) act(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = "";
});

function Address() {
  const at = useLocation();
  address = `${at.pathname}${at.search}`;
  return null;
}
function mount(node: ReactElement, path = "/", pattern = "*") {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  const tree = createElement(MemoryRouter, { initialEntries: [path] }, createElement(Address), createElement(Routes, null, createElement(Route, { path: pattern, element: node })));
  act(() => root!.render(createElement(QueryClientProvider, { client: qc }, tree)));
}
const flush = async () => {
  for (let i = 0; i < 8; i++) await act(async () => { await new Promise((r) => setTimeout(r, 5)); });
};
const text = () => document.body.textContent ?? "";
const button = (label: string) => [...document.querySelectorAll("button, a")].find((b) => b.textContent?.trim() === label || b.getAttribute("aria-label") === label);
const click = async (label: string) => {
  expect(button(label), label).toBeTruthy();
  await act(async () => { button(label)!.dispatchEvent(new MouseEvent("click", { bubbles: true, button: 0 })); });
  await flush();
};
const refusal = (status: number) => Object.assign(new Error("no"), { response: { status, data: {} } });
const serve = (routes: Record<string, unknown>) =>
  get.mockImplementation(async (url: string) => {
    for (const [end, data] of Object.entries(routes)) {
      if (!url.endsWith(end)) continue;
      if (data instanceof Error) throw data;
      return { data };
    }
    throw refusal(404);
  });

const hrStatus = { entitled: { core: true, assets: false }, enabled: { core: true } };
const library = { items: [{ key: "HEADCOUNT", moduleOff: false, source: "READY", ownOnly: false, canSchedule: true }], askOn: false };
const dashboard = (over: Record<string, unknown> = {}) => ({
  day: "2026-12-22",
  generatedAt: "2026-12-22T09:00:00.000Z",
  period: { key: "THIS_MONTH", label: "December 2026", from: "2026-12-01", to: "2026-12-31" },
  headcount: { state: "READY", data: { people: 41, approved: 45 } },
  joiners: { state: "OFF" },
  leavers: { state: "MISSING" },
  vacancies: { state: "FAILED" },
  positions: null,
  funnel: null,
  attention: [],
  attentionFailed: [],
  performance: null,
  trend: null,
  attrition: null,
  ratings: null,
  can: { csv: true, reports: true, brief: false, ask: false, remind: false },
  ...over
});
const view = {
  key: "HEADCOUNT",
  filters: { period: "LAST_12_MONTHS", by: "MONTH" },
  periodText: "1 January to 31 December 2026",
  day: "2026-12-22",
  generatedAt: "2026-12-22T09:00:00.000Z",
  source: "READY",
  notes: [],
  summary: [],
  chart: null,
  columns: [{ key: "month", label: "Month", kind: "TEXT" }, { key: "people", label: "People", kind: "NUMBER" }],
  rows: [{ kind: "ROW", cells: ["December", 41], link: null }],
  can: { csv: true, schedule: true, ask: false }
};
const options = { departments: [{ id: "d1", name: "Engineering" }], sites: [], jobs: [], cycles: [], halves: [] };

describe("HR dashboard", () => {
  it("shows each card state and leaves a hidden card out", async () => {
    serve({ "/hr/insights/dashboard": dashboard() });
    mount(createElement(PeopleDashboardPage), "/app/people/dashboard");
    await flush();
    expect(text()).toContain("41");
    expect(text()).toContain("Switched off");
    expect(text()).toContain("Not available yet");
    expect(text()).toContain("Could not be loaded");
    expect(button("Try again")).toBeTruthy();
    expect(text()).not.toContain("Retry");
  });
  it("keeps the period in the address", async () => {
    serve({ "/hr/insights/dashboard": dashboard() });
    mount(createElement(PeopleDashboardPage), "/app/people/dashboard");
    await flush();
    await click("Quarter");
    expect(address).toBe("/app/people/dashboard?period=THIS_QUARTER");
    expect(get).toHaveBeenCalledWith("/hr/insights/dashboard", { params: { period: "THIS_QUARTER" } });
  });
  it("reads a missing route as not found, with nothing to try again", async () => {
    serve({});
    mount(createElement(PeopleDashboardPage), "/app/people/dashboard");
    await flush();
    expect(text()).toContain("This page was not found");
    expect(button("Try again")).toBeUndefined();
  });
});

describe("Reports", () => {
  it("keeps only the filters a report takes, and drops dates without CUSTOM", () => {
    const params = new URLSearchParams("departmentId=d1&jobId=j1&from=2026-01-01&by=JOB&view=table");
    expect(filtersFromParams("HEADCOUNT", params)).toEqual({ departmentId: "d1" });
    expect(withFilter(new URLSearchParams("period=CUSTOM&from=2026-01-01&to=2026-02-01&view=table"), "period", "THIS_YEAR").toString()).toBe("period=THIS_YEAR&view=table");
  });
  it("asks with the address filters and says when a report is not there", async () => {
    serve({ "/hr/status": hrStatus, "/reports/HEADCOUNT/options": options, "/reports/HEADCOUNT": view, "/hr/insights/reports": library });
    mount(createElement(PeopleReportPage), "/app/people/reports/HEADCOUNT?departmentId=d1", "/app/people/reports/:key");
    await flush();
    expect(get).toHaveBeenCalledWith("/hr/insights/reports/HEADCOUNT", { params: { departmentId: "d1" } });
    expect(text()).toContain("December");
    expect(address).toContain("departmentId=d1");
  });
  it("looks the same for an unknown report and one the server does not give", async () => {
    serve({ "/hr/status": hrStatus });
    mount(createElement(PeopleReportPage), "/app/people/reports/NOPE", "/app/people/reports/:key");
    await flush();
    expect(text()).toContain("This page was not found");
    act(() => root?.unmount());
    document.body.innerHTML = "";
    mount(createElement(PeopleReportPage), "/app/people/reports/RATINGS", "/app/people/reports/:key");
    await flush();
    expect(text()).toContain("This page was not found");
  });
  it("lists only what the library gives, and keeps the tab in the address", async () => {
    serve({ "/hr/status": hrStatus, "/hr/insights/reports": library, "/hr/insights/deliveries": { items: [] } });
    mount(createElement(PeopleReportsPage), "/app/people/reports");
    await flush();
    expect(text()).toContain("Headcount");
    expect(text()).not.toContain("Rating spread");
    const tab = [...document.querySelectorAll('[role="tab"]')].find((t) => t.textContent === "Scheduled")!;
    await act(async () => { tab.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 })); });
    await flush();
    expect(address).toBe("/app/people/reports?tab=scheduled");
  });
});

describe("Words of the figures", () => {
  it("says that no reasons were recorded, not that the filters are wrong", async () => {
    serve({ "/hr/status": hrStatus, "/hr/insights/reports": library, "/reports/ATTRITION": { ...view, key: "ATTRITION", filters: { half: "2026-H1", by: "REASON" }, summary: [{ label: "Left", value: 16, kind: "NUMBER" }], rows: [] }, "/reports/ATTRITION/options": options });
    mount(createElement(PeopleReportPage), "/app/people/reports/ATTRITION?by=REASON", "/app/people/reports/:key");
    await flush();
    expect(text()).toContain("No reasons recorded");
    expect(text()).not.toContain("No figures for these filters");
  });
  it("writes months and half years in words, and leaves an empty plan out", async () => {
    serve({ "/hr/insights/dashboard": dashboard({ headcount: { state: "READY", data: { people: 41, approved: 0 } }, trend: { state: "READY", data: { months: [{ month: "2026-01", people: 27, joined: 0, left: 0 }, { month: "2026-12", people: 41, joined: 14, left: 0 }] } }, attrition: { state: "READY", data: { half: "2026-H1", rateTenths: 83, yearBeforeTenths: 0 } } }) });
    mount(createElement(PeopleDashboardPage), "/app/people/dashboard");
    await flush();
    expect(text()).toContain("from 27 in January 2026 to 41 in December 2026");
    expect(text()).toContain("Twelve months to June 2026");
    expect(text()).not.toMatch(/2026-(01|12|H1)/);
    expect(text()).not.toContain("of 0 approved");
  });
});

describe("Small cards", () => {
  it("shows nothing at all until the insights routes answer", async () => {
    serve({ "/hr/status": hrStatus });
    mount(createElement(ForYouCard));
    await flush();
    expect(text()).toBe("");
    expect(get).not.toHaveBeenCalledWith("/hr/insights/me", undefined);
  });
  it("shows my counts, and leaves My team out when the server says not found", async () => {
    serve({
      "/hr/status": hrStatus,
      "/hr/insights/reports": { items: [], askOn: false },
      "/hr/insights/me": { day: "2026-12-22", items: [{ code: "POLICIES", count: 2, due: null, link: "/app/policies" }], leave: [{ type: "Casual", days: "4.5" }] }
    });
    mount(createElement("div", null, createElement(ForYouCard), createElement(TeamNowCard, {})));
    await flush();
    expect(text()).toContain("Policies to accept");
    expect(text()).toContain("4.5 days");
    expect(text()).not.toContain("Your team now");
  });
});
