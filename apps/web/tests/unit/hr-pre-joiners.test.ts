// @vitest-environment jsdom
/** Phase 4b Task 8: People > Onboarding, the joiner dialog, the pure helpers and the route wiring. Invented data only. */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, createElement, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HrPreJoinerSummary, HrSeatHeadroomView } from "@timesheet/shared";
import { HrPreJoinerDialog } from "../../src/components/people/HrPreJoinerDialog";
import { joinLabel, preJoinerServerMessage, seatBannerText } from "../../src/lib/hr-pre-joiners";
import { PeopleOnboardingPage } from "../../src/pages/PeopleOnboarding";
import { useAuthStore } from "../../src/store/auth";

const get = vi.fn();
const post = vi.fn();
const patch = vi.fn();
vi.mock("../../src/services/api", () => ({ api: { get: (...a: unknown[]) => get(...a), post: (...a: unknown[]) => post(...a), patch: (...a: unknown[]) => patch(...a) }, fileUrl: () => null }));
const src = (p: string) => readFileSync(resolve(__dirname, "../../src", p), "utf8");

const ID = { pj: "pj-id-4c21", mgr: "mgr-id-88aa" };
const summary = (over: Partial<HrPreJoinerSummary> = {}): HrPreJoinerSummary => ({
  id: ID.pj, name: "Asha Test", status: "ACCEPTED", plannedJoinDate: "2027-01-19", joinState: "upcoming", daysToJoin: 12, designation: "Analyst", department: "Finance",
  employmentType: "FULL_TIME", manager: { id: ID.mgr, name: "Ravi Test", avatarUrl: null }, site: null,
  checklist: { runId: "run-id-1", progress: { done: 4, total: 11, overdue: 0 } }, documentsToCheck: 2, userId: null, ...over
});

let root: Root | undefined;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  useAuthStore.setState({ user: { id: "me1", permissions: ["hr:view", "hr:manage"] } as never });
  get.mockReset(); post.mockReset(); patch.mockReset();
});
afterEach(() => {
  vi.useRealTimers();
  if (root) act(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = "";
});
function mount(node: ReactElement, at = "/") {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(createElement(QueryClientProvider, { client: qc }, createElement(MemoryRouter, { initialEntries: [at] }, node))));
  return qc;
}
const flush = async () => {
  for (let i = 0; i < 6; i++) await act(async () => { await new Promise((r) => setTimeout(r, 5)); });
};
const status = (onboarding = true) => ({ entitled: { core: true, onboarding: true }, enabled: { core: true, onboarding }, documentStorageMb: 0, hasChangeRequests: false });
const seats = (over: Partial<HrSeatHeadroomView> = {}): HrSeatHeadroomView => ({ limit: 10, used: 8, free: 2, acceptedWaiting: 0, ...over });
const serve = (opts: { onboarding?: boolean; items?: HrPreJoinerSummary[]; seats?: HrSeatHeadroomView } = {}) =>
  get.mockImplementation(async (url: string, cfg?: { params?: { status?: string } }) => {
    if (url.endsWith("/hr/status")) return { data: status(opts.onboarding ?? true) };
    if (url.endsWith("/hr/pre-joiners/seats")) return { data: opts.seats ?? seats() };
    if (url.endsWith("/hr/pre-joiners")) return { data: { items: cfg?.params?.status === "upcoming" ? (opts.items ?? [summary()]) : [], nextCursor: null } };
    if (url.endsWith("/hr/policies/scope-options")) return { data: { sites: [{ id: "site-1", name: "Head office" }] } };
    throw new Error(`unexpected ${url}`);
  });
const button = (label: string) => [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === label);
const click = async (label: string) => { await act(async () => { button(label)!.dispatchEvent(new MouseEvent("click", { bubbles: true })); }); await flush(); };
const text = () => document.body.textContent ?? "";
const typeInto = async (labelText: string, value: string) => {
  const label = [...document.querySelectorAll("label")].find((l) => l.textContent?.trim().startsWith(labelText))!;
  const input = document.getElementById(label.getAttribute("for")!) as HTMLInputElement;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
};

