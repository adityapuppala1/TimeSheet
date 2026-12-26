/** Round 3 phase 4: My profile in the HR profile layout (mode "self"). */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, createElement, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter, Route, Routes, useLocation } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HrDocumentView, HrProfileView } from "@timesheet/shared";
import { MyHrProfilePage, MyHrProfileRedirect } from "../../src/pages/MyHrProfile";
import { useAuthStore } from "../../src/store/auth";

const get = vi.fn();
vi.mock("../../src/services/api", () => ({
  api: { get: (...a: unknown[]) => get(...a), post: vi.fn(), patch: vi.fn(), delete: vi.fn() },
  fileUrl: () => null,
  teamApi: { reports: async () => (await get("/team/reports")).data }
}));

const src = (p: string) => readFileSync(resolve(__dirname, "../../src", p), "utf8");

const view = (over: Partial<HrProfileView> = {}): HrProfileView => ({
  userId: "u1", name: "Asha Test", workEmail: "asha@example.test", employeeCode: "E-7", designation: "Engineer", department: "Platform", joinDate: "2024-01-15",
  phoneNumber: null, personalEmail: null, currentAddress: null, permanentAddress: null, emergencyContacts: [], bloodGroup: null, maritalStatus: null, nationality: null,
  noticePeriodDays: 30,
  sensitive: {
    legalName: { masked: "A**** T***", pending: false },
    dateOfBirth: { masked: "**-**-1990", pending: false },
    pan: { masked: "*****234F", pending: false },
    aadhaarLast4: { masked: null, pending: false },
    uan: { masked: null, pending: false },
    bank: { masked: "HDFC · ****6789", pending: false }
  },
  can: { edit: true, editNoticePeriod: false, requestChange: true, reveal: true },
  moduleEnabled: true, updatedAt: "2026-12-01T00:00:00Z", ...over
});
const doc: HrDocumentView = {
  id: "d1", userId: "u1", type: { id: "t1", name: "Passport", category: "IDENTITY", restricted: false, maskedCopyOnly: false }, status: "VERIFIED",
  fileName: "passport.pdf", mime: "application/pdf", sizeBytes: 1024, expiresOn: null, expiryState: "none", expiryDaysLeft: null, uploadedAt: "2026-12-01T00:00:00Z",
  uploadedBy: { id: "u1", name: "Asha Test" }, decidedAt: null, decidedBy: null, rejectReason: null, deleted: false, purgePending: false, locked: false,
  can: { download: true, verify: false, reject: false, delete: false, requestPurge: false }
} as HrDocumentView;

function serve(v: HrProfileView) {
  get.mockReset().mockImplementation(async (url: string) => {
    if (url === "/hr/status") return { data: { entitled: { core: true, documents: true }, enabled: { core: true, documents: true }, documentStorageMb: 0, hasChangeRequests: false } };
    if (url === "/team/reports") return { data: [{ id: "r1", name: "Ravi Report", email: "ravi@example.test", avatarUrl: null }] };
    if (url.includes("/requests")) return { data: [] };
    if (url === "/hr/documents/types") return { data: [] };
    if (url.includes("documents")) return { data: [doc] };
    if (url.includes("payroll") || url.includes("exit")) return { data: null };
    return { data: v };
  });
}

let root: Root | undefined;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  useAuthStore.setState({ user: { id: "u1", permissions: [], manager: { id: "m1", name: "Mira Manager", email: "mira@example.test" } } as never });
});
afterEach(() => {
  if (root) act(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = "";
  useAuthStore.setState({ user: undefined });
});

function mount(node: ReactElement, at = "/app/profile") {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(createElement(QueryClientProvider, { client: qc }, createElement(MemoryRouter, { initialEntries: [at] }, node))));
}
const flush = async () => {
  for (let i = 0; i < 8; i++) await act(async () => {
      await new Promise((r) => setTimeout(r, 5));
    });
};
const button = (label: string) => [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === label || b.getAttribute("aria-label") === label);
const tab = (name: string) => [...document.querySelectorAll('[role="tab"]')].find((t) => t.textContent === name) as HTMLElement | undefined;
const openTab = (name: string) => act(async () => {
    tab(name)!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }));
  });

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

