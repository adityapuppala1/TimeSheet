// @vitest-environment jsdom
/** HRMS phase 8 Task 3: People > Data access log. Invented data only; the API is mocked. */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HrAccessLogPage, HrAccessLogRow } from "@timesheet/shared";
import { PeopleAccessLogPage } from "../../src/pages/PeopleAccessLog";
import { accessLogError, activeFilterCount, NO_FILTERS, subjectText } from "../../src/lib/hr-access-log";
import { useAuthStore } from "../../src/store/auth";

const get = vi.fn();
const saveBlob = vi.fn();
vi.mock("../../src/services/api", () => ({ api: { get: (...a: unknown[]) => get(...a) }, fileUrl: () => null }));
vi.mock("../../src/lib/download", () => ({ saveBlob: (...a: unknown[]) => saveBlob(...a) }));
const src = (p: string) => readFileSync(resolve(__dirname, "../../src", p), "utf8");

const row = (n: number, over: Partial<HrAccessLogRow> = {}): HrAccessLogRow => ({
  key: `k${n}`,
  at: "2027-01-05T09:05:00.000Z",
  actor: { userId: "u-asha", name: "Asha Rao" },
  category: "REVEAL",
  label: "Revealed a profile field",
  subject: { kind: "person", userId: "u-ravi-99", name: "Ravi Menon", linkable: true },
  detail: "Bank account",
  sensitive: false,
  holds: null,
  ownData: false,
  ip: "203.0.113.7",
  device: "Chrome on Windows",
  ...over
});
const page = (rows: HrAccessLogRow[], nextCursor: string | null = null): HrAccessLogPage => ({ rows, nextCursor, from: "2026-12-01", to: "2026-12-30" });

let root: Root | undefined;
beforeEach(() => {
  // A day on which the range of `page` is not the last 30 days: the range button would then say that instead of the dates.
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2027-01-15T10:00:00Z") });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  useAuthStore.setState({ user: { id: "u-asha", permissions: ["hr:view", "hr:config"] } as never });
  get.mockReset();
  saveBlob.mockReset();
});
afterEach(() => {
  vi.useRealTimers();
  if (root) act(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = "";
});
const flush = async () => {
  for (let i = 0; i < 6; i++) await act(async () => { await new Promise((r) => setTimeout(r, 5)); });
};
async function mount() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(createElement(QueryClientProvider, { client: qc }, createElement(MemoryRouter, { initialEntries: ["/app/people/access-log"] }, createElement(PeopleAccessLogPage)))));
  await flush();
}
const button = (label: string) => [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === label);
const click = async (el: Element | undefined) => {
  expect(el).toBeTruthy();
  await act(async () => { el!.dispatchEvent(new MouseEvent("click", { bubbles: true })); });
  await flush();
};
const calls = () => get.mock.calls.filter((c) => c[0] === "/hr/access-report");

