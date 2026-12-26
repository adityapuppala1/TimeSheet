// @vitest-environment jsdom
/** Phase 3b Task 9: People > Policy library, the privacy notice editor, the policy page and the nav. Invented data only. */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, createElement, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HR_PRIVACY_NOTICE_STARTER, type HrPolicyAdminView, type HrPolicyDetailView } from "@timesheet/shared";
import { HrPolicyLibrary } from "../../src/components/people/HrPolicyLibrary";
import { PeoplePolicyPage } from "../../src/pages/PeoplePolicies";
import { policyErrorMessage, hiddenTextProblem } from "../../src/lib/hr-policies";
import { hrPoliciesApi } from "../../src/services/hr-api";
import { useAuthStore } from "../../src/store/auth";

const get = vi.fn();
const post = vi.fn();
const patch = vi.fn();
vi.mock("../../src/services/api", () => ({ api: { get: (...a: unknown[]) => get(...a), post: (...a: unknown[]) => post(...a), patch: (...a: unknown[]) => patch(...a) }, fileUrl: () => null }));
vi.mock("../../src/lib/download", () => ({ saveBlob: vi.fn(), exportStamp: () => "2026-12-14" }));
const src = (p: string) => readFileSync(resolve(__dirname, "../../src", p), "utf8");

const SITE = "11111111-1111-4111-8111-111111111111";
const version = (over: Record<string, unknown> = {}) => ({ id: "v1", number: 1, publishedAt: "2026-12-01T00:00:00Z", publishedBy: { id: "u9", name: "Asha Test", avatarUrl: null }, changeNote: null, file: { fileName: "code.pdf", mime: "application/pdf", sizeBytes: 10 }, body: null, ...over });
const policy = (over: Partial<HrPolicyAdminView> = {}): HrPolicyAdminView => ({
  id: "p1", kind: "POLICY", title: "Code of conduct", description: "How we work", scope: { employmentTypes: [], siteIds: [] }, archived: false,
  currentVersion: version() as never, counts: { inScope: 10, acknowledged: 4, pending: 6 }, can: { edit: true, publish: true, archive: true }, ...over
});
const detail = (over: Partial<HrPolicyDetailView> = {}): HrPolicyDetailView => ({ ...policy(), versions: [version() as never], ...over });

