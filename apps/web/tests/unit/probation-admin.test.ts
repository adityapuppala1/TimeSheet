// @vitest-environment jsdom
/** HRMS phase 5 Task 7: HR's probation view. Invented data only. */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ProbationAdminView } from "../../src/components/attendance/Probation";
import { canManageProbation } from "../../src/lib/attendance-analytics";
import { useAuthStore } from "../../src/store/auth";

const get = vi.fn();
const post = vi.fn();
vi.mock("../../src/services/api", () => ({ api: { get: (...a: unknown[]) => get(...a), post: (...a: unknown[]) => post(...a) }, fileUrl: () => null }));
vi.mock("../../src/components/ui/date-picker", () => ({
  DatePicker: ({ id, value, onChange }: { id: string; value: string; onChange: (v: string) => void }) => createElement("input", { id, value, onChange: (e: { target: { value: string } }) => onChange(e.target.value) })
}));
vi.mock("../../src/components/attendance/WorkFromHome", () => ({ useProbationEnabled: () => true }));

const person = (over: Record<string, unknown> = {}) => ({
  userId: "u-asha", name: "Asha Test", email: "asha@example.test", employeeCode: null, designation: null, department: null, employmentType: null, managerName: "Ravi Test",
  joinDate: "2026-10-01", confirmedAt: null, endDate: "2027-01-12", defaultEnd: "2027-01-12", extended: false, status: "ON_PROBATION",
  hrms: { pendingExtension: false, reviews: { submitted: 2, open: 1, overdue: 0, latest: { recommendation: "EXTEND", rating: 3, final: false } } }, ...over
});
const personView = (can: boolean, recommendation = "TERMINATE") => ({
  subject: { id: "u-asha", name: "Asha Test", avatarUrl: null }, manager: null, joinDate: "2026-10-01", endDate: "2027-01-12", extended: false, status: "ON_PROBATION", pendingExtension: false,
  can: { submit: can, requestExtension: true, confirm: true },
  checkpoints: [
    { checkpointDays: 30, dueOn: "2026-10-31", final: false, state: "submitted", daysToDue: -40, review: { id: "r1", checkpointDays: 30, dueOn: "2026-10-31", final: false, rating: 2, recommendation, strengths: "Line one\nLine two", improvements: "Be punctual", reviewer: { id: "m1", name: "Ravi Test", avatarUrl: null }, submittedAt: "2026-11-02T10:00:00Z" } },
    { checkpointDays: 90, dueOn: "2027-01-12", final: true, state: "open", daysToDue: 3, review: null }
  ]
});

let root: Root | undefined;
let rows = [person()];
let core = true;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  rows = [person()];
  core = true;
  get.mockReset();
  post.mockReset();
  post.mockResolvedValue({ data: {} });
  useAuthStore.setState({ user: { id: "hr1", role: "HR", permissions: ["hr:view", "hr:manage"] } as never });
  get.mockImplementation(async (url: string) => {
    if (url.endsWith("/hr/status")) return { data: { entitled: { core: true }, enabled: { core }, documentStorageMb: 0, hasChangeRequests: false } };
    if (url.includes("/hr/probation/people/")) return { data: personView(true) };
    return { data: { months: 3, reminderDays: 7, counts: { overdue: 0, due: 0, onProbation: 1, unknown: 0 }, people: rows } };
  });
});
afterEach(() => {
  if (root) act(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = "";
});
const flush = async () => { for (let i = 0; i < 6; i++) await act(async () => { await new Promise((r) => setTimeout(r, 5)); }); };
async function mount() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(createElement(QueryClientProvider, { client: qc }, createElement(MemoryRouter, null, createElement(ProbationAdminView)))));
  await flush();
}
const button = (label: string) => [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === label) as HTMLButtonElement | undefined;
const click = async (el: Element | undefined) => { await act(async () => { el!.dispatchEvent(new MouseEvent("click", { bubbles: true })); }); await flush(); };
const typeInto = async (el: HTMLTextAreaElement, value: string) => {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
};
const text = () => document.body.textContent ?? "";

describe("canManageProbation", () => {
  it("SUPER_ADMIN and ADMIN by role; HR through hr:manage; MANAGER and EMPLOYEE never", () => {
    expect(canManageProbation({ role: "SUPER_ADMIN", permissions: [] })).toBe(true);
    expect(canManageProbation({ role: "ADMIN", permissions: [] })).toBe(true);
    expect(canManageProbation({ role: "HR", permissions: ["hr:manage"] })).toBe(true);
    expect(canManageProbation({ role: "HR", permissions: ["hr:view"] })).toBe(false);
    expect(canManageProbation({ role: "MANAGER", permissions: ["tickets:view"] })).toBe(false);
    expect(canManageProbation({ role: "EMPLOYEE", permissions: [] })).toBe(false);
  });
});

