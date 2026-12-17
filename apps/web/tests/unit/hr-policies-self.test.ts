// @vitest-environment jsdom
/** Phase 3b Task 7: My HR profile > Policies, the accept dialog, the banner and the expiry badges. Invented data only. */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, createElement, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HrMyPoliciesView, HrMyPolicyItem } from "@timesheet/shared";
import { HrPoliciesTab } from "../../src/components/people/HrPoliciesTab";
import { HrPolicyBanner } from "../../src/components/HrPolicyBanner";
import { HR_PROFILE_TABS } from "../../src/lib/hr-profile";
import { useAuthStore } from "../../src/store/auth";
import { expiryBadge, policyBannerText, policyStatusLabel } from "../../src/lib/hr-policies";

const get = vi.fn();
const post = vi.fn();
const saveBlob = vi.fn();
vi.mock("../../src/services/api", () => ({ api: { get: (...a: unknown[]) => get(...a), post: (...a: unknown[]) => post(...a) }, fileUrl: () => null }));
vi.mock("../../src/lib/download", () => ({ saveBlob: (...a: unknown[]) => saveBlob(...a), exportStamp: () => "2026-12-14" }));
const src = (p: string) => readFileSync(resolve(__dirname, "../../src", p), "utf8");

const version = (over: Record<string, unknown> = {}) => ({ id: "v1", number: 1, publishedAt: "2026-12-01T00:00:00Z", publishedBy: null, changeNote: null, file: { fileName: "code.pdf", mime: "application/pdf", sizeBytes: 10 }, body: null, ...over });
const item = (over: Partial<HrMyPolicyItem> = {}): HrMyPolicyItem => ({
  policyId: "p1", kind: "POLICY", title: "Code of conduct", description: "How we work", version: version() as never, status: "PENDING",
  acknowledgedAt: null, acknowledgedVersion: null, requested: true, opened: false, ...over
});
const view = (over: Partial<HrMyPoliciesView> = {}): HrMyPoliciesView => ({ privacyNotice: null, policies: [item()], pendingCount: 1, ...over });