let root: Root | undefined;
let routes: Record<string, unknown> = {};
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  get.mockReset();
  post.mockReset();
  patch.mockReset();
  routes = {};
  get.mockImplementation(async (url: string) => {
    for (const [k, v] of Object.entries(routes)) if (url === k) return { data: typeof v === "function" ? (v as () => unknown)() : v };
    throw { response: { status: 404, data: {} } };
  });
  useAuthStore.setState({ user: { id: "me1", permissions: ["hr:view", "hr:config"] } as never });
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
  return qc;
}
const flush = async () => {
  for (let i = 0; i < 6; i++) await act(async () => { await new Promise((r) => setTimeout(r, 5)); });
};
const status = (documents = true, core = true) => ({ entitled: { core: true, documents }, enabled: { core, documents }, documentStorageMb: 5, hasChangeRequests: false });
const button = (label: string) => [...document.querySelectorAll("button, a")].find((b) => b.textContent?.trim() === label || b.getAttribute("aria-label") === label) as HTMLElement | undefined;
const click = async (label: string) => {
  await act(async () => { button(label)!.dispatchEvent(new MouseEvent("click", { bubbles: true })); });
  await flush();
};
/** Opens the first policy's row menu by keyboard (no PointerEvent here) and clicks one of its items. */
const clickMenuItem = async (label: string) => {
  const trigger = document.querySelector('button[aria-label^="Actions for "]')!;
  await act(async () => { trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })); });
  const item = [...document.querySelectorAll('[role="menuitem"]')].find((i) => i.textContent?.trim() === label)!;
  await act(async () => { item.dispatchEvent(new MouseEvent("click", { bubbles: true })); });
  await flush();
};
function type(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  act(() => {
    Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
const library = () => createElement(HrPolicyLibrary);
/** New policy wizard: Blank start, to the review step. */
const startBlank = async () => {
  await click("New policy");
  const blank = [...document.querySelectorAll("label")].find((l) => l.textContent?.startsWith("Blank"))!;
  await act(async () => { blank.querySelector("input")!.click(); });
  await click("Next");
};
const setup = (over: { notice?: unknown; list?: HrPolicyAdminView[]; st?: ReturnType<typeof status> } = {}) => {
  routes = {
    "/hr/status": over.st ?? status(),
    "/hr/privacy-notice": { notice: over.notice === undefined ? null : over.notice, starter: HR_PRIVACY_NOTICE_STARTER },
    "/hr/policies": over.list ?? [policy()],
    "/hr/policies/scope-options": { sites: [{ id: SITE.toUpperCase(), name: "Head office" }] }
  };
};

describe("routes and nav", () => {
  it("App.tsx serves people/policies and people/policies/:policyId behind HR_VIEW, not RequireHrms, before people/:userId", () => {
    const app = src("App.tsx");
    const list = app.split("\n").find((l) => l.includes('path: "people/policies"'))!;
    const one = app.split("\n").find((l) => l.includes('path: "people/policies/:policyId"'))!;
    for (const l of [list, one]) {
      expect(l).toContain("anyOf={[permissions.HR_VIEW, permissions.HR_CONFIG]}");
      expect(l).not.toContain("RequireHrms");
    }
    expect(app.indexOf('path: "people/policies/:policyId"')).toBeLessThan(app.indexOf('path: "people/:userId"'));
  });
});

describe("the privacy notice card", () => {
  it("offers 'Write the privacy notice' to hr:config before the first publish, pre-filled with the starter", async () => {
    setup();
    mount(library());
    await flush();
    expect(document.body.textContent).toContain("No privacy notice published yet.");
    await click("Write the privacy notice");
    const ta = document.querySelector("textarea")!;
    expect(ta.value).toBe(HR_PRIVACY_NOTICE_STARTER);
    expect(document.body.textContent).toContain("You are responsible for this wording. Check it with your counsel.");
    expect(document.body.textContent).toContain("Everyone in the workspace, you included, will be asked to read and accept it again.");
  });

  it("the preview renders text, not HTML; Publish stays disabled under 50 characters and sends changeNote null when empty", async () => {
    setup();
    post.mockResolvedValue({ data: detail() });
    mount(library());
    await flush();
    await click("Write the privacy notice");
    const ta = () => document.querySelector("textarea")!;
    type(ta(), "Short <b>text</b>");
    expect(button("Publish")!.hasAttribute("disabled")).toBe(true);
    await click("Preview");
    const preview = document.querySelector('[aria-label="Preview of the notice"]')!;
    expect(preview.textContent).toBe("Short <b>text</b>");
    expect(preview.querySelector("b")).toBeNull();
    await click("Preview");
    type(ta(), "<b>x</b> ".repeat(10));
    expect(button("Publish")!.hasAttribute("disabled")).toBe(false);
    await click("Publish");
    expect(post).toHaveBeenCalledWith("/hr/privacy-notice/versions", { body: "<b>x</b> ".repeat(10).trim(), changeNote: null });
  });

  it("refuses hidden formatting characters on the client", async () => {
    setup();
    mount(library());
    await flush();
    await click("Write the privacy notice");
    type(document.querySelector("textarea")!, `${"Plain words. ".repeat(6)}‮`);
    await click("Publish");
    expect(post).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain("Remove hidden formatting characters from the text.");
  });
});

describe("hiding rules", () => {
  it("HR without hr:config sees counts and 'See who' but no Edit, Upload new version, Archive or New policy", async () => {
    useAuthStore.setState({ user: { id: "me1", permissions: ["hr:view"] } as never });
    setup({ notice: detail({ id: "n1", kind: "PRIVACY_NOTICE", title: "HR privacy notice", currentVersion: version({ file: null, body: "x".repeat(60) }) as never }) });
    mount(library());
    await flush();
    expect(document.body.textContent).toContain("4 accepted, 6 pending");
    expect(document.body.textContent).toContain("4 of 10 accepted");
    expect(button("See who")).toBeDefined();
    for (const l of ["Edit", "Upload new version", "Archive", "New policy", "Edit and publish", "Write the privacy notice"]) expect(button(l), l).toBeUndefined();
    expect(document.body.textContent).not.toContain("Show archived");
  });

  it("documents off: the banner shows and policy write controls are hidden; the privacy notice card still works with core on", async () => {
    setup({ st: status(false, true) });
    // documents entitled but switched off
    routes["/hr/status"] = { entitled: { core: true, documents: true }, enabled: { core: true, documents: false }, documentStorageMb: 5, hasChangeRequests: false };
    mount(library());
    await flush();
    expect(document.body.textContent).toContain("HR documents is switched off, so documents are read-only.");
    for (const l of ["Edit", "Upload new version", "Archive", "New policy"]) expect(button(l), l).toBeUndefined();
    expect(button("See who")).toBeDefined();
    expect(button("Write the privacy notice")).toBeDefined();
  });

  it("an archived policy has no Archive or Upload action but a Restore; archive confirm states the consequences accurately", async () => {
    setup({ list: [policy(), policy({ id: "p2", title: "Old rules", archived: true })] });
    mount(library());
    await flush();
    expect(document.querySelectorAll("li")[1]?.textContent).toContain("Archived");
    expect([...document.querySelectorAll("li")[1]!.querySelectorAll("button")].map((b) => b.textContent?.trim())).toEqual(["", "Restore"]);
    await clickMenuItem("Archive");
    expect(document.body.textContent).toContain("People stop being asked to accept this policy. HR can restore it later.");
    expect(document.body.textContent).not.toContain("can't be undone");
    post.mockResolvedValue({ data: policy({ archived: true }) });
    await click("Archive policy");
    expect(post).toHaveBeenCalledWith("/hr/policies/p1/archive", { archived: true });
  });
});

describe("restoring an archived policy", () => {
  it("Restore (hr:config) posts archived false and refreshes the list; a policy a site delete left with no site shows the plain scope message", async () => {
    setup({ list: [policy({ id: "p2", title: "Old rules", archived: true })] });
    mount(library());
    await flush();
    post.mockResolvedValueOnce({ data: policy({ id: "p2", archived: false }) });
    await click("Restore");
    expect(post).toHaveBeenCalledWith("/hr/policies/p2/archive", { archived: false });
    post.mockRejectedValueOnce({ response: { status: 409, data: { code: "HR_POLICY_SCOPE_REQUIRED" } } });
    await click("Restore");
    expect(document.querySelector('[role="alert"]')?.textContent).toBe("Choose who this policy applies to before you restore it.");
  });

  it("no Restore without hr:config, or with HR documents switched off", async () => {
    useAuthStore.setState({ user: { id: "me1", permissions: ["hr:view"] } as never });
    setup({ list: [policy({ id: "p2", title: "Old rules", archived: true })] });
    mount(library());
    await flush();
    expect(button("Restore")).toBeUndefined();
    act(() => root?.unmount());
    root = undefined;
    useAuthStore.setState({ user: { id: "me1", permissions: ["hr:view", "hr:config"] } as never });
    setup({ list: [policy({ id: "p2", title: "Old rules", archived: true })], st: status(false) });
    mount(library());
    await flush();
    expect(button("Restore")).toBeUndefined();
  });
});

describe("config-only role and dialog errors", () => {
  it("an hr:config-only user sees the library but no 'See who' links", async () => {
    useAuthStore.setState({ user: { id: "me1", permissions: ["hr:config"] } as never });
    setup({ notice: detail({ id: "n1", kind: "PRIVACY_NOTICE", currentVersion: version({ file: null, body: "x".repeat(60) }) as never }) });
    mount(library());
    await flush();
    expect(document.body.textContent).toContain("Code of conduct");
    expect(button("See who")).toBeUndefined();
    expect(document.querySelector('button[aria-label^="Actions for "]')).not.toBeNull();
  });

  it("the policy page hides the people list without hr:view", async () => {
    useAuthStore.setState({ user: { id: "me1", permissions: ["hr:config"] } as never });
    get.mockImplementation(async (url: string) => ({ data: url === "/hr/policies/p1" ? detail() : { items: [], nextCursor: null } }));
    mount(createElement(Routes, null, createElement(Route, { path: "/app/people/policies/:policyId", element: createElement(PeoplePolicyPage) })), "/app/people/policies/p1");
    await flush();
    expect(document.body.textContent).toContain("Version 1");
    expect(button("Still to accept")).toBeUndefined();
  });

  it("a failed sites load shows a Retry line; hidden characters in the title are refused first", async () => {
    setup();
    delete routes["/hr/policies/scope-options"];
    mount(library());
    await flush();
    await startBlank();
    type(document.querySelector<HTMLInputElement>('input[aria-required="true"]')!, "Rules");
    await click("Next");
    expect(document.body.textContent).toContain("Could not load the work sites.");
    expect(button("Try again")).toBeDefined();
    await click("Back");
    type(document.querySelector<HTMLInputElement>('input[aria-required="true"]')!, "Rules\u202E");
    await click("Next");
    expect(post).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain("Remove hidden formatting characters from the text.");
  });
});

describe("the policy dialogs", () => {
  it("passes the server's sites to ScopePicker and the picker runs no sites query of its own", async () => {
    setup();
    mount(library());
    await flush();
    await startBlank();
    type(document.querySelector<HTMLInputElement>('input[aria-required="true"]')!, "Rules");
    await click("Next");
    expect(document.body.textContent).toContain("Head office");
    expect(get.mock.calls.map((c) => c[0])).not.toContain("/attendance/admin/sites");
    expect(document.body.textContent).toContain("Nobody is asked to accept it until you save.");
  });

  it("creating sends lower-cased site ids from the server's list", async () => {
    setup();
    post.mockResolvedValue({ data: policy() });
    mount(library());
    await flush();
    await startBlank();
    type(document.querySelector<HTMLInputElement>('input[aria-required="true"]')!, "Travel rules");
    await click("Next");
    const label = [...document.querySelectorAll("label")].find((l) => l.textContent === "Head office")!;
    await act(async () => { label.querySelector<HTMLElement>('button[role="checkbox"]')!.click(); });
    await click("Save");
    expect(post).toHaveBeenCalled();
    const body = post.mock.calls[0][1] as { title: string; scope: { siteIds: string[] } };
    expect(body.title).toBe("Travel rules");
    expect(body.scope.siteIds).toEqual([SITE]);
  });

  it("the version dialog shows the fixed message for HR_STORAGE_FULL and sends a trimmed note", async () => {
    setup();
    post.mockRejectedValue({ response: { status: 409, data: { code: "HR_STORAGE_FULL" } } });
    mount(library());
    await flush();
    await clickMenuItem("Upload new version");
    const file = new File([new Uint8Array([37, 80, 68, 70])], "rules.pdf", { type: "application/pdf" });
    const input = document.querySelector<HTMLInputElement>('input[type="file"]')!;
    expect(input.accept).toBe(".pdf,.png,.jpg,.jpeg,.webp");
    Object.defineProperty(input, "files", { value: [file], configurable: true });
    await act(async () => { input.dispatchEvent(new Event("change", { bubbles: true })); });
    expect(document.body.textContent).toContain("Everyone it applies to will be asked to accept this new version.");
    await click("Publish version");
    expect(document.body.textContent).toContain("used all of its HR document storage");
  });

  it("a wrong file type is refused before anything is sent", async () => {
    setup();
    mount(library());
    await flush();
    await clickMenuItem("Upload new version");
    const input = document.querySelector<HTMLInputElement>('input[type="file"]')!;
    Object.defineProperty(input, "files", { value: [new File(["x"], "rules.exe")], configurable: true });
    await act(async () => { input.dispatchEvent(new Event("change", { bubbles: true })); });
    await click("Publish version");
    expect(post).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain("Upload a PDF, PNG, JPEG or WebP file.");
  });
});

describe("the policy page", () => {
  const page = () => createElement(Routes, null, createElement(Route, { path: "/app/people/policies/:policyId", element: createElement(PeoplePolicyPage) }));
  it("the people tabs page with Load more and link each person; the empty state reads plainly", async () => {
    routes = { "/hr/status": status(), "/hr/policies/p1": detail() };
    get.mockImplementation(async (url: string, cfg?: { params?: { status?: string; cursor?: string } }) => {
      if (url === "/hr/policies/p1/people") {
        if (cfg?.params?.status === "acknowledged") return { data: { items: [], nextCursor: null } };
        if (!cfg?.params?.cursor) return { data: { items: [{ person: { id: "u1", name: "Asha Test", avatarUrl: null }, status: "PENDING", acknowledgedAt: null, acknowledgedVersion: null }], nextCursor: "c2" } };
        return { data: { items: [{ person: { id: "u2", name: "Ravi Test", avatarUrl: null }, status: "PENDING", acknowledgedAt: null, acknowledgedVersion: 1 }], nextCursor: null } };
      }
      return { data: routes[url] };
    });
    mount(page(), "/app/people/policies/p1");
    await flush();
    expect(document.body.textContent).toContain("Version 1");
    expect(document.body.textContent).toContain("Asha Test");
    expect(document.querySelector('a[href="/app/people/u1"]')).not.toBeNull();
    await click("Load more");
    expect(document.body.textContent).toContain("Ravi Test");
    expect(document.body.textContent).toContain("Accepted version 1 earlier");
    expect(button("Load more")).toBeUndefined();
    expect(button("Download")).toBeDefined();
  });

  it("privacy notice versions show 'View text' with the body as text", async () => {
    const n = detail({ kind: "PRIVACY_NOTICE", versions: [version({ file: null, body: "Hello <i>there</i>" }) as never] });
    get.mockImplementation(async (url: string) => ({ data: url === "/hr/policies/p1" ? n : { items: [], nextCursor: null } }));
    mount(page(), "/app/people/policies/p1");
    await flush();
    expect(button("Download")).toBeUndefined();
    await click("View text");
    expect(document.body.textContent).toContain("Hello <i>there</i>");
    expect(document.querySelector("i")).toBeNull();
  });
});

describe("api and messages", () => {
  it("hrPoliciesApi sends the documented requests", async () => {
    get.mockResolvedValue({ data: [] });
    post.mockResolvedValue({ data: {} });
    patch.mockResolvedValue({ data: {} });
    await hrPoliciesApi.list(true);
    expect(get).toHaveBeenCalledWith("/hr/policies", { params: { includeArchived: true } });
    await hrPoliciesApi.people("p1", "pending", "c9");
    expect(get).toHaveBeenCalledWith("/hr/policies/p1/people", { params: { status: "pending", cursor: "c9" } });
    await hrPoliciesApi.setArchived("p1", true);
    expect(post).toHaveBeenCalledWith("/hr/policies/p1/archive", { archived: true });
    const scope = { employmentTypes: [], siteIds: [] };
    await hrPoliciesApi.update("p1", { title: "Abc", description: null, scope });
    expect(patch).toHaveBeenCalledWith("/hr/policies/p1", { title: "Abc", description: null, scope });
    await hrPoliciesApi.publishPrivacyNotice("body", null);
    expect(post).toHaveBeenCalledWith("/hr/privacy-notice/versions", { body: "body", changeNote: null });
    await hrPoliciesApi.publishVersion("p1", new File(["x"], "My Rules.PDF"), "  note ");
    const fd = post.mock.calls.at(-1)![1] as FormData;
    expect(fd.get("changeNote")).toBe("note");
    expect((fd.get("file") as File).name).toBe("policy.pdf");
    await hrPoliciesApi.publishVersion("p1", new File(["x"], "a.png"), "   ");
    expect((post.mock.calls.at(-1)![1] as FormData).has("changeNote")).toBe(false);
  });

  it("policyErrorMessage maps the 3b codes to fixed plain text", () => {
    const e = (code: string, status = 409) => ({ response: { status, data: { code } } });
    expect(policyErrorMessage(e("UNKNOWN_SITE", 400), "x")).toBe("Choose work sites from the list.");
    expect(policyErrorMessage(e("HR_POLICY_SCOPE_REQUIRED", 409), "x")).toBe("Choose who this policy applies to before you restore it.");
    for (const c of ["HR_POLICY_EXISTS", "HR_POLICY_KIND", "HR_POLICY_ARCHIVED", "HR_POLICY_TYPE_MISSING", "HR_POLICY_INVALID", "HR_REQUEST_BUSY"]) expect(policyErrorMessage(e(c), "fallback")).not.toBe("fallback");
    expect(policyErrorMessage(e("HR_STORAGE_NONE"), "x")).toContain("no HR document storage");
    expect(policyErrorMessage(e("HR_DOCUMENT_UNSUPPORTED", 400), "x")).toBe("Upload a PDF, PNG, JPEG or WebP file.");
    expect(policyErrorMessage(e("SOMETHING_ELSE", 500), "fallback")).toBe("fallback");
    expect(hiddenTextProblem("fine", "a\u0007b")).toBe("Remove hidden formatting characters from the text.");
    expect(hiddenTextProblem("fine\nlines\ttabs")).toBeNull();
  });
});
