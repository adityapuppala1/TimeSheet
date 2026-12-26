/** Phase 3a Task 10: the HR documents queue, the Document types page and its dialog, and the routes. */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, createElement, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HrChangeRequestView, HrDocumentQueueItem, HrDocumentTypeView } from "@timesheet/shared";
import { HrApprovalCard } from "../../src/components/people/HrApprovalCard";
import { HrDocumentQueue } from "../../src/components/people/HrDocumentQueue";
import { HrDocumentTypeDialog } from "../../src/components/people/HrDocumentTypeDialog";
import { HrDocumentTypes, groupTypesByCategory } from "../../src/components/people/HrDocumentTypes";
import { documentErrorMessage, typeFlagLabels } from "../../src/lib/hr-documents";
import { useAuthStore } from "../../src/store/auth";

const get = vi.fn();
const post = vi.fn();
const patch = vi.fn();
vi.mock("../../src/services/api", () => ({ api: { get: (...a: unknown[]) => get(...a), post: (...a: unknown[]) => post(...a), patch: (...a: unknown[]) => patch(...a), delete: vi.fn() }, fileUrl: () => null }));
vi.mock("../../src/lib/download", () => ({ saveBlob: vi.fn(), exportStamp: () => "2026-12-14" }));

const src = (p: string) => readFileSync(resolve(__dirname, "../../src", p), "utf8");

const dtype = (over: Partial<HrDocumentTypeView> = {}): HrDocumentTypeView => ({
  id: "t1", code: null, name: "Passport", category: "IDENTITY", description: null, uploadNotice: null, employeeCanUpload: true,
  requiresVerification: true, hasExpiry: false, maskedCopyOnly: false, allowSeveral: false, sensitive: false, restricted: false, retentionYearsAfterExit: 8, archived: false, ...over
});
const item = (id: string, over: Partial<HrDocumentQueueItem> = {}): HrDocumentQueueItem => ({
  id, userId: "u1", subject: { id: "u1", name: "Asha Test" },
  type: { id: "t1", name: "Passport", category: "IDENTITY", restricted: false, maskedCopyOnly: false }, status: "PENDING",
  fileName: "passport.pdf", mime: "application/pdf", sizeBytes: 1000, expiresOn: null, uploadedAt: "2026-12-01T00:00:00Z",
  uploadedBy: { id: "u1", name: "Asha Test" }, decidedAt: null, decidedBy: null, rejectReason: null, deleted: false, purgePending: false, locked: false,
  can: { download: true, verify: true, reject: true, delete: false, requestPurge: false }, ...over
});

let root: Root | undefined;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  get.mockReset();
  post.mockReset();
  patch.mockReset();
  useAuthStore.setState({ user: { id: "me1", permissions: ["hr:view", "hr:manage"] } as never });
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
}
const flush = async () => {
  for (let i = 0; i < 6; i++) await act(async () => { await new Promise((r) => setTimeout(r, 5)); });
};
const status = (enabled: boolean) => ({ entitled: { core: true, documents: true }, enabled: { core: true, documents: enabled }, documentStorageMb: 0, hasChangeRequests: false });
const button = (label: string) => [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === label || b.getAttribute("aria-label") === label);
const buttons = (re: RegExp) => [...document.querySelectorAll("button")].filter((b) => re.test(b.getAttribute("aria-label") ?? b.textContent ?? ""));
const click = async (el: Element) => act(async () => { el.dispatchEvent(new MouseEvent("click", { bubbles: true })); });
/** Opens a Radix row menu from its trigger by keyboard (jsdom has no PointerEvent), then returns its menu items. */
const openMenu = async (trigger: Element) => {
  await act(async () => { trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })); });
  return [...document.querySelectorAll('[role="menuitem"]')] as HTMLElement[];
};

