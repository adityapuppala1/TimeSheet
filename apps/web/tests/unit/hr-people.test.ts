/** Task 8: the People directory, the person page, and their wiring. Behavioural where there is logic. */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter, Route, Routes, useNavigate } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { HrProfileView } from "@timesheet/shared";
import { HR_CHANGE_FLAG_LABELS, hrChangeFlags } from "@timesheet/shared";
import { HrApprovalCard } from "../../src/components/people/HrApprovalCard";
import { HrDirectory, effectiveSearch } from "../../src/components/people/HrDirectory";
import { isSelf } from "../../src/lib/hr-profile";
import { PeoplePersonPage } from "../../src/pages/PeoplePerson";
import { useAuthStore } from "../../src/store/auth";

const get = vi.fn();
const post = vi.fn();
vi.mock("../../src/services/api", () => ({ api: { get: (...a: unknown[]) => get(...a), post: (...a: unknown[]) => post(...a), patch: vi.fn() }, fileUrl: () => null }));

const src = (rel: string) => readFileSync(resolve(__dirname, "../../src", rel), "utf8");
let root: Root | undefined;
afterEach(() => {
  if (root) act(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = "";
  get.mockReset();
  post.mockReset();
  vi.useRealTimers();
});
const flush = async () => {
  for (let i = 0; i < 3; i++) await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
};

function mount(node: ReturnType<typeof createElement>, path = "/") {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  const host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  act(() => root!.render(createElement(QueryClientProvider, { client: qc }, createElement(MemoryRouter, { initialEntries: [path] }, node))));
}

const entry = (n: number) => ({ id: `u${n}`, name: `Person ${n}`, avatarUrl: null, workEmail: `p${n}@example.test`, employeeCode: `E${n}`, designation: "Analyst", department: "Ops", status: "ACTIVE" });

describe("directory", () => {
  it("ignores searches under 2 characters", () => {
    expect(effectiveSearch(" a ")).toBe("");
    expect(effectiveSearch(" as ")).toBe("as");
  });

  it("lists people, loads more by cursor, and shows the empty text", async () => {
    get.mockResolvedValueOnce({ data: { items: [entry(1)], nextCursor: "c1" } }).mockResolvedValueOnce({ data: { items: [entry(2)], nextCursor: null } });
    mount(createElement(HrDirectory));
    await flush();
    expect(document.querySelector("a[href='/app/people/u1']")).toBeTruthy();
    const more = [...document.querySelectorAll("button")].find((b) => b.textContent === "Load more")!;
    await act(async () => more.click());
    await flush();
    expect(get.mock.calls[1][1].params.cursor).toBe("c1");
    expect(document.querySelector("a[href='/app/people/u2']")).toBeTruthy();
    expect([...document.querySelectorAll("button")].some((b) => b.textContent === "Load more")).toBe(false);
  });

  it("says 'No people yet.' for an empty workspace and shows an error with a retry", async () => {
    get.mockResolvedValueOnce({ data: { items: [], nextCursor: null } });
    mount(createElement(HrDirectory));
    await flush();
    expect(document.body.textContent).toContain("No people yet.");
    act(() => root?.unmount());
    document.body.innerHTML = "";
    get.mockRejectedValueOnce(new Error("boom"));
    mount(createElement(HrDirectory));
    await flush();
    expect(document.querySelector("[role=alert]")?.textContent).toContain("could not be loaded");
  });

  it("the include-deactivated toggle refetches with includeInactive", async () => {
    get.mockResolvedValue({ data: { items: [entry(1)], nextCursor: null } });
    mount(createElement(HrDirectory));
    await flush();
    await act(async () => (document.querySelector("button[role=checkbox]") as HTMLButtonElement).click());
    await flush();
    expect(get.mock.calls.at(-1)?.[1].params.includeInactive).toBe(true);
  });

  it("debounces typing: one call for 'ab' after 300ms, and rapid typing sends only the last value", async () => {
    vi.useFakeTimers();
    get.mockResolvedValue({ data: { items: [], nextCursor: null } });
    mount(createElement(HrDirectory));
    const input = document.querySelector("input[type=search]") as HTMLInputElement;
    const type = (v: string) => act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, v);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    get.mockClear();
    type("a"); type("ab");
    await act(async () => { await vi.advanceTimersByTimeAsync(299); });
    expect(get).not.toHaveBeenCalled();
    await act(async () => { await vi.advanceTimersByTimeAsync(10); });
    expect(get).toHaveBeenCalledTimes(1);
    expect(get.mock.calls[0][1].params.search).toBe("ab");
    get.mockClear();
    type("abc"); type("abcd"); type("abcde");
    await act(async () => { await vi.advanceTimersByTimeAsync(400); });
    expect(get).toHaveBeenCalledTimes(1);
    expect(get.mock.calls[0][1].params.search).toBe("abcde");
  });

  it("a cursor from one search or toggle is not carried into the next", async () => {
    get.mockResolvedValue({ data: { items: [entry(1)], nextCursor: "c1" } });
    mount(createElement(HrDirectory));
    await flush();
    const more = [...document.querySelectorAll("button")].find((b) => b.textContent === "Load more")!;
    await act(async () => more.click());
    await flush();
    expect(get.mock.calls[1][1].params.cursor).toBe("c1");
    get.mockClear();
    await act(async () => (document.querySelector("button[role=checkbox]") as HTMLButtonElement).click());
    await flush();
    expect(get).toHaveBeenCalled();
    expect(get.mock.calls[0][1].params.cursor).toBeUndefined();
    expect(get.mock.calls[0][1].params.includeInactive).toBe(true);
  });

  it("shows people as profile cards by default, and a labelled table on request", async () => {
    window.localStorage.removeItem("hr-directory-view");
    get.mockResolvedValue({ data: { items: [entry(1)], nextCursor: null } });
    mount(createElement(HrDirectory));
    await flush();
    expect(document.querySelector("input[type=search]")).toBeTruthy();
    expect(document.body.textContent).toContain("Include deactivated people");
    const card = document.querySelector("ul[aria-label='People'] .profile-card");
    expect(card?.querySelector("h3 a[href='/app/people/u1']")?.textContent).toBe("Person 1");
    for (const fact of ["Analyst", "Ops", "Active", "E1", "p1@example.test"]) expect(card?.textContent).toContain(fact);
    expect(document.querySelector("table")).toBeNull();
    const toggle = [...document.querySelectorAll("button")].find((b) => b.textContent === "Table")!;
    await act(async () => toggle.click());
    expect(document.querySelector("table[aria-label='People directory']")).toBeTruthy();
    expect(window.localStorage.getItem("hr-directory-view")).toBe("table");
    window.localStorage.removeItem("hr-directory-view");
  });
});

