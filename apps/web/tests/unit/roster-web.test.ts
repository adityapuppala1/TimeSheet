// @vitest-environment jsdom
/** Programme phase 9, web: who sees which roster view, keyboard use of the board, a stale save, and the settings entry. Invented data only. */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, createElement, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter, useLocation } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MySwaps } from "../../src/components/attendance/roster/Swaps";
import { RosterTab } from "../../src/components/attendance/roster/RosterTab";
import { impactReasons, settingsSections } from "../../src/lib/attendance-settings-model";
import { useAuthStore } from "../../src/store/auth";

const get = vi.fn();
const put = vi.fn();
vi.mock("../../src/services/api", async (original) => ({
  ...(await original<typeof import("../../src/services/api")>()),
  api: { get: (...a: unknown[]) => get(...a), post: vi.fn(), put: (...a: unknown[]) => put(...a), delete: vi.fn() },
  fileUrl: () => null
}));

let root: Root | undefined;
let address = "";
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  window.matchMedia = ((q: string) => ({ matches: true, media: q, addEventListener() {}, removeEventListener() {} })) as never;
  get.mockReset();
  put.mockReset();
  useAuthStore.setState({ user: { id: "m1", role: "EMPLOYEE", permissions: [] } as never, hydrated: true } as never);
});
afterEach(() => {
  if (root) act(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = "";
});

function Address() {
  address = useLocation().search;
  return null;
}
function mount(node: ReactElement, path: string) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(createElement(QueryClientProvider, { client: qc }, createElement(MemoryRouter, { initialEntries: [path] }, createElement(Address), node))));
}
const flush = async () => {
  for (let i = 0; i < 8; i++) await act(async () => { await new Promise((r) => setTimeout(r, 5)); });
};
const text = () => document.body.textContent ?? "";
const button = (label: string) => [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === label || b.getAttribute("aria-label") === label);
const press = async (target: Element, key: string) => {
  await act(async () => { target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })); });
  await flush();
};
const click = async (label: string) => {
  expect(button(label), label).toBeTruthy();
  await act(async () => { button(label)!.dispatchEvent(new MouseEvent("click", { bubbles: true, button: 0 })); });
  await flush();
};

const shift = { id: "s1", name: "Morning", startMinute: 360, endMinute: 840, breakMinutes: 30 };
const dates = ["2027-01-04", "2027-01-05", "2027-01-06", "2027-01-07", "2027-01-08", "2027-01-09", "2027-01-10"];
const person = (id: string, name: string) => ({
  id,
  name,
  avatarUrl: null,
  days: dates.map((date) => ({ date, published: null, draft: null, usual: { working: true, shift }, away: null, holiday: false, locked: false }))
});
const board = {
  team: { managerId: "m1", name: "Asha" },
  weekStart: "2027-01-04",
  day: "2026-12-30",
  version: 3,
  published: null,
  hasDraft: false,
  shifts: [shift],
  needs: [],
  needsVersion: 0,
  people: [person("p1", "Ravi"), person("p2", "Meena")],
  swapsWaiting: 0,
  can: { edit: true, publish: true }
};
const myWeek = { weekStart: "2026-12-28", day: "2026-12-30", days: [], team: [] };
const serve = (status: { on: boolean; hasRoster: boolean; plans: boolean }, shown: unknown = board) =>
  get.mockImplementation(async (url: string) => {
    if (url.endsWith("/status")) return { data: status };
    if (url.endsWith("/my")) return { data: myWeek };
    if (url.endsWith("/teams")) return { data: { items: [{ managerId: "m1", name: "Asha", people: 2, swapsWaiting: 1 }] } };
    if (url.endsWith("/board")) return { data: shown };
    if (url.endsWith("/swaps")) return { data: { items: [] } };
    throw Object.assign(new Error("no"), { response: { status: 404, data: {} } });
  });
const cell = (who: string, day: number) => document.getElementById(`roster-cell-${who}-${dates[day]}`)!;
const open = async (shown: unknown = board) => {
  serve({ on: true, hasRoster: true, plans: true }, shown);
  mount(createElement(RosterTab), "/app/attendance?tab=roster&week=2027-01-04");
  await flush();
};
/** Opens a cell's menu with the keyboard and picks an entry. */
const choose = async (target: Element, label: string) => {
  await press(target, "Enter");
  const item = [...document.querySelectorAll('[role="menuitem"]')].find((i) => i.textContent?.startsWith(label))!;
  expect(item, label).toBeTruthy();
  await press(item, "Enter");
};

