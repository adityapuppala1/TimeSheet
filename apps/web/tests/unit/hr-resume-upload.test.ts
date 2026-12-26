// @vitest-environment jsdom
/** Many résumés at once: choosing, sending in the background, checking and adding. Invented people only. */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, createElement, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { RouterProvider, createMemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HrResumeBatchItem, HrResumeBatchView } from "@timesheet/shared";

const batches = { list: vi.fn(), create: vi.fn(), get: vi.fn(), sendResume: vi.fn(), sendZip: vi.fn(), correct: vi.fn(), removeItem: vi.fn(), save: vi.fn(), discard: vi.fn() };
vi.mock("../../src/services/hr-resume-batches-api", () => ({ HR_RESUME_BATCHES_KEY: ["hr", "hiring", "resume-batches"], hrResumeBatchesApi: batches }));
vi.mock("../../src/lib/use-hiring", () => ({ useHiringAccess: () => ({ isLoading: false, data: { hiring: true, recruits: true, seesAll: true, offers: false } }) }));
vi.mock("../../src/lib/use-hrms", () => ({ useHrmsStatus: () => ({ entitled: { core: true } }) }));
vi.mock("../../src/lib/hr-hiring", async (original) => ({ ...(await original<object>()), hiringMenus: () => ({ jobs: true }) }));
vi.mock("../../src/services/hr-hiring-api", async (original) => ({ ...(await original<object>()), hrHiringApi: { options: async () => ({ sources: [{ id: "s1", name: "Campus drive" }] }) }, allHiringJobs: async (status: string) => status === "ON_HOLD" ? [] : [{ id: "j1", code: "JOB-0001", title: "Backend engineer", canAdd: true }, { id: "j2", code: "JOB-0002", title: "Not mine", canAdd: false }] }));

const { HiringResumeUploadPage } = await import("../../src/pages/HiringResumeUpload");
const { HrOpenResumeUploads, HrResumeUploadStart } = await import("../../src/components/hiring/HrResumeUploadStart");
const uploader = await import("../../src/lib/hr-resume-uploader");
const { useAuthStore } = await import("../../src/store/auth");

const person = (over: object = {}) => ({ name: "Asha Sample", email: "asha@example.com", phone: "", currentCompany: "", currentTitle: "", experienceYears: null, noticeDays: null, location: "", ...over });
const row = (position: number, over: Partial<HrResumeBatchItem> = {}): HrResumeBatchItem => ({ id: `i${position}`, position, state: "READY", fileName: `cv-${position}.pdf`, reason: null, details: person({ name: `Person ${position}`, email: `p${position}@example.com` }), read: "TEXT", sameAs: null, alreadyApplied: false, known: false, applicationId: null, ...over });
const batch = (items: HrResumeBatchItem[], over: Partial<HrResumeBatchView> = {}): HrResumeBatchView => ({ id: "b1", job: { id: "j1", title: "Backend engineer" }, files: items.length, createdAt: "2026-12-26T06:00:00.000Z", expiresAt: "2027-01-02T06:00:00.000Z", working: false, ai: false, items, ...over });
const pdf = (name: string, size = 10) => new File([new Uint8Array(size)], name);

let root: Root | undefined;
let n = 0;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal("Request", class { url: string; signal: AbortSignal; method = "GET"; constructor(url: string, init?: { signal?: AbortSignal }) { this.url = url; this.signal = init?.signal as AbortSignal; } });
  for (const mock of Object.values(batches)) mock.mockReset();
  // Somebody else signs in, so the queue of the test before is forgotten.
  useAuthStore.setState({ user: { id: `me${++n}`, name: "Meera Test", role: "RECRUITER", permissions: [] } as never, hydrated: true });
});
afterEach(() => {
  if (root) act(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = "";
  vi.useRealTimers();
});
const flush = async () => {
  for (let i = 0; i < 6; i++) await act(async () => { await new Promise((r) => setTimeout(r, 5)); });
};
async function mount(node: ReactElement, route = "/x", at = "/x") {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const router = createMemoryRouter([{ path: route, element: node }, { path: "*", element: createElement("p", null, "Another page") }], { initialEntries: [at] });
  const host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(createElement(QueryClientProvider, { client: qc }, createElement(RouterProvider, { router }))));
  await flush();
  return router;
}
const page = () => mount(createElement(HiringResumeUploadPage), "/app/hiring/candidates/upload/:batchId", "/app/hiring/candidates/upload/b1");
const text = () => document.body.textContent ?? "";
const named = (label: string) => [...document.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.getAttribute("aria-label") === label || b.textContent?.trim() === label);
const click = async (label: string) => {
  expect(named(label), label).toBeTruthy();
  await act(async () => { named(label)!.dispatchEvent(new MouseEvent("click", { bubbles: true })); });
  await flush();
};

