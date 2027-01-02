// @vitest-environment jsdom
/** HRMS programme phase 7 screens: HR help, one request, private reports and expense claims. Invented data only. */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, createElement, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { RouterProvider, createMemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HR_PRIVATE_PROMISE } from "@timesheet/shared";
import { isVisible, nav } from "../../src/components/Sidebar";
import { HEIC_HELP, reasonQuestion, receiptPhotoProblem, replyByLine, supportMenus, totalsByCurrency } from "../../src/lib/hr-support";
import { ExpenseClaimPage } from "../../src/pages/ExpenseClaim";
import { HrCasePage } from "../../src/pages/HrCase";
import { HrHelpPage } from "../../src/pages/HrHelp";
import { HrPrivateNewPage } from "../../src/pages/HrPrivate";
import { HrPrivateReportPage } from "../../src/pages/HrPrivateReport";
import { PeopleCasesPage } from "../../src/pages/PeopleCases";
import { useAuthStore } from "../../src/store/auth";

const get = vi.fn();
const post = vi.fn();
const put = vi.fn();
const del = vi.fn();
vi.mock("../../src/services/api", async (original) => ({
  ...(await original<typeof import("../../src/services/api")>()),
  api: { get: (...a: unknown[]) => get(...a), post: (...a: unknown[]) => post(...a), put: (...a: unknown[]) => put(...a), delete: (...a: unknown[]) => del(...a), patch: vi.fn(), defaults: { baseURL: "/api" } },
  fileUrl: () => null
}));
const toasts = vi.fn();
vi.mock("../../src/components/ui/toaster", () => ({ toast: { success: (m: string) => toasts(m), error: (m: string) => toasts(m) } }));

let root: Root | undefined;
let qc: QueryClient;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal("Request", class { url: string; signal: AbortSignal; method = "GET"; constructor(url: string, init?: { signal?: AbortSignal }) { this.url = url; this.signal = init?.signal as AbortSignal; } });
  for (const mock of [get, post, put, del, toasts]) mock.mockReset();
  localStorage.clear();
  sessionStorage.clear();
  useAuthStore.setState({ user: { id: "me1", name: "Meera Test", role: "EMPLOYEE", permissions: [] } as never, hydrated: true } as never);
});
afterEach(() => {
  if (root) act(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = "";
});

function mount(node: ReactElement, route: string, at: string) {
  qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const router = createMemoryRouter([{ path: route, element: node }, { path: "*", element: createElement("p", null, "Another page") }], { initialEntries: [at] });
  const host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(createElement(QueryClientProvider, { client: qc }, createElement(RouterProvider, { router }))));
  return router;
}
const flush = async () => {
  for (let i = 0; i < 6; i++) await act(async () => { await new Promise((r) => setTimeout(r, 5)); });
};
const text = () => document.body.textContent ?? "";
const button = (label: string) => [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === label || b.getAttribute("aria-label") === label);
const click = async (label: string) => {
  expect(button(label), label).toBeTruthy();
  await act(async () => { button(label)!.dispatchEvent(new MouseEvent("click", { bubbles: true })); });
  await flush();
};
const setValue = async (input: Element, value: string) => {
  await act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input) as object, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event(input.tagName === "SELECT" ? "change" : "input", { bubbles: true }));
  });
  await flush();
};
const field = (labelText: string) => {
  const label = [...document.querySelectorAll("label")].find((l) => l.textContent?.trim().startsWith(labelText));
  expect(label, labelText).toBeTruthy();
  return document.getElementById(label!.getAttribute("for")!) as HTMLInputElement;
};
const serve = (routes: Record<string, unknown>) =>
  get.mockImplementation(async (url: string) => {
    for (const [end, data] of Object.entries(routes)) if (url.endsWith(end)) return { data };
    throw new Error(`unexpected ${url}`);
  });
const refusal = (status: number, code: string, message: string) => Object.assign(new Error(code), { response: { status, data: { code, message } } });

