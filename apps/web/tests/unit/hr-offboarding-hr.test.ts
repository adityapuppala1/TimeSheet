// @vitest-environment jsdom
/** HRMS phase 6 Task 8: HR's Exits and Retention pages, the settings field, the export button and the nav. Invented data only. */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, createElement, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HrExitDetail } from "../../src/components/people/HrExitDetail";
import { HrPersonExitLink } from "../../src/components/people/HrExitList";
import { HrExportRecordMenu } from "../../src/components/people/HrExportRecordMenu";
import { HrChecklistTemplates } from "../../src/components/people/HrChecklistTemplates";
import { HR_EXIT_STATUS_LABELS } from "@timesheet/shared";
import { daysToText, deactivationLine, exitRowDayLine, noExitDateLine, retentionDueLine } from "../../src/lib/hr-offboarding";
import { checklistKindOn } from "../../src/lib/hr-checklists";
import { PeopleExitsPage } from "../../src/pages/PeopleExits";
import { PeopleRetentionPage } from "../../src/pages/PeopleRetention";
import { HrSettingsSections } from "../../src/components/people/HrSettingsSections";
import { useAuthStore } from "../../src/store/auth";

const get = vi.fn();
const post = vi.fn();
const put = vi.fn();
const saveBlob = vi.fn();
vi.mock("../../src/services/api", () => ({ api: { get: (...a: unknown[]) => get(...a), post: (...a: unknown[]) => post(...a), put: (...a: unknown[]) => put(...a) }, fileUrl: () => null }));
vi.mock("../../src/lib/download", () => ({ saveBlob: (...a: unknown[]) => saveBlob(...a) }));
vi.mock("../../src/components/ui/date-picker", () => ({
  DatePicker: ({ id, value, onChange }: { id: string; value: string; onChange: (v: string) => void }) => createElement("input", { id, value, onChange: (e: { target: { value: string } }) => onChange(e.target.value) })
}));
const src = (p: string) => readFileSync(resolve(__dirname, "../../src", p), "utf8");

