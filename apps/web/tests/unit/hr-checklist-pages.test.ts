// @vitest-environment jsdom
/** Phase 4a Task 9: People > Checklists, the run page, the person card and the start dialog. Invented data only. */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, createElement, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HrChecklistRunSummary, HrChecklistRunView, HrChecklistTaskView } from "@timesheet/shared";
import { HrPersonChecklists } from "../../src/components/people/HrPersonChecklists";
import { PeopleChecklistRunPage, PeopleChecklistsPage } from "../../src/pages/PeopleChecklists";
import { useAuthStore } from "../../src/store/auth";

const get = vi.fn();
const post = vi.fn();
const patch = vi.fn();
vi.mock("../../src/services/api", () => ({ api: { get: (...a: unknown[]) => get(...a), post: (...a: unknown[]) => post(...a), patch: (...a: unknown[]) => patch(...a) }, fileUrl: () => null }));
const src = (p: string) => readFileSync(resolve(__dirname, "../../src", p), "utf8");

const ID = { run: "run-id-9f3a", task: "task-id-77b1", subject: "subj-id-12cd", template: "tpl-id-55ee" };
const person = { id: ID.subject, name: "Asha Test", avatarUrl: null };
const task = (over: Partial<HrChecklistTaskView> = {}): HrChecklistTaskView => ({
  id: ID.task, title: "Prepare laptop", description: null, ownerRole: "IT", assignee: null, assigneeInactive: false, dueDate: "2027-01-19", dueState: "overdue", overdueDays: 3,
  status: "TODO", required: true, note: null, doneAt: null, doneBy: null, documentRequirement: null,
  can: { complete: true, block: true, unblock: false, skip: true, reopen: false, edit: true }, ...over
});
const summary = (over: Partial<HrChecklistRunSummary> = {}): HrChecklistRunSummary => ({
  id: ID.run, kind: "ONBOARDING", subject: { ...person, active: true }, templateName: "Joining checklist (standard)", templateVersion: 2, anchorDate: "2027-01-05", status: "OPEN",
  progress: { done: 1, total: 3, overdue: 1 }, startedAt: "2027-01-01T00:00:00.000Z", completedAt: null, cancelledAt: null, ...over
});
const runView = (over: Partial<HrChecklistRunView> = {}): HrChecklistRunView => ({
  ...summary(),
  tasks: [
    task({ note: "Waiting on stock", status: "BLOCKED" }),
    task({ id: "t2", title: "Share your PAN card", ownerRole: "EMPLOYEE", assignee: { id: "u9", name: "Ravi Test", avatarUrl: null }, status: "DONE", dueState: "done", doneAt: "2027-01-06T00:00:00.000Z", doneBy: { id: "u9", name: "Ravi Test", avatarUrl: null }, documentRequirement: { typeName: "PAN card", state: "uploaded" }, can: { complete: false, block: false, unblock: false, skip: false, reopen: true, edit: true } })
  ],
  cancelReason: null, can: { cancel: true }, ...over
});

let root: Root | undefined;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  useAuthStore.setState({ user: { id: "me1", permissions: ["hr:view", "hr:manage"] } as never });
  get.mockReset(); post.mockReset(); patch.mockReset();
});
afterEach(() => {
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
  for (let i = 0; i < 6; i++) {
    await act(async () => { await new Promise((r) => setTimeout(r, 5)); });
  }
};
const status = (onboarding = true, offboarding = false) => ({ entitled: { core: true, onboarding: true, offboarding: true }, enabled: { core: true, onboarding, offboarding }, documentStorageMb: 0, hasChangeRequests: false });
const serve = (routes: Record<string, unknown>, onboarding = true, offboarding = false) =>
  get.mockImplementation(async (url: string) => {
    if (url.endsWith("/hr/status")) return { data: status(onboarding, offboarding) };
    for (const [k, v] of Object.entries(routes)) {
      if (!url.endsWith(k)) continue;
      if (v instanceof Error) throw v;
      return { data: v };
    }
    throw new Error(`unexpected ${url}`);
  });
const button = (label: string) => [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === label || b.getAttribute("aria-label") === label);
/** Opens a task's "..." menu by keyboard (jsdom has no PointerEvent) and returns the items' labels. */
const menuLabels = async (taskTitle: string) => {
  await act(async () => { button(`Actions for ${taskTitle}`)!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })); });
  return [...document.querySelectorAll('[role="menuitem"]')].map((i) => i.textContent);
};
const pickItem = async (label: string) => {
  await act(async () => { [...document.querySelectorAll('[role="menuitem"]')].find((i) => i.textContent === label)!.dispatchEvent(new MouseEvent("click", { bubbles: true })); });
  await flush();
};
const click = async (label: string) => { await act(async () => { button(label)!.dispatchEvent(new MouseEvent("click", { bubbles: true })); }); await flush(); };
const text = () => document.body.textContent ?? "";
const runPage = () => createElement(Routes, null, createElement(Route, { path: "/app/people/checklists/:runId", element: createElement(PeopleChecklistRunPage) }));

