/** HR documents queue: per-row busy tracking, the 503/429 download and upload messages. */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HrDocumentQueueItem } from "@timesheet/shared";
import { HrDocumentQueue } from "../../src/components/people/HrDocumentQueue";
import { documentErrorMessage, downloadErrorMessage } from "../../src/lib/hr-documents";

const get = vi.fn();
const toastError = vi.fn();
vi.mock("../../src/services/api", () => ({ api: { get: (...a: unknown[]) => get(...a), post: vi.fn(), patch: vi.fn(), delete: vi.fn() }, fileUrl: () => null }));
vi.mock("../../src/lib/download", () => ({ saveBlob: vi.fn(), exportStamp: () => "2026-12-14" }));
vi.mock("../../src/components/ui/toaster", () => ({ toast: { error: (...a: unknown[]) => toastError(...a), success: vi.fn() }, Toaster: () => null }));

const BUSY = "The document store is busy. Try again in a few seconds.";
const item = (id: string): HrDocumentQueueItem => ({
  id, userId: "u1", subject: { id: "u1", name: "Asha Test" },
  type: { id: "t1", name: "Passport", category: "IDENTITY", restricted: false, maskedCopyOnly: false }, status: "PENDING",
  fileName: `${id}.pdf`, mime: "application/pdf", sizeBytes: 1000, expiresOn: null, uploadedAt: "2026-12-01T00:00:00Z",
  uploadedBy: { id: "u1", name: "Asha Test" }, decidedAt: null, decidedBy: null, rejectReason: null, deleted: false, purgePending: false, locked: false,
  can: { download: true, verify: true, reject: true, delete: false, requestPurge: false }
});

let root: Root | undefined;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  get.mockReset();
  toastError.mockReset();
});
afterEach(() => {
  if (root) act(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = "";
});
const flush = async () => {
  for (let i = 0; i < 6; i++) await act(async () => { await new Promise((r) => setTimeout(r, 5)); });
};
const dl = (id: string) => [...document.querySelectorAll<HTMLButtonElement>("button")].filter((b) => /^Download /.test(b.getAttribute("aria-label") ?? ""))[id === "d1" ? 0 : 1];

describe("download error helper", () => {
  it("maps 503 to the busy message and keeps the other mappings", () => {
    expect(downloadErrorMessage({ response: { status: 503 } })).toBe(BUSY);
    expect(downloadErrorMessage({ response: { status: 404 } })).toBe("This document is no longer available.");
    expect(downloadErrorMessage({ response: { status: 403 } })).toBe("This document is restricted. You can't open it.");
    expect(downloadErrorMessage(new Error("x"))).toBe("Could not download. Try again.");
  });
  it("covers both rate-limit cases with one fixed upload message", () => {
    const text = "Too many uploads at once. Wait for your other uploads to finish, then try again in a minute.";
    expect(documentErrorMessage({ response: { status: 429, data: { code: "HR_DOCUMENT_RATE_LIMITED" } } }, "x")).toBe(text);
    expect(documentErrorMessage({ response: { status: 429 } }, "x")).toBe(text);
  });
});

describe("HR documents queue busy state", () => {
  it("keeps row A disabled while row B starts and fails with a 503 toast", async () => {
    let releaseA: (v: unknown) => void = () => {};
    get.mockImplementation((url: string) => {
      if (url === "/hr/status") return Promise.resolve({ data: { entitled: { core: true, documents: true }, enabled: { core: true, documents: true }, documentStorageMb: 0, hasChangeRequests: false } });
      if (url === "/hr/documents/queue") return Promise.resolve({ data: { items: [item("d1"), item("d2")], nextCursor: null } });
      if (url === "/hr/documents/d1/download") return new Promise((r) => { releaseA = r; });
      if (url === "/hr/documents/d2/download") return Promise.reject({ response: { status: 503 } });
      return Promise.resolve({ data: [] });
    });
    const host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    act(() => root!.render(createElement(QueryClientProvider, { client: qc }, createElement(MemoryRouter, null, createElement(HrDocumentQueue)))));
    await flush();

    await act(async () => { dl("d1")!.dispatchEvent(new MouseEvent("click", { bubbles: true })); });
    expect(dl("d1")!.disabled).toBe(true);
    await act(async () => { dl("d2")!.dispatchEvent(new MouseEvent("click", { bubbles: true })); });
    await flush();

    expect(toastError).toHaveBeenCalledWith(BUSY);
    expect(dl("d2")!.disabled).toBe(false);
    expect(dl("d1")!.disabled).toBe(true);
    releaseA({ data: new Blob(["x"]) });
    await flush();
    expect(dl("d1")!.disabled).toBe(false);
  });
});