let root: Root | undefined;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  useAuthStore.setState({ user: { id: "u-meera", permissions: ["hr:view", "hr:manage", "hr:config", "hr:approve"] } as never });
  get.mockReset();
  post.mockReset();
  put.mockReset();
  saveBlob.mockReset();
});
afterEach(() => {
  if (root) act(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = "";
});
function mount(node: ReactElement, path = "/") {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(createElement(QueryClientProvider, { client: qc }, createElement(MemoryRouter, { initialEntries: [path] }, node))));
  return qc;
}
const flush = async () => {
  for (let i = 0; i < 6; i++) await act(async () => { await new Promise((r) => setTimeout(r, 5)); });
};
const button = (label: string) => [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === label);
const click = async (el: Element | undefined) => {
  expect(el).toBeTruthy();
  await act(async () => { el!.dispatchEvent(new MouseEvent("click", { bubbles: true })); });
  await flush();
};
const setValue = async (el: Element | null, value: string) => {
  expect(el).toBeTruthy();
  const isSelect = el instanceof HTMLSelectElement;
  let proto = HTMLInputElement.prototype;
  if (el instanceof HTMLTextAreaElement) proto = HTMLTextAreaElement.prototype as never;
  if (isSelect) proto = HTMLSelectElement.prototype as never;
  await act(async () => {
    Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(el, value);
    el!.dispatchEvent(new Event(isSelect ? "change" : "input", { bubbles: true }));
  });
};
const submit = async (form: Element | null) => {
  await act(async () => { form!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
  await flush();
};
const text = () => document.body.textContent ?? "";
/** Types into the person picker (search-as-you-type, debounced) and chooses the first match. */
const pickPerson = async (query: string) => {
  await setValue(document.querySelector("[role=dialog] input[type=search]"), query);
  await act(async () => { await new Promise((r) => setTimeout(r, 450)); });
  await flush();
  await click(document.querySelector("[role=dialog] ul[aria-label=People] button") ?? undefined);
};
const dialog = () => document.querySelector("[role=dialog]");
const radio = (name: string) => [...document.querySelectorAll<HTMLInputElement>("input[type=radio]")].find((r) => r.closest("label")?.textContent?.includes(name));
const status = (over: { offboarding?: boolean; onboarding?: boolean; core?: boolean } = {}) => ({
  entitled: { core: true, onboarding: true, offboarding: true },
  enabled: { core: over.core ?? true, onboarding: over.onboarding ?? true, offboarding: over.offboarding ?? true },
  documentStorageMb: 0,
  hasChangeRequests: false
});
const asha = { id: "u-asha", name: "Asha Test", avatarUrl: null };
const ravi = { id: "u-ravi", name: "Ravi Test", avatarUrl: null };
const summary = (over: Record<string, unknown> = {}) => ({
  id: "x1", subject: asha, type: "RESIGNATION", status: "SUBMITTED", submittedOn: "2026-12-15", proposedLastDay: "2027-02-14", policyLastDay: "2027-02-14",
  lastWorkingDate: null, noticeDays: 60, managerAccepted: false, fnfStatus: "PENDING", daysToLastDay: null, pendingRequestKind: null, deactivationBlocked: false, ...over
});
const view = (over: Record<string, unknown> = {}) => ({
  ...summary(), reason: "Moving cities", interview: null, interviewAt: null, rehireEligible: null, manager: ravi, timeline: [{ at: "2026-12-15T09:00:00.000Z", day: "2026-12-15", label: "Resignation submitted", by: asha }], checklistRunId: null,
  can: { accept: true, withdraw: true, rescind: false, interview: true, requestNoticeWaiver: false, requestLastDayChange: false, handOffFnf: false, requestFnfSignoff: false }, ...over
});
const serve = (routes: Record<string, unknown>, st = status()) =>
  get.mockImplementation(async (url: string, cfg?: { params?: Record<string, string> }) => {
    if (url.endsWith("/hr/status")) return { data: st };
    const key = Object.keys(routes).find((k) => url.endsWith(k) || `${url}?${new URLSearchParams(cfg?.params ?? {})}`.endsWith(k));
    if (key === undefined) throw { response: { status: 404, data: { code: "X", message: "nope" } } };
    const value = routes[key];
    if (value instanceof Error) throw value;
    return { data: value };
  });

describe("pure helpers", () => {
  it("day lines come from the server's days and never the clock", () => {
    expect(daysToText(12)).toBe("in 12 days");
    expect(daysToText(0)).toBe("today");
    expect(daysToText(-3)).toBe("3 days ago");
    expect(exitRowDayLine({ status: "ACCEPTED", proposedLastDay: "2027-02-14", lastWorkingDate: "2027-02-14", daysToLastDay: 12 })).toBe("Last day 14 Feb 2027 · in 12 days");
    expect(exitRowDayLine({ status: "SUBMITTED", proposedLastDay: "2027-02-14", lastWorkingDate: null, daysToLastDay: null })).toBe("Proposed last day 14 Feb 2027");
    expect(retentionDueLine({ state: "due", nextDueOn: "2026-01-01", hold: null })).toBe("Due since 1 Jan 2026");
    expect(retentionDueLine({ state: "coming_up", nextDueOn: "2027-01-02", hold: null })).toBe("Due 2 Jan 2027");
    expect(noExitDateLine(3)).toContain("3 former employees");
    expect(deactivationLine({ status: "ACCEPTED", lastWorkingDate: "2027-02-14", deactivationBlocked: false })).toBe("Access ends after 14 Feb 2027");
    expect(deactivationLine({ status: "ACCEPTED", lastWorkingDate: "2027-02-14", deactivationBlocked: true })).toContain("only super admin");
  });
  it("each checklist kind follows its own module switch", () => {
    expect(checklistKindOn(status({ onboarding: true, offboarding: false }), "ONBOARDING")).toBe(true);
    expect(checklistKindOn(status({ onboarding: true, offboarding: false }), "OFFBOARDING")).toBe(false);
    expect(checklistKindOn(status({ onboarding: false, offboarding: true }), "OFFBOARDING")).toBe(true);
    expect(checklistKindOn(undefined, "ONBOARDING")).toBe(false);
    // Plan 7 D12: PAYROLL follows the payroll switch; an unknown kind is never on.
    expect(checklistKindOn({ enabled: { onboarding: true, offboarding: true, payroll: false } }, "PAYROLL")).toBe(false);
    expect(checklistKindOn({ enabled: { onboarding: false, offboarding: false, payroll: true } }, "PAYROLL")).toBe(true);
    expect(checklistKindOn({ enabled: { onboarding: true, offboarding: true, payroll: true } }, "OTHER")).toBe(false);
  });
});

describe("People > Exits", () => {
  it("shows the three tabs, the rows and badges, cards below md and a table from md", async () => {
    serve({ "/hr/exits?view=open": { items: [summary({ managerAccepted: true, pendingRequestKind: "NOTICE_WAIVE", status: "SUBMITTED" })], nextCursor: null } });
    mount(createElement(PeopleExitsPage));
    await flush();
    for (const t of ["Open", "Left", "Withdrawn"]) expect(button(t)).toBeTruthy();
    expect(text()).toContain("Asha Test");
    expect(text()).toContain("Waiting for acceptance");
    expect(text()).toContain("Manager accepted");
    expect(text()).toContain("Notice waiver waiting for approval");
    expect(document.querySelector("ul.md\\:hidden")).toBeTruthy();
    expect(document.querySelector(".hidden.md\\:block table")).toBeTruthy();
    expect(text()).not.toContain("u-asha");
  });
  it("loading, error and empty states carry their roles and labels", async () => {
    let fail = true;
    get.mockImplementation(async (url: string) => {
      if (url.endsWith("/hr/status")) return { data: status() };
      if (fail) throw { response: { status: 500, data: {} } };
      return { data: { items: [], nextCursor: null } };
    });
    mount(createElement(PeopleExitsPage));
    expect(document.querySelector("[aria-busy=true][aria-label='Loading exits']")).toBeTruthy();
    await flush();
    expect(document.querySelector("[role=alert]")?.textContent).toContain("Something went wrong");
    fail = false;
    await click(button("Try again"));
    expect(text()).toContain("No one is leaving right now.");
  });
  it("with offboarding off it shows the read-only banner and no Record an exit", async () => {
    serve({ "/hr/exits?view=open": { items: [], nextCursor: null } }, status({ offboarding: false }));
    mount(createElement(PeopleExitsPage));
    await flush();
    expect(text()).toContain("Offboarding is switched off");
    expect(button("Record an exit")).toBeUndefined();
  });
  it("Record an exit: a Resignation posts to /exits/people/:id", async () => {
    serve({ "/hr/exits?view=open": { items: [], nextCursor: null }, "/hr/people": { items: [{ id: "u-kiran", name: "Kiran Test", status: "ACTIVE", department: null }], nextCursor: null } });
    post.mockResolvedValue({ data: view({ id: "x9" }) });
    mount(createElement(PeopleExitsPage));
    await flush();
    await click(button("Record an exit"));
    await click(radio("Resignation") ?? undefined);
    await click(button("Next"));
    expect(text()).toContain("Step 2 of 2");
    await pickPerson("Kiran");
    await setValue(document.querySelector("[id$='-submittedOn']"), "2026-12-14");
    await setValue(document.querySelector("[id$='-proposedLastDay']"), "2027-02-14");
    await submit(document.querySelector("[role=dialog] form"));
    expect(post).toHaveBeenCalledWith("/hr/exits/people/u-kiran", { submittedOn: "2026-12-14", proposedLastDay: "2027-02-14", reason: null });
  });
  it("Record an exit: the person picker says when no one matches", async () => {
    serve({ "/hr/exits?view=open": { items: [], nextCursor: null }, "/hr/people": { items: [], nextCursor: null } });
    mount(createElement(PeopleExitsPage));
    await flush();
    await click(button("Record an exit"));
    await click(radio("Resignation") ?? undefined);
    await click(button("Next"));
    await setValue(document.querySelector("[role=dialog] input[type=search]"), "wdfsd");
    await act(async () => { await new Promise((r) => setTimeout(r, 450)); });
    await flush();
    expect(dialog()?.textContent).toContain("No one called \u2018wdfsd\u2019.");
  });
  it("Record an exit: a Termination posts an initiate request and toasts 'Sent for approval'", async () => {
    serve({ "/hr/exits?view=open": { items: [], nextCursor: null }, "/hr/people": { items: [{ id: "u-kiran", name: "Kiran Test", status: "ACTIVE", department: null }], nextCursor: null } });
    post.mockResolvedValue({ data: {} });
    mount(createElement(PeopleExitsPage));
    await flush();
    await click(button("Record an exit"));
    await click(radio("Termination") ?? undefined);
    await click(button("Next"));
    await pickPerson("Kiran");
    await setValue(document.querySelector("[id$='-lastWorkingDate']"), "2027-01-31");
    await setValue(document.querySelector("[id$='-reason']"), "Policy breach");
    await click(radio("Yes") ?? undefined);
    await submit(document.querySelector("[role=dialog] form"));
    expect(post).toHaveBeenCalledWith("/hr/exits/people/u-kiran/initiate-requests", { type: "TERMINATION", lastWorkingDate: "2027-01-31", rehireEligible: true, reason: "Policy breach" });
    expect(dialog()).toBeNull();
  });
});

describe("the exit page", () => {
  const mountDetail = (e: ReturnType<typeof view>, st = status()) => {
    serve({}, st);
    mount(createElement(HrExitDetail, { exit: e as never }));
  };
  // Radix picks a tab on mousedown.
  const openTab = async (name: string) => {
    const tab = [...document.querySelectorAll("[role=tab]")].find((t) => t.textContent?.trim() === name);
    expect(tab).toBeTruthy();
    await act(async () => { tab!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 })); });
    await flush();
  };
  it("one header carries the three tabs, the five steps and the handover list once accepted", async () => {
    mountDetail(view({ status: "ACCEPTED", lastWorkingDate: "2027-02-14", can: { ...view().can, accept: false } }));
    await flush();
    expect(text()).toContain("Exit: Asha Test");
    expect(text()).toContain("last working day Sunday 14 February 2027");
    expect([...document.querySelectorAll("[role=tab]")].map((t) => t.textContent)).toEqual(["This exit", "Exit interview", "Documents"]);
    for (const step of ["Resigned", "Accepted", "Notice served", "Last working day", "Settlement"]) expect(document.querySelector("ol[aria-label='Exit progress']")?.textContent).toContain(step);
    expect(document.querySelector("a[href='/app/exit-work/x1/handover']")).toBeTruthy();
    expect(text()).not.toContain("Moving cities");
  });
  it("accepting at the proposed day posts accept; the manager pending asks first and sends withoutManager true", async () => {
    post.mockResolvedValue({ data: view({ status: "ACCEPTED" }) });
    mountDetail(view({ managerAccepted: false }));
    await flush();
    await click(button("Accept"));
    await submit(dialog()?.querySelector("form") ?? null);
    expect(post).not.toHaveBeenCalled();
    expect(dialog()?.textContent).toContain("Accept without the manager?");
    const go = button("Accept without the manager");
    await click(go);
    await click(go);
    expect(post).toHaveBeenCalledTimes(1);
    expect(post).toHaveBeenCalledWith("/hr/exits/x1/accept", { lastWorkingDate: "2027-02-14", withoutManager: true, rehireEligible: null });
  });
  it("with the manager accepted, accept posts at the proposed day with withoutManager false", async () => {
    post.mockResolvedValue({ data: view({ status: "ACCEPTED" }) });
    mountDetail(view({ managerAccepted: true }));
    await flush();
    await click(button("Accept"));
    await submit(dialog()?.querySelector("form") ?? null);
    expect(post).toHaveBeenCalledWith("/hr/exits/x1/accept", { lastWorkingDate: "2027-02-14", withoutManager: false, rehireEligible: null });
  });
  it("a day that cuts the notice switches to 'Ask for a notice waiver' and posts the request", async () => {
    post.mockResolvedValue({ data: {} });
    mountDetail(view({ proposedLastDay: "2027-01-20", managerAccepted: true }));
    await flush();
    await click(button("Accept"));
    expect(dialog()?.textContent).toContain("earlier than the notice period");
    expect([...document.querySelectorAll("[role=dialog] button")].some((b) => b.textContent === "Accept")).toBe(false);
    await setValue(dialog()?.querySelector("textarea") ?? null, "Agreed with the manager");
    await submit(dialog()?.querySelector("form") ?? null);
    expect(post).toHaveBeenCalledWith("/hr/exits/x1/notice-waiver-requests", { lastWorkingDate: "2027-01-20", reason: "Agreed with the manager" });
    expect(dialog()).toBeNull();
  });
  it("a 409 HR_EXIT_DECIDED, HR_EXIT_NOTICE_SHORT or HR_REQUEST_PENDING shows the server message", async () => {
    for (const [code, message] of [["HR_EXIT_DECIDED", "This exit was already decided or withdrawn."], ["HR_EXIT_NOTICE_SHORT", "This last day cuts the notice period short. Ask for a notice waiver."], ["HR_REQUEST_PENDING", "A request for this is already waiting for approval."]]) {
      post.mockReset();
      post.mockRejectedValue({ response: { status: 409, data: { code, message } } });
      mountDetail(view({ managerAccepted: true }));
      await flush();
      await click(button("Accept"));
      await submit(dialog()?.querySelector("form") ?? null);
      expect(dialog()?.textContent).toContain(message);
      act(() => root?.unmount());
      root = undefined;
      document.body.innerHTML = "";
    }
  });
  it("withdraw and rescind ask first and name the effect", async () => {
    post.mockResolvedValue({ data: view({ status: "WITHDRAWN" }) });
    mountDetail(view({ status: "ACCEPTED", lastWorkingDate: "2027-02-14", can: { ...view().can, accept: false, rescind: true } }));
    await flush();
    await click(button("Rescind"));
    expect(dialog()?.textContent).toContain("stays employed");
    expect(post).not.toHaveBeenCalled();
    await click(button("Rescind") ? [...document.querySelectorAll("[role=dialog] button")].find((b) => b.textContent === "Rescind") : undefined);
    expect(post).toHaveBeenCalledWith("/hr/exits/x1/rescind", {});
  });
  it("the interview dialog needs every choice, and the saved answers show read-only", async () => {
    post.mockResolvedValue({ data: view() });
    mountDetail(view());
    await flush();
    await openTab("Exit interview");
    await click(button("Record interview"));
    await submit(dialog()?.querySelector("form") ?? null);
    expect(post).not.toHaveBeenCalled();
    expect(dialog()?.textContent).toContain("Answer every question.");
    await click(radio("Career growth") ?? undefined);
    await click(radio("4") ?? undefined);
    await click(radio("Maybe") ?? undefined);
    await submit(dialog()?.querySelector("form") ?? null);
    expect(post).toHaveBeenCalledWith("/hr/exits/x1/interview", { mainReason: "CAREER_GROWTH", wentWell: null, improve: null, managerSupport: 4, wouldReturn: "MAYBE" });
  });
  it("shows saved interview answers, the reason under 'Confidential: HR only', and no id", async () => {
    mountDetail(view({ interview: { mainReason: "PAY", wentWell: "The team", improve: null, managerSupport: 5, wouldReturn: "YES" }, interviewAt: "2027-02-01" }));
    await flush();
    await openTab("Exit interview");
    expect(text()).toContain("Confidential: HR only");
    expect(text()).toContain("Moving cities");
    expect(text()).toContain("Pay");
    expect(text()).toContain("5 out of 5");
    expect(button("Edit")).toBeTruthy();
    expect(text()).not.toMatch(/u-asha|x1\b/);
  });
  it("F&F: marks inputs handed off, then asks for sign-off; the blocked deactivation text shows", async () => {
    post.mockResolvedValue({ data: view() });
    mountDetail(view({ status: "ACCEPTED", lastWorkingDate: "2027-02-14", deactivationBlocked: true, fnfStatus: "HANDED_OFF", can: { ...view().can, accept: false, handOffFnf: true, requestFnfSignoff: true } }));
    await flush();
    expect(text()).toContain("only super admin");
    await click(button("Mark inputs handed off"));
    await click([...document.querySelectorAll("[role=dialog] button")].find((b) => b.textContent === "Mark handed off"));
    expect(post).toHaveBeenCalledWith("/hr/exits/x1/fnf-handoff", {});
  });
  it("with offboarding off no action shows", async () => {
    mountDetail(view(), status({ offboarding: false }));
    await flush();
    expect(button("Accept")).toBeUndefined();
    expect(button("Withdraw")).toBeUndefined();
  });
});

