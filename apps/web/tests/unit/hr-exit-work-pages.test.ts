// @vitest-environment jsdom
/** Phase 8 exits: clearance, what a signer sees, a refusal, the leavers list and the settings rules. Invented data only. */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, createElement, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { RouterProvider, createMemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ClearanceCard } from "../../src/components/exit-work/ClearanceCard";
import { PersonAssetLines } from "../../src/components/assets/PersonAssetsCard";
import { ExitNumbers } from "../../src/components/exit-work/ExitNumbers";
import { HandoverRows } from "../../src/components/exit-work/HandoverRows";
import { LeaversLine } from "../../src/components/exit-work/LeaversLine";
import { MyLeavingCard } from "../../src/components/exit-work/MyLeavingCard";
import { HrExitSettings } from "../../src/components/people/HrExitSettings";
import { canTick } from "../../src/lib/hr-handover";
import { leaverLine, nameList, shortDay } from "../../src/lib/hr-exit-work";
import { HR_SETTINGS_KEY } from "../../src/services/hr-api";
import { useAuthStore } from "../../src/store/auth";

const get = vi.fn();
const post = vi.fn();
const put = vi.fn();
vi.mock("../../src/services/api", async (original) => ({
  ...(await original<typeof import("../../src/services/api")>()),
  api: { get: (...a: unknown[]) => get(...a), post: (...a: unknown[]) => post(...a), put: (...a: unknown[]) => put(...a), defaults: { baseURL: "/api" } },
  fileUrl: () => null
}));

let root: Root | undefined;
let router: ReturnType<typeof createMemoryRouter>;
let client: QueryClient;
const signIn = (permissions: string[], id = "me1") => useAuthStore.setState({ user: { id, name: "Meera Test", role: "HR", permissions } as never, hydrated: true } as never);
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal("Request", class { url: string; signal: AbortSignal; method = "GET"; constructor(url: string, init?: { signal?: AbortSignal }) { this.url = url; this.signal = init?.signal as AbortSignal; } });
  for (const mock of [get, post, put]) mock.mockReset();
  signIn(["hr:view"]);
});
afterEach(() => {
  if (root) act(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = "";
});

function mount(node: ReactElement, route: string, at: string) {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  router = createMemoryRouter([{ path: route, element: node }, { path: "*", element: createElement("p", null, "Another page") }], { initialEntries: [at] });
  const host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(createElement(QueryClientProvider, { client }, createElement(RouterProvider, { router }))));
}
const flush = async () => {
  for (let i = 0; i < 6; i++) await act(async () => { await new Promise((r) => setTimeout(r, 5)); });
};
const text = () => document.body.textContent ?? "";
const button = (label: string) => [...document.querySelectorAll("[role=dialog] button"), ...document.querySelectorAll("button")].find((b) => b.getAttribute("aria-label") === label || b.textContent?.trim() === label);
const click = async (label: string) => {
  expect(button(label), label).toBeTruthy();
  await act(async () => { button(label)!.dispatchEvent(new MouseEvent("click", { bubbles: true })); });
  await flush();
};
const setValue = async (input: Element, value: string) => {
  await act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input) as object, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event(input.tagName === "SELECT" ? "change" : "input", { bubbles: true }));
  });
  await flush();
};
const field = (labelText: string) => {
  const label = [...document.querySelectorAll("label")].find((l) => l.textContent?.trim().startsWith(labelText));
  expect(label, labelText).toBeTruthy();
  return document.getElementById(label!.getAttribute("for")!) as HTMLInputElement;
};
const serve = (routes: Record<string, unknown>) =>
  get.mockImplementation(async (url: string) => {
    for (const [end, data] of Object.entries(routes)) if (url.endsWith(end)) return { data };
    throw Object.assign(new Error(`unexpected ${url}`), { response: { status: 404, data: {} } });
  });
const refuse = (status: number, code: string, message: string) => Object.assign(new Error(message), { response: { status, data: { code, message, error: message } } });
const person = { id: "u2", name: "Asha Sample", avatarUrl: null, active: true };

