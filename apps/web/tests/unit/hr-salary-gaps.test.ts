// @vitest-environment jsdom
/** What a live check of the salary module found: whose share is paid out, what waits, who has to approve, and what a screen asks first. */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, createElement, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { RouterProvider, createMemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HR_SALARY_APPROVAL_ENDED, hrSalaryEntryInputSchema, type HrSalaryCorrectionView } from "@timesheet/shared";
import { HrSalarySettings } from "../../src/components/salary/HrSalarySettings";
import { ReturnedSheet } from "../../src/components/salary/ReturnedSheet";
import { FoldList } from "../../src/components/salary/salary-ui";
import { SalaryItems } from "../../src/components/salary/SalaryItems";
import { SetupEntryForm } from "../../src/components/salary/SetupEntryForm";
import { useHrWrite } from "../../src/components/joining/use-hr-write";
import { entryLines, nextStep, refusedOfMine, returnedPlan, typedPaise } from "../../src/lib/hr-salary";
import { payrollApprovalOf } from "../../src/lib/platform-console";
import { ExpensesPayPage } from "../../src/pages/Expenses";
import { MySalaryMonthPage } from "../../src/pages/MySalary";
import { PeopleSalaryPage } from "../../src/pages/PeopleSalary";
import { PeopleSalaryRunPage } from "../../src/pages/PeopleSalaryRun";
import { PlatformPayrollRulesPage } from "../../src/pages/platform-admin/PayrollRules";
import { reasonRequirementFor } from "../../src/services/platform-reason";
import { useAuthStore } from "../../src/store/auth";
import { usePlatformAdminAuthStore } from "../../src/store/platform-admin-auth";

const get = vi.fn();
const post = vi.fn();
const put = vi.fn();
vi.mock("../../src/services/api", async (original) => ({
  ...(await original<typeof import("../../src/services/api")>()),
  api: { get: (...a: unknown[]) => get(...a), put: (...a: unknown[]) => put(...a), post: (...a: unknown[]) => post(...a), defaults: { baseURL: "/api" } },
  fileUrl: () => null
}));
const rules = vi.hoisted(() => ({ list: vi.fn(), takeBackApproval: vi.fn(), enter: vi.fn() }));
vi.mock("../../src/services/payroll-rules-api", () => ({ PAYROLL_RULES_KEY: ["rules"], payrollRulesApi: rules }));

let root: Root | undefined;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal("Request", class { url: string; signal: AbortSignal; method = "GET"; constructor(url: string, init?: { signal?: AbortSignal }) { this.url = url; this.signal = init?.signal as AbortSignal; } });
  for (const fn of [get, post, put, rules.list, rules.takeBackApproval, rules.enter]) fn.mockReset();
  signIn();
});
afterEach(() => {
  if (root) act(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = "";
});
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
/** The last one: a sheet stands after the page it was opened from. */
const button = (label: string) => [...document.querySelectorAll("button")].filter((b) => (b.getAttribute("aria-label") ?? b.textContent?.trim()) === label).at(-1);
const click = async (label: string) => {
  expect(button(label), label).toBeTruthy();
  await act(async () => { button(label)!.click(); });
  await flush();
};
const field = (label: string) => {
  const found = [...document.querySelectorAll("label")].find((l) => l.textContent?.trim().startsWith(label));
  expect(found, label).toBeTruthy();
  return (document.getElementById(found!.htmlFor) ?? found!.querySelector("input")) as HTMLInputElement;
};
const type = async (input: Element, value: string) => {
  await act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input) as object, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await flush(60);
};
const serve = (routes: Record<string, unknown>) =>
  get.mockImplementation(async (url: string) => {
    if (!(url in routes)) throw Object.assign(new Error(url), { isAxiosError: true, response: { status: 404, data: { code: "HR_SALARY_NOT_FOUND", message: "This was not found." } } });
    return { data: routes[url] };
  });
