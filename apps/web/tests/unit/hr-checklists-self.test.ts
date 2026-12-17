// @vitest-environment jsdom
/** Phase 4a Task 8: the pure checklist labels and the My tasks card on My work. Invented data only. */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, createElement, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HrChecklistTaskView, HrMyChecklistTask } from "@timesheet/shared";
import { HrMyTasksCard } from "../../src/components/people/HrMyTasksCard";
import { checklistServerMessage, documentStateLabel, dueLabel, ownerLabel, progressLabel, taskStatusLabel } from "../../src/lib/hr-checklists";
import { useAuthStore } from "../../src/store/auth";

const get = vi.fn();
const post = vi.fn();
vi.mock("../../src/services/api", () => ({ api: { get: (...a: unknown[]) => get(...a), post: (...a: unknown[]) => post(...a) }, fileUrl: () => null }));
const src = (p: string) => readFileSync(resolve(__dirname, "../../src", p), "utf8");

const task = (over: Partial<HrChecklistTaskView> = {}): HrChecklistTaskView => ({
  id: "t1", title: "Share your PAN card", description: "Upload a masked copy.", ownerRole: "EMPLOYEE", assignee: { id: "u1", name: "Asha Test", avatarUrl: null },
  assigneeInactive: false, dueDate: "2027-01-19", dueState: "upcoming", overdueDays: 0, status: "TODO", required: true, note: null, doneAt: null, doneBy: null,
  documentRequirement: null, can: { complete: true, block: true, unblock: false, skip: false, reopen: false, edit: false }, ...over
});
const mine = (over: Partial<HrChecklistTaskView> = {}): HrMyChecklistTask => ({ kind: "ONBOARDING", subject: { id: "u1", name: "Asha Test", avatarUrl: null }, task: task(over) });