const area = (over: Record<string, unknown> = {}) => ({ area: "IT", seen: 3, state: "OPEN", owners: [{ id: "u9", name: "Suresh Test", avatarUrl: null, active: true }], items: [{ kind: "ASSETS", id: "as1", label: "Laptop AST-00171", detail: "Dell", link: null }], done: [], clearedBy: null, clearedAt: null, note: "", can: { clear: true, reopen: false, remind: false }, ...over });
const work = (over: Record<string, unknown> = {}) => ({ exitId: "x1", seen: 1, person, designation: "Engineer", department: "Product", status: "ACCEPTED", lastWorkingDate: "2026-12-21", today: "2026-12-22", hr: false, areas: [area()], cleared: { done: 0, total: 1 }, settlement: null, handover: null, position: null, letters: null, can: { startClearance: false }, ...over });
const card = (view: unknown, canConfigure = false) => mount(createElement(ClearanceCard, { work: view as never, canConfigure }), "/w", "/w");

describe("clearance", () => {
  it("ticks what is already done under the open lines", async () => {
    card(work({ areas: [area({ done: [{ kind: "TASK", id: "t1", label: "Disable sign-in", detail: "Done 21 December", link: null }] })] }));
    expect(text()).toContain("Open: Laptop AST-00171");
    expect(text()).toContain("Done: Disable sign-in · Done 21 December");
  });
  it("offers only the actions the server allows", async () => {
    card(work({ areas: [area({ can: { clear: false, reopen: false, remind: false } })] }));
    expect(text()).toContain("Laptop AST-00171");
    expect(text()).toContain("0 of 1 cleared");
    for (const label of ["Sign off IT", "Remind IT", "Reopen IT"]) expect(button(label)).toBeUndefined();
  });

  it("says so when clearance was never started, without a button for someone who may not start it", () => {
    card(work({ areas: [], cleared: { done: 0, total: 0 } }));
    expect(text()).toContain("Clearance was not started for this exit");
    expect(button("Start clearance")).toBeUndefined();
  });

  it("needs a note while something is open, and keeps it after a refusal", async () => {
    post.mockRejectedValue(refuse(409, "HR_EXIT_CHANGED", "This changed meanwhile."));
    card(work());
    await click("Sign off IT");
    await click("Sign off");
    expect(post).not.toHaveBeenCalled();
    expect(text()).toContain("Write a note");
    await setValue(field("Note"), "Laptop comes back Monday.");
    await click("Sign off");
    expect(post).toHaveBeenCalledWith("/hr/exits/x1/clearance/IT/clear", { seen: 3, note: "Laptop comes back Monday." });
    expect(field("Note").value).toBe("Laptop comes back Monday.");
  });
});

describe("one leaver", () => {
  it("lists names with commas and one word before the last", () => {
    expect(nameList(["Manager", "IT", "Finance", "Admin"], "and")).toBe("Manager, IT, Finance and Admin");
    expect(nameList(["Manager", "IT"], "or")).toBe("Manager or IT");
    expect(nameList(["IT"], "and")).toBe("IT");
    expect(nameList([], "or")).toBe("");
  });

  it("names the code and the manager only when the server sent them", () => {
    expect(leaverLine({ employeeCode: "SMP-1", designation: "Engineer", department: "Product", managerName: "Meera Sample" })).toBe("SMP-1 · Engineer · Product · Manager: Meera Sample");
    expect(leaverLine({ employeeCode: null, designation: "Engineer", department: "", managerName: null })).toBe("Engineer");
  });

  it("the equipment card says what came back and what did not", () => {
    const held = { id: "as1", code: "AST-1", model: "ThinkPad T14", type: { id: "t1", name: "Laptop" }, condition: "GOOD", issue: { confirm: { state: "CONFIRMED" } } };
    const back = { id: "i2", code: "AST-2", type: "Phone", model: "Pixel", returnedOn: "2026-12-20" };
    const view = (holding: object[]) => ({ returnBy: null, holding, pack: [], can: { return: false, issue: false } });
    mount(createElement(PersonAssetLines, { view: view([held]) as never, returned: [back] }), "/a", "/a");
    expect(text()).toContain("Not returned");
    expect(text()).toMatch(/Pixel.*AST-2.*Returned/);
    act(() => root?.unmount());
    mount(createElement(PersonAssetLines, { view: view([]) as never, returned: [back] }), "/a", "/a");
    expect(text()).toContain("Everything has come back.");
    act(() => root?.unmount());
    // On a profile nothing is said about returning.
    mount(createElement(PersonAssetLines, { view: view([held]) as never }), "/a", "/a");
    expect(text()).not.toContain("eturned");
  });

  it("warns HR when the chosen owner leaves too", () => {
    const row = { kind: "REPORT", itemId: "r1", seen: 1, code: null, title: "Ravi Sample", detail: "", link: null, suggested: null, suggestedWhy: null, newOwner: person, newOwnerLeaving: true, note: "", state: "PLANNED", doneAt: null, can: { plan: true, apply: true }, why: null };
    const props = { exitId: "x1", mayApply: true, edits: {}, names: {}, chosen: new Set<string>(), drafted: new Set<string>(), onEdit: () => undefined, onChoose: () => undefined };
    mount(createElement(HandoverRows, { ...props, rows: [row] as never }), "/a", "/a");
    expect(text()).toContain("This person is leaving too.");
  });

  it("the numbers say who is near their last day, by the server's day", async () => {
    const none = { items: [{ name: "Sales", count: 6 }], others: null, hidden: false, total: 6 };
    const now = { open: 6, lastDayThisMonth: 2, settlementDueIn7Days: 1, settlementOverdue: 0, clearanceLate: 0 };
    serve({ "/exits/numbers": { from: "2025-07", to: "2026-06", today: "2026-12-22", leavers: 6, resigned: 6, averageHeadcount: 60, attritionTenths: 100, early: 0, settlement: { measured: 0, onTime: 0 }, reasons: none, departments: none, now, nextSettlements: [{ exitId: "x1", person, dueOn: "2026-12-23" }], can: { export: false, themes: false } } });
    mount(createElement(ExitNumbers), "/a", "/a");
    await flush();
    expect(text()).toContain("6 open exits2 with a last day this month");
    expect(text()).toContain("due 23 Dec, tomorrow");
  });
});

