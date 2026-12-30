// @vitest-environment jsdom
/** My benefits and the desk. Invented people only. */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, createElement, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { RouterProvider, createMemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MyBenefitsPage } from "../../src/pages/MyBenefits";
import { PeopleBenefitsPage } from "../../src/pages/PeopleBenefits";
import { useAuthStore } from "../../src/store/auth";

const calls = { get: vi.fn(), post: vi.fn(), put: vi.fn(), del: vi.fn() };
vi.mock("../../src/services/api", async (original) => ({
  ...(await original<typeof import("../../src/services/api")>()),
  api: { get: (...a: unknown[]) => calls.get(...a), post: (...a: unknown[]) => calls.post(...a), put: (...a: unknown[]) => calls.put(...a), delete: (...a: unknown[]) => calls.del(...a), defaults: { baseURL: "/api" } },
  fileUrl: () => null
}));

let root: Root | undefined;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal("Request", class { url: string; signal: AbortSignal; method = "GET"; constructor(url: string, init?: { signal?: AbortSignal }) { this.url = url; this.signal = init?.signal as AbortSignal; } });
  for (const fn of Object.values(calls)) fn.mockReset();
  useAuthStore.setState({ user: { id: "me1", name: "Meera Test", role: "HR", permissions: ["hr:benefits"] } as never, hydrated: true } as never);
});
afterEach(() => {
  if (root) act(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = "";
});

let router: ReturnType<typeof createMemoryRouter>;
function mount(node: ReactElement, at: string) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  router = createMemoryRouter([{ path: at.split("?")[0], element: node }], { initialEntries: [at] });
  const host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(createElement(QueryClientProvider, { client: qc }, createElement(RouterProvider, { router }))));
}
const flush = async () => {
  for (let i = 0; i < 6; i++) await act(async () => { await new Promise((r) => setTimeout(r, 5)); });
};
const text = () => document.body.textContent ?? "";
const button = (label: string) => [...document.querySelectorAll("button")].filter((b) => b.textContent?.trim() === label).at(-1);
const press = async (label: string) => {
  const found = button(label);
  expect(found, label).toBeDefined();
  act(() => found!.click());
  await flush();
};
const click = async (el: Element | null | undefined) => {
  expect(el).toBeTruthy();
  act(() => (el as HTMLElement).click());
  await flush();
};
const radio = (label: string) => [...document.querySelectorAll("label")].find((l) => l.textContent?.startsWith(label))?.querySelector("input, button");
function type(label: string, value: string) {
  const el = document.getElementById([...document.querySelectorAll("label")].filter((l) => l.textContent?.startsWith(label)).at(-1)?.htmlFor ?? "")!;
  const proto = el.tagName === "SELECT" ? HTMLSelectElement : HTMLInputElement;
  Object.getOwnPropertyDescriptor(proto.prototype, "value")!.set!.call(el, value);
  act(() => { el.dispatchEvent(new Event(el.tagName === "SELECT" ? "change" : "input", { bubbles: true })); });
}
const serve = (routes: Record<string, unknown>) =>
  calls.get.mockImplementation(async (url: string) => {
    for (const [end, data] of Object.entries(routes)) if (url.endsWith(end)) return { data };
    throw new Error(`unexpected ${url}`);
  });

const plan = { id: "h1", kind: "HEALTH", slot: "HEALTH", name: "Care Plus", insurer: "Test Insurer", policyNumber: "P-1", summary: "", claimHelp: "Call first.", claimLink: "", claimPhone: "", levels: ["SELF"], relations: [], maxCovered: 0, needsNominees: true, files: [] };
const cost = { id: "cost1", level: "SELF", currency: "INR", employee: "500.00", employer: "1500.00", allowance: "0.00" };
const occasion = { occasion: { kind: "YEARLY", windowId: "w1" }, title: "Yearly 2027", closesOn: "2027-01-20", offers: [{ planId: "h1", startsOn: "2027-02-01", costs: [cost] }], declineFrom: "2027-02-01", later: [] };
const mine = { today: "2027-01-10", occasions: [occasion], plans: [plan], choices: [], family: [], event: null };

