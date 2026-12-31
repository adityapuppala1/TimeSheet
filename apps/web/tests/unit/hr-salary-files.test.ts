// @vitest-environment jsdom
/** Payslips, files for upload, the confirmations of a bank list, the journal accounts, side by side and the least charge. */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, createElement, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { RouterProvider, createMemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HR_SALARY_NOT_CHECKED, hrSalaryJournalGroups, type HrSalaryFilesView } from "@timesheet/shared";
import { PayslipDownload } from "../../src/components/salary/files/PayslipDownload";
import { PayslipList } from "../../src/components/salary/files/PayslipList";
import { PeopleSalaryFilesPage, PeopleSalaryRunFilesPage } from "../../src/components/salary/files/FilesPages";
import { FundCharge } from "../../src/components/salary/files/FundCharge";
import { ACCOUNTS_TEXT, LEFT_TEXT, NUMBERS_TEXT, TWICE_TEXT } from "../../src/components/salary/files/words";
import { RunCompare } from "../../src/components/salary/RunCompare";
import { SetupEntryForm } from "../../src/components/salary/SetupEntryForm";
import { accountsStep, entryLines } from "../../src/lib/hr-salary";
import { useAuthStore } from "../../src/store/auth";

const get = vi.fn();
const post = vi.fn();
vi.mock("../../src/services/api", async (original) => ({
  ...(await original<typeof import("../../src/services/api")>()),
  api: { get: (...a: unknown[]) => get(...a), post: (...a: unknown[]) => post(...a), put: vi.fn(), defaults: { baseURL: "/api" } },
  fileUrl: () => null
}));
const saveBlob = vi.fn();
vi.mock("../../src/lib/download", async (original) => ({ ...(await original<typeof import("../../src/lib/download")>()), saveBlob: (...a: unknown[]) => saveBlob(...a) }));

let root: Root | undefined;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal("Request", class { url: string; signal: AbortSignal; method = "GET"; constructor(url: string, init?: { signal?: AbortSignal }) { this.url = url; this.signal = init?.signal as AbortSignal; } });
  get.mockReset();
  post.mockReset();
  saveBlob.mockReset();
  useAuthStore.setState({ user: { id: "me1", name: "Meera Test", role: "EMPLOYEE", permissions: [] } as never, hydrated: true } as never);
});
afterEach(() => {
  if (root) act(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = "";
});
function mount(node: ReactElement, route = "/a", at = "/a") {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const router = createMemoryRouter([{ path: route, element: node }, { path: "*", element: createElement("p", null, "Another page") }], { initialEntries: [at] });
  const host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(createElement(QueryClientProvider, { client }, createElement(RouterProvider, { router }))));
}
const unmount = () => {
  act(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = "";
};
const flush = async (ms = 10) => {
  for (let i = 0; i < 8; i++) await act(async () => { await new Promise((r) => setTimeout(r, ms)); });
};
const text = () => document.body.textContent ?? "";
const refuse = (status: number, code: string, message = "This was not found.", details?: object) => Object.assign(new Error(code), { isAxiosError: true, response: { status, data: { code, message, details } } });
/** A refused download answers with its JSON inside a Blob. */
const refuseFile = (status: number, code: string, message: string, details?: object) => Object.assign(new Error(code), { isAxiosError: true, response: { status, data: new Blob([JSON.stringify({ code, message, details })]) } });
const serve = (routes: Record<string, unknown>) =>
  get.mockImplementation(async (url: string) => {
    if (!(url in routes)) throw refuse(404, "HR_SALARY_NOT_FOUND");
    if (routes[url] instanceof Error) throw routes[url];
    return url.endsWith("payslip") || /payslips\/\d/.test(url) ? { data: routes[url], headers: {} } : { data: routes[url] };
  });
const button = (label: string) => [...document.querySelectorAll("button")].find((b) => b.getAttribute("aria-label") === label || b.textContent?.trim() === label);
const click = async (label: string) => {
  const found = button(label);
  expect(found, label).toBeTruthy();
  await act(async () => { found!.click(); });
  await flush();
};
const change = async (input: Element, value: string) => {
  await act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input) as object, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event(input.tagName === "SELECT" ? "change" : "input", { bubbles: true }));
  });
  await flush();
};
/** The control whose label starts with these words. */
const field = (label: string) => {
  const found = [...document.querySelectorAll("label")].find((l) => l.textContent?.startsWith(label));
  expect(found, label).toBeTruthy();
  return found!.htmlFor ? document.getElementById(found!.htmlFor)! : found!.querySelector("input")!;
};
const tick = async (label: string) => {
  await act(async () => { (field(label) as HTMLInputElement).click(); });
  await flush();
};