const facts = (label: string) => [...document.querySelectorAll(`[aria-label="${label}"]`)].map((l) => l.textContent).join("|");
const STATUS = { entitled: { core: true, salary: true, expenses: true }, enabled: { core: true, salary: true, expenses: true } };

/* ---------- Whose share ---------- */

const own = { code: "PF_EMPLOYEE", label: "Provident fund, own share", amount: "1800.00", share: "OWN" as const };
const company = { code: "PF_EMPLOYER_ALL", label: "Provident fund, employer's share", amount: "1800.00", share: "EMPLOYER" as const };
const row = { id: "c1", version: 4, person: { id: "u2", name: "Asha Sample" }, forMonth: "2027-01", stillTooHigh: [own, company] } as unknown as HrSalaryCorrectionView;
const sheet = (patch: object = {}) => {
  const onSubmit = vi.fn();
  mount(createElement(ReturnedSheet, { row, saving: false, problem: null, onClose: vi.fn(), onSubmit, ...patch }));
  return onSubmit;
};

describe("recording what an authority gave back", () => {
  it("adds up exactly, and only the person's own share is theirs", () => {
    expect([typedPaise("1,800.5"), typedPaise("₹ 0.05"), typedPaise("1.234"), typedPaise("ten"), typedPaise("")]).toEqual([180050n, 5n, null, null, null]);
    expect(returnedPlan([own, company], { PF_EMPLOYEE: "1800", PF_EMPLOYER_ALL: "99.95" })).toEqual({ lines: [{ code: "PF_EMPLOYEE", amount: "1800.00" }, { code: "PF_EMPLOYER_ALL", amount: "99.95" }], person: 180000n, company: 9995n, problems: {} });
    // A line without a known share is never promised to the person.
    expect(returnedPlan([{ code: "X", label: "Something", amount: "5.00" }], { X: "5" }).person).toBe(0n);
    expect(Object.keys(returnedPlan([own], { PF_EMPLOYEE: "1800.01" }).problems)).toEqual(["PF_EMPLOYEE"]);
  });

  it("keeps the two shares apart, says who gets what, and records only after a second yes", async () => {
    const onSubmit = sheet();
    await flush();
    expect([...document.querySelectorAll("legend")].map((l) => l.textContent)).toEqual(["Own share of Asha Sample", "Employer's share"]);
    expect(text()).toContain("Nothing of it is paid to Asha Sample.");
    expect(facts("Who gets what")).toMatch(/To Asha Sample, with the next approved run.*1,800.*To the company.*1,800/);
    await type(field("Provident fund, employer's share"), "500");
    expect(facts("Who gets what")).toMatch(/To the company.*500/);
    await click("Check and record");
    expect(text()).toContain("Say how you know.");
    expect(onSubmit).not.toHaveBeenCalled();
    await type(field("How you know"), "Refund 77");
    await click("Check and record");
    expect(onSubmit).not.toHaveBeenCalled();
    expect(text()).toContain("Record this?");
    expect(facts("Who gets what")).toMatch(/To Asha Sample.*1,800.*To the company.*500/);
    await click("Yes, record it");
    expect(onSubmit).toHaveBeenCalledWith({ version: 4, lines: [{ code: "PF_EMPLOYEE", amount: "1800.00" }, { code: "PF_EMPLOYER_ALL", amount: "500.00" }], note: "Refund 77" });
  });

  it("goes back with everything typed, and says beside the field what is too much", async () => {
    const onSubmit = sheet();
    await flush();
    await type(field("How you know"), "Refund 77");
    await type(field("Provident fund, own share"), "1800.01");
    await click("Check and record");
    expect(text()).toContain("At most ₹1,800 lies too high here.");
    expect(text()).not.toContain("Record this?");
    await type(field("Provident fund, own share"), "");
    await click("Check and record");
    expect(facts("Who gets what")).toMatch(/To Asha Sample, with the next approved run₹0/);
    await click("Cancel");
    expect([field("Provident fund, own share").value, field("Provident fund, employer's share").value, field("How you know").value]).toEqual(["", "1800.00", "Refund 77"]);
    expect(onSubmit).not.toHaveBeenCalled();
  });
});