describe("data access log page", () => {
  it("loads the server's default range and sends only own=exclude, never browser dates", async () => {
    get.mockResolvedValue({ data: page([row(1)]) });
    await mount();
    expect(calls()[0][1].params).toEqual({ own: "exclude" });
    expect(document.body.textContent).toContain("Who revealed, opened or exported");
    expect(document.body.textContent).toMatch(/1 Dec 2026|Dec 1, 2026/);
    expect(document.body.textContent).toMatch(/30 Dec 2026|Dec 30, 2026/);
  });

  it("shows cards below md and a captioned table from md, with the Bank and PAN text and a link only when linkable", async () => {
    get.mockResolvedValue({
      data: page([
        row(1),
        row(2, { category: "PAYROLL", label: "Downloaded a payroll file with bank and PAN", sensitive: true, holds: "BANK_PAN", subject: { kind: "workspace", rows: 12 }, detail: "Dec 2026" }),
        row(3, { subject: { kind: "person", userId: "u-gone", name: "Deleted user", linkable: false }, ownData: true })
      ])
    });
    await mount();
    const cards = document.querySelector("ul.md\\:hidden");
    expect(cards?.querySelectorAll("li")).toHaveLength(3);
    expect(document.querySelector("div.hidden.md\\:block table caption")?.textContent).toBe("Personal data access, newest first");
    expect(document.body.textContent).toContain("Bank and PAN");
    expect(document.body.textContent).toContain("Whole workspace · 12 people");
    expect(document.body.textContent).toContain("(their own data)");
    const links = [...document.querySelectorAll("a")].map((a) => a.getAttribute("href"));
    expect(links).toContain("/app/people/u-ravi-99");
    expect(links.some((h) => h?.includes("u-gone"))).toBe(false);
  });

  it("marks an opened pay record with Pay, not with Bank and PAN", async () => {
    get.mockResolvedValue({ data: page([row(1, { category: "VIEW", label: "Opened a record", sensitive: true, holds: "PAY", detail: null })]) });
    await mount();
    const card = document.querySelector("ul.md\\:hidden li");
    expect(card?.textContent).toContain("Opened a recordPay");
    expect(document.body.textContent).not.toContain("Bank and PAN");
  });

  it("never shows a row key or user id in the text", async () => {
    get.mockResolvedValue({ data: page([row(1)]) });
    await mount();
    const text = document.body.textContent ?? "";
    expect(text).not.toContain("u-asha");
    expect(text).not.toContain("u-ravi-99");
    expect(text).not.toContain("k1");
  });

  it("Load more appends the next page with the same filters and the cursor", async () => {
    get.mockResolvedValueOnce({ data: page([row(1)], "CUR1") }).mockResolvedValueOnce({ data: page([row(2, { actor: { userId: null, name: "Nightly job" } })]) });
    await mount();
    await click(button("Load more"));
    expect(calls()[1][1].params).toEqual({ own: "exclude", cursor: "CUR1" });
    expect(document.body.textContent).toContain("Nightly job");
    expect(button("Load more")).toBeUndefined();
    expect(document.querySelectorAll("ul.md\\:hidden li")).toHaveLength(2);
  });

  it("the Kind filter and the own-data switch change the query", async () => {
    get.mockResolvedValue({ data: page([row(1)]) });
    await mount();
    const kind = document.querySelector("select") as HTMLSelectElement;
    expect([...kind.options].map((o) => o.textContent)).toEqual(["All kinds", "Revealed fields", "Opened records", "Opened documents", "Downloads and exports", "Payroll files", "This log"]);
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(kind, "PAYROLL");
      kind.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await flush();
    expect(calls().at(-1)![1].params).toEqual({ category: "PAYROLL", own: "exclude" });
    const sw = document.querySelector('button[role="switch"]');
    await click(sw ?? undefined);
    expect(calls().at(-1)![1].params).toEqual({ category: "PAYROLL", own: "include" });
    expect(button("Filters (2)")).toBeTruthy();
  });

  it("Download CSV saves the file under the server's filename, and is disabled while loading", async () => {
    let release!: (v: unknown) => void;
    get.mockImplementationOnce(() => new Promise((r) => { release = r; }));
    await mount();
    expect((button("Download CSV") as HTMLButtonElement).disabled).toBe(true);
    await act(async () => release({ data: page([row(1)]) }));
    await flush();
    get.mockResolvedValueOnce({ data: new Blob(["x"]), headers: { "content-disposition": 'attachment; filename="data-access-log-2026-12-01-2026-12-30.csv"' } });
    await click(button("Download CSV"));
    const exportCall = get.mock.calls.find((c) => c[0] === "/hr/access-report/export.csv")!;
    expect(exportCall[1]).toMatchObject({ params: { own: "exclude" }, responseType: "blob" });
    expect(saveBlob.mock.calls[0][1]).toBe("data-access-log-2026-12-01-2026-12-30.csv");
  });

  it("shows a coded 422 and the 429 copy inline when the download is refused", async () => {
    get.mockResolvedValueOnce({ data: page([row(1)]) });
    await mount();
    const refuse = (status: number, message: string, code: string) =>
      Promise.reject({ response: { status, data: new Blob([JSON.stringify({ message, code })]) } });
    get.mockImplementationOnce(() => refuse(422, "More than 10,000 rows match. Narrow the dates or the filters.", "HR_ACCESS_LOG_TOO_MANY"));
    await click(button("Download CSV"));
    expect(document.querySelector('[role="alert"]')?.textContent).toBe("More than 10,000 rows match. Narrow the dates or the filters.");
    get.mockImplementationOnce(() => refuse(429, "Too many downloads of the data access log. Try again in an hour.", "HR_ACCESS_LOG_EXPORT_LIMIT"));
    await click(button("Download CSV"));
    expect(document.querySelector('[role="alert"]')?.textContent).toContain("Try again in an hour.");
    expect(saveBlob).not.toHaveBeenCalled();
  });

  it("empty state, error state with Try again, and the loading skeleton", async () => {
    get.mockResolvedValueOnce({ data: page([]) });
    await mount();
    expect(document.body.textContent).toContain("Nobody opened personal data in these dates.");
    act(() => root?.unmount());
    document.body.innerHTML = "";
    get.mockReset();
    get.mockRejectedValueOnce({ response: { status: 500, data: {} } }).mockResolvedValueOnce({ data: page([row(1)]) });
    await mount();
    expect(document.querySelector('[role="alert"]')?.textContent).toContain("We couldn't load the data access log.");
    await click(button("Try again"));
    expect(document.querySelectorAll("ul.md\\:hidden li")).toHaveLength(1);
    act(() => root?.unmount());
    document.body.innerHTML = "";
    get.mockReset();
    get.mockImplementation(() => new Promise(() => {}));
    await mount();
    expect(document.querySelector('[aria-busy="true"]')).toBeTruthy();
  });

  it("has an aria-live result count and labelled filters", async () => {
    get.mockResolvedValue({ data: page([row(1), row(2)]) });
    await mount();
    expect(document.querySelector('[role="status"][aria-live="polite"]')?.textContent).toBe("2 rows shown");
    for (const label of ["Who", "Whose data", "Kind", "Dates", "Include people's own data"]) {
      expect([...document.querySelectorAll("label")].some((l) => l.textContent === label)).toBe(true);
    }
  });
});