const STATUS = { entitled: { core: true, salary: true }, enabled: { core: true, salary: true } };
const ACCESS = { prepare: false, approve: false, setup: false, view: false, proofs: false, files: true, tax: false, own: true, notChecked: HR_SALARY_NOT_CHECKED };

const slip = (over: object = {}) => ({ month: "2027-03", settlement: false, paidOn: "2027-04-05", approvedAt: "2027-04-01T10:00:00.000Z", number: "2027-03-ABC123", correctedIn: [], notChecked: HR_SALARY_NOT_CHECKED, approvalEnded: null, ...over });

describe("payslips of the reader", () => {
  it("lists them with the months that corrected one, and downloads without keeping the file", async () => {
    serve({ "/hr/salary/me/payslips": { items: [slip({ correctedIn: ["2027-05"] }), slip({ month: "2027-02", number: "2027-02-DEF", paidOn: null, settlement: true, notChecked: null, approvalEnded: "The approval ended." })] }, "/hr/salary/me/payslips/2027-03": new Blob(["%PDF"]) });
    mount(createElement(PayslipList));
    await flush();
    for (const words of ["Corrected in May 2027. This payslip stays as it was approved.", "February 2027, final settlement", "payment not recorded yet", HR_SALARY_NOT_CHECKED, "The approval ended."]) expect(text()).toContain(words);
    await click("Download your payslip for March 2027");
    expect(saveBlob.mock.calls[0][1]).toBe("payslip-2027-03.pdf");
    expect(text()).toContain("Downloaded: payslip-2027-03.pdf");
  });

  it("shows the server's sentence when the PDF is refused, and puts the focus on it", async () => {
    serve({ "/hr/salary/me/payslips": { items: [slip()] } });
    get.mockImplementationOnce(async () => ({ data: { items: [slip()] } })).mockImplementationOnce(async () => { throw refuseFile(409, "HR_SALARY_STATE", "A name has letters the PDF can't show."); });
    mount(createElement(PayslipList));
    await flush();
    await click("Download your payslip for March 2027");
    await flush(20);
    expect(text()).toContain("A name has letters the PDF can't show.");
    expect(document.activeElement?.textContent).toContain("A name has letters");
    expect(saveBlob).not.toHaveBeenCalled();
  });

  it("says when there is none, shows nothing when closed, and offers to try again", async () => {
    serve({ "/hr/salary/me/payslips": { items: [] } });
    mount(createElement(PayslipList));
    await flush();
    expect(text()).toContain("Your company has not shared any here yet");
    unmount();
    serve({});
    mount(createElement(PayslipList));
    await flush();
    expect(text()).toBe("");
    unmount();
    serve({ "/hr/salary/me/payslips": refuse(500, "X", "Broken.") });
    mount(createElement(PayslipList));
    await flush();
    expect(text()).toMatch(/again/i);
  });
});

describe("HR's payslip of one person", () => {
  const result = { month: "2027-03", state: "OK", person: { id: "p1", name: "Ravi Left", active: false } } as never;
  it("is offered to whoever sees results, for an approved month, and says what to do for somebody who left", async () => {
    serve({ "/hr/status": STATUS, "/hr/salary/access": { ...ACCESS, view: true }, "/hr/salary/runs/r1": { state: "PAID" }, "/hr/salary/runs/r1/people/p1/payslip": new Blob(["%PDF"]) });
    mount(createElement(PayslipDownload, { runId: "r1", userId: "p1", result }));
    await flush();
    expect(text()).toContain(LEFT_TEXT);
    await click("Download payslip of Ravi Left");
    expect(saveBlob).toHaveBeenCalledTimes(1);
  });
  it("is not offered for a month in which the person was not employed any more and nothing was paid", async () => {
    serve({ "/hr/status": STATUS, "/hr/salary/access": { ...ACCESS, view: true }, "/hr/salary/runs/r1": { state: "PAID" } });
    mount(createElement(PayslipDownload, { runId: "r1", userId: "p1", result: { ...result, payslip: false } as never }));
    await flush();
    expect(text()).toBe("");
  });
  it("is not offered without the right, or before the approval", async () => {
    for (const [view, state] of [[false, "APPROVED"], [true, "SENT"]] as const) {
      serve({ "/hr/status": STATUS, "/hr/salary/access": { ...ACCESS, view }, "/hr/salary/runs/r1": { state } });
      mount(createElement(PayslipDownload, { runId: "r1", userId: "p1", result }));
      await flush();
      expect(text()).toBe("");
      unmount();
    }
  });
});