/* ---------- A run ---------- */

const RUN = {
  id: "r1", month: "2027-03", state: "READY", trial: true, notChecked: null, approvalEnded: null, version: 3, seen: 3, fingerprint: "f", startedBy: { id: "me1", name: "Meera Test" }, sentBy: null, approvedBy: null, approvedAt: null,
  paidOn: null, reference: "", payBy: [], attendanceVersion: 1, done: 0, total: 0, stopped: null, outOfDate: false, sentBackReason: null, blockers: [], legal: null,
  counts: { OK: 1, REFUSED: 2, LEFT_OUT: 1 }, totals: null, refused: [{ userId: "a", name: "Asha Sample", reason: "No bank facts.", code: "X" }, { userId: "b", name: "Bela Sample", reason: "No state.", code: "X" }, { userId: "me1", name: "Meera Test", reason: "Your own.", code: "OWN" }],
  closed: [], undecided: [], leftOut: [{ userId: "z", name: "Zoya Sample", reason: "Paid elsewhere", waits: "OUT" }], unusual: [], rules: [],
  can: { calculate: true, send: false, approve: false, sendBack: false, markPaid: false, discard: true }
};
const openRun = async (patch: object = {}) => {
  serve({ "/hr/status": STATUS, "/hr/salary/access": { prepare: true, approve: false, setup: false, view: false, own: false, notChecked: null }, "/hr/salary/runs/r1": { ...RUN, ...patch } });
  mount(createElement(PeopleSalaryRunPage), "/runs/:id", "/runs/r1");
  await flush();
};