describe("routes and nav source", () => {
  it("App.tsx serves people/checklists and people/checklists/:runId behind HR_VIEW, not behind RequireHrms, before people/:userId", () => {
    const app = src("App.tsx");
    const a = app.indexOf('path: "people/checklists"');
    const b = app.indexOf('path: "people/checklists/:runId"');
    const c = app.indexOf('path: "people/:userId"');
    expect(a).toBeGreaterThan(-1);
    expect(b).toBeGreaterThan(a);
    expect(c).toBeGreaterThan(b);
    for (const at of [a, b]) {
      const line = app.slice(at, app.indexOf("\n", at));
      expect(line).toContain("permissions.HR_VIEW");
      expect(line).not.toContain("RequireHrms");
    }
  });
});

describe("People > Checklists", () => {
  it("defaults to In progress; ?view=unassigned opens the Unassigned tab and its empty state", async () => {
    serve({ "/hr/checklists": { items: [summary()], nextCursor: null }, "/hr/checklists/unassigned": { items: [], nextCursor: null } });
    mount(createElement(PeopleChecklistsPage));
    await flush();
    expect(text()).toContain("Joining checklist (standard)");
    expect(text()).toContain("1 of 3 done, 1 overdue");
    expect(text()).toContain("Join date 5 Jan 2027");
    document.body.innerHTML = "";
    act(() => root?.unmount());
    mount(createElement(PeopleChecklistsPage), "/?view=unassigned");
    await flush();
    expect(text()).toContain("Every open task has an owner.");
  });

  it("Unassigned rows show the due badge from server fields and an Assign action; the dialog offers both shortcuts and shows the subject message", async () => {
    serve({ "/hr/checklists/unassigned": { items: [{ runId: ID.run, kind: "ONBOARDING", subject: person, task: task() }], nextCursor: null }, "/hr/people": { items: [{ id: "u9", name: "Ravi Test", avatarUrl: null, workEmail: "ravi@example.com", employeeCode: null, designation: null, department: null, status: "ACTIVE" }], nextCursor: null } });
    patch.mockRejectedValue({ response: { status: 422, data: { code: "HR_CHECKLIST_ASSIGNEE_SUBJECT", message: "Only the person's own tasks can be given to them." } } });
    mount(createElement(PeopleChecklistsPage), "/?view=unassigned");
    await flush();
    expect(text()).toContain("Overdue by 3 days");
    expect(text()).toContain("Owner: Unassigned (IT)");
    await click("Assign");
    expect(document.querySelector("[role=dialog]")).not.toBeNull();
    expect(button("Assign to me")).toBeDefined();
    expect(button("Return to the queue")).toBeDefined();
    await click("Assign to me");
    expect(document.querySelector("[role=dialog] [role=alert]")?.textContent).toBe("Only the person's own tasks can be given to them.");
    expect(patch).toHaveBeenCalledWith(expect.stringContaining("/hr/checklist-tasks/"), { assigneeId: "me1" });
  });

  it("Assign follows each row's own kind: onboarding on and offboarding off hides it on the exit row only, and the exit banner shows", async () => {
    serve({ "/hr/checklists/unassigned": { items: [
      { runId: ID.run, kind: "ONBOARDING", subject: person, task: task() },
      { runId: "run-2", kind: "OFFBOARDING", subject: person, task: task({ id: "t-off", title: "Return laptop" }) }
    ], nextCursor: null } }, true, false);
    mount(createElement(PeopleChecklistsPage), "/?view=unassigned");
    await flush();
    expect(document.querySelectorAll("button").length).toBeGreaterThan(0);
    expect([...document.querySelectorAll("button")].filter((b) => b.textContent?.trim() === "Assign").length).toBe(1);
    expect(text()).toContain("Offboarding is switched off, so exit checklists are read-only.");
  });

  it("onboarding off: the banner shows, lists still render, and Assign is hidden", async () => {
    serve({ "/hr/checklists/unassigned": { items: [{ runId: ID.run, kind: "ONBOARDING", subject: person, task: task() }], nextCursor: null } }, false);
    mount(createElement(PeopleChecklistsPage), "/?view=unassigned");
    await flush();
    expect(text()).toContain("Onboarding is switched off, so checklists are read-only.");
    expect(text()).toContain("Prepare laptop");
    expect(button("Assign")).toBeUndefined();
  });
});

