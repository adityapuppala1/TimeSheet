/** Plan 2 Task 7: My HR profile. Pure helpers, the reveal rules, the read-only state, and the route wiring. */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, createElement, useState, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HR_AADHAAR_FULL_MESSAGE, type HrProfileView } from "@timesheet/shared";
import { HrProfileChangeDialog } from "../../src/components/people/HrProfileChangeDialog";
import { HrSensitiveFieldRow } from "../../src/components/people/HrSensitiveFieldRow";
import { bankConfirmProblem, profileUpdateDiff, sensitiveInputProblem } from "../../src/lib/hr-profile";
import { MyHrProfilePage } from "../../src/pages/MyHrProfile";

const get = vi.fn();
const post = vi.fn();
const patch = vi.fn();
vi.mock("../../src/services/api", () => ({ api: { get: (...a: unknown[]) => get(...a), post: (...a: unknown[]) => post(...a), patch: (...a: unknown[]) => patch(...a) }, fileUrl: () => null }));

const src = (p: string) => readFileSync(resolve(__dirname, "../../src", p), "utf8");
const SECRET = "ABCDE1234F";

const view = (over: Partial<HrProfileView> = {}): HrProfileView => ({
  userId: "u1",
  name: "Asha Test",
  workEmail: "asha@example.test",
  employeeCode: null,
  designation: null,
  department: null,
  joinDate: null,
  phoneNumber: null,
  personalEmail: null,
  currentAddress: null,
  permanentAddress: null,
  emergencyContacts: [],
  bloodGroup: null,
  maritalStatus: null,
  nationality: null,
  noticePeriodDays: null,
  sensitive: {
    legalName: { masked: "A**** T***", pending: false },
    dateOfBirth: { masked: "**-**-1990", pending: false },
    pan: { masked: "*****234F", pending: false },
    aadhaarLast4: { masked: null, pending: false },
    uan: { masked: null, pending: false },
    bank: { masked: "HDFC · ****6789", pending: false }
  },
  can: { edit: true, editNoticePeriod: false, requestChange: true, reveal: true },
  moduleEnabled: true,
  updatedAt: "2026-12-01T00:00:00Z",
  ...over
});