describe("a run", () => {
  it("leaves several people out with one reason, never the reader, and shows what waits", async () => {
    await openRun();
    expect(text()).toContain("Left out, work out again to apply");
    expect(button("Leave Meera Test out")).toBeUndefined();
    await click("Choose all");
    expect(text()).toContain("2 of 2 chosen.");
    await click("Leave out chosen");
    post.mockResolvedValue({ data: { ...RUN, refused: [], leftOut: [] } });
    await type(field("Why"), "Paid by the other company");
    await click("Leave out");
    expect(post).toHaveBeenCalledWith("/hr/salary/runs/r1/leave-out", { seen: 3, userIds: ["a", "b"], note: "Paid by the other company" });
  });

  it("says which rules nobody here can approve, and offers no calculation", async () => {
    await openRun({ legal: "Provident fund is not approved. The owner of the platform has to approve them; nobody in this workspace can.", can: { ...RUN.can, calculate: false } });
    expect(text()).toContain("nobody in this workspace can");
    expect(button("Work out")).toBeUndefined();
  });

  it("names unchecked tax claims as a flag, and says why this approver can't approve", async () => {
    const barred = "This run has something about your own pay that somebody else must look at: a payment made once, a loan, a recovery, a correction, tax claims nobody has checked or an unusual change. Another approver is needed.";
    await openRun({ state: "SENT", approveBarred: barred, totals: { people: 1, gross: "1.00", deductions: "0.00", expenses: "0.00", netPay: "1.00", employerCosts: "0.00", owed: "0.00", byCode: [] }, unusual: [{ userId: "a", name: "Asha Sample", flag: "CLAIMS_UNCHECKED", reasons: ["A claim counts before anybody checked it."], note: null }] });
    for (const words of ["Asha Sample: Tax claims count that nobody has checked", "A claim counts before anybody checked it.", barred]) expect(text()).toContain(words);
    expect(button("Approve…")).toBeUndefined();
  });

  it("says why March can't be worked out and who can solve it", async () => {
    const march = "The salary of March 2027 is paid in April 2027, in another tax year. No approved legal rule says which of the two years its tax belongs to, so it can't be worked out yet. Missing: Tax year of pay (all of India). The owner of the platform has to approve it.";
    await openRun({ legal: march, can: { ...RUN.can, calculate: false } });
    expect(text()).toContain(march);
    expect(button("Work out")).toBeUndefined();
  });

  it("says why February can't be worked out yet", async () => {
    const february = "The salary of March 2027 is paid in April 2027, in another tax year, and no approved legal rule says which of the two years its tax belongs to. Without the answer February 2027 can't be worked out: it may be the last salary of its tax year, and then all the tax that is left is due.";
    await openRun({ month: "2027-02", legal: february, can: { ...RUN.can, calculate: false } });
    expect(text()).toContain(february);
    expect(button("Work out")).toBeUndefined();
  });

  it("shows both reasons of a last pay", async () => {
    const [left, paid] = ["The last working day is 20 March 2027.", "The tax follows the payment in April 2027. If this person is paid before that month, the tax belongs to the tax year before: leave the person out and let a payroll professional work it out."];
    await openRun({ totals: { people: 1, gross: "1.00", deductions: "0.00", expenses: "0.00", netPay: "1.00", employerCosts: "0.00", owed: "0.00", byCode: [] }, unusual: [{ userId: "a", name: "Asha Sample", flag: "LAST_PAY", reasons: [left, paid], note: null }] });
    expect(text()).toContain(`${left} ${paid}`);
  });

  it("puts the server's sentence beside a payment date it won't record", async () => {
    const why = "This salary was worked out for a payment in March 2027, and 2 April 2027 lies in another tax year.";
    await openRun({ state: "APPROVED", can: { ...RUN.can, markPaid: true } });
    await click("Record payment");
    await type(field("Paid on"), "2027-04-02");
    await type(field("Reference of the payment"), "Bank 7");
    post.mockRejectedValue(Object.assign(new Error("x"), { isAxiosError: true, response: { status: 409, data: { code: "HR_SALARY_STATE", message: why } } }));
    await click("Record");
    await flush(20);
    const date = field("Paid on");
    expect(date.getAttribute("aria-invalid")).toBe("true");
    expect(document.getElementById(date.getAttribute("aria-describedby")!.split(" ")[0])!.textContent).toBe(why);
    expect(document.querySelector("[role=dialog]")!.textContent!.split(why)).toHaveLength(2);
    await type(date, "2027-03-31");
    expect(text()).not.toContain(why);
  });

  it("moves the focus to what comes next after Work out", async () => {
    await openRun();
    post.mockResolvedValue({ data: { ...RUN, state: "CALCULATING" } });
    await click("Work out");
    await flush(20);
    expect(document.activeElement?.getAttribute("aria-label")).toBe("What happens next");
  });

  it("leaves the focus on Start run when the month is refused", async () => {
    serve({ "/hr/status": STATUS, "/hr/salary/access": { prepare: true, approve: false, setup: false, view: false, own: false, notChecked: null }, "/hr/salary/runs": { items: [] } });
    mount(createElement(PeopleSalaryPage));
    await flush();
    let answer!: (error: unknown) => void;
    post.mockReturnValue(new Promise((_, reject) => { answer = reject; }));
    button("Start run")!.focus();
    await click("Start run");
    const pressed = button("Starting…")!;
    expect([pressed.disabled, pressed.getAttribute("aria-disabled")]).toEqual([false, "true"]);
    await click("Starting…");
    expect(post).toHaveBeenCalledTimes(1);
    await act(async () => answer(Object.assign(new Error("x"), { isAxiosError: true, response: { status: 409, data: { code: "HR_SALARY_STATE", message: "That month is not locked." } } })));
    await flush();
    expect(text()).toContain("That month is not locked.");
    expect(document.activeElement).toBe(button("Start run"));
  });

  it.each([
    ["approving", { state: "SENT", trial: false, can: { ...RUN.can, approve: true } }, "Approve…", "approve"],
    ["recording the payment", { state: "APPROVED", trial: false, can: { ...RUN.can, markPaid: true } }, "Record payment", "paid"]
  ])("moves the focus to what comes next after %s", async (_what, patch, opens, kind) => {
    await openRun({ ...patch, totals: { people: 1, gross: "1.00", deductions: "0.00", expenses: "0.00", netPay: "1.00", employerCosts: "0.00", owed: "0.00", byCode: [] } });
    post.mockResolvedValue({ data: { ...RUN, state: "PAID", can: {} } });
    button(opens)!.focus();
    await click(opens);
    if (kind === "paid") {
      await type(field("Paid on"), "2027-04-02");
      await type(field("Reference of the payment"), "Bank 7");
      await click("Record");
    } else {
      await act(async () => { document.querySelector<HTMLElement>("[role=dialog] [role=checkbox], [role=dialog] input[type=checkbox]")!.click(); });
      await click("Approve these figures");
    }
    await flush(20);
    expect(post).toHaveBeenCalledTimes(1);
    expect(document.activeElement?.getAttribute("aria-label")).toBe("What happens next");
  });

  it("tells an old trial to be worked out again once the rules are approved", () => {
    expect(nextStep({ state: "READY", trial: true }, true).next).toMatch(/^Work it out again/);
    expect(nextStep({ state: "READY", trial: true }, false).next).toBe("Compare the trial");
  });

  it("folds a long list", async () => {
    mount(createElement(FoldList, { label: "Left out", rows: Array.from({ length: 23 }, (_, i) => createElement("li", { key: i }, `P${i}`)) }));
    expect(document.querySelectorAll("li")).toHaveLength(10);
    await click("Show all 23");
    expect(document.querySelectorAll("li")).toHaveLength(23);
  });
});

