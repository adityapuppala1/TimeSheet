/** Phase 3b Task 8: the Expiring view, the storage meter, the tab selection and the counsel note. Masked data only. */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, createElement, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Link, MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HrExpiringDocumentItem } from "@timesheet/shared";
import { HrDocumentExpiring } from "../../src/components/people/HrDocumentExpiring";
import { HrDocumentStorageMeter } from "../../src/components/people/HrDocumentStorageMeter";
import { HrDocumentTypes } from "../../src/components/people/HrDocumentTypes";
import { PeopleDocumentsPage } from "../../src/pages/People";
import { useAuthStore } from "../../src/store/auth";

const get = vi.fn();
vi.mock("../../src/services/api", () => ({ api: { get: (...a: unknown[]) => get(...a), post: vi.fn(), patch: vi.fn(), delete: vi.fn() }, fileUrl: () => null }));
vi.mock("../../src/lib/download", () => ({ saveBlob: vi.fn(), exportStamp: () => "2026-12-14" }));

const row = (id: string, over: Partial<HrExpiringDocumentItem> = {}): HrExpiringDocumentItem => ({
  id, userId: "u1", subject: { id: "u1", name: "Asha Test" },
  type: { id: "t1", name: "Passport", category: "IDENTITY", restricted: false, maskedCopyOnly: false }, status: "VERIFIED",
  fileName: "p.pdf", mime: "application/pdf", sizeBytes: 1000, expiresOn: "2027-01-05", uploadedAt: "2026-12-01T00:00:00Z",
  uploadedBy: { id: "u1", name: "Asha Test" }, decidedAt: null, decidedBy: null, rejectReason: null, deleted: false, purgePending: false, locked: false,
  expiryState: "soon", expiryDaysLeft: 20, daysLeft: 20,
  can: { download: true, verify: false, reject: false, delete: false, requestPurge: false }, ...over
} as HrExpiringDocumentItem);

let root: Root | undefined;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  get.mockReset();
  useAuthStore.setState({ user: { id: "me1", permissions: ["hr:view", "hr:manage"] } as never });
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
}
const flush = async () => {
  for (let i = 0; i < 6; i++) await act(async () => { await new Promise((r) => setTimeout(r, 5)); });
};
const route = (map: Record<string, unknown>) => get.mockImplementation(async (url: string) => {
  for (const k of Object.keys(map)) if (url.includes(k)) return { data: map[k] };
  return { data: { items: [], nextCursor: null } };
});
const MB = 1024 * 1024;
const STATUS = { entitled: { core: true, documents: true }, enabled: { core: true, documents: true }, documentStorageMb: 0, hasChangeRequests: false };

describe("tabs", () => {
  it("?view=expiring opens the Expiring tab; the default is Waiting to be checked", async () => {
    route({ "/hr/status": STATUS, "/hr/documents/storage": { usedBytes: MB, quotaBytes: 10 * MB }, "/hr/documents/expiring": { within: 30, items: [], truncated: false } });
    mount(createElement(PeopleDocumentsPage), "/?view=expiring");
    await flush();
    const tabs = [...document.querySelectorAll('[role="tab"]')];
    expect(tabs.find((t) => t.textContent === "Expiring")?.getAttribute("aria-selected")).toBe("true");
    expect(document.body.textContent).toContain("No documents expire in this window.");
    act(() => root?.unmount());
    root = undefined;
    document.body.innerHTML = "";
    mount(createElement(PeopleDocumentsPage), "/");
    await flush();
    const def = [...document.querySelectorAll('[role="tab"]')];
    expect(def.find((t) => t.textContent === "Waiting to be checked")?.getAttribute("aria-selected")).toBe("true");
    expect(document.body.textContent).toContain("Nothing is waiting to be checked.");
  });
});

describe("tab and link", () => {
  it("clicking a tab then following a ?view= link shows the right tab", async () => {
    route({ "/hr/status": STATUS, "/hr/documents/storage": { usedBytes: 0, quotaBytes: MB }, "/hr/documents/expiring": { within: 30, items: [], truncated: false } });
    mount(createElement("div", null, createElement(Link, { to: "/?view=expiring" }, "go-exp"), createElement(Link, { to: "/" }, "go-wait"), createElement(PeopleDocumentsPage)));
    await flush();
    const sel = () => [...document.querySelectorAll('[role="tab"]')].find((t) => t.getAttribute("aria-selected") === "true")?.textContent;
    const tab = [...document.querySelectorAll('[role="tab"]')].find((t) => t.textContent === "Expiring")!;
    await act(async () => { tab.dispatchEvent(new MouseEvent("mousedown", { bubbles: true })); tab.dispatchEvent(new MouseEvent("click", { bubbles: true })); });
    await flush();
    expect(sel()).toBe("Expiring");
    await act(async () => { [...document.querySelectorAll("a")].find((a) => a.textContent === "go-wait")!.dispatchEvent(new MouseEvent("click", { bubbles: true, button: 0 })); });
    await flush();
    expect(sel()).toBe("Waiting to be checked");
    await act(async () => { [...document.querySelectorAll("a")].find((a) => a.textContent === "go-exp")!.dispatchEvent(new MouseEvent("click", { bubbles: true, button: 0 })); });
    await flush();
    expect(sel()).toBe("Expiring");
  });
});