const person = (id: string, name: string) => ({ id, name });
const access = { helpdesk: true, desk: false, configure: false, hasCases: true, privateKinds: ["POSH", "GRIEVANCE"], committee: false, ai: { policyAnswers: false, category: false } };
const members = [{ id: "m1", person: person("u9", "Farah Sample"), name: "Farah Sample", role: "PRESIDING", kinds: ["POSH", "GRIEVANCE"], since: "2026-01-01" }];
const home = { locked: false, mine: [], desk: null, members, open: ["POSH", "GRIEVANCE"], outsideHelp: "Local Committee, 00000" };
const caseRow = { id: "c1", code: "HRC-0001", subject: "Address proof letter", category: { id: "letters", name: "Letters" }, priority: "NORMAL", status: "WAITING", person: null, assignee: null, createdAt: "2026-12-01", updatedAt: "2026-12-02", dueAt: null, overdue: false, unread: false };

describe("support rules", () => {
  it("shows menu entries only for what the server allows", () => {
    expect(supportMenus(undefined, undefined, true)).toEqual({ help: false, desk: false, committee: false, expenses: false });
    expect(supportMenus({ ...access, helpdesk: false, hasCases: false, privateKinds: [] } as never, { expenses: false, hasClaims: false, pays: false, seesAll: true, configure: false }, false)).toEqual({ help: false, desk: false, committee: false, expenses: false });
    expect(supportMenus(access as never, { expenses: false, hasClaims: true, pays: false, seesAll: false, configure: false }, false)).toMatchObject({ help: true, expenses: true });
  });

  it("hides the desk and committee entries without their flag", () => {
    const item = (to: string) => nav.find((n) => n.to === to)!;
    const hrms = { entitled: true, enabled: true, helpMenu: true };
    expect(isVisible(item("/app/hr-help"), undefined, undefined, false, false, false, hrms)).toBe(true);
    expect(isVisible(item("/app/people/cases"), undefined, undefined, false, false, false, hrms)).toBe(false);
    expect(isVisible(item("/app/hr-help/private"), undefined, undefined, false, false, false, { ...hrms, committeeMenu: true })).toBe(true);
    expect(isVisible(item("/app/expenses"), undefined, undefined, false, false, false, hrms)).toBe(false);
  });

  it("words the reply-by column and the reason question, and never adds two currencies", () => {
    const open = { overdue: false, updatedAt: "2026-12-02", resolvedAt: null, closedAt: null };
    expect(replyByLine({ ...open, status: "WAITING", dueAt: null })).toBe("Your reply needed");
    expect(replyByLine({ ...open, status: "ASSIGNED", dueAt: "2026-12-26T10:00:00" }, new Date(2026, 11, 25))).toBe("Tomorrow");
    expect(replyByLine({ ...open, status: "RESOLVED", dueAt: null, resolvedAt: "2026-12-07" })).toBe("Resolved 7 Dec 2026");
    expect(replyByLine({ ...open, status: "CLOSED", dueAt: null, resolvedAt: "2026-12-07", closedAt: "2026-12-08" })).toBe("Closed 8 Dec 2026");
    expect(reasonQuestion([{ code: "OVER_LIMIT", lineId: "l", message: "", other: null }], "Hotel")).toBe("Why was the hotel over the limit?");
    expect(totalsByCurrency([{ currency: "INR", total: "0.10" }, { currency: "INR", total: "0.20" }, { currency: "USD", total: "1.00" }])).toEqual([{ currency: "INR", total: "0.30" }, { currency: "USD", total: "1.00" }]);
  });
});