let root: Root | undefined;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
});
afterEach(() => {
  if (root) act(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = "";
  vi.useRealTimers();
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
  for (let i = 0; i < 6; i++) await act(async () => void (await new Promise((r) => setTimeout(r, 5))));
};
const button = (label: string) => [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === label || b.getAttribute("aria-label") === label);
const click = async (label: string) =>
  act(async () => {
    button(label)!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });

describe("pure helpers", () => {
  it("profileUpdateDiff sends only changed keys", () => {
    const v = view({ nationality: "Indian", emergencyContacts: [] });
    expect(profileUpdateDiff(v, { nationality: "Indian", personalEmail: "a@example.test", emergencyContacts: [] })).toEqual({ personalEmail: "a@example.test" });
    expect(profileUpdateDiff(v, { bloodGroup: null, nationality: " Indian " })).toEqual({});
  });

  it("sensitiveInputProblem refuses a 12-digit Aadhaar with the shared message before any request (Review Focus 1)", () => {
    for (const value of ["123456789012", "1234 5678 9012", "1234-5678-9012"]) {
      expect(sensitiveInputProblem({ field: "aadhaarLast4", value })).toBe(HR_AADHAAR_FULL_MESSAGE);
    }
    expect(sensitiveInputProblem({ field: "aadhaarLast4", value: "9012" })).toBeNull();
    expect(post).not.toHaveBeenCalled();
  });

  it("bankConfirmProblem catches a mismatched confirmation", () => {
    expect(bankConfirmProblem("000123456789", "000123456780")).toBe("The account numbers don't match.");
    expect(bankConfirmProblem("0001 2345 6789", "000123456789")).toBeNull();
  });
});

describe("reveal", () => {
  it("is never wrapped in useQuery or useMutation", () => {
    for (const file of ["components/people/HrSensitiveFieldRow.tsx", "components/people/HrProfileTabs.tsx", "components/people/HrProfileChangeDialog.tsx", "pages/MyHrProfile.tsx"]) {
      const text = src(file).replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
      expect(text, file).not.toMatch(/use(Query|Mutation)\([^)]*reveal/s);
      expect(text, file).not.toMatch(/useMutation/);
    }
    const apiText = src("services/hr-api.ts");
    expect(apiText).toMatch(/reveal: async \(userId/);
  });

  const row = (over: Partial<Parameters<typeof HrSensitiveFieldRow>[0]> = {}) =>
    createElement(HrSensitiveFieldRow, { userId: "me", field: "pan", masked: "*****234F", pending: false, canReveal: true, canRequest: true, onRequest: () => undefined, ...over });

  it("shows the value, keeps it out of every cache, and Hide clears it", async () => {
    post.mockReset().mockResolvedValue({ data: { field: "pan", value: SECRET } });
    const qc = mount(row());
    expect(document.body.textContent).toContain("Viewing is recorded in the audit log.");
    await click("Show PAN");
    expect(document.body.textContent).toContain(SECRET);
    const dump = () => JSON.stringify([qc.getMutationCache().getAll().map((m) => m.state), qc.getQueryCache().getAll().map((q) => q.state)]);
    expect(dump()).not.toContain(SECRET);
    await click("Hide");
    expect(document.body.textContent).not.toContain(SECRET);
  });

  it("clears a revealed value on unmount and drops a late response", async () => {
    let resolveLate!: (v: unknown) => void;
    post.mockReset().mockReturnValue(new Promise((r) => (resolveLate = r)));
    mount(row());
    await click("Show PAN");
    act(() => root!.unmount());
    root = undefined;
    await act(async () => resolveLate({ data: { field: "pan", value: SECRET } }));
    expect(document.body.textContent).not.toContain(SECRET);
  });

  it("drops a response that lands after the masked value changed", async () => {
    let resolveLate!: (v: unknown) => void;
    post.mockReset().mockReturnValue(new Promise((r) => (resolveLate = r)));
    mount(row());
    await click("Show PAN");
    act(() => root!.render(createElement(QueryClientProvider, { client: new QueryClient() }, createElement(MemoryRouter, null, row({ masked: "*****999Z" })))));
    await act(async () => resolveLate({ data: { field: "pan", value: SECRET } }));
    expect(document.body.textContent).not.toContain(SECRET);
  });

  it("forgets the value after 60 seconds", async () => {
    vi.useFakeTimers();
    post.mockReset().mockResolvedValue({ data: { field: "pan", value: SECRET } });
    mount(row());
    await click("Show PAN");
    expect(document.body.textContent).toContain(SECRET);
    await act(async () => void vi.advanceTimersByTime(60_001));
    expect(document.body.textContent).not.toContain(SECRET);
  });

  it("has no Show button without can.reveal", () => {
    mount(row({ canReveal: false }));
    expect(button("Show PAN")).toBeUndefined();
  });
});

describe("MyHrProfilePage", () => {
  const serve = (v: HrProfileView) =>
    get.mockReset().mockImplementation(async (url: string) => ({ data: url.endsWith("/requests") ? [] : v }));

  it("shows the read-only banner and no edit or request controls when moduleEnabled is false (Review Focus 5)", async () => {
    serve(view({ moduleEnabled: false }));
    mount(createElement(MyHrProfilePage));
    await flush();
    await flush();
    expect(document.body.textContent).toContain("People (HR) is switched off, so your HR profile is read-only.");
    expect(button("Save")).toBeUndefined();
    expect(button("Request change to PAN")).toBeUndefined();
    expect(document.querySelector("input[type=email]")).toBeNull();
  });

  it("offers Request change and Save, and never a notice-period input to an owner", async () => {
    serve(view());
    mount(createElement(MyHrProfilePage));
    await flush();
    await flush();
    expect(button("Save")).toBeTruthy();
    expect(document.body.textContent).toContain("Set by HR");
    expect(document.body.textContent).not.toContain("Notice period (days)");
    expect(document.body.textContent).toContain("A**** T***");
  });

  it("keeps the active tab and the other tab's unsaved edits after a save", async () => {
    let served = view();
    get.mockReset().mockImplementation(async (url: string) => ({ data: url.endsWith("/requests") ? [] : served }));
    patch.mockReset().mockImplementation(async () => {
      served = view({ updatedAt: "2026-12-14T10:00:00Z", emergencyContacts: [{ name: "Ravi", relationship: "Brother", phone: "+919876543210" }] });
      return { data: served };
    });
    mount(createElement(MyHrProfilePage));
    await flush();
    await flush();
    const typeInto = async (el: HTMLInputElement, v: string) =>
      act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(el, v);
        el.dispatchEvent(new Event("input", { bubbles: true }));
      });
    const input = (label: string) => document.getElementById([...document.querySelectorAll("label")].find((l) => l.textContent === label)!.htmlFor) as HTMLInputElement;
    const tab = (name: string) => [...document.querySelectorAll('[role="tab"]')].find((t) => t.textContent === name) as HTMLElement;
    const openTab = (name: string) => act(async () => void tab(name).dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 })));
    await typeInto(input("Nationality"), "Indian");
    await openTab("Contact");
    await click("Add a contact");
    await typeInto(input("Name"), "Ravi");
    await typeInto(input("Relationship"), "Brother");
    await typeInto(input("Phone"), "+919876543210");
    await click("Save");
    await flush();
    expect(patch).toHaveBeenCalledTimes(1);
    expect(tab("Contact").getAttribute("aria-selected")).toBe("true");
    await openTab("Personal");
    expect(input("Nationality").value).toBe("Indian");
  });

  it("shows the server message when loading fails, with a retry", async () => {
    get.mockReset().mockRejectedValue({ response: { data: { message: "Nope." } } });
    mount(createElement(MyHrProfilePage));
    await flush();
    await flush();
    expect(document.body.textContent).toContain("Nope.");
    expect(button("Try again")).toBeTruthy();
  });
});