describe("choosing files", () => {
  it("takes PDF and Word files up to the room left and says why the rest is out", () => {
    const picked = uploader.pickResumes([pdf("a.pdf"), pdf("b.docx"), pdf("c.doc"), pdf("d.pdf", 0), pdf("e.pdf")], 2);
    expect(picked.files.map((f) => f.name)).toEqual(["a.pdf", "b.docx"]);
    expect(picked.problems).toEqual([expect.stringContaining("c.doc:"), expect.stringContaining("d.pdf: That file is empty"), "Only the first 2 of 3 files were taken. An upload takes up to 50."]);
  });
  it("takes one zip, never a zip among files, and nothing when full", () => {
    expect(uploader.pickResumes([pdf("all.zip")], 50)).toMatchObject({ zip: true, problems: [] });
    expect(uploader.pickResumes([pdf("all.zip"), pdf("a.pdf")], 50)).toMatchObject({ files: [], problems: ["Choose one zip file, or the files themselves. Not both."] });
    expect(uploader.pickResumes([pdf("a.pdf")], 0).files).toEqual([]);
  });
});

describe("sending", () => {
  it("sends two at a time, waits for a busy server, and keeps what failed for another try", async () => {
    vi.useFakeTimers();
    const finish: Array<() => void> = [];
    batches.sendResume.mockImplementation((_id: string, file: File) => {
      if (file.name === "busy.pdf" && batches.sendResume.mock.calls.filter(([, f]) => (f as File).name === "busy.pdf").length === 1) return Promise.reject({ response: { status: 429, headers: { "retry-after": "3" } } });
      if (file.name === "bad.pdf") return Promise.reject({ response: { status: 409, data: { message: "Full." } } });
      return new Promise<void>((resolve) => finish.push(resolve));
    });
    uploader.sendResumes("b1", [pdf("one.pdf"), pdf("two.pdf"), pdf("busy.pdf"), pdf("bad.pdf")], false);
    expect(batches.sendResume).toHaveBeenCalledTimes(2);
    const leaving = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(leaving);
    expect(leaving.defaultPrevented).toBe(true);
    finish.splice(0).forEach((done) => done());
    await vi.advanceTimersByTimeAsync(0);
    const names = () => batches.sendResume.mock.calls.map(([, f]) => (f as File).name);
    expect(names()).toEqual(["one.pdf", "two.pdf", "busy.pdf", "bad.pdf"]);
    await vi.advanceTimersByTimeAsync(3000);
    expect(names().filter((x) => x === "busy.pdf")).toHaveLength(2);
    finish.splice(0).forEach((done) => done());
    await vi.advanceTimersByTimeAsync(0);
    const after = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(after);
    expect(after.defaultPrevented).toBe(false);
  });

  it("goes on while the page is closed, and forgets everything when somebody else signs in", async () => {
    batches.get.mockResolvedValue(batch([]));
    let done = () => {};
    batches.sendResume.mockImplementation(() => new Promise<void>((resolve) => { done = resolve; }));
    uploader.sendResumes("b1", [pdf("one.pdf"), pdf("two.pdf"), pdf("three.pdf")], false);
    const router = await page();
    expect(text()).toContain("Sending 1 of 3");
    await act(async () => { await router.navigate("/elsewhere"); });
    expect(text()).toContain("Another page");
    await act(async () => { done(); });
    await flush();
    expect(batches.sendResume).toHaveBeenCalledTimes(3);
    act(() => useAuthStore.setState({ user: undefined }));
    await act(async () => { await router.navigate("/app/hiring/candidates/upload/b1"); });
    await flush();
    expect(text()).not.toContain("Sending");
  });
});

describe("a file that failed", () => {
  const failWith = async (status: number, message: string) => {
    batches.get.mockResolvedValue(batch([]));
    batches.sendZip.mockRejectedValue({ response: { status, data: { message } } });
    await page();
    await act(async () => { uploader.sendResumes("b1", [pdf("all.zip")], true); });
    await flush();
    expect(text()).toContain(message);
  };
  it.each([[422, "This zip file is damaged."], [413, "A zip file can be at most 50 MB."]])("refused for good (%s): it can only be removed", async (status, message) => {
    await failWith(status, message);
    expect(named("Try again: all.zip")).toBeUndefined();
    await click("Remove all.zip");
    expect(text()).not.toContain(message);
    expect(batches.sendZip).toHaveBeenCalledOnce();
  });
  it.each([[408, "This zip file took too long to arrive."], [500, "Something went wrong."]])("another try can help (%s): both are offered", async (status, message) => {
    await failWith(status, message);
    expect(named("Remove all.zip")).toBeTruthy();
    await click("Try again: all.zip");
    expect(batches.sendZip).toHaveBeenCalledTimes(2);
  });
});

