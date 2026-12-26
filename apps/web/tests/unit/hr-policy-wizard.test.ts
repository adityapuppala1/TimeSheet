// @vitest-environment jsdom
/** HRMS round 3 phase 3: the New policy wizard (start, review draft, who it applies to). Invented data only. */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, createElement, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HR_PRIVACY_NOTICE_STARTER, type HrPolicyAdminView, type HrPolicyDetailView } from "@timesheet/shared";
import { HrPolicyLibrary } from "../../src/components/people/HrPolicyLibrary";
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


const pickRadio = async (startsWith: string) => {
  const l = [...document.querySelectorAll("label")].find((x) => x.textContent?.startsWith(startsWith))!;
  await act(async () => { l.querySelector("input")!.click(); });
};
const chooseFile = async (f: File) => {
  const input = document.querySelector<HTMLInputElement>('input[type="file"]')!;
  Object.defineProperty(input, "files", { value: [f], configurable: true });
  await act(async () => { input.dispatchEvent(new Event("change", { bubbles: true })); });
};
const pdf = () => new File([new Uint8Array([37, 80, 68, 70, 45])], "leave.pdf", { type: "application/pdf" });
const docx = () => new File([new Uint8Array([0x50, 0x4b, 3, 4])], "leave.docx");
const sectionsOf = (over: Record<string, string> = {}) => ({ purpose: "", scope: "", policy: "", procedure: "", responsibilities: "", exceptions: "", review: "", ...over });

describe("the New policy wizard", () => {
  it("a starter template prefills the draft, and Save creates the policy then publishes the draft", async () => {
    setup();
    post.mockImplementation(async (url: string) => ({ data: url === "/hr/policies" ? policy({ id: "p9" }) : detail() }));
    mount(library());
    await flush();
    await click("New policy");
    await pickRadio("Starter template");
    expect(document.body.textContent).toContain("Prevention of sexual harassment (POSH)");
    expect(document.body.textContent).toContain("not legal advice");
    await pickRadio("Prevention of sexual harassment");
    await click("Next");
    expect(document.querySelector<HTMLInputElement>('input[aria-required="true"]')!.value).toBe("Prevention of sexual harassment (POSH)");
    expect(document.body.textContent).toContain("Procedure and approvals");
    await click("Next");
    await click("Save");
    expect(post.mock.calls[0][0]).toBe("/hr/policies");
    expect(post.mock.calls[1][0]).toBe("/hr/policies/p9/versions/draft");
    const sent = post.mock.calls[1][1] as { sections: Record<string, string> };
    expect(sent.sections.procedure).toContain("Internal Committee");
  });

  it("Draft with AI shows the draft and flags what the file did not cover", async () => {
    setup();
    post.mockResolvedValue({ data: { aiUsed: true, message: null, title: "Leave", sections: sectionsOf({ purpose: "Rest.", policy: "- 12 days" }), notFound: ["exceptions"] } });
    mount(library());
    await flush();
    await click("New policy");
    await chooseFile(docx());
    await click("Draft with AI");
    expect(post.mock.calls[0][0]).toBe("/hr/policies/draft");
    expect(document.body.textContent).toContain("Drafted by AI from your file");
    expect(document.body.textContent).toContain("Not found in your file: Exceptions");
    expect(document.querySelector<HTMLInputElement>('input[aria-required="true"]')!.value).toBe("Leave");
  });

  it("when AI is unavailable it stays on Start with the fixed message, and as-is still works for a PDF", async () => {
    setup();
    post.mockImplementation(async (url: string) => {
      if (url === "/hr/policies/draft") return { data: { aiUsed: false, message: "AI drafting isn't available in this workspace right now.", title: "", sections: sectionsOf(), notFound: [] } };
      if (url === "/hr/policies") return { data: policy({ id: "p9" }) };
      return { data: detail() };
    });
    mount(library());
    await flush();
    await click("New policy");
    await chooseFile(pdf());
    await click("Draft with AI");
    expect(document.body.textContent).toContain("AI drafting isn't available");
    expect(document.body.textContent).toContain("Step 1 of 3");
    await click("Use my file as-is");
    expect(document.body.textContent).toContain("will be published unchanged");
    type(document.querySelector<HTMLInputElement>('input[aria-required="true"]')!, "Leave policy");
    await click("Next");
    await click("Save");
    expect(post.mock.calls.map((c) => c[0])).toEqual(["/hr/policies/draft", "/hr/policies", "/hr/policies/p9/versions"]);
  });

  it("a Word file cannot be used as-is, and other types are refused before sending", async () => {
    setup();
    mount(library());
    await flush();
    await click("New policy");
    await chooseFile(docx());
    await click("Use my file as-is");
    expect(document.body.textContent).toContain("Only a PDF can be used as-is");
    await chooseFile(new File(["x"], "leave.txt"));
    await click("Draft with AI");
    expect(document.body.textContent).toContain("Upload a PDF or Word (.docx) file.");
    expect(post).not.toHaveBeenCalled();
  });
});
