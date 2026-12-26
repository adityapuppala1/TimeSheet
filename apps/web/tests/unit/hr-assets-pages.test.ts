// @vitest-environment jsdom
/** HRMS programme phase 5: the asset register, one asset, and My assets. Invented data only. */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, createElement, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { RouterProvider, createMemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { assetCsvRows, assetTag, rowButton } from "../../src/lib/hr-assets";
import { HrAssetSettings } from "../../src/components/people/HrAssetSettings";
import { MyAssetsPage } from "../../src/pages/MyAssets";
import { PeopleAssetPage, PeopleAssetsPage } from "../../src/pages/PeopleAssets";
import { useAuthStore } from "../../src/store/auth";

const get = vi.fn();
const post = vi.fn();
const put = vi.fn();
const del = vi.fn();
vi.mock("../../src/services/api", async (original) => ({
  ...(await original<typeof import("../../src/services/api")>()),
  api: { get: (...a: unknown[]) => get(...a), post: (...a: unknown[]) => post(...a), put: (...a: unknown[]) => put(...a), delete: (...a: unknown[]) => del(...a), defaults: { baseURL: "/api" } },
  fileUrl: () => null
}));

let root: Root | undefined;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal("Request", class { url: string; signal: AbortSignal; method = "GET"; constructor(url: string, init?: { signal?: AbortSignal }) { this.url = url; this.signal = init?.signal as AbortSignal; } });
  get.mockReset();
  post.mockReset();
  put.mockReset();
  del.mockReset();
  useAuthStore.setState({ user: { id: "me1", name: "Meera Test", role: "HR", permissions: ["hr:view"] } as never, hydrated: true } as never);
});
afterEach(() => {
  if (root) act(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = "";
});

function mount(node: ReactElement, path: string, at: string) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const router = createMemoryRouter([{ path, element: node }, { path: "*", element: createElement("p", null, "Another page") }], { initialEntries: [at] });
  const host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(createElement(QueryClientProvider, { client: qc }, createElement(RouterProvider, { router }))));
}
const flush = async () => {
  for (let i = 0; i < 6; i++) await act(async () => { await new Promise((r) => setTimeout(r, 5)); });
};
const text = () => document.body.textContent ?? "";
const button = (label: string) => [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === label);

const NONE = { reserve: false, release: false, issue: false, return: false, repair: false, restock: false, lose: false, retire: false, remind: false };
const row = (id: string, status: string, overdue: string | null, can: Partial<typeof NONE> = {}) => ({ can: { ...NONE, ...can }, id, code: `AST-${id}`, type: { id: "t1", name: "Laptop" }, model: "ThinkPad T14", condition: "GOOD", status, holder: status === "IN_STOCK" ? null : { person: null, preJoinerId: null, name: "Karan Test", detail: "Left 21 December" }, site: null, warrantyEndsOn: "2028-03-01", warranty: "OK", overdue });
const LIST = {
  items: [row("00171", "ISSUED", "LEFT"), row("00190", "RESERVED", null)],
  total: 2,
  page: 1,
  numbers: { issued: 164, issuedTo: 128, inStock: 21, topInStock: { type: "Laptop", count: 9 }, repair: 6, repairOver14Days: 2, notReturned: 1, warrantyEnding: 0, confirmWaiting: 0 },
  types: [{ id: "t1", name: "Laptop" }],
  sites: [{ id: "s1", name: "Pune office" }],
  can: { add: false, import: false, configure: false, seeCost: false }
};
const serve = (routes: Record<string, unknown>) =>
  get.mockImplementation(async (url: string) => {
    for (const [end, data] of Object.entries(routes)) if (url.endsWith(end)) return { data };
    throw new Error(`unexpected ${url}`);
  });