const offer = (kind: string, label: string, over: object = {}) => ({ kind, label, total: "100000.00", formats: [], noFormat: "No official format is approved for this file.", numbers: null, numbersBarred: null, stopped: null, ...over });
const VIEW: HrSalaryFilesView = {
  runId: "r1", month: "2027-03", state: "APPROVED", paidOn: null, paidWarning: null, payments: null, notChecked: HR_SALARY_NOT_CHECKED, approvalEnded: null, warning: "Check every file before you upload it.",
  offers: [offer("BANK", "Bank payment list", { numbers: "Bank account" }), offer("JOURNAL", "Accounting journal", { stopped: "The accounts of the journal are not approved in the set-up for this month." }), offer("PF", "Provident fund", { numbers: "Provident fund number (UAN)", numbersBarred: "Whole numbers are switched off." })] as never,
  made: [{ id: "m1", kind: "BANK", formatName: null, numbers: true, reason: "For the bank", accountsReason: "Phoned them", afterPayment: true, part: null, rows: 3, fingerprint: "f", sha256: "abcdef0123456789", madeBy: { id: "x", name: "Asha" } as never, madeAt: "2027-04-02T10:00:00.000Z" }]
};
const files = (view: object = VIEW, more: object = {}) => {
  serve({ "/hr/status": STATUS, "/hr/salary/access": ACCESS, "/hr/salary/runs/r1/files": view, "/hr/salary/pf-charge": { month: "2027-03", members: 4, charges: "400.00", shortfall: "100.00", rule: null, text: "This is for the whole company.", notChecked: null, approvalEnded: null }, ...more });
  mount(createElement(PeopleSalaryRunFilesPage), "/app/people/salary/runs/:id/files", "/app/people/salary/runs/r1/files");
};
const made = () => post.mock.calls.map((c) => c[1]);