describe("HR help", () => {
  it("shows my requests, the private card and the committee, and no policy box while AI is off", async () => {
    serve({ "/help/access": access, "/help/my-cases": { items: [caseRow], total: 1, page: 1 }, "/private-cases": home, "/hr/status": { entitled: { core: true }, enabled: { core: true } } });
    mount(createElement(HrHelpPage), "/app/hr-help", "/app/hr-help");
    await flush();
    for (const words of ["Ask a question or raise a request.", "My requests", "HRC-0001", "Waiting for you", "Goes to the committee. You see who can read it before you write", "AI never reads it", "Start a private report", "Your committee", "Presiding officer"]) expect(text()).toContain(words);
    expect(button("Raise a request")).toBeTruthy();
    expect(text()).not.toContain("Ask a policy question");
  });

  it("names who else to turn to when no kind is open, and offers no new request while the module is off", async () => {
    serve({ "/help/access": { ...access, helpdesk: false, privateKinds: [] }, "/help/my-cases": { items: [], total: 0, page: 1 }, "/private-cases": { ...home, open: [] }, "/hr/status": { entitled: { core: true }, enabled: { core: true } } });
    mount(createElement(HrHelpPage), "/app/hr-help", "/app/hr-help");
    await flush();
    expect(text()).toContain("Local Committee, 00000");
    expect(button("Raise a request")).toBeUndefined();
    expect(text()).not.toContain("Start a private report");
  });
});

describe("one request", () => {
  const view = { ...caseRow, status: "ASSIGNED", version: 3, details: "Please send it.", files: [], raisedBy: null, timeline: [], resolvedAt: null, closedAt: null, reopenUntil: null, rating: null, desk: false, assignees: [], can: { reply: true, note: false, assign: false, change: false, wait: false, resolve: false, close: true, reopen: false, rate: false, draftReply: false } };

  it("shows only what the flags allow, and offers the latest after a conflict", async () => {
    serve({ "/cases/c1": view });
    post.mockRejectedValue(refusal(409, "HR_CASE_CHANGED", "This request changed. Load the latest."));
    mount(createElement(HrCasePage), "/app/hr-help/cases/:id", "/app/hr-help/cases/c1");
    await flush();
    expect(button("Resolve")).toBeUndefined();
    expect(text()).not.toContain("Internal note");
    await click("Close request");
    expect(post).toHaveBeenCalledWith("/hr/help/cases/c1/close", { version: 3 });
    expect(text()).toContain("This request changed.");
    expect(button("Load the latest")).toBeTruthy();
  });

  it("has no Try again for a request that is not there", async () => {
    get.mockRejectedValue(refusal(404, "HR_CASE_NOT_FOUND", "Not found."));
    mount(createElement(HrCasePage), "/app/hr-help/cases/:id", "/app/hr-help/cases/none");
    await flush();
    expect(text()).toContain("This request was not found.");
    expect(button("Try again")).toBeUndefined();
  });
});