describe("the start", () => {
  it("asks for a job this person adds to, and for consent, before anything is created", async () => {
    batches.create.mockResolvedValue(batch([]));
    await mount(createElement(HrResumeUploadStart, { job: null, onClose: () => undefined }));
    expect([...document.querySelectorAll("option")].map((o) => o.textContent)).toEqual(["Choose a job", "JOB-0001, Backend engineer"]);
    await click("Continue");
    expect(text()).toContain("Confirm this before you upload.");
    expect(batches.create).not.toHaveBeenCalled();
    const select = document.querySelector("select")!;
    await act(async () => { select.value = "j1"; select.dispatchEvent(new Event("change", { bubbles: true })); });
    await act(async () => { document.querySelector<HTMLButtonElement>("#hr-upload-informed")!.click(); });
    await click("Continue");
    expect(batches.create).toHaveBeenCalledWith("j1");
    expect(text()).toContain("Another page");
  });

  it("lists unfinished uploads, and nothing when there are none", async () => {
    batches.list.mockResolvedValue([{ id: "b1", job: { id: "j1", title: "Backend engineer" }, files: 3, createdAt: "", expiresAt: "2027-01-02T06:00:00.000Z" }]);
    await mount(createElement(HrOpenResumeUploads));
    expect(document.querySelector("a")!.getAttribute("href")).toBe("/app/hiring/candidates/upload/b1");
    expect(text()).toContain("3 files, deleted on 2 Jan 2027");
  });
});

describe("checking", () => {
  const items = [
    row(1),
    row(2, { sameAs: 1 }),
    row(3, { alreadyApplied: true, known: true }),
    row(4, { details: person({ name: "No Email", email: "" }), read: "NAME" }),
    row(5, { state: "REFUSED", reason: "TOO_LARGE", details: null, read: null })
  ];

  it("ticks who can be added, says why the others are not, and adds only the chosen", async () => {
    batches.get.mockResolvedValue(batch(items));
    batches.save.mockResolvedValue({ added: 1, skipped: 0, failed: [], batch: batch(items.slice(1)) });
    await page();
    for (const words of ["1 of 4 chosen", "Same person or file as row 1", "Already applied for this job", "Needs an email address", "Name from the file name", "Could not be used (1)", "Larger than 5 MB.", "Nobody here is a candidate yet"]) expect(text()).toContain(words);
    expect(named("Add Person 3")!.disabled).toBe(true);
    expect(named("Add No Email")!.disabled).toBe(true);
    await click("Add Person 2");
    expect(named("Add 2 candidates")).toBeTruthy();
    await click("Add Person 2");
    batches.get.mockResolvedValue(batch(items.slice(1)));
    await click("Add 1 candidate");
    expect(batches.save).toHaveBeenCalledWith("b1", ["i1"], null);
    expect(text()).toContain("0 of 3 chosen");
  });

  it("corrects a row in a sheet, where the email is asked for", async () => {
    batches.get.mockResolvedValue(batch(items));
    batches.correct.mockResolvedValue(batch([row(4, { read: "EDITED" })]));
    await page();
    await click("Edit No Email");
    await click("Save");
    expect(batches.correct).not.toHaveBeenCalled();
    const email = document.querySelector<HTMLInputElement>('input[type="email"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(email, "found@example.com");
      email.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await click("Save");
    expect(batches.correct).toHaveBeenCalledWith("b1", "i4", expect.objectContaining({ name: "No Email", email: "found@example.com" }));
    expect(text()).toContain("Checked by you");
  });

  it("asks before the upload is removed", async () => {
    batches.get.mockResolvedValue(batch(items));
    batches.discard.mockResolvedValue(undefined);
    await page();
    await click("Remove this upload");
    expect(batches.discard).not.toHaveBeenCalled();
    await click("Remove");
    expect(batches.discard).toHaveBeenCalledWith("b1");
    expect(text()).toContain("Another page");
  });

  it("offers the way back when the upload is gone", async () => {
    batches.get.mockRejectedValue({ response: { status: 404, data: { message: "This upload is finished or was removed." } } });
    await page();
    expect(text()).toContain("This upload is finished or was removed.");
    expect(named("Try again")).toBeUndefined();
    expect(text()).toContain("Go to candidates");
  });
});
