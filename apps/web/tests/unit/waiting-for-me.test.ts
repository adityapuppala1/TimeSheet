// @vitest-environment jsdom
/** Waiting for me: things to do beside things to decide, approving several, and never "nothing" while something is unknown. */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, createElement, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { RouterProvider, createMemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WaitingBadge } from "../../src/components/WaitingBadge";
import { TooltipProvider } from "../../src/components/ui/tooltip";
import { approvalFilterTabs, listRead, selectable, signOffCount, visibleTabs, type ApprovalRow } from "../../src/lib/my-approvals";
import { MyApprovalsPage } from "../../src/pages/MyApprovals";
import { api } from "../../src/services/api";
import { useAuthStore } from "../../src/store/auth";

const decision = { what: "Leave", run: async () => undefined, refresh: [] };
const row = (over: Partial<ApprovalRow>): ApprovalRow => ({ key: "k", type: "leave", name: "A", subject: "s", since: null, details: [], batch: decision, ...over });

const leave = (id: string, name: string, over: object = {}) => ({ id, user: { id: `u-${id}`, name }, leaveType: { name: "Casual" }, startDate: "2027-01-11", endDate: "2027-01-12", days: 2, reason: "Family", createdAt: "2027-01-01T00:00:00Z", attachment: null, ...over });
const TASKS = { items: [{ kind: "ONBOARDING", subject: { id: "me", name: "Asha Test" }, task: { id: "t1", title: "Read the security rules", dueDate: "2027-01-08", status: "OPEN" } }] };
const HR = { entitled: { core: true, onboarding: true }, enabled: { core: true, onboarding: true } };

