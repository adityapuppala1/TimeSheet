// @vitest-environment jsdom
/** An HR Admin in Workspace settings: two tabs and nothing else fetched, and the fields that stay with a super admin locked with the reason. */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, createElement, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { RouterProvider, createMemoryRouter } from "react-router";
import { HR_DEFAULT_EXPENSE_SETTINGS, HR_DEFAULT_HELPDESK_SETTINGS, HR_DEFAULT_INTERVIEW_OFFER_SETTINGS } from "@timesheet/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { nav, isVisible } from "../../src/components/Sidebar";
import { HrExpenseSettings } from "../../src/components/people/HrExpenseSettings";
import { HrHelpdeskSettings } from "../../src/components/people/HrHelpdeskSettings";
import { HrInterviewOfferSettings } from "../../src/components/people/HrInterviewOfferSettings";
import { HrPaySettings } from "../../src/components/people/HrPaySettings";
import { HrPrivateSettings } from "../../src/components/people/HrPrivateSettings";
import { HrmsFields, useHrmsSettingsForm } from "../../src/pages/settings/HrmsSettingsCard";
import { WfhFields } from "../../src/pages/settings/HrPolicySections";
import { LeaveSettingsFields, LeaveTypesSection } from "../../src/pages/settings/LeaveSettingsSections";
import { WorkspaceSettingsPage } from "../../src/pages/WorkspaceSettings";
import { useAuthStore } from "../../src/store/auth";

const get = vi.fn();
vi.mock("../../src/services/api", async (original) => ({
  ...(await original<typeof import("../../src/services/api")>()),
  api: { get: (...a: unknown[]) => get(...a), post: vi.fn(), put: vi.fn(), patch: vi.fn(), delete: vi.fn(), defaults: { baseURL: "/api" } },
  fileUrl: () => null
}));