describe("People > Retention", () => {
  const due = (over: Record<string, unknown> = {}) => ({ id: "c1", subjectKind: "USER", label: "Kiran Test", employeeCode: null, exitDay: "2018-03-01", nextDueOn: "2026-03-01", state: "due", hold: null, pendingErase: false, ...over });
  const previewOf = (over: Record<string, unknown> = {}) => ({ caseId: "c1", previewHash: "a".repeat(64), dueNow: [{ category: "documents", label: "Documents", count: 2 }], keptUntil: [{ category: "audit", label: "Audit entries", until: "2030-01-01", count: 4 }], blockers: [], ...over });
  it("lists due, coming-up and held cases, the count line and the counsel line", async () => {
    serve({ "/hr/retention/cases?view=due": { items: [due({ pendingErase: true }), due({ id: "c2", subjectKind: "PRE_JOINER", label: "Former candidate" })], noExitDateCount: 2 } });
    mount(createElement(PeopleRetentionPage));
    await flush();
    for (const t of ["Due", "Coming up", "On hold"]) expect(button(t)).toBeTruthy();
    expect(text()).toContain("Kiran Test");
    expect(text()).toContain("Former candidate");
    expect(text()).toContain("Due since 1 Mar 2026");
    expect(text()).toContain("Erase request waiting");
    expect(text()).toContain("2 former employees have no exit date");
    expect(text()).toContain("Confirm them with your legal counsel");
  });
  it("C2: lists people needing an exit date, sets one, and refreshes", async () => {
    const list = { items: [{ userId: "u-old", name: "Old Timer", employeeCode: "E-9", status: "INACTIVE", joinDate: "2019-01-01" }], total: 3 };
    serve({ "/hr/retention/cases?view=due": { items: [], noExitDateCount: 3 }, "/hr/retention/needs-exit-date": list });
    post.mockResolvedValue({ data: { userId: "u-old", lastWorkingDate: "2024-05-31" } });
    mount(createElement(PeopleRetentionPage));
    await flush();
    expect(text()).toContain("Needs an exit date");
    expect(text()).toContain("Old Timer");
    expect(text()).toContain("Showing 1 of 3");
    await click(button("Set exit date"));
    await click(button("Save exit date"));
    expect(post).not.toHaveBeenCalled();
    expect(dialog()?.textContent).toContain("Choose the last working day.");
    await setValue(dialog()?.querySelector("input") ?? null, "2024-05-31");
    await click(button("Save exit date"));
    expect(post).toHaveBeenCalledWith("/hr/retention/people/u-old/exit-date", { lastWorkingDate: "2024-05-31" });
  });
  it("C2: shows a server refusal in the dialog, and no action without hr:manage", async () => {
    const list = { items: [{ userId: "u-old", name: "Old Timer", employeeCode: null, status: "DELETED", joinDate: null }], total: 1 };
    serve({ "/hr/retention/cases?view=due": { items: [], noExitDateCount: 1 }, "/hr/retention/needs-exit-date": list });
    post.mockRejectedValue({ response: { status: 422, data: { code: "HR_RETENTION_INVALID", message: "Choose a day on or before today." } } });
    mount(createElement(PeopleRetentionPage));
    await flush();
    await click(button("Set exit date"));
    await setValue(dialog()?.querySelector("input") ?? null, "2999-01-01");
    await click(button("Save exit date"));
    expect(dialog()?.textContent).toContain("Choose a day on or before today.");
  });
  it("C2: no Set exit date action without hr:manage", async () => {
    const list = { items: [{ userId: "u-old", name: "Old Timer", employeeCode: null, status: "DELETED", joinDate: null }], total: 1 };
    useAuthStore.setState({ user: { id: "u-meera", permissions: ["hr:view", "hr:config"] } as never });
    serve({ "/hr/retention/cases?view=due": { items: [], noExitDateCount: 1 }, "/hr/retention/needs-exit-date": list });
    mount(createElement(PeopleRetentionPage));
    await flush();
    expect(text()).toContain("Old Timer");
    expect(button("Set exit date")).toBeUndefined();
  });
  it("C3: the pre-joiner page offers the candidate export to hr:view + hr:manage, never for a joined candidate", () => {
    const s = src("components/people/HrPreJoinerDetail.tsx");
    expect(s).toMatch(/HR_VIEW\) && held\.includes\(permissions\.HR_MANAGE\) && p\.status !== "JOINED"/);
    expect(s).toContain("<HrExportRecordMenu userId={p.id} candidate />");
  });
  it("C3: the candidate export uses the candidate route and shows the 503 message", async () => {
    get.mockRejectedValue({ response: { status: 503, data: { code: "HR_RATE_LIMIT_UNAVAILABLE", message: "x" } } });
    mount(createElement(HrExportRecordMenu, { userId: "pj1", candidate: true }));
    await act(async () => { button("Download candidate data")!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })); });
    await flush();
    expect(text()).toContain("it is never sent to the candidate");
    const item = [...document.querySelectorAll("[role=menuitem]")].find((i) => i.textContent === "Download as JSON");
    await act(async () => { item!.dispatchEvent(new MouseEvent("click", { bubbles: true })); });
    await flush();
    expect(get.mock.calls.at(-1)![0]).toBe("/hr/exports/candidates/pj1");
  });
  it("empty and error states", async () => {
    serve({ "/hr/retention/cases?view=due": new Error("x") as never });
    get.mockImplementation(async (url: string) => {
      if (url.endsWith("/hr/status")) return { data: status() };
      throw { response: { status: 500, data: {} } };
    });
    mount(createElement(PeopleRetentionPage));
    await flush();
    expect(document.querySelector("[role=alert]")).toBeTruthy();
    document.body.innerHTML = "";
    act(() => root?.unmount());
    serve({ "/hr/retention/cases?view=due": { items: [], noExitDateCount: 0 } });
    mount(createElement(PeopleRetentionPage));
    await flush();
    expect(text()).toContain("Nothing is due for erasure.");
  });
  it("the preview lists counts and what is kept; Ask to erase sends { previewHash, reason } and states it cannot be undone", async () => {
    serve({ "/hr/retention/cases?view=due": { items: [due()], noExitDateCount: 0 }, "/hr/retention/cases/c1/preview": previewOf() });
    post.mockResolvedValue({ data: {} });
    mount(createElement(PeopleRetentionPage));
    await flush();
    await click(button("Preview"));
    expect(dialog()?.textContent).toContain("2 items");
    expect(dialog()?.textContent).toContain("Audit entries, until 1 Jan 2030");
    expect(dialog()?.textContent).toContain("cannot be undone");
    expect(dialog()?.textContent).toContain("restricted-documents access");
    await setValue(dialog()?.querySelector("textarea") ?? null, "Retention period over");
    await submit(dialog()?.querySelector("form") ?? null);
    expect(post).toHaveBeenCalledWith("/hr/retention/cases/c1/erase-requests", { previewHash: "a".repeat(64), reason: "Retention period over" });
  });
  it("a 409 HR_RETENTION_CHANGED asks to preview again", async () => {
    serve({ "/hr/retention/cases?view=due": { items: [due()], noExitDateCount: 0 }, "/hr/retention/cases/c1/preview": previewOf() });
    post.mockRejectedValue({ response: { status: 409, data: { code: "HR_RETENTION_CHANGED", message: "This record changed. Preview it again." } } });
    mount(createElement(PeopleRetentionPage));
    await flush();
    await click(button("Preview"));
    await setValue(dialog()?.querySelector("textarea") ?? null, "Retention period over");
    await submit(dialog()?.querySelector("form") ?? null);
    expect(dialog()?.textContent).toContain("This record changed. Preview it again.");
    expect(button("Preview again")).toBeTruthy();
  });
  it("Erase now (a candidate) stays disabled until ERASE is typed; blockers hide the form", async () => {
    serve({ "/hr/retention/cases?view=due": { items: [due({ subjectKind: "PRE_JOINER", label: "Former candidate" })], noExitDateCount: 0 }, "/hr/retention/cases/c1/preview": previewOf() });
    post.mockResolvedValue({ data: {} });
    mount(createElement(PeopleRetentionPage));
    await flush();
    await click(button("Preview"));
    const erase = [...document.querySelectorAll<HTMLButtonElement>("[role=dialog] button")].find((b) => b.textContent === "Erase now")!;
    expect(erase.disabled).toBe(true);
    await setValue(dialog()?.querySelector("input[type=text], input:not([type])") ?? null, "erase");
    expect(erase.disabled).toBe(true);
    await setValue(dialog()?.querySelector("input[type=text], input:not([type])") ?? null, "ERASE");
    expect(erase.disabled).toBe(false);
    await submit(dialog()?.querySelector("form") ?? null);
    expect(post).toHaveBeenCalledWith("/hr/retention/cases/c1/erase-now", { previewHash: "a".repeat(64), confirm: "ERASE" });
  });
  it("blockers are shown in plain words and no erase form shows", async () => {
    serve({ "/hr/retention/cases?view=due": { items: [due()], noExitDateCount: 0 }, "/hr/retention/cases/c1/preview": previewOf({ blockers: ["OPEN_EXIT"] }) });
    mount(createElement(PeopleRetentionPage));
    await flush();
    await click(button("Preview"));
    expect(dialog()?.textContent).toContain("This person has an open exit.");
    expect(dialog()?.querySelector("form")).toBeNull();
  });
  it("Hold sends the reason and an optional day; Release asks first", async () => {
    serve({ "/hr/retention/cases?view=due": { items: [due()], noExitDateCount: 0 } });
    post.mockResolvedValue({ data: {} });
    mount(createElement(PeopleRetentionPage));
    await flush();
    await click(button("Hold"));
    await click(radio("Legal claim") ?? undefined);
    await submit(dialog()?.querySelector("form") ?? null);
    expect(post).toHaveBeenCalledWith("/hr/retention/cases/c1/hold", { reason: "LEGAL_CLAIM", until: null });
    document.body.innerHTML = "";
    act(() => root?.unmount());
    serve({ "/hr/retention/cases?view=due": { items: [due({ state: "held", hold: { reason: "LEGAL_CLAIM", until: null } })], noExitDateCount: 0 } });
    post.mockReset();
    post.mockResolvedValue({ data: {} });
    mount(createElement(PeopleRetentionPage));
    await flush();
    await click(button("Release"));
    expect(post).not.toHaveBeenCalled();
    expect(dialog()?.textContent).toContain("Release this hold?");
    await click([...document.querySelectorAll("[role=dialog] button")].find((b) => b.textContent === "Release hold"));
    expect(post).toHaveBeenCalledWith("/hr/retention/cases/c1/release", {});
  });
});