describe("routes", () => {
  it("App.tsx serves people/documents and people/document-types behind HR_VIEW, neither behind RequireHrms, both before people/:userId", () => {
    const app = src("App.tsx");
    const lines = app.split("\n");
    const docs = lines.findIndex((l) => l.includes('path: "people/documents"'));
    const types = lines.findIndex((l) => l.includes('path: "people/document-types"'));
    const person = lines.findIndex((l) => l.includes('path: "people/:userId"'));
    expect(docs).toBeGreaterThan(-1);
    expect(types).toBeGreaterThan(-1);
    expect(docs).toBeLessThan(person);
    expect(types).toBeLessThan(person);
    for (const l of [lines[docs], lines[types]]) {
      expect(l).toMatch(/RequirePermission permission=\{permissions\.HR_VIEW\}/);
      expect(l).not.toMatch(/RequireHrms/);
    }
  });
});

describe("HR documents queue", () => {
  const route = (pages: Array<{ items: HrDocumentQueueItem[]; nextCursor: string | null }>, enabled = true) => {
    let n = 0;
    get.mockImplementation(async (url: string) => {
      if (url === "/hr/status") return { data: status(enabled) };
      if (url === "/hr/documents/queue") return { data: pages[Math.min(n++, pages.length - 1)] };
      return { data: [] };
    });
  };
  it("renders person links, hides actions on locked rows and by can flags", async () => {
    route([{ items: [item("d1"), item("d2", { locked: true }), item("d3", { can: { download: true, verify: false, reject: false, delete: false, requestPurge: false } })], nextCursor: null }]);
    mount(createElement(HrDocumentQueue));
    await flush();
    const link = document.querySelector('a[href="/app/people/u1"]');
    expect(link?.textContent).toBe("Asha Test");
    expect(document.body.textContent).toContain("Restricted");
    expect(document.body.textContent).toContain("Waiting for HR");
    expect(buttons(/^Verify /)).toHaveLength(1);
    expect(buttons(/^Don't accept /)).toHaveLength(1);
    expect(buttons(/^Download /)).toHaveLength(2);
  });
  it("loads more with the cursor and verify posts then refreshes", async () => {
    route([{ items: [item("d1")], nextCursor: "c1" }, { items: [item("d2")], nextCursor: null }]);
    post.mockResolvedValue({ data: {} });
    mount(createElement(HrDocumentQueue));
    await flush();
    expect(document.querySelectorAll("li")).toHaveLength(1);
    await click(button("Load more")!);
    await flush();
    expect(document.querySelectorAll("li")).toHaveLength(2);
    expect(get).toHaveBeenCalledWith("/hr/documents/queue", { params: { cursor: "c1" } });
    expect(button("Load more")).toBeUndefined();
    await click(buttons(/^Verify /)[0]);
    await flush();
    expect(post).toHaveBeenCalledWith("/hr/documents/d1/verify", {});
  });
  it("Don't accept opens the reason dialog and rejects with the reason", async () => {
    route([{ items: [item("d1")], nextCursor: null }]);
    post.mockResolvedValue({ data: {} });
    mount(createElement(HrDocumentQueue));
    await flush();
    await click(buttons(/^Don't accept /)[0]);
    await flush();
    const area = document.querySelector("textarea") as HTMLTextAreaElement;
    expect(area).not.toBeNull();
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(area, "Photo is blurred");
      area.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await click(button("Send back")!);
    await flush();
    expect(post).toHaveBeenCalledWith("/hr/documents/d1/reject", { reason: "Photo is blurred" });
  });
  it("shows the empty state, and hides write buttons when documents is off", async () => {
    route([{ items: [], nextCursor: null }]);
    mount(createElement(HrDocumentQueue));
    await flush();
    expect(document.body.textContent).toContain("Nothing is waiting to be checked.");
    act(() => root?.unmount());
    root = undefined;
    document.body.innerHTML = "";
    route([{ items: [item("d1")], nextCursor: null }], false);
    mount(createElement(HrDocumentQueue));
    await flush();
    expect(document.body.textContent).toContain("HR documents is switched off");
    expect(buttons(/^Verify /)).toHaveLength(0);
    expect(buttons(/^Don't accept /)).toHaveLength(0);
    expect(buttons(/^Download /)).toHaveLength(1);
  });
});

describe("Document types", () => {
  const route = (types: HrDocumentTypeView[], enabled = true) =>
    get.mockImplementation(async (url: string) => (url === "/hr/status" ? { data: status(enabled) } : { data: types }));

  it("offers Show archived and write controls only to hr:config", async () => {
    route([dtype({ sensitive: true, restricted: true })]);
    mount(createElement(HrDocumentTypes));
    await flush();
    expect(document.body.textContent).toContain("Restricted");
    expect(document.body.textContent).not.toContain("Show archived");
    expect(button("New document type")).toBeUndefined();
    expect(buttons(/^Actions for /)).toHaveLength(0);
    act(() => root?.unmount());
    root = undefined;
    document.body.innerHTML = "";
    useAuthStore.setState({ user: { id: "me1", permissions: ["hr:view", "hr:config"] } as never });
    mount(createElement(HrDocumentTypes));
    await flush();
    expect(document.body.textContent).toContain("Show archived");
    expect(button("New document type")).toBeDefined();
    expect(buttons(/^Actions for /)).toHaveLength(1);
    await click(document.getElementById("hr-types-archived")!);
    await flush();
    expect(get).toHaveBeenCalledWith("/hr/documents/types", { params: { includeArchived: true } });
  });
  it("hides every write control when documents is off", async () => {
    useAuthStore.setState({ user: { id: "me1", permissions: ["hr:view", "hr:config"] } as never });
    route([dtype()], false);
    mount(createElement(HrDocumentTypes));
    await flush();
    expect(document.body.textContent).toContain("HR documents is switched off");
    expect(button("New document type")).toBeUndefined();
    expect(buttons(/^Actions for /)).toHaveLength(0);
  });
  it("offers no Edit or Archive on a policy-acknowledgement type, only a note", async () => {
    useAuthStore.setState({ user: { id: "me1", permissions: ["hr:view", "hr:config"] } as never });
    route([dtype({ id: "p1", name: "Code of conduct", category: "POLICY_ACK" })]);
    mount(createElement(HrDocumentTypes));
    await flush();
    expect(document.body.textContent).toContain("Code of conduct");
    expect(buttons(/^Actions for /)).toHaveLength(0);
    expect(document.body.textContent).toContain("Managed with the policy library");
  });
  it("Edit opens with the type's values and PATCHes the full input", async () => {
    useAuthStore.setState({ user: { id: "me1", permissions: ["hr:view", "hr:config"] } as never });
    route([dtype({ description: "Travel ID", retentionYearsAfterExit: 5 })]);
    patch.mockResolvedValue({ data: {} });
    mount(createElement(HrDocumentTypes));
    await flush();
    const items = await openMenu(buttons(/^Actions for Passport/)[0]);
    expect(items.map((i) => i.textContent)).toEqual(["Edit", "Archive"]);
    await click(items[0]);
    await flush();
    expect((document.querySelector('input[id$="-name"]') as HTMLInputElement).value).toBe("Passport");
    await click(button("Save")!);
    await flush();
    expect(patch).toHaveBeenCalledWith("/hr/documents/types/t1", {
      name: "Passport", category: "IDENTITY", description: "Travel ID", uploadNotice: null, employeeCanUpload: true, requiresVerification: true,
      hasExpiry: false, maskedCopyOnly: false, allowSeveral: false, sensitive: false, retentionYearsAfterExit: 5
    });
  });
  it("groups the types under their category headings, in a fixed order, skipping empty groups", async () => {
    route([dtype({ id: "o", name: "Misc", category: "OTHER" }), dtype({ id: "m", name: "Fitness", category: "MEDICAL" }), dtype({ id: "i", name: "Passport" }), dtype({ id: "i2", name: "Licence" })]);
    mount(createElement(HrDocumentTypes));
    await flush();
    const groups = [...document.querySelectorAll("details")].map((d) => d.querySelector("summary")?.textContent);
    expect(groups).toEqual(["Identity2", "Medical / health1", "Other1"]);
    expect(groupTypesByCategory([]).length).toBe(0);
  });
  it("typeFlagLabels lists the flags in a fixed order", () => {
    expect(typeFlagLabels(dtype({ restricted: true, hasExpiry: true, maskedCopyOnly: true }))).toEqual(["Restricted", "Employee uploads", "Needs checking", "Expires", "Masked copy only"]);
  });
});

describe("Document type dialog", () => {
  const open = (type: HrDocumentTypeView | null = null) => mount(createElement(HrDocumentTypeDialog, { open: true, type, onClose: vi.fn(), onCloseFocus: vi.fn() }));
  const select = () => document.querySelector("select") as HTMLSelectElement;
  const setValue = async (el: HTMLSelectElement, v: string) => act(async () => {
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(el, v);
      el.dispatchEvent(new Event("change", { bubbles: true }));
    });

  it("never offers POLICY_ACK and defaults retention to 8 with the counsel note", () => {
    open();
    const values = [...select().options].map((o) => o.value);
    expect(values).toEqual(["IDENTITY", "ADDRESS", "EDUCATION", "EMPLOYMENT", "MEDICAL", "OTHER"]);
    expect((document.querySelector('input[type="number"]') as HTMLInputElement).value).toBe("8");
    expect(document.body.textContent).toContain("Default 8 years. Confirm with your counsel.");
    expect(document.body.textContent).toContain("Warning shown on upload");
  });
  it("MEDICAL forces Sensitive on and disables it with an explanation", async () => {
    open();
    const sens = () => document.querySelector('button[role="checkbox"][id$="-sens"]') as HTMLButtonElement;
    expect(sens().disabled).toBe(false);
    await setValue(select(), "MEDICAL");
    expect(sens().disabled).toBe(true);
    expect(sens().getAttribute("aria-checked")).toBe("true");
    expect(document.body.textContent).toContain("Medical documents are always restricted.");
  });
  it("ignores Escape while a save is in flight and disables Cancel", async () => {
    const onClose = vi.fn();
    mount(createElement(HrDocumentTypeDialog, { open: true, type: null, onClose, onCloseFocus: vi.fn() }));
    const name = document.querySelector('input[id$="-name"]') as HTMLInputElement;
    expect(name.getAttribute("aria-required")).toBe("true");
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(name, "Licence");
      name.dispatchEvent(new Event("input", { bubbles: true }));
    });
    post.mockReturnValue(new Promise(() => {}));
    await click(button("Save")!);
    await flush();
    expect((button("Cancel") as HTMLButtonElement).disabled).toBe(true);
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    await flush();
    expect(onClose).not.toHaveBeenCalled();
  });
  it("maps type errors to fixed messages", async () => {
    open();
    const name = document.querySelector('input[id$="-name"]') as HTMLInputElement;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(name, "Licence");
      name.dispatchEvent(new Event("input", { bubbles: true }));
    });
    post.mockRejectedValue({ response: { status: 409, data: { code: "HR_DOCUMENT_TYPE_EXISTS", message: "RAW" } } });
    await click(button("Save")!);
    await flush();
    expect(document.body.textContent).toContain("A document type with this name already exists.");
    expect(document.body.textContent).not.toContain("RAW");
    expect(documentErrorMessage({ response: { data: { code: "HR_DOCUMENT_TYPE_IN_USE" } } }, "x")).toBe("This type already has documents, so its protection can't be lowered.");
    for (const code of ["HR_DOCUMENT_TYPE_POLICY_ACK", "HR_DOCUMENT_TYPE_NOT_FOUND", "HR_CONFIG_FORBIDDEN", "HR_CURSOR_INVALID"]) {
      expect(documentErrorMessage({ response: { data: { code } } }, "x"), code).not.toBe("x");
    }
  });
});

describe("HR documents queue viewer", () => {
  it("View opens the viewer with Verify and Don't accept inside it", async () => {
    vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: () => "blob:q", revokeObjectURL: vi.fn() }));
    get.mockImplementation(async (url: string) => {
      if (url === "/hr/status") return { data: status(true) };
      if (url === "/hr/documents/queue") return { data: { items: [item("d1")], nextCursor: null } };
      return { data: new Blob(["%PDF"]) };
    });
    post.mockResolvedValue({ data: {} });
    mount(createElement(HrDocumentQueue));
    await flush();
    await click(button("View Passport for Asha Test")!);
    await flush();
    const inside = () => [...document.querySelectorAll('[role="dialog"] button')] as HTMLButtonElement[];
    expect(inside().map((b) => b.textContent?.trim())).toEqual(expect.arrayContaining(["Download", "Verify", "Don't accept"]));
    await click(inside().find((b) => b.textContent?.trim() === "Verify")!);
    await flush();
    expect(post).toHaveBeenCalledWith("/hr/documents/d1/verify", {});
  });
});

