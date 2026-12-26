// @vitest-environment jsdom
/** HRMS programme phase 1 pages: Organisation, HR settings sub-pages, the convert dialog's code and My approvals. Invented data only. */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, createElement, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter, Route, Routes, useLocation } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HrPreJoinerConvertDialog } from "../../src/components/people/HrPreJoinerConvertDialog";
import { HrSettingsSections } from "../../src/components/people/HrSettingsSections";
import { MyApprovalsPage } from "../../src/pages/MyApprovals";
import { PeopleOrganisationPage } from "../../src/pages/PeopleOrganisation";
import { useAuthStore } from "../../src/store/auth";

const get = vi.fn();
const post = vi.fn();
const put = vi.fn();
vi.mock("../../src/services/api", async (original) => ({
  ...(await original<typeof import("../../src/services/api")>()),
  api: { get: (...a: unknown[]) => get(...a), post: (...a: unknown[]) => post(...a), put: (...a: unknown[]) => put(...a) },
  fileUrl: () => null
}));

let root: Root | undefined;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  get.mockReset();
  post.mockReset();
  put.mockReset();
});
afterEach(() => {
  if (root) act(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = "";
});
const signIn = (permissions: string[], role = "HR_ADMIN") => useAuthStore.setState({ user: { id: "me1", role, permissions } as never, hydrated: true } as never);
function mount(node: ReactElement, path = "/") {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(createElement(QueryClientProvider, { client: qc }, createElement(MemoryRouter, { initialEntries: [path] }, node))));
}
const flush = async () => {
  for (let i = 0; i < 6; i++) await act(async () => { await new Promise((r) => setTimeout(r, 5)); });
};
const button = (label: string) => [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === label || b.getAttribute("aria-label") === label);
const click = async (label: string) => {
  expect(button(label), label).toBeTruthy();
  await act(async () => { button(label)!.dispatchEvent(new MouseEvent("click", { bubbles: true })); });
  await flush();
};
const text = () => document.body.textContent ?? "";
const typeInto = async (labelText: string, value: string) => {
  const label = [...document.querySelectorAll("label")].find((l) => l.textContent?.trim().startsWith(labelText))!;
  const input = document.getElementById(label.getAttribute("for")!) as HTMLInputElement;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
};
const serve = (routes: Record<string, unknown>) =>
  get.mockImplementation(async (url: string) => {
    for (const [end, data] of Object.entries(routes)) {
      if (!url.endsWith(end)) continue;
      if (data instanceof Error) throw data;
      return { data };
    }
    throw new Error(`unexpected ${url}`);
  });

const org = (over: Record<string, unknown> = {}) => ({
  departments: [{ id: "d1", name: "Engineering", code: "ENG", parentId: null, head: null, costCentre: "CC-1", aliases: [], people: 3, archived: false }],
  designations: [], grades: [], unmatched: [{ kind: "DEPARTMENT", text: "Engg", people: 2, suggestion: { id: "d1", name: "Engineering", source: "rules" } }],
  peopleWithoutDepartment: 0, canEdit: true, aiMatching: false, ...over
});

describe("Organisation", () => {
  it("confirms a suggested match and says people's records are not changed", async () => {
    signIn(["hr:view", "hr:manage"]);
    serve({ "/hr/org": org() });
    post.mockResolvedValue({ data: null });
    mount(createElement(PeopleOrganisationPage));
    await flush();
    expect(text()).toContain("People's records are not changed.");
    expect(button("Suggest more with AI")).toBeUndefined();
    await click("Confirm");
    expect(post).toHaveBeenCalledWith("/hr/org/aliases", { kind: "DEPARTMENT", text: "Engg", targetId: "d1" });
  });
  it("is read-only without canEdit", async () => {
    signIn(["hr:view"]);
    serve({ "/hr/org": org({ canEdit: false }) });
    mount(createElement(PeopleOrganisationPage));
    await flush();
    expect(text()).toContain("Engineering");
    expect(button("Confirm")).toBeUndefined();
    expect(button("Add department")).toBeUndefined();
    expect(button("Edit Engineering")).toBeUndefined();
  });
  it("shows the error with Try again", async () => {
    signIn(["hr:view"]);
    serve({ "/hr/org": new Error("down") });
    mount(createElement(PeopleOrganisationPage));
    await flush();
    expect(text()).toContain("The organisation could not be loaded.");
    expect(button("Try again")).toBeTruthy();
  });
});

describe("HR settings sections", () => {
  const chains = { items: [{ kind: "REQUISITION", steps: [{ approver: "REPORTING_MANAGER", personId: null, condition: "ALWAYS", escalateAfterDays: 2, person: null }], fallback: null, configured: false, inUse: false, updatedAt: null }] };
  const header = () => [...document.querySelectorAll("button[aria-expanded]")].find((b) => b.textContent?.includes("Approval chains")) as HTMLButtonElement;
  const toggleSection = async () => {
    await act(async () => { header().dispatchEvent(new MouseEvent("click", { bubbles: true })); });
    await flush();
  };
  it("opens the chosen section and keeps unsaved edits while it is folded", async () => {
    signIn(["hr:view", "hr:config"], "SUPER_ADMIN");
    serve({ "/hr/approval-chains": chains });
    mount(createElement(HrSettingsSections, { readOnly: false }), "/app/settings?tab=people&section=chains");
    await flush();
    expect(header().getAttribute("aria-expanded")).toBe("true");
    expect(text()).toContain("Not used yet");
    expect(button("Move step 1 up")?.disabled).toBe(true);
    await click("Add step");
    await toggleSection();
    expect(header().getAttribute("aria-expanded")).toBe("false");
    await toggleSection();
    expect(button("Move step 2 up")).toBeTruthy();
  });
  it("sends the old AI in People address to the AI tab", async () => {
    signIn(["hr:view", "hr:config"], "SUPER_ADMIN");
    serve({});
    function Where() {
      const { pathname, search } = useLocation();
      return createElement("p", null, `at ${pathname}${search}`);
    }
    const routes = createElement(Routes, null,
      createElement(Route, { path: "/from", element: createElement(HrSettingsSections, { readOnly: false }) }),
      createElement(Route, { path: "*", element: createElement(Where) }));
    mount(routes, "/from?section=ai");
    await flush();
    expect(text()).toContain("at /app/settings?tab=ai&section=capabilities&area=people");
  });
});

