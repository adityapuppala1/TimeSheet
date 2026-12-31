// @vitest-environment jsdom
/** My salary (the reader's own approved results), its switch in the settings, and choosing a person without the People directory. */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, createElement, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { RouterProvider, createMemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HR_SALARY_NOT_CHECKED } from "@timesheet/shared";
import { HrSalarySettings } from "../../src/components/salary/HrSalarySettings";
import { SalaryItems } from "../../src/components/salary/SalaryItems";
import { SalaryPerson } from "../../src/components/salary/SalaryPerson";
import { isVisible, nav } from "../../src/components/Sidebar";
import { MySalaryMonthPage, MySalaryPage } from "../../src/pages/MySalary";
import { PeopleSalaryPage } from "../../src/pages/PeopleSalary";
import { PeopleSalaryResultPage } from "../../src/pages/PeopleSalaryResult";
import { PeopleSalaryRunPage } from "../../src/pages/PeopleSalaryRun";
import { PeopleSalarySetupPage } from "../../src/pages/PeopleSalarySetup";
import { useAuthStore } from "../../src/store/auth";

const get = vi.fn();
const put = vi.fn();
const post = vi.fn();
vi.mock("../../src/services/api", async (original) => ({
  ...(await original<typeof import("../../src/services/api")>()),
  api: { get: (...a: unknown[]) => get(...a), put: (...a: unknown[]) => put(...a), post: (...a: unknown[]) => post(...a), defaults: { baseURL: "/api" } },
  fileUrl: () => null
}));

let root: Root | undefined;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal("Request", class { url: string; signal: AbortSignal; method = "GET"; constructor(url: string, init?: { signal?: AbortSignal }) { this.url = url; this.signal = init?.signal as AbortSignal; } });
  get.mockReset();
  put.mockReset();
  signIn();
});
afterEach(() => {
  if (root) act(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = "";
});
/** Holds no permission: whoever works with salary may be an ordinary employee. */
const signIn = (role = "EMPLOYEE") => useAuthStore.setState({ user: { id: "me1", name: "Meera Test", role, permissions: [] } as never, hydrated: true } as never);
function mount(node: ReactElement, route = "/a", at = "/a") {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const router = createMemoryRouter([{ path: route, element: node }, { path: "*", element: createElement("p", null, "Another page") }], { initialEntries: [at] });
  const host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(createElement(QueryClientProvider, { client }, createElement(RouterProvider, { router }))));
}
const flush = async (ms = 5) => {
  for (let i = 0; i < 6; i++) await act(async () => { await new Promise((r) => setTimeout(r, ms)); });
};
const text = () => document.body.textContent ?? "";
const refuse = (status: number, code: string) => Object.assign(new Error(code), { isAxiosError: true, response: { status, data: { code, message: "This was not found." } } });
const serve = (routes: Record<string, unknown>) =>
  get.mockImplementation(async (url: string) => {
    if (!(url in routes)) throw refuse(404, "HR_SALARY_NOT_FOUND");
    if (routes[url] instanceof Error) throw routes[url];
    return { data: routes[url] };
  });
const click = async (label: string) => {
  const found = [...document.querySelectorAll("button")].find((b) => b.getAttribute("aria-label") === label || b.textContent?.trim() === label);
  expect(found, label).toBeTruthy();
  await act(async () => { found!.dispatchEvent(new MouseEvent("click", { bubbles: true })); });
  await flush();
};
const type = async (input: Element, value: string) => {
  await act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input) as object, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await flush(60);
};

const line = (code: string, label: string, amount: string, over: object = {}) => ({ code, label, amount, ...over });
const RESULT = {
  month: "2027-03",
  person: { id: "me1", name: "Meera Test", avatarUrl: null, active: true },
  state: "OK",
  trial: false,
  notChecked: HR_SALARY_NOT_CHECKED,
  refusal: null,
  figures: {
    earnings: [line("PAY:1", "Basic", "50000.00", { wageClass: "BASIC" }), line("ARREARS_2027-02", "For February", "100.00")],
    expenses: [], returned: [], deductions: [line("PF_EMPLOYEE", "PF", "1800.00")], employerCosts: [line("PF_EMPLOYER", "PF, employer", "1800.00")],
    gross: "50100.00", expensesTotal: "0.00", returnedTotal: "0.00", deductionsTotal: "1800.00", rounding: "0.00", netPay: "48300.00", owed: "0.00", owedReason: null, employerCostsTotal: "1800.00", taxNotTaken: "0.00", tooHigh: [], taxBasis: "New tax regime.", remarks: [], explanation: []
  },
  rules: [],
  engineVersion: 1
};

