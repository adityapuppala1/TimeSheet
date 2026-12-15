// @vitest-environment jsdom
/** HRMS phase 7 Task 7: My payroll days, the workspace approvals card, month checklists, the attendance pointer, HR settings, the F&F link. Invented data only. */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, createElement, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PayrollOrgPanel } from "../../src/components/attendance/PayrollOrgPanel";
import { HrApprovalCard } from "../../src/components/people/HrApprovalCard";
import { HrChecklistSubject } from "../../src/components/people/HrChecklistSubject";
import { HrExitDetail } from "../../src/components/people/HrExitDetail";
import { HrMyPayrollCard } from "../../src/components/people/HrMyPayrollCard";
import { HrPayrollPeopleCheck } from "../../src/components/people/HrPayrollPeopleCheck";
import { HR_PAYROLL_BANK_OPEN_HINT, checklistRunMonth, fnfMonthOf, myPayrollRowLine, workspaceRequestMonth } from "../../src/lib/hr-payroll";
import { HrmsSettingsCard } from "../../src/pages/settings/HrmsSettingsCard";
import { useAuthStore } from "../../src/store/auth";

const get = vi.fn();
const post = vi.fn();
const put = vi.fn();
const saveBlob = vi.fn();
vi.mock("../../src/services/api", () => ({ api: { get: (...a: unknown[]) => get(...a), post: (...a: unknown[]) => post(...a), put: (...a: unknown[]) => put(...a) }, fileUrl: () => null }));
vi.mock("../../src/lib/download", () => ({ saveBlob: (...a: unknown[]) => saveBlob(...a) }));
vi.mock("../../src/components/ui/toaster", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

let root: Root | undefined;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  for (const f of [get, post, put, saveBlob]) f.mockReset();
  useAuthStore.setState({ user: { id: "u-asha", role: "EMPLOYEE", permissions: [] } as never });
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
const click = async (el: Element | null | undefined) => {
  expect(el).toBeTruthy();
  await act(async () => { el!.dispatchEvent(new MouseEvent("click", { bubbles: true })); });
  await flush();
};
const button = (label: string) => [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === label);
const text = () => document.body.textContent ?? "";
const hasLink = (href: string) => document.querySelector(`a[href='${href}']`) !== null;
const asUser = (permissions: string[], role = "EMPLOYEE") => useAuthStore.setState({ user: { id: "u-meera", role, permissions } as never });
const asha = { id: "u-asha", name: "Asha Test", avatarUrl: null };
const ravi = { id: "u-ravi", name: "Ravi Test", avatarUrl: null };
const fail = (status: number, code: string, message: string) => ({ response: { status, data: { code, message } } });

const month = (over: Record<string, unknown> = {}) => ({
  month: "2026-11", version: 2, lockedAt: "2026-12-03T10:00:00.000Z", status: "ACTIVE", calendarDays: 30, workingDays: 21, paidDays: 21.5, lopDays: 0.5, halfDays: 1, wfhDays: 2,
  leave: [{ code: "CL", name: "Casual leave", days: 1 }], lateMarks: 2, overtimeHours: null, ...over
});
const hrStatus = (payroll: boolean) => ({ entitled: { core: true, payroll: true, offboarding: true }, enabled: { core: true, payroll, offboarding: true }, documentStorageMb: 0, hasChangeRequests: false });

describe("My payroll days", () => {
  it("lists locked months in the server's order and opens a sheet with every field, the leave and the definitions line", async () => {
    get.mockResolvedValue({ data: { enabled: true, months: [month(), month({ month: "2026-10", version: 1, paidDays: 22, lopDays: 0 })] } });
    mount(createElement(HrMyPayrollCard));
    await flush();
    expect(text()).toContain("My payroll days");
    expect(text()).toContain("Figures sent to payroll for months that are locked.");
    const rows = [...document.querySelectorAll("ul[aria-label='Locked months'] li")].map((li) => li.textContent);
    expect(rows[0]).toContain("November 2026 · Paid days 21.5 · Loss of pay 0.5");
    expect(rows[1]).toContain("October 2026");
    await click(document.querySelector("ul[aria-label='Locked months'] button"));
    const sheet = document.querySelector("[role=dialog]")!;
    for (const label of ["Calendar days", "Working days", "Paid days", "Loss of pay days", "Half days", "Work from home days", "Late marks", "Overtime hours", "Casual leave"]) expect(sheet.textContent).toContain(label);
    expect(sheet.textContent).toContain("Not recorded");
    expect(sheet.textContent).toContain("Paid days = calendar days - not applicable - loss of pay days.");
    expect(sheet.querySelector("dl")).toBeTruthy();
  });
  it("hides when payroll is off, and shows 'No locked months yet.' with no months", async () => {
    get.mockResolvedValue({ data: { enabled: false, months: [] } });
    mount(createElement(HrMyPayrollCard));
    await flush();
    expect(text()).not.toContain("My payroll days");
    act(() => root?.unmount());
    root = undefined;
    document.body.innerHTML = "";
    get.mockResolvedValue({ data: { enabled: true, months: [] } });
    mount(createElement(HrMyPayrollCard));
    await flush();
    expect(text()).toContain("No locked months yet.");
  });
  it("loading has a labelled busy region, an error says why with Try again, and no id shows", async () => {
    get.mockReturnValue(new Promise(() => {}));
    mount(createElement(HrMyPayrollCard));
    await flush();
    expect(document.querySelector("[aria-busy='true'][aria-label='Loading your payroll days']")).toBeTruthy();
    act(() => root?.unmount());
    root = undefined;
    document.body.innerHTML = "";
    get.mockRejectedValue(fail(403, "X", "Not allowed."));
    mount(createElement(HrMyPayrollCard));
    await flush();
    expect(document.querySelector("[role=alert]")?.textContent).toContain("Not allowed.");
    expect(button("Try again")).toBeTruthy();
    expect(myPayrollRowLine(month() as never)).not.toMatch(/u-|[0-9a-f]{32}/);
  });
});

describe("the approvals card for a workspace request", () => {
  const req = (over: Record<string, unknown> = {}) => ({
    id: "r1", kind: "PAYROLL_REOPEN", scope: "workspace", subject: { id: "", name: "Whole workspace", avatarUrl: null }, maker: ravi, status: "PENDING", field: "2026-11", fieldLabel: "2026-11",
    beforeMasked: "Locked (version 2)", afterMasked: "Open for corrections", reason: "A joiner was added", flag: null, createdAt: "2026-12-04T09:00:00.000Z", expiresAt: "2027-01-01T09:00:00.000Z",
    decidedAt: null, checker: null, decisionNote: null, viaFallback: false, payloadHash: "h", canDecide: true, canCancel: false, canReveal: false, blockedReason: null, ...over
  });
  const props = { busy: false, onApprove: vi.fn(), onReject: vi.fn(), onCancel: vi.fn(), onRevealError: vi.fn() };
  it("says 'Whole workspace', has no person link or avatar, links the month, and shows both masks", () => {
    mount(createElement(HrApprovalCard, { ...props, request: req() as never, held: ["hr:approve"] }));
    expect(text()).toContain("Whole workspace");
    expect(text()).toContain("Payroll month re-open: November 2026");
    expect(text()).toContain("Locked (version 2)");
    expect(text()).toContain("Open for corrections");
    expect(hasLink("/app/people/")).toBe(false);
    expect(hasLink("/app/people/payroll/2026-11")).toBe(true);
    expect(document.querySelector("img")).toBeNull();
  });
  it("a refused checker sees the server's reason and no Approve button", () => {
    mount(createElement(HrApprovalCard, { ...props, request: req({ canDecide: false, blockedReason: "Your own payroll figures changed in this month. Someone else must approve the re-open." }) as never, held: ["hr:approve"] }));
    expect(text()).toContain("Someone else must approve the re-open.");
    expect(button("Approve")).toBeUndefined();
  });
  it("a person request still links the person", () => {
    mount(createElement(HrApprovalCard, { ...props, request: req({ kind: "PROFILE_SENSITIVE", scope: "person", subject: asha, field: "bank", fieldLabel: "Bank" }) as never, held: ["hr:approve"] }));
    expect(hasLink("/app/people/u-asha")).toBe(true);
  });
  it("helpers: month only for a workspace request with a YYYY-MM field", () => {
    expect(workspaceRequestMonth({ scope: "workspace", field: "2026-11" })).toBe("2026-11");
    expect(workspaceRequestMonth({ scope: "person", field: "2026-11" })).toBeNull();
    expect(workspaceRequestMonth({ scope: "workspace", field: "-" })).toBeNull();
  });
});

describe("month checklists", () => {
  const sub = { id: "", name: "November 2026 payroll", avatarUrl: null, active: true, preJoiner: false, month: "2026-11" };
  it("reads 'November 2026 payroll' and links the month page only for hr:payroll", () => {
    asUser(["hr:payroll"]);
    mount(createElement(HrChecklistSubject, { subject: sub, linkClassName: "x" }));
    expect(text()).toContain("November 2026 payroll");
    expect(hasLink("/app/people/payroll/2026-11")).toBe(true);
    expect(hasLink("/app/people/")).toBe(false);
    act(() => root?.unmount());
    root = undefined;
    document.body.innerHTML = "";
    asUser(["hr:manage"]);
    mount(createElement(HrChecklistSubject, { subject: sub, linkClassName: "x" }));
    expect(text()).toContain("November 2026 payroll");
    expect(document.querySelector("a")).toBeNull();
  });
  it("a person subject still links the person; helpers", () => {
    mount(createElement(HrChecklistSubject, { subject: { ...asha, active: true, preJoiner: false }, linkClassName: "x" }));
    expect(hasLink("/app/people/u-asha")).toBe(true);
    expect(checklistRunMonth(sub)).toBe("2026-11");
    expect(checklistRunMonth({})).toBeNull();
  });
});

describe("Attendance > Organisation payroll panel", () => {
  const serve = (payroll: boolean) => get.mockImplementation(async (url: string) => {
    if (url.endsWith("/hr/status")) return { data: hrStatus(payroll) };
    return { data: { month: "2026-10", leaveYearClosed: false, generatedAt: "2026-11-01T00:00:00.000Z", rules: { absentIsUnpaid: false }, pending: { total: 0, items: [] }, totals: { people: 0, payableDays: 0, lossOfPayDays: 0, absent: 0, paidLeave: 0, pendingItems: 0 }, rows: [], lock: { enabled: true, status: "OPEN", lockable: true }, lockedSnapshot: null } };
  });
  it("payroll on without hr:payroll: one line, no controls", async () => {
    asUser([], "ADMIN");
    serve(true);
    mount(createElement(PayrollOrgPanel));
    await flush();
    expect(text()).toContain("Payroll is run by HR in People > Payroll.");
    expect(button("Lock month")).toBeUndefined();
    expect(button("Export summary")).toBeUndefined();
  });
  it("payroll on with hr:payroll: the preview, a link, and no lock controls", async () => {
    asUser(["hr:payroll"]);
    serve(true);
    mount(createElement(PayrollOrgPanel));
    await flush();
    expect(text()).toContain("Lock and re-open are in People > Payroll.");
    expect(hasLink("/app/people/payroll")).toBe(true);
    expect(button("Export summary")).toBeTruthy();
    expect(button("Lock month")).toBeUndefined();
  });
  it("payroll off: the panel is unchanged (lock controls for an admin, no pointer)", async () => {
    asUser([], "ADMIN");
    serve(false);
    mount(createElement(PayrollOrgPanel));
    await flush();
    expect(text()).not.toContain("People > Payroll");
    expect(button("Lock month")).toBeTruthy();
  });
});

describe("HR settings", () => {
  const settings = (over: Record<string, unknown> = {}) => ({
    enabled: true, documentsEnabled: true, onboardingEnabled: true, offboardingEnabled: true, payrollEnabled: true, noticeDaysByType: {}, probationReviewCheckpoints: [30],
    includeBankInPayrollExport: false, payrollExportProfile: "GENERIC", checkerFallbackToSuperAdmin: false, hrRecordRetentionYears: 8, updatedAt: null, encryptionKeysConfigured: true, ...over
  });
  it("shows the help lines and saves payrollExportProfile", async () => {
    asUser(["hr:view", "hr:config"], "SUPER_ADMIN");
    get.mockImplementation(async (url: string) => ({ data: url.endsWith("/hr/status") ? hrStatus(true) : settings() }));
    put.mockResolvedValue({ data: settings({ payrollExportProfile: "KEKA" }) });
    mount(createElement(HrmsSettingsCard, { readOnly: false }));
    await flush();
    for (const h of [...document.querySelectorAll("button")].filter((b) => b.getAttribute("aria-expanded") === "false")) await click(h);
    expect(text()).toContain("Turning on Payroll also turns on the payroll month lock.");
    expect(text()).toContain("Only people who can reveal sensitive fields will see the option.");
    const select = document.getElementById("hrms-payroll-profile") as HTMLSelectElement;
    expect(select.value).toBe("GENERIC");
    expect(select.options).toHaveLength(5);
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(select, "KEKA");
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await click(button("Save changes"));
    expect(put.mock.calls[0][1]).toMatchObject({ payrollExportProfile: "KEKA" });
  });
});

describe("the exit page F&F file", () => {
  const exit = {
    id: "x1", subject: asha, type: "RESIGNATION", status: "ACCEPTED", submittedOn: "2026-11-01", proposedLastDay: "2026-11-28", policyLastDay: "2026-11-28", lastWorkingDate: "2026-11-28", noticeDays: 30,
    managerAccepted: true, fnfStatus: "PENDING", daysToLastDay: null, pendingRequestKind: null, deactivationBlocked: false, reason: null, interview: null, interviewAt: null, rehireEligible: null, manager: ravi,
    timeline: [], checklistRunId: null, can: { accept: false, withdraw: false, rescind: false, interview: false, requestNoticeWaiver: false, requestLastDayChange: false, handOffFnf: false, requestFnfSignoff: false }
  };
  const serve = () => get.mockImplementation(async (url: string) => {
    if (url.endsWith("/hr/status")) return { data: hrStatus(true) };
    return { data: new Blob(["x"]), headers: {} };
  });
  it("shows the link only to hr:payroll and downloads the last day's month", async () => {
    asUser(["hr:view", "hr:payroll"]);
    serve();
    mount(createElement(HrExitDetail, { exit: exit as never }));
    await flush();
    await click(button("Full and final inputs file"));
    expect(get.mock.calls.some((c) => String(c[0]).endsWith("/hr/payroll/2026-11/fnf.csv"))).toBe(true);
    expect(saveBlob).toHaveBeenCalled();
    act(() => root?.unmount());
    root = undefined;
    document.body.innerHTML = "";
    asUser(["hr:view"]);
    mount(createElement(HrExitDetail, { exit: exit as never }));
    await flush();
    expect(button("Full and final inputs file")).toBeUndefined();
    expect(fnfMonthOf(null)).toBeNull();
  });
});

describe("Task 6 review fixes", () => {
  it("the bank option carries the spreadsheet hint", () => {
    expect(HR_PAYROLL_BANK_OPEN_HINT).toContain("drop leading zeros or round long account numbers");
  });
  const check = { joined: [], leaving: [], inactiveWithoutLastDay: 2, withoutBankDetails: 0 };
  it("'Open Users' renders only with users:manage", () => {
    asUser(["hr:payroll"]);
    mount(createElement(HrPayrollPeopleCheck, { check: check as never }));
    expect(text()).toContain("no last working day");
    expect(hasLink("/app/users")).toBe(false);
    act(() => root?.unmount());
    root = undefined;
    document.body.innerHTML = "";
    asUser(["hr:payroll", "users:manage"]);
    mount(createElement(HrPayrollPeopleCheck, { check: check as never }));
    expect(hasLink("/app/users")).toBe(true);
  });
});