/* ---------- A month whose approval has ended ---------- */

describe("an approved month", () => {
  it("is no trial afterwards, for the person either", async () => {
    const figures = { earnings: [], expenses: [], returned: [], deductions: [own], employerCosts: [company], gross: "0.00", expensesTotal: "0.00", returnedTotal: "0.00", deductionsTotal: "0.00", rounding: "0.00", netPay: "0.00", owed: "0.00", owedReason: null, employerCostsTotal: "0.00", taxNotTaken: "0.00", tooHigh: [own, company], taxBasis: "", remarks: [], explanation: [] };
    serve({ "/hr/status": STATUS, "/hr/salary/me/2027-03": { month: "2027-03", person: null, state: "OK", trial: false, notChecked: null, approvalEnded: HR_SALARY_APPROVAL_ENDED, refusal: null, figures, rules: [], engineVersion: 5 } });
    mount(createElement(MySalaryMonthPage), "/app/my-salary/:month", "/app/my-salary/2027-03");
    await flush();
    expect(text()).toContain(HR_SALARY_APPROVAL_ENDED);
    expect(text()).not.toMatch(/trial/i);
    expect(text()).toContain("Only your own share is paid back to you");
    expect(text()).toContain("Paid by the company on top of the pay.");
  });
});

/* ---------- Forms ---------- */