describe("approvals card: DOCUMENT_CHANGE", () => {
  const request = {
    id: "r1", kind: "DOCUMENT_CHANGE", status: "PENDING", field: "d1", fieldLabel: "Document", subject: { id: "u1", name: "Asha Test", avatarUrl: null },
    maker: { id: "u1", name: "Asha Test", avatarUrl: null }, checker: null, reason: "Renewed", decisionNote: null, beforeMasked: "XXXX", afterMasked: "New copy",
    payloadHash: "h".repeat(64), viaFallback: false, flag: null, createdAt: "2026-12-01T10:00:00Z", decidedAt: null, expiresAt: "2027-01-30T10:00:00Z",
    canDecide: true, blockedReason: null, canCancel: false, canReveal: false
  } as HrChangeRequestView;
  const card = () => createElement("ul", null, createElement(HrApprovalCard, { request, held: ["hr:approve"], busy: false, onApprove: async () => undefined, onReject: async () => undefined, onCancel: async () => undefined, onRevealError: () => undefined }));
  const { subject: _s, ...current } = item("d1", { status: "VERIFIED" });
  const proposed = { ...current, id: "d2", status: "PENDING" as const };

  it("shows the current and the proposed file, each with View", async () => {
    get.mockImplementation(async () => ({ data: { action: "REPLACE", current, proposed } }));
    mount(card());
    await flush();
    expect(get).toHaveBeenCalledWith("/hr/approvals/r1/document");
    expect(document.body.textContent).toContain("Current file");
    expect(document.body.textContent).toContain("Proposed file");
    expect(button("View current file")).toBeDefined();
    expect(button("View proposed file")).toBeDefined();
    expect(document.body.textContent).not.toContain("XXXX");
  });
  it("a removal shows only the current file", async () => {
    get.mockImplementation(async () => ({ data: { action: "REMOVE", current, proposed: null } }));
    mount(card());
    await flush();
    expect(document.body.textContent).toContain("They asked to remove this document.");
    expect(button("View proposed file")).toBeUndefined();
  });
  it("has an empty state and an error state with Try again", async () => {
    get.mockImplementation(async () => ({ data: { action: "REMOVE", current: null, proposed: null } }));
    mount(card());
    await flush();
    expect(document.body.textContent).toContain("The files are no longer available.");
    act(() => root?.unmount());
    root = undefined;
    document.body.innerHTML = "";
    get.mockRejectedValue({ response: { status: 500 } });
    mount(card());
    await flush();
    expect(document.body.textContent).toContain("Could not load the files.");
    expect(button("Try again")).toBeDefined();
  });
});