const STATUS = { entitled: { core: true, salary: true }, enabled: { core: true, salary: true } };

describe("the module isn't there", () => {
  const PAGES = [["runs", PeopleSalaryPage], ["set-up", PeopleSalarySetupPage], ["a run", PeopleSalaryRunPage], ["a result", PeopleSalaryResultPage], ["My salary", MySalaryPage], ["one month", MySalaryMonthPage]] as const;
  it("says so on every salary page, and asks for no figures", async () => {
    for (const [entitled, enabled, words] of [[false, false, "Salary and tax is not in your plan"], [true, false, "Salary and tax is switched off"]] as const) {
      for (const [name, page] of PAGES) {
        serve({ "/hr/status": { entitled: { core: true, salary: entitled }, enabled: { core: true, salary: enabled } } });
        get.mockClear();
        mount(createElement(page));
        await flush();
        expect(text(), name).toContain(words);
        expect(document.querySelector("[aria-busy=true]"), name).toBeNull();
        expect(get.mock.calls, name).toEqual([["/hr/status"]]);
        act(() => root?.unmount());
        document.body.innerHTML = "";
      }
    }
  });
  it("offers to try again when even that can't be asked", async () => {
    serve({ "/hr/status": refuse(500, "X") });
    mount(createElement(PeopleSalaryPage));
    await flush();
    expect(document.querySelector("[aria-busy=true]")).toBeNull();
    expect([...document.querySelectorAll("button")].map((b) => b.textContent).join()).toMatch(/again/i);
  });
});

describe("My salary", () => {
  it("lists the approved months under the notice, and asks for nobody", async () => {
    serve({ "/hr/status": STATUS, "/hr/salary/me": { notChecked: HR_SALARY_NOT_CHECKED, months: [{ month: "2027-03", netPay: "48300.00", paidOn: "2027-04-05" }] } });
    mount(createElement(MySalaryPage));
    await flush();
    for (const words of ["March 2027", "48,300", "Paid on 5 Apr 2027", HR_SALARY_NOT_CHECKED, "not a payslip"]) expect(text()).toContain(words);
    expect(document.querySelector('a[href="/app/my-salary/2027-03"]')?.getAttribute("aria-label")).toBe("Open your salary for March 2027");
    expect(get.mock.calls).toEqual([["/hr/status"], ["/hr/salary/me"], ["/hr/salary/me/payslips"]]);
  });

  it("says who to ask when it is closed, for an External account too, and what an empty list means", async () => {
    for (const [status, code] of [[404, "HR_SALARY_NOT_FOUND"], [403, "HRMS_MODULE_OFF"], [409, "NOT_AN_EMPLOYEE"]] as const) {
      serve({ "/hr/status": STATUS, "/hr/salary/me": refuse(status, code) });
      mount(createElement(MySalaryPage));
      await flush();
      expect(text(), code).toContain("Your company has not shared any here yet");
      act(() => root?.unmount());
      document.body.innerHTML = "";
    }
    serve({ "/hr/status": STATUS, "/hr/salary/me": { notChecked: null, months: [] } });
    mount(createElement(MySalaryPage));
    await flush();
    expect(text()).toContain("No approved month yet");
    expect(text()).not.toContain(HR_SALARY_NOT_CHECKED);
  });

  it("shows one month with the class of each pay line, in words to the reader, without a button that changes anything", async () => {
    serve({ "/hr/status": STATUS, "/hr/salary/me/2027-03": RESULT });
    mount(createElement(MySalaryMonthPage), "/app/my-salary/:month", "/app/my-salary/2027-03");
    await flush();
    for (const words of ["My salary, March 2027", "Class: Basic pay", "Not taken from you.", HR_SALARY_NOT_CHECKED, "48,300"]) expect(text()).toContain(words);
    for (const words of ["Restricted", "Not taken from the person", "Class: undefined"]) expect(text()).not.toContain(words);
    expect(document.querySelectorAll("button, input, select")).toHaveLength(0);
  });

  it("shows nothing of a month that isn't there", async () => {
    serve({ "/hr/status": STATUS });
    mount(createElement(MySalaryMonthPage), "/app/my-salary/:month", "/app/my-salary/2027-04");
    await flush();
    expect(text()).toContain("There is no result to show");
  });

  it("is in the menu only when the server says there is something of one's own", () => {
    const item = nav.find((n) => n.to === "/app/my-salary")!;
    const seen = (salaryOwn?: boolean) => isVisible(item, { role: "EMPLOYEE", permissions: [] }, undefined, false, false, false, { entitled: true, enabled: true, salaryOwn });
    expect([item.section, seen(), seen(false), seen(true)]).toEqual(["My space", false, false, true]);
  });
});

