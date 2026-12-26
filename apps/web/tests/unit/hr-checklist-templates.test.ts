// @vitest-environment jsdom
/** Phase 4a Task 10: People > HR templates, the checklist template editor. Invented data only. */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, createElement, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HrChecklistTemplateDetailView, HrChecklistTemplateView } from "@timesheet/shared";
import { PeopleTemplatesPage } from "../../src/pages/People";
import { useAuthStore } from "../../src/store/auth";

const get = vi.fn();
const post = vi.fn();
const put = vi.fn();
vi.mock("../../src/services/api", () => ({ api: { get: (...a: unknown[]) => get(...a), post: (...a: unknown[]) => post(...a), put: (...a: unknown[]) => put(...a) }, fileUrl: () => null }));
const src = (p: string) => readFileSync(resolve(__dirname, "../../src", p), "utf8");

const tpl = (over: Partial<HrChecklistTemplateView> = {}): HrChecklistTemplateView => ({
  id: "tpl-1", kind: "ONBOARDING", name: "Standard joining", description: null, version: 3, archived: false, seeded: true, taskCount: 2, updatedAt: "2027-01-01T00:00:00.000Z",
  can: { edit: true, archive: true, start: true }, ...over
});
const detail = (over: Partial<HrChecklistTemplateDetailView> = {}): HrChecklistTemplateDetailView => ({
  ...tpl(),
  tasks: [
    { id: "a", title: "Prepare the laptop", description: null, ownerRole: "IT", owner: null, offsetDays: -2, required: true, requiresDocumentType: null },
    { id: "b", title: "Share your PAN card", description: null, ownerRole: "EMPLOYEE", owner: null, offsetDays: 0, required: true, requiresDocumentType: { id: "11111111-1111-4111-8111-111111111111", name: "Old archived card" } }
  ], ...over
});
const dtype = (id: string, name: string, category: string, archived = false) => ({ id, name, category, archived });
const TYPES = [
  dtype("22222222-2222-4222-8222-222222222222", "PAN card", "IDENTITY"),
  dtype("33333333-3333-4333-8333-333333333333", "Fitness certificate", "MEDICAL"),
  dtype("44444444-4444-4444-8444-444444444444", "Policy acknowledgement", "POLICY_ACK"),
  dtype("11111111-1111-4111-8111-111111111111", "Old archived card", "IDENTITY", true)
];

let root: Root | undefined;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  useAuthStore.setState({ user: { id: "me1", permissions: ["hr:view", "hr:config"] } as never });
  get.mockReset(); post.mockReset(); put.mockReset();
});
afterEach(() => {
  if (root) act(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = "";
});
function mount(node: ReactElement) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(createElement(QueryClientProvider, { client: qc }, createElement(MemoryRouter, null, node))));
  return qc;
}
const flush = async () => {
  for (let i = 0; i < 6; i++) await act(async () => { await new Promise((r) => setTimeout(r, 5)); });
};
const status = (onboarding = true) => ({ entitled: { core: true, onboarding: true }, enabled: { core: true, onboarding }, documentStorageMb: 0, hasChangeRequests: false });
const serve = (onboarding = true, list: HrChecklistTemplateView[] = [tpl()]) =>
  get.mockImplementation(async (url: string) => {
    if (url.endsWith("/hr/status")) return { data: status(onboarding) };
    if (url.endsWith("/hr/checklist-templates")) return { data: list };
    if (url.endsWith("/hr/checklist-templates/tpl-1")) return { data: detail() };
    if (url.endsWith("/hr/documents/types")) return { data: TYPES };
    if (url.endsWith("/hr/people")) return { data: { items: [], nextCursor: null } };
    throw new Error(`unexpected ${url}`);
  });