describe("files of an approved month", () => {
  it("shows the warning, why there is no layout, why the journal can't be made, the charge with its text and what was made", async () => {
    files();
    await flush();
    for (const words of [VIEW.warning, "No official format is approved", "not approved in the set-up", "This is for the whole company.", "₹100", "Phoned them", "For the bank", "Made after the payment was recorded.", HR_SALARY_NOT_CHECKED, "no official layout is included"]) expect(text()).toContain(words);
    expect(button("Make file: Accounting journal")).toBeUndefined();
  });

  it("names who has no bank account and what they are to get, on the page and before the list is made", async () => {
    const noAccount = { people: [{ userId: "u7", name: "Anita Desai" }, { userId: "u8", name: "Bela Rao" }], total: "80133.00" };
    files({ ...VIEW, offers: [offer("BANK", "Bank payment list", { numbers: "Bank account", noAccount })] });
    await flush();
    const said = ["2 people without a bank account, ₹80,133 in all.", "Anita Desai", "Bela Rao"];
    for (const words of said) expect(text()).toContain(words);
    await click("Make file: Bank payment list");
    for (const words of said) expect(document.querySelector("[role=dialog]")?.textContent).toContain(words);
  });

  it("asks before it closes with a reason that was written", async () => {
    files();
    await flush();
    await click("Make file: Bank payment list");
    await tick("Put in the whole number");
    await change(field("Why the whole numbers"), "For the upload");
    await click("Cancel");
    expect(text()).toContain("Close without saving?");
    await click("Close without saving");
    expect(document.querySelector("[role=dialog]")).toBeNull();
  });

  it("makes the list for checking, and asks for a reason before whole numbers", async () => {
    files();
    await flush();
    post.mockResolvedValue({ data: new Blob(["x"]), headers: {} });
    await click("Make file: Bank payment list");
    await tick("Put in the whole number");
    expect(text()).toContain(NUMBERS_TEXT);
    await click("Make and download");
    expect(post).not.toHaveBeenCalled();
    expect(text()).toContain("Say why the whole numbers are needed.");
    await change(field("Why the whole numbers"), "For the upload");
    await click("Make and download");
    expect(post.mock.calls[0][0]).toBe("/hr/salary/runs/r1/files/BANK");
    expect(made()[0]).toEqual({ format: null, numbers: true, reason: "For the upload", accounts: null, afterPayment: false, part: null });
    expect(saveBlob.mock.calls[0][1]).toBe("FOR-CHECKING-not-official-bank-2027-03.csv");
    expect(text()).toContain("It was not sent anywhere.");
    expect(document.querySelector("[role=dialog]")).toBeNull();
  });

  it("can't tick whole numbers that are barred, and says why", async () => {
    files();
    await flush();
    await click("Make file: Provident fund");
    expect((field("Put in the whole number") as HTMLInputElement).disabled).toBe(true);
    expect(text()).toContain("Whole numbers are switched off.");
  });

  it("names the people whose account changed and confirms only with a reason", async () => {
    files();
    await flush();
    const seen = "a".repeat(64);
    post.mockRejectedValueOnce(refuseFile(409, "HR_SALARY_ACCOUNTS_CHANGED", "Changed.", { seen, people: [{ userId: "u9", name: "Kiran New" }] }));
    await click("Make file: Bank payment list");
    await click("Make and download");
    await flush(20);
    expect(text()).toContain(ACCOUNTS_TEXT);
    expect(text()).toContain("Kiran New");
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Accounts that changed");
    expect(button("Confirm and make the file")?.disabled).toBe(true);
    await change(field("How these accounts were checked"), "Phoned");
    // Changed once more meanwhile: the new list is asked for and shown.
    post.mockRejectedValueOnce(refuseFile(409, "HR_SALARY_CHANGED", "It changed."));
    post.mockRejectedValueOnce(refuseFile(409, "HR_SALARY_ACCOUNTS_CHANGED", "Changed.", { seen: "b".repeat(64), people: [{ userId: "u8", name: "Lata Other" }] }));
    await click("Confirm and make the file");
    expect(text()).toContain("changed once more");
    expect(text()).toContain("Lata Other");
    expect(button("Confirm and make the file")?.disabled).toBe(true);
    await change(field("How these accounts were checked"), "Met them");
    post.mockResolvedValueOnce({ data: new Blob(["x"]), headers: { "content-disposition": "attachment; filename=\"bank.csv\"" } });
    await click("Confirm and make the file");
    expect(made().at(-1)).toMatchObject({ accounts: { seen: "b".repeat(64), reason: "Met them" } });
    expect(saveBlob.mock.calls[0][1]).toBe("bank.csv");
  });

  it("leaves a person's own changed account to somebody else", async () => {
    files();
    await flush();
    post.mockRejectedValueOnce(refuseFile(409, "HR_SALARY_ACCOUNTS_CHANGED", "Changed.", { seen: "a".repeat(64), people: [{ userId: "me1", name: "Meera Test" }] }));
    post.mockRejectedValueOnce(refuseFile(403, "HR_SALARY_OWN", "Your own bank account is one of those that changed. Another person has to make this file."));
    await click("Make file: Bank payment list");
    await click("Make and download");
    await change(field("How these accounts were checked"), "x");
    await click("Confirm and make the file");
    await flush(20);
    expect(text()).toContain("Another person has to make this file.");
    expect(button("Confirm and make the file")?.disabled).toBe(true);
  });

  it("needs its own tick for the bank list of a paid month", async () => {
    files({ ...VIEW, state: "PAID", paidOn: "2027-04-05", paidWarning: "This month is recorded as paid on 5 April 2027." });
    await flush();
    post.mockResolvedValue({ data: new Blob(["x"]), headers: {} });
    await click("Make file: Bank payment list");
    expect(text()).toContain("recorded as paid on 5 April 2027");
    expect(text()).toContain(TWICE_TEXT);
    expect(button("Make and download")?.disabled).toBe(true);
    await tick("I need this list");
    await click("Make and download");
    expect(made()[0]).toMatchObject({ afterPayment: true });
  });

  it("asks which payment of a final settlement, and shows both first", async () => {
    files({ ...VIEW, payments: [{ part: "WAGES", amount: "5000.00", dueOn: "2027-03-31", paidOn: null, paidWarning: null }, { part: "GRATUITY", amount: "9000.00", dueOn: "2027-04-30", paidOn: null, paidWarning: null }] });
    await flush();
    for (const words of ["The two payments", "Last day 31 Mar 2027", "Last day 30 Apr 2027", "₹9,000"]) expect(text()).toContain(words);
    expect(text()).not.toContain("Least provident fund charge");
    post.mockResolvedValue({ data: new Blob(["x"]), headers: {} });
    await click("Make file: Bank payment list");
    expect(button("Make and download")?.disabled).toBe(true);
    await change(field("Which payment"), "GRATUITY");
    await click("Make and download");
    expect(made()[0]).toMatchObject({ part: "GRATUITY" });
  });

  it("shows a refusal in the server's words and keeps the form", async () => {
    files();
    await flush();
    post.mockRejectedValueOnce(refuseFile(409, "HR_SALARY_STATE", "Row 3 has a letter this layout can't hold."));
    await click("Make file: Bank payment list");
    await click("Make and download");
    await flush(20);
    expect(text()).toContain("Row 3 has a letter this layout can't hold.");
    expect(document.querySelector("[role=dialog]")).not.toBeNull();
    expect(document.activeElement?.textContent).toContain("Row 3");
  });

  it("shows the state refusal, a failed load and nothing to somebody without the right", async () => {
    files(refuse(409, "HR_SALARY_STATE", "Files are made of an approved month only."));
    await flush();
    expect(text()).toContain("Files are made of an approved month only.");
    unmount();
    files(refuse(500, "X", "Broken."));
    await flush();
    expect(text()).toMatch(/again/i);
    unmount();
    files(VIEW, { "/hr/salary/access": { ...ACCESS, files: false } });
    await flush();
    expect(text()).toContain("We could not find this page");
  });

  it("lists the approved months, a settlement with its person, and says when there is none", async () => {
    serve({ "/hr/status": STATUS, "/hr/salary/access": ACCESS, "/hr/salary/files": { items: [{ runId: "r1", month: "2027-03", state: "PAID", paidOn: "2027-04-05", person: null }, { runId: "r2", month: "2027-03", state: "APPROVED", paidOn: null, person: "Ravi Left" }] } });
    mount(createElement(PeopleSalaryFilesPage));
    await flush();
    expect(document.querySelector('a[href="/app/people/salary/runs/r2/files"]')?.getAttribute("aria-label")).toBe("Open the files of March 2027, final settlement of Ravi Left");
    expect(text()).toContain(HR_SALARY_NOT_CHECKED);
    unmount();
    serve({ "/hr/status": STATUS, "/hr/salary/access": ACCESS, "/hr/salary/files": { items: [] } });
    mount(createElement(PeopleSalaryFilesPage));
    await flush();
    expect(text()).toContain("No approved month yet");
  });
});

