// @vitest-environment jsdom
/** The account tag on screen: the badge, the filter, the form field with its warning, the directory choice and the CSV column. */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { AccountType, AccountTypeImpact } from "@timesheet/shared";
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const get = vi.fn();
const accountTypeImpact = vi.fn();
vi.mock("../../src/services/api", () => ({ api: { get: (...a: unknown[]) => get(...a) }, userApi: { accountTypeImpact: (id: string) => accountTypeImpact(id) }, fileUrl: () => null }));

const { AccountTypeBadge, AccountTypeField, becomesEmployee, impactLines, payrollLossLine } = await import("../../src/components/users/AccountType");
const { EMPTY_FILTERS, hasAnyFilter, toQuery } = await import("../../src/components/UserBulkToolbar");
const { HrDirectory } = await import("../../src/components/people/HrDirectory");
const { HrIdentityStrip } = await import("../../src/components/people/HrIdentityStrip");
const csv = await import("../../src/lib/user-csv");

const NOTHING: AccountTypeImpact = { openLeave: 0, rosterDays: 0, openChecklists: 0, openExits: 0, corrections: 0, workFromHome: 0, compOff: 0, overtime: 0, payRequests: 0, expenseClaims: 0, equipment: 0, payrollMonths: [] };

let root: Root | undefined;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  get.mockReset();
  accountTypeImpact.mockReset();
});
afterEach(() => {
  act(() => root?.unmount());
  document.body.innerHTML = "";
});
async function mount(node: ReactNode) {
  const host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  act(() => root!.render(createElement(QueryClientProvider, { client }, createElement(MemoryRouter, null, node))));
  for (let i = 0; i < 3; i++) await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
}
const text = () => document.body.textContent ?? "";

describe("the badge", () => {
  it("says External or System in words, and nothing for an employee", async () => {
    await mount(createElement("div", null, ...(["EMPLOYEE", "EXTERNAL", "SYSTEM"] as AccountType[]).map((type) => createElement(AccountTypeBadge, { key: type, type })), createElement(AccountTypeBadge, { type: undefined })));
    expect(text()).toBe("ExternalSystem");
  });

  it("the person header names the type only when it is not an employee's", async () => {
    await mount(createElement(HrIdentityStrip, { designation: null, department: null, joinDate: null, accountType: "EXTERNAL" }));
    expect(text()).toContain("External account");
    act(() => root?.unmount());
    document.body.innerHTML = "";
    await mount(createElement(HrIdentityStrip, { designation: "Analyst", department: null, joinDate: null, accountType: "EMPLOYEE" }));
    expect(text()).not.toContain("account");
  });
});