const button = (label: string) => [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === label || b.getAttribute("aria-label") === label);
/** "Edit X", "Archive X" and "Restore X" live in the card's "..." menu: open it by keyboard (jsdom has no PointerEvent), then pick the item. */
const click = async (label: string) => {
  const m = /^(Edit|Archive|Restore) (.+)$/.exec(label);
  if (m) {
    const trigger = button(`Actions for ${m[2]}`)!;
    await act(async () => { trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })); });
    const item = [...document.querySelectorAll('[role="menuitem"]')].find((i) => i.textContent === m[1])!;
    await act(async () => { item.dispatchEvent(new MouseEvent("click", { bubbles: true })); });
    await flush();
    return;
  }
  await act(async () => { button(label)!.dispatchEvent(new MouseEvent("click", { bubbles: true })); });
  await flush();
};
const text = () => document.body.textContent ?? "";
const field = (label: string) => document.querySelector<HTMLInputElement>(`#${CSS.escape([...document.querySelectorAll("label")].find((l) => l.textContent === label)!.htmlFor)}`)!;
const setValue = async (el: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement, value: string) => {
  let proto = HTMLInputElement.prototype;
  if (el instanceof HTMLSelectElement) proto = HTMLSelectElement.prototype as unknown as typeof proto;
  if (el instanceof HTMLTextAreaElement) proto = HTMLTextAreaElement.prototype as unknown as typeof proto;
  await act(async () => {
    Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(el, value);
    el.dispatchEvent(new Event(el instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }));
  });
};
const titles = () => [...document.querySelectorAll<HTMLInputElement>("input")].filter((i) => /^Task \d+ title$/.test(document.querySelector(`label[for="${CSS.escape(i.id)}"]`)?.textContent ?? "")).map((i) => i.value);

