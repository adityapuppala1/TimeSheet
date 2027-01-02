// @vitest-environment jsdom
/** The phone's approval lists: what counts as "nothing flagged", and that turning the phone keeps what was started. */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, createElement, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { RouterProvider, createMemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PhoneTimesheetApprovals } from "../../src/components/phone/team/PhoneTimesheetApprovals";
import { TooltipProvider } from "../../src/components/ui/tooltip";
import { MyApprovalsPage } from "../../src/pages/MyApprovals";
import { api } from "../../src/services/api";
import { useAuthStore } from "../../src/store/auth";

const entry = (id: string, over: object = {}) => ({
  id, status: "SUBMITTED", workDate: "2026-12-30T00:00:00.000Z", totalHours: "4", activityType: "Testing", taskDescription: "<p>Checked the importer</p>", submittedAt: "2026-12-30T12:00:00.000Z",
  user: { id: `u-${id}`, name: `Person ${id}` }, project: { name: "Sample" }, attachments: [], reviewSignals: [], identityVerified: false, identityVerificationApplies: false, ...over
});
const MIXED = [entry("A"), entry("B"), entry("C", { reviewSignals: null }), entry("D", { identityVerificationApplies: true }), entry("E", { reviewSignals: [{ code: "NO_TICKET", label: "No linked ticket" }] })];

let narrow = true;
let listeners: Array<() => void> = [];
let items: object[] = [];
let root: Root | undefined;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal("Request", class { url: string; signal: AbortSignal; method = "GET"; constructor(url: string, init?: { signal?: AbortSignal }) { this.url = url; this.signal = init?.signal as AbortSignal; } });
  narrow = true;
  listeners = [];
  vi.stubGlobal("matchMedia", (query: string) => ({
    media: query,
    get matches() { return query.includes("1023.98") ? narrow : false; },
    addEventListener: (_t: string, f: () => void) => listeners.push(f),
    removeEventListener: (_t: string, f: () => void) => { listeners = listeners.filter((x) => x !== f); }
  }));
  items = MIXED;
  api.defaults.adapter = async (config) => {
    if (config.url !== "/timesheets/approval-queue") throw Object.assign(new Error("refused"), { response: { status: 404, data: {} } });
    return { data: { items, total: items.length, awaitingReview: items.length }, status: 200, statusText: "OK", headers: {}, config };
  };
  useAuthStore.setState({ user: { id: "me1", name: "Meera Test", role: "EMPLOYEE", permissions: ["timesheets:approve"], deniedModules: [], phoneDesign: { enabled: true, look: "professional", fixed: true } } as never, hydrated: true } as never);
});
afterEach(() => {
  if (root) act(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = "";
});

const settle = async () => {
  for (let i = 0; i < 6; i++) await act(async () => { await new Promise((r) => setTimeout(r, 5)); });
};
async function mount(node: ReactElement) {
  const router = createMemoryRouter([{ path: "*", element: node }]);
  root = createRoot(document.body.appendChild(document.createElement("div")));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  act(() => root!.render(createElement(QueryClientProvider, { client }, createElement(TooltipProvider, null, createElement(RouterProvider, { router })))));
  await settle();
}
const turn = async (toNarrow: boolean) => {
  narrow = toNarrow;
  act(() => [...listeners].forEach((f) => f()));
  await settle();
};
const text = () => document.body.textContent ?? "";
const button = (name: RegExp) => [...document.querySelectorAll("button")].find((b) => name.test(b.textContent ?? ""));
const press = async (name: RegExp) => {
  const b = button(name);
  if (!b) throw new Error(`no button ${name}`);
  await act(async () => b.click());
  await settle();
};
const type = (box: HTMLTextAreaElement, value: string) =>
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(box, value);
    box.dispatchEvent(new Event("input", { bubbles: true }));
  });

describe("My approvals on a phone", () => {
  it("does not offer unknown, unverified or flagged entries as nothing flagged, and says why", async () => {
    await mount(createElement(MyApprovalsPage));
    expect(text()).toContain("Select 2 timesheets with nothing flagged");
    expect(text()).toContain("Checks not available");
    expect(text()).toContain("Unverified");
    await press(/nothing flagged/);
    expect([...document.querySelectorAll<HTMLInputElement>(".tm-pick input")].map((i) => i.checked)).toEqual([true, true, false, false, false]);
  });

  it("offers nothing as unflagged when no check answered", async () => {
    items = [entry("A", { reviewSignals: null }), entry("B", { reviewSignals: null })];
    await mount(createElement(MyApprovalsPage));
    expect(text()).not.toContain("nothing flagged");
    expect(text()).toContain("Select all 2 timesheets shown");
  });

  it("keeps the ticks and the reason for several when the width crosses the design's edge and back", async () => {
    await mount(createElement(MyApprovalsPage));
    await press(/nothing flagged/);
    await press(/^Reject 2$/);
    const box = () => document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Rejection reason"]')!;
    const first = box();
    type(first, "Wrong project");
    await turn(false);
    expect(document.querySelector(".tm-page")).toBeNull();
    expect(box()).toBe(first);
    await turn(true);
    expect(document.querySelector(".tm-page")).not.toBeNull();
    expect(box().value).toBe("Wrong project");
    await press(/^Cancel$/);
    expect(text()).toContain("2 of 5 selected");
    await press(/^Clear$/);
    expect(text()).not.toContain("of 5 selected");
  });
});