describe("HrProfileChangeDialog", () => {
  const PAN = "QWERT9876Z";
  const ACCT = "998877665544";
  const typeInto = async (el: HTMLInputElement | HTMLTextAreaElement, v: string) =>
    act(async () => {
      const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(el, v);
      el.dispatchEvent(new Event("input", { bubbles: true }));
    });
  const byLabel = (label: string) => document.getElementById([...document.querySelectorAll("label")].find((l) => l.textContent === label)!.htmlFor) as HTMLInputElement;
  const dump = (qc: QueryClient) => JSON.stringify([qc.getMutationCache().getAll().map((m) => m.state), qc.getQueryCache().getAll().map((q) => q.state)]);

  function Harness({ initial }: Readonly<{ initial: "pan" | "bank" }>) {
    const [field, setField] = useState<"pan" | "bank" | null>(initial);
    return createElement(
      "div",
      null,
      createElement("button", { onClick: () => setField(initial) }, "open"),
      createElement(HrProfileChangeDialog, { userId: "me", field, onClose: () => setField(null), onCloseFocus: () => undefined })
    );
  }

  beforeEach(() => {
    vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  });

  it("never lets the typed PAN or bank number reach a cache, and reopens empty", async () => {
    post.mockReset().mockResolvedValue({ data: { id: "r1" } });
    const qc = mount(createElement(Harness, { initial: "pan" }));
    await flush();
    await typeInto(byLabel("New pan"), PAN);
    await typeInto(document.querySelector("textarea")!, "Card was replaced");
    expect(dump(qc)).not.toContain(PAN);
    await click("Send for approval");
    await flush();
    expect(post).toHaveBeenCalledTimes(1);
    expect(dump(qc)).not.toContain(PAN);
    expect(document.querySelector("[role=dialog]")).toBeNull();
    await click("open");
    await flush();
    expect(byLabel("New pan").value).toBe("");
    expect(document.querySelector("textarea")!.value).toBe("");
  });

  it("keeps the form and shows the server message when the request is rejected", async () => {
    post.mockReset().mockRejectedValue({ response: { data: { message: "A change for this field is already pending." } } });
    const qc = mount(createElement(Harness, { initial: "bank" }));
    await flush();
    await typeInto(byLabel("Account number"), ACCT);
    await typeInto(byLabel("Confirm account number"), ACCT);
    await typeInto(byLabel("IFSC"), "HDFC0001234");
    await typeInto(byLabel("Bank name"), "HDFC Bank");
    await typeInto(byLabel("Account holder"), "Asha Test");
    await typeInto(document.querySelector("textarea")!, "Moved to a new bank");
    await click("Send for approval");
    await flush();
    expect(post).toHaveBeenCalledTimes(1);
    expect(document.querySelector("[role=alert]")?.textContent).toContain("A change for this field is already pending.");
    expect(byLabel("Account number").value).toBe(ACCT);
    expect(dump(qc)).not.toContain(ACCT);
  });
});

describe("wiring", () => {
  it("App.tsx serves /app/profile/hr without a permission gate", () => {
    const line = src("App.tsx")
      .split("\n")
      .find((l) => l.includes('path: "profile/hr"'));
    expect(line).toBeTruthy();
    expect(line).not.toMatch(/RequirePermission|RequireHrms|RequireRole/);
  });

  it("the celebrations card makes the birthday read-only and links to My HR profile while core is enabled", () => {
    const text = src("components/attendance/Celebrations.tsx");
    expect(text).toMatch(/hrStatus\?\.enabled\.core === true/);
    expect(text).toMatch(/hrStatus === undefined/);
    expect(text).toMatch(/readOnly=\{dobLocked\}/);
    expect(text).toContain('to="/app/profile/hr"');
    expect(text).toContain("Change it from My HR profile");
  });

  it("Profile shows the HR layout only while People (HR) is in the plan", () => {
    const text = src("pages/Profile.tsx");
    expect(text).toMatch(/status\?\.entitled\.core/);
    expect(text).toContain("MyHrProfilePage");
  });
});