describe("pre-joiner helpers", () => {
  it("joinLabel covers upcoming, today, past and joined in UTC, and never reads the browser clock", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2040-06-01T12:00:00Z"));
    expect(joinLabel(summary())).toEqual({ text: "Joins 19 Jan 2027 (in 12 days)", tone: "neutral" });
    expect(joinLabel(summary({ joinState: "today", daysToJoin: 0 }))).toEqual({ text: "Joins today", tone: "warning" });
    expect(joinLabel(summary({ joinState: "past", daysToJoin: -3 }))).toEqual({ text: "Was due to join 3 days ago", tone: "danger" });
    expect(joinLabel(summary({ status: "JOINED", joinState: "past", daysToJoin: -3 }))).toEqual({ text: "Joined", tone: "success" });
    vi.setSystemTime(new Date("1999-01-01T00:00:00Z"));
    expect(joinLabel(summary()).text).toBe("Joins 19 Jan 2027 (in 12 days)");
  });

  it("seatBannerText is null with nobody waiting, says how many are waiting and free, and warns when waiting exceeds free", () => {
    expect(seatBannerText(seats())).toBeNull();
    expect(seatBannerText(seats({ acceptedWaiting: 2, free: 3 }))).toBe("2 accepted joiners are waiting, and 3 seats are free.");
    expect(seatBannerText(seats({ acceptedWaiting: 4, free: 1 }))).toBe("4 accepted joiners are waiting, and 1 seat is free. Some of them can't be converted until seats are freed.");
  });

  it("preJoinerServerMessage uses the server message for HR_PRE_JOINER_* codes, else a fixed fallback", () => {
    const err = (code: string, message?: string, status = 409) => ({ response: { status, data: { code, message } } });
    expect(preJoinerServerMessage(err("HR_PRE_JOINER_DUPLICATE", "Someone with this personal email is already in Onboarding."))).toBe("Someone with this personal email is already in Onboarding.");
    expect(preJoinerServerMessage(err("HR_PRE_JOINER_NO_SEAT"))).toMatch(/no free seat/);
    expect(preJoinerServerMessage(err("HR_CODE_IN_USE_RANGE", "The next employee codes are all in use."))).toBe("The next employee codes are all in use.");
    expect(preJoinerServerMessage(new Error("boom"))).toBe("Something went wrong. Try again.");
    // Conversion's checklist codes get their own fixed text, not the generic fallback (final review NIT 2).
    expect(preJoinerServerMessage(err("HR_CHECKLIST_RUN_EXISTS"), "fallback")).toBe("This person already has an open joining checklist.");
    expect(preJoinerServerMessage(err("HR_CHECKLIST_TEMPLATE_ARCHIVED"), "fallback")).toBe("This template is archived. Restore it or choose another.");
    expect(preJoinerServerMessage(err("HR_CHECKLIST_TEMPLATE_NOT_FOUND", undefined, 404), "fallback")).toBe("This checklist template is no longer available.");
  });
});

describe("People > Onboarding", () => {
  it("the list renders Upcoming by default and ?view=withdrawn opens Withdrawn; rows never show a personal email or phone (Review Focus 4)", async () => {
    serve({ items: [summary({ ...({ personalEmail: "asha.personal@example.com", phone: "+91 90000 00000" } as object) })] });
    mount(createElement(PeopleOnboardingPage));
    await flush();
    expect(text()).toContain("Asha Test");
    expect(text()).toContain("Joins 19 Jan 2027 (in 12 days)");
    expect(text()).toContain("4 of 11 done");
    expect(text()).toContain("2 documents to check");
    expect(text()).toContain("Ravi Test");
    expect(text()).not.toContain("asha.personal@example.com");
    expect(text()).not.toContain("90000");
    expect(document.querySelector("a")?.getAttribute("href")).toBe(`/app/people/onboarding/${ID.pj}`);
    act(() => root?.unmount());
    document.body.innerHTML = "";
    serve({ items: [] });
    mount(createElement(PeopleOnboardingPage), "/?view=withdrawn");
    await flush();
    expect(text()).toContain("No withdrawn offers.");
    expect(get.mock.calls.some((c) => (c[1] as { params?: { status?: string } } | undefined)?.params?.status === "withdrawn")).toBe(true);
  });

  it("shows the seat banner above the tabs when joiners are waiting, and the empty state otherwise", async () => {
    serve({ items: [], seats: seats({ acceptedWaiting: 1, free: 0 }) });
    mount(createElement(PeopleOnboardingPage));
    await flush();
    expect(text()).toContain("1 accepted joiner is waiting, and 0 seats are free. Some of them can't be converted until seats are freed.");
    expect(text()).toContain("Nobody is waiting to join.");
  });

  it("Add joiner is hidden without hr:manage and with onboarding off", async () => {
    serve();
    mount(createElement(PeopleOnboardingPage));
    await flush();
    expect(button("Add joiner")).toBeDefined();
    act(() => root?.unmount());
    document.body.innerHTML = "";
    useAuthStore.setState({ user: { id: "me1", permissions: ["hr:view"] } as never });
    serve();
    mount(createElement(PeopleOnboardingPage));
    await flush();
    expect(button("Add joiner")).toBeUndefined();
    act(() => root?.unmount());
    document.body.innerHTML = "";
    useAuthStore.setState({ user: { id: "me1", permissions: ["hr:view", "hr:manage"] } as never });
    serve({ onboarding: false });
    mount(createElement(PeopleOnboardingPage));
    await flush();
    expect(button("Add joiner")).toBeUndefined();
    expect(text()).toContain("Onboarding is switched off, so joiners are read-only.");
  });
});