describe("leavers", () => {
  const status = { entitled: { core: true, offboarding: true }, enabled: { core: true, offboarding: true } };
  it("shows a line only while something waits", async () => {
    serve({ "/hr/status": status, "/hr/exits/work": { items: [], total: 0, page: 1, mine: 0 } });
    mount(createElement(LeaversLine), "/a", "/a");
    await flush();
    expect(text()).toBe("");
    act(() => root?.unmount());
    serve({ "/hr/status": status, "/hr/exits/work": { items: [], total: 0, page: 1, mine: 2 } });
    mount(createElement(LeaversLine), "/a", "/a");
    await flush();
    expect(text()).toContain("2 leavers wait for you.");
  });

  it("tells the leaver what is left, and nothing without an exit", async () => {
    mount(createElement(MyLeavingCard), "/a", "/a");
    get.mockRejectedValue(refuse(404, "NOT_FOUND", "Not found"));
    await flush();
    expect(text()).toBe("");
    act(() => root?.unmount());
    // The answer of today for somebody who stays: 200 with null.
    serve({ "/me/leaving": null });
    mount(createElement(MyLeavingCard), "/a", "/a");
    await flush();
    expect(text()).toBe("");
    act(() => root?.unmount());
    serve({ "/me/leaving": { exitId: "x1", lastWorkingDate: "2026-12-21", today: "2026-12-20", toReturn: [], expenses: { drafts: 1, waiting: 0, toBePaid: 0 }, areas: [{ area: "IT", done: false }], settlement: { dueOn: null, paidOn: null }, handover: true } });
    mount(createElement(MyLeavingCard), "/a", "/a");
    await flush();
    expect(text()).toContain("send before your last day");
    expect(text()).toContain("IT: open");
    expect(document.querySelector('a[href="/app/exit-work/x1/handover"]')).toBeTruthy();
  });
});