let root: Root | undefined;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  useAuthStore.setState({ user: { id: "me1", permissions: [] } as never });
  get.mockReset();
  post.mockReset();
  saveBlob.mockReset();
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
  act(() => root!.render(createElement(QueryClientProvider, { client: qc }, createElement(MemoryRouter, null, node))));
  return qc;
}
const flush = async () => {
  for (let i = 0; i < 6; i++) await act(async () => {
      await new Promise((r) => setTimeout(r, 5));
    });
};
const status = (core: boolean) => ({ entitled: { core: true, documents: true }, enabled: { core, documents: true }, documentStorageMb: 0, hasChangeRequests: false });
const button = (label: string) => [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === label || b.getAttribute("aria-label") === label);
const click = async (label: string) => {
  await act(async () => {
    button(label)!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
  await flush();
};
const agree = () => document.querySelector<HTMLButtonElement>("#hr-policy-agree")!;
const tab = () => createElement(HrPoliciesTab, { userId: "me", mode: "self" });

describe("pure helpers", () => {
  it("policyStatusLabel and policyBannerText cover accepted, pending, accepted-older-version, and 0/1/n", () => {
    expect(policyStatusLabel(item({ status: "ACKNOWLEDGED", acknowledgedAt: "2026-12-14T10:00:00Z", acknowledgedVersion: 1 }))).toBe("Accepted on 14 Dec 2026");
    expect(policyStatusLabel(item())).toBe("Needs your acceptance");
    expect(policyStatusLabel(item({ acknowledgedVersion: 1, version: version({ number: 2 }) as never }))).toBe("Accepted version 1. Version 2 needs your acceptance.");
    expect(policyBannerText(0)).toBeNull();
    expect(policyBannerText(1)).toBe("You have 1 HR policy to read and accept.");
    expect(policyBannerText(3)).toBe("You have 3 HR policies to read and accept.");
  });
  it("expiryBadge reads the server's state: superseded wins over expired; 3 days, today, expired, ok", () => {
    const d = (expiryState: "none" | "ok" | "soon" | "expired", expiryDaysLeft: number | null) => ({ expiryState, expiryDaysLeft });
    expect(expiryBadge(d("expired", -1), true)).toEqual({ label: "Replaced by a newer copy", tone: "neutral" });
    expect(expiryBadge(d("soon", 3), false)).toEqual({ label: "Expires in 3 days", tone: "warning" });
    expect(expiryBadge(d("soon", 0), false)).toEqual({ label: "Expires today", tone: "warning" });
    expect(expiryBadge(d("expired", -1), false)).toEqual({ label: "Expired", tone: "danger" });
    expect(expiryBadge(d("ok", 200), false)).toBeNull();
    expect(expiryBadge(d("none", null), false)).toBeNull();
  });
});

describe("the accept dialog", () => {
  it("the checkbox stays disabled until the policy was opened; opening saves the file via saveBlob", async () => {
    get.mockImplementation(async (url: string) => (url.endsWith("/download") ? { data: new Blob(["x"]), headers: {} } : { data: view() }));
    mount(tab());
    await flush();
    await click("Read and accept Code of conduct");
    expect(agree().disabled).toBe(true);
    await click("Open the policy");
    expect(saveBlob).toHaveBeenCalledTimes(1);
    expect(agree().disabled).toBe(false);
  });

  it("shows the read-first hint, refetches after opening, and enables Accept when the server says opened", async () => {
    let current = view();
    get.mockImplementation(async (url: string) => (url.endsWith("/download") ? { data: new Blob(["x"]), headers: {} } : { data: current }));
    mount(tab());
    await flush();
    await click("Read and accept Code of conduct");
    expect(document.body.textContent).toContain("Open the policy to read it before you accept.");
    expect(agree().disabled).toBe(true);
    const before = get.mock.calls.length;
    current = view({ policies: [item({ opened: true })] });
    await click("Open the policy");
    expect(get.mock.calls.length).toBeGreaterThan(before + 1);
    expect(agree().disabled).toBe(false);
    expect(document.body.textContent).not.toContain("to read it before you accept.");
  });

  it("an item already opened on the server starts with the checkbox enabled", async () => {
    get.mockResolvedValue({ data: view({ policies: [item({ opened: true })] }) });
    mount(tab());
    await flush();
    await click("Read and accept Code of conduct");
    expect(agree().disabled).toBe(false);
  });

  it("a 409 POLICY_NOT_OPENED shows the plain message", async () => {
    get.mockImplementation(async (url: string) => (url.endsWith("/download") ? { data: new Blob(["x"]), headers: {} } : { data: view() }));
    post.mockRejectedValue({ response: { status: 409, data: { code: "POLICY_NOT_OPENED" } } });
    mount(tab());
    await flush();
    await click("Read and accept Code of conduct");
    await click("Open the policy");
    await act(async () => {
      agree().dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    await click("Accept");
    expect(document.body.textContent).toContain("Open the policy and read it before you accept it.");
  });

  it("the notice body renders as text: a <script> body shows literally", async () => {
    const notice = item({ policyId: "n1", kind: "PRIVACY_NOTICE", title: "HR privacy notice", version: version({ file: null, body: "Hello <script>alert(1)</script> world" }) as never });
    get.mockResolvedValue({ data: view({ privacyNotice: notice, policies: [], pendingCount: 1 }) });
    mount(tab());
    await flush();
    await click("Read and accept HR privacy notice");
    expect(document.body.textContent).toContain("<script>alert(1)</script>");
    expect(document.querySelector("script")).toBeNull();
    expect(agree().disabled).toBe(false);
  });

  it("a 409 HR_POLICY_VERSION_STALE refetches and shows the new version with the message", async () => {
    let current = view();
    get.mockImplementation(async (url: string) => (url.endsWith("/download") ? { data: new Blob(["x"]), headers: {} } : { data: current }));
    post.mockImplementation(async () => {
      current = view({ policies: [item({ version: version({ id: "v2", number: 2 }) as never })] });
      throw { response: { status: 409, data: { code: "HR_POLICY_VERSION_STALE" } } };
    });
    mount(tab());
    await flush();
    await click("Read and accept Code of conduct");
    await click("Open the policy");
    await act(async () => {
      agree().dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    await click("Accept");
    expect(post).toHaveBeenCalledWith("/hr/policies/p1/acknowledge", { versionId: "v1" });
    expect(document.body.textContent).toContain("This policy was updated. Read the new version, then accept it.");
    expect(document.body.textContent).toContain("Version 2");
    // The remount (key = version id) resets everything: nothing opened, nothing ticked.
    expect(agree().disabled).toBe(true);
    expect(agree().getAttribute("data-state")).toBe("unchecked");
  });

  it("Accept is disabled while sending and a double click sends once", async () => {
    get.mockImplementation(async (url: string) => (url.endsWith("/download") ? { data: new Blob(["x"]), headers: {} } : { data: view() }));
    let release: () => void = () => undefined;
    post.mockImplementation(() => new Promise((res) => { release = () => res({ data: item({ status: "ACKNOWLEDGED" }) }); }));
    mount(tab());
    await flush();
    await click("Read and accept Code of conduct");
    await click("Open the policy");
    await act(async () => {
      agree().dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    const accept = button("Accept")!;
    await act(async () => {
      accept.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      accept.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(post).toHaveBeenCalledTimes(1);
    expect((button("Saving...") as HTMLButtonElement).disabled).toBe(true);
    await act(async () => release());
    await flush();
  });
});

describe("the banner", () => {
  const route = (core: boolean, pendingCount: number, fail = false) =>
    get.mockImplementation(async (url: string) => {
      if (url === "/hr/status") return { data: status(core) };
      if (fail) throw new Error("boom");
      return { data: view({ pendingCount }) };
    });
  it("shows for pendingCount > 0 with core enabled and links to the tab", async () => {
    route(true, 2);
    mount(createElement(HrPolicyBanner));
    await flush();
    expect(document.body.textContent).toContain("You have 2 HR policies to read and accept.");
    expect(document.querySelector("a")?.getAttribute("href")).toBe("/app/profile/hr?tab=policies");
  });
  it("hides at 0, on error and with core off", async () => {
    for (const [core, n, fail] of [[true, 0, false], [true, 1, true], [false, 1, false]] as const) {
      route(core, n, fail);
      mount(createElement(HrPolicyBanner));
      await flush();
      expect(document.body.textContent ?? "").not.toContain("HR polic");
      act(() => root?.unmount());
      root = undefined;
      document.body.innerHTML = "";
    }
  });
});

describe("banner role", () => {
  it("is a live status region", () => {
    expect(src("components/HrPolicyBanner.tsx")).toMatch(/role="status"/);
  });
});

describe("source rules", () => {
  it("HR_PROFILE_TABS includes policies; ?tab= is read and unknown falls back to personal", () => {
    expect(HR_PROFILE_TABS.map((t) => t.id)).toContain("policies");
    const code = src("components/people/HrProfileTabs.tsx");
    expect(code).toMatch(/params\.get\("tab"\)/);
    expect(code).toMatch(/useEffect\(\(\) => setTab\(null\), \[wanted\]\)/);
    expect(code).toMatch(/visibleTabs\.some\(\(t\) => t\.id === wanted\) \? wanted! : "personal"/);
  });
  it("download is never wrapped in useQuery or useMutation, and nothing renders HTML", () => {
    for (const file of ["components/people/HrPolicyAcceptDialog.tsx", "components/people/HrPoliciesTab.tsx", "components/HrPolicyBanner.tsx"]) {
      const code = src(file);
      expect(code, file).not.toMatch(/useMutation/);
      expect(code, file).not.toMatch(/dangerouslySetInnerHTML/);
      expect(code, file).not.toMatch(/window\.open|createObjectURL|location\.href/);
    }
    expect(src("components/people/HrPolicyAcceptDialog.tsx")).not.toMatch(/useQuery\(\{[^}]*download/);
    expect(src("services/hr-api.ts")).toMatch(/download: async \(policyId/);
  });
});