describe("helpers and wiring", () => {
  it("counts only non-default filters", () => {
    expect(activeFilterCount(NO_FILTERS)).toBe(0);
    expect(activeFilterCount({ ...NO_FILTERS, from: "2026-12-01", to: "2026-12-30", category: "EXPORT", includeOwn: true })).toBe(3);
  });
  it("words the subject and the errors", () => {
    expect(subjectText({ kind: "candidate", name: "Former candidate" })).toBe("Former candidate");
    expect(subjectText({ kind: "candidate", name: "Tara N" })).toBe("Candidate: Tara N");
    expect(subjectText({ kind: "workspace", rows: null })).toBe("Whole workspace");
    expect(accessLogError({ response: { status: 403, data: { message: "Forbidden" } } }, "x")).toBe("Only HR admins can see the data access log.");
    expect(accessLogError({ response: { status: 500, data: { message: "boom" } } }, "fallback")).toBe("fallback");
  });
  it("the route is gated by both keys and declared before people/:userId", () => {
    const app = src("App.tsx");
    const at = app.indexOf('path: "people/access-log"');
    expect(at).toBeGreaterThan(0);
    expect(at).toBeLessThan(app.indexOf('path: "people/:userId"'));
    const line = app.slice(at, app.indexOf("\n", at));
    expect(line).toContain("permissions.HR_CONFIG");
    expect(line).toContain("permissions.HR_VIEW");
  });
});

describe("gap fix A3: allowance store unavailable", () => {
  it("shows one plain sentence in every HR download and reveal message", async () => {
    const { HR_RATE_LIMIT_UNAVAILABLE_MESSAGE } = await import("../../src/lib/hr-rate-limit");
    const { payrollServerMessage } = await import("../../src/lib/hr-payroll");
    const { offboardingServerMessage } = await import("../../src/lib/hr-offboarding");
    const { downloadErrorMessage, documentErrorMessage } = await import("../../src/lib/hr-documents");
    const { policyErrorMessage } = await import("../../src/lib/hr-policies");
    const err = { response: { status: 503, data: { code: "HR_RATE_LIMIT_UNAVAILABLE", message: "x" } } };
    for (const m of [accessLogError(err, "f"), payrollServerMessage(err), offboardingServerMessage(err), downloadErrorMessage(err), documentErrorMessage(err, "f"), policyErrorMessage(err, "f")]) {
      expect(m).toBe(HR_RATE_LIMIT_UNAVAILABLE_MESSAGE);
    }
    expect(HR_RATE_LIMIT_UNAVAILABLE_MESSAGE).toBe("We couldn't check your allowance just now. Try again in a moment.");
  });
});

describe("gap fixes A1/A2/A4: device, opened records, own-rows note", () => {
  it("shows Device in the table and the card, 'Not recorded' for null, plain 'Opened' labels, and the own-rows note", async () => {
    get.mockResolvedValue({ data: page([row(1), row(2, { device: null, category: "VIEW", label: "Opened a person's HR profile", detail: null })]) });
    await mount();
    const heads = [...document.querySelectorAll("th")].map((t) => t.textContent);
    expect(heads).toContain("Device");
    const text = document.body.textContent ?? "";
    expect(text).toContain("Chrome on Windows");
    expect(text).toContain("Device: Chrome on Windows");
    expect(text).toContain("Device: Not recorded");
    expect(text).toContain("Opened a person's HR profile");
    expect(text).toContain("Rows about your own personal data are hidden from you. Other HR admins, if there are any, can see them.");
    expect(text).toContain("opened person, candidate and exit records");
    expect(text).not.toContain("does not show ordinary page views");
  });
});
