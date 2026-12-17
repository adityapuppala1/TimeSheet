// @vitest-environment jsdom
/** HRMS phase 7 Task 6: People > Payroll (month list, month page, lock dialogs, re-open, export) and its helpers. Invented data only. */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, createElement, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PayrollPendingPanel } from "../../src/components/attendance/PayrollPendingPanel";
import { PayrollPreviewTable } from "../../src/components/attendance/PayrollPreviewTable";
import { HrPayrollMonthList } from "../../src/components/people/HrPayrollMonthList";
import { HrPayrollMonthPage } from "../../src/components/people/HrPayrollMonthPage";
import { canLoadPayrollPreview, changeText, closesLockDialog, lockedLine, monthStateText, monthTitle, payrollServerMessage, waitingLine } from "../../src/lib/hr-payroll";
import { useAuthStore } from "../../src/store/auth";

const get = vi.fn();
const post = vi.fn();
const del = vi.fn();
const saveBlob = vi.fn();
const toastSuccess = vi.fn();
const toastError = vi.fn();
vi.mock("../../src/services/api", () => ({ api: { get: (...a: unknown[]) => get(...a), post: (...a: unknown[]) => post(...a), delete: (...a: unknown[]) => del(...a) }, fileUrl: () => null }));
vi.mock("../../src/lib/download", () => ({ saveBlob: (...a: unknown[]) => saveBlob(...a) }));
vi.mock("../../src/components/ui/toaster", () => ({ toast: { success: (...a: unknown[]) => toastSuccess(...a), error: (...a: unknown[]) => toastError(...a) } }));
const src = (p: string) => readFileSync(resolve(__dirname, "../../src", p), "utf8");