describe("the switch", () => {
  it("is off at first, and a super admin's choice is sent with the names", async () => {
    signIn("SUPER_ADMIN");
    const named = { version: 3, prepareIds: [], approveIds: [], setupIds: [], viewIds: [], proofIds: [], fileIds: [], keepYears: null, peopleSeeOwn: false, people: [] };
    serve({ "/hr/status": { entitled: { core: true, salary: true }, enabled: { core: true, salary: true } }, "/hr/salary/access": { prepare: false, approve: false, setup: false, view: false, own: false, notChecked: null }, "/hr/salary/setup/access": named });
    put.mockResolvedValue({ data: { ...named, version: 4, peopleSeeOwn: true } });
    mount(createElement(HrSalarySettings, { readOnly: false }));
    await flush();
    const toggle = document.getElementById("salary-people-see-own")!;
    expect([toggle.getAttribute("role"), toggle.getAttribute("aria-checked")]).toEqual(["switch", "false"]);
    expect(text()).toContain("People can see their own results");
    expect(text()).not.toContain(HR_SALARY_NOT_CHECKED);
    await act(async () => { toggle.click(); });
    await click("Save");
    expect(put).toHaveBeenCalledWith("/hr/salary/setup/access", expect.objectContaining({ version: 3, peopleSeeOwn: true }));
  });
});

describe("the names", () => {
  it("say which of them is an External account", async () => {
    signIn("SUPER_ADMIN");
    const person = (id: string, name: string, external: boolean) => ({ id, name, avatarUrl: null, active: true, external });
    serve({ "/hr/status": STATUS, "/hr/salary/access": { prepare: false, approve: false, setup: false, view: false, own: false, notChecked: null }, "/hr/salary/setup/access": { version: 3, prepareIds: ["u2", "x1"], approveIds: ["u2"], setupIds: [], viewIds: [], proofIds: [], fileIds: [], keepYears: null, peopleSeeOwn: false, people: [person("u2", "Asha Sample", false), person("x1", "Otto Outside", true)] } });
    mount(createElement(HrSalarySettings, { readOnly: false }));
    await flush();
    const said = [...document.querySelectorAll("p")].map((p) => p.textContent).filter((t) => t?.includes("External"));
    expect(said).toEqual(["Otto Outside: External account, so somebody outside the company sees people's salary here."]);
  });
});

describe("choosing a person", () => {
  it("asks the salary list, not the People directory, and says when more match", async () => {
    const picked = vi.fn();
    serve({ "/hr/salary/people": { items: [{ id: "u2", name: "Asha Sample", employeeCode: "E-7", jobTitle: "Designer" }], total: 30, page: 1 } });
    mount(createElement(SalaryPerson, { value: null, onChange: picked }));
    await type(document.querySelector("input[type=search]")!, "ash");
    await flush(60);
    expect(get.mock.calls).toEqual([["/hr/salary/people", { params: { q: "ash" } }]]);
    expect(text()).toContain("E-7 · Designer");
    expect(text()).toContain("More people match");
    await act(async () => { [...document.querySelectorAll("button")].find((b) => b.textContent?.startsWith("Asha Sample"))!.click(); });
    expect(picked).toHaveBeenCalledWith({ id: "u2", name: "Asha Sample" });
  });
});