describe("People > HR templates", () => {
  it("the templates page replaces the placeholder and lists Standard joining with the Starter badge, its version and task count", async () => {
    serve();
    mount(createElement(PeopleTemplatesPage));
    await flush();
    expect(text()).toContain("Standard joining");
    expect(text()).toContain("Starter");
    expect(text()).toContain("Version 3 · 2 tasks");
    expect(text()).not.toContain("Coming soon");
    expect(src("pages/People.tsx")).not.toContain("ComingSoon");
    expect(text()).not.toContain("tpl-1");
  });

  it("the Person field shows only for HR, IT, Finance and Admin owners", async () => {
    serve();
    mount(createElement(PeopleTemplatesPage));
    await flush();
    await click("Edit Standard joining");
    expect(text()).toContain("Task 1 person"); // IT
    expect(text()).not.toContain("Task 2 person"); // The person
    await setValue(field("Task 2 owner"), "MANAGER");
    expect(text()).not.toContain("Task 2 person");
    await setValue(field("Task 2 owner"), "FINANCE");
    expect(text()).toContain("Task 2 person");
    expect(text()).toContain("Leave empty to put it in HR's unassigned list.");
  });

  it("the document select never offers a MEDICAL or POLICY_ACK type, and keeps an archived type only because the template already holds it", async () => {
    serve();
    mount(createElement(PeopleTemplatesPage));
    await flush();
    await click("Edit Standard joining");
    const options = [...field("Task 1 needs a document").querySelectorAll("option")].map((o) => o.textContent);
    expect(options).toContain("PAN card");
    expect(options).not.toContain("Fitness certificate");
    expect(options).not.toContain("Policy acknowledgement");
    expect(options).toContain("Old archived card"); // archived, but this template already holds it
    expect(field("Task 2 needs a document").value).toBe("11111111-1111-4111-8111-111111111111");
  });

  it("Move up and Move down reorder tasks, and the saved body sends them in that order", async () => {
    serve();
    put.mockResolvedValue({ data: detail() });
    mount(createElement(PeopleTemplatesPage));
    await flush();
    await click("Edit Standard joining");
    expect(titles()).toEqual(["Prepare the laptop", "Share your PAN card"]);
    await click("Move task 2 up");
    expect(titles()).toEqual(["Share your PAN card", "Prepare the laptop"]);
    await click("Save template");
    expect(put).toHaveBeenCalledTimes(1);
    const body = put.mock.calls[0][1];
    expect(put.mock.calls[0][0]).toContain("/hr/checklist-templates/tpl-1");
    expect(body.tasks.map((t: { title: string }) => t.title)).toEqual(["Share your PAN card", "Prepare the laptop"]);
  });

  it("Add task stops at 50; an offset of 366 shows the shared message; Save is disabled while sending", async () => {
    serve();
    let release: (v: unknown) => void = () => {};
    put.mockImplementation(() => new Promise((r) => { release = r; }));
    mount(createElement(PeopleTemplatesPage));
    await flush();
    await click("Edit Standard joining");
    for (let i = 0; i < 48; i++) await act(async () => { button("Add task")!.dispatchEvent(new MouseEvent("click", { bubbles: true })); });
    expect(button("Add task")!.hasAttribute("disabled")).toBe(true);
    expect(text()).toContain("A template can have at most 50 tasks.");
    await click("Save template");
    expect(put).not.toHaveBeenCalled(); // blank titles
    expect(text()).toContain("Enter a task title of 3 to 120 characters.");
    for (let i = 3; i <= 50; i++) await setValue(field(`Task ${i} title`), `Extra task ${i}`);
    await setValue(field("Task 1 days from the join date"), "366");
    await click("Save template");
    expect(text()).toContain("Enter a number of days between -90 and 365.");
    expect(put).not.toHaveBeenCalled();
    await setValue(field("Task 1 days from the join date"), "365");
    await click("Save template");
    expect(put).toHaveBeenCalledTimes(1);
    expect(button("Saving...")!.hasAttribute("disabled")).toBe(true);
    await act(async () => { release({ data: detail() }); });
  }, 30_000);

  it("an edit shows the 'already started keep their tasks' line; a duplicate name shows the server message", async () => {
    serve();
    put.mockRejectedValue({ response: { status: 409, data: { code: "HR_CHECKLIST_TEMPLATE_EXISTS", message: "A template with this name already exists." } } });
    mount(createElement(PeopleTemplatesPage));
    await flush();
    await click("Edit Standard joining");
    expect(text()).toContain("Checklists already started keep their tasks. New checklists use this version.");
    await click("Save template");
    expect(text()).toContain("A template with this name already exists.");
  });

  it("a new template hides the edit line and posts to create; hidden characters are refused on the client", async () => {
    serve();
    post.mockResolvedValue({ data: detail() });
    mount(createElement(PeopleTemplatesPage));
    await flush();
    await click("New template");
    expect(text()).not.toContain("keep their tasks. New checklists");
    await setValue(field("Name"), "Contractor‮joining");
    await setValue(field("Task 1 title"), "Collect the badge");
    await click("Save template");
    expect(post).not.toHaveBeenCalled();
    await setValue(field("Name"), "Contractor joining");
    await click("Save template");
    expect(post).toHaveBeenCalledTimes(1);
    expect(post.mock.calls[0][1]).toMatchObject({ kind: "ONBOARDING", name: "Contractor joining" });
  });

  it("archive posts archived true and restore posts archived false", async () => {
    serve(true, [tpl(), tpl({ id: "tpl-2", name: "Old joining", archived: true, seeded: false })]);
    post.mockResolvedValue({ data: tpl() });
    mount(createElement(PeopleTemplatesPage));
    await flush();
    await click("Archive Standard joining");
    // Archive asks first (Cancel / Archive); nothing is posted until it is confirmed.
    expect(post).not.toHaveBeenCalled();
    expect(text()).toContain("Archive this template?");
    await click("Archive");
    expect(post.mock.calls[0][1]).toEqual({ archived: true });
    await click("Restore Old joining");
    expect(post.mock.calls[1][1]).toEqual({ archived: false });
  });

  it("onboarding off: the banner shows and Edit, Archive and New template are hidden", async () => {
    serve(false);
    mount(createElement(PeopleTemplatesPage));
    await flush();
    expect(text()).toContain("Onboarding is switched off, so checklists are read-only.");
    expect(text()).toContain("Standard joining");
    expect(button("New template")).toBeUndefined();
    expect(button("Actions for Standard joining")).toBeUndefined();
  });

  it("shows an error state with Try again when the list fails", async () => {
    get.mockImplementation(async (url: string) => {
      if (url.endsWith("/hr/status")) return { data: status() };
      throw new Error("boom");
    });
    mount(createElement(PeopleTemplatesPage));
    await flush();
    expect(text()).toContain("Could not load templates.");
    expect(button("Try again")).toBeDefined();
  });

  it("App.tsx keeps people/templates behind HR_CONFIG without RequireHrms", () => {
    const app = src("App.tsx");
    const at = app.indexOf('path: "people/templates"');
    const line = app.slice(at, app.indexOf("\n", at));
    expect(line).toContain("permissions.HR_CONFIG");
    expect(line).not.toContain("RequireHrms");
  });
});