let root: Root | undefined;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  useAuthStore.setState({ user: { id: "u-meera", permissions: ["hr:view", "hr:payroll", "hr:approve"] } as never });
  for (const f of [get, post, del, saveBlob, toastSuccess, toastError]) f.mockReset();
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
  act(() => root!.render(createElement(QueryClientProvider, { client: qc }, createElement(MemoryRouter, { initialEntries: ["/"] }, node))));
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
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
  await act(async () => {
    Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(el, value);
    el!.dispatchEvent(new Event(el instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }));
  });
};
const submit = async (form: Element | null) => {
  await act(async () => { form!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
  await flush();
};
const text = () => document.body.textContent ?? "";
const status = (payroll = true) => ({ entitled: { core: true, payroll: true }, enabled: { core: true, payroll }, documentStorageMb: 0, hasChangeRequests: false });
const asha = { id: "u-asha", name: "Asha Test", avatarUrl: null };
const ravi = { id: "u-ravi", name: "Ravi Test", avatarUrl: null };
const summary = (over: Record<string, unknown> = {}) => ({
  month: "2026-11", state: "OPEN", over: true, version: null, lockedAt: null, lockedBy: null, people: 12, newPeople: 2, leavers: 1, checklist: { runId: "r1", done: 6, total: 9 }, waitingForCaller: false, ...over
});
const can = (over: Record<string, unknown> = {}) => ({ sendForLock: false, approveLock: false, sendBack: false, cancelRequest: false, askReopen: false, export: true, exportBank: false, viewChanges: false, ...over });
const monthView = (over: Record<string, unknown> = {}) => ({
  ...summary(), totals: { paidDays: 250.5, lopDays: 3, pendingItems: 0 },
  peopleCheck: { joined: [{ user: asha, employeeCode: "E-101", status: "NEW", joinDate: "2026-11-03", lastWorkingDate: null }], leaving: [{ user: ravi, employeeCode: "E-007", status: "LEAVER", joinDate: "2020-01-01", lastWorkingDate: "2026-11-28" }], inactiveWithoutLastDay: 2, withoutBankDetails: 1 },
  lockRequest: null, sentBack: null, reopenRequestId: null, versions: [], can: can(), approveRefusal: null, ...over
});
const request = (over: Record<string, unknown> = {}) => ({ requestedBy: ravi, requestedAt: "2026-12-01T09:00:00.000Z", force: false, note: "All checked", reviewHash: "a".repeat(64), stale: false, expired: false, daysWaiting: 3, ...over });
const report = (over: Record<string, unknown> = {}) => ({
  month: "2026-11", leaveYearClosed: false, generatedAt: "2026-12-01T00:00:00.000Z", rules: { absentIsUnpaid: false, workHours: false, lateMarks: false, lateness: false, attendance: true },
  pending: { total: 0, items: [] }, totals: { people: 1, payableDays: 20, lossOfPayDays: 0, absent: 0, paidLeave: 0, pendingItems: 0 }, rows: [], lock: { enabled: true, status: "OPEN" }, lockedSnapshot: null, ...over
});
const serve = (routes: Record<string, unknown>, st = status()) =>
  get.mockImplementation(async (url: string) => {
    if (url.endsWith("/hr/status")) return { data: st };
    const key = Object.keys(routes).find((k) => url.endsWith(k));
    if (key === undefined) throw { response: { status: 404, data: { code: "X", message: "nope" } } };
    const value = routes[key];
    if (value instanceof Error) throw value;
    return { data: value };
  });
const fail = (status: number, code: string, message: string) => ({ response: { status, data: { code, message } } });

describe("pure helpers", () => {
  it("titles, lines and badges are plain words from the server's facts", () => {
    expect(monthTitle("2026-11")).toBe("November 2026");
    expect(waitingLine(3)).toBe("Waiting 3 days");
    expect(waitingLine(1)).toBe("Waiting 1 day");
    expect(lockedLine({ lockedAt: "2026-12-03T10:00:00.000Z", lockedBy: { id: "u1", name: "Meera Rao", avatarUrl: null }, version: 2 })).toBe("Locked 3 Dec 2026 by Meera Rao · version 2");
    expect(monthStateText({ state: "OPEN", over: false })).toBe("Not over yet");
    expect(monthStateText({ state: "LOCK_REQUESTED", over: true })).toBe("Waiting for lock approval");
    expect(changeText({ key: "paidDays", before: 22, after: 21.5 })).toBe("Paid days 22 → 21.5");
  });
  it("shows the server's message for coded 4xx, a fixed text for a 5xx, and the too-many text for 429", () => {
    expect(payrollServerMessage(fail(409, "PAYROLL_CHANGED_SINCE_REVIEW", "The figures changed after this was sent for approval. Ask for it to be sent again."))).toContain("figures changed");
    expect(payrollServerMessage(fail(409, "PAYROLL_LOCK_REQUEST_EXPIRED", "Too old."))).toBe("Too old.");
    expect(payrollServerMessage(fail(403, "HR_PAYROLL_SELF_APPROVE", "Someone else must approve the lock you asked for."))).toBe("Someone else must approve the lock you asked for.");
    expect(payrollServerMessage(fail(500, "X", "stack trace here"))).toBe("Something went wrong. Try again.");
    expect(payrollServerMessage(fail(500, "HR_PAYROLL_FORBIDDEN", ""))).toBe("Payroll is run by HR in People > Payroll.");
    expect(payrollServerMessage({ response: { status: 429, data: {} } })).toContain("downloaded a lot");
    expect(closesLockDialog(fail(409, "PAYROLL_CHANGED_SINCE_REVIEW", "x"))).toBe(true);
    expect(closesLockDialog(fail(409, "PAYROLL_PENDING_ITEMS", "x"))).toBe(false);
  });
});

const withRequest = (over: Record<string, unknown> = {}) => monthView({ state: "LOCK_REQUESTED", lockRequest: request(), ...over });
async function openPage(v: Record<string, unknown>): Promise<void> {
  serve({ "/hr/payroll/2026-11": v, "/leave/payroll": report() });
  mount(createElement(HrPayrollMonthPage, { month: "2026-11" }));
  await flush();
}

describe("gap fixes B1/B2 and the new codes", () => {
  it("says plainly when no one can approve, and what to do", async () => {
    await openPage(withRequest({ approvers: { eligible: 0, viaFallback: false, none: true } }));
    expect(text()).toContain("No one can approve this: every approver's own figures changed.");
    expect(text()).toContain("Turn on \"Let a super admin approve\" in HR settings, or give the approver role to someone else.");
    expect(document.querySelector("[role=alert]")).toBeTruthy();
  });
  it("shows the fallback badge when only a super admin can approve, and nothing when regular approvers exist", async () => {
    await openPage(withRequest({ approvers: { eligible: 0, viaFallback: true, none: false } }));
    expect(text()).toContain("Fallback");
    expect(text()).toContain("Only a super admin can approve this (fallback).");
    act(() => root?.unmount());
    document.body.innerHTML = "";
    await openPage(withRequest({ approvers: { eligible: 2, viaFallback: false, none: false } }));
    expect(text()).not.toContain("super admin can approve");
    expect(text()).not.toContain("No one can approve");
  });
  it("highlights the viewer's own row in the people check and shows Your row with the changed warning", async () => {
    const me = { user: asha, employeeCode: "E-101", status: "NEW", joinDate: "2026-11-03", lastWorkingDate: null, isViewer: true };
    await openPage(monthView({
      peopleCheck: { joined: [me], leaving: [], inactiveWithoutLastDay: 0, withoutBankDetails: 0 },
      viewerRow: { ...me, paidDays: 20, lopDays: 1, changedSinceLastLock: true }
    }));
    expect(document.querySelectorAll('[data-viewer="true"]').length).toBe(2);
    expect(text()).toContain("Your row");
    expect(text()).toContain("You");
    expect(text()).toContain("Your figures changed since the last lock. Someone else must approve this lock.");
  });
  it("has no Your row when the viewer is not in the month", async () => {
    await openPage(monthView({ viewerRow: null }));
    expect(text()).not.toContain("Your row");
  });
  it("shows plain messages for the two new codes and the unavailable allowance", () => {
    expect(payrollServerMessage(fail(403, "HR_PAYROLL_LOCK_OWN_CHANGE", ""))).toBe("Your own payroll figures changed since the last lock. Someone else must approve this lock.");
    expect(payrollServerMessage(fail(409, "HR_NO_ELIGIBLE_CHECKER", ""))).toContain("No approver is free to decide this");
    expect(payrollServerMessage(fail(503, "HR_RATE_LIMIT_UNAVAILABLE", "x"))).toBe("We couldn't check your allowance just now. Try again in a moment.");
  });
});

describe("month list", () => {
  it("shows states, counts and 'Waiting for you', as cards and as a table", async () => {
    serve({ "/hr/payroll/months": [summary({ state: "LOCK_REQUESTED", waitingForCaller: true }), summary({ month: "2026-10", state: "LOCKED", version: 2, lockedAt: "2026-11-03T10:00:00.000Z", lockedBy: ravi })] });
    mount(createElement(HrPayrollMonthList));
    await flush();
    expect(document.querySelector("ul[aria-label='Payroll months']")).toBeTruthy();
    expect(document.querySelector("table caption")?.textContent).toBe("Payroll months");
    expect(text()).toContain("November 2026");
    expect(text()).toContain("Waiting for lock approval");
    expect(text()).toContain("Waiting for you");
    expect(text()).toContain("12 people");
    expect(text()).toContain("2 joined, 1 leaving");
    expect(text()).toContain("Locked 3 Nov 2026 by Ravi Test · version 2");
    expect(text()).toContain("6 of 9 tasks done");
  });
  it("shows loading, error with Try again, and the empty state", async () => {
    get.mockImplementation(() => new Promise(() => {}));
    mount(createElement(HrPayrollMonthList));
    expect(document.querySelector("[aria-busy=true][aria-label='Loading payroll months']")).toBeTruthy();
    act(() => root?.unmount());
    get.mockRejectedValue(fail(403, "HR_PAYROLL_FORBIDDEN", "Payroll is run by HR in People > Payroll."));
    mount(createElement(HrPayrollMonthList));
    await flush();
    expect(document.querySelector("[role=alert]")?.textContent).toContain("run by HR");
    expect(button("Try again")).toBeTruthy();
    act(() => root?.unmount());
    serve({ "/hr/payroll/months": [] });
    mount(createElement(HrPayrollMonthList));
    await flush();
    expect(text()).toContain("No payroll months yet.");
    expect(text()).toContain("Months appear here once attendance is recorded.");
  });
});

describe("send for lock approval", () => {
  const open = async (extra: Record<string, unknown> = {}, pending = 2) => {
    serve({ "/hr/payroll/2026-11": monthView({ can: can({ sendForLock: true }), ...extra }), "/leave/payroll": report({ pending: { total: pending, items: [] } }) });
    mount(createElement(HrPayrollMonthPage, { month: "2026-11" }));
    await flush();
    await click(button("Send for lock approval"));
  };
  it("posts { force, note } once on a double click; pending items show the force checkbox", async () => {
    post.mockResolvedValue({ data: monthView() });
    await open();
    expect(text()).toContain("Lock even though 2 items are pending");
    expect(text()).toContain("Locking freezes these figures. Changes after this need a re-open approved by someone else.");
    expect(button("Send for lock approval")?.parentElement?.querySelector("[type=submit]") ?? [...document.querySelectorAll("[type=submit]")][0]).toHaveProperty("disabled", true);
    await click(document.querySelector("#" + CSS.escape(document.querySelector("label[for$='-force']")!.getAttribute("for")!)) as Element);
    await setValue(document.querySelector("textarea"), "  Checked with Finance  ");
    const form = document.querySelector("[role=dialog] form");
    await act(async () => {
      form!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      form!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    await flush();
    expect(post).toHaveBeenCalledTimes(1);
    expect(post.mock.calls[0][0]).toBe("/hr/payroll/2026-11/lock-request");
    expect(post.mock.calls[0][1]).toEqual({ force: true, note: "Checked with Finance" });
    expect(toastSuccess).toHaveBeenCalled();
  });
  it("409 PAYROLL_PENDING_ITEMS lists them and keeps the dialog open", async () => {
    post.mockRejectedValue({ response: { status: 409, data: { code: "PAYROLL_PENDING_ITEMS", message: "x", details: { pending: { total: 3, leave: 3 }, items: [] } } } });
    await open({}, 0);
    expect(document.querySelector("label[for$='-force']")).toBeNull();
    await submit(document.querySelector("[role=dialog] form"));
    expect(text()).toContain("3 items are still waiting");
    expect(document.querySelector("[role=dialog]")).toBeTruthy();
    expect(toastError).not.toHaveBeenCalled();
  });
});

describe("approve, send back, cancel", () => {
  it("the requester sees 'Waiting for ...' and no approve button", async () => {
    await openPage(withRequest({ can: can({ cancelRequest: true }) }));
    expect(button("Approve and lock")).toBeUndefined();
    expect(text()).toContain("Waiting for someone other than Ravi Test, an HR approver.");
    expect(text()).toContain("Waiting 3 days");
    expect(button("Cancel request")).toBeTruthy();
  });
  it("a checker approves with the reviewHash from the view and the hash is never shown", async () => {
    post.mockResolvedValue({ data: monthView() });
    await openPage(withRequest({ can: can({ approveLock: true, sendBack: true }) }));
    expect(text()).not.toContain("a".repeat(64));
    await click(button("Approve and lock"));
    expect(text()).toContain("1 person joined and 1 left this month. Check them before you lock.");
    expect(text()).toContain("All checked");
    const confirm = [...document.querySelectorAll("[role=dialog] button")].find((b) => b.textContent?.trim() === "Approve and lock");
    await click(confirm);
    expect(post).toHaveBeenCalledWith("/hr/payroll/2026-11/lock-approval", { reviewHash: "a".repeat(64) });
    expect(text()).not.toContain("a".repeat(64));
  });
  it("a stale request cannot be approved and the dialog says why", async () => {
    await openPage(withRequest({ lockRequest: request({ stale: true }), can: can({ approveLock: true }) }));
    await click(button("Approve and lock"));
    expect(text()).toContain("The figures changed after this was sent.");
    const confirm = [...document.querySelectorAll("[role=dialog] button")].find((b) => b.textContent?.trim() === "Approve and lock");
    expect((confirm as HTMLButtonElement).disabled).toBe(true);
  });
  it("409 PAYROLL_CHANGED_SINCE_REVIEW shows the server message and closes the dialog", async () => {
    post.mockRejectedValue(fail(409, "PAYROLL_CHANGED_SINCE_REVIEW", "The figures changed after this was sent for approval. Ask for it to be sent again."));
    await openPage(withRequest({ can: can({ approveLock: true }) }));
    await click(button("Approve and lock"));
    await click([...document.querySelectorAll("[role=dialog] button")].find((b) => b.textContent?.trim() === "Approve and lock"));
    expect(toastError).toHaveBeenCalledWith("That didn't work", { description: "The figures changed after this was sent for approval. Ask for it to be sent again." });
    expect(document.querySelector("[role=dialog]")).toBeNull();
  });
  it("403 HR_PAYROLL_SELF_APPROVE shows the server message", async () => {
    post.mockRejectedValue(fail(403, "HR_PAYROLL_SELF_APPROVE", "Someone else must approve the lock you asked for."));
    await openPage(withRequest({ can: can({ approveLock: true }) }));
    await click(button("Approve and lock"));
    await click([...document.querySelectorAll("[role=dialog] button")].find((b) => b.textContent?.trim() === "Approve and lock"));
    expect(toastError).toHaveBeenCalledWith("That didn't work", { description: "Someone else must approve the lock you asked for." });
  });
  it("send back needs 3 to 500 characters; cancel asks first", async () => {
    post.mockResolvedValue({ data: monthView() });
    del.mockResolvedValue({ data: monthView() });
    await openPage(withRequest({ can: can({ sendBack: true, cancelRequest: true }) }));
    await click(button("Send back"));
    await setValue(document.querySelector("textarea"), "ab");
    await submit(document.querySelector("[role=dialog] form"));
    expect(post).not.toHaveBeenCalled();
    const area = document.querySelector("textarea")!;
    expect(area.getAttribute("aria-invalid")).toBe("true");
    expect(document.querySelector(`#${CSS.escape(area.getAttribute("aria-describedby")!)}`)?.textContent).toContain("at least 3");
    await setValue(area, "Check the leavers again");
    await submit(document.querySelector("[role=dialog] form"));
    expect(post).toHaveBeenCalledWith("/hr/payroll/2026-11/lock-sent-back", { reason: "Check the leavers again" });
    await click(button("Cancel request"));
    expect(del).not.toHaveBeenCalled();
    expect(text()).toContain("The month goes back to Open. Nothing is locked.");
    await click([...document.querySelectorAll("[role=dialog] button")].find((b) => b.textContent?.trim() === "Cancel request"));
    expect(del).toHaveBeenCalledWith("/hr/payroll/2026-11/lock-request");
  });
});

describe("re-open and changes since lock", () => {
  const locked = (over: Record<string, unknown> = {}) =>
    monthView({ state: "LOCKED", version: 2, lockedAt: "2026-12-03T10:00:00.000Z", lockedBy: ravi, versions: [{ version: 2, lockedAt: "2026-12-03T10:00:00.000Z", lockedBy: ravi, preparedBy: asha, contentHash: "b".repeat(64), forced: false }], can: can({ askReopen: true, viewChanges: true }), ...over });
  const changesView = { month: "2026-11", version: 2, total: 3, truncated: false, changes: [
    { user: asha, employeeCode: "E-101", kind: "ADDED", columns: [], bankChangedAfterLock: false },
    { user: ravi, employeeCode: "E-007", kind: "CHANGED", columns: [{ key: "paidDays", before: 22, after: 21.5 }], bankChangedAfterLock: true },
    { user: { id: "u-x", name: "Zed Test", avatarUrl: null }, employeeCode: null, kind: "REMOVED", columns: [], bankChangedAfterLock: false }
  ] };
  it("ask to re-open posts { version, reason } and toasts 'Sent for approval'", async () => {
    post.mockResolvedValue({ data: { id: "req1" } });
    serve({ "/hr/payroll/2026-11": locked(), "/leave/payroll": report(), "/hr/payroll/2026-11/changes": changesView });
    mount(createElement(HrPayrollMonthPage, { month: "2026-11" }));
    await flush();
    await click(button("Ask to re-open"));
    expect(text()).toContain("An HR approver whose own figures changed can't approve this.");
    await setValue(document.querySelector("textarea"), "abc");
    await submit(document.querySelector("[role=dialog] form"));
    expect(post).not.toHaveBeenCalled();
    await setValue(document.querySelector("textarea"), "Leave was missing for two people");
    await submit(document.querySelector("[role=dialog] form"));
    expect(post).toHaveBeenCalledWith("/hr/payroll/2026-11/reopen-requests", { version: 2, reason: "Leave was missing for two people" });
    expect(toastSuccess).toHaveBeenCalledWith("Sent for approval. An HR approver decides it in HR approvals.");
  });
  it("renders grouped rows and the bank warning badge with no value", async () => {
    serve({ "/hr/payroll/2026-11": locked(), "/leave/payroll": report(), "/hr/payroll/2026-11/changes": changesView });
    mount(createElement(HrPayrollMonthPage, { month: "2026-11" }));
    await flush();
    const t = text();
    expect(t).toContain("Added (1)");
    expect(t).toContain("Removed (1)");
    expect(t).toContain("Changed (1)");
    expect(t).toContain("Paid days 22 → 21.5");
    expect(t).toContain("Bank details changed after the lock");
    expect(t).toContain("Version 2");
    expect(t).not.toContain("b".repeat(64));
  });
});

describe("export dialog", () => {
  const open = async (v: Record<string, unknown>, held = ["hr:payroll"], settings: unknown = { payrollExportProfile: "KEKA" }) => {
    useAuthStore.setState({ user: { id: "u-meera", permissions: held } as never });
    serve({ "/hr/payroll/2026-11": v, "/leave/payroll": report(), "/hr/settings": settings, "/hr/payroll/2026-11/changes": { month: "2026-11", version: 1, total: 0, truncated: false, changes: [] } });
    mount(createElement(HrPayrollMonthPage, { month: "2026-11" }));
    await flush();
    await click(button("Export"));
  };
  it("defaults to the setting's profile, hides bank without can.exportBank, hides corrections for version 1, and downloads as a blob", async () => {
    await open(monthView({ state: "LOCKED", version: 1 }), ["hr:payroll", "hr:config"]);
    const select = document.querySelector("[role=dialog] select") as HTMLSelectElement;
    expect(select.value).toBe("KEKA");
    expect(text()).toContain("Check these column names against your provider's import template before the first upload.");
    expect(text()).not.toContain("Include bank and PAN");
    expect(text()).not.toContain("Corrections only");
    get.mockImplementation(async () => ({ data: new Blob(["x"]), headers: { "content-disposition": 'attachment; filename="payroll-2026-11-keka.csv"' } }));
    await click(button("Download"));
    const call = get.mock.calls.find((c) => String(c[0]).endsWith("export.csv"))!;
    expect(call[1]).toMatchObject({ responseType: "blob", params: { profile: "keka", bank: "0", corrections: "0", version: "1" } });
    expect(saveBlob).toHaveBeenCalledWith(expect.any(Blob), "payroll-2026-11-keka.csv");
  });
  it("shows bank (with its warning and the bank-change count) and corrections from version 2", async () => {
    await open(monthView({ state: "LOCKED", version: 2, can: can({ exportBank: true, viewChanges: true }) }));
    expect(text()).toContain("Include bank and PAN");
    expect(text()).toContain("Bank details will be in this file. Keep it safe and delete it after upload.");
    expect(text()).toContain("Corrections only (changes since version 1)");
  });
  it("a 429 shows the too-many text", async () => {
    await open(monthView());
    get.mockRejectedValue({ response: { status: 429, data: new Blob([]) } });
    await click(button("Download"));
    expect(toastError).toHaveBeenCalledWith("Could not download the file", { description: expect.stringContaining("downloaded a lot") });
  });
});

describe("extracted attendance pieces and wiring", () => {
  it("the preview table and the pending panel render on their own", () => {
    const rep = report({ rows: [{ userId: "u1", name: "Asha Test", employeeCode: "E-101", workingDays: 20, payableDays: 20, pendingTotal: 0 }], pending: { total: 1, leave: 1, items: [{ kind: "LEAVE", id: "p1", name: "Asha Test", date: "2026-11-05", link: "/app/leave" }] } });
    mount(createElement("div", null, createElement(PayrollPendingPanel, { pending: rep.pending as never, locked: false }), createElement(PayrollPreviewTable, { report: rep as never })));
    expect(document.querySelector("caption")?.textContent).toBe("Payroll preview for November 2026");
    expect(document.querySelector("[tabindex='0'][aria-label*='scrollable']")).toBeTruthy();
    expect(text()).toContain("Scroll for more columns.");
    expect(text()).toContain("item(s) still waiting");
  });
  it("the nav and the routes are wired, and routes resolve before people/:userId", () => {
    const sidebar = src("components/Sidebar.tsx");
    expect(sidebar).toMatch(/people\/payroll", label: "Payroll", icon: Banknote, permission: permissions\.HR_PAYROLL, section: "People", hrms: "payroll"/);
    const app = src("App.tsx");
    const user = app.indexOf('path: "people/:userId"');
    expect(app.indexOf('path: "people/payroll"')).toBeGreaterThan(-1);
    expect(app.indexOf('path: "people/payroll"')).toBeLessThan(user);
    expect(app.indexOf('path: "people/payroll/:month"')).toBeLessThan(user);
  });
  it("a payroll template offers only HR, Finance and Admin owners", () => {
    const dialog = src("components/people/HrChecklistTemplateDialog.tsx");
    expect(dialog).toContain("HR_CHECKLIST_MONTH_OWNER_ROLES");
    expect(dialog).toContain("ownerRolesFor(draft.kind).map");
  });
});

describe("module off and states", () => {
  it("with payroll off the read-only banner shows and write actions hide; loading and error roles exist", async () => {
    serve({ "/hr/payroll/2026-11": monthView({ can: can({ sendForLock: true, askReopen: true }) }), "/leave/payroll": report() }, status(false));
    mount(createElement(HrPayrollMonthPage, { month: "2026-11" }));
    expect(document.querySelector("[aria-busy=true][aria-label='Loading the payroll month']")).toBeTruthy();
    await flush();
    expect(text()).toContain("Payroll is switched off. You can still read and download past months.");
    expect(button("Send for lock approval")).toBeUndefined();
    expect(button("Export")).toBeTruthy();
    expect(document.querySelectorAll("dl dt").length).toBe(6);
    const visible = text();
    expect(visible).not.toMatch(/[0-9a-f]{32}/);
    expect(visible).not.toContain("u-asha");
  });
  it("payroll off: an HR user who is not an ADMIN never asks the ADMIN-only preview route, so no 403 panel (D2)", async () => {
    serve({ "/hr/payroll/2026-11": monthView(), "/leave/payroll": Object.assign(new Error("x"), fail(403, "X", "Only an administrator can export or lock payroll.")) }, status(false));
    mount(createElement(HrPayrollMonthPage, { month: "2026-11" }));
    await flush();
    expect(get.mock.calls.some(([url]) => String(url).endsWith("/leave/payroll"))).toBe(false);
    expect(document.querySelector("[role=alert]")).toBeNull();
    expect(text()).toContain("only an administrator sees the figures here");
    expect(button("Export")).toBeTruthy();
  });
  it("payroll off: an ADMIN holding hr:payroll still gets the preview; payroll on: any hr:payroll holder does", async () => {
    expect(canLoadPayrollPreview(true, false, "ADMIN")).toBe(true);
    expect(canLoadPayrollPreview(true, false, "SUPER_ADMIN")).toBe(true);
    expect(canLoadPayrollPreview(true, false, "EMPLOYEE")).toBe(false);
    expect(canLoadPayrollPreview(true, true, "EMPLOYEE")).toBe(true);
    expect(canLoadPayrollPreview(false, true, "ADMIN")).toBe(false);
    useAuthStore.setState({ user: { id: "u-admin", role: "ADMIN", permissions: ["hr:view", "hr:payroll"] } as never });
    serve({ "/hr/payroll/2026-11": monthView(), "/leave/payroll": report() }, status(false));
    mount(createElement(HrPayrollMonthPage, { month: "2026-11" }));
    await flush();
    expect(get.mock.calls.some(([url]) => String(url).endsWith("/leave/payroll"))).toBe(true);
    expect(text()).not.toContain("only an administrator sees the figures here");
  });
  it("a failed month load shows the server message and Try again", async () => {
    serve({ "/hr/payroll/2026-11": Object.assign(new Error("x"), fail(403, "HR_PAYROLL_FORBIDDEN", "Payroll is run by HR in People > Payroll.")) });
    mount(createElement(HrPayrollMonthPage, { month: "2026-11" }));
    await flush();
    expect(document.querySelector("[role=alert]")?.textContent).toContain("run by HR");
    expect(button("Try again")).toBeTruthy();
  });
});