describe("storage meter", () => {
  it("shows the true percentage over 100% with the paused message, and the no-storage text at quota 0", async () => {
    route({ "/hr/documents/storage": { usedBytes: 12 * MB, quotaBytes: 10 * MB } });
    mount(createElement(HrDocumentStorageMeter));
    await flush();
    expect(document.body.textContent).toContain("12 MB of 10 MB used (120%)");
    expect(document.body.textContent).toContain("Uploads are paused until space is freed. A deleted document frees space only once it is deleted for good.");
    const bar = document.querySelector('[role="progressbar"]')!;
    expect(bar.getAttribute("aria-valuenow")).toBe("100");
    expect(bar.getAttribute("aria-valuetext")).toContain("120 percent");
    act(() => root?.unmount());
    root = undefined;
    document.body.innerHTML = "";
    route({ "/hr/documents/storage": { usedBytes: 0, quotaBytes: 0 } });
    mount(createElement(HrDocumentStorageMeter));
    await flush();
    expect(document.body.textContent).toContain("This plan includes no HR document storage.");
    expect(document.querySelector('[role="progressbar"]')).toBeNull();
  });
  it("shows a large quota in GB, not as thousands of MB", async () => {
    route({ "/hr/documents/storage": { usedBytes: 1536 * MB, quotaBytes: 20480 * MB } });
    mount(createElement(HrDocumentStorageMeter));
    await flush();
    expect(document.body.textContent).toContain("1.5 GB of 20 GB used (8%)");
    expect(document.body.textContent).not.toContain("20480");
  });
  it("warns at 90% without the paused message", async () => {
    route({ "/hr/documents/storage": { usedBytes: 9 * MB, quotaBytes: 10 * MB } });
    mount(createElement(HrDocumentStorageMeter));
    await flush();
    expect(document.body.textContent).toContain("(90%)");
    expect(document.body.textContent).toContain("Storage is almost full.");
    expect(document.body.textContent).not.toContain("Uploads are paused");
  });
});

describe("storage meter thresholds", () => {
  it.each([
    [89, false, false], [90, true, false], [99.6, true, false], [100, true, true], [120, true, true]
  ])("at %s%%", async (pct, warn, paused) => {
    route({ "/hr/documents/storage": { usedBytes: pct * 10, quotaBytes: 1000 } });
    mount(createElement(HrDocumentStorageMeter));
    await flush();
    expect(document.body.textContent?.includes("Storage is almost full.")).toBe(warn && !paused);
    expect(document.body.textContent?.includes("Uploads are paused")).toBe(paused);
  });
});

describe("Expiring list", () => {
  it("renders person links, badges and locked rows without Download, and the truncated note", async () => {
    route({
      "/hr/documents/expiring": {
        within: 30, truncated: true,
        items: [row("d1"), row("d2", { expiryState: "expired", expiryDaysLeft: -3, daysLeft: -3 }), row("d3", { locked: true, subject: { id: "u2", name: "Ravi Test" } })]
      }
    });
    mount(createElement(HrDocumentExpiring));
    await flush();
    const links = [...document.querySelectorAll("a")].map((a) => a.getAttribute("href"));
    expect(links).toContain("/app/people/u1");
    expect(links).toContain("/app/people/u2");
    expect(document.body.textContent).toContain("Expires in 20 days");
    expect(document.body.textContent).toContain("Expired");
    expect(document.body.textContent).toContain("Restricted");
    expect(document.querySelectorAll('button[aria-label^="Download"]').length).toBe(2);
    expect(document.body.textContent).toContain("Showing the first 500. Narrow the window to see the rest.");
  });
  it("shows no truncated note when truncated is false", async () => {
    route({ "/hr/documents/expiring": { within: 30, items: [row("d1")], truncated: false } });
    mount(createElement(HrDocumentExpiring));
    await flush();
    expect(document.body.textContent).not.toContain("Showing the first 500");
  });
  it("switching the window refetches with that window", async () => {
    route({ "/hr/documents/expiring": { within: 30, items: [], truncated: false } });
    mount(createElement(HrDocumentExpiring));
    await flush();
    const sel = document.querySelector("select")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(sel, "90");
      sel.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await flush();
    expect(get.mock.calls.some((c) => (c[1] as { params?: { within?: number } })?.params?.within === 90)).toBe(true);
  });
  it("shows an error with Try again", async () => {
    get.mockRejectedValue(new Error("boom"));
    mount(createElement(HrDocumentExpiring));
    await flush();
    expect(document.querySelector('[role="alert"]')?.textContent).toContain("Try again");
  });
});

describe("Document types", () => {
  it("shows the counsel note under the list", async () => {
    route({ "/hr/status": { entitled: { core: true, documents: true }, enabled: { core: true, documents: true }, documentStorageMb: 0, hasChangeRequests: false }, "/types": [] });
    mount(createElement(HrDocumentTypes));
    await flush();
    expect(document.body.textContent).toContain("Retention periods are defaults. Confirm them with your counsel.");
  });
});