describe("my benefits", () => {
  it("walks to a summary that names both shares, and sends the cost shown only then", async () => {
    serve({ "/mine": mine });
    calls.post.mockResolvedValue({ data: mine });
    mount(createElement(MyBenefitsPage), "/app/benefits");
    await flush();
    await press("Choose");
    await press("Next");
    expect(text()).toContain("Choose a plan, or decline one.");
    await click(radio("Care Plus"));
    await press("Next");
    expect(text()).toContain("Who receives the money.");
    await press("Add nominee");
    type("Name", "Anu Test");
    type("Birth date", "2015-03-01");
    type("Share", "60");
    expect(text()).toContain("60% of 100%: 40% left to give.");
    await press("Next");
    expect(text()).toContain("Name a guardian for a nominee under 18.");
    type("Guardian", "Ravi Test");
    type("Share", "100");
    expect(text()).toContain("The shares add up to 100%.");
    await press("Next");
    expect(text()).toContain("You pay, a month");
    expect(text()).toContain("Company pays, a month");
    expect(text()).not.toMatch(/tax/i);
    expect(calls.post).not.toHaveBeenCalled();
    await press("Send to HR");
    expect(calls.post.mock.calls[0]).toEqual(["/hr/benefits/mine/choices", { choice: "ENROL", occasion: occasion.occasion, planId: "h1", level: "SELF", costId: "cost1", memberIds: [], nominees: [{ name: "Anu Test", relation: "PARTNER", bornOn: "2015-03-01", share: "100", guardian: "Ravi Test" }], replaces: null }]);
    // Nothing of the family is in the address or kept in the browser.
    expect(router.state.location.search + JSON.stringify({ ...localStorage, ...sessionStorage })).not.toContain("Test");
  });

  it("says before sending what a no cancels and from when there is no cover", async () => {
    const later = [{ id: "l1", slot: "HEALTH", choice: "ENROL", plan: "Old Plan", startsOn: "2027-04-01" }];
    serve({ "/mine": { ...mine, occasions: [{ ...occasion, later }] } });
    mount(createElement(MyBenefitsPage), "/app/benefits");
    await flush();
    await press("Choose");
    await click(radio("No, I don't want"));
    await press("Next");
    expect(text()).toContain("This cancels a later choice.");
    expect(text()).toContain("Old Plan");
    expect(text()).toContain("you have no cover of this kind");
    expect(calls.post).not.toHaveBeenCalled();
  });

  it("does not send again by itself when the cost has moved", async () => {
    serve({ "/mine": { ...mine, plans: [{ ...plan, needsNominees: false }] } });
    calls.post.mockRejectedValue({ response: { status: 409, data: { code: "HR_BENEFIT_COST_CHANGED", message: "The cost of this plan has changed." } } });
    mount(createElement(MyBenefitsPage), "/app/benefits");
    await flush();
    await press("Choose");
    await click(radio("Care Plus"));
    await press("Next");
    await press("Send to HR");
    expect(text()).toContain("The cost of this plan has changed.");
    await press("Load the latest");
    expect(calls.post).toHaveBeenCalledTimes(1);
  });

  it("shows what waits in words and lets it be taken back after asking", async () => {
    const waiting = { id: "e1", version: 2, choice: "ENROL", slot: "HEALTH", status: "SUBMITTED", planId: "h1", plan: "Care Plus", kind: "HEALTH", level: "SELF", occasion: "YEARLY", startsOn: "2027-02-01", endsOn: null, sentAt: "2027-01-09T10:00:00.000Z", amounts: cost, covered: [], nominees: [], memberNumber: null, card: null, rejectReason: null };
    serve({ "/mine": { ...mine, occasions: [], choices: [waiting] } });
    calls.post.mockResolvedValue({ data: mine });
    mount(createElement(MyBenefitsPage), "/app/benefits");
    await flush();
    expect(text()).toContain("Waiting for approval");
    await press("Take back");
    expect(calls.post).not.toHaveBeenCalled();
    await press("Take back");
    expect(calls.post.mock.calls).toEqual([["/hr/benefits/mine/choices/e1/withdraw", { version: 2 }]]);
  });
});