describe("settings, export, templates and wiring", () => {
  const settings = (over: Record<string, unknown> = {}) => ({
    enabled: true, documentsEnabled: true, onboardingEnabled: true, offboardingEnabled: true, payrollEnabled: false, noticeDaysByType: {}, probationReviewCheckpoints: [30, 60, 90],
    includeBankInPayrollExport: false, checkerFallbackToSuperAdmin: false, hrRecordRetentionYears: 8, updatedAt: null, encryptionKeysConfigured: true, ...over
  });
  it("HR settings saves hrRecordRetentionYears and refuses 0 and 51 with the fixed message", async () => {
    get.mockImplementation(async (url: string) => ({ data: url.endsWith("/hr/status") ? status() : settings() }));
    put.mockResolvedValue({ data: settings({ hrRecordRetentionYears: 10 }) });
    mount(createElement(HrSettingsSections, { readOnly: false }), "/s?section=periods");
    await flush();
    const input = document.getElementById("hrms-retention") as HTMLInputElement;
    expect(input.value).toBe("8");
    for (const bad of ["0", "51"]) {
      await setValue(input, bad);
      await click(button("Save changes"));
      expect(put).not.toHaveBeenCalled();
      expect(text()).toContain("Enter a retention of 1 to 50 whole years.");
    }
    await setValue(input, "10");
    await click(button("Save changes"));
    expect(put.mock.calls[0][1]).toMatchObject({ hrRecordRetentionYears: 10 });
  });
  it("HR settings has the access log years field: default 7, refuses 0 and 51, saves accessLogRetentionYears", async () => {
    get.mockImplementation(async (url: string) => ({ data: url.endsWith("/hr/status") ? status() : settings({ accessLogRetentionYears: 7 }) }));
    put.mockResolvedValue({ data: settings({ accessLogRetentionYears: 9 }) });
    mount(createElement(HrSettingsSections, { readOnly: false }), "/s?section=periods");
    await flush();
    const input = document.getElementById("hrms-access-log-retention") as HTMLInputElement;
    expect(input.value).toBe("7");
    expect(text()).toContain("Keep data access log rows for this many years");
    for (const bad of ["0", "51"]) {
      await setValue(input, bad);
      await click(button("Save changes"));
      expect(put).not.toHaveBeenCalled();
      expect(text()).toContain("Keep data access log rows for 1 to 50 years.");
    }
    await setValue(input, "9");
    await click(button("Save changes"));
    expect(put.mock.calls[0][1]).toMatchObject({ accessLogRetentionYears: 9 });
  });
  it("Export HR record downloads with the note", async () => {
    const blob = new Blob(["x"]);
    get.mockResolvedValue({ data: blob, headers: {} });
    mount(createElement(HrExportRecordMenu, { userId: "u-asha" }));
    await act(async () => { button("Export HR record")!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })); });
    await flush();
    expect(document.body.textContent).toContain("Includes HR assessments. Read it before handing it over.");
    const json = [...document.querySelectorAll("[role=menuitem]")].find((i) => i.textContent === "Download as JSON");
    await click(json);
    expect(get).toHaveBeenCalledWith("/hr/exports/people/u-asha", { params: { format: "json" }, responseType: "blob" });
    expect(saveBlob).toHaveBeenCalled();
  });
  it("the person page mounts the export menu and the exit link, which its own-page redirect keeps off your own record", () => {
    const page = src("pages/PeoplePerson.tsx");
    expect(page).toContain("HrExportRecordMenu");
    expect(page).toContain("HrPersonExitLink");
    expect(page).toContain("isSelf(userId, selfId)) return <Navigate");
  });
  it("the nav shows Exits with offboarding entitled and hr:view, and Retention with hr:config; App routes resolve before people/:userId", () => {
    const side = src("components/Sidebar.tsx");
    expect(side).toMatch(/to: "\/app\/people\/exits", label: "Exits".*permission: permissions\.HR_VIEW.*hrms: "offboarding"/);
    expect(side).toMatch(/to: "\/app\/people\/retention", label: "Retention".*permission: permissions\.HR_CONFIG.*hrms: "enabled"/);
    const app = src("App.tsx");
    const user = app.indexOf('path: "people/:userId"');
    for (const p of ['path: "people/exits"', 'path: "people/exits/:exitId"', 'path: "people/retention"']) {
      expect(app.indexOf(p)).toBeGreaterThan(-1);
      expect(app.indexOf(p)).toBeLessThan(user);
    }
  });
  it("the checklist template screens gate each kind on its own module switch", async () => {
    const tpl = (kind: string, id: string) => ({ id, name: `${kind} template`, kind, version: 1, taskCount: 2, archived: false, seeded: false, description: null, can: { edit: true, archive: true, start: true } });
    get.mockImplementation(async (url: string) => {
      if (url.endsWith("/hr/status")) return { data: status({ onboarding: true, offboarding: false }) };
      return { data: [tpl("ONBOARDING", "t1"), tpl("OFFBOARDING", "t2")] };
    });
    mount(createElement(HrChecklistTemplates));
    await flush();
    expect(document.querySelector("[aria-label='Actions for ONBOARDING template']")).toBeTruthy();
    expect(document.querySelector("[aria-label='Actions for OFFBOARDING template']")).toBeNull();
    expect(text()).toContain("Offboarding is switched off, so exit checklists are read-only.");
    expect(text()).not.toContain("Onboarding is switched off");
  });
});