describe("the register", () => {
  it("shows the numbers and rows, and offers no work a reader may not do", async () => {
    serve({ "/hr/assets": LIST });
    mount(createElement(PeopleAssetsPage), "/app/people/assets", "/app/people/assets");
    await flush();
    for (const words of ["Company equipment, and who has it.", "Issued", "to 128 people", "9 are laptops", "2 over 14 days", "Not returned", "Left 21 December", "Mar 2028", "Reserved"]) expect(text(), words).toContain(words);
    expect(button("Add asset")).toBeUndefined();
    expect(button("Import")).toBeUndefined();
    expect([...document.querySelectorAll("a")].map((a) => a.textContent)).not.toContain("Remind");
    // The sites come with the list: the HR-only scope options are never asked for.
    expect(text()).toContain("Pune office");
    expect(get.mock.calls.map((c) => String(c[0])).filter((u) => u.includes("scope-options"))).toEqual([]);
  });

  it("gives a row the button its own flags allow, whatever the register-wide ones say", async () => {
    serve({ "/hr/assets": { ...LIST, items: [row("00171", "ISSUED", "LEFT", { remind: true }), row("00190", "RESERVED", null, { issue: true })] } });
    mount(createElement(PeopleAssetsPage), "/app/people/assets", "/app/people/assets");
    await flush();
    const links = [...document.querySelectorAll("a")].map((a) => a.getAttribute("aria-label"));
    expect(links).toContain("Remind AST-00171");
    expect(links).toContain("Issue AST-00190");
  });

  it("deletes with the version shown, and does not ask for the deleted asset again", async () => {
    const can = { ...NONE, edit: true, remove: true, seeCost: false };
    serve({ "/hr/assets/a1": { ...row("00133", "IN_STOCK", null), id: "a1", seen: 3, serial: "S1", purchasedOn: null, cost: null, currency: "INR", note: "", issue: null, earlier: [], history: [], can } });
    del.mockResolvedValue({ data: undefined });
    mount(createElement(PeopleAssetPage), "/app/people/assets/:id", "/app/people/assets/a1");
    await flush();
    await act(async () => { button("Delete")!.dispatchEvent(new MouseEvent("click", { bubbles: true })); });
    await act(async () => { [...document.querySelectorAll("button")].filter((b) => b.textContent?.trim() === "Delete").at(-1)!.dispatchEvent(new MouseEvent("click", { bubbles: true })); });
    await flush();
    expect(del).toHaveBeenCalledWith("/hr/assets/a1", { data: { seen: 3 } });
    expect(text()).toContain("Another page");
    expect(get).toHaveBeenCalledTimes(1);
  });

  it("shows only the actions the asset's flags allow", async () => {
    const can = { reserve: false, release: false, issue: true, return: false, repair: false, restock: false, lose: false, retire: false, edit: false, remind: false, remove: false, seeCost: false };
    serve({ "/hr/assets/a1": { ...row("00133", "IN_STOCK", null), id: "a1", seen: 1, serial: "S1", purchasedOn: null, cost: null, currency: "INR", note: "", issue: null, earlier: [], history: [], can } });
    mount(createElement(PeopleAssetPage), "/app/people/assets/:id", "/app/people/assets/a1");
    await flush();
    expect(button("Issue")).toBeTruthy();
    for (const label of ["Reserve", "Retire", "Edit", "Delete", "Remind"]) expect(button(label), label).toBeUndefined();
    expect(text()).not.toContain("Cost");
  });

  it("has no Try again for an asset that is not there", async () => {
    get.mockRejectedValue({ response: { status: 404, data: { message: "That asset was not found." } } });
    mount(createElement(PeopleAssetPage), "/app/people/assets/:id", "/app/people/assets/zz");
    await flush();
    expect(text()).toContain("That asset was not found.");
    expect(button("Try again")).toBeUndefined();
  });
});

describe("My assets", () => {
  it("confirms receipt", async () => {
    const item = { issueId: "i1", code: "AST-00184", type: "Laptop", model: "MacBook Air", serial: "S9", issuedOn: "2026-12-01", condition: "NEW", dueBackOn: null, note: "", confirmText: "I have received this equipment.", confirm: { state: "WAITING", at: null, note: "" } };
    serve({ "/hr/assets/mine": { items: [item], returned: [], returnBy: null } });
    post.mockResolvedValue({ data: { items: [{ ...item, confirm: { state: "CONFIRMED", at: "2026-12-25T00:00:00Z", note: "" } }], returned: [], returnBy: null } });
    mount(createElement(MyAssetsPage), "/app/my-assets", "/app/my-assets");
    await flush();
    expect(text()).toContain("I have received this equipment.");
    await act(async () => { button("Confirm receipt")!.dispatchEvent(new MouseEvent("click", { bubbles: true })); });
    await flush();
    expect(post).toHaveBeenCalledWith("/hr/assets/mine/i1/confirm", { ok: true, note: "" });
    expect(text()).toContain("Confirmed");
  });
});

describe("plain rules", () => {
  it("tags and buttons follow the state", () => {
    expect(assetTag({ status: "ISSUED", overdue: "LEFT" }).text).toBe("Not returned");
    expect(rowButton({ status: "RESERVED", overdue: null, can: { ...NONE, issue: true } })).toEqual({ text: "Issue", main: true, intent: "issue" });
    expect(rowButton({ status: "IN_STOCK", overdue: null, can: NONE }).text).toBe("Open");
    // Overdue while the module is off: no reminder is offered.
    expect(rowButton({ status: "ISSUED", overdue: "LOAN", can: NONE }).text).toBe("Open");
  });

  it("reads the import file's columns", () => {
    expect(assetCsvRows([{ type: " Laptop ", model: "T14", purchased_on: "2026-01-01" }])[0]).toMatchObject({ type: "Laptop", model: "T14", purchasedOn: "2026-01-01", holder: "", code: "" });
  });
});

describe("asset settings", () => {
  it("saves the keeper switch and keeps the chosen names", async () => {
    useAuthStore.setState({ user: { id: "me1", name: "Meera Test", role: "HR_ADMIN", permissions: ["hr:view", "hr:config"] } as never, hydrated: true } as never);
    const settings = { version: 2, keepersEnabled: false, keeperIds: ["k1"], confirmText: "I have it.", warrantyDays: 60, currency: "INR", packs: [], types: [], designations: [], keepers: [{ id: "k1", name: "Ravi Test" }] };
    serve({ "/hr/assets/settings": settings, "/hr/status": { entitled: { core: true, assets: true }, enabled: { core: true, assets: true } } });
    put.mockResolvedValue({ data: { ...settings, version: 3, keepersEnabled: true } });
    mount(createElement(HrAssetSettings, { readOnly: false }), "/app/people/settings", "/app/people/settings");
    await flush();
    expect(text()).not.toContain("Ravi Test");
    await act(async () => { document.getElementById("keepers-on")!.dispatchEvent(new MouseEvent("click", { bubbles: true })); });
    expect(text()).toContain("Ravi Test");
    await act(async () => { button("Save")!.dispatchEvent(new MouseEvent("click", { bubbles: true })); });
    await flush();
    expect(put).toHaveBeenCalledWith("/hr/assets/settings", expect.objectContaining({ keepersEnabled: true, keeperIds: ["k1"], version: 2 }));
  });
});