describe("the desk", () => {
  const plans = { plans: [], options: { departments: [], sites: [], grades: [] }, currency: "INR" };
  const nobody = { rows: [], total: 0 };
  const row = { id: "e1", version: 2, choice: "ENROL", slot: "HEALTH", status: "SUBMITTED", planId: "h1", plan: "Care Plus", kind: "HEALTH", level: "SELF", occasion: "YEARLY", startsOn: "2027-02-01", endsOn: null, sentAt: "2027-01-09T10:00:00.000Z", endReason: null, windowCancelled: false, person: { id: "u2", name: "Kiran Test" } };
  const detail = { ...row, amounts: cost, covered: [], nominees: [], memberNumber: null, card: null, rejectReason: null, event: null, problem: null, lockedMonths: [], can: { decide: true, undoEnd: false } };

  it("says that opening is recorded before anything is opened, and refuses with a reason", async () => {
    serve({ "/plans": plans, "/choices": { rows: [row], total: 1, page: 1, waiting: 1 }, "/choices/e1": detail, "/attention": nobody });
    calls.post.mockResolvedValue({ data: { ...detail, status: "REJECTED", can: { decide: false } } });
    mount(createElement(PeopleBenefitsPage), "/app/people/benefits");
    await flush();
    expect(text()).toContain("Each opening is recorded.");
    expect(calls.get.mock.calls.some((c) => String(c[0]).endsWith("/choices/e1"))).toBe(false);
    await press("Open");
    expect(calls.get.mock.calls.filter((c) => String(c[0]).endsWith("/choices/e1"))).toHaveLength(1);
    expect(button("Refuse")!.disabled).toBe(true);
    type("Reason for refusing", "PROOF_MISSING");
    await press("Refuse");
    await press("Refuse");
    expect(calls.post.mock.calls).toEqual([["/hr/benefits/choices/e1/decide", { decision: "REJECT", version: 2, reason: "PROOF_MISSING" }]]);
    // Deciding does not open it a second time.
    expect(calls.get.mock.calls.filter((c) => String(c[0]).endsWith("/choices/e1"))).toHaveLength(1);
  });

  it("shows new family details and locked payroll months, and asks HR to agree", async () => {
    const covered = [{ id: "m1", version: 3, name: "Anu Test", relation: "CHILD", bornOn: "2015-03-01", waiting: { name: "Anu New", relation: "CHILD", bornOn: "2016-03-01" } }];
    const d = { ...detail, covered, lockedMonths: ["2027-01"] };
    serve({ "/plans": plans, "/attention": nobody, "/choices": { rows: [row], total: 1, page: 1, waiting: 1 }, "/choices/e1": d });
    calls.post.mockResolvedValue({ data: { ...d, covered: [{ ...covered[0], waiting: null }] } });
    mount(createElement(PeopleBenefitsPage), "/app/people/benefits");
    await flush();
    await press("Open");
    expect(text()).toContain("January 2027");
    expect(text()).toContain("Anu New");
    await press("Approve the new details");
    expect(calls.post.mock.calls).toEqual([["/hr/benefits/choices/e1/member", { memberId: "m1", memberVersion: 3, decision: "APPROVE" }]]);
  });

  it("lists who needs attention and ends a late leaver's cover only after asking", async () => {
    const list = { rows: [{ person: { id: "u2", name: "Kiran Test" }, reason: "LEFT_EARLIER", lastWorkingDay: "2026-12-01", covers: [{ ...row, status: "APPROVED" }] }], total: 1 };
    serve({ "/plans": plans, "/attention": list, "/choices": { rows: [], total: 0, page: 1, waiting: 0 } });
    calls.post.mockResolvedValue({ data: nobody });
    mount(createElement(PeopleBenefitsPage), "/app/people/benefits");
    await flush();
    expect(text()).toContain("1 person needs attention.");
    await press("See the list");
    await press("Confirm end of cover");
    expect(calls.post).not.toHaveBeenCalled();
    await press("End cover");
    expect(calls.post.mock.calls).toEqual([["/hr/benefits/attention/u2/confirm", { lastWorkingDay: "2026-12-01" }]]);
    expect(text()).toContain("Nobody needs attention");
  });

  it("previews the insurer file only when asked", async () => {
    serve({ "/plans": { ...plans, plans: [{ id: "h1", version: 1, kind: "HEALTH", name: "Care Plus", insurer: "", archived: false, covered: 1, waiting: 0 }] }, "/attention": nobody, "/insurer": { files: [] }, "/preview": { month: "2027-01", lines: [["Added", "Kiran Test", "Kiran Test", "Employee", "", "Only me", "", "2027-01-01", ""]] } });
    mount(createElement(PeopleBenefitsPage), "/app/people/benefits?tab=insurer");
    await flush();
    expect(text()).toContain("Each is recorded.");
    expect(calls.get.mock.calls.some((c) => String(c[0]).endsWith("/preview"))).toBe(false);
    await press("Preview");
    expect(text()).toContain("1 added, 0 changed, 0 removed.");
  });
});