describe("the lists", () => {
  it("shows a payment's class and turns the pages", async () => {
    const item = (i: number) => ({ id: `i${i}`, kind: "ONE_OFF", person: { id: "u2", name: "Asha Sample" }, month: "2027-03", state: "ACTIVE", version: 1, label: `Bonus ${i}`, amount: "10.00", open: "10.00", instalment: null, yearlyInterestPercent: null, ground: null, agreement: "Letter", wageClass: i === 1 ? "BONUS_BY_LAW" : null, history: [], enteredBy: null });
    get.mockImplementation(async (_url: string, config: { params: { page: string } }) => ({ data: { items: config.params.page === "1" ? [item(1), item(2)] : [item(3)], total: 51, page: Number(config.params.page) } }));
    mount(createElement(SalaryItems, { mayPrepare: false }));
    await flush();
    expect(text()).toContain("class Bonus required by law");
    expect(text()).toContain("no class yet");
    expect(text()).toContain("Page 1 of 2");
    await click("Next");
    expect(text()).toContain("Bonus 3");
    expect(get).toHaveBeenLastCalledWith("/hr/salary/loans", { params: { page: "2" } });
  });

  it("the set-up names the pay lines without a class and opens everybody's entries only when asked", async () => {
    const setup = { month: "2027-03", notChecked: null, missing: [], suggested: {}, entries: [], peopleWithout: [], peopleWithoutTotal: 0, legal: null, legalStates: [], setupHint: null };
    serve({
      "/hr/status": { entitled: { core: true, salary: true }, enabled: { core: true, salary: true } },
      "/hr/salary/access": { prepare: false, approve: false, setup: true, view: false, own: false, notChecked: null },
      "/hr/salary/setup": setup,
      "/hr/salary/rules": { rules: [], approval: null, lastCheckOn: null },
      "/hr/salary/pay-lines": { month: "2027-03", items: [{ name: "Basic", wageClass: "BASIC", waits: false }, { name: "Travel", wageClass: null, waits: false }] },
      "/hr/salary/setup/people": { items: [{ id: "e1", kind: "PERSON", subject: "me1", name: "Meera Test", userId: "me1", fromMonth: "2027-01", state: "APPROVED", values: null, proposedBy: null, proposedAt: "2027-01-01T00:00:00.000Z", decidedBy: null, decidedAt: null, note: "", can: { decide: false, withdraw: false } }], total: 1, page: 1 }
    });
    mount(createElement(PeopleSalarySetupPage));
    await flush();
    const lines = [...document.querySelectorAll('ul[aria-label="Pay lines and their class"] > li')].map((li) => li.textContent);
    expect(lines).toEqual(["TravelNo class yetGive it a class", "BasicClass: Basic pay"]);
    const asked = () => get.mock.calls.filter(([url]) => url === "/hr/salary/setup/people").length;
    expect(asked()).toBe(0);
    await click("Show everybody's entries");
    expect(asked()).toBe(1);
    expect(text()).toContain("Hidden: your own facts.");
  });

  it("in the set-up the focus stays at the step whose button has gone with the answer", async () => {
    const setup = (entries: object[]) => ({ month: "2027-03", notChecked: null, missing: [], suggested: {}, entries, peopleWithout: [], peopleWithoutTotal: 0, legal: null, legalStates: [], setupHint: null });
    const all = {
      "/hr/status": { entitled: { core: true, salary: true }, enabled: { core: true, salary: true } },
      "/hr/salary/access": { prepare: false, approve: false, setup: true, view: false, own: false, notChecked: null },
      "/hr/salary/rules": { rules: [], approval: null, lastCheckOn: null },
      "/hr/salary/pay-lines": { month: "2027-03", items: [] }
    };
    const waiting = { id: "e1", kind: "PART", subject: "Statutory bonus", name: "Statutory bonus", userId: null, fromMonth: "2027-03", state: "WAITING", values: { wageClass: "BONUS_BY_LAW" }, proposedBy: null, proposedAt: "2027-01-01T00:00:00.000Z", decidedBy: null, decidedAt: null, note: "", can: { decide: false, withdraw: true } };
    serve({ ...all, "/hr/salary/setup": setup([waiting]) });
    post.mockImplementation(async () => {
      serve({ ...all, "/hr/salary/setup": setup([]) });
      return { data: {} };
    });
    mount(createElement(PeopleSalarySetupPage));
    await flush();
    const withdraw = [...document.querySelectorAll("button")].find((b) => b.textContent === "Withdraw")!;
    withdraw.focus();
    await click(withdraw.getAttribute("aria-label")!);
    await act(async () => { await new Promise((r) => setTimeout(r, 90)); });
    await flush();
    expect([...document.querySelectorAll("button")].some((b) => b.textContent === "Withdraw")).toBe(false);
    expect((document.activeElement as HTMLElement).dataset.setupKind).toBe("PART");
  });
});