describe("My profile (self mode)", () => {
  it("shows the HR header, identity chips, completeness and every tab including Team and Account", async () => {
    serve(view());
    mount(createElement(MyHrProfilePage, { account: createElement("p", null, "account-settings") }));
    await flush();
    const text = document.body.textContent ?? "";
    expect(text).toContain("Asha Test");
    expect(text).toContain("asha@example.test · E-7");
    expect(text).toContain("Engineer");
    expect(text).toMatch(/Your HR record is \d+ of \d+ filled/);
    for (const name of ["Personal", "Contact", "Bank & IDs", "Documents", "Policies", "Team", "Account"]) expect(tab(name), name).toBeTruthy();
    await openTab("Account");
    expect(document.body.textContent).toContain("account-settings");
  });

  it("renders no HR-only controls: no notice-period input, no export or exit recording, no deleted-documents toggle", async () => {
    serve(view());
    mount(createElement(MyHrProfilePage));
    await flush();
    const text = document.body.textContent ?? "";
    expect(text).toContain("Set by HR");
    expect(text).not.toContain("Notice period (days)");
    expect(text).not.toContain("Export record");
    expect(text).not.toContain("Record an exit");
    expect(text).not.toContain("Start joining checklist");
    expect(tab("Account")).toBeUndefined();
  });

  it("a locked field shows its masked value with Request change", async () => {
    serve(view());
    mount(createElement(MyHrProfilePage));
    await flush();
    await openTab("Bank & IDs");
    expect(document.body.textContent).toContain("*****234F");
    expect(button("Request change to PAN")).toBeTruthy();
  });

  it("the Documents tab offers View and Download but never Delete or a deleted-documents toggle", async () => {
    serve(view());
    mount(createElement(MyHrProfilePage));
    await flush();
    await openTab("Documents");
    await flush();
    expect(button("View Passport")).toBeTruthy();
    expect(button("Delete Passport")).toBeUndefined();
    expect(await menuNames("Passport")).toEqual(["Download Passport"]);
    expect(document.body.textContent).not.toContain("Show deleted");
  });

  it("the Team tab lists the manager and direct reports", async () => {
    serve(view());
    mount(createElement(MyHrProfilePage));
    await flush();
    await openTab("Team");
    await flush();
    expect(document.body.textContent).toContain("Mira Manager");
    expect(document.body.textContent).toContain("Ravi Report");
  });

  it("/app/profile/hr forwards to /app/profile with its ?tab= intact", async () => {
    get.mockReset().mockResolvedValue({ data: null });
    const Where = () => {
      const loc = useLocation();
      return createElement("p", null, `at:${loc.pathname}${loc.search}`);
    };
    mount(
      createElement(
        Routes,
        null,
        createElement(Route, { path: "/app/profile/hr", element: createElement(MyHrProfileRedirect) }),
        createElement(Route, { path: "/app/profile", element: createElement(Where) })
      ),
      "/app/profile/hr?tab=policies"
    );
    await flush();
    expect(document.body.textContent).toContain("at:/app/profile?tab=policies");
  });
});

describe("wiring", () => {
  it("Profile uses the HR layout with the account settings as its Account tab while People (HR) is in the plan", () => {
    const text = src("pages/Profile.tsx");
    expect(text).toMatch(/status\?\.entitled\.core/);
    expect(text).toContain("<MyHrProfilePage account={<AccountSettings embedded />} />");
  });
  it("the redirect keeps the search string", () => {
    expect(src("pages/MyHrProfile.tsx")).toContain("to={`/app/profile${search}`}");
  });
});