describe("exit settings", () => {
  const settings = {
    version: 2, clearanceOn: true, askDaysBefore: 14, settlementDays: 2, settlementDayKind: "WORKING", settlementWarnDays: 2, owners: [], probation: { on: true, months: 6, reminderDays: 14, canEdit: false },
    areas: [
      { area: "MANAGER", on: true, ownerIds: [], checks: ["HANDOVER"] },
      { area: "IT", on: true, ownerIds: [], checks: ["ASSETS"] },
      { area: "FINANCE", on: true, ownerIds: [], checks: ["EXPENSES"] },
      { area: "ADMIN", on: false, ownerIds: [], checks: [] }
    ]
  };
  it("says at once when a check belongs to no area, and does not save it", async () => {
    signIn(["hr:view", "hr:config"]);
    serve({ "/hr/status": { entitled: { core: true, offboarding: true }, enabled: { core: true, offboarding: true } }, "/hr/settings": { noticeDaysByType: {}, probationReviewCheckpoints: [30], updatedAt: null }, "/hr/exits/settings": settings });
    mount(createElement(HrExitSettings, { readOnly: false }), "/s", "/s");
    await flush();
    expect(text()).toContain("6 months");
    const box = document.querySelector('[aria-label="Equipment returned, IT"]') as HTMLInputElement;
    await act(async () => { box.click(); });
    expect(text()).toContain("each belong to exactly one area");
    await click("Save");
    expect(put).not.toHaveBeenCalled();
  });
  it("keeps typed notice days when another form saves the same settings", async () => {
    signIn(["hr:view", "hr:config"]);
    const row = { noticeDaysByType: {}, probationReviewCheckpoints: [30], updatedAt: "2026-12-26T08:00:00.000Z" };
    serve({ "/hr/status": { entitled: { core: true, offboarding: true }, enabled: { core: true, offboarding: true } }, "/hr/settings": row, "/hr/exits/settings": settings });
    mount(createElement(HrExitSettings, { readOnly: false }), "/s", "/s");
    await flush();
    await setValue(field("Full time"), "60");
    await act(async () => { client.setQueryData(HR_SETTINGS_KEY, { ...row, probationReviewCheckpoints: [30, 60], updatedAt: "2026-12-26T09:00:00.000Z" }); });
    await flush();
    expect(field("Full time").value).toBe("60");
  });
});

describe("right now, with a name and a day", () => {
  it("says who is next and who is late, each with its way in", async () => {
    const none = { items: [{ name: "Sales", count: 6 }], others: null, hidden: false, total: 6 };
    const now = { open: 6, lastDayThisMonth: 0, settlementDueIn7Days: 1, settlementOverdue: 0, clearanceLate: 1 };
    const near = (day: string) => ({ exitId: "x1", person, day });
    serve({ "/exits/numbers": { from: "2025-07", to: "2026-06", today: "2026-12-22", leavers: 6, resigned: 6, averageHeadcount: 60, attritionTenths: 100, early: 0, settlement: { measured: 0, onTime: 0 }, reasons: none, departments: none, now, nearest: { settlementDue: near("2026-12-23"), settlementOverdue: null, clearanceLate: near("2026-12-20") }, nextSettlements: [], can: { export: true, themes: false } } });
    mount(createElement(ExitNumbers), "/a", "/a");
    await flush();
    expect(text()).toContain("1 settlement due in 7 daysAsha Sample, tomorrow");
    expect(text()).toContain("1 clearance is lateAsha Sample, last day 20 Dec");
    expect([...document.querySelectorAll("a")].map((a) => a.getAttribute("href"))).toEqual(["/app/people/exits?view=settlement", "/app/people/exits?view=clearance"]);
  });
});

describe("days of moments", () => {
  it("shows the reader's own day for a moment, and a plain day as it is", () => {
    // Half an hour after local midnight: east of Greenwich the UTC day is still the one before.
    expect(shortDay(new Date(2026, 11, 26, 0, 30).toISOString())).toBe("26 Dec");
    expect(shortDay("2026-12-26")).toBe("26 Dec");
  });
});

describe("handover ticks", () => {
  const open = { kind: "PROJECT", itemId: "p1", seen: 0, state: "OPEN", why: null, newOwner: null, note: "", can: { plan: true, apply: false } } as never;
  const chosen = { "PROJECT:p1": { newOwnerId: "u2", note: "" } };
  it("lets a line be ticked once an owner is on screen, before it is saved", () => {
    expect(canTick(open, {}, true)).toBe(false);
    expect(canTick(open, chosen, true)).toBe(true);
    expect(canTick(open, chosen, false)).toBe(false);
  });
});

describe("numbers without a recorded reason", () => {
  it("say so instead of an empty card", async () => {
    signIn(["hr:view"]);
    const reasons = { items: [], others: null, hidden: false, total: 0 };
    const departments = { items: [{ name: "Sales", count: 6 }], others: null, hidden: false, total: 6 };
    const now = { open: 0, lastDayThisMonth: 0, settlementDueIn7Days: 0, settlementOverdue: 0, clearanceLate: 0 };
    serve({ "/exits/numbers": { from: "2025-07", to: "2026-06", today: "2026-12-22", leavers: 6, resigned: 6, averageHeadcount: 60, attritionTenths: 100, early: 0, settlement: { measured: 0, onTime: 0 }, reasons, departments, now, nextSettlements: [], can: { export: false, themes: false } } });
    mount(createElement(ExitNumbers), "/a", "/a");
    await flush();
    expect(text()).toContain("No reasons are recorded for these leavers.");
  });
});