describe("the forms", () => {
  it("ask in which month the salary is paid, and say what it means for March", async () => {
    const onSave = vi.fn();
    mount(createElement(SetupEntryForm, { seed: { kind: "POLICY", policy: "PAY_DAY" }, month: "2027-03", payLines: [], saving: false, problem: null, onClose: vi.fn(), onSave }));
    await flush();
    const month = field("Paid in") as unknown as HTMLSelectElement;
    expect(month.value).toBe("NEXT_MONTH");
    expect(text()).toContain("The salary of March is paid in April, in the next tax year.");
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(month, "SAME_MONTH");
      month.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(text()).toContain("The salary of March is paid in March, in the same tax year.");
    await type(field("Day of the same month"), "28");
    await click("Send for approval");
    expect(onSave.mock.calls[0][0]).toMatchObject({ values: { day: 28, paidIn: "SAME_MONTH" } });
    expect(entryLines({ kind: "POLICY", subject: "PAY_DAY", values: { day: 28, paidIn: "SAME_MONTH", states: [] } } as never)).toEqual(["Day 28 of the same month"]);
  });
  it("say that the tax year of earlier pay can begin with March", async () => {
    mount(createElement(SetupEntryForm, { seed: { kind: "PERSON", person: { id: "11111111-1111-4111-8111-111111111111", name: "Asha Sample" } }, month: "2027-03", payLines: [], saving: false, problem: null, onClose: vi.fn(), onSave: vi.fn() }));
    await flush();
    expect(text()).toContain("Where the legal rule follows the day of payment, it begins with the salary of March.");
  });
  it("name an empty number in plain words", async () => {
    const onSave = vi.fn();
    mount(createElement(SetupEntryForm, { seed: { kind: "POLICY", policy: "PAY_DAY" }, month: "2027-03", payLines: [], saving: false, problem: null, onClose: vi.fn(), onSave }));
    await flush();
    await type(field("Day of the next month"), "");
    await click("Send for approval");
    expect(text()).toContain("Enter a whole number from 1 to 28.");
    expect(text()).not.toMatch(/expected|NaN|Invalid/);
    expect(onSave).not.toHaveBeenCalled();
  });
  it("refuse a person with neither a provident fund nor a reason", async () => {
    mount(createElement(SetupEntryForm, { seed: { kind: "PERSON", person: { id: "11111111-1111-4111-8111-111111111111", name: "Asha Sample" } }, month: "2027-03", payLines: [], saving: false, problem: null, onClose: vi.fn(), onSave: vi.fn() }));
    await flush();
    await click("Send for approval");
    expect(text()).toContain("say why the person is not a member of the provident fund");
    expect(field("Why not a member").getAttribute("aria-invalid")).toBe("true");
    expect(hrSalaryEntryInputSchema.safeParse({}).success).toBe(false);
  });
  it("say that the person reads the name of a loan", async () => {
    serve({ "/hr/salary/loans": { items: [], total: 0, page: 1 } });
    mount(createElement(SalaryItems, { mayPrepare: true }));
    await flush();
    await click("Add a loan");
    expect(text()).toContain("The person can read this name.");
  });
  it("keep a refused entry in sight of who wrote it, until a new one takes its place", () => {
    const entry = (over: object) => ({ kind: "POLICY", subject: "NET_PAY", state: "REJECTED", proposedBy: { id: "me1" }, proposedAt: "2027-01-01", ...over }) as never;
    expect(refusedOfMine([entry({})], "me1")).toHaveLength(1);
    expect(refusedOfMine([entry({})], "u2")).toHaveLength(0);
    expect(refusedOfMine([entry({}), entry({ state: "WAITING", proposedAt: "2027-01-02" })], "me1")).toHaveLength(0);
  });
  it("offer an outside accountant for a right, marked as External", async () => {
    signIn("SUPER_ADMIN");
    serve({
      "/hr/status": STATUS,
      "/hr/salary/access": { prepare: false, approve: false, setup: false, view: false, own: false, notChecked: null },
      "/hr/salary/setup/access": { version: 3, prepareIds: [], approveIds: [], setupIds: [], viewIds: [], proofIds: [], fileIds: [], keepYears: null, peopleSeeOwn: false, people: [] },
      "/hr/salary/setup/access/people": { items: [{ id: "x1", name: "Otto Outside", employeeCode: null, jobTitle: null, external: true }], total: 1, page: 1 }
    });
    mount(createElement(HrSalarySettings, { readOnly: false }));
    await flush();
    await type(document.querySelector("input[type=search]")!, "otto");
    await flush(60);
    const found = [...document.querySelectorAll("button")].find((b) => b.textContent?.startsWith("Otto Outside"));
    expect(found?.textContent).toContain("External");
    await act(async () => { found!.click(); });
    await flush();
    expect(text()).toContain("Otto Outside: External account, so somebody outside the company sees people's salary here.");
  });
  it("hand a setter only the answer, so React has nothing to say about a second one", async () => {
    const seen: unknown[][] = [];
    const Probe = () => {
      const write = useHrWrite<string>();
      return createElement("button", { onClick: () => write.run(async () => "answer", (...a: unknown[]) => { seen.push(a); }) }, "Go");
    };
    mount(createElement(Probe));
    await click("Go");
    expect(seen).toEqual([["answer"]]);
  });
  it("sends one request for a double click, and takes the next press after a refusal", async () => {
    const works: Array<(ok: boolean) => void> = [];
    const work = () => new Promise<string>((resolve, reject) => { works.push((ok) => (ok ? resolve("answer") : reject(new Error("no")))); });
    let write!: ReturnType<typeof useHrWrite<string>>;
    const Probe = () => {
      write = useHrWrite<string>();
      return null;
    };
    mount(createElement(Probe));
    await act(async () => { write.run(work); write.run(work); });
    expect(works).toHaveLength(1);
    await act(async () => works[0](false));
    await act(async () => { write.run(work); });
    expect(works).toHaveLength(2);
    await act(async () => works[1](true));
  });
});