describe("Roster: who sees what", () => {
  it("gives somebody who plans nothing only their own week, whatever the address asks", async () => {
    serve({ on: true, hasRoster: true, plans: false });
    mount(createElement(RosterTab), "/app/attendance?tab=roster&view=swaps");
    await flush();
    expect(button("Team roster")).toBeUndefined();
    expect(document.querySelector('[aria-label="Roster view"]')).toBeNull();
    expect(get).not.toHaveBeenCalledWith("/attendance/roster/teams", undefined);
  });
  it("says the roster is switched off when there is nothing to read", async () => {
    serve({ on: false, hasRoster: false, plans: false });
    mount(createElement(RosterTab), "/app/attendance?tab=roster");
    await flush();
    expect(text()).toContain("The roster is switched off");
    expect(text()).not.toContain("Roster settings");
  });
  it("keeps the view and the week in the address", async () => {
    await open();
    await click("Week after");
    expect(address).toContain("week=2027-01-11");
    await click("My roster");
    expect(address).toContain("view=mine");
    expect(address).toContain("week=2027-01-11");
  });
});

describe("Roster board", () => {
  it("moves between cells with the arrow keys, with one tab stop", async () => {
    await open();
    cell("p1", 0).focus();
    await press(cell("p1", 0), "ArrowRight");
    expect(document.activeElement).toBe(cell("p1", 1));
    await press(cell("p1", 1), "ArrowDown");
    expect(document.activeElement).toBe(cell("p2", 1));
    expect(document.querySelector('[role="menu"]')).toBeNull();
    expect(document.querySelectorAll('[id^="roster-cell-"][tabindex="0"]')).toHaveLength(1);
  });
  it("changes a day from the keyboard and keeps it after a stale save", async () => {
    await open();
    expect(button("Save draft")!.disabled).toBe(true);
    await choose(cell("p1", 0), "Day off");
    expect(cell("p1", 0).getAttribute("aria-label")).toContain("Day off");
    expect(text()).toContain("1 day of 1 person changed, not published");
    put.mockRejectedValue(Object.assign(new Error("stale"), { response: { status: 409, data: { code: "ROSTER_CHANGED", message: "Somebody else changed this week." } } }));
    await click("Save draft");
    expect(put).toHaveBeenCalledWith("/attendance/roster/board", { managerId: "m1", weekStart: "2027-01-04", version: 3, cells: [{ personId: "p1", date: "2027-01-04", kind: "OFF", shiftId: null }] });
    expect(text()).toContain("Your unsaved changes are kept.");
    expect(cell("p1", 0).getAttribute("aria-label")).toContain("Day off");
    await click("Load the new version");
    expect(cell("p1", 0).getAttribute("aria-label")).toContain("Day off");
    expect(button("Save draft")!.disabled).toBe(false);
  });
});

describe("Roster board: what the planner can press", () => {
  const nothingSaved = { ...board, can: { edit: true, publish: false, clear: false } };
  it("offers Publish as soon as a day is changed, before any draft is saved", async () => {
    await open(nothingSaved);
    expect(button("Publish")).toBeUndefined();
    await choose(cell("p1", 0), "Day off");
    expect(button("Publish")!.disabled).toBe(false);
  });
  it("offers Clear this week for a published week of a team of any size, and not before", async () => {
    await open({ ...nothingSaved, can: { ...nothingSaved.can, clear: true } });
    expect(button("Clear this week")).toBeUndefined();
    act(() => root!.unmount());
    root = undefined;
    document.body.innerHTML = "";
    await open({ ...nothingSaved, published: { at: "2026-12-30T09:00:00.000Z", by: "Asha" }, can: { ...nothingSaved.can, clear: true } });
    await click("Clear this week");
    expect(text()).toContain("Clear this week?");
  });
});

describe("My swaps", () => {
  it("says how each ended once, and who approved it", () => {
    const swap = (id: string, status: string, over: object) => ({ id, version: 1, status, asker: { id: "m1", name: "Asha" }, colleague: { id: "p1", name: "Ravi" }, days: [], note: null, decisionNote: null, decidedBy: null, createdAt: "2026-12-30T09:00:00.000Z", warnings: [], can: { answer: false, decide: false, withdraw: false }, ...over });
    mount(createElement(MySwaps, { swaps: [swap("a", "APPROVED", { decidedBy: "Meena" }), swap("b", "EXPIRED", {})] as never }), "/");
    expect(text().split("Swapped")).toHaveLength(2);
    expect(text().split("Ended:")).toHaveLength(2);
    expect(text()).toContain("Approved by Meena");
  });
});

describe("Roster settings", () => {
  it("adds the section only when the server sends the switch", () => {
    expect(settingsSections(true).map((s) => s.id)).not.toContain("roster");
    expect(settingsSections(true, false, true).map((s) => s.id)).toContain("roster");
  });
  it("asks before switching the roster off", () => {
    expect(impactReasons({ rosterEnabled: true } as never, { rosterEnabled: false }).join(" ")).toContain("Switching the roster off");
    expect(impactReasons({ rosterEnabled: false } as never, { rosterEnabled: true }).join(" ")).not.toContain("roster");
  });
});