describe("private reports", () => {
  it("says who will read it before the first field, stores nothing and keeps nothing after leaving", async () => {
    serve({ "/private-cases": home });
    mount(createElement(HrPrivateNewPage), "/app/hr-help/private/new", "/app/hr-help/private/new");
    await flush();
    const promise = text().indexOf(HR_PRIVATE_PROMISE[0]);
    expect(promise).toBeGreaterThan(-1);
    expect(promise).toBeLessThan(text().indexOf("What is it about?"));
    expect(text()).toContain("Help outside the company: Local Committee, 00000");
    await setValue(field("What happened?"), "Invented words");
    await click("Send report");
    expect(post).not.toHaveBeenCalled();
    expect(text()).toContain("Choose what it is about.");
    expect(JSON.stringify({ ...localStorage, ...sessionStorage })).not.toContain("Invented");
    act(() => root!.unmount());
    root = undefined;
    await new Promise((r) => setTimeout(r, 10));
    expect(qc.getQueryCache().findAll({ queryKey: ["hr", "private"] })).toEqual([]);
  });

  const report = {
    id: "p1", code: "PR-7K3QX9", kind: "POSH", status: "RECEIVED", createdAt: "2026-12-01", updatedAt: "2026-12-01", unread: false, nextDate: null, version: 1, mine: true, raisedBy: person("me1", "Meera Test"),
    details: "Invented report", happenedOn: "", files: [], about: null, readers: [person("u9", "Farah Sample")], timeline: [], dates: null, accessLog: null, outcome: null, closedAt: null, keepUntil: null, mayLetIn: [],
    can: { reply: true, note: false, start: false, about: false, progress: false, close: false, reopen: false, letIn: false, resend: false }
  };

  it("gives the person who sent it no committee actions, and says nothing in a toast", async () => {
    serve({ "/private-cases/p1": report });
    post.mockResolvedValue({ data: { ...report, version: 2 } });
    mount(createElement(HrPrivateReportPage), "/app/hr-help/private/:id", "/app/hr-help/private/p1");
    await flush();
    expect(document.querySelector("h1")?.textContent).toBe("HR help");
    expect(text()).toContain("Who can read it");
    for (const label of ["Start looking at it", "Close report", "Let them in", "Send to the present committee"]) expect(button(label)).toBeUndefined();
    expect(text()).not.toContain("Committee note");
    await setValue(field("Message"), "More invented words");
    await click("Send");
    expect(post).toHaveBeenCalled();
    expect(text()).toContain("Saved.");
    expect(toasts).not.toHaveBeenCalled();
  });

  it("says a named person stays shut out, and puts a refused save beside the field", async () => {
    serve({ "/private-cases/p1": { ...report, mine: false, about: { people: [{ ...person("u5", "Ravi Sample"), givenBySender: true }, { ...person("u6", "Asha Sample"), givenBySender: false }], text: "" }, can: { ...report.can, about: true } } });
    put.mockRejectedValue(refusal(409, "HR_PRIVATE_STATE", "The sender named this person, so the name stays."));
    mount(createElement(HrPrivateReportPage), "/app/hr-help/private/:id", "/app/hr-help/private/p1");
    await flush();
    expect(text()).toContain("A member named here can never read this again. Names the sender gave stay.");
    expect(text()).toContain("Ravi Sample (given by the sender)");
    expect(button("Remove Ravi Sample")).toBeUndefined();
    expect(button("Remove Asha Sample")).toBeTruthy();
    await click("Remove Asha Sample");
    await click("Save");
    const alerts = [...document.querySelectorAll('section[aria-label="Who it is about"] [role="alert"]')].map((e) => e.textContent);
    expect(alerts).toEqual(["The sender named this person, so the name stays."]);
  });

  it("keeps the people card and the dates card apart, each once", async () => {
    const errors = vi.spyOn(console, "error");
    const dates = { inquiryEndedOn: null, items: [{ key: "INQUIRY", on: "2027-03-01", done: false, overdue: false }] };
    serve({ "/private-cases/p1": { ...report, mine: false, about: { people: [], text: "" }, dates, can: { ...report.can, about: true, progress: true } } });
    mount(createElement(HrPrivateReportPage), "/app/hr-help/private/:id", "/app/hr-help/private/p1");
    await flush();
    expect(errors.mock.calls.filter((c) => String(c[0]).includes("same key"))).toEqual([]);
    errors.mockRestore();
  });

  it("has no Try again for a report that cannot be opened", async () => {
    get.mockRejectedValue(refusal(404, "HR_PRIVATE_NOT_FOUND", "Not found."));
    mount(createElement(HrPrivateReportPage), "/app/hr-help/private/:id", "/app/hr-help/private/x");
    await flush();
    expect(text()).toContain("This page was not found.");
    expect(button("Try again")).toBeUndefined();
  });
});

describe("pages somebody cannot use", () => {
  it("sends a person who works on no case to HR help", async () => {
    serve({ "/status": { entitled: { core: true }, enabled: { core: true } }, "/help/access": access });
    const router = mount(createElement(PeopleCasesPage), "/app/people/cases", "/app/people/cases");
    await flush();
    expect(router.state.location.pathname).toBe("/app/hr-help");
  });

  it("offers no new claim form while expenses are off", async () => {
    serve({ "/status": { entitled: { core: true }, enabled: { core: true } }, "/expenses/access": { expenses: false, hasClaims: false, pays: false, seesAll: false, configure: false } });
    const router = mount(createElement(ExpenseClaimPage), "/app/expenses/new", "/app/expenses/new");
    await flush();
    expect(router.state.location.pathname).toBe("/app/expenses");
  });
});

