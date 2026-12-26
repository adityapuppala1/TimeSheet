// @vitest-environment jsdom
/** Phase 4b Task 9: the pre-joiner page, its documents and checklist cards, withdraw, convert. Invented data only. */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, createElement, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HrDocumentTypeView, HrDocumentView, HrPreJoinerConvertResult, HrPreJoinerView } from "@timesheet/shared";
import { PeopleOnboardingPersonPage } from "../../src/pages/PeopleOnboarding";
import { useAuthStore } from "../../src/store/auth";

const get = vi.fn();
const post = vi.fn();
const patch = vi.fn();
vi.mock("../../src/services/api", () => ({ api: { get: (...a: unknown[]) => get(...a), post: (...a: unknown[]) => post(...a), patch: (...a: unknown[]) => patch(...a) }, fileUrl: () => null }));

const ID = { pj: "pj-id-4c21", mgr: "mgr-id-88aa", user: "user-id-90bc", run: "run-id-31de", tpl: "3f2b8c1e-5a47-4d0e-9b6a-1c2d3e4f5a6b", doc: "doc-id-77f0" };
const view = (over: Partial<HrPreJoinerView> = {}): HrPreJoinerView => ({
  id: ID.pj, name: "Asha Test", status: "ACCEPTED", plannedJoinDate: "2027-01-19", joinState: "upcoming", daysToJoin: 12, designation: "Analyst", department: "Finance",
  employmentType: "FULL_TIME", manager: { id: ID.mgr, name: "Ravi Test", avatarUrl: null }, site: { id: "site-1", name: "Head office" }, checklist: null, documentsToCheck: 1, userId: null,
  personalEmail: "asha.personal@example.com", phone: "+91 90000 00000", acceptedAt: "2027-01-02T00:00:00.000Z", joinedAt: null, withdrawnAt: null, withdrawReason: null, retainUntil: null,
  seats: { limit: 10, used: 8, free: 2, acceptedWaiting: 1 },
  can: { edit: true, accept: false, withdraw: true, convert: true, startChecklist: true, uploadDocuments: true }, ...over
});
const dtype = (): HrDocumentTypeView => ({
  id: "t1", code: "PAN", name: "PAN card", category: "IDENTITY", description: null, uploadNotice: null, employeeCanUpload: true, requiresVerification: true, hasExpiry: false,
  maskedCopyOnly: false, sensitive: false, restricted: false, retentionYearsAfterExit: 8, archived: false
});
const ddoc = (over: Partial<HrDocumentView> = {}): HrDocumentView => ({
  id: ID.doc, userId: null, preJoinerId: ID.pj, type: { id: "t1", name: "PAN card", category: "IDENTITY", restricted: false, maskedCopyOnly: false }, status: "PENDING",
  fileName: "upload.pdf", mime: "application/pdf", sizeBytes: 820 * 1024, expiresOn: null, expiryState: "none", expiryDaysLeft: null, uploadedAt: "2027-01-03T00:00:00Z",
  uploadedBy: { id: "hr1", name: "Hema Test" }, decidedAt: null, decidedBy: null, rejectReason: null, deleted: false, purgePending: false, locked: false,
  can: { download: true, verify: true, reject: true, delete: true, requestPurge: true }, ...over
} as HrDocumentView);
const tpl = () => ({ id: ID.tpl, kind: "ONBOARDING", name: "Standard joining", description: null, version: 1, archived: false, seeded: true, taskCount: 5, updatedAt: "2027-01-01T00:00:00.000Z", can: { edit: false, archive: false, start: true } });
const converted = (sent = true): HrPreJoinerConvertResult => ({ preJoiner: view({ status: "JOINED", userId: ID.user }), userId: ID.user, checklistRunId: null, checklistStarted: true, documentsMoved: 1, inviteEmail: { sent } });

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
function mount(node: ReactElement, at = `/app/people/onboarding/${ID.pj}`) {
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
const status = (onboarding = true) => ({ entitled: { core: true, onboarding: true, documents: true }, enabled: { core: true, onboarding, documents: true }, documentStorageMb: 0, hasChangeRequests: false });
const serve = (opts: { pj?: HrPreJoinerView; onboarding?: boolean; docs?: HrDocumentView[] } = {}) =>
  get.mockImplementation(async (url: string) => {
    if (url.endsWith("/hr/status")) return { data: status(opts.onboarding ?? true) };
    if (url.endsWith(`/hr/pre-joiners/${ID.pj}/documents`)) return { data: opts.docs ?? [] };
    if (url.endsWith(`/hr/pre-joiners/${ID.pj}`)) return { data: opts.pj ?? view() };
    if (url.endsWith("/hr/documents/types")) return { data: [dtype(), { ...dtype(), id: "t2", code: null, name: "Passport" }] };
    if (url.endsWith("/hr/checklist-templates")) return { data: [tpl()] };
    throw new Error(`unexpected ${url}`);
  });
const page = () => createElement(Routes, null, createElement(Route, { path: "/app/people/onboarding/:preJoinerId", element: createElement(PeopleOnboardingPersonPage) }));
const button = (label: string) => [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === label || b.getAttribute("aria-label") === label);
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
const fillConvert = async () => {
  await typeInto("Work email", "asha.test@example.com");
  await typeInto("Employee ID", "E-1001");
};

/** The names in a card's "More actions" menu, opened by keyboard (jsdom has no PointerEvent). */
const menuNames = async (name: string) => {
  await act(async () => {
    button(`More actions for ${name}`)!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
  const names = [...document.querySelectorAll('[role="menuitem"]')].map((i) => i.getAttribute("aria-label"));
  await act(async () => {
    document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  });
  return names;
};

describe("the pre-joiner page", () => {
  it("the page shows the contact card with the personal-details help, and the actions follow can.*", async () => {
    serve();
    mount(page());
    await flush();
    expect(text()).toContain("Asha Test");
    expect(text()).toContain("Contact (HR only)");
    expect(text()).toContain("Personal details. Don't copy them into notes or tasks.");
    expect(text()).toContain("asha.personal@example.com");
    expect(text()).toContain("Joins 19 Jan 2027 (in 12 days)");
    expect(document.querySelector(`a[href="/app/people/${ID.mgr}"]`)?.textContent).toBe("Ravi Test");
    expect(button("Edit")).toBeDefined();
    expect(button("Withdraw")).toBeDefined();
    expect(button("Convert to employee")).toBeDefined();
    expect(button("Mark offer accepted")).toBeUndefined();
    act(() => root?.unmount());
    document.body.innerHTML = "";
    serve({ pj: view({ status: "OFFERED", seats: null, can: { edit: true, accept: true, withdraw: false, convert: false, startChecklist: false, uploadDocuments: false } }) });
    mount(page());
    await flush();
    expect(button("Mark offer accepted")).toBeDefined();
    expect(button("Withdraw")).toBeUndefined();
    expect(button("Convert to employee")).toBeUndefined();
    expect(button("Start joining checklist")).toBeUndefined();
  });

  it("ACCEPTED shows the seat line, and 'No seat is free' when free is 0, with Convert still enabled", async () => {
    serve();
    mount(page());
    await flush();
    expect(text()).toContain("Converting uses 1 seat. 2 of 10 seats are free.");
    act(() => root?.unmount());
    document.body.innerHTML = "";
    serve({ pj: view({ seats: { limit: 10, used: 10, free: 0, acceptedWaiting: 1 } }) });
    mount(page());
    await flush();
    expect(text()).toContain("No seat is free. Free one before converting.");
    expect((button("Convert to employee") as HTMLButtonElement).disabled).toBe(false);
  });

  it("the withdraw dialog lists the four reasons and the 180-day line; WITHDRAWN shows Kept until in UTC with the counsel note", async () => {
    serve();
    mount(page());
    await flush();
    await click("Withdraw");
    expect([...document.querySelectorAll("[role=dialog] option")].map((o) => o.textContent)).toEqual([
      "Choose a reason", "They declined the offer", "We withdrew the offer", "They didn't join", "Another reason"
    ]);
    expect(text()).toContain("Their joining checklist stops. Their record and documents are kept for 180 days, then removed.");
    post.mockResolvedValue({ data: view({ status: "WITHDRAWN" }) });
    const select = document.querySelector("[role=dialog] select") as HTMLSelectElement;
    await act(async () => {
      select.value = "DECLINED_OFFER";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await act(async () => { [...document.querySelectorAll("[role=dialog] button")].find((b) => b.textContent?.trim() === "Withdraw")!.dispatchEvent(new MouseEvent("click", { bubbles: true })); });
    await flush();
    expect(post).toHaveBeenCalledWith(`/hr/pre-joiners/${ID.pj}/withdraw`, { reason: "DECLINED_OFFER" });
    act(() => root?.unmount());
    document.body.innerHTML = "";
    serve({ pj: view({ status: "WITHDRAWN", seats: null, withdrawnAt: "2027-01-10T23:30:00.000Z", withdrawReason: "NO_SHOW", retainUntil: "2027-07-09", personalEmail: null, phone: null }) });
    mount(page());
    await flush();
    expect(text()).toContain("Withdrawn on 10 Jan 2027 (They didn't join). Kept until 9 Jul 2027. Confirm this period with your counsel.");
    expect(button("Convert to employee")).toBeUndefined();
  });

  it("JOINED shows Open their person page and no other action", async () => {
    serve({ pj: view({ status: "JOINED", userId: ID.user, joinedAt: "2027-01-19T00:00:00.000Z", seats: null, personalEmail: null, phone: null, can: { edit: false, accept: false, withdraw: false, convert: false, startChecklist: false, uploadDocuments: false } }) });
    mount(page());
    await flush();
    expect(text()).toContain("Joined on 19 Jan 2027.");
    // The status says it once; the date badge would say "Joined" again.
    expect([...document.querySelectorAll("*")].filter((e) => e.childElementCount === 0 && e.textContent === "Joined")).toHaveLength(1);
    expect(document.querySelector(`a[href="/app/people/${ID.user}"]`)?.textContent).toBe("Open their person page");
    for (const l of ["Edit", "Mark offer accepted", "Withdraw", "Convert to employee", "Start joining checklist", "Upload a document"]) expect(button(l)).toBeUndefined();
    // The run moved to the account at conversion: never "No joining checklist was started." (final review NIT 3).
    expect(text()).toContain("Any joining checklist moved to their account when they joined.");
    expect(text()).not.toContain("No joining checklist was started.");
  });

  it("the documents card uses the pre-joiner owner: upload, verify and reject follow can; there is no purge action and no self mode", async () => {
    serve({ docs: [ddoc()] });
    mount(page(), `/app/people/onboarding/${ID.pj}#documents`);
    await flush();
    expect(get.mock.calls.some((c) => String(c[0]).endsWith(`/hr/pre-joiners/${ID.pj}/documents`))).toBe(true);
    expect(text()).toContain("PAN card");
    expect(button("Upload a document")).toBeDefined();
    expect(button("Verify PAN card")).toBeDefined();
    const more = await menuNames("PAN card");
    expect(more).toContain("Don't accept PAN card");
    expect(more).not.toContain("Request deletion for good of PAN card");
    post.mockResolvedValue({ data: ddoc({ status: "VERIFIED" }) });
    await click("Verify PAN card");
    expect(post).toHaveBeenCalledWith(`/hr/documents/${ID.doc}/verify`, {});
    act(() => root?.unmount());
    document.body.innerHTML = "";
    serve({ docs: [ddoc({ can: { download: true, verify: false, reject: false, delete: false, requestPurge: false } })], pj: view({ can: { edit: true, accept: false, withdraw: true, convert: true, startChecklist: true, uploadDocuments: false } }) });
    mount(page());
    await flush();
    expect(button("Upload a document")).toBeUndefined();
    expect(button("Verify PAN card")).toBeUndefined();
    expect(await menuNames("PAN card")).toEqual(["Download PAN card"]);
  });

  it("Start joining checklist sends { templateId, preJoinerId } and shows the Unassigned line", async () => {
    serve();
    post.mockResolvedValue({ data: { id: ID.run } });
    mount(page());
    await flush();
    expect(text()).toContain("Due dates count from Asha Test's planned join date. Tasks for Asha Test wait in HR's Unassigned list until they join.");
    await click("Start joining checklist");
    expect(document.querySelector("[role=dialog]")?.textContent).toContain("Tasks for Asha Test wait in HR's Unassigned list until they join.");
    await click("Start checklist");
    expect(post).toHaveBeenCalledWith("/hr/checklists", { templateId: ID.tpl, preJoinerId: ID.pj });
  });

  it("an open checklist shows its progress and links to the run, with no Start button", async () => {
    serve({ pj: view({ checklist: { runId: ID.run, progress: { done: 4, total: 11, overdue: 0 } } }) });
    mount(page());
    await flush();
    expect(text()).toContain("4 of 11 done");
    expect(document.querySelector(`a[href="/app/people/checklists/${ID.run}"]`)).not.toBeNull();
    expect(button("Start joining checklist")).toBeUndefined();
  });
});

describe("the convert dialog", () => {
  it("sends workEmail, employeeCode, joinDate and the template only when there is no open run; Convert sends once on a double click", async () => {
    serve();
    post.mockResolvedValue({ data: converted() });
    mount(page());
    await flush();
    await click("Convert to employee");
    expect(text()).toContain("This creates an Employee account for Asha Test, emails a link to choose a password to the work address, moves 0 documents and the joining checklist to the account, and uses 1 seat.".replace("0 documents and the joining checklist", "0 documents"));
    expect(document.querySelector("[role=dialog] input[type=password]")).toBeNull();
    expect((document.querySelector("[role=dialog] input[type=date]") as HTMLInputElement).value).toBe("2027-01-19");
    await fillConvert();
    const convert = button("Convert")!;
    await act(async () => {
      convert.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      convert.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    await flush();
    expect(post).toHaveBeenCalledTimes(1);
    expect(post).toHaveBeenCalledWith(`/hr/pre-joiners/${ID.pj}/convert`, { workEmail: "asha.test@example.com", employeeCode: "E-1001", joinDate: "2027-01-19", workPhone: null, templateId: ID.tpl });
    expect(text()).toContain("Asha Test is now an employee.");
    expect(document.querySelector(`a[href="/app/people/${ID.user}"]`)?.textContent).toBe("Open their person page");
    expect(text()).not.toContain("Forgot password");
  });

  it("with an open run, no template is shown or sent", async () => {
    serve({ pj: view({ checklist: { runId: ID.run, progress: { done: 1, total: 3, overdue: 0 } } }) });
    post.mockResolvedValue({ data: converted() });
    mount(page());
    await flush();
    await click("Convert to employee");
    expect(document.querySelector("[role=dialog] select")).toBeNull();
    expect(text()).toContain("and the joining checklist to the account");
    await fillConvert();
    await click("Convert");
    expect(post.mock.calls[0]?.[1]).not.toHaveProperty("templateId");
  });

  it("with a finished (DONE) run the view reports, no Start button, no template shown or sent: conversion re-owns it (final review SHOULD-FIX 1)", async () => {
    serve({ pj: view({ checklist: { runId: ID.run, progress: { done: 3, total: 3, overdue: 0 } }, can: { edit: true, accept: false, withdraw: true, convert: true, startChecklist: false, uploadDocuments: true } }) });
    post.mockResolvedValue({ data: converted() });
    mount(page());
    await flush();
    expect(text()).toContain("3 of 3 done");
    expect(button("Start joining checklist")).toBeUndefined();
    await click("Convert to employee");
    expect(document.querySelector("[role=dialog] select")).toBeNull();
    await fillConvert();
    await click("Convert");
    expect(post.mock.calls[0]?.[1]).not.toHaveProperty("templateId");
  });

  it("a 402 HR_PRE_JOINER_NO_SEAT and a 409 HR_PRE_JOINER_EMAIL_TAKEN show the server message (Review Focus 2)", async () => {
    serve();
    mount(page());
    await flush();
    await click("Convert to employee");
    await fillConvert();
    post.mockRejectedValueOnce({ response: { status: 402, data: { code: "HR_PRE_JOINER_NO_SEAT", message: "No seat is free for this organisation." } } });
    await click("Convert");
    expect(document.querySelector("[role=dialog] [role=alert]")?.textContent).toBe("No seat is free for this organisation.");
    post.mockRejectedValueOnce({ response: { status: 409, data: { code: "HR_PRE_JOINER_EMAIL_TAKEN", message: "This work email already belongs to an account." } } });
    await click("Convert");
    expect(document.querySelector("[role=dialog] [role=alert]")?.textContent).toBe("This work email already belongs to an account.");
    expect(button("Convert")).toBeDefined();
  });

  it("a success with inviteEmail.sent false shows the Forgot password line", async () => {
    serve();
    post.mockResolvedValue({ data: converted(false) });
    mount(page());
    await flush();
    await click("Convert to employee");
    await fillConvert();
    await click("Convert");
    expect(text()).toContain("The email didn't go out. Ask them to use Forgot password on the sign-in page.");
  });

  it("the convert dialog checks the work email with the shared message before sending", async () => {
    serve();
    mount(page());
    await flush();
    await click("Convert to employee");
    await typeInto("Work email", "not-an-email");
    await typeInto("Employee ID", "E-1");
    await click("Convert");
    expect(post).not.toHaveBeenCalled();
    expect(document.querySelector("[role=dialog] [role=alert]")).not.toBeNull();
  });
});

describe("read-only and no ids", () => {
  it("onboarding off: the banner shows and every write control is hidden", async () => {
    serve({ onboarding: false });
    mount(page());
    await flush();
    expect(text()).toContain("Onboarding is switched off, so joiners are read-only.");
    for (const l of ["Edit", "Mark offer accepted", "Withdraw", "Convert to employee", "Start joining checklist"]) expect(button(l)).toBeUndefined();
  });

  it("no visible text contains an id", async () => {
    serve({ docs: [ddoc()], pj: view({ checklist: { runId: ID.run, progress: { done: 1, total: 3, overdue: 0 } } }) });
    mount(page());
    await flush();
    await click("Convert to employee");
    for (const id of Object.values(ID)) expect(text()).not.toContain(id);
  });
});