const preJoiner = { id: "pj1", name: "Asha Test", plannedJoinDate: "2027-01-19", checklist: { runId: "r1" } } as never;
const convertDialog = () => createElement(HrPreJoinerConvertDialog, { open: true, preJoiner, onClose: () => undefined });

describe("convert dialog with automatic codes", () => {
  it("shows the preview, sends no code, and needs a reason for a different one", async () => {
    signIn(["hr:view", "hr:manage", "hr:config"]);
    serve({ "/next-code": { automatic: true, preview: "ACME-27-0042", canOverride: true }, "/documents": [] });
    post.mockResolvedValue({ data: { userId: "u9", inviteEmail: { sent: true } } });
    mount(convertDialog());
    await flush();
    expect(text()).toContain("ACME-27-0042");
    expect(text()).toContain("It may change if someone else joins first.");
    await typeInto("Work email", "asha.test@example.com");
    await click("Use a different code");
    await typeInto("Employee ID", "E-9");
    await click("Convert");
    expect(post).not.toHaveBeenCalled();
    expect(text()).toContain("reason");
    await click("Use the automatic code");
    await click("Convert");
    expect(post).toHaveBeenCalledWith("/hr/pre-joiners/pj1/convert", { workEmail: "asha.test@example.com", joinDate: "2027-01-19", workPhone: null });
  });
});

describe("convert dialog when the next code is not known", () => {
  const convertButton = () => [...document.querySelectorAll<HTMLButtonElement>("[role=dialog] button")].find((b) => b.textContent === "Convert")!;
  it("says when no code is free and does not offer Convert", async () => {
    signIn(["hr:view", "hr:manage"]);
    serve({ "/next-code": { automatic: true, preview: null, canOverride: false }, "/documents": [] });
    mount(convertDialog());
    await flush();
    expect(text()).toContain("No code is free");
    expect(convertButton().disabled).toBe(true);
  });
  it("offers Try again when the check fails, with the typed field still usable", async () => {
    signIn(["hr:view", "hr:manage"]);
    serve({ "/next-code": new Error("down"), "/documents": [] });
    mount(convertDialog());
    await flush();
    expect(text()).toContain("Could not check whether employee IDs are created automatically.");
    expect(convertButton().disabled).toBe(false);
    serve({ "/next-code": { automatic: true, preview: "ACME-27-0042", canOverride: false }, "/documents": [] });
    await click("Try again");
    await flush();
    expect(text()).toContain("ACME-27-0042");
  });
});

describe("My approvals", () => {
  const request = { id: "l1", user: { id: "u2", name: "Dev Test", avatarUrl: null }, leaveType: { name: "Casual" }, startDate: "2027-01-11", endDate: "2027-01-12", days: 2, reason: "Family", createdAt: "2027-01-05T00:00:00Z", attachment: null };
  const managerRoutes = {
    "/leave/status": { enabled: true, compOffEnabled: false },
    "/attendance/me/today": { regularization: { enabled: true }, overtime: { enabled: false } },
    "/attendance/hr/status": { wfhEnabled: false },
    "/leave/inbox": { total: 1, items: [request] },
    "/leave/team": { items: [] },
    "/attendance/regularizations/inbox": new Error("down")
  };
  it("lists a source, keeps it when another fails, and needs a reason to reject", async () => {
    signIn([], "MANAGER");
    serve(managerRoutes);
    post.mockResolvedValue({ data: {} });
    mount(createElement(MyApprovalsPage));
    await flush();
    expect(text()).toContain("Dev Test");
    expect(text()).toContain("Correction requests could not be loaded.");
    expect(get.mock.calls.some(([u]) => String(u).includes("/hr/approvals") || String(u).includes("/timesheets"))).toBe(false);
    await click("Reject Dev Test, 11 Jan to 12 Jan");
    expect([...document.querySelectorAll<HTMLButtonElement>("[role=dialog] button")].find((b) => b.textContent === "Reject")!.disabled).toBe(true);
    await click("Cancel");
    await click("Approve Dev Test, 11 Jan to 12 Jan");
    expect(post).toHaveBeenCalledWith("/leave/inbox/l1/decision", { decision: "APPROVE", note: undefined });
  });
  it("only opens HR changes, never approves them inline", async () => {
    signIn(["hr:view", "hr:approve"], "HR");
    serve({ "/hr/status": { entitled: { core: true }, enabled: { core: true }, hasChangeRequests: true }, "/hr/approvals": { items: [{ id: "c1", scope: "person", subject: { name: "Ishaan Test" }, maker: { name: "Hema Test" }, fieldLabel: "Bank account", reason: "New bank", createdAt: "2027-01-05T00:00:00Z", canDecide: true, blockedReason: null }], counts: { waiting: 1, pending: 1, mine: 0 }, nextCursor: null } });
    mount(createElement(MyApprovalsPage));
    await flush();
    expect(text()).toContain("Ishaan Test");
    expect(document.querySelector('a[aria-label="Open Ishaan Test, Bank account"]')?.getAttribute("href")).toBe("/app/people/approvals?id=c1");
    expect(button("Approve Ishaan Test, Bank account")).toBeUndefined();
  });
});