/* ---------- Expenses with the salary ---------- */

describe("paying expenses with the salary", () => {
  const claim = { id: "11111111-1111-4111-8111-111111111112", code: "EXP-1", title: "Taxi", person: { id: "u2", name: "Asha Sample" }, total: "250.00", currency: "INR", status: "APPROVED" };
  const batch = { id: "b1", code: "PAY-1", status: "OPEN", currency: "INR", total: "250.00", claims: 1, createdAt: "2027-03-10T00:00:00.000Z", salaryMonth: "2027-03", paidOn: null, reference: null };
  const routes = (salary: boolean) => ({ "/hr/status": { ...STATUS, enabled: { ...STATUS.enabled, salary } }, "/hr/expenses/access": { expenses: true, pays: true, seesAll: true }, "/hr/expenses": { items: [claim], total: 1 }, "/hr/expenses/batches": { items: [batch] }, "/hr/expenses/batches/b1": { ...batch, items: [claim], can: { markPaid: false, cancel: true, download: false } } });
  it("is offered only where Salary is on", async () => {
    serve(routes(false));
    mount(createElement(ExpensesPayPage));
    await flush();
    expect(text()).toContain("Taxi");
    expect(text()).not.toContain("With the salary of a month");
  });
  it("says the rules, sends the month, and the batch shows it", async () => {
    serve(routes(true));
    post.mockResolvedValue({ data: batch });
    mount(createElement(ExpensesPayPage));
    await flush();
    expect(text()).toContain("with the salary of March 2027");
    await act(async () => { (document.querySelector('[aria-label="Choose EXP-1"]') as HTMLElement).click(); });
    await act(async () => { field("With the salary of a month").click(); });
    await flush();
    expect(facts("What this means")).toMatch(/Only claims in rupees.*no file for the bank/);
    await type(field("Salary month"), "2027-04");
    await click("Create batch");
    expect(post).toHaveBeenCalledWith("/hr/expenses/batches", { claimIds: [claim.id], salaryMonth: "2027-04" });
  });
});

/* ---------- The console ---------- */