let routes: Record<string, unknown> = {};
let calls: string[] = [];
let posts: string[] = [];
let root: Root | undefined;
let client: QueryClient;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal("Request", class { url: string; signal: AbortSignal; method = "GET"; constructor(url: string, init?: { signal?: AbortSignal }) { this.url = url; this.signal = init?.signal as AbortSignal; } });
  vi.stubGlobal("matchMedia", (query: string) => ({ media: query, matches: false, addEventListener: () => undefined, removeEventListener: () => undefined }));
  routes = {};
  calls = [];
  posts = [];
  api.defaults.adapter = async (config) => {
    const url = config.url ?? "";
    const ok = (data: unknown) => ({ data, status: 200, statusText: "OK", headers: {}, config });
    if (config.method === "post") {
      posts.push(url);
      if (url.includes("l2")) throw Object.assign(new Error("no"), { response: { status: 409, data: { message: "Already decided by someone else." } } });
      return ok({});
    }
    calls.push(url);
    const answer = routes[url];
    if (answer === "never") return new Promise<never>(() => undefined);
    if (answer === undefined) throw Object.assign(new Error("down"), { response: { status: url in routes ? 500 : 403, data: {} } });
    return ok(answer);
  };
});
afterEach(() => {
  if (root) act(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = "";
});

const signIn = (role: string, permissions: string[] = [], deniedModules: string[] = []) => useAuthStore.setState({ user: { id: "me", name: "Asha Test", role, permissions, deniedModules } as never, hydrated: true } as never);
const settle = async () => {
  for (let i = 0; i < 8; i++) await act(async () => { await new Promise((r) => setTimeout(r, 5)); });
};
async function mount(node: ReactElement) {
  const router = createMemoryRouter([{ path: "*", element: node }]);
  root = createRoot(document.body.appendChild(document.createElement("div")));
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  act(() => root!.render(createElement(QueryClientProvider, { client }, createElement(TooltipProvider, null, createElement(RouterProvider, { router })))));
  await settle();
}
const text = () => document.body.textContent ?? "";
const press = async (label: string) => {
  const b = [...document.querySelectorAll("button")].find((x) => x.textContent === label || x.getAttribute("aria-label") === label);
  if (!b) throw new Error(`no button ${label}`);
  await act(async () => b.click());
  await settle();
};
const badge = () => document.querySelector('[data-testid="nav-waiting"]')?.textContent ?? "";

describe("which requests can be approved together", () => {
  it("leaves out a flagged row, one whose checks did not answer, and one that needs its page", () => {
    expect(selectable(row({}))).toBe(true);
    expect(selectable(row({ flags: [false, null] }))).toBe(true);
    expect(selectable(row({ flags: ["Short notice"] }))).toBe(false);
    expect(selectable(row({ flagsUnknown: true }))).toBe(false);
    expect(selectable(row({ batch: undefined }))).toBe(false);
  });
});

describe("somebody who approves nothing", () => {
  it("sees what is theirs to do, and no approval inbox is asked", async () => {
    signIn("EMPLOYEE", ["tickets:view"]);
    routes = { "/hr/status": HR, "/hr/profile/me/checklist-tasks": TASKS, "/hr/requisitions/access": { waiting: 0, feedbackDue: 0 }, "/hr/performance/access": { performance: false, waiting: 0 }, "/flows/waiting": [], "/inbox/brief": { sections: [] } };
    await mount(createElement(MyApprovalsPage));
    expect(text()).toContain("Read the security rules");
    expect(text()).toContain("To do");
    expect(text()).not.toContain("To decide");
    for (const inbox of ["approval-queue", "/leave/inbox", "/hr/approvals", "/hr/approval-requests", "/interviews/mine", "/performance/mine"]) expect(calls.some((u) => u.includes(inbox))).toBe(false);
  });
  it("is told when a list could not be loaded, not that nothing waits", async () => {
    signIn("EMPLOYEE");
    routes = { "/hr/status": HR, "/hr/profile/me/checklist-tasks": undefined };
    await mount(createElement("div", null, createElement(MyApprovalsPage)));
    expect(text()).toContain("HR task could not be loaded.");
    expect(text()).not.toContain("Nothing waiting");
  });
  it("shows no number and no empty state while a list is loading", async () => {
    signIn("EMPLOYEE");
    routes = { "/hr/status": HR, "/hr/profile/me/checklist-tasks": "never" };
    await mount(createElement("div", null, createElement(MyApprovalsPage), createElement(WaitingBadge, { slim: false })));
    expect(text()).not.toContain("Nothing waiting");
    expect(badge()).toBe("");
  });
});

describe("the number in the menu", () => {
  it("is the number of things on the list, decisions and things to do together", async () => {
    signIn("MANAGER", [], []);
    routes = { "/leave/status": { enabled: true }, "/attendance/me/today": {}, "/attendance/hr/status": {}, "/leave/inbox": { total: 2, items: [leave("l1", "Ravi Test"), leave("l3", "Meera Test")] }, "/leave/team": { items: [] }, "/hr/status": { entitled: {}, enabled: HR.enabled }, "/hr/profile/me/checklist-tasks": TASKS };
    await mount(createElement("div", null, createElement(MyApprovalsPage), createElement(WaitingBadge, { slim: false })));
    expect(badge()).toContain("3 waiting for you");
    expect(text()).toContain("All3");
  });
});

describe("approving several", () => {
  it("asks once with the count, calls each decision in turn, skips the flagged one and names what failed", async () => {
    signIn("MANAGER");
    routes = { "/leave/status": { enabled: true }, "/attendance/me/today": {}, "/attendance/hr/status": {}, "/hr/status": { entitled: {}, enabled: {} }, "/leave/team": { items: [] }, "/leave/inbox": { total: 3, items: [leave("l1", "Ravi Test"), leave("l2", "Meera Test"), leave("l3", "Sam Test", { shortNotice: true })] } };
    await mount(createElement(MyApprovalsPage));
    expect(document.querySelectorAll("input[type=checkbox]")).toHaveLength(2);
    await press("Select all 2 with nothing flagged");
    await press("Approve 2");
    expect(text()).toContain("Approve 2 requests?");
    expect(posts).toEqual([]);
    await act(async () => [...document.querySelectorAll<HTMLButtonElement>("[role=dialog] button")].find((b) => b.textContent === "Approve 2")!.click());
    await settle();
    expect(posts).toEqual(["/leave/inbox/l1/decision", "/leave/inbox/l2/decision"]);
    expect(text()).toContain("1 approved, 1 not");
    expect(text()).toContain("Approved: Ravi Test: leave");
    expect(text()).toContain("Not approved: Meera Test: leave");
    expect(text()).toContain("Already decided by someone else.");
  });
});

describe("filter tabs with nothing in them", () => {
  const source = (type: "leave" | "task" | "flow" | "wfh", total: number, over: object = {}) => ({ type, total, loading: false, error: null as unknown, ...over });
  const sources = [source("leave", 2), source("task", 0), source("flow", 0, { error: true }), source("wfh", 0, { loading: true })];
  const tabs = approvalFilterTabs(sources.map((s) => ({ type: s.type, count: s.total })));

  it("are hidden, unless the list is loading or failed", () => {
    expect(visibleTabs(tabs, "all", sources).map((t) => t.value)).toEqual(["all", "leave", "flow", "wfh"]);
  });
  it("stay while they are the chosen one", () => {
    expect(visibleTabs(tabs, "task", sources).map((t) => t.value)).toContain("task");
  });
});

describe("ticket sign-offs", () => {
  const mine = { total: 2, items: [1, 2].map((n) => ({ id: `s${n}`, ticketId: `t${n}`, key: `OPS-${n}`, title: "Ship it", project: "Ops", askedBy: { name: "Ravi Test", avatarUrl: null }, since: "2027-01-01T00:00:00Z" })) };
  const base = { "/hr/status": { entitled: {}, enabled: {} }, "/flows/waiting": [], "/inbox/brief": { sections: [{ key: "deliverableApprovals", count: 2 }] }, "/inbox/sign-offs": mine };

  it("are each a row that opens the ticket, with no approve button", async () => {
    signIn("EMPLOYEE", ["tickets:view"]);
    routes = base;
    await mount(createElement(MyApprovalsPage));
    expect([...document.querySelectorAll("a")].map((a) => a.getAttribute("href")).filter((h) => h?.startsWith("/app/tickets"))).toEqual(["/app/tickets?open=t1", "/app/tickets?open=t2"]);
    expect(text()).toContain("OPS-2: Ship it");
    expect([...document.querySelectorAll("button")].some((b) => b.textContent === "Approve")).toBe(false);
  });
  it("are counted in the menu from the brief, without asking for the list", async () => {
    signIn("EMPLOYEE", ["tickets:view"]);
    routes = base;
    await mount(createElement(WaitingBadge, { slim: false }));
    expect(badge()).toContain("2 waiting for you");
    expect(calls).toContain("/inbox/brief");
    expect(calls).not.toContain("/inbox/sign-offs");
  });
});

const OWN_LEAVE = { "/leave/status": { enabled: true }, "/attendance/me/today": {}, "/attendance/hr/status": {}, "/hr/status": { entitled: {}, enabled: {} }, "/leave/team": { items: [] } };
const twoLeave = { total: 2, items: [leave("l1", "Ravi Test"), leave("l3", "Meera Test")] };

describe("who may be approved with others", () => {
  it("nobody's leave, for a role that cannot see who is off", async () => {
    signIn("MANAGER", [], ["leave.who_is_off"]);
    routes = { ...OWN_LEAVE, "/leave/inbox": twoLeave };
    await mount(createElement(MyApprovalsPage));
    expect(text()).toContain("Ravi Test");
    expect(document.querySelectorAll("input[type=checkbox]")).toHaveLength(0);
  });
  it("closes the question when what was ticked goes, and does not open it again at the next tick", async () => {
    signIn("MANAGER");
    routes = { ...OWN_LEAVE, "/leave/inbox": twoLeave };
    await mount(createElement(MyApprovalsPage));
    await press("Select all 2 with nothing flagged");
    await press("Approve 2");
    expect(document.querySelector("[role=dialog]")).not.toBeNull();
    routes["/leave/inbox"] = { total: 2, items: [leave("l5", "New Test"), leave("l6", "Other Test")] };
    await act(async () => { await client.invalidateQueries({ queryKey: ["leave", "inbox"] }); });
    await settle();
    expect(document.querySelector("[role=dialog]")).toBeNull();
    await act(async () => document.querySelector<HTMLInputElement>("input[type=checkbox]")!.click());
    await settle();
    expect(text()).toContain("1 selected");
    expect(document.querySelector("[role=dialog]")).toBeNull();
  });
});

describe("rejecting a workflow step on a computer", () => {
  it("is asked about first; approving is one press", async () => {
    signIn("EMPLOYEE", [], []);
    routes = { "/hr/status": { entitled: {}, enabled: {} }, "/flows/waiting": [{ id: "r1", flow: { name: "Release" }, subjectLabel: "OPS-1", startedAt: "2027-01-01T00:00:00Z", awaitingOrder: 2 }] };
    await mount(createElement(MyApprovalsPage));
    await press("Reject Release, OPS-1");
    expect(text()).toContain("Decline this step?");
    expect(posts).toEqual([]);
    await press("Cancel");
    expect(posts).toEqual([]);
    await press("Reject Release, OPS-1");
    await press("Decline");
    expect(posts).toEqual(["/flows/runs/r1/decision"]);
    await press("Approve Release, OPS-1");
    expect(posts).toHaveLength(2);
  });
});

describe("how often the menu asks", () => {
  it("is every five minutes; a page's own lists stay at thirty seconds", () => {
    expect(listRead(true).staleTime).toBe(300_000);
    expect(listRead(false).staleTime).toBe(30_000);
  });
  it("takes the list's total of sign-offs unless the brief is newer", () => {
    expect(signOffCount({ total: 3, at: 20 }, { count: 2, at: 10 })).toBe(3);
    expect(signOffCount({ total: 3, at: 10 }, { count: 2, at: 20 })).toBe(2);
    expect(signOffCount({ total: undefined, at: 0 }, { count: 2, at: 20 })).toBe(2);
    expect(signOffCount({ total: 0, at: 20 }, { count: 2, at: 10 })).toBe(0);
  });
  it("shows the list's number while the page is open, and both follow a decision", async () => {
    signIn("EMPLOYEE", ["tickets:view"]);
    const item = (n: number) => ({ id: `s${n}`, ticketId: `t${n}`, key: `OPS-${n}`, title: "Ship it", project: "Ops", askedBy: { name: "Ravi Test", avatarUrl: null }, since: "2027-01-01T00:00:00Z" });
    routes = { "/hr/status": { entitled: {}, enabled: {} }, "/flows/waiting": [], "/inbox/brief": { sections: [{ key: "deliverableApprovals", count: 1 }] }, "/inbox/sign-offs": { total: 2, items: [item(1), item(2)] } };
    await mount(createElement("div", null, createElement(WaitingBadge, { slim: false }), createElement(MyApprovalsPage)));
    expect(badge()).toContain("2 waiting for you");
    routes["/inbox/brief"] = { sections: [{ key: "deliverableApprovals", count: 1 }] };
    routes["/inbox/sign-offs"] = { total: 1, items: [item(2)] };
    await act(async () => { await client.invalidateQueries({ queryKey: ["inbox"] }); });
    await settle();
    expect(badge()).toContain("1 waiting for you");
    expect(text()).toContain("All1");
  });
});
