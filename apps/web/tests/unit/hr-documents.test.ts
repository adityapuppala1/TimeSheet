/** Phase 3a Task 9: the Documents tab. Pure helpers, can-flag driven buttons, the download-never-cached rule, error mapping, dialogs. */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, createElement, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HrDocumentTypeView, HrDocumentView } from "@timesheet/shared";
import { HrDocumentReasonDialog } from "../../src/components/people/HrDocumentReasonDialog";
import { HrDocumentUploadDialog } from "../../src/components/people/HrDocumentUploadDialog";
import { HrDocumentsTab } from "../../src/components/people/HrDocumentsTab";
import { HrSubjectChanges } from "../../src/components/people/HrSubjectChanges";
import { toast } from "../../src/components/ui/toaster";
import { documentsChanged } from "../../src/lib/hr-documents-changed";
import { hrDocumentsApi } from "../../src/services/hr-api";
import { HR_DOCUMENT_ACCEPT, documentErrorMessage, formatDocumentSize, hrExpiryDay, uploadFieldsProblem, uploadFileProblem } from "../../src/lib/hr-documents";
import { HR_PROFILE_TABS } from "../../src/lib/hr-profile";
import { useAuthStore } from "../../src/store/auth";

const get = vi.fn();
const post = vi.fn();
const del = vi.fn();
const saveBlob = vi.fn();
vi.mock("../../src/services/api", () => ({ api: { get: (...a: unknown[]) => get(...a), post: (...a: unknown[]) => post(...a), delete: (...a: unknown[]) => del(...a) }, fileUrl: () => null }));
vi.mock("../../src/lib/download", () => ({ saveBlob: (...a: unknown[]) => saveBlob(...a), exportStamp: () => "2026-12-14" }));

const src = (p: string) => readFileSync(resolve(__dirname, "../../src", p), "utf8");
const MB = 1024 * 1024;

const dtype = (over: Partial<HrDocumentTypeView> = {}): HrDocumentTypeView => ({
  id: "t1", code: null, name: "Passport", category: "IDENTITY", description: "Your passport", uploadNotice: null, employeeCanUpload: true,
  requiresVerification: true, hasExpiry: false, maskedCopyOnly: false, sensitive: false, restricted: false, retentionYearsAfterExit: 8, archived: false, ...over
});
const ddoc = (over: Partial<HrDocumentView> = {}): HrDocumentView => ({
  id: "d1", userId: "u1", type: { id: "t1", name: "Passport", category: "IDENTITY", restricted: false, maskedCopyOnly: false }, status: "PENDING",
  fileName: "passport-2026-12-01.pdf", mime: "application/pdf", sizeBytes: 820 * 1024, expiresOn: null, expiryState: "none", expiryDaysLeft: null, uploadedAt: "2026-12-01T00:00:00Z",
  uploadedBy: { id: "u1", name: "Asha Test" }, decidedAt: null, decidedBy: null, rejectReason: null, deleted: false, purgePending: false, locked: false,
  can: { download: true, verify: false, reject: false, delete: false, requestPurge: false }, ...over
});