describe("Timesheet approvals on a phone", () => {
  it("reads an unanswered check and a missing face check the same way", async () => {
    const nothing = () => {};
    const onSelect = vi.fn();
    await mount(createElement(PhoneTimesheetApprovals, {
      search: "", onSearch: nothing, status: "SUBMITTED", onStatus: nothing, awaiting: 5, project: "all", onProject: nothing, projects: [], activity: "all", onActivity: nothing, activities: [],
      range: { from: "", to: "" }, onRange: nothing, days: {}, filtersActive: false, onReset: nothing, rows: [...MIXED, entry("F", { status: "APPROVED" })], loading: false, failed: false, onRetry: nothing,
      selected: new Set<string>(), onToggle: nothing, onSelect, onOpen: nothing, busy: false, onApprove: nothing, onReject: nothing, page: 1, pageSize: 25, total: 6, onPage: nothing, onPageSize: nothing
    }));
    expect(text()).toContain("Checks not available");
    expect(text()).toContain("Unverified");
    await press(/nothing flagged/);
    expect(onSelect).toHaveBeenLastCalledWith(["A", "B"]);
    await press(/^Select all 5 timesheets shown$/);
    expect(onSelect).toHaveBeenLastCalledWith(["A", "B", "C", "D", "E"]);
  });
});

describe("what notices and mails open", () => {
  const answers: Record<string, unknown> = {
    "/leave/status": { enabled: true, compOffEnabled: false },
    "/leave/inbox": { items: [{ id: "l1", user: { name: "Lena Leave" }, startDate: "2027-01-05", endDate: "2027-01-06", days: 2, leaveType: { name: "Annual leave" }, createdAt: "2026-12-30T10:00:00.000Z" }], total: 1 },
    "/changes/config/settings": { effective: true },
    "/changes": [{ id: "c1", changeKey: "OPS-20261231-0001", submittedAt: "2026-12-31T08:00:00.000Z", ticket: { title: "Replace the router", reporter: { name: "Ravi Raiser" } } }]
  };
  const serve = () => {
    api.defaults.adapter = async (config) => {
      const data = config.url === "/timesheets/approval-queue" ? { items: MIXED, total: MIXED.length, awaitingReview: MIXED.length } : answers[config.url ?? ""];
      if (data === undefined) throw Object.assign(new Error("refused"), { response: { status: 404, data: {} } });
      return { data, status: 200, statusText: "OK", headers: {}, config };
    };
    useAuthStore.setState({ user: { id: "me1", name: "Meera Test", role: "MANAGER", permissions: ["timesheets:approve", "changes:approve"], deniedModules: [], phoneDesign: { enabled: true, look: "professional", fixed: true } } as never });
  };

  it.each([true, false])("?type=leave shows the leave requests and nothing else (phone: %s)", async (phone) => {
    serve();
    narrow = phone;
    const router = createMemoryRouter([{ path: "*", element: createElement(MyApprovalsPage) }], { initialEntries: ["/app/my-approvals?type=leave"] });
    root = createRoot(document.body.appendChild(document.createElement("div")));
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    act(() => root!.render(createElement(QueryClientProvider, { client }, createElement(TooltipProvider, null, createElement(RouterProvider, { router })))));
    await settle();
    expect(text()).toContain("Lena Leave");
    expect(text()).not.toContain("Person A");
  });

  it("a change waiting for my decision is listed", async () => {
    serve();
    await mount(createElement(MyApprovalsPage));
    expect(text()).toContain("Ravi Raiser");
  });
});

describe("one kind ticked at a time on a phone", () => {
  it("turns the other kind's boxes off, says why, and keeps Approve and Clear", async () => {
    const answers: Record<string, unknown> = {
      "/timesheets/approval-queue": { items: [entry("A"), entry("B")], total: 2, awaitingReview: 2 },
      "/leave/status": { enabled: true },
      "/attendance/me/today": {},
      "/attendance/hr/status": {},
      "/leave/team": { items: [] },
      "/leave/inbox": { total: 1, items: [{ id: "l1", user: { id: "u1", name: "Ravi Test" }, leaveType: { name: "Casual" }, startDate: "2027-01-11", endDate: "2027-01-11", days: 1, createdAt: "2027-01-01T00:00:00Z" }] }
    };
    api.defaults.adapter = async (config) => {
      const data = answers[config.url ?? ""];
      if (!data) throw Object.assign(new Error("refused"), { response: { status: 403, data: {} } });
      return { data, status: 200, statusText: "OK", headers: {}, config };
    };
    useAuthStore.setState({ user: { ...useAuthStore.getState().user!, role: "MANAGER" } });
    await mount(createElement(MyApprovalsPage));
    const box = (name: string) => document.querySelector<HTMLInputElement>(`input[aria-label^="Select ${name}"]`)!;
    const tick = async (name: string) => {
      await act(async () => box(name).click());
      await settle();
    };
    await tick("Person A");
    expect(box("Ravi Test").disabled).toBe(true);
    expect(document.getElementById(box("Ravi Test").getAttribute("aria-describedby")!)?.textContent).toContain("Clear the ticked timesheets to choose requests.");
    expect(button(/^Approve 1$/)).toBeTruthy();
    await press(/^Clear$/);
    await tick("Ravi Test");
    expect(box("Person A").disabled).toBe(true);
    expect(text()).toContain("Clear the ticked requests to choose timesheets.");
    expect(button(/^Approve 1$/)).toBeTruthy();
    await press(/^Clear$/);
    expect(box("Person A").disabled).toBe(false);
    expect(text()).not.toContain("approved separately");
  });
});