describe("HrPreJoinerDialog", () => {
  const open = async () => {
    serve();
    mount(createElement(HrPreJoinerDialog, { open: true, preJoiner: null, onClose: () => {} }));
    await flush();
  };

  it("checks the name, the phone pattern and a real date with the shared messages, and shows HR_PRE_JOINER_DUPLICATE's server message", async () => {
    await open();
    await click("Save");
    expect(text()).toContain("Enter a name of 2 to 120 characters.");
    await typeInto("Name", "Asha Test");
    await typeInto("Planned join date", "2027-01-19");
    await typeInto("Phone", "abc");
    await click("Save");
    expect(text()).toContain("Enter a phone number of 6 to 20 digits, spaces or + ( ) -.");
    expect(post).not.toHaveBeenCalled();
    await typeInto("Phone", "");
    post.mockRejectedValue({ response: { status: 409, data: { code: "HR_PRE_JOINER_DUPLICATE", message: "Someone with this personal email is already in Onboarding." } } });
    await typeInto("Personal email", "asha.personal@example.com");
    await click("Save");
    expect(post).toHaveBeenCalledTimes(1);
    expect(post.mock.calls[0][0]).toBe("/hr/pre-joiners");
    expect(text()).toContain("Someone with this personal email is already in Onboarding.");
  });

  it("shows a saved site that is not in the options as Current site, and disables the select when sites fail to load", async () => {
    serve();
    mount(createElement(HrPreJoinerDialog, { open: true, preJoiner: { ...summary(), site: { id: "gone-site", name: "Old" }, personalEmail: null, phone: null } as never, onClose: () => {} }));
    await flush();
    const sel = [...document.querySelectorAll("select")][0] as HTMLSelectElement;
    expect(sel.options[sel.selectedIndex].textContent).toBe("Current site");
    act(() => root?.unmount());
    document.body.innerHTML = "";
    get.mockImplementation(async () => { throw new Error("down"); });
    mount(createElement(HrPreJoinerDialog, { open: true, preJoiner: null, onClose: () => {} }));
    await flush();
    expect(([...document.querySelectorAll("select")][0] as HTMLSelectElement).disabled).toBe(true);
    expect(text()).toContain("Sites could not load");
  });

  it("Save is disabled while sending; a double click sends once", async () => {
    await open();
    await typeInto("Name", "Asha Test");
    await typeInto("Planned join date", "2027-01-19");
    let release: (v: unknown) => void = () => {};
    post.mockReturnValue(new Promise((r) => { release = r; }));
    const save = button("Save")!;
    await act(async () => {
      save.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      save.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(post).toHaveBeenCalledTimes(1);
    expect((button("Saving...") as HTMLButtonElement).disabled).toBe(true);
    await act(async () => { release({ data: { ...summary(), personalEmail: null, phone: null } }); });
  });
});

describe("wiring", () => {
  it("App.tsx serves people/onboarding and people/onboarding/:preJoinerId behind HR_VIEW, not behind RequireHrms, before people/:userId", () => {
    const app = src("App.tsx");
    const list = app.indexOf('path: "people/onboarding"');
    const detail = app.indexOf('path: "people/onboarding/:preJoinerId"');
    const person = app.indexOf('path: "people/:userId"');
    expect(list).toBeGreaterThan(-1);
    expect(detail).toBeGreaterThan(list);
    expect(person).toBeGreaterThan(detail);
    for (const at of [list, detail]) {
      const line = app.slice(at, app.indexOf("\n", at));
      expect(line).toContain("permissions.HR_VIEW");
      expect(line).not.toContain("RequireHrms");
    }
  });

  it("no visible text contains an id", async () => {
    serve();
    mount(createElement(PeopleOnboardingPage));
    await flush();
    expect(text()).not.toContain(ID.pj);
    expect(text()).not.toContain(ID.mgr);
    act(() => root?.unmount());
    document.body.innerHTML = "";
    serve();
    mount(createElement(HrPreJoinerDialog, { open: true, preJoiner: null, onClose: () => {} }));
    await flush();
    expect(text()).not.toMatch(/site-1/);
  });
});

describe("preJoinerServerMessage rate limit", () => {
  it("explains a 429 with the rate-limit code and no message", () => {
    const err = { response: { status: 429, data: { code: "HR_PRE_JOINER_RATE_LIMITED" } } };
    expect(preJoinerServerMessage(err, "fallback")).toBe("Too many changes in a minute. Wait a moment, then try again.");
    expect(preJoinerServerMessage({ response: { status: 429, data: {} } }, "fallback")).toMatch(/Too many/);
  });
});