let root: Root | undefined;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  get.mockReset();
  post.mockReset();
  del.mockReset();
  saveBlob.mockReset();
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
  return qc;
}
const flush = async () => {
  for (let i = 0; i < 6; i++) await act(async () => {
      await new Promise((r) => setTimeout(r, 5));
    });
};
const status = (enabled: boolean) => ({ entitled: { core: true, documents: true }, enabled: { core: true, documents: enabled }, documentStorageMb: 0, hasChangeRequests: false });
function route(docs: HrDocumentView[], enabled = true, types: HrDocumentTypeView[] = [dtype()]) {
  get.mockImplementation(async (url: string) => {
    if (url === "/hr/status") return { data: status(enabled) };
    if (url === "/hr/documents/types") return { data: types };
    return { data: docs };
  });
}
const button = (label: string) => [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === label || b.getAttribute("aria-label") === label);
const click = async (label: string) => act(async () => {
    button(label)!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
/** Opens a card's "More actions" menu by keyboard (jsdom has no PointerEvent) and returns the item names. */
const openMenu = async (name: string) => {
  await act(async () => {
    button(`More actions for ${name}`)!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
  return [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')];
};
const menuNames = async (name: string) => (await openMenu(name)).map((i) => i.getAttribute("aria-label"));
/** Picks an item from a card's menu. */
const choose = async (name: string, item: string) => {
  const found = (await openMenu(name)).find((i) => i.getAttribute("aria-label") === item)!;
  await act(async () => {
    found.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
};
const tab = (mode: "self" | "hr" = "self", userId = "me") => createElement(HrDocumentsTab, { owner: { kind: "user", userId }, mode });

describe("pure helpers", () => {
  it("uploadFileProblem refuses 10 MB + 1 byte, .gif, .svg and an empty file, and accepts .JPEG", () => {
    expect(uploadFileProblem({ name: "a.pdf", size: 10 * MB + 1 })).toBe("Files can be at most 10 MB.");
    expect(uploadFileProblem({ name: "a.gif", size: 10 })).toBe("Upload a PDF, PNG, JPEG or WebP file.");
    expect(uploadFileProblem({ name: "a.svg", size: 10 })).toBe("Upload a PDF, PNG, JPEG or WebP file.");
    expect(uploadFileProblem({ name: "a.pdf", size: 0 })).toBe("The file is empty.");
    expect(uploadFileProblem({ name: "SCAN.JPEG", size: 10 * MB })).toBeNull();
    expect(HR_DOCUMENT_ACCEPT).toBe(".pdf,.png,.jpg,.jpeg,.webp");
  });
  it("uploadFieldsProblem requires the expiry and the masked-copy confirmation", () => {
    expect(uploadFieldsProblem(dtype({ hasExpiry: true }), { expiresOn: "", maskedCopyConfirmed: false })).toBe("Enter the date this document expires.");
    expect(uploadFieldsProblem(dtype({ maskedCopyOnly: true }), { expiresOn: "", maskedCopyConfirmed: false })).toBe("Confirm this is a masked copy that shows only the last 4 digits.");
    expect(uploadFieldsProblem(dtype({ maskedCopyOnly: true, hasExpiry: true }), { expiresOn: "2030-01-01", maskedCopyConfirmed: true })).toBeNull();
  });
  it("maps every documented error code to a fixed message and never echoes the server text", () => {
    const codes = ["HR_DOCUMENT_TOO_LARGE", "HR_DOCUMENT_MULTIPART_ONLY", "HR_DOCUMENT_NO_FILE", "HR_DOCUMENT_ONE_FILE", "HR_DOCUMENT_FORM_INVALID", "HR_DOCUMENT_INVALID", "HR_DOCUMENT_UNSUPPORTED", "HR_DOCUMENT_TYPE_MISMATCH", "HR_DOCUMENT_EMPTY", "HR_DOCUMENT_EXPIRY_REQUIRED", "HR_DOCUMENT_EXPIRY_NOT_USED", "HR_DOCUMENT_MASK_CONFIRM", "HR_DOCUMENT_TYPE_UNAVAILABLE", "HR_DOCUMENT_DUPLICATE", "HRMS_MODULE_OFF", "HRMS_NOT_IN_PLAN", "HR_DOCUMENT_FORBIDDEN", "HR_DOCUMENT_RATE_LIMITED", "HR_DOCUMENT_BUSY", "HR_KEYS_MISSING", "HR_DOCUMENT_NOT_FOUND", "HR_DOCUMENT_RESTRICTED", "HR_DOCUMENT_SELF_CHECK", "HR_DOCUMENT_DECIDED"];
    for (const code of codes) {
      const msg = documentErrorMessage({ response: { status: 422, data: { code, message: "RAW 123456789012" } } }, "fallback");
      expect(msg, code).not.toBe("fallback");
      expect(msg, code).not.toContain("RAW");
    }
    expect(documentErrorMessage({ response: { status: 500, data: { message: "RAW" } } }, "fallback")).toBe("fallback");
    expect(documentErrorMessage({ response: { status: 503, data: { code: "HR_DOCUMENT_BUSY" } } }, "fallback")).toBe("The document store is busy. Try again in a few seconds.");
  });
});

describe("source rules", () => {
  it("download is never wrapped in useQuery or useMutation, and nothing opens or navigates to a blob", () => {
    for (const file of ["components/people/HrDocumentsTab.tsx", "components/people/HrDocumentCard.tsx", "components/people/useHrDocumentCalls.ts", "components/people/HrDocumentUploadDialog.tsx", "components/people/HrDocumentRequestDialog.tsx", "components/people/HrDocumentReasonDialog.tsx"]) {
      const text = src(file).replace(/\/\*[\s\S]*?\*\//g, "").split("\n").filter((l) => !l.trimStart().startsWith("//")).join("\n");
      expect(text, file).not.toMatch(/useMutation/);
      expect(text, file).not.toMatch(/window\.open|createObjectURL|location\.href/);
      expect(text, file).not.toMatch(/queryFn: *\(\) => *hrDocumentsApi\.download/);
    }
    expect(src("services/hr-api.ts")).toMatch(/download: async \(doc/);
  });
  it("HR_PROFILE_TABS includes documents and HrProfileTabs hides it when not entitled", () => {
    expect(HR_PROFILE_TABS.map((t) => t.id)).toContain("documents");
    expect(src("components/people/HrProfileTabs.tsx")).toMatch(/documentsEntitled/);
  });
});

describe("Documents tab: policy types and expiry badges", () => {
  it("HR's upload type list never offers a POLICY_ACK type, and badges follow the server's expiry state", async () => {
    const types = [dtype({ id: "t1", name: "Passport" }), dtype({ id: "t3", name: "PAN card" }), dtype({ id: "t9", code: "COMPANY_POLICY", name: "Company policy", category: "POLICY_ACK", employeeCanUpload: false })];
    route([
      ddoc({ id: "old", expiresOn: "2026-12-20", expiryState: "soon", expiryDaysLeft: 5 }),
      ddoc({ id: "new", expiresOn: "2036-12-20", expiryState: "ok", expiryDaysLeft: 3652 }),
      ddoc({ id: "x", type: { ...ddoc().type, id: "t2", name: "Visa" }, expiresOn: "2026-12-01", expiryState: "expired", expiryDaysLeft: -14 })
    ], true, types);
    mount(tab("hr", "u2"));
    await flush();
    const text = document.body.textContent ?? "";
    expect(text).toContain("Replaced by a newer copy");
    expect(text).toContain("Expired");
    expect(text).not.toContain("Expires in 5 days");
    await click("Upload a document");
    await flush();
    expect(document.body.textContent).not.toContain("Company policy");
  });
});

describe("one document per type", () => {
  const offered = () => [...document.querySelectorAll("select option")].map((o) => o.textContent);
  it("the list leaves out a type that is on file, even a rejected one, and keeps one that takes several", async () => {
    route([ddoc({ status: "REJECTED" }), ddoc({ id: "d2", label: "B.Tech", type: { ...ddoc().type, id: "t4", name: "Degree certificate" } })], true, [
      dtype(),
      dtype({ id: "t3", name: "PAN card" }),
      dtype({ id: "t4", name: "Degree certificate", allowSeveral: true })
    ]);
    mount(tab());
    await flush();
    expect(document.body.textContent).toContain("Degree certificate: B.Tech");
    await click("Upload a document");
    await flush();
    expect(offered()).toEqual(["Choose a type", "PAN card", "Degree certificate"]);
  });
  it("a deleted document frees its type for HR, and nothing left to add means no button", async () => {
    route([ddoc({ deleted: true })]);
    mount(tab("hr", "u2"));
    await flush();
    expect(button("Upload a document")).toBeTruthy();
    act(() => root?.unmount());
    root = undefined;
    document.body.innerHTML = "";
    route([ddoc()]);
    mount(tab());
    await flush();
    expect(button("Upload a document")).toBeUndefined();
  });
});

describe("storage messages and rejected badges", () => {
  it("maps the quota codes to the API wording", () => {
    const m = (code: string) => documentErrorMessage({ response: { status: 409, data: { code } } }, "fb");
    expect(m("HR_STORAGE_FULL")).toContain("Ask an HR admin.");
    expect(m("HR_STORAGE_NONE")).toBe("This workspace's plan includes no HR document storage.");
    expect(m("HR_DOCUMENT_PERSON_CAP")).toContain("200 MB limit");
  });
  it("shows no expiry badge on a REJECTED document", async () => {
    route([ddoc({ status: "REJECTED", expiresOn: "2026-12-01", expiryState: "expired", expiryDaysLeft: -14 })]);
    mount(tab("hr", "u2"));
    await flush();
    expect(document.body.textContent).not.toContain("Expired");
  });
});

describe("Documents tab", () => {
  it("drives buttons from can flags, and a locked row has no actions", async () => {
    route([
      ddoc({ id: "a", type: { ...ddoc().type, name: "Passport" }, can: { download: true, verify: true, reject: true, delete: true, requestPurge: true } }),
      ddoc({ id: "b", type: { id: "t2", name: "Visa", category: "IDENTITY", restricted: false, maskedCopyOnly: false }, can: { download: true, verify: false, reject: false, delete: false, requestPurge: false } }),
      ddoc({ id: "c", type: { id: "t3", name: "Medical", category: "MEDICAL", restricted: true, maskedCopyOnly: false }, locked: true, purgePending: true, can: { download: true, verify: true, reject: true, delete: true, requestPurge: true } })
    ]);
    mount(tab("hr"));
    await flush();
    // View and one main action on the card; the rest sit in the "⋯" menu.
    expect(button("Verify Passport")).toBeTruthy();
    expect(button("View Passport")).toBeTruthy();
    expect(button("Download Passport")).toBeUndefined();
    expect(button("Verify Visa")).toBeUndefined();
    expect(await menuNames("Visa")).toEqual(["Download Visa"]);
    expect(button("Download Medical")).toBeUndefined();
    expect(button("View Medical")).toBeUndefined();
    expect(button("More actions for Medical")).toBeUndefined();
    expect(button("Verify Medical")).toBeUndefined();
    expect(document.body.textContent).toContain("Restricted: you can't open this type");
    expect(document.body.textContent).toContain("Deletion requested");
  });

  it("shows the statuses in plain words and the reject reason", async () => {
    route([ddoc({ id: "r", status: "REJECTED", rejectReason: "Blurry scan" }), ddoc({ id: "v", status: "VERIFIED" }), ddoc({ id: "n", status: "NOT_REQUIRED" })]);
    mount(tab());
    await flush();
    const text = document.body.textContent ?? "";
    for (const w of ["Not accepted", "Verified", "On file", "Why: Blurry scan"]) expect(text).toContain(w);
  });

  it("HR on their OWN People page gets no Upload button and a pointer to My HR profile; on someone else's it is there (D7)", async () => {
    route([ddoc({})]);
    mount(tab("hr", "me1"));
    await flush();
    expect(button("Upload a document")).toBeUndefined();
    expect(document.body.textContent).toContain("To add your own documents, use My HR profile.");
    act(() => root?.unmount());
    root = undefined;
    document.body.innerHTML = "";
    route([ddoc({})], true, [dtype({ id: "t3", name: "PAN card" })]);
    mount(tab("hr", "u2"));
    await flush();
    expect(button("Upload a document")).toBeTruthy();
    expect(document.body.textContent).not.toContain("To add your own documents");
  });

  it("with documents entitled but off: banner shows, write actions are absent, Download and Delete stay", async () => {
    route([ddoc({ can: { download: true, verify: true, reject: true, delete: true, requestPurge: true } })], false);
    mount(tab("hr"));
    await flush();
    expect(document.body.textContent).toContain("HR documents is switched off, so documents are read-only.");
    expect(button("Upload a document")).toBeUndefined();
    expect(button("Verify Passport")).toBeUndefined();
    expect(button("Don't accept Passport")).toBeUndefined();
    // Request purge and New version need the module on.
    expect(await menuNames("Passport")).toEqual(["Download Passport", "Delete Passport"]);
  });

  it("download goes to saveBlob and leaves no bytes in any cache", async () => {
    const bytes = "SECRET-BYTES-0123456789";
    route([ddoc()]);
    const orig = get.getMockImplementation()!;
    get.mockImplementation(async (url: string, ...rest: unknown[]) =>
      url.endsWith("/download") ? { data: new Blob([bytes]), headers: { "content-disposition": 'attachment; filename="passport-2026-12-01.pdf"' } } : orig(url, ...rest)
    );
    const qc = mount(tab());
    await flush();
    await choose("Passport", "Download Passport");
    await flush();
    expect(saveBlob).toHaveBeenCalledTimes(1);
    expect(saveBlob.mock.calls[0][1]).toBe("passport-2026-12-01.pdf");
    expect(qc.getQueryCache().getAll().some((q) => q.queryKey.includes("download"))).toBe(false);
    // Looked for all the way down: a Blob or the text itself, in either cache.
    const holdsBytes = (value: unknown): boolean => {
      if (value instanceof Blob || value instanceof ArrayBuffer) return true;
      if (typeof value === "string") return value.includes(bytes);
      return typeof value === "object" && value !== null && Object.values(value).some(holdsBytes);
    };
    expect(holdsBytes({ nested: [new Blob(["x"])] })).toBe(true);
    expect(holdsBytes(qc.getQueryCache().getAll().map((q) => q.state.data))).toBe(false);
    expect(holdsBytes(qc.getMutationCache().getAll().map((m) => m.state))).toBe(false);
  });

  it("a 503 download failure shows the busy message", async () => {
    route([ddoc()]);
    const orig = get.getMockImplementation()!;
    get.mockImplementation(async (url: string, ...rest: unknown[]) => {
      if (url.endsWith("/download")) throw { response: { status: 503 } };
      return orig(url, ...rest);
    });
    const said = vi.spyOn(toast, "error");
    mount(tab());
    await flush();
    await choose("Passport", "Download Passport");
    await flush();
    expect(saveBlob).not.toHaveBeenCalled();
    expect(said).toHaveBeenCalledWith("The document store is busy. Try again in a few seconds.");
    said.mockRestore();
  });

  it("starting an action on row B does not re-enable row A's in-flight button", async () => {
    const can = { download: true, verify: true, reject: false, delete: false, requestPurge: false };
    const a = ddoc({ id: "dA", can, type: { id: "t1", name: "Alpha", category: "IDENTITY", restricted: false, maskedCopyOnly: false } });
    const b = ddoc({ id: "dB", can, type: { id: "t2", name: "Beta", category: "IDENTITY", restricted: false, maskedCopyOnly: false } });
    route([a, b]);
    const releases: Record<string, () => void> = {};
    post.mockImplementation((url: string) => new Promise((r) => { releases[url] = () => r({ data: {} }); }));
    mount(tab("hr", "u2"));
    await flush();
    await click("Verify Alpha");
    await click("Verify Beta");
    expect((button("Verify Alpha") as HTMLButtonElement).disabled).toBe(true);
    expect((button("Verify Beta") as HTMLButtonElement).disabled).toBe(true);
    await act(async () => releases["/hr/documents/dB/verify"]());
    await flush();
    expect((button("Verify Alpha") as HTMLButtonElement).disabled).toBe(true);
    expect((button("Verify Beta") as HTMLButtonElement).disabled).toBe(false);
    await act(async () => releases["/hr/documents/dA/verify"]());
    await flush();
  });

  it("A to B navigation (key change) clears dialog state", async () => {
    route([ddoc({ can: { download: true, verify: false, reject: true, delete: false, requestPurge: false } })]);
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    const render = (id: string) => act(() => root!.render(createElement(QueryClientProvider, { client: qc }, createElement(MemoryRouter, null, createElement(HrDocumentsTab, { key: id, owner: { kind: "user", userId: id }, mode: "hr" })))));
    render("A");
    await flush();
    await choose("Passport", "Don't accept Passport");
    await flush();
    const ta = document.querySelector("textarea")!;
    expect(ta).toBeTruthy();
    render("B");
    await flush();
    expect(document.querySelector("textarea")).toBeNull();
    expect(document.body.textContent).not.toContain("Don't accept this document");
  });
});

describe("upload dialog", () => {
  const dlg = (types: HrDocumentTypeView[]) => createElement(HrDocumentUploadDialog, { open: true, owner: { kind: "user", userId: "me" }, mode: "self", types, onClose: () => undefined, onCloseFocus: () => undefined });
  const setSelect = async (value: string) =>
    act(async () => {
      const sel = document.querySelector("select")!;
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(sel, value);
      sel.dispatchEvent(new Event("change", { bubbles: true }));
    });
  const setFile = async (file: File) =>
    act(async () => {
      const input = document.querySelector('input[type="file"]') as HTMLInputElement;
      Object.defineProperty(input, "files", { value: [file], configurable: true });
      input.dispatchEvent(new Event("change", { bubbles: true }));
    });
  const submit = async () => act(async () => {
    document.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  });

  it("requires the masked-copy checkbox, then sends only typeId, maskedCopyConfirmed and the file", async () => {
    post.mockResolvedValue({ data: ddoc() });
    const aadhaar = dtype({ id: "t9", name: "Aadhaar card", maskedCopyOnly: true, uploadNotice: "Upload a masked copy only." });
    mount(dlg([aadhaar]));
    await flush();
    await setSelect("t9");
    expect(document.body.textContent).toContain("Upload a masked copy only.");
    expect(document.querySelector('input[type="file"]')!.getAttribute("accept")).toBe(HR_DOCUMENT_ACCEPT);
    await setFile(new File(["x"], "my-private-name.pdf", { type: "application/pdf" }));
    await submit();
    expect(post).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain("Confirm this is a masked copy");
    await act(async () => {
    document.querySelector<HTMLElement>('button[role="checkbox"]')!.click();
  });
    await submit();
    await flush();
    expect(post).toHaveBeenCalledTimes(1);
    const form = post.mock.calls[0][1] as FormData;
    expect([...form.keys()].sort()).toEqual(["file", "maskedCopyConfirmed", "typeId"]);
    expect(form.get("typeId")).toBe("t9");
    expect(form.get("maskedCopyConfirmed")).toBe("true");
    expect(JSON.stringify([...form.entries()].filter(([k]) => k !== "file"))).not.toContain("my-private-name");
    expect((form.get("file") as File).name).toBe("upload.pdf");
  });

  it("asks which one it is only for a type that takes several, and sends the label", async () => {
    post.mockResolvedValue({ data: ddoc() });
    mount(dlg([dtype(), dtype({ id: "t4", name: "Degree certificate", allowSeveral: true })]));
    await flush();
    await setSelect("t1");
    expect(document.body.textContent).not.toContain("Which one is it?");
    await setSelect("t4");
    await setFile(new File(["x"], "a.pdf", { type: "application/pdf" }));
    await submit();
    expect(post).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain("Say which one it is");
    await act(async () => {
      const input = document.querySelector<HTMLInputElement>('input[id$="-label"]')!;
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, " B.Tech ");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await submit();
    await flush();
    expect((post.mock.calls[0][1] as FormData).get("label")).toBe("B.Tech");
  });

  it("sends a neutral file name that keeps only the lower-cased extension", async () => {
    post.mockResolvedValue({ data: ddoc() });
    await hrDocumentsApi.upload("me", new File(["x"], "PAN_ABCDE1234F.PDF"), { typeId: "t1" });
    const sent = (post.mock.calls[0][1] as FormData).get("file") as File;
    expect(sent.name).toBe("upload.pdf");
    expect(sent.name).not.toContain("PAN");
    expect(sent.name).not.toContain("ABCDE1234F");
    await hrDocumentsApi.upload("me", new File(["x"], "noext"), { typeId: "t1" });
    expect(((post.mock.calls[1][1] as FormData).get("file") as File).name).toBe("upload");
  });

  it("a double Enter sends the upload once", async () => {
    let release = (_v: unknown): void => undefined;
    post.mockImplementation(() => new Promise((r) => { release = r; }));
    mount(dlg([dtype()]));
    await flush();
    await setSelect("t1");
    await setFile(new File(["x"], "a.pdf"));
    await act(async () => {
      const f = document.querySelector("form")!;
      f.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      f.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    expect(post).toHaveBeenCalledTimes(1);
    await act(async () => release({ data: ddoc() }));
    await flush();
  });

  it("shows the expiry field only for hasExpiry types and maps a server code to fixed text", async () => {
    post.mockRejectedValue({ response: { status: 409, data: { code: "HR_DOCUMENT_DUPLICATE", message: "RAW" } } });
    mount(dlg([dtype({ id: "t1", hasExpiry: true }), dtype({ id: "t2", name: "Other" })]));
    await flush();
    await setSelect("t2");
    expect(document.querySelector('input[type="date"]')).toBeNull();
    await setSelect("t1");
    expect(document.querySelector('input[type="date"]')).toBeTruthy();
    await act(async () => {
      const d = document.querySelector('input[type="date"]') as HTMLInputElement;
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(d, "2030-01-01");
      d.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await setFile(new File(["x"], "a.pdf"));
    await submit();
    await flush();
    expect(document.body.textContent).toContain("This file is already on file for this person.");
    expect(document.body.textContent).not.toContain("RAW");
  });
});

describe("reason dialog", () => {
  it("shows the help text, enforces 3 to 500 characters, and explains purge", async () => {
    mount(createElement(HrDocumentReasonDialog, { mode: "purge", doc: { id: "d1", type: ddoc().type }, onClose: () => undefined, onCloseFocus: () => undefined }));
    await flush();
    expect(document.body.textContent).toContain("Don't type ID numbers here; everyone in HR can read this.");
    expect(document.body.textContent).toContain("second HR approver");
    expect(document.body.textContent).toContain("Deleted for good");
    await act(async () => {
    document.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  });
    expect(post).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain("Give a reason of 3 to 500 characters.");
  });

  it("a double Enter sends the reason once", async () => {
    let release = (_v: unknown): void => undefined;
    post.mockImplementation(() => new Promise((r) => { release = r; }));
    mount(createElement(HrDocumentReasonDialog, { mode: "reject", doc: { id: "d1", type: ddoc().type }, onClose: () => undefined, onCloseFocus: () => undefined }));
    await flush();
    await act(async () => {
      const ta = document.querySelector("textarea")!;
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(ta, "Blurry scan");
      ta.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      const f = document.querySelector("form")!;
      f.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      f.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    expect(post).toHaveBeenCalledTimes(1);
    await act(async () => release({ data: ddoc() }));
    await flush();
  });
});

describe("sizes and expiry dates (3b review nits)", () => {
  it("formatDocumentSize picks B / KB / MB / GB with at most one decimal and no trailing .0", () => {
    expect(formatDocumentSize(0)).toBe("0 B");
    expect(formatDocumentSize(1023)).toBe("1023 B");
    expect(formatDocumentSize(1024)).toBe("1 KB");
    expect(formatDocumentSize(1536)).toBe("1.5 KB");
    expect(formatDocumentSize(820 * 1024)).toBe("820 KB");
    expect(formatDocumentSize(MB)).toBe("1 MB");
    expect(formatDocumentSize(12.34 * MB)).toBe("12.3 MB");
    expect(formatDocumentSize(1023.99 * MB)).toBe("1 GB");
    expect(formatDocumentSize(20480 * MB)).toBe("20 GB");
    expect(formatDocumentSize(2.25 * 1024 * MB)).toBe("2.3 GB");
  });

  it("an expiry date (a calendar day) is formatted in UTC, so it never shows a day early west of UTC; the document views use it", () => {
    expect(hrExpiryDay("2026-12-01")).toBe("1 Dec 2026");
    expect(hrExpiryDay("2026-12-01T00:00:00.000Z")).toBe("1 Dec 2026");
    for (const file of ["components/people/HrDocumentCard.tsx", "components/people/HrDocumentExpiring.tsx"]) {
      const text = src(file);
      expect(text, file).toMatch(/hrExpiryDay\(\w+\.expiresOn\)/);
      expect(text, file).not.toMatch(/(?<!hrExpiryDay)\(\w+\.expiresOn\)\}/);
    }
    expect(src("lib/hr-documents.ts")).toMatch(/timeZone: "UTC"/);
  });
});

describe("Round 3: the document viewer", () => {
  const FULL = { download: true, verify: false, reject: false, delete: false, requestPurge: false, newVersion: true, history: false, restoreVersion: false, undelete: false };

  it("source rule: the viewer's blob never goes into a query cache and its object URL is revoked", () => {
    const text = src("components/people/HrDocumentPreview.tsx");
    expect(text).toMatch(/revokeObjectURL/);
    expect(text).not.toMatch(/queryFn: *\(\) => *hrDocumentsApi\.fetchBlob/);
    expect(text).not.toMatch(/window\.open|location\.href/);
    // Re-typed to one of the stored types before it reaches the iframe.
    expect(text).toMatch(/hrDocumentMimes/);
  });

  it("View opens the panel with the PDF inline; the owner sees Download and New version, never Delete or the history", async () => {
    const created: Blob[] = [];
    vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: (b: Blob) => (created.push(b), "blob:test-1"), revokeObjectURL: vi.fn() }));
    route([ddoc({ version: 2, isCurrent: true, sizeBytes: 556 * 1024, originalSizeBytes: Math.round(3.4 * MB), can: FULL } as Partial<HrDocumentView>)]);
    const orig = get.getMockImplementation()!;
    get.mockImplementation(async (url: string, ...rest: unknown[]) => (url.endsWith("/download") ? { data: new Blob(["%PDF-1.4"]) } : orig(url, ...rest)));
    mount(tab());
    await flush();
    await click("View Passport");
    await flush();
    expect(get.mock.calls.some((c) => String(c[0]).endsWith("/hr/documents/d1/download"))).toBe(true);
    expect(created[0]?.type).toBe("application/pdf");
    const frame = document.querySelector("iframe");
    expect(frame?.getAttribute("src")).toBe("blob:test-1#navpanes=0&view=FitH");
    const text = document.body.textContent ?? "";
    expect(text).toContain("Compressed 3.4 MB → 556 KB");
    expect(text).toContain("New version");
    expect(text).not.toContain("Version history");
    expect(get.mock.calls.some((c) => String(c[0]).endsWith("/versions"))).toBe(false);
    expect([...document.querySelectorAll("button")].some((b) => b.textContent?.trim() === "Delete")).toBe(false);
  });

  it("HR with history sees the versions with View and Restore on an older one", async () => {
    vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: () => "blob:test-2", revokeObjectURL: vi.fn() }));
    const hrCan = { ...FULL, delete: true, history: true, restoreVersion: true };
    route([ddoc({ id: "d2", version: 2, isCurrent: true, originalSizeBytes: null, can: hrCan } as Partial<HrDocumentView>)]);
    const orig = get.getMockImplementation()!;
    get.mockImplementation(async (url: string, ...rest: unknown[]) => {
      if (url.endsWith("/download")) return { data: new Blob(["%PDF-1.4"]) };
      if (url.endsWith("/versions"))
        return {
          data: [
            { id: "d2", version: 2, isCurrent: true, status: "PENDING", mime: "application/pdf", sizeBytes: 10, originalSizeBytes: null, uploadedAt: "2026-12-02T00:00:00Z", uploadedBy: { id: "u1", name: "Asha Test" }, decidedAt: null, decidedBy: null, rejectReason: null, deleted: false, purged: false },
            { id: "d1", version: 1, isCurrent: false, status: "REJECTED", mime: "application/pdf", sizeBytes: 10, originalSizeBytes: null, uploadedAt: "2026-12-01T00:00:00Z", uploadedBy: { id: "u1", name: "Asha Test" }, decidedAt: "2026-12-01T10:00:00Z", decidedBy: { id: "h1", name: "Hal Test" }, rejectReason: "Blurry", deleted: false, purged: false }
          ]
        };
      return orig(url, ...rest);
    });
    mount(tab("hr", "u2"));
    await flush();
    await click("View Passport");
    await flush();
    const text = document.body.textContent ?? "";
    expect(text).toContain("Version history");
    expect(text).toContain("Why: Blurry");
    expect(button("View version 1")).toBeTruthy();
    expect(button("Restore version 1")).toBeTruthy();
    expect(button("Restore version 2")).toBeUndefined();
    post.mockResolvedValue({ data: {} });
    await click("Restore version 1");
    await flush();
    await click("Make current");
    await flush();
    expect(post.mock.calls[0][0]).toBe("/hr/documents/d1/restore-version");
  });
});

describe("the owner's requests (HR decides)", () => {
  const NONE = { download: false, verify: false, reject: false, delete: false, requestPurge: false, newVersion: false, requestReplace: false, requestRemoval: false, history: false, restoreVersion: false, undelete: false };
  const asking = { ...NONE, requestReplace: true, requestRemoval: true };
  const pan = dtype({ id: "t1", name: "Passport", hasExpiry: true, maskedCopyOnly: true });
  const waiting = { id: "r9", action: "REPLACE" as const, requestedAt: "2026-12-20T10:00:00Z", proposedDocumentId: "p1", canCancel: true };

  async function type(selector: string, value: string) {
    await act(async () => {
      const el = document.querySelector<HTMLInputElement | HTMLTextAreaElement>(selector)!;
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), "value")!.set!.call(el, value);
      el.dispatchEvent(new Event("input", { bubbles: true }));
    });
  }
  async function send() {
    await act(async () => {
      document.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    await flush();
  }
  const names = () => [...document.querySelectorAll("li button")].map((b) => b.getAttribute("aria-label"));

  it.each([
    ["download", ["View Passport", "More actions for Passport"]],
    ["verify", ["Verify Passport"]],
    ["reject", ["More actions for Passport"]],
    ["newVersion", ["More actions for Passport"]],
    ["requestReplace", ["Ask to replace Passport"]],
    ["requestRemoval", ["More actions for Passport"]],
    ["requestPurge", ["More actions for Passport"]],
    ["delete", ["More actions for Passport"]],
    ["undelete", ["More actions for Passport"]]
  ] as const)("can.%s alone shows only its own button", async (flag, expected) => {
    route([ddoc({ can: { ...NONE, [flag]: true } })]);
    mount(tab());
    await flush();
    expect(names()).toEqual(expected);
    if (expected.at(-1) === "More actions for Passport") expect(await menuNames("Passport")).toHaveLength(1);
  });

  it("no flags means no buttons, and a locked row keeps none", async () => {
    route([ddoc({ can: NONE }), ddoc({ id: "l", locked: true, can: asking, changeRequest: waiting })]);
    mount(tab());
    await flush();
    expect(names()).toEqual([]);
  });

  it("switched off hides the requests", async () => {
    route([ddoc({ can: asking })], false);
    mount(tab());
    await flush();
    expect(names()).toEqual([]);
  });

  it("a rejected document shows HR's reason and Upload a new copy", async () => {
    route([ddoc({ status: "REJECTED", rejectReason: "Blurry scan", can: { ...NONE, newVersion: true } })]);
    mount(tab());
    await flush();
    expect(document.body.textContent).toContain("Why: Blurry scan");
    expect(names()).toEqual(["Upload a new copy of Passport"]);
  });

  it("asking to replace sends the file, the reason, the expiry and the masked-copy confirmation", async () => {
    post.mockResolvedValue({ data: {} });
    route([ddoc({ can: asking })], true, [pan]);
    mount(tab());
    await flush();
    await click("Ask to replace Passport");
    await flush();
    expect(document.body.textContent).toContain("HR decides. Your current document stays on file until they do.");
    await send();
    expect(document.body.textContent).toContain("Choose a file to upload.");
    await act(async () => {
      const input = document.querySelector('input[type="file"]') as HTMLInputElement;
      Object.defineProperty(input, "files", { value: [new File(["x"], "PAN_SECRET.pdf")], configurable: true });
      input.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await type('input[type="date"]', "2030-01-01");
    await act(async () => {
      document.querySelector<HTMLElement>('button[role="checkbox"]')!.click();
    });
    await send();
    expect(document.body.textContent).toContain("Give a reason of 3 to 500 characters.");
    expect(post).not.toHaveBeenCalled();
    await type("textarea", "  Renewed  ");
    await send();
    expect(post.mock.calls[0][0]).toBe("/hr/documents/d1/change-requests/replace");
    const form = post.mock.calls[0][1] as FormData;
    expect([...form.keys()].sort()).toEqual(["expiresOn", "file", "maskedCopyConfirmed", "reason"]);
    expect([form.get("reason"), form.get("expiresOn"), form.get("maskedCopyConfirmed")]).toEqual(["Renewed", "2030-01-01", "true"]);
    expect((form.get("file") as File).name).toBe("upload.pdf");
  });

  it("asking to remove sends only the reason", async () => {
    post.mockResolvedValue({ data: {} });
    route([ddoc({ can: asking })]);
    mount(tab());
    await flush();
    await choose("Passport", "Ask to remove Passport");
    await flush();
    await type("textarea", "Added by mistake");
    await send();
    expect(post).toHaveBeenCalledWith("/hr/documents/d1/change-requests/remove", { reason: "Added by mistake" });
  });

  it("a refused request shows a plain message, never the server's", async () => {
    post.mockRejectedValue({ response: { status: 409, data: { code: "HR_REQUEST_PENDING", message: "RAW" } } });
    route([ddoc({ can: asking })]);
    mount(tab());
    await flush();
    await choose("Passport", "Ask to remove Passport");
    await flush();
    await type("textarea", "Added by mistake");
    await send();
    expect(document.body.textContent).toContain("A change to this document is already waiting for HR.");
    expect(document.body.textContent).not.toContain("RAW");
  });

  it("an open request says what was asked and when, and Cancel request cancels it after a confirm", async () => {
    post.mockResolvedValue({ data: {} });
    route([ddoc({ can: NONE, changeRequest: waiting })]);
    mount(tab());
    await flush();
    expect(document.body.textContent).toContain("You asked HR to replace this document with a new copy on 20 Dec 2026.");
    await click("Cancel request for Passport");
    await flush();
    expect(post).not.toHaveBeenCalled();
    // The card's own button reads "Cancel request" too: click the one in the confirm.
    await act(async () => {
      [...document.querySelectorAll<HTMLElement>('[role="dialog"] button')].find((b) => b.textContent === "Cancel request")!.click();
    });
    await flush();
    expect(post).toHaveBeenCalledWith("/hr/approvals/r9/cancel", {});
  });

  it("no Cancel when the request is not this viewer's", async () => {
    route([ddoc({ can: NONE, changeRequest: { ...waiting, action: "REMOVE", canCancel: false } })]);
    mount(tab("hr", "u2"));
    await flush();
    expect(document.body.textContent).toContain("They asked HR to remove this document");
    expect(names()).toEqual([]);
  });

  it("the viewer offers the same requests", async () => {
    vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: () => "blob:v", revokeObjectURL: vi.fn() }));
    route([ddoc({ can: { ...asking, download: true } })]);
    mount(tab());
    await flush();
    await click("View Passport");
    await flush();
    const labels = [...document.querySelectorAll('[role="dialog"] button')].map((b) => b.textContent?.trim());
    expect(labels).toEqual(expect.arrayContaining(["Download", "Ask to replace", "Ask to remove"]));
    expect(labels).not.toContain("Delete");
  });
});

describe("summary, categories, not uploaded yet", () => {
  const types = [dtype(), dtype({ id: "t3", name: "PAN card" }), dtype({ id: "t4", name: "Degree certificate", category: "EDUCATION", allowSeveral: true })];

  it("groups by category, counts statuses and offers Upload with the type chosen", async () => {
    route([ddoc({ status: "VERIFIED" })], true, types);
    mount(tab());
    await flush();
    expect(document.body.textContent).toContain("1 document · 1 verified · 2 not uploaded yet");
    expect([...document.querySelectorAll("h3")].map((h) => h.textContent)).toEqual(["Identity", "Not uploaded yet"]);
    expect(button("Upload Passport")).toBeUndefined();
    await click("Upload PAN card");
    await flush();
    expect(document.querySelector("select")!.value).toBe("t3");
  });

  it("two of a one-per-person type get a notice and nothing else changes", async () => {
    route([ddoc(), ddoc({ id: "d2" })], true, types);
    mount(tab());
    await flush();
    expect(document.body.textContent).toContain('There are 2 documents of the type "Passport", which allows one per person. Nothing has been deleted.');
    expect(del).not.toHaveBeenCalled();
    expect(post).not.toHaveBeenCalled();
  });

  it.each([
    ["HR_DOCUMENT_TYPE_ON_FILE", "select", "already on file"],
    ["HR_DOCUMENT_LABEL_TAKEN", 'input[id$="-label"]', "already has this label"]
  ])("shows %s beside its field", async (code, field, words) => {
    post.mockRejectedValue({ response: { status: 409, data: { code, message: "RAW" } } });
    mount(createElement(HrDocumentUploadDialog, { open: true, owner: { kind: "user", userId: "me" }, mode: "self", types, initialTypeId: "t4", onClose: () => undefined, onCloseFocus: () => undefined }));
    await flush();
    await act(async () => {
      const label = document.querySelector<HTMLInputElement>('input[id$="-label"]')!;
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(label, "B.Tech");
      label.dispatchEvent(new Event("input", { bubbles: true }));
      const input = document.querySelector('input[type="file"]') as HTMLInputElement;
      Object.defineProperty(input, "files", { value: [new File(["x"], "a.pdf")], configurable: true });
      input.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await act(async () => {
      document.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    await flush();
    const el = document.querySelector(field)!;
    expect(el.getAttribute("aria-invalid")).toBe("true");
    const described = el.getAttribute("aria-describedby")!.split(" ")[0];
    expect(document.getElementById(described)!.textContent).toContain(words);
    expect(document.body.textContent).not.toContain("RAW");
  });
});

describe("labels and cancelling from the requests card", () => {
  it("documents with different labels do not replace each other", async () => {
    route([ddoc({ id: "a", label: "B.Tech", expiresOn: "2027-01-01" }), ddoc({ id: "b", label: "M.Tech", expiresOn: "2030-01-01" })]);
    mount(tab());
    await flush();
    expect(document.body.textContent).not.toContain("Replaced by a newer copy");
  });

  it("cancelling in HrSubjectChanges refreshes the documents list", async () => {
    get.mockResolvedValue({ data: [{ id: "r9", fieldLabel: "HR document", status: "PENDING", beforeMasked: "Document on file", afterMasked: "Removed", createdAt: "2026-12-20T10:00:00Z", decidedAt: null, canCancel: true, madeByMe: true, decisionNote: null }] });
    post.mockResolvedValue({ data: {} });
    const qc = mount(createElement(HrSubjectChanges, { userId: "me" }));
    const spy = vi.spyOn(qc, "invalidateQueries");
    await flush();
    expect(document.body.textContent).toContain("Asked for it to be removed");
    await click("Cancel");
    await flush();
    await click("Cancel request");
    await flush();
    expect(spy).toHaveBeenCalledWith({ queryKey: ["hr", "documents"] });
  });
});

describe("fix round: card, dialogs, viewer", () => {
  const NONE = { download: false, verify: false, reject: false, delete: false, requestPurge: false, newVersion: false, requestReplace: false, requestRemoval: false, history: false, restoreVersion: false, undelete: false };
  const owner = { ...NONE, download: true, requestReplace: true, requestRemoval: true };
  const asked = { id: "r9", action: "REPLACE" as const, requestedAt: "2026-12-20T10:00:00Z", proposedDocumentId: "p1", canCancel: true };
  const row = () => [...document.querySelectorAll("li button")].map((b) => b.getAttribute("aria-label"));
  const inDialog = (text: string) => [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find((b) => b.textContent?.trim() === text);
  const press = async (el: HTMLElement) => act(async () => {
    el.focus();
    el.click();
  });
  const fakeUrls = () => {
    const revoke = vi.fn();
    vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: () => "blob:f", revokeObjectURL: revoke }));
    return revoke;
  };

  it.each([
    ["a waiting request", { can: owner, changeRequest: asked }, "Cancel request for Passport"],
    ["a rejected document", { status: "REJECTED" as const, can: { ...owner, newVersion: true } }, "Upload a new copy of Passport"],
    ["one to check", { can: { ...owner, verify: true } }, "Verify Passport"],
    ["the owner's own", { can: owner }, "Ask to replace Passport"]
  ])("shows View, one main action and the menu for %s", async (_name, over, main) => {
    route([ddoc(over)]);
    mount(tab());
    await flush();
    expect(row()).toEqual(["View Passport", main, "More actions for Passport"]);
  });

  it("puts every other allowed action in the menu", async () => {
    route([ddoc({ can: owner })]);
    mount(tab());
    await flush();
    expect(await menuNames("Passport")).toEqual(["Download Passport", "Ask to remove Passport"]);
  });

  it("the request dialog's X does nothing while the request is being sent", async () => {
    route([ddoc({ can: owner })]);
    post.mockReturnValue(new Promise(() => {}));
    mount(tab());
    await flush();
    await choose("Passport", "Ask to remove Passport");
    await flush();
    await act(async () => {
      const el = document.querySelector("textarea")!;
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(el, "Added by mistake");
      el.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      document.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    await press(inDialog("Close")!);
    await flush();
    expect(document.querySelector("textarea")).not.toBeNull();
  });

  it("a request on a document that moved on says so and refreshes the list", async () => {
    route([ddoc({ can: owner })]);
    post.mockRejectedValue({ response: { status: 409, data: { code: "HR_DOCUMENT_DECIDED", message: "RAW" } } });
    mount(tab());
    await flush();
    await choose("Passport", "Ask to remove Passport");
    await flush();
    await act(async () => {
      const el = document.querySelector("textarea")!;
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(el, "Added by mistake");
      el.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const lists = () => get.mock.calls.filter((c) => c[0] === "/hr/profile/me/documents").length;
    const before = lists();
    await act(async () => {
      document.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    await flush();
    expect(document.body.textContent).toContain("This document has changed since you opened it. Check it and ask again.");
    expect(lists()).toBeGreaterThan(before);
  });

  it("closing the viewer revokes the file's address and puts focus back on View", async () => {
    const revoke = fakeUrls();
    route([ddoc({ can: owner })]);
    mount(tab());
    await flush();
    await press(button("View Passport")!);
    await flush();
    expect(revoke).not.toHaveBeenCalled();
    await press(inDialog("Close")!);
    await flush();
    expect(revoke).toHaveBeenCalledWith("blob:f");
    expect(document.activeElement).toBe(button("View Passport"));
  });

  it("cancelling New version keeps the viewer open; a successful upload closes it", async () => {
    fakeUrls();
    route([ddoc({ can: { ...NONE, download: true, newVersion: true } })]);
    post.mockResolvedValue({ data: ddoc() });
    mount(tab());
    await flush();
    await press(button("View Passport")!);
    await flush();
    await press(inDialog("New version")!);
    await flush();
    await press(inDialog("Cancel")!);
    await flush();
    expect(document.querySelector("iframe")).not.toBeNull();
    await press(inDialog("New version")!);
    await flush();
    await act(async () => {
      const input = document.querySelector('input[type="file"]') as HTMLInputElement;
      Object.defineProperty(input, "files", { value: [new File(["x"], "a.pdf")], configurable: true });
      input.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await act(async () => {
      document.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    await flush();
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });

  it("an older version keeps only its Download, and says which one is open", async () => {
    fakeUrls();
    route([ddoc({ version: 2, can: { ...owner, history: true, delete: true } })]);
    const orig = get.getMockImplementation()!;
    get.mockImplementation(async (url: string, ...rest: unknown[]) => {
      if (url.endsWith("/versions")) return { data: [{ id: "old1", version: 1, isCurrent: false, status: "VERIFIED", mime: "application/pdf", sizeBytes: 10, originalSizeBytes: null, uploadedAt: "2026-12-01T00:00:00Z", uploadedBy: null, decidedAt: null, decidedBy: null, rejectReason: null, deleted: false, purged: false }] };
      if (url.endsWith("/download")) return { data: new Blob(["%PDF"]), headers: {} };
      return orig(url, ...rest);
    });
    mount(tab("hr", "u2"));
    await flush();
    await press(button("View Passport")!);
    await flush();
    await press(button("View version 1")!);
    await flush();
    expect(document.body.textContent).toContain("Version 1 is open");
    expect(inDialog("Delete")).toBeUndefined();
    expect(inDialog("Ask to replace")).toBeUndefined();
    await press(inDialog("Download")!);
    await flush();
    expect(get.mock.calls.filter((c) => c[0] === "/hr/documents/old1/download")).toHaveLength(2);
    await press(inDialog("Back to current")!);
    expect(inDialog("Delete")).toBeDefined();
  });

  it("HR's view lists only what the person can upload under Not uploaded yet", async () => {
    route([ddoc()], true, [dtype(), dtype({ id: "t3", name: "PAN card" }), dtype({ id: "t8", name: "Accepted offer letter", employeeCanUpload: false })]);
    mount(tab("hr", "u2"));
    await flush();
    expect(button("Upload PAN card")).toBeDefined();
    expect(button("Upload Accepted offer letter")).toBeUndefined();
    expect(document.body.textContent).toContain("1 not uploaded yet");
    await click("Upload a document");
    await flush();
    expect(document.body.textContent).toContain("Accepted offer letter");
  });

  it("types that fail to load show Try again, and uploading and replacing wait for them", async () => {
    route([ddoc({ can: owner })]);
    const orig = get.getMockImplementation()!;
    get.mockImplementation(async (url: string, ...rest: unknown[]) => {
      if (url === "/hr/documents/types") throw { response: { status: 500 } };
      return orig(url, ...rest);
    });
    mount(tab());
    await flush();
    expect(document.body.textContent).toContain("Could not load the document types");
    expect(button("Try again")).toBeDefined();
    expect((button("Upload a document") as HTMLButtonElement).disabled).toBe(true);
    expect((button("Ask to replace Passport") as HTMLButtonElement).disabled).toBe(true);
  });

  it("one helper invalidates every view a document change can make stale", async () => {
    const invalidateQueries = vi.fn(async () => undefined);
    await documentsChanged({ invalidateQueries } as never);
    expect(invalidateQueries.mock.calls.map((c) => (c as unknown as [{ queryKey: string[] }])[0].queryKey[1])).toEqual(["documents", "document-storage", "documents-expiring", "approvals", "profile", "pre-joiners", "checklists", "checklist-tasks"]);
  });

  it("shows the server's own words for the shared write allowance", () => {
    const refused = { response: { status: 429, data: { code: "HR_CHECKLIST_RATE_LIMITED", message: "Too many document requests in a minute." } } };
    expect(documentErrorMessage(refused, "fallback")).toBe("Too many document requests in a minute.");
  });
});