describe("the owner's console", () => {
  const view = (patch: object = {}) => ({ platform: { version: 7, enabled: true, lastCheckOn: null, approval: { name: "Asha Sample", qualification: "Chartered accountant", confirmedOn: "2027-01-02" }, approvalOutdated: false, approvalWaits: null }, rules: [], gaps: [], draftsToLoad: 0, owners: 2, ...patch });
  beforeEach(() => usePlatformAdminAuthStore.setState({ admin: { id: "a", role: "OWNER" } as never } as never));
  it("asks before an approval is taken back, and says what happens everywhere", async () => {
    rules.list.mockResolvedValue(view());
    rules.takeBackApproval.mockResolvedValue(view());
    mount(createElement(PlatformPayrollRulesPage));
    await flush();
    await click("Take the approval back");
    expect(rules.takeBackApproval).not.toHaveBeenCalled();
    for (const words of ["in every workspace", "is a trial", "two owners have to agree"]) expect(text()).toContain(words);
    await click("Take it back");
    expect(rules.takeBackApproval).toHaveBeenCalledWith(7);
    expect(reasonRequirementFor("POST", "/payroll-rules/platform/approval/withdraw")).toMatch(/for every workspace/);
  });
  it("does not call an approval of an earlier version of the calculation approved, and takes a new one", async () => {
    rules.list.mockResolvedValue(view({ platform: { ...view().platform, approvalOutdated: true } }));
    mount(createElement(PlatformPayrollRulesPage));
    await flush();
    expect(text()).toContain("recorded for an earlier version of the calculation and no longer counts");
    expect(text()).not.toContain("Approved by Asha Sample");
    expect(button("Record the professional's approval")).toBeTruthy();
  });

  it("asks which of the two decides March's tax year, with nothing chosen and neither preferred", async () => {
    rules.list.mockResolvedValue(view());
    rules.enter.mockResolvedValue(view());
    mount(createElement(PlatformPayrollRulesPage));
    await flush();
    await click("Enter a rule");
    await type(field("Kind"), "TAX_YEAR_OF_PAY");
    await act(async () => { field("Kind").dispatchEvent(new Event("change", { bubbles: true })); });
    const radios = () => [...document.querySelectorAll<HTMLInputElement>("input[type=radio]")];
    expect(radios().map((r) => [r.parentElement!.textContent, r.checked])).toEqual([["The month the salary is for", false], ["The day it is paid", false]]);
    expect(document.querySelector("textarea#rule-values")).toBeNull();
    await click("Save");
    expect(text()).toContain("Choose one of the two answers.");
    await act(async () => { radios()[1].click(); });
    for (const [label, value] of [["First day", "2027-03-01"], ["Source", "Made-up circular"], ["Number or paragraph", "1"], ["Issued on", "2027-01-05"], ["Where it can be read", "Sample shelf"]]) await type(field(label), value);
    await click("Save");
    expect(rules.enter).toHaveBeenCalledWith(expect.objectContaining({ kind: "TAX_YEAR_OF_PAY", scope: "IN", values: { follows: "PAYMENT_DAY" } }));
  });

  it("says an entered answer in words", async () => {
    const entry = { id: "t1", kind: "TAX_YEAR_OF_PAY", scope: "IN", from: "2027-03-01", to: null, values: { follows: "SALARY_MONTH" }, source: { title: "Made-up circular", reference: "1", issuedOn: "2027-01-05", address: "Sample shelf" }, standing: "NOT_CONFIRMED", note: "", state: "DRAFT", version: 1, enteredBy: "A", approvedBy: null, approvedAt: null, professional: null, withdrawnReason: "", can: { edit: true, approve: false } };
    rules.list.mockResolvedValue(view({ rules: [entry] }));
    mount(createElement(PlatformPayrollRulesPage));
    await flush();
    expect(text()).toContain("The tax year of March's salary follows: the month the salary is for.");
  });

  it("says that one owner is not enough, and how to add another", async () => {
    rules.list.mockResolvedValue(view({ owners: 1 }));
    mount(createElement(PlatformPayrollRulesPage));
    await flush();
    expect(text()).toContain("A second owner is needed");
    expect(text()).toContain("control:create-owner");
    expect(document.querySelector('a[href="/platform-admin/access"]')).not.toBeNull();
  });
  it("shows the second owner whose approval it is", () => {
    const professional = { name: "Asha Sample", qualification: "Chartered accountant", confirmedOn: "2027-01-02" };
    expect(payrollApprovalOf({ action: "payroll.approval", body: { professional, engineVersion: 5 } })).toEqual({ ...professional, engineVersion: 5 });
    expect(payrollApprovalOf({ action: "payroll.approval", body: null })).toMatchObject({ name: "not named" });
    expect(payrollApprovalOf({ action: "retention.settings", body: { professional } })).toBeNull();
  });
});