describe("person page", () => {
  const view = (can: Partial<HrProfileView["can"]>): HrProfileView =>
    ({
      userId: "u1", name: "Asha Test", workEmail: "asha@example.test", employeeCode: "E1", designation: null, department: null, joinDate: null,
      phoneNumber: null, personalEmail: null, currentAddress: null, permanentAddress: null, emergencyContacts: [], bloodGroup: null, maritalStatus: null, nationality: null,
      noticePeriodDays: null,
      sensitive: Object.fromEntries(["legalName", "dateOfBirth", "pan", "aadhaarLast4", "uan", "bank"].map((k) => [k, { masked: "****1234", pending: false }])),
      can: { edit: true, editNoticePeriod: true, requestChange: true, reveal: true, ...can },
      moduleEnabled: true, updatedAt: null
    }) as unknown as HrProfileView;
  const page = () => createElement(Routes, null, createElement(Route, { path: "/app/people/:userId", element: createElement(PeoplePersonPage) }));
  const respond = (v: HrProfileView) => get.mockImplementation(async (url: string) => ({ data: url.endsWith("/profile") ? v : [] }));

  it("renders the name, email and code, in hr mode, and hides Show when can.reveal is false (Review Focus 4)", async () => {
    respond(view({ reveal: false }));
    mount(page(), "/app/people/u1");
    await flush();
    expect(document.body.textContent).toContain("Asha Test");
    expect(document.body.textContent).toContain("asha@example.test");
    expect(document.body.textContent).not.toContain("Change it on My profile");
    expect([...document.querySelectorAll("button")].some((b) => /^Show/.test(b.textContent ?? ""))).toBe(false);
  });

  it("sends the signed-in person's own row (any id case) to My HR profile, without loading it through /people", async () => {
    expect(isSelf("U1", "u1")).toBe(true);
    expect(isSelf("u2", "u1")).toBe(false);
    expect(isSelf("u1", undefined)).toBe(false);
    respond(view({ reveal: true }));
    useAuthStore.setState({ user: { id: "u1" } as never });
    try {
      const routes = createElement(
        Routes,
        null,
        createElement(Route, { path: "/app/people/:userId", element: createElement(PeoplePersonPage) }),
        createElement(Route, { path: "/app/profile/hr", element: createElement("p", null, "my-hr-profile") })
      );
      mount(routes, "/app/people/U1");
      await flush();
      expect(document.body.textContent).toContain("my-hr-profile");
      expect(get.mock.calls.some(([url]) => String(url).includes("/hr/people/"))).toBe(false);
    } finally {
      useAuthStore.setState({ user: undefined });
    }
  });

  it("shows a plain message and a way back for a missing person", async () => {
    get.mockRejectedValue({ response: { status: 404, data: { code: "HR_PERSON_NOT_FOUND" } } });
    mount(page(), "/app/people/nope");
    await flush();
    expect(document.body.textContent).toContain("This person isn't in the HR directory.");
    expect(document.querySelector("a[href='/app/people']")).toBeTruthy();
  });

  it("App.tsx serves people/:userId behind HR_VIEW without RequireHrms", () => {
    const line = src("App.tsx").split("\n").find((l) => l.includes('path: "people/:userId"'));
    expect(line).toMatch(/RequirePermission permission=\{permissions\.HR_VIEW\}/);
    expect(line).not.toMatch(/RequireHrms/);
  });

  it("navigating from person A to B never shows A's revealed value and resets the form to B's values", async () => {
    const secret = "SECRET-A-999";
    const viewFor = (id: string): HrProfileView => ({ ...view({}), userId: id, name: `Name ${id}`, personalEmail: `${id}@home.test` });
    get.mockImplementation(async (url: string) => ({ data: !url.endsWith("/profile") ? [] : url.includes("/u1/") ? viewFor("u1") : viewFor("u2") }));
    post.mockResolvedValue({ data: { value: secret } });
    let go = (_to: string): void => undefined;
    const Nav = () => { const n = useNavigate(); go = (to) => n(to); return null; };
    mount(createElement("div", null, createElement(Nav), page()), "/app/people/u1");
    await flush();
    // Warm u2's cache so the swap has no loading gap that would unmount the children anyway.
    await act(async () => { go("/app/people/u2"); });
    await flush();
    await act(async () => { go("/app/people/u1"); });
    await flush();
    const input = () => document.querySelector("input[type=email]") as HTMLInputElement;
    expect(input().value).toBe("u1@home.test");
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input(), "unsaved-A@x.test");
      input().dispatchEvent(new Event("input", { bubbles: true }));
    });
    const show = [...document.querySelectorAll("button")].find((b) => /^Show/.test(b.getAttribute("aria-label") ?? ""))!;
    await act(async () => show.click());
    await flush();
    expect(document.body.textContent).toContain(secret);
    await act(async () => { go("/app/people/u2"); });
    // Flushed by act, so effects have run; the keyed remount must also have dropped A's form state.
    expect(document.body.textContent).not.toContain(secret);
    await flush();
    expect(document.body.textContent).not.toContain(secret);
    expect(input().value).toBe("u2@home.test");
  });

  it("every change flag has a visible label on the approval card for hr:approve", () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    for (const flag of hrChangeFlags) {
      const host = document.createElement("div");
      document.body.appendChild(host);
      const r = createRoot(host);
      const req = { id: "r1", kind: "FIELD_CHANGE", status: "PENDING", field: "bankAccount", fieldLabel: "Bank account", subject: { id: "u1", name: "Ana", avatarUrl: null }, maker: { id: "u2", name: "Mo", avatarUrl: null }, checker: null, reason: "x", decisionNote: null, beforeMasked: "****1", afterMasked: "****2", payloadHash: "h".repeat(64), viaFallback: false, flag, createdAt: "2026-12-01T10:00:00Z", decidedAt: null, expiresAt: "2026-12-30T10:00:00Z", canDecide: true, blockedReason: null, canCancel: false, canReveal: false } as never;
      act(() => r.render(createElement(MemoryRouter, null, createElement(QueryClientProvider, { client: new QueryClient() }, createElement("ul", null, createElement(HrApprovalCard, { request: req, held: ["hr:approve"], busy: false, onApprove: async () => undefined, onReject: async () => undefined, onCancel: async () => undefined, onRevealError: () => undefined }))))));
      expect(host.textContent).toContain(HR_CHANGE_FLAG_LABELS[flag]);
      act(() => r.unmount());
    }
  });
});