let root: Root | undefined;
const signIn = (role: string) => useAuthStore.setState({ user: { id: "me1", name: "Meera Test", role, permissions: ["hr:view", "hr:config"] } as never, hydrated: true } as never);
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal("Request", class { url: string; signal: AbortSignal; method = "GET"; constructor(url: string, init?: { signal?: AbortSignal }) { this.url = url; this.signal = init?.signal as AbortSignal; } });
  get.mockReset();
});
afterEach(() => {
  if (root) act(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = "";
});

const on = { core: true, pay: true, helpdesk: true, expenses: true, hiring: true };
const pay = { version: 2, components: [{ id: "basic", label: "Basic pay", basic: true }], currency: "INR", minBasicPercent: 50, staffIds: ["u7"], managersSeePay: false, employeesSeePay: true, includeInPayrollExport: false, staff: [{ id: "u7", name: "Asha Sample" }], encryptionKeysConfigured: true, approvers: 2 };
const leaveType = (id: string, name: string, over: object = {}) => ({ id, name, code: id.toUpperCase(), annualQuota: 5, carryForwardMax: 0, accrual: "YEARLY_UPFRONT", colour: "emerald", enabled: true, isPaid: true, allowHalfDay: true, requiresApproval: true, allowNegative: false, sandwichRule: false, purposes: [], ...over });
const ROUTES: Record<string, unknown> = {
  "/hr/hiring/interview-offer-settings": { ...HR_DEFAULT_INTERVIEW_OFFER_SETTINGS, pipelines: [], payReady: true, approvalChainSet: true, aiWording: false },
  "/leave/admin/types": { items: [leaveType("cl", "Casual leave"), leaveType("bl", "Blood donation", { requiresApproval: false, enabled: false })] },
  "/hr/status": { entitled: on, enabled: on },
  "/hr/pay/settings": pay,
  "/hr/help/settings": { ...HR_DEFAULT_HELPDESK_SETTINGS, people: [], used: [], keysReady: true, canEdit: true },
  "/hr/expenses/settings": { ...HR_DEFAULT_EXPENSE_SETTINGS, payerIds: ["u7"], people: [{ id: "u7", name: "Asha Sample" }], used: [], keysReady: true, chainConfigured: true, canEdit: true },
  "/hr/help/committee": {
    settings: { version: 1, poshDays: {}, remindBeforeDays: 5, keepYears: 7, outsideHelp: "" },
    members: [{ id: "m1", person: { id: "u7", name: "Asha Sample" }, name: "Asha Sample", role: "MEMBER", kinds: ["POSH"], since: "2026-01-01" }],
    open: [], changes: [], keysReady: true, canEdit: true
  },
  "/hr/settings": { enabled: true, noticeDaysByType: {}, probationReviewCheckpoints: [], includeBankInPayrollExport: false, payrollExportProfile: "GENERIC", checkerFallbackToSuperAdmin: false, positionRequired: false, overBudgetRule: "ANYONE", hrRecordRetentionYears: 8, accessLogRetentionYears: 7, updatedAt: null, encryptionKeysConfigured: true }
};

async function mount(node: ReactElement, at = "/app/settings") {
  get.mockImplementation(async (url: string) => {
    if (url in ROUTES) return { data: ROUTES[url] };
    throw Object.assign(new Error(url), { response: { status: 403, data: {} } });
  });
  const router = createMemoryRouter([{ path: "*", element: node }], { initialEntries: [at] });
  const host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  act(() => root!.render(createElement(QueryClientProvider, { client }, createElement(RouterProvider, { router }))));
  for (let i = 0; i < 6; i++) await act(async () => { await new Promise((r) => setTimeout(r, 5)); });
}
const text = () => document.body.textContent ?? "";
const tabs = () => [...document.querySelectorAll('[role="tab"]')].map((t) => t.textContent);
/** Disabled itself or by its fieldset, as the browser sees it. */
const locked = (label: string) => {
  const found = [...document.querySelectorAll("label")].find((l) => l.textContent?.trim().startsWith(label));
  expect(found, label).toBeTruthy();
  return document.getElementById(found!.getAttribute("for")!)!.matches(":disabled");
};

describe("Workspace settings for an HR Admin", () => {
  it("shows the two tabs only, opens on the one a link may name, and fetches nothing of the others", async () => {
    signIn("HR_ADMIN");
    await mount(createElement(WorkspaceSettingsPage), "/app/settings?tab=billing");
    expect(tabs()).toEqual(["Attendance & Leave", "People (HR)"]);
    expect(document.querySelector('[role="tab"][data-state="active"]')?.textContent).toBe("Attendance & Leave");
    const asked = get.mock.calls.map(([url]) => String(url));
    expect(asked.length).toBeGreaterThan(0);
    expect(asked.filter((url) => !/^\/(attendance|leave|hr)\//.test(url))).toEqual([]);
  });

  it("is in the sidebar for a super admin and an HR Admin, not for HR, Admin or an HR Admin without hr:config", () => {
    const item = nav.find((n) => n.to === "/app/settings")!;
    const may = (role: string, permissions: string[]) => isVisible(item, { role, permissions });
    expect([may("SUPER_ADMIN", []), may("HR_ADMIN", ["hr:config"]), may("HR_ADMIN", []), may("HR", ["hr:view"]), may("ADMIN", ["users:manage"])]).toEqual([true, true, false, false, false]);
  });
});

describe("fields that only a super admin changes", () => {
  function Policies({ part }: { part: "policies" | "periods" }) {
    return createElement(HrmsFields, { form: useHrmsSettingsForm(false, () => undefined), part });
  }
  const cases: Array<{ name: string; node: ReactElement; why: string; reserved: string[]; open: string[] }> = [
    { name: "pay", node: createElement(HrPaySettings, { readOnly: false }), why: "Only a super admin can change who may see pay.", reserved: ["People see their own pay", "Managers see their team's pay", "Include pay in the payroll export"], open: ["Currency", "Least share of basic pay"] },
    { name: "helpdesk", node: createElement(HrHelpdeskSettings, { readOnly: false }), why: "Only a super admin can let AI read a category's requests.", reserved: ["AI may read these requests"], open: ["Category 1 name"] },
    { name: "policies", node: createElement(Policies, { part: "policies" }), why: "it decides who approves HR's own changes", reserved: ["Let a super admin approve", "Include bank details"], open: ["A hiring request must name a position"] },
    { name: "retention", node: createElement(Policies, { part: "periods" }), why: "the log shows who in HR opened which record", reserved: ["Keep data access log rows"], open: ["Keep HR records"] }
  ];
  for (const c of cases) {
    it(`${c.name}: locked with the reason for an HR Admin, open for a super admin`, async () => {
      signIn("HR_ADMIN");
      await mount(c.node);
      expect(text()).toContain(c.why);
      expect(c.reserved.map(locked)).toEqual(c.reserved.map(() => true));
      expect(c.open.map(locked)).toEqual(c.open.map(() => false));
      act(() => root?.unmount());
      document.body.innerHTML = "";
      signIn("SUPER_ADMIN");
      await mount(c.node);
      expect(text()).not.toContain(c.why);
      expect(c.reserved.map(locked)).toEqual(c.reserved.map(() => false));
    });
  }

  const both = async (node: ReactElement, check: (superAdmin: boolean) => void | Promise<void>) => {
    for (const role of ["HR_ADMIN", "SUPER_ADMIN"]) {
      signIn(role);
      await mount(node);
      await check(role === "SUPER_ADMIN");
      act(() => root?.unmount());
      document.body.innerHTML = "";
    }
  };
  const press = async (el: Element) => {
    await act(async () => {
      (el as HTMLElement).click();
      await new Promise((r) => setTimeout(r, 5));
    });
  };

  it("offers: whether they need approval, and whether approvers see the pay", () =>
    both(createElement(HrInterviewOfferSettings, { readOnly: false }), (superAdmin) => {
      expect(text().includes("Only a super admin can change these two")).toBe(!superAdmin);
      expect([locked("Offers need approval"), locked("Approvers see the pay"), locked("Days to accept an offer")]).toEqual([!superAdmin, !superAdmin, false]);
    }));

  it("modules: an HR Admin may switch payroll, helpdesk and core on but not off, and the others both ways", async () => {
    const Modules = () => createElement(HrmsFields, { form: useHrmsSettingsForm(false, () => undefined), part: "modules" });
    const stored = ROUTES["/hr/settings"] as object;
    const status = ROUTES["/hr/status"];
    const all = { ...on, documents: true, onboarding: true, offboarding: true, payroll: true };
    ROUTES["/hr/status"] = { entitled: all, enabled: all };
    try {
      for (const saved of [true, false]) {
        ROUTES["/hr/settings"] = { ...stored, enabled: true, payrollEnabled: saved, helpdeskEnabled: saved, documentsEnabled: true };
        await both(createElement(Modules), (superAdmin) => {
          const off = (key: string) => document.getElementById(`hrms-switch-${key}`)!.matches(":disabled");
          expect(["payrollEnabled", "helpdeskEnabled"].map(off)).toEqual([saved && !superAdmin, saved && !superAdmin]);
          expect([off("enabled"), off("documentsEnabled")]).toEqual([!superAdmin, false]);
          expect(text().includes("Only a super admin can switch this off.")).toBe(!superAdmin);
        });
      }
    } finally {
      ROUTES["/hr/settings"] = stored;
      ROUTES["/hr/status"] = status;
    }
  });

  it("leave types: a new one always needs approval, and one without approval is not switched on", () =>
    both(createElement(LeaveTypesSection, { readOnly: false }), async (superAdmin) => {
      expect(document.querySelector('[aria-label^="Blood donation:"]')!.matches(":disabled")).toBe(!superAdmin);
      expect(document.querySelector('[aria-label^="Casual leave:"]')!.matches(":disabled")).toBe(false);
      await press([...document.querySelectorAll("button")].find((b) => b.textContent === "Add leave type")!);
      expect([locked("Needs approval"), locked("Paid leave")]).toEqual([!superAdmin, false]);
      expect(text().includes("Only a super admin can let requests through without approval.")).toBe(!superAdmin);
    }));

  it("a leave type without approval: only its name, colour and approval are an HR Admin's to change", () =>
    both(createElement(LeaveTypesSection, { readOnly: false }), async (superAdmin) => {
      const reserved = ["Days a year", "Carry forward up to", "Paid leave", "Granted per event", "Allow a negative balance"];
      const reason = "This leave type needs no approval, so only a super admin can change the locked settings. Switch approval on first.";
      await press(document.querySelector('[aria-label="Edit Blood donation"]')!);
      expect(reserved.map(locked)).toEqual(reserved.map(() => !superAdmin));
      expect([locked("Name"), locked("Needs approval")]).toEqual([false, false]);
      expect(text().includes(reason)).toBe(!superAdmin);
      await press(document.getElementById("lt-approval")!);
      expect(reserved.map(locked)).toEqual(reserved.map(() => false));
    }));

  it("leave and work from home: who decides, outside approvals and approval itself", async () => {
    const leave = { leaveEnabled: true, leaveYearStartMonth: 1, leaveApprovalFallback: "ADMINS", trustExternalApprovals: false, leaveLiabilityEnabled: false } as never;
    await both(createElement(LeaveSettingsFields, { saved: leave, values: leave, readOnly: false, enabledTypes: 1, onChange: () => undefined }), (superAdmin) => {
      expect(locked("Trust approvals")).toBe(!superAdmin);
      expect([...document.querySelectorAll("[aria-disabled=true]")].some((el) => el.textContent?.includes("When a person has no manager"))).toBe(!superAdmin);
      expect(text().includes("Only a super admin can change who decides")).toBe(!superAdmin);
    });
    const wfh = { wfhEnabled: true, wfhDaysPerQuarter: 6, wfhWorkModes: ["HYBRID"], wfhRequiresApproval: true, wfhOverQuotaRule: "BLOCK" } as never;
    await both(createElement(WfhFields, { values: wfh, disabled: false, changed: () => false, stage: () => undefined, entitled: true }), (superAdmin) => {
      expect(locked("Requests need approval")).toBe(!superAdmin);
    });
  });

  it("who pays claims and who sits on the committee: shown, without a way to add or remove", async () => {
    for (const [role, buttons] of [["HR_ADMIN", 0], ["SUPER_ADMIN", 1]] as const) {
      signIn(role);
      await mount(createElement(HrPrivateSettings, { readOnly: false }));
      expect(text()).toContain("Asha Sample");
      expect(text().includes("Only a super admin can choose who reads private reports.")).toBe(role === "HR_ADMIN");
      expect([...document.querySelectorAll("button")].filter((b) => b.textContent === "Add member")).toHaveLength(buttons);
      expect(locked("Keep a closed report, years")).toBe(false);
      act(() => root?.unmount());
      document.body.innerHTML = "";
      await mount(createElement(HrExpenseSettings, { readOnly: false }));
      expect(text().includes("Only a super admin can choose who pays claims.")).toBe(role === "HR_ADMIN");
      expect(document.querySelector('[aria-label="Remove Asha Sample from Finance people"]')!.matches(":disabled")).toBe(role === "HR_ADMIN");
      act(() => root?.unmount());
      document.body.innerHTML = "";
    }
  });
});
