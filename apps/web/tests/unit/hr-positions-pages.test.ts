// @vitest-environment jsdom
/** HRMS programme phase 2 pages: requisition form, headcount plan, positions, org chart and My approvals. Invented data only. */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, createElement, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { RouterProvider, createMemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HiringRequisitionFormPage } from "../../src/pages/HiringRequisitionForm";
import { MyApprovalsPage } from "../../src/pages/MyApprovals";
import { PeopleHeadcountPlanPage } from "../../src/pages/PeopleHeadcountPlan";
import { PeopleOrgChartPage } from "../../src/pages/PeopleOrgChart";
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
  // react-router builds a Request per navigation; jsdom's AbortSignal is not one Node accepts.
  vi.stubGlobal("Request", class { url: string; signal: AbortSignal; method = "GET"; constructor(url: string, init?: { signal?: AbortSignal }) { this.url = url; this.signal = init?.signal as AbortSignal; } });
  get.mockReset();
  post.mockReset();
  put.mockReset();
});
afterEach(() => {
  if (root) act(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = "";
});
const signIn = (permissions: string[], role = "EMPLOYEE") => useAuthStore.setState({ user: { id: "me1", name: "Meera Test", role, permissions } as never, hydrated: true } as never);
function mount(node: ReactElement, path = "/") {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const router = createMemoryRouter([{ path: path.split("?")[0], element: node }, { path: "*", element: createElement("p", null, "Another page") }], { initialEntries: [path] });
  const host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(createElement(QueryClientProvider, { client: qc }, createElement(RouterProvider, { router }))));
}
const flush = async (ms = 5) => {
  for (let i = 0; i < 6; i++) await act(async () => { await new Promise((r) => setTimeout(r, ms)); });
};
const button = (label: string) => [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === label || b.getAttribute("aria-label") === label);
const click = async (label: string) => {
  expect(button(label), label).toBeTruthy();
  await act(async () => { button(label)!.dispatchEvent(new MouseEvent("click", { bubbles: true })); });
  await flush();
};
const text = () => document.body.textContent ?? "";
const field = (labelText: string) => {
  const label = [...document.querySelectorAll("label")].find((l) => l.textContent?.trim().startsWith(labelText));
  expect(label, labelText).toBeTruthy();
  return document.getElementById(label!.getAttribute("for")!) as HTMLInputElement;
};
const typeInto = async (labelText: string, value: string) => {
  const input = field(labelText);
  const proto = Object.getPrototypeOf(input) as object;
  await act(async () => {
    Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event(input.tagName === "SELECT" ? "change" : "input", { bubbles: true }));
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
const hrStatus = (on: boolean) => {
  const modules = { core: true, documents: false, onboarding: false, offboarding: false, payroll: false, positions: on, hiring: on };
  return { entitled: modules, enabled: modules, documentStorageMb: 0 };
};

const options = (over: Record<string, unknown> = {}) => ({ departments: [{ id: "d1", name: "Engineering" }], sites: [], positions: [], positionRequired: false, recruiters: [], aiDraft: true, ...over });
const path = (over: Record<string, unknown> = {}) => ({ steps: [{ approver: "DEPARTMENT_HEAD", outcome: "ASK", person: { id: "u3", name: "Arjun Test", avatarUrl: null, active: true } }], blocked: false, inBudget: true, budgetNote: "The plan covers this role.", ...over });

async function fillForm() {
  await typeInto("Title", "Backend engineer");
  await typeInto("Department", "d1");
  await typeInto("Hire by", "2027-02-15");
  await typeInto("Why this role is needed", "The team is short.");
  await typeInto("Must-have skills", "Node.js,");
  await flush(100);
}

describe("requisition form", () => {
  const open = async (opts = options(), route = path()) => {
    signIn([]);
    serve({ "/requisitions/options": opts });
    post.mockImplementation(async (url: string) => {
      if (url.endsWith("/path")) return { data: route };
      if (url.endsWith("/draft-description")) return { data: { text: "Drafted text." } };
      return { data: { id: "r1" } };
    });
    mount(createElement(HiringRequisitionFormPage), "/app/hiring/requisitions/new");
    await flush();
  };
  const writes = () => post.mock.calls.map(([u]) => u as string).filter((u) => !u.endsWith("/path"));

  it("shows the errors and sends nothing while incomplete", async () => {
    await open();
    await click("Submit for approval");
    expect(writes()).toEqual([]);
    expect(text()).toContain("Add at least one must-have skill.");
    const department = field("Department");
    expect(department.getAttribute("aria-invalid")).toBe("true");
    expect(document.getElementById(department.getAttribute("aria-describedby")!)?.textContent).toBe("Choose a department.");
  });
  it("shows who will approve, then saves and submits", async () => {
    await open();
    await fillForm();
    await flush(100);
    expect(text()).toContain("Arjun Test");
    expect(text()).toContain("The plan covers this role.");
    await click("Submit for approval");
    expect(writes()).toEqual(["/hr/requisitions", "/hr/requisitions/r1/submit"]);
    expect(post.mock.calls.find(([u]) => u === "/hr/requisitions")![1]).toMatchObject({ title: "Backend engineer", departmentId: "d1", skills: ["Node.js"], hiringManagerId: "me1", positionId: null, openings: 1 });
  });
  it("says beside the budget that it cannot be changed by this person", async () => {
    await open(options({ payReady: true, currency: "INR" }));
    post.mockImplementation(async (url: string) => {
      if (url.endsWith("/path")) return { data: path() };
      throw { response: { status: 403, data: { code: "HR_REQUISITION_BUDGET_HIDDEN", message: "This requisition has a budget that you cannot see, so you cannot change it." } } };
    });
    await fillForm();
    await click("Save draft");
    expect([...document.querySelectorAll('[role="alert"]')].filter((a) => a.textContent?.includes("budget that you cannot see"))).toHaveLength(1);
  });

  it("says why it cannot be submitted when nobody can approve", async () => {
    await open(options(), path({ blocked: true }));
    await fillForm();
    await flush(100);
    expect(text()).toContain("Nobody can approve this yet.");
    expect(button("Submit for approval")!.disabled).toBe(true);
    expect(button("Save draft")!.disabled).toBe(false);
  });
  it("never replaces typed text with an AI draft without asking", async () => {
    await open();
    await fillForm();
    await typeInto("Job description", "My own words for a young rockstar.");
    expect(text()).toContain("rockstar");
    expect(document.querySelector('ul[aria-label="Wording to check"]')).toBeTruthy();
    await click("Draft with AI");
    expect(field("Job description").value).toBe("My own words for a young rockstar.");
    await click("Cancel");
    expect(field("Job description").value).toBe("My own words for a young rockstar.");
    await click("Draft with AI");
    await click("Replace");
    expect(field("Job description").value).toBe("Drafted text.");
  });
  it("offers no AI draft when it is not allowed, and Position is required when the workspace says so", async () => {
    await open(options({ aiDraft: false, positionRequired: true }));
    expect(button("Draft with AI")).toBeUndefined();
    await click("Save draft");
    expect(text()).toContain("Choose a position.");
    expect(writes()).toEqual([]);
  });
});

describe("headcount plan", () => {
  const plan = (canEdit: boolean) => ({ year: new Date().getFullYear(), canEdit, rows: [{ departmentId: "d1", name: "Engineering", parentId: null, approved: [4, null, null, null], people: 3, openings: 1 }] });
  it("saves only what changed", async () => {
    signIn(["hr:view", "hr:config"], "HR_ADMIN");
    serve({ "/headcount-plan": plan(true) });
    put.mockResolvedValue({ data: plan(true) });
    mount(createElement(PeopleHeadcountPlanPage));
    await flush();
    await typeInto("Engineering, April to June", "6");
    await click("Save plan");
    expect(put).toHaveBeenCalledWith("/hr/headcount-plan", { year: new Date().getFullYear(), cells: [{ departmentId: "d1", quarter: 2, approved: 6 }] });
  });
  it("asks before typed numbers are lost to another year", async () => {
    signIn(["hr:view", "hr:config"], "HR_ADMIN");
    serve({ "/headcount-plan": plan(true) });
    mount(createElement(PeopleHeadcountPlanPage));
    await flush();
    await typeInto("Engineering, April to June", "6");
    await click("Next year");
    expect(text()).toContain("Leave without saving?");
    await click("Cancel");
    expect(field("Engineering, April to June").value).toBe("6");
    await click("Next year");
    await click("Leave");
    expect(text()).toContain(String(new Date().getFullYear() + 1));
    expect(field("Engineering, April to June").value).toBe("");
  });
  it("is read-only without canEdit", async () => {
    signIn(["hr:view"], "HR");
    serve({ "/headcount-plan": plan(false) });
    mount(createElement(PeopleHeadcountPlanPage));
    await flush();
    expect(text()).toContain("You can see the plan but not change it.");
    expect(field("Engineering, January to March").readOnly).toBe(true);
    expect(button("Save plan")).toBeUndefined();
  });
});

describe("positions and org chart", () => {
  const row = { id: "p1", code: "POS-0001", title: "Engineer", department: { id: "d1", name: "Engineering" }, designation: { id: "g1", name: "Engineer" }, grade: null, site: null, employmentType: "FULL_TIME", budgeted: true, status: "OPEN", holder: null, vacant: true, vacantDays: 24, requisition: null };
  it("opens on Positions when the module is on, and offers Hire for a vacancy", async () => {
    signIn(["hr:view"], "HR");
    serve({
      "/hr/status": hrStatus(true),
      "/requisitions/access": { hiring: true, positions: true, canRaise: true, seesAll: true, hasAny: false, waiting: 0 },
      "/positions/summary": { departments: [{ id: "d1", name: "Engineering", parentId: null, approved: 1, filled: 0, vacant: 1, pending: 0 }], approved: 1, filled: 0, vacant: 1, averageDaysVacant: 24, managerSpan: { average: null, largest: null }, peopleWithoutPosition: 0 },
      "/hr/positions": { items: [row], total: 1, page: 1, canManage: false, canConfigure: false },
      "/hr/org": { departments: [], designations: [], grades: [], unmatched: [], peopleWithoutDepartment: 0, canEdit: false, aiMatching: false }
    });
    mount(createElement(PeopleOrganisationPage));
    await flush();
    expect(text()).toContain("Vacant 24 days");
    expect(text()).toContain("0 filled of 1 approved");
    expect(document.querySelector('a[aria-label="Hire for POS-0001"]')?.getAttribute("href")).toBe("/app/hiring/requisitions/new?positionId=p1");
    expect(button("Add position")).toBeUndefined();
  });
  it("marks vacancies and folds a branch", async () => {
    signIn(["hr:view"]);
    serve({ "/positions/chart": { items: [{ id: "a", parentId: null, title: "Head", department: "Engineering", holder: { id: "u1", name: "Arjun Test", avatarUrl: null } }, { id: "b", parentId: "a", title: "Engineer", department: "Engineering", holder: null }] } });
    mount(createElement(PeopleOrgChartPage));
    await flush();
    expect(text()).toContain("Vacant");
    await click("People under Arjun Test, Head");
    expect(text()).not.toContain("Vacant");
    expect(button("People under Arjun Test, Head")!.getAttribute("aria-expanded")).toBe("false");
  });
});

describe("My approvals, chain requests", () => {
  const item = { requestId: "a1", stepId: "s1", kind: "REQUISITION", subjectId: "r1", code: "REQ-0001", title: "Engineer", department: "Engineering", openings: 1, requestedBy: { id: "u2", name: "Dev Test", avatarUrl: null, active: true }, since: "2027-01-05T00:00:00Z", dueAt: null, inBudget: true };
  const base = { "/hr/status": hrStatus(true), "/requisitions/access": { hiring: true, positions: true, canRaise: false, seesAll: false, hasAny: true, waiting: 1 } };
  it("lets an employee who was asked approve, sending the step, and reject with a reason", async () => {
    signIn([]);
    serve({ ...base, "/approval-requests/inbox": { items: [item], total: 1 } });
    post.mockResolvedValue({ data: {} });
    mount(createElement(MyApprovalsPage));
    await flush();
    expect(text()).toContain("REQ-0001, Engineer");
    await click("Approve Dev Test, REQ-0001, Engineer");
    expect(post).toHaveBeenCalledWith("/hr/approval-requests/a1/decision", { stepId: "s1", decision: "APPROVE", note: undefined });
    await click("Reject Dev Test, REQ-0001, Engineer");
    await typeInto("Reason", "Not this quarter.");
    const confirm = [...document.querySelectorAll<HTMLButtonElement>("[role=dialog] button")].find((b) => b.textContent === "Reject")!;
    await act(async () => { confirm.click(); });
    await flush();
    expect(post).toHaveBeenLastCalledWith("/hr/approval-requests/a1/decision", { stepId: "s1", decision: "REJECT", note: "Not this quarter." });
  });
  it("keeps the other sources when the chain inbox fails", async () => {
    signIn([], "MANAGER");
    serve({
      ...base,
      "/approval-requests/inbox": new Error("down"),
      "/leave/status": { enabled: true, compOffEnabled: false },
      "/attendance/me/today": { regularization: { enabled: false }, overtime: { enabled: false } },
      "/attendance/hr/status": { wfhEnabled: false },
      "/leave/inbox": { total: 1, items: [{ id: "l1", user: { id: "u2", name: "Dev Test", avatarUrl: null }, leaveType: { name: "Casual" }, startDate: "2027-01-11", endDate: "2027-01-12", days: 2, reason: "Family", createdAt: "2027-01-05T00:00:00Z", attachment: null }] },
      "/leave/team": { items: [] }
    });
    mount(createElement(MyApprovalsPage));
    await flush();
    expect(text()).toContain("Hiring requests could not be loaded.");
    expect(button("Approve Dev Test, 11 Jan to 12 Jan")).toBeTruthy();
  });
});