describe("expense claim", () => {
  const options = { currency: "INR", categories: [{ id: "hotel", name: "Hotel", limit: { per: "UNIT", amount: "4500" }, unit: "night", health: false, archived: false }], projects: [{ id: "pr1", name: "Orion billing", client: null }], fixedRates: [], receiptAbove: "500", windowDays: 60, lateRule: "WARN", readReceipt: false };
  const line = { id: "7d4a1c2e-1111-4222-8333-444455556666", date: "2026-12-16", categoryId: "hotel", category: { id: "hotel", name: "Hotel" }, amount: "4850.00", currency: "INR", units: "1", note: "", reason: "", billable: true, converted: "4850.00", receipts: [] };
  const claim = {
    id: "e1", code: "EXP-0001", title: "Client visit, Pune", person: null, project: { id: "pr1", name: "Orion billing" }, status: "DRAFT", currency: "INR", total: "4850.00", lines: 1, createdAt: "2026-12-17", submittedAt: null, waitingFor: null,
    version: 2, items: [line], rates: [], checks: [{ code: "OVER_LIMIT", lineId: line.id, message: "₹350.00 over the limit of ₹4,500.00 a night.", other: null }], billableTotal: "4850.00", approval: null, returned: null, payment: null,
    can: { edit: true, submit: true, withdraw: false, remove: true, returnToPerson: false }
  };

  it("asks for a title before the first receipt", async () => {
    serve({ "/expenses/options": options });
    mount(createElement(ExpenseClaimPage), "/app/expenses/new", "/app/expenses/new");
    await flush();
    expect(text()).toContain("New expense claim");
    await click("Add receipt");
    expect(text()).toContain("Enter a title.");
    expect(post).not.toHaveBeenCalled();
  });

  it("shows the check, asks why, saves with the reason and then sends", async () => {
    serve({ "/expenses/options": options, "/expenses/e1": claim });
    put.mockResolvedValue({ data: { ...claim, version: 3 } });
    post.mockImplementation(async (url: string) => {
      if (url.endsWith("/path")) return { data: { blocked: false, steps: [{ approver: "REPORTING_MANAGER", person: person("u2", "Meera Sample"), outcome: "ASK" }] } };
      throw refusal(422, "HR_EXPENSE_CHECKS", "Fix the items marked and send again.");
    });
    mount(createElement(ExpenseClaimPage), "/app/expenses/:id", "/app/expenses/e1");
    await flush();
    for (const words of ["Claim title", "Receipts", "Hotel, 1 night", "Over limit", "Why was the hotel over the limit?", "Bill to client", "Orion billing project budget", "Total", "Who will approve", "Your manager"]) expect(text()).toContain(words);
    expect(field("Claim title")?.value).toBe("Client visit, Pune");
    await setValue(field("Why was the hotel over the limit?"), "Nearest hotel was full.");
    await click("Send for approval");
    expect(put.mock.calls[0][1]).toMatchObject({ version: 2, lines: [{ reason: "Nearest hotel was full.", billable: true, amount: "4850.00" }] });
    expect(post).toHaveBeenCalledWith("/hr/expenses/e1/submit", { version: 3 });
    expect(text()).toContain("Fix the items marked and send again.");
  });

  it("does not ask who will approve again for a claim that was just sent", async () => {
    serve({ "/expenses/options": options, "/expenses/e1": claim });
    put.mockResolvedValue({ data: { ...claim, version: 3 } });
    const sent = { ...claim, version: 4, status: "PENDING", can: { ...claim.can, edit: false, submit: false, remove: false } };
    post.mockImplementation(async (url: string) => {
      if (url.endsWith("/path")) return { data: { blocked: false, steps: [] } };
      serve({ "/expenses/options": options, "/expenses/e1": sent });
      return { data: sent };
    });
    mount(createElement(ExpenseClaimPage), "/app/expenses/:id", "/app/expenses/e1");
    await flush();
    await setValue(field("Why was the hotel over the limit?"), "Nearest hotel was full.");
    await click("Send for approval");
    expect(post.mock.calls.filter(([url]) => String(url).endsWith("/path"))).toHaveLength(1);
  });

  it("takes a payer back to the pay page after sending a claim back, not to 'not found'", async () => {
    const approved = { ...claim, status: "APPROVED", checks: [], can: { edit: false, submit: false, withdraw: false, remove: false, returnToPerson: true } };
    serve({ "/expenses/e1": approved, "/expenses/options": options });
    post.mockImplementation(async () => {
      get.mockRejectedValue(refusal(404, "HR_EXPENSE_NOT_FOUND", "Not found."));
      return { data: { ...approved, status: "REJECTED" } };
    });
    const router = mount(createElement(ExpenseClaimPage), "/app/expenses/:id", "/app/expenses/e1");
    await flush();
    await setValue(field("What needs to be corrected?"), "Add the names.");
    await click("Send back");
    expect(router.state.location.pathname).toBe("/app/expenses/pay");
    expect(get.mock.calls.filter(([url]) => String(url).endsWith("/expenses/e1"))).toHaveLength(1);
  });

  it("removes a receipt by the claim and the receipt alone", async () => {
    const withReceipt = { ...claim, items: [{ ...line, receipts: [{ id: "rc1", name: "stay.pdf", sizeBytes: 10, mime: "application/pdf" }] }] };
    serve({ "/expenses/options": options, "/expenses/e1": withReceipt });
    post.mockResolvedValue({ data: { blocked: false, steps: [] } });
    del.mockResolvedValue({ data: claim });
    mount(createElement(ExpenseClaimPage), "/app/expenses/:id", "/app/expenses/e1");
    await flush();
    await click("Change Hotel, 16 Dec 2026");
    await click("Remove stay.pdf");
    expect(del).toHaveBeenCalledWith("/hr/expenses/e1/receipts/rc1");
  });

  const attach = async () => {
    const input = document.querySelector('input[type="file"]')!;
    Object.defineProperty(input, "files", { configurable: true, value: [new File(["%PDF-1.4"], "stay.pdf", { type: "application/pdf" })] });
    await act(async () => { input.dispatchEvent(new Event("change", { bubbles: true })); });
    await flush();
  };

  it("fills only the empty fields from a receipt and saves nothing by itself", async () => {
    serve({ "/expenses/options": { ...options, readReceipt: true }, "/expenses/e1": claim });
    post.mockImplementation(async (url: string) =>
      url.endsWith("/path") ? { data: { blocked: false, steps: [] } } : { data: { merchant: "Lakeview Inn", date: "2026-12-15", amount: "4850.00", currency: "USD", unclear: ["date"] } }
    );
    mount(createElement(ExpenseClaimPage), "/app/expenses/:id", "/app/expenses/e1");
    await flush();
    await click("Add receipt");
    await setValue(field("Amount"), "100");
    await attach();
    await click("Read from receipt");
    const call = post.mock.calls.find(([url]) => url === "/hr/expenses/e1/read-file")!;
    expect([...(call[1] as FormData).keys()]).toEqual(["data", "file"]);
    expect((call[1] as FormData).get("data")).toBe('{"categoryId":null}');
    expect(field("Amount").value).toBe("100");
    expect(field("Currency").value).toBe("INR");
    expect(field("Date").value).toBe("2026-12-15");
    expect(field("Note").value).toBe("Lakeview Inn");
    expect(text()).toContain("Unclear, please check");
    expect(put).not.toHaveBeenCalled();
  });

  it("says when a receipt could not be read and leaves the form usable; no helper while it is off", async () => {
    serve({ "/expenses/options": { ...options, readReceipt: true }, "/expenses/e1": claim });
    post.mockImplementation(async (url: string) => {
      if (url.endsWith("/path")) return { data: { blocked: false, steps: [] } };
      throw refusal(502, "HR_AI_FAILED", "The receipt could not be read.");
    });
    mount(createElement(ExpenseClaimPage), "/app/expenses/:id", "/app/expenses/e1");
    await flush();
    await click("Add receipt");
    await attach();
    await click("Read from receipt");
    expect(text()).toContain("The receipt could not be read.");
    expect(button("Add expense")?.hasAttribute("disabled")).toBe(false);
    act(() => root!.unmount());
    document.body.innerHTML = "";
    serve({ "/expenses/options": options, "/expenses/e1": claim });
    mount(createElement(ExpenseClaimPage), "/app/expenses/:id", "/app/expenses/e1");
    await flush();
    await click("Add receipt");
    await attach();
    expect(button("Read from receipt")).toBeUndefined();
  });

  const scanning = { ...options, readReceipt: true, categories: [...options.categories, { id: "medical", name: "Medical", limit: null, unit: null, health: true, archived: false }] };
  const read = { merchant: "Lakeview Inn", date: "2026-12-15", amount: "86.50", currency: "USD", unclear: ["date"] };
  const drafts = (items: unknown[]) => ({ items, total: items.length, page: 1 });
  const choose = async (name = "r.jpg") => {
    const picker = document.querySelector<HTMLInputElement>('input[type="file"]')!;
    Object.defineProperty(picker, "files", { value: [new File(["x"], name, { type: "image/jpeg" })], configurable: true });
    await act(async () => { picker.dispatchEvent(new Event("change", { bubbles: true })); });
    await flush();
  };

  it("a scan asks for the category, reads by itself, and fills only what the reader is sure of", async () => {
    serve({ "/expenses/options": scanning, "/hr/expenses": drafts([]) });
    post.mockResolvedValue({ data: read });
    const router = mount(createElement(ExpenseClaimPage), "/app/expenses/new", "/app/expenses/new?scan=1");
    await flush();
    expect(text()).toContain("Choose the category first.");
    await choose();
    expect(post).not.toHaveBeenCalled();
    await setValue(field("Category"), "hotel");
    expect(post.mock.calls.map(([url]) => url)).toEqual(["/hr/expenses/read-file"]);
    expect((post.mock.calls[0][1] as FormData).get("data")).toBe('{"categoryId":"hotel"}');
    expect([field("Amount").value, field("Currency").value, field("Date").value, field("Note").value]).toEqual(["86.50", "USD", "", "Lakeview Inn"]);
    expect(text()).toContain("Read from the receipt");
    expect(text()).toContain("Unclear, please check");
    // Giving up leaves no draft: nothing was made.
    await click("Cancel");
    expect(router.state.location.pathname).toBe("/app/expenses");
    expect(put).not.toHaveBeenCalled();
    expect(post).toHaveBeenCalledTimes(1);
  });

  it("does not give an amount the claim's currency when the receipt's is unsure", async () => {
    serve({ "/expenses/options": scanning, "/hr/expenses": drafts([]) });
    post.mockResolvedValue({ data: { ...read, unclear: ["currency"] } });
    mount(createElement(ExpenseClaimPage), "/app/expenses/new", "/app/expenses/new?scan=1");
    await flush();
    await setValue(field("Category"), "hotel");
    await choose();
    expect([field("Amount").value, field("Currency").value]).toEqual(["86.50", ""]);
  });

  it("says which currency the receipt is in when the amount was typed while it was read, and changes nothing by itself", async () => {
    serve({ "/expenses/options": scanning, "/hr/expenses": drafts([]) });
    let answer!: (value: unknown) => void;
    post.mockReturnValue(new Promise((resolve) => { answer = resolve; }));
    mount(createElement(ExpenseClaimPage), "/app/expenses/new", "/app/expenses/new?scan=1");
    await flush();
    await setValue(field("Category"), "hotel");
    await choose();
    await setValue(field("Amount"), "90");
    await act(async () => answer({ data: read }));
    await flush();
    expect([field("Amount").value, field("Currency").value]).toEqual(["90", "INR"]);
    expect(document.getElementById(field("Currency").getAttribute("aria-describedby")!)?.textContent).toBe("The receipt is in USD");
    await click("Use USD");
    expect([field("Amount").value, field("Currency").value]).toEqual(["90", "USD"]);
    expect(button("Use USD")).toBeUndefined();
  });

  it("does not read a health category, and keeps the photo for the claim", async () => {
    serve({ "/expenses/options": scanning, "/hr/expenses": drafts([]) });
    mount(createElement(ExpenseClaimPage), "/app/expenses/new", "/app/expenses/new?scan=1");
    await flush();
    await setValue(field("Category"), "medical");
    await choose();
    expect(post).not.toHaveBeenCalled();
    expect(text()).toContain("Receipts of this category can show health details, so AI does not read them.");
    expect([field("Amount").value, field("Date").value]).toEqual(["", ""]);
    expect(text()).toContain("r.jpg");
  });

  it("with AI off attaches the photo, says why, and makes the draft only when the expense is added", async () => {
    serve({ "/expenses/options": options, "/hr/expenses": drafts([]), "/expenses/e1": claim });
    post.mockImplementation(async (url: string) => ({ data: url.endsWith("/path") ? { blocked: false, steps: [] } : claim }));
    mount(createElement(ExpenseClaimPage), "/app/expenses/new", "/app/expenses/new?scan=1");
    await flush();
    await choose();
    expect(text()).toContain("The receipt is attached. AI reading is switched off, so type the details yourself.");
    expect(post).not.toHaveBeenCalled();
    await setValue(field("Category"), "hotel");
    await setValue(field("Date"), "2026-12-16");
    await setValue(field("Amount"), "900");
    await click("Add expense");
    expect(post.mock.calls[0][0]).toBe("/hr/expenses");
    expect((post.mock.calls[0][1] as { title: string }).title).toMatch(/^Receipts, /);
    expect(post.mock.calls[1][0]).toMatch(/^\/hr\/expenses\/e1\/lines\/.+\/receipts$/);
    expect(post.mock.calls.some(([url]) => String(url).endsWith("/submit"))).toBe(false);
  });

  it("asks which claim when a draft is open", async () => {
    serve({ "/expenses/options": scanning, "/hr/expenses": drafts([claim]), "/expenses/e1": claim });
    const router = mount(createElement(ExpenseClaimPage), "/app/expenses/new", "/app/expenses/new?scan=1");
    await flush();
    expect(text()).toContain("Choose the claim it goes on.");
    expect([...document.querySelectorAll("a")].map((a) => a.getAttribute("href"))).toEqual(expect.arrayContaining(["/app/expenses/new?scan=new", "/app/expenses/e1?scan=1"]));
    expect([post.mock.calls.length, router.state.location.pathname]).toEqual([0, "/app/expenses/new"]);
  });

  it("refuses an iPhone HEIC photo and a large one in words", () => {
    expect(receiptPhotoProblem({ name: "IMG_1.HEIC", size: 10 })).toBe(HEIC_HELP);
    expect(receiptPhotoProblem({ name: "big.jpg", size: 13 * 1024 * 1024 })).toContain("13.0 MB");
    expect(receiptPhotoProblem({ name: "ok.jpg", size: 10 })).toBeNull();
  });

  it("offers no editing when the claim may not be changed", async () => {
    serve({ "/expenses/options": options, "/expenses/e1": { ...claim, status: "PENDING", can: { edit: false, submit: false, withdraw: true, remove: false, returnToPerson: false } } });
    mount(createElement(ExpenseClaimPage), "/app/expenses/:id", "/app/expenses/e1");
    await flush();
    expect(text()).toContain("Waiting for approval");
    expect(button("Withdraw")).toBeTruthy();
    for (const label of ["Add receipt", "Save draft", "Send for approval", "Send back"]) expect(button(label)).toBeUndefined();
  });
});