describe("the run page", () => {
  it("renders owners, due badges from server fields, notes and Done by; actions follow can.*; a document requirement links to the person's Documents tab", async () => {
    serve({ [`/hr/checklists/${ID.run}`]: runView() });
    mount(runPage(), `/app/people/checklists/${ID.run}`);
    await flush();
    const t = text();
    expect(t).toContain("Joining checklist (standard) · version 2");
    expect(t).toContain("Join date 5 Jan 2027");
    expect(t).toContain("Owner: Unassigned (IT)");
    expect(t).toContain("Overdue by 3 days");
    expect(t).toContain("Note: Waiting on stock");
    expect(t).toContain("Done by Ravi Test on 6 Jan 2027");
    expect(button("Mark done")).toBeDefined(); // the tick box
    const items = await menuLabels("Prepare laptop");
    expect(items).toContain("Skip");
    expect(items).not.toContain("Unblock");
    await act(async () => { document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
    expect(await menuLabels("Share your PAN card")).toContain("Reopen");
    expect(button("Cancel checklist")).toBeDefined();
    const link = [...document.querySelectorAll("a")].find((a) => a.textContent === "Open their documents");
    expect(link?.getAttribute("href")).toBe(`/app/people/${ID.subject}?tab=documents`);
    expect(document.body.innerHTML).not.toMatch(/\/documents\/|download/);
  });

  it("no visible text contains an id", async () => {
    serve({ [`/hr/checklists/${ID.run}`]: runView() });
    mount(runPage(), `/app/people/checklists/${ID.run}`);
    await flush();
    for (const id of Object.values(ID)) expect(text()).not.toContain(id);
  });

  it("onboarding off, or your own checklist: every write control is hidden", async () => {
    serve({ [`/hr/checklists/${ID.run}`]: runView() }, false);
    mount(runPage(), `/app/people/checklists/${ID.run}`);
    await flush();
    expect(text()).toContain("Onboarding is switched off, so checklists are read-only.");
    for (const l of ["Mark done", "Actions for Prepare laptop", "Cancel checklist"]) expect(button(l), l).toBeUndefined();
    document.body.innerHTML = "";
    act(() => root?.unmount());
    useAuthStore.setState({ user: { id: ID.subject, permissions: ["hr:view", "hr:manage"] } as never });
    serve({ [`/hr/checklists/${ID.run}`]: runView() });
    mount(runPage(), `/app/people/checklists/${ID.run}`);
    await flush();
    for (const l of ["Mark done", "Actions for Prepare laptop", "Cancel checklist"]) expect(button(l), l).toBeUndefined();
  });

  it("Cancel checklist needs a reason and shows the help text", async () => {
    serve({ [`/hr/checklists/${ID.run}`]: runView() });
    mount(runPage(), `/app/people/checklists/${ID.run}`);
    await flush();
    await click("Cancel checklist");
    expect(text()).toContain("Open tasks stop being anyone's work.");
    expect(text()).toContain("Don't type personal details here.");
    await act(async () => { document.querySelector<HTMLButtonElement>("[role=dialog] button[type=submit]")!.dispatchEvent(new MouseEvent("click", { bubbles: true })); });
    await flush();
    expect(post).not.toHaveBeenCalled();
  });

  it("a cancelled run shows its reason", async () => {
    serve({ [`/hr/checklists/${ID.run}`]: runView({ status: "CANCELLED", cancelReason: "Offer withdrawn", can: { cancel: false } }) });
    mount(runPage(), `/app/people/checklists/${ID.run}`);
    await flush();
    expect(text()).toContain("Cancelled: Offer withdrawn");
    expect(button("Cancel checklist")).toBeUndefined();
  });
});

describe("the person card and the start dialog", () => {
  const tpl = (over: Record<string, unknown> = {}) => ({ id: ID.template, kind: "ONBOARDING", name: "Standard joining", description: null, version: 1, archived: false, seeded: true, taskCount: 5, updatedAt: "2027-01-01T00:00:00.000Z", can: { edit: false, archive: false, start: true }, ...over });
  const card = () => createElement(HrPersonChecklists, { userId: ID.subject, name: "Asha Test" });

  it("lists the person's runs and offers Start joining checklist; the dialog lists startable templates only and shows the server message", async () => {
    serve({ [`/hr/people/${ID.subject}/checklists`]: [], "/hr/checklist-templates": [tpl(), tpl({ id: "t-no", name: "Not allowed", can: { edit: false, archive: false, start: false } })] });
    post.mockRejectedValue({ response: { status: 422, data: { code: "HR_CHECKLIST_NO_ANCHOR", message: "Add a join date first." } } });
    mount(card());
    await flush();
    expect(text()).toContain("No checklists yet.");
    await click("Start joining checklist");
    expect(text()).toContain("Due dates count from Asha Test's join date. You can change any of them later.");
    const options = [...document.querySelectorAll("option")].map((o) => o.textContent);
    expect(options).toEqual(["Standard joining"]);
    await click("Start checklist");
    expect(post).toHaveBeenCalledWith("/hr/checklists", { templateId: ID.template, subjectUserId: ID.subject });
    expect(document.querySelector("[role=dialog] [role=alert]")?.textContent).toBe("Add a join date first.");
  });

  it("Start is hidden on your own record, without hr:manage, with an open run, and with onboarding off", async () => {
    const none = { [`/hr/people/${ID.subject}/checklists`]: [] as unknown[], "/hr/checklist-templates": [tpl()] };
    const check = async (setup: () => void, onboarding = true, runs: unknown[] = []) => {
      setup();
      serve({ ...none, [`/hr/people/${ID.subject}/checklists`]: runs }, onboarding);
      mount(card());
      await flush();
      const hidden = button("Start joining checklist") === undefined;
      document.body.innerHTML = "";
      act(() => root?.unmount());
      return hidden;
    };
    const as = (id: string, permissions: string[]) => () => useAuthStore.setState({ user: { id, permissions } as never });
    expect(await check(as(ID.subject, ["hr:view", "hr:manage"]))).toBe(true);
    expect(await check(as("me1", ["hr:view"]))).toBe(true);
    expect(await check(as("me1", ["hr:view", "hr:manage"]), true, [summary()])).toBe(true);
    expect(await check(as("me1", ["hr:view", "hr:manage"]), false)).toBe(true);
    expect(await check(as("me1", ["hr:view", "hr:manage"]))).toBe(false);
  });

  it("shows each run with its status and a link, and the read-only banner with onboarding off", async () => {
    serve({ [`/hr/people/${ID.subject}/checklists`]: [summary(), summary({ id: "r2", status: "DONE", progress: { done: 3, total: 3, overdue: 0 } })] }, false);
    mount(card());
    await flush();
    expect(text()).toContain("In progress");
    expect(text()).toContain("3 of 3 done");
    expect(text()).toContain("Onboarding is switched off, so checklists are read-only.");
    expect(document.querySelector("a")?.getAttribute("href")).toBe(`/app/people/checklists/${ID.run}`);
  });
});

describe("review fixes", () => {
  const dir = (id: string, name: string) => ({ id, name, avatarUrl: null, workEmail: `${id}@example.com`, employeeCode: null, designation: null, department: null, status: "ACTIVE" });
  const unassigned = (t: HrChecklistTaskView) => ({ items: [{ runId: ID.run, kind: "ONBOARDING", subject: person, task: t }], nextCursor: null });

  it("the assign dialog never offers the checklist's subject as a candidate or as 'Assign to me'", async () => {
    serve({ "/hr/checklists/unassigned": unassigned(task()), "/hr/people": { items: [dir(ID.subject, "Asha Test"), dir("u9", "Ravi Test")], nextCursor: null } });
    mount(createElement(PeopleChecklistsPage), "/?view=unassigned");
    await flush();
    await click("Assign");
    const search = document.querySelector<HTMLInputElement>("[role=dialog] input[type=search]")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(search, "Test");
      search.dispatchEvent(new Event("input", { bubbles: true }));
      await new Promise((r) => setTimeout(r, 400));
    });
    await flush();
    const names = [...document.querySelectorAll("[role=dialog] ul[aria-label=People] button")].map((b) => b.lastElementChild?.textContent);
    expect(names).toEqual(["Ravi Test"]);
  });

  it("an employee-role task has no Change owner, no Assign and no Return to the queue", async () => {
    const emp = task({ ownerRole: "EMPLOYEE" });
    serve({ [`/hr/checklists/${ID.run}`]: runView({ tasks: [emp] }) });
    mount(runPage(), `/app/people/checklists/${ID.run}`);
    await flush();
    const empItems = await menuLabels("Prepare laptop");
    expect(empItems).not.toContain("Change owner");
    expect(empItems).toContain("Change due date");
    await act(async () => { document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
    document.body.innerHTML = "";
    act(() => root?.unmount());
    serve({ "/hr/checklists/unassigned": unassigned(emp) });
    mount(createElement(PeopleChecklistsPage), "/?view=unassigned");
    await flush();
    expect(button("Assign")).toBeUndefined();
  });

  it("Assign is hidden on the Unassigned tab when the task's subject is the viewer", async () => {
    useAuthStore.setState({ user: { id: ID.subject, permissions: ["hr:view", "hr:manage"] } as never });
    serve({ "/hr/checklists/unassigned": unassigned(task()) });
    mount(createElement(PeopleChecklistsPage), "/?view=unassigned");
    await flush();
    expect(text()).toContain("Prepare laptop");
    expect(button("Assign")).toBeUndefined();
  });

  it("the due date input is bounded to the join date plus or minus 365 days in UTC, with a hint", async () => {
    serve({ [`/hr/checklists/${ID.run}`]: runView() });
    mount(runPage(), `/app/people/checklists/${ID.run}`);
    await flush();
    await menuLabels("Prepare laptop");
    await pickItem("Change due date");
    const input = document.querySelector<HTMLInputElement>("[role=dialog] input[type=date]")!;
    expect(input.min).toBe("2026-01-05");
    expect(input.max).toBe("2028-01-05");
    expect(text()).toContain("Pick a date within a year of the join date.");
  });

  it("onboarding entitled but switched off: the page is read-only with the banner", async () => {
    serve({ [`/hr/checklists/${ID.run}`]: runView() }, false);
    mount(runPage(), `/app/people/checklists/${ID.run}`);
    await flush();
    expect(text()).toContain("Onboarding is switched off, so checklists are read-only.");
    expect(button("Actions for Prepare laptop")).toBeUndefined();
  });
});

describe("pre-joiner runs (phase 4b)", () => {
  it("a pre-joiner run links its subject to /app/people/onboarding/<id>, labels the anchor Planned join date, and hides Change owner on EMPLOYEE tasks", async () => {
    const pre = { ...person, active: true, preJoiner: true };
    const emp = task({ ownerRole: "EMPLOYEE", documentRequirement: { typeName: "PAN card", state: "missing" } });
    serve({ [`/hr/checklists/${ID.run}`]: runView({ subject: pre, tasks: [emp, task({ id: "t3", title: "Set up desk" })] }) });
    mount(runPage(), `/app/people/checklists/${ID.run}`);
    await flush();
    expect(text()).toContain("Planned join date 5 Jan 2027");
    const subject = [...document.querySelectorAll("a")].find((a) => a.textContent === "Asha Test");
    expect(subject?.getAttribute("href")).toBe(`/app/people/onboarding/${ID.subject}`);
    const docs = [...document.querySelectorAll("a")].find((a) => a.textContent === "Open their documents");
    expect(docs?.getAttribute("href")).toBe(`/app/people/onboarding/${ID.subject}#documents`);
    // Only the non-EMPLOYEE task offers Change owner.
    expect(await menuLabels(emp.title)).not.toContain("Change owner");
    await act(async () => { document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
    expect(await menuLabels("Set up desk")).toContain("Change owner");
    await act(async () => { document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
    document.body.innerHTML = "";
    act(() => root?.unmount());
    serve({ "/hr/checklists": { items: [summary({ subject: pre })], nextCursor: null }, "/hr/checklists/unassigned": { items: [], nextCursor: null } });
    mount(createElement(PeopleChecklistsPage));
    await flush();
    expect(text()).toContain("Planned join date 5 Jan 2027");
  });
});