describe("the least provident fund charge", () => {
  it("asks a professional when nobody was a member, and shows why it isn't there yet", async () => {
    serve({ "/hr/salary/pf-charge": { month: "2027-03", members: 0, charges: "0.00", shortfall: null, rule: null, text: "About the company.", notChecked: null, approvalEnded: null } });
    mount(createElement(FundCharge, { month: "2027-03" }));
    await flush();
    expect(text()).toContain("Ask a payroll professional");
    expect(text()).toContain("About the company.");
    unmount();
    serve({ "/hr/salary/pf-charge": refuse(409, "HR_SALARY_STATE", "The salary run of March 2027 is not approved yet.") });
    mount(createElement(FundCharge, { month: "2027-03" }));
    await flush();
    expect(text()).toContain("is not approved yet.");
  });
});

describe("accounts of the journal", () => {
  it("is optional in the set-up, waits for a second person and lists what was entered", () => {
    expect(accountsStep([], "2027-03").state).toBe("OPTIONAL");
    expect(accountsStep([{ kind: "ACCOUNTS", state: "WAITING", fromMonth: "2027-03" } as never], "2027-03").state).toBe("WAITING");
    expect(entryLines({ kind: "ACCOUNTS", subject: "", values: { PAY: "5000", NET_PAY: "" } as never })).toEqual([`${hrSalaryJournalGroups.PAY.label}: 5000`]);
  });
  it("sends every account, and refuses a form with none", async () => {
    const onSave = vi.fn();
    mount(createElement(SetupEntryForm, { seed: { kind: "ACCOUNTS" }, month: "2027-03", payLines: [], saving: false, problem: null, onClose: () => {}, onSave }));
    await flush();
    await click("Send for approval");
    expect(onSave).not.toHaveBeenCalled();
    expect(text()).toContain("Enter at least one account.");
    await change(field(hrSalaryJournalGroups.PAY.label), "5000 Salaries");
    await click("Send for approval");
    expect(onSave.mock.calls[0][0]).toMatchObject({ kind: "ACCOUNTS", values: { PAY: "5000 Salaries", NET_PAY: "" } });
  });
});