describe("the Probation view with People (HR) on", () => {
  it("rows show the review summary for hr:view and nothing of the reviews for an ADMIN", async () => {
    await mount();
    expect(text()).toContain("2 of 3 reviews in · Recommends: Extend");
    act(() => root?.unmount());
    root = undefined;
    document.body.innerHTML = "";
    useAuthStore.setState({ user: { id: "a1", role: "ADMIN", permissions: [] } as never });
    rows = [person({ hrms: { pendingExtension: false, reviews: null } })];
    await mount();
    expect(text()).not.toContain("reviews in");
    expect(button("Reviews")).toBeUndefined();
  });
  it("an hr:view viewer on probation sees no Reviews button and no review summary on their own row (D4, final review B1)", async () => {
    // Even if a summary came through for the viewer's own row (re-cased id), it is not shown; Asha's row still is.
    rows = [person({ userId: "HR1", name: "Hal Test", hrms: { pendingExtension: false, reviews: { submitted: 1, open: 0, overdue: 0, latest: { recommendation: "TERMINATE", rating: 1, final: false } } } }), person()];
    await mount();
    expect(text()).not.toContain("Recommends: End employment");
    expect(text()).toContain("2 of 3 reviews in · Recommends: Extend");
    const reviewButtons = [...document.querySelectorAll("table button")].filter((b) => b.textContent?.trim() === "Reviews");
    expect(reviewButtons).toHaveLength(1);
    expect(reviewButtons[0].closest("tr")!.textContent).toContain("Asha Test");
  });
  it("an HR user's Request extension sends { endDate, reason } and shows 'Sent for approval'; an ADMIN sees 'Extensions are requested by HR.'", async () => {
    await mount();
    await click(button("Request extension"));
    expect(text()).toContain("The approver reads this. Asha Test doesn't.");
    expect(text()).toContain("Reason (for the approver)");
    await typeInto(document.querySelector("[role=dialog] textarea")!, "Needs more time");
    const date = document.querySelector<HTMLInputElement>("[role=dialog] #prob-end")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(date, "2027-02-01");
      date.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await click(button("Send for approval"));
    expect(post.mock.calls[0]).toEqual(["/hr/probation/people/u-asha/extension-requests", { endDate: "2027-02-01", reason: "Needs more time" }]);
    expect(text()).not.toContain("Reason (for the approver)");
  });
  it("an ADMIN without hr:manage sees 'Extensions are requested by HR.' and no Request extension", async () => {
    useAuthStore.setState({ user: { id: "a1", role: "ADMIN", permissions: [] } as never });
    await mount();
    expect(text()).toContain("Extensions are requested by HR.");
    expect(button("Request extension")).toBeUndefined();
  });
  it("the 'requested by HR' line shows once, not per row", async () => {
    useAuthStore.setState({ user: { id: "a1", role: "ADMIN", permissions: [] } as never });
    rows = [person(), person({ userId: "u-b", name: "Bela Test" })];
    await mount();
    expect(text().split("Extensions are requested by HR.").length - 1).toBe(1);
  });
  it("a confirm refused with PROBATION_EXTENSION_PENDING or 429 shows the fixed text", async () => {
    await mount();
    post.mockRejectedValueOnce({ response: { status: 409, data: { code: "PROBATION_EXTENSION_PENDING" } } });
    await click(button("Confirm"));
    await click(button("Confirm probation"));
    expect(text()).toContain("An extension is waiting for approval. Reject or cancel it in HR approvals before confirming.");
    post.mockRejectedValueOnce({ response: { status: 429, data: {} } });
    await click(button("Confirm probation"));
    expect(text()).toContain("Too many changes in a minute.");
  });
  it("HR can open the Reviews of a confirmed person, with no Confirm", async () => {
    rows = [person({ status: "CONFIRMED", confirmedAt: "2026-12-01" })];
    await mount();
    expect(button("Reviews")).toBeDefined();
    expect(button("Confirm")).toBeUndefined();
  });
  it("a pending extension shows the badge and disables Confirm and Request extension with the reason", async () => {
    rows = [person({ hrms: { pendingExtension: true, reviews: null } })];
    await mount();
    expect(text()).toContain("Extension waiting for approval");
    expect(text()).toContain("An extension is waiting for approval in HR approvals.");
    expect(button("Confirm")!.disabled).toBe(true);
    expect(button("Request extension")!.disabled).toBe(true);
  });
  it("the Confirm dialog warns when no review was submitted, and still confirms", async () => {
    rows = [person({ hrms: { pendingExtension: false, reviews: { submitted: 0, open: 1, overdue: 0, latest: null } } })];
    await mount();
    await click(button("Confirm"));
    expect(text()).toContain("No probation review has been submitted yet.");
    await click(button("Confirm probation"));
    expect(post.mock.calls[0][0]).toBe("/attendance/probation/u-asha/confirm");
  });
  it("C5: a 409 PROBATION_FINAL_REVIEW_REQUIRED shows the message; an hr:approve user can confirm anyway with a reason, others cannot", async () => {
    const refuse = { response: { status: 409, data: { code: "PROBATION_FINAL_REVIEW_REQUIRED", message: "This probation was extended, so the final review is needed before confirming. Ask the reviewer to submit it, or confirm with an override and a reason." } } };
    post.mockRejectedValueOnce(refuse);
    await mount();
    await click(button("Confirm"));
    await click(button("Confirm probation"));
    expect(text()).toContain("This probation was extended, so the final review is needed before confirming.");
    expect(document.getElementById("prob-override")).toBeNull();
    expect(button("Confirm anyway")).toBeUndefined();
    act(() => root?.unmount());
    root = undefined;
    document.body.innerHTML = "";
    useAuthStore.setState({ user: { id: "hr1", role: "HR_ADMIN", permissions: ["hr:view", "hr:manage", "hr:approve"] } as never });
    post.mockReset();
    post.mockRejectedValueOnce(refuse).mockResolvedValueOnce({ data: {} });
    await mount();
    await click(button("Confirm"));
    await click(button("Confirm probation"));
    expect(document.getElementById("prob-override")).not.toBeNull();
    expect(button("Confirm anyway")!.disabled).toBe(true);
    await typeInto(document.getElementById("prob-override") as HTMLTextAreaElement, "Final review lost; manager on leave");
    await click(button("Confirm anyway"));
    expect(post.mock.calls[1]).toEqual(["/attendance/probation/u-asha/confirm", { overrideReason: "Final review lost; manager on leave" }]);
  });
  it("C5: the Confirm dialog says up front the final review is missing; an approver sees the override, others a disabled Confirm", async () => {
    const withFinal = (canOverrideFinalReview: boolean) => get.mockImplementation(async (url: string) => {
      if (url.endsWith("/hr/status")) return { data: { entitled: { core: true }, enabled: { core: true }, documentStorageMb: 0, hasChangeRequests: false } };
      if (url.includes("/hr/probation/people/")) return { data: { ...personView(true), finalReviewRequired: true, canOverrideFinalReview } };
      return { data: { months: 3, reminderDays: 7, counts: { overdue: 0, due: 0, onProbation: 1, unknown: 0 }, people: rows } };
    });
    withFinal(false);
    await mount();
    await click(button("Confirm"));
    expect(text()).toContain("The final review after the extension isn't in yet.");
    expect(document.getElementById("prob-override")).toBeNull();
    expect(button("Confirm probation")!.disabled).toBe(true);
    act(() => root?.unmount());
    root = undefined;
    document.body.innerHTML = "";
    withFinal(true);
    await mount();
    await click(button("Confirm"));
    expect(document.getElementById("prob-override")).not.toBeNull();
    await typeInto(document.getElementById("prob-override") as HTMLTextAreaElement, "Reviewer left the company");
    await click(button("Confirm anyway"));
    expect(post.mock.calls.at(-1)).toEqual(["/attendance/probation/u-asha/confirm", { overrideReason: "Reviewer left the company" }]);
  });
  it("the Reviews dialog lists checkpoints, a submitted review in full, and the phase 6 End employment note (the old D10 line is gone)", async () => {
    await mount();
    await click(button("Reviews"));
    const t = document.querySelector("[role=dialog]")!.textContent!;
    expect(t).toContain("30-day review");
    expect(t).toContain("Final review");
    expect(t).toContain("2 - Below expectations");
    expect(t).toContain("End their employment");
    expect(t).toContain("Be punctual");
    expect(t).toContain("By Ravi Test, 2 Nov 2026");
    expect(t).not.toContain("Ending employment isn't available in TimeSphere yet.");
    expect(t).toContain("Submitted");
    expect(t).not.toMatch(/u-asha|"r1"/);
  });
  it("Write review appears only when can.submit, and opens the review dialog for that checkpoint", async () => {
    await mount();
    await click(button("Reviews"));
    await click(button("Write review"));
    expect(document.body.textContent).toContain("Your recommendation");
    expect(document.body.textContent).toContain("Final review");
  });
  it("Write review is absent when can.submit is false", async () => {
    get.mockImplementation(async (url: string) => {
      if (url.endsWith("/hr/status")) return { data: { entitled: { core: true }, enabled: { core: true }, documentStorageMb: 0, hasChangeRequests: false } };
      if (url.includes("/hr/probation/people/")) return { data: personView(false, "CONFIRM") };
      return { data: { months: 3, reminderDays: 7, counts: { overdue: 0, due: 0, onProbation: 1, unknown: 0 }, people: rows } };
    });
    await mount();
    await click(button("Reviews"));
    expect(button("Write review")).toBeUndefined();
    expect(document.querySelector("[role=dialog]")!.textContent).not.toContain("Ending employment isn't available");
  });
});

describe("the Probation view with People (HR) off", () => {
  it("shows today's view: Extend, no review extras, and the old extend route", async () => {
    core = false;
    rows = [person({ hrms: undefined })];
    await mount();
    expect(text()).not.toContain("reviews in");
    expect(button("Reviews")).toBeUndefined();
    expect(button("Request extension")).toBeUndefined();
    await click(button("Extend"));
    expect(text()).toContain("Reason (required)");
    expect(text()).not.toContain("The approver reads this");
  });
  it("no visible text contains an id", async () => {
    await mount();
    expect(text()).not.toMatch(/u-asha/);
  });
});