describe("the form field", () => {
  const field = (over: Partial<Parameters<typeof AccountTypeField>[0]>) =>
    createElement(AccountTypeField, { id: "t", value: "EMPLOYEE", onChange: () => undefined, canChange: true, saved: "EMPLOYEE", userId: "u1", ...over });

  it("warns with what is open before somebody becomes external", async () => {
    accountTypeImpact.mockResolvedValue({ ...NOTHING, openLeave: 2, rosterDays: 1, payrollMonths: ["2026-11", "2026-12"] });
    await mount(field({ value: "EXTERNAL" }));
    expect(accountTypeImpact).toHaveBeenCalledWith("u1");
    const lines = [...document.querySelectorAll("li")].map((li) => li.textContent);
    expect(lines).toEqual(["2 open leave requests", "1 roster day from today"]);
    expect(text()).toContain("taken out of payroll for the whole month, days already worked included: November 2026, December 2026.");
    expect(document.querySelector("input[type=date]")).toBeNull();
  });

  it("names every kind of open work, in the singular and the plural", () => {
    expect(impactLines(NOTHING)).toEqual([]);
    const each = (n: number): AccountTypeImpact => ({ openLeave: n, rosterDays: n, openChecklists: n, openExits: n, corrections: n, workFromHome: n, compOff: n, overtime: n, payRequests: n, expenseClaims: n, equipment: n, payrollMonths: [] });
    expect(impactLines(each(1))).toEqual([
      "1 open leave request", "1 roster day from today", "1 open checklist", "1 open exit", "1 attendance correction waiting (it can only be rejected)", "1 work from home request waiting",
      "1 comp-off request waiting", "1 overtime claim waiting", "1 pay change waiting for approval", "1 expense claim that is not paid yet", "1 item of equipment they still have"
    ]);
    expect(impactLines(each(2)).every((line) => line.startsWith("2 "))).toBe(true);
    expect(impactLines(each(2))).toContain("2 attendance corrections waiting (they can only be rejected)");
  });

  it("names the newest six payroll months and counts the rest", () => {
    expect(payrollLossLine([])).toBeNull();
    const months = ["2026-04", "2026-05", "2026-06", "2026-07", "2026-08", "2026-09", "2026-10", "2026-11"];
    expect(payrollLossLine(months)).toContain("June 2026, July 2026, August 2026, September 2026, October 2026, November 2026 and 2 earlier months.");
    expect(payrollLossLine(months.slice(1))).toContain("and 1 earlier month.");
    expect(payrollLossLine(months.slice(2))).not.toContain("earlier");
  });

  it("asks for the day somebody is employed from only when they become an employee", async () => {
    expect([becomesEmployee("EXTERNAL", "EMPLOYEE"), becomesEmployee("EMPLOYEE", "EMPLOYEE"), becomesEmployee("EMPLOYEE", "EXTERNAL"), becomesEmployee(undefined, "EMPLOYEE")]).toEqual([true, false, false, false]);
    const onEmployedFrom = vi.fn();
    await mount(field({ saved: "EXTERNAL", employedFrom: "", onEmployedFrom }));
    const input = document.querySelector<HTMLInputElement>("input[type=date]")!;
    expect([input.required, input.getAttribute("aria-invalid"), document.querySelector(`label[for="${input.id}"]`)?.textContent]).toEqual([true, "true", "Employed from (required)"]);
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "2026-12-15");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(onEmployedFrom).toHaveBeenCalledWith("2026-12-15");
  });

  it("says so when the check fails, and asks nothing while nothing changed or on the way back to Employee", async () => {
    accountTypeImpact.mockRejectedValue(new Error("down"));
    await mount(field({ value: "EXTERNAL" }));
    expect(text()).toContain("could not be checked");
    act(() => root?.unmount());
    document.body.innerHTML = "";
    accountTypeImpact.mockClear();
    await mount(createElement("div", null, field({}), field({ id: "t2", value: "EMPLOYEE", saved: "EXTERNAL" })));
    expect(accountTypeImpact).not.toHaveBeenCalled();
    expect(document.querySelectorAll("[role=status]")).toHaveLength(1);
    expect(text()).toContain('They will count as an employee from the date under "Employed from"');
  });

  it("is text for a system account and for a viewer who may not change it", async () => {
    await mount(createElement("div", null, field({ value: "SYSTEM", saved: "SYSTEM" }), field({ id: "t2", canChange: false, value: "EXTERNAL", saved: "EXTERNAL" })));
    expect(document.querySelector("button")).toBeNull();
    expect(text()).toContain("The app uses this account. Its type can't be changed.");
    expect(text()).toContain("Only a super admin can change this.");
  });
});

describe("the filter of User management", () => {
  it("is sent only when chosen", () => {
    expect(toQuery(EMPTY_FILTERS).accountType).toBeUndefined();
    expect(hasAnyFilter(EMPTY_FILTERS)).toBe(false);
    const chosen = { ...EMPTY_FILTERS, accountType: "SYSTEM" };
    expect([toQuery(chosen).accountType, hasAnyFilter(chosen)]).toEqual(["SYSTEM", true]);
  });
});

describe("the People directory", () => {
  it("asks for employees, and for external and system accounts once the box is ticked, each with its tag", async () => {
    const entry = { id: "u1", name: "Rex", avatarUrl: null, workEmail: "rex@example.test", employeeCode: null, designation: null, department: null, status: "ACTIVE", accountType: "EXTERNAL" };
    get.mockResolvedValueOnce({ data: { items: [], nextCursor: null } }).mockResolvedValue({ data: { items: [entry], nextCursor: null } });
    await mount(createElement(HrDirectory));
    expect(get.mock.calls[0][1].params).toEqual({});
    expect(text()).toContain("Only employees are listed.");
    const label = [...document.querySelectorAll("label")].find((l) => l.textContent === "Show external and system accounts")!;
    await act(async () => document.getElementById(label.htmlFor)!.click());
    for (let i = 0; i < 3; i++) await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
    expect(get.mock.calls.at(-1)![1].params).toEqual({ includeNonEmployees: true });
    expect(document.querySelector("ul")!.textContent).toContain("External");
  });
});

describe("the CSV", () => {
  it("knows the column, offers it to super admins and explains it in the sample", () => {
    expect(csv.userCsvHeaderKey("Account type")).toBe("accountType");
    expect(csv.userCsvColumns(false).some((c) => c.key === "accountType")).toBe(false);
    expect(csv.userCsvSample(true)).toContain("System accounts are made by the app");
    expect(csv.userCsvSample(false)).not.toContain("accountType");
  });

  it("the preview refuses what the server would", () => {
    const check = (accountType: string | undefined, isSuperAdmin = true, updating = false) => csv.userCsvAccountTypeProblem({ accountType }, { isSuperAdmin, updating });
    expect([check(undefined), check("Employee"), check("external"), check("System", true, true)]).toEqual([null, null, null, null]);
    expect(check("System")).toContain("can't be imported");
    expect(check("Robot")).toBe('Unknown account type "Robot". Use Employee or External');
    expect(check("External", false)).toContain("Only a super admin");
  });
});