let root: Root | undefined;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  useAuthStore.setState({ user: { id: "me1", permissions: [] } as never });
  get.mockReset();
  post.mockReset();
});
afterEach(() => {
  vi.useRealTimers();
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
const status = (core: boolean, onboarding = true, offboarding = false) => ({ entitled: { core: true, onboarding: true, offboarding: true }, enabled: { core, onboarding, offboarding }, documentStorageMb: 0, hasChangeRequests: false });
/** /hr/status plus the tasks. */
const serve = (items: HrMyChecklistTask[] | Error, core = true, onboarding = true, offboarding = false) =>
  get.mockImplementation(async (url: string) => {
    if (url.endsWith("/hr/status")) return { data: status(core, onboarding, offboarding) };
    if (items instanceof Error) throw items;
    return { data: { items } };
  });
const button = (label: string) => [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === label);
const click = async (label: string) => {
  await act(async () => { button(label)!.dispatchEvent(new MouseEvent("click", { bubbles: true })); });
  await flush();
};
const submitDialog = async () => {
  await act(async () => { document.querySelector<HTMLButtonElement>("[role=dialog] button[type=submit]")!.dispatchEvent(new MouseEvent("click", { bubbles: true })); });
  await flush();
};
const type = async (el: HTMLTextAreaElement, value: string) => {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
};

describe("pure helpers", () => {
  it("dueLabel covers overdue 1 and n days, today, upcoming in UTC, and done; it never reads the browser clock", () => {
    const base = { dueDate: "2027-01-19", overdueDays: 0 };
    const all = () => [
      dueLabel({ ...base, dueState: "overdue", overdueDays: 1 }),
      dueLabel({ ...base, dueState: "overdue", overdueDays: 4 }),
      dueLabel({ ...base, dueState: "today" }),
      dueLabel({ ...base, dueState: "upcoming" }),
      dueLabel({ ...base, dueState: "done" })
    ];
    const before = all();
    expect(before).toEqual([
      { text: "Overdue by 1 day", tone: "danger" }, { text: "Overdue by 4 days", tone: "danger" }, { text: "Due today", tone: "warning" },
      { text: "Due 19 Jan 2027", tone: "neutral" }, { text: "Done", tone: "success" }
    ]);
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2040-06-01T12:00:00Z"));
    expect(all()).toEqual(before);
    expect(taskStatusLabel("TODO")).toBe("To do");
    expect(taskStatusLabel("BLOCKED")).toBe("Blocked");
  });
  it("documentStateLabel and ownerLabel cover every state, an unassigned owner and an inactive assignee", () => {
    expect(documentStateLabel("missing")).toBe("Not on file yet");
    expect(documentStateLabel("uploaded")).toBe("Uploaded, waiting for HR");
    expect(documentStateLabel("verified")).toBe("Checked");
    expect(ownerLabel({ ownerRole: "IT", assignee: null, assigneeInactive: false })).toBe("Unassigned (IT)");
    expect(ownerLabel({ ownerRole: "MANAGER", assignee: { id: "x", name: "Ravi Test", avatarUrl: null }, assigneeInactive: false })).toBe("Ravi Test");
    expect(ownerLabel({ ownerRole: "MANAGER", assignee: { id: "x", name: "Ravi Test", avatarUrl: null }, assigneeInactive: true })).toBe("Ravi Test (no longer active)");
    expect(progressLabel({ done: 4, total: 11, overdue: 0 })).toBe("4 of 11 done");
    expect(progressLabel({ done: 4, total: 11, overdue: 2 })).toBe("4 of 11 done, 2 overdue");
  });
  it("checklistServerMessage uses the server message for HR_CHECKLIST codes, a fixed fallback otherwise", () => {
    const err = (status: number, code: string, message = "Server words.") => ({ response: { status, data: { code, message } } });
    expect(checklistServerMessage(err(422, "HR_CHECKLIST_ASSIGNEE_SUBJECT"))).toBe("Server words.");
    expect(checklistServerMessage(err(409, "HR_REQUEST_BUSY"))).toBe("Someone else is changing this right now. Try again in a few seconds.");
    expect(checklistServerMessage(err(500, "OTHER"), "Fallback.")).toBe("Fallback.");
    expect(checklistServerMessage(new Error("x"), "Fallback.")).toBe("Fallback.");
    // A pre-joiner start refused for a finished joining checklist (4b final review SHOULD-FIX 1); never a prototype key.
    expect(checklistServerMessage(err(422, "HR_PRE_JOINER_HAS_CHECKLIST"), "Fallback.")).toBe("This joiner already has a joining checklist.");
    expect(checklistServerMessage(err(422, "constructor"), "Fallback.")).toBe("Fallback.");
  });
});

describe("the My tasks card", () => {
  it("is absent at 0 items, on error and with core off, and lists tasks with the subject name and kind label otherwise", async () => {
    serve([]);
    mount(createElement(HrMyTasksCard));
    await flush();
    expect(document.querySelector("#hr-tasks")).toBeNull();
    act(() => root?.unmount());
    root = undefined;
    document.body.innerHTML = "";

    serve(new Error("boom"));
    mount(createElement(HrMyTasksCard));
    await flush();
    expect(document.querySelector("#hr-tasks")).toBeNull();
    act(() => root?.unmount());
    root = undefined;
    document.body.innerHTML = "";

    serve([mine()], false);
    mount(createElement(HrMyTasksCard));
    await flush();
    expect(document.querySelector("#hr-tasks")).toBeNull();
    act(() => root?.unmount());
    root = undefined;
    document.body.innerHTML = "";

    serve([mine()]);
    mount(createElement(HrMyTasksCard));
    await flush();
    const text = document.querySelector("#hr-tasks")!.textContent!;
    expect(text).toContain("Checklist tasks");
    expect(text).toContain("Tasks from HR checklists that are yours to do.");
    expect(text).toContain("Share your PAN card");
    expect(text).toContain("For Asha Test");
    expect(text).toContain("Joining checklist");
    expect(text).toContain("Due 19 Jan 2027");
    expect(text).not.toContain("u1");
  });

  it("a task that needs a document shows the state words and no link or file name (Review Focus 4)", async () => {
    serve([mine({ documentRequirement: { typeName: "PAN card", state: "verified" } })]);
    mount(createElement(HrMyTasksCard));
    await flush();
    const card = document.querySelector("#hr-tasks")!;
    expect(card.textContent).toContain("Document: PAN card: Checked");
    expect(card.querySelector("a")).toBeNull();
  });

  it("Mark done is disabled while sending; a double click sends once (Review Focus 3)", async () => {
    serve([mine()]);
    let release: () => void = () => {};
    post.mockImplementation(() => new Promise((res) => { release = () => res({ data: { task: task({ status: "DONE" }), runStatus: "OPEN" } }); }));
    mount(createElement(HrMyTasksCard));
    await flush();
    await click("Mark done");
    const save = document.querySelector<HTMLButtonElement>("[role=dialog] button[type=submit]")!;
    expect(save.textContent).toBe("Save");
    await act(async () => {
      save.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      save.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(post).toHaveBeenCalledTimes(1);
    expect(post.mock.calls[0][0]).toBe("/hr/checklist-tasks/t1/complete");
    expect(document.querySelector<HTMLButtonElement>("[role=dialog] button[type=submit]")!.disabled).toBe(true);
    await act(async () => { release(); });
    await flush();
  });

  it("Blocked needs a note of 3 characters; the note dialog shows the personal-details help", async () => {
    serve([mine()]);
    post.mockResolvedValue({ data: { task: task({ status: "BLOCKED" }), runStatus: "OPEN" } });
    mount(createElement(HrMyTasksCard));
    await flush();
    await click("Mark blocked");
    expect(document.body.textContent).toContain("Don't type personal details here.");
    const ta = document.querySelector<HTMLTextAreaElement>("[role=dialog] textarea")!;
    await type(ta, "ab");
    await submitDialog();
    expect(post).not.toHaveBeenCalled();
    expect(document.querySelector("[role=alert]")!.textContent).toContain("3 to 500");
    await type(document.querySelector<HTMLTextAreaElement>("[role=dialog] textarea")!, "Waiting for access");
    await submitDialog();
    expect(post).toHaveBeenCalledWith("/hr/checklist-tasks/t1/block", { note: "Waiting for access" });
  });

  it("a 409 HR_CHECKLIST_DOCUMENT_MISSING shows the server message and refetches", async () => {
    serve([mine()]);
    post.mockRejectedValue({ response: { status: 409, data: { code: "HR_CHECKLIST_DOCUMENT_MISSING", message: "This task needs the document on file and checked by HR first." } } });
    mount(createElement(HrMyTasksCard));
    await flush();
    const taskReads = () => get.mock.calls.filter((c) => String(c[0]).includes("checklist-tasks")).length;
    const before = taskReads();
    await click("Mark done");
    await submitDialog();
    expect(document.querySelector("[role=dialog] [role=alert]")!.textContent).toBe("This task needs the document on file and checked by HR first.");
    expect(taskReads()).toBeGreaterThan(before);
  });

  it("with onboarding off the rows are read-only: no buttons, and the banner shows", async () => {
    serve([mine()], true, false);
    mount(createElement(HrMyTasksCard));
    await flush();
    const card = document.querySelector("#hr-tasks")!;
    expect(card.querySelectorAll("button").length).toBe(0);
    expect(card.textContent).toContain("Onboarding is switched off, so checklists are read-only.");
  });

  it("each kind follows its own switch: onboarding on and offboarding off leaves only the exit row read-only, with the exit banner", async () => {
    serve([mine(), { ...mine(), kind: "OFFBOARDING", task: { ...mine().task, id: "t-off", title: "Return the laptop" } }], true, true, false);
    mount(createElement(HrMyTasksCard));
    await flush();
    const rows = [...document.querySelectorAll("#hr-tasks li")];
    expect(rows.length).toBe(2);
    expect(rows[0]!.querySelectorAll("button").length).toBeGreaterThan(0);
    expect(rows[1]!.querySelectorAll("button").length).toBe(0);
    const card = document.querySelector("#hr-tasks")!.textContent ?? "";
    expect(card).toContain("Offboarding is switched off, so exit checklists are read-only.");
    expect(card).not.toContain("Onboarding is switched off");
  });

  it("with onboarding off and offboarding on, the exit row stays writable", async () => {
    serve([{ ...mine(), kind: "OFFBOARDING" }], true, false, true);
    mount(createElement(HrMyTasksCard));
    await flush();
    const card = document.querySelector("#hr-tasks")!;
    expect(card.querySelectorAll("button").length).toBeGreaterThan(0);
    expect(card.textContent).not.toContain("switched off");
  });

  it("a 409 HR_CHECKLIST_TASK_CHANGED shows a plain message and refetches", async () => {
    serve([mine()]);
    post.mockRejectedValue({ response: { status: 409, data: { code: "HR_CHECKLIST_TASK_CHANGED", message: "This task changed. Reload and try again." } } });
    mount(createElement(HrMyTasksCard));
    await flush();
    const taskReads = () => get.mock.calls.filter((c) => String(c[0]).includes("checklist-tasks")).length;
    const before = taskReads();
    await click("Mark done");
    await submitDialog();
    expect(document.querySelector("[role=dialog] [role=alert]")!.textContent).toContain("changed by someone else");
    expect(taskReads()).toBeGreaterThan(before);
  });
});

describe("My work", () => {
  it("MyWork renders the card above the buckets with id hr-tasks", () => {
    const page = src("pages/MyWork.tsx");
    const card = page.indexOf("<HrMyTasksCard />");
    expect(card).toBeGreaterThan(0);
    expect(card).toBeLessThan(page.indexOf("{!failed"));
    expect(src("components/people/HrMyTasksCard.tsx")).toContain('id="hr-tasks"');
  });
});
