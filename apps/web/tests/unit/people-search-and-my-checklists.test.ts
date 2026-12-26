// @vitest-environment jsdom
/** HRMS round 3: My checklists (counts only) on My profile, and people search's "View in org chart". Invented data only. */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, createElement, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HrMyChecklistRun } from "@timesheet/shared";
import { HrMyChecklistsCard } from "../../src/components/people/HrMyChecklistsCard";
import { PeopleSearchCard } from "../../src/components/people/PeopleSearchCard";

const get = vi.fn();
const peopleSearch = vi.fn();
vi.mock("../../src/services/api", () => ({
  api: { get: (...a: unknown[]) => get(...a) },
  fileUrl: () => null,
  teamApi: { peopleSearch: (q: string) => peopleSearch(q) }
}));

let root: Root | undefined;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  get.mockReset();
  peopleSearch.mockReset();
});
afterEach(() => {
  if (root) act(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = "";
});
function mount(node: ReactElement) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(createElement(QueryClientProvider, { client: qc }, node)));
}
const flush = async (ms = 30) => {
  for (let i = 0; i < 6; i++) await act(async () => { await new Promise((r) => setTimeout(r, ms)); });
};
const text = () => document.body.textContent ?? "";

const run = (over: Partial<HrMyChecklistRun> = {}): HrMyChecklistRun => ({
  templateName: "Leaving the company", kind: "OFFBOARDING", status: "OPEN", done: 2, total: 5, startedAt: "2026-12-01T00:00:00.000Z", ...over
});

describe("HrMyChecklistsCard", () => {
  it("shows each run as a count and a progress bar, including an HR person's own exit checklist", async () => {
    get.mockResolvedValue({ data: { items: [run(), run({ templateName: "Joining", kind: "ONBOARDING", status: "DONE", done: 4, total: 4 })] } });
    mount(createElement(HrMyChecklistsCard));
    await flush();
    expect(get).toHaveBeenCalledWith("/hr/profile/me/checklists");
    expect(text()).toContain("Leaving the company");
    expect(text()).toContain("2 of 5");
    expect(text()).toContain("40 percent done");
    expect(text()).toContain("4 of 4");
    expect(text()).toContain("Done");
  });

  it("shows the empty state when there are no checklists", async () => {
    get.mockResolvedValue({ data: { items: [] } });
    mount(createElement(HrMyChecklistsCard));
    await flush();
    expect(text()).toContain("No checklists yet.");
  });
});

describe("PeopleSearchCard", () => {
  const typeQuery = async (value: string) => {
    const input = document.querySelector<HTMLInputElement>("input[type=search]")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await flush(80);
  };

  it("renders a result with the work email and calls onViewInOrgChart with the person's id", async () => {
    peopleSearch.mockResolvedValue([
      { id: "p1", name: "Asha Test", workEmail: "asha@example.test", avatarUrl: null, designation: "Engineer", department: "Platform", manager: { id: "m1", name: "Ravi Lead" }, reportingLine: [{ id: "m1", name: "Ravi Lead" }] }
    ]);
    const onView = vi.fn();
    mount(createElement(PeopleSearchCard, { onViewInOrgChart: onView }));
    await typeQuery("as");
    expect(peopleSearch).toHaveBeenCalledWith("as");
    expect(text()).toContain("Asha Test");
    expect(text()).toContain("asha@example.test");
    expect(text()).toContain("Engineer · Platform");
    const btn = [...document.querySelectorAll("button")].find((b) => b.textContent?.includes("View in org chart"))!;
    await act(async () => { btn.dispatchEvent(new MouseEvent("click", { bubbles: true })); });
    expect(onView).toHaveBeenCalledWith("p1");
  });

  it("shows the empty state when no one matches, and does not search under 2 letters", async () => {
    peopleSearch.mockResolvedValue([]);
    mount(createElement(PeopleSearchCard, { onViewInOrgChart: vi.fn() }));
    await typeQuery("x");
    expect(peopleSearch).not.toHaveBeenCalled();
    await typeQuery("zz");
    expect(text()).toContain("No one matches that.");
  });
});