describe("Document types search and badges", () => {
  it("says One per person or Several and searches name and group", async () => {
    get.mockImplementation(async (url: string) => (url === "/hr/status" ? { data: status(true) } : { data: [dtype(), dtype({ id: "d", name: "Degree certificate", category: "EDUCATION", allowSeveral: true })] }));
    mount(createElement(HrDocumentTypes));
    await flush();
    expect(document.body.textContent).toContain("One per person");
    expect(document.body.textContent).toContain("Several");
    const search = async (value: string) =>
      act(async () => {
        const el = document.querySelector<HTMLInputElement>('input[type="search"]')!;
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(el, value);
        el.dispatchEvent(new Event("input", { bubbles: true }));
      });
    await search("degr");
    expect(document.body.textContent).not.toContain("Passport");
    await search("identity");
    expect(document.body.textContent).toContain("Passport");
    expect(document.body.textContent).not.toContain("Degree certificate");
    await search("zzz");
    expect(document.body.textContent).toContain("No document type matches your search.");
    await click(button("Clear search")!);
    expect(document.body.textContent).toContain("Degree certificate");
  });
});

describe("approvals card: DOCUMENT_CHANGE, decided and revealable", () => {
  const request = (over: Partial<HrChangeRequestView> = {}) => ({
    id: "r1", kind: "DOCUMENT_CHANGE", status: "PENDING", field: "d1", fieldLabel: "Document", subject: { id: "u1", name: "Asha Test", avatarUrl: null },
    maker: { id: "me1", name: "Asha Test", avatarUrl: null }, checker: null, reason: null, decisionNote: null, beforeMasked: "XXXX", afterMasked: "New copy",
    payloadHash: "h".repeat(64), viaFallback: false, flag: null, createdAt: "2026-12-01T10:00:00Z", decidedAt: null, expiresAt: "2027-01-30T10:00:00Z",
    canDecide: false, blockedReason: null, canCancel: false, canReveal: true, ...over
  }) as HrChangeRequestView;
  const card = (r: HrChangeRequestView) => createElement("ul", null, createElement(HrApprovalCard, { request: r, held: ["hr:approve", "hr:sensitive:view"], busy: false, onApprove: async () => undefined, onReject: async () => undefined, onCancel: async () => undefined, onRevealError: () => undefined }));
  const { subject: _s, ...current } = item("d1", { status: "VERIFIED" });

  it("offers no Show values, and speaks to the person who asked", async () => {
    get.mockImplementation(async () => ({ data: { action: "REPLACE", current, proposed: { ...current, id: "d2" } } }));
    mount(card(request()));
    await flush();
    expect(button("Show values")).toBeUndefined();
    expect(document.body.textContent).not.toContain("audit log");
    expect(document.body.textContent).toContain("You asked to replace this document.");
  });
  it("names the files Previous and New once approved", async () => {
    get.mockImplementation(async () => ({ data: { action: "REPLACE", current, proposed: { ...current, id: "d2" } } }));
    mount(card(request({ status: "APPROVED", maker: { id: "u9", name: "Other", avatarUrl: null } })));
    await flush();
    expect(document.body.textContent).toContain("They asked to replace this document.");
    expect(button("View previous file")).toBeDefined();
    expect(button("View new file")).toBeDefined();
  });
});

describe("queue rows name the label", () => {
  it("uses the type and the label", async () => {
    get.mockImplementation(async (url: string) => (url === "/hr/status" ? { data: status(true) } : { data: { items: [item("d1", { label: "B.Tech" })], nextCursor: null } }));
    mount(createElement(HrDocumentQueue));
    await flush();
    expect(document.body.textContent).toContain("Passport: B.Tech");
    expect(button("View Passport: B.Tech for Asha Test")).toBeDefined();
  });
});
