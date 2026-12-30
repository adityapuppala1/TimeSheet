/** The shared file uploader, the progress it shows, and the document viewer. */
import axios, { type AxiosAdapter } from "axios";
import { act, createElement, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { documentKind, DocumentViewer } from "../../src/components/ui/document-viewer";
import { FileDropzone } from "../../src/components/ui/file-dropzone";
import { onlyReads, shareOut, trackUploads } from "../../src/lib/upload-progress";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let host: HTMLElement;
beforeEach(() => {
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  URL.createObjectURL = vi.fn(() => "blob:shown");
  URL.revokeObjectURL = vi.fn();
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

type Props = Partial<Parameters<typeof FileDropzone>[0]>;
let held: File[] = [];
function Harness(props: Props) {
  const [files, setFiles] = useState<File[]>([]);
  held = files;
  return createElement(FileDropzone, { ...props, files, onChange: setFiles });
}
const mount = (props: Props = {}) => act(() => root.render(createElement(Harness, props)));
const input = () => document.querySelector<HTMLInputElement>('input[type="file"]')!;
const choose = async (...files: File[]) => {
  Object.defineProperty(input(), "files", { configurable: true, value: files });
  await act(async () => { input().dispatchEvent(new Event("change", { bubbles: true })); });
};
const text = () => document.body.textContent ?? "";
const pdf = (name = "cv.pdf", body = "%PDF-1.4") => new File([body], name, { type: "application/pdf" });
const bar = () => document.querySelector('[role="progressbar"]');

describe("choosing files", () => {
  it("refuses the wrong type, a file too large and one too many, and says why", async () => {
    mount({ maxFiles: 2, maxSizeMb: 1, accept: { "application/pdf": [".pdf"] } });
    await choose(new File(["x"], "run.exe"), pdf("big.pdf", "x".repeat(1024 * 1024 + 1)), pdf("a.pdf"), pdf("b.pdf"), pdf("c.pdf"));
    expect(held.map((f) => f.name)).toEqual(["a.pdf", "b.pdf"]);
    expect(text()).toContain("run.exe: this type of file cannot be used here");
    expect(text()).toContain("big.pdf: larger than 1 MB");
    expect(text()).toContain("c.pdf: only 2 files can be added");
  });

  it("replaces the only file, and removes it", async () => {
    mount({ maxFiles: 1 });
    await choose(pdf("old.pdf"));
    await choose(pdf("new.pdf"));
    expect(held.map((f) => f.name)).toEqual(["new.pdf"]);
    act(() => document.querySelector<HTMLButtonElement>('[aria-label="Remove new.pdf"]')!.click());
    expect(held).toEqual([]);
  });

  it("takes a dropped file, but not while disabled", async () => {
    const drop = async () => {
      const event = new Event("drop", { bubbles: true, cancelable: true });
      Object.defineProperty(event, "dataTransfer", { value: { files: [pdf()] } });
      await act(async () => { input().closest("label")!.dispatchEvent(event); });
      expect(event.defaultPrevented).toBe(true);
    };
    mount({ disabled: true });
    await drop();
    expect(held).toEqual([]);
    mount({ disabled: false });
    await drop();
    expect(held).toHaveLength(1);
  });
});

describe("progress", () => {
  /** A server that answers only when told to. */
  const server = () => {
    let settle!: { ok: () => void; fail: () => void };
    let sent!: (loaded: number, total: number) => void;
    const adapter: AxiosAdapter = (config) =>
      new Promise((resolve, reject) => {
        sent = (loaded, total) => config.onUploadProgress?.({ loaded, total, bytes: 0, lengthComputable: true });
        settle = {
          ok: () => resolve({ data: {}, status: 200, statusText: "OK", headers: {}, config }),
          fail: () => reject(Object.assign(new Error("no"), { config }))
        };
      });
    return { client: trackUploads(axios.create({ adapter })), sent: (l: number, t: number) => act(() => sent(l, t)), ok: () => act(async () => settle.ok()), fail: () => act(async () => settle.fail()) };
  };
  // Renamed on the way, as the HR document upload does.
  const formOf = (file: File) => {
    const form = new FormData();
    form.append("file", file, "upload.pdf");
    return form;
  };

  it("follows a renamed file from sending to saved, and does not call it saved before the server answers", async () => {
    mount({ maxFiles: 1 });
    await choose(pdf());
    expect(bar()).toBeNull();
    const s = server();
    let request!: Promise<unknown>;
    await act(async () => { request = s.client.post("/x", formOf(held[0])); });
    s.sent(50, 100);
    expect(text()).toContain("Uploading 50%");
    expect(bar()!.getAttribute("aria-valuenow")).toBe("50");
    s.sent(100, 100);
    expect(text()).toContain("Processing...");
    expect(text()).not.toContain("Uploaded");
    await s.ok();
    await request;
    expect(text()).toContain("Uploaded");
  });

  it("shows a failure and offers another try", async () => {
    const onRetry = vi.fn();
    mount({ maxFiles: 1, onRetry });
    await choose(pdf("lost.pdf", "%PDF-lost"));
    const s = server();
    let request!: Promise<unknown>;
    await act(async () => { request = s.client.post("/x", formOf(held[0])).catch(() => "refused"); });
    await s.fail();
    expect(await request).toBe("refused");
    expect(text()).toContain("Upload failed");
    act(() => [...document.querySelectorAll("button")].find((b) => b.textContent === "Try again")!.click());
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it("goes back to ready after a request that only read the file", async () => {
    mount({ maxFiles: 1 });
    await choose(pdf("read.pdf", "%PDF-read-only"));
    const s = server();
    let request!: Promise<unknown>;
    await act(async () => { request = s.client.post("/x", onlyReads(formOf(held[0]))); });
    await s.ok();
    await request;
    expect(text()).toContain("Ready");
    expect(text()).not.toContain("Uploaded");
  });

  it("shares one request's progress out over its files in order", () => {
    expect(shareOut([100, 100], 110, 220)).toEqual([100, 0]);
    expect(shareOut([100, 300], 200, 400)).toEqual([100, 33]);
    expect(shareOut([0, 10], 0, 10)).toEqual([100, 0]);
  });
});

describe("the viewer", () => {
  const view = async (name: string, load: () => Promise<Blob>, href?: string) => {
    const doc = { name, load, href };
    await act(async () => { root.render(createElement(DocumentViewer, { document: doc, onClose: () => undefined })); });
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
  };

  it("shows a chosen PDF", async () => {
    mount({ maxFiles: 1 });
    await choose(pdf());
    await act(async () => { document.querySelector<HTMLButtonElement>('[aria-label="View cv.pdf"]')!.click(); });
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
    expect(document.querySelector("iframe")!.getAttribute("src")).toBe("blob:shown#navpanes=0&view=FitH");
  });

  it("never renders HTML or SVG, and types a PDF as a PDF whatever the server said", async () => {
    expect(["page.html", "x.svg", "x.xhtml", "constructor", "a.toString"].map(documentKind)).toEqual(Array(5).fill("none"));
    await view("fake.pdf", async () => new Blob(["<script>"], { type: "text/html" }));
    expect((vi.mocked(URL.createObjectURL).mock.calls[0][0] as Blob).type).toBe("application/pdf");
  });

  it("shows a CSV as a table and offers a Word file as a download", async () => {
    await view("people.csv", async () => new Blob(["name,city\nAsha,Pune"]));
    expect([...document.querySelectorAll("th, td")].map((c) => c.textContent)).toEqual(["name", "city", "Asha", "Pune"]);
    await view("cv.docx", async () => new Blob(["x"]));
    expect(text()).toContain("This type of file cannot be shown here.");
    expect(text()).toContain("Download");
  });

  it("says when the file cannot be opened and still gives the link", async () => {
    await view("a.pdf", () => Promise.reject(new Error("offline")), "/uploads/a.pdf");
    expect(document.querySelector('[role="alert"]')!.textContent).toContain("Could not open the file.");
    expect(document.querySelector('a[href="/uploads/a.pdf"]')).not.toBeNull();
  });
});