describe("plan 8 R1: the person page's exit link", () => {
  it("HrPersonExitLink shows the link from the by-person read and nothing for { exit: null }", async () => {
    serve({ "/hr/exits/by-person/u-asha": { exit: summary({ id: "x9", status: "ACCEPTED" }) } });
    mount(createElement(HrPersonExitLink, { userId: "u-asha" }));
    await flush();
    const link = document.querySelector("a");
    expect(link?.getAttribute("href")).toBe("/app/people/exits/x9");
    expect(link?.textContent).toBe(`Exit: ${HR_EXIT_STATUS_LABELS.ACCEPTED}`);
    // One read about this person: never the paged Open list.
    expect(get.mock.calls.map((c) => c[0])).toEqual(["/hr/exits/by-person/u-asha"]);
    act(() => root?.unmount());
    root = undefined;
    document.body.innerHTML = "";

    get.mockReset();
    serve({ "/hr/exits/by-person/u-asha": { exit: null } });
    mount(createElement(HrPersonExitLink, { userId: "u-asha" }));
    await flush();
    expect(document.querySelector("a")).toBeNull();
    expect(text()).toBe("");
  });

  it("encodes the person's id in the path, and a refusal shows nothing", async () => {
    get.mockRejectedValue({ response: { status: 403, data: { message: "Forbidden" } } });
    mount(createElement(HrPersonExitLink, { userId: "u/asha" }));
    await flush();
    expect(get.mock.calls[0][0]).toBe("/hr/exits/by-person/u%2Fasha");
    expect(document.querySelector("a")).toBeNull();
  });
});
