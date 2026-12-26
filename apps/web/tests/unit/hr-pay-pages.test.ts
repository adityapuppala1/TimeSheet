// @vitest-environment jsdom
/** Phase 8 pay: who gets a page, sums, a refusal that keeps what was typed, and no amount in any address or cache key. */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, createElement, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { RouterProvider, createMemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { proposalOf } from "../../src/components/pay/ReviewLines";
import { HrApprovalCard } from "../../src/components/people/HrApprovalCard";
import { ReportPayLink } from "../../src/components/pay/PersonPayLink";
import { budgetLine, raiseHundredths, samePay, startLines, typedAmount } from "../../src/lib/hr-pay";
import { HrPaySettings } from "../../src/components/people/HrPaySettings";
import { MyPayPage } from "../../src/pages/MyPay";
import { PeoplePayChangePage, PeoplePayPersonPage } from "../../src/pages/PeoplePayPerson";
import { PeoplePayReviewPage, sendBlock } from "../../src/pages/PeoplePayReview";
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
const button = (label: string) => [...document.querySelectorAll("button")].find((b) => b.getAttribute("aria-label") === label || b.textContent?.trim() === label);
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

const pay = { currency: "INR", lines: [{ label: "Basic pay", basic: true, amount: 600000 }, { label: "Special allowance", basic: false, amount: 400000 }] };
const record = { id: "r1", effectiveFrom: "2026-04-01", state: "CURRENT", pay, total: 1000000, reason: "ANNUAL_REVIEW", note: "", source: "CHANGE", round: null, preparedBy: person, approvedBy: person, approvedAt: "2026-03-20T10:00:00Z", change: null, basic: { percent: 60, ok: true } };
const about = { employeeCode: "SMP-1", designation: "Engineer", department: "Product", manager: "Meera Sample" };
const view = (over: Record<string, unknown> = {}) => ({ person, about, approvers: [{ id: "u9", name: "Vikram Sample", avatarUrl: null, active: true }], seen: 4, records: [record], waiting: null, offer: null, components: [], currency: "INR", minBasicPercent: 50, can: { propose: true }, ...over });

describe("sums", () => {
  it("reads whole amounts only", () => {
    expect(typedAmount("")).toBe(0);
    expect(typedAmount("6,00,000")).toBe(600000);
    expect(typedAmount("6000.50")).toBe(-1);
    expect(raiseHundredths("8.5")).toBe(850);
    expect(raiseHundredths("0")).toBeNull();
    expect(raiseHundredths("8.555")).toBeNull();
  });

  it("lists the workspace's parts in their own order, 0 for one without pay, and still knows an unchanged offer", () => {
    const parts = [{ id: "b", label: "Basic pay", basic: true }, { id: "d", label: "Dearness allowance", basic: true }, { id: "s", label: "Special allowance", basic: false }];
    const own = { currency: "INR" as const, lines: [{ label: "Bonus", basic: false, amount: 5 }, ...pay.lines] };
    expect(startLines(parts, own).map((l) => [l.label, l.text])).toEqual([["Basic pay", "6,00,000"], ["Dearness allowance", "0"], ["Special allowance", "4,00,000"], ["Bonus", "5"]]);
    expect(samePay({ currency: "INR", lines: [...pay.lines].reverse().concat({ label: "Dearness allowance", basic: true, amount: 0 }) }, pay as never)).toBe(true);
    expect(samePay({ currency: "INR", lines: [pay.lines[0]] }, pay as never)).toBe(false);
  });

  it("says why a review cannot be sent, and nothing once it can", () => {
    const counts = { OPEN: 0, NO_CHANGE: 2, RAISE: 1, PROMOTION: 0, problems: 0, belowBasic: 0 };
    const why = (over: object, ownLine = false) => sendBlock({ counts: { ...counts, ...over }, ownLine, kind: "REVIEW" });
    expect(why({})).toBe("");
    expect(why({ OPEN: 2 })).toContain("2 lines are not decided");
    expect(why({ RAISE: 0 })).toContain("Nobody's pay changes yet");
    expect(why({}, true)).toContain("A colleague");
  });

  it("says how the budget stands", () => {
    expect(budgetLine({ budget: 100000, cost: 120000, left: -20000, over: true }, "INR")).toContain("Over by");
    expect(budgetLine({ budget: null, cost: 0, left: null, over: false }, "INR")).toBe("No budget set");
  });

  it("sends a raise only when it is complete", () => {
    const line = { id: "l1", seen: 1, decision: "OPEN", pay: null, change: null, note: "", current: { pay, total: 1000000 }, newDesignation: null } as never;
    expect(proposalOf(line, { decision: "RAISE", percent: "", designationId: "" })).toBeNull();
    expect(proposalOf(line, { decision: "PROMOTION", percent: "10", designationId: "" })).toBeNull();
    const raise = proposalOf(line, { decision: "RAISE", percent: "10", designationId: "" });
    expect(raise?.pay?.lines.reduce((n, l) => n + l.amount, 0)).toBe(1100000);
  });
});

describe("one person's pay", () => {
  const open = async () => {
    mount(createElement(PeoplePayPersonPage), "/app/people/pay/:userId", "/app/people/pay/u2");
    await flush();
  };

  it("looks the same when the person is unknown and when it is not allowed", async () => {
    const pages: string[] = [];
    for (const status of [403, 404]) {
      get.mockRejectedValue(refuse(status, "X", "no"));
      await open();
      pages.push(text());
      act(() => root?.unmount());
      document.body.innerHTML = "";
    }
    expect(pages[0]).toContain("We could not find this page");
    expect(pages[0]).toBe(pages[1]);
  });

  it("sends somebody reading their own record to My pay", async () => {
    get.mockRejectedValue(refuse(403, "HR_PAY_SELF", "This is your own pay."));
    await open();
    expect(text()).toContain("This is your own pay");
    expect(document.querySelector('a[href="/app/my-pay"]')).toBeTruthy();
    expect(text()).not.toContain("We could not find this page");
  });

  it("offers no change while one waits, and keeps no amount in a query key", async () => {
    serve({ "/hr/pay/people/u2": view({ waiting: { requestId: "q1", since: "2026-12-20", by: person, canWithdraw: false } }) });
    await open();
    expect(text()).toContain("A change is waiting for approval.");
    expect(text()).toContain("It waits for Vikram Sample.");
    expect(text()).toContain("SMP-1 · Engineer · Product · Manager: Meera Sample");
    expect(document.querySelector('a[href="/app/people/pay/u2/change"]')).toBeNull();
    expect(button("Withdraw")).toBeUndefined();
    expect(JSON.stringify(client.getQueryCache().getAll().map((q) => q.queryKey))).not.toMatch(/600000|1000000/);
  });

  it("refuses a change of your own pay without asking for it", async () => {
    signIn(["hr:view"], "u2");
    mount(createElement(PeoplePayChangePage), "/app/people/pay/:userId/change", "/app/people/pay/u2/change");
    await flush();
    expect(text()).toContain("You cannot change your own pay");
    expect(get).not.toHaveBeenCalled();
  });

  it("keeps what was typed after a refusal, with nothing of it in the address", async () => {
    serve({ "/hr/pay/people/u2": view() });
    post.mockRejectedValue(refuse(409, "HR_PAY_CHANGED", "This pay record changed meanwhile."));
    mount(createElement(PeoplePayChangePage), "/app/people/pay/:userId/change", "/app/people/pay/u2/change");
    await flush();
    const basic = document.querySelector('[aria-label="New Basic pay"]') as HTMLInputElement;
    await setValue(basic, "7,00,000");
    await setValue(field("From"), "2027-01-01");
    await setValue(field("Reason"), "ANNUAL_REVIEW");
    await act(async () => { document.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
    await flush();
    expect(post.mock.calls[0][0]).toBe("/hr/pay/people/u2/changes");
    expect(post.mock.calls[0][1]).toMatchObject({ seen: 4, effectiveFrom: "2027-01-01", fromOffer: false });
    expect(text()).toContain("This pay record changed meanwhile.");
    expect((document.querySelector('[aria-label="New Basic pay"]') as HTMLInputElement).value).toBe("7,00,000");
    expect(router.state.location.search).toBe("");
  });
});

describe("a pay review", () => {
  const counts = { OPEN: 60, NO_CHANGE: 0, RAISE: 0, PROMOTION: 0, problems: 1, belowBasic: 0 };
  const can = { edit: true, lines: true, ask: false, submit: false, withdraw: false, cancel: true, load: false, export: false };
  const round = (over: Record<string, unknown> = {}) => ({ id: "r9", name: "April review", kind: "REVIEW", status: "DRAFT", effectiveFrom: "2027-04-01", cycle: null, people: 60, open: 60, proposeBy: null, seen: 3, currency: "INR", managersPropose: false, askedAt: null, ownLine: false, money: { budget: 500000, cost: 0, left: 500000, over: false }, counts, departments: [], components: [], approvers: [], overBudgetNote: "", waiting: null, createdBy: person, approvedBy: null, approvedAt: null, can, ...over });
  const line = { id: "l1", seen: 1, person, employeeCode: "SMP-1", designation: "Engineer", department: "Product", manager: null, current: { pay, total: 1000000, since: "2026-04-01" }, rating: null, promotionSuggested: null, decision: "OPEN", pay: null, total: null, change: null, basicOk: null, newDesignation: null, note: "", proposedBy: null, problem: null, applied: null, can: { edit: true, refresh: false } };
  const open = async (over: Record<string, unknown> = {}) => {
    serve({ "/rounds/r9": round(over), "/rounds/r9/lines": { items: [line], total: 60, page: 1 }, "/hr/org": { designations: [] } });
    mount(createElement(PeoplePayReviewPage), "/app/people/pay/reviews/:id", "/app/people/pay/reviews/r9");
    await flush();
  };

  it("raises every undecided line of the review with one request", async () => {
    await open();
    post.mockResolvedValue({ data: { saved: 59, skipped: 1, round: { seen: 4, money: { budget: 500000, cost: 90000, left: 410000, over: false }, counts: { ...counts, OPEN: 1, RAISE: 59 }, open: 1 } } });
    await setValue(document.querySelector('[aria-label="Raise undecided by percent"]')!, "8.5");
    await click("Raise undecided by this %");
    expect(post.mock.calls).toEqual([["/hr/pay/rounds/r9/lines/bulk", { kind: "RAISE_OPEN", hundredths: 850 }]]);
    expect(put).not.toHaveBeenCalled();
    expect(text()).toContain("Raise 59");
  });

  it("shows Send for approval switched off, with its reason, and asks the managers only while something is open", async () => {
    await open({ askedAt: "2026-12-24", can: { ...can, ask: true } });
    const send = button("Send for approval") as HTMLButtonElement;
    expect(send.disabled).toBe(true);
    expect(document.getElementById(send.getAttribute("aria-describedby")!)?.textContent).toContain("60 lines are not decided");
    expect(button("Ask the managers")).toBeTruthy();
    expect(text()).toContain("The managers were asked on 24 December.");
    expect(document.querySelector("table")?.textContent).toContain("Rating-");
    act(() => root?.unmount());
    await open({ counts: { ...counts, OPEN: 0, RAISE: 60, problems: 0 }, can: { ...can, ask: true } });
    expect((button("Send for approval") as HTMLButtonElement).disabled).toBe(false);
    expect(button("Ask the managers")).toBeUndefined();
  });

  it("tells a manager that a line is HR's to decide, without a way to add pay", async () => {
    const hidden = { ...line, current: null, hidden: true, can: { edit: false, refresh: false } };
    const show = async (over: object) => {
      serve({ "/rounds/r9": round({ money: null, can: { ...can, edit: false, cancel: false }, ...over }), "/rounds/r9/lines": { items: [hidden], total: 1, page: 1 }, "/hr/org": { designations: [] } });
      mount(createElement(PeoplePayReviewPage), "/app/people/pay/reviews/:id", "/app/people/pay/reviews/r9");
      await flush();
    };
    await show({});
    expect(text()).toContain("HR decides this line.");
    for (const no of ["Add pay", "No pay record"]) expect(text()).not.toContain(no);
    act(() => root?.unmount());
    await show({ status: "DONE" });
    expect(text()).toContain("Shown from 1 April.");
    expect(text()).not.toContain("Left outShown");
  });

  it("keeps the percent and says why when it is refused", async () => {
    await open();
    post.mockRejectedValue(refuse(409, "HR_PAY_STATE", "This pay review is waiting for approval. Withdraw it first."));
    await setValue(document.querySelector('[aria-label="Raise undecided by percent"]')!, "8.5");
    await click("Raise undecided by this %");
    expect(text()).toContain("Withdraw it first.");
  });

  it("tells somebody in the review why there is no total, and is not the manager's page", async () => {
    await open({ ownLine: true, money: null, can: { ...can, edit: false } });
    expect(text()).toContain("your own raise could be worked out from them");
    expect(text()).toContain("A colleague who is not in this review");
    for (const no of ["Budget for a year", "My team", "Your proposals go to HR"]) expect(text()).not.toContain(no);
    expect(button("Raise undecided by this %")).toBeTruthy();
    act(() => root?.unmount());
    await open({ money: null, can: { ...can, edit: false, cancel: false } });
    expect(text()).toContain("My team");
    expect(text()).not.toContain("You are in this pay review yourself");
  });
});

describe("pay settings", () => {
  it("sends the basic share it was opened with, so that a newer one is not undone", async () => {
    signIn(["hr:view", "hr:config"]);
    const on = { core: true, pay: true };
    const settings = { version: 2, components: [{ id: "basic", label: "Basic pay", basic: true }], currency: "INR", minBasicPercent: 50, staffIds: [], managersSeePay: false, employeesSeePay: true, includeInPayrollExport: false, staff: [], encryptionKeysConfigured: true, approvers: 2 };
    serve({ "/hr/status": { entitled: on, enabled: on }, "/hr/pay/settings": settings });
    put.mockResolvedValue({ data: settings });
    mount(createElement(HrPaySettings, { readOnly: false }), "/s", "/s");
    await flush();
    await setValue(field("Least share of basic pay"), "45");
    await click("Save");
    expect(put.mock.calls[0]).toMatchObject(["/hr/pay/settings", { minBasicPercent: 45, minBasicPercentSeen: 50 }]);
  });
});

describe("the way to a report's pay record", () => {
  const status = { entitled: { core: true, pay: true }, enabled: { core: true, pay: true } };
  it("is there only when the server says that managers read their team's pay", async () => {
    signIn([]);
    for (const [team, links] of [[false, 0], [true, 1]] as const) {
      serve({ "/hr/status": status, "/hr/pay/access": { people: false, team, own: false, configure: false } });
      mount(createElement(ReportPayLink, { userId: "u2", name: "Asha Sample" }), "/a", "/a");
      await flush();
      expect(document.querySelectorAll('a[href="/app/people/pay/u2"][aria-label="Pay record of Asha Sample"]')).toHaveLength(links);
      act(() => root?.unmount());
    }
  });
});

describe("my pay", () => {
  it("says who to ask when the company keeps it closed", async () => {
    serve({ "/hr/pay/me": { shown: false, records: [] } });
    mount(createElement(MyPayPage), "/app/my-pay", "/app/my-pay");
    await flush();
    expect(text()).toContain("Pay records are not shown here");
  });
});

describe("approving a pay change", () => {
  it("shows Hidden, and Show values only as the server says", async () => {
    const request = { id: "q1", kind: "PAY_RECORD", field: "-", fieldLabel: "Pay", scope: "person", subject: person, maker: person, createdAt: "2026-12-20T10:00:00Z", expiresAt: "2027-01-20T10:00:00Z", status: "PENDING", flag: null, beforeMasked: "1000", afterMasked: "2000", payloadHash: "h", decidedAt: null, checker: null, decisionNote: null, reason: null, viaFallback: false, canDecide: true, canCancel: false, canReveal: true, blockedReason: null };
    const none = async () => undefined;
    mount(createElement("ul", null, createElement(HrApprovalCard, { request: request as never, held: ["hr:approve"], busy: false, onApprove: none, onReject: none, onCancel: none, onRevealError: () => undefined })), "/a", "/a");
    await flush();
    expect(text()).toContain("Hidden");
    expect(text()).not.toContain("2000 ");
    expect(button("Show values")).toBeTruthy();
    await click("Approve");
    expect(text()).toContain("The new pay counts from its first day.");
    expect(text()).not.toContain("the person is told");
    expect(text()).not.toContain("not stored encrypted");
  });

  it("says what to do when the review changed while it waited", async () => {
    const request = { id: "q2", kind: "PAY_ROUND", field: "round1", fieldLabel: "Pay review", scope: "workspace", subject: { id: "workspace", name: "Whole workspace", avatarUrl: null }, maker: person, createdAt: "2026-12-20T10:00:00Z", expiresAt: "2027-01-20T10:00:00Z", status: "PENDING", flag: null, beforeMasked: "x", afterMasked: "y", payloadHash: "h", decidedAt: null, checker: null, decisionNote: null, reason: null, viaFallback: false, canDecide: true, canCancel: false, canReveal: false, blockedReason: null };
    const none = async () => undefined;
    const stale = async () => { throw refuse(409, "HR_PAY_CHANGED", "Somebody else changed this."); };
    mount(createElement("ul", null, createElement(HrApprovalCard, { request: request as never, held: ["hr:approve"], busy: false, onApprove: stale, onReject: none, onCancel: none, onRevealError: () => undefined })), "/a", "/a");
    await flush();
    await click("Approve");
    const confirm = [...document.querySelectorAll("[role=alertdialog] button, [role=dialog] button")].find((b) => b.textContent === "Approve") as HTMLElement;
    await act(async () => { confirm.click(); });
    await flush();
    expect(text()).toContain("Asha Sample withdraws it, refreshes the line and sends it again.");
  });
});

describe("a manager reading a record", () => {
  it("goes back to the team, not to the list that only HR may open", async () => {
    const status = { entitled: { core: true, pay: true }, enabled: { core: true, pay: true } };
    signIn([]);
    for (const [people, team, list] of [[false, 1, 0], [true, 0, 1]] as const) {
      serve({ "/hr/status": status, "/hr/pay/access": { people, team: true, own: false, configure: false }, "/hr/pay/people/u2": view({}) });
      mount(createElement(PeoplePayPersonPage), "/app/people/pay/:userId", "/app/people/pay/u2");
      await flush();
      expect(document.querySelectorAll('a[href="/app/team"]')).toHaveLength(team);
      expect(document.querySelectorAll('nav[aria-label="Breadcrumb"] a[href="/app/people/pay"]')).toHaveLength(list);
      act(() => root?.unmount());
    }
  });

  it("has no column of names, instead of saying Not known", async () => {
    serve({ "/hr/pay/people/u2": view({ records: [{ ...record, preparedBy: null, approvedBy: null }], can: { propose: false } }) });
    mount(createElement(PeoplePayPersonPage), "/app/people/pay/:userId", "/app/people/pay/u2");
    await flush();
    expect(text()).toContain("History");
    expect(text()).not.toContain("Prepared and approved");
    expect(text()).not.toContain("Not known");
  });
});