describe("side by side with the provider", () => {
  const run = { id: "r1", seen: 3 } as never;
  const answer = (over: object = {}) => ({ people: 3, same: 1, differences: [{ userId: "u1", name: "Ana", field: "NET_PAY", here: "100.00", provider: "150.00", note: null, explained: false }], unknownRows: [4], missing: [{ userId: "u2", name: "Bela", note: null }], settled: [], ownRow: null, counts: { explained: 0, unexplained: 2, notCompared: 1 }, ...over });
  const compare = async (first: object) => {
    post.mockResolvedValueOnce({ data: first });
    mount(createElement(RunCompare, { run, mayNote: true, onRun: () => {} }));
    const input = document.querySelector<HTMLInputElement>("input[type=file]")!;
    Object.defineProperty(input, "files", { value: [new File(["Email,Net pay\na@x.test,150\n"], "p.csv", { type: "text/csv" })] });
    await act(async () => { input.dispatchEvent(new Event("change", { bubbles: true })); });
    await flush(30);
    await click("Compare");
  };
  it("counts what has no explanation, sends the provider's amount and asks the server again", async () => {
    await compare(answer());
    expect(text()).toContain("2 differences have no explanation.");
    expect(text()).toContain("1 row of the file was not compared.");
    expect(text()).not.toContain("All the same");
    await click("Explain Net pay of Ana");
    await change(document.querySelector("textarea")!, "Another rounding");
    post.mockResolvedValueOnce({ data: { id: "r1" } }).mockResolvedValueOnce({ data: answer({ counts: { explained: 1, unexplained: 1, notCompared: 1 } }) });
    await click("Save");
    expect(post.mock.calls[1][1]).toEqual({ seen: 3, code: "COMPARE_NET_PAY", note: "Another rounding", provider: "150.00" });
    expect(text()).toContain("1 difference has no explanation.");
    await click("Explain Bela is not in the file");
    await change(document.querySelector("textarea")!, "Joined late");
    post.mockResolvedValueOnce({ data: { id: "r1" } }).mockResolvedValueOnce({ data: answer() });
    await click("Save");
    expect(post.mock.calls[3][1]).toEqual({ seen: 3, code: "COMPARE_NOT_IN_FILE", note: "Joined late" });
  });
  it("says a note for another amount counts as none, and says all the same only when nothing is left", async () => {
    await compare(answer({ differences: [{ userId: "u1", name: "Ana", field: "NET_PAY", here: "100.00", provider: "150.00", note: "Old", explained: false }] }));
    expect(text()).toContain("counts as no explanation");
    unmount();
    await compare(answer({ differences: [], missing: [], unknownRows: [], same: 3, counts: { explained: 0, unexplained: 0, notCompared: 0 } }));
    expect(text()).toContain("All the same.");
    unmount();
    await compare(answer({ differences: [], missing: [], ownRow: 2, counts: { explained: 0, unexplained: 0, notCompared: 1 } }));
    expect(text()).not.toContain("All the same");
    expect(text()).toContain("Row 2 is your own");
  });
});
