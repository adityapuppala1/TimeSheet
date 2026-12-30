// @vitest-environment jsdom
/** Final settlements, the statutory bonus, the year's figures and the set-up fields they need: every state, and what the screens must say. */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, createElement, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { RouterProvider, createMemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HR_SALARY_YEAR_TEXT } from "@timesheet/shared";
import { ExitSettlementCard } from "../../src/components/salary/leaving/ExitSettlementCard";
import { PeopleSalaryBonusPage } from "../../src/components/salary/leaving/BonusPage";
import { OwnSettlementNote } from "../../src/components/salary/leaving/OwnSettlement";
import { PeopleSalarySettlementPage } from "../../src/components/salary/leaving/SettlementPage";
import { PeopleSalaryYearPage } from "../../src/components/salary/leaving/YearPage";
import { accountingYear, differenceText, paymentStatus, taxYears } from "../../src/components/salary/leaving/words";
import { SetupEntryForm } from "../../src/components/salary/SetupEntryForm";
import { PeopleSalaryPage } from "../../src/pages/PeopleSalary";
import { PeopleSalaryRunPage } from "../../src/pages/PeopleSalaryRun";
import { useAuthStore } from "../../src/store/auth";

const get = vi.fn();
const post = vi.fn();
const put = vi.fn();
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
  for (const fn of [get, post, put]) fn.mockReset();
  useAuthStore.setState({ user: { id: "me1", name: "Meera Test", role: "EMPLOYEE", permissions: [] } as never, hydrated: true } as never);
});
afterEach(() => {
  if (root) act(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = "";
});

let router: ReturnType<typeof createMemoryRouter>;
function mount(node: ReactElement, route = "/a", at = "/a") {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  router = createMemoryRouter([{ path: route, element: node }, { path: "*", element: createElement("p", null, "Another page") }], { initialEntries: [at] });
  const host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(createElement(QueryClientProvider, { client }, createElement(RouterProvider, { router }))));
}
const flush = async (ms = 5) => {
  for (let i = 0; i < 6; i++) await act(async () => { await new Promise((r) => setTimeout(r, ms)); });
};
const settle = () => flush(20);
const text = () => document.body.textContent ?? "";
const button = (label: string) => [...document.querySelectorAll("button")].filter((b) => (b.getAttribute("aria-label") ?? b.textContent?.trim()) === label).at(-1);
const click = async (label: string) => {
  expect(button(label), label).toBeTruthy();
  await act(async () => { button(label)!.click(); });
  await settle();
};
const field = (label: string) => {
  const found = [...document.querySelectorAll("label")].filter((l) => l.textContent?.replace("*", "").trim().startsWith(label)).at(-1);
  expect(found, label).toBeTruthy();
  return (document.getElementById(found!.htmlFor) ?? found!.querySelector("input")) as HTMLInputElement;
};
const type = async (input: Element, value: string) => {
  await act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input) as object, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event(input instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }));
  });
  await flush();
};
const refusal = (status: number, code: string, message: string) => Object.assign(new Error(message), { isAxiosError: true, response: { status, data: { code, message } } });
const serve = (routes: Record<string, unknown>) =>
  get.mockImplementation(async (url: string) => {
    if (!(url in routes)) throw refusal(404, "HR_SALARY_NOT_FOUND", "This was not found.");
    return { data: routes[url] };
  });
/** Buttons and links whose accessible name leaves out the words that stand on them: somebody who speaks to the screen says those. */
const wordsMissing = () =>
  [...document.querySelectorAll("button[aria-label], a[aria-label]")].flatMap((b) => {
    const shown = b.textContent!.replace("…", "").trim();
    return b.getAttribute("aria-label")!.toLowerCase().includes(shown.toLowerCase()) ? [] : [`${shown}: ${b.getAttribute("aria-label")}`];
  });
const press = (key: string) => act(async () => { (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })); });
const facts = (label: string) => [...document.querySelectorAll(`[aria-label="${label}"]`)].map((l) => l.textContent).join("|");

const STATUS = { entitled: { core: true, salary: true }, enabled: { core: true, salary: true } };
const ACCESS = { prepare: true, approve: true, setup: true, view: true, proofs: false, files: false, tax: false, own: false, notChecked: "Not checked by a payroll professional." };
const BASE = { "/hr/salary/access": ACCESS };

const routes = (extra: Record<string, unknown>) =>
  get.mockImplementation(async (url: string) => {
    if (url.endsWith("/status")) return { data: STATUS };
    const all: Record<string, unknown> = { ...BASE, ...extra };
    if (!(url in all)) throw refusal(404, "HR_SALARY_NOT_FOUND", "This was not found.");
    const value = all[url];
    if (value instanceof Error) throw value;
    return { data: value };
  });

const asha = { id: "u2", name: "Asha Sample", avatarUrl: null };
const run = (patch: object = {}) => ({
  id: "s1", kind: "SETTLEMENT", month: "2027-01", state: "READY", trial: true, notChecked: "Not checked by a payroll professional.", approvalEnded: null, seen: 3, done: 1, total: 1,
  startedBy: asha, sentBy: null, approvedBy: null, approvedAt: null, paidOn: null, payBy: [], counts: { OK: 1, REFUSED: 0, LEFT_OUT: 0 }, totals: { gross: "1" }, fingerprint: "f".repeat(64),
  attendanceVersion: 1, outOfDate: false, refused: [], leftOut: [], settled: [], unusual: [], closed: [], undecided: [], blockers: [], stopped: null, legal: null, sentBackReason: "", reference: "", rules: [], approveBarred: null,
  can: { calculate: true, send: true, approve: false, sendBack: false, markPaid: false, discard: true }, ...patch
});
const PAYMENTS = [
  { part: "WAGES", amount: "48250.00", dueOn: "2027-01-22", paidOn: null, reference: "" },
  { part: "GRATUITY", amount: "0.00", dueOn: "2027-02-19", paidOn: null, reference: "" }
];
const view = (patch: object = {}) => ({
  run: run(), person: asha, exitId: "x1", lastDay: "2027-01-20", decisions: null, decidedBy: null,
  suggested: { reason: "RESIGNATION", noticeDaysShort: 12, leaveDays: 8 }, payments: PAYMENTS, can: { decide: true, pay: false }, ...patch
});
const settlementAt = async (extra: object = {}, others: Record<string, unknown> = {}) => {
  routes({ "/hr/salary/settlements/s1": view(extra), ...others });
  mount(createElement(PeopleSalarySettlementPage), "/app/people/salary/settlements/:id", "/app/people/salary/settlements/s1");
  await settle();
};

describe("words", () => {
  it("names years, differences and payments without hiding anything", () => {
    expect(accountingYear("2026-04")).toBe("April 2026 to March 2027");
    expect(taxYears(new Date(2027, 1, 1), 2)).toEqual(["2026-04", "2025-04"]);
    expect([differenceText(null), differenceText("0.00"), differenceText("-1.00"), differenceText("500.00")]).toEqual(["Not known", "No difference", "₹1 less was taken than is due", "₹500 more was taken than is due"]);
    expect(paymentStatus({ part: "WAGES", amount: "1.00", dueOn: "2027-01-22", paidOn: null, reference: "" }, "2027-02-01")).toContain("The last day has passed.");
    expect(paymentStatus({ part: "GRATUITY", amount: "0.00", dueOn: null, paidOn: null, reference: "" })).toBe("Nothing to pay");
  });
});

describe("the final settlement page", () => {
  it("shows both amounts with both last days first, and says what stops and what is not checked", async () => {
    await settlementAt();
    expect(facts("The two payments")).toMatch(/Wages and everything but gratuity₹48,250Last day 22 Jan 2027.*Gratuity₹0Last day 19 Feb 2027Nothing to pay/);
    expect(text()).toContain("the salary run of January 2027 can't be sent");
    expect(text()).toContain("The program doesn't check for breaks in service.");
    expect(text()).toContain("Not checked by a payroll professional.");
  });

  it("chooses nothing beforehand, takes a suggestion only on purpose, and never suggests gratuity or breaks", async () => {
    await settlementAt();
    await click("Enter decisions");
    expect(field("Why they leave").value).toBe("");
    expect(field("Gratuity held back").value).toBe("");
    expect(field("Somebody has checked the service for breaks").value).toBe("");
    expect(text()).toContain("Suggestion from the records: Resigned");
    expect(button("Use it: the suggestion for why they leave")).toBeTruthy();
    await click("Use it: the suggestion for why they leave");
    expect(field("Why they leave").value).toBe("RESIGNATION");
    await click("Use it: the suggestion for unused leave");
    expect(field("Days of unused leave to pay").value).toBe("8");
    await click("Save decisions");
    expect(put).not.toHaveBeenCalled();
    expect(text()).toContain("answers need a look");
    expect(document.activeElement?.getAttribute("aria-invalid")).toBe("true");
  });

  it("asks before it closes with something entered, and closes at once with nothing entered", async () => {
    await settlementAt();
    const sheet = () => document.querySelector('[role="dialog"]');
    await click("Enter decisions");
    await press("Escape");
    await settle();
    expect(sheet()).toBeNull();
    await click("Enter decisions");
    await type(field("How the reason"), "Read the file");
    for (const close of [() => press("Escape"), () => click("Close"), () => click("Cancel")]) {
      await close();
      await settle();
      expect(document.querySelector('[role="alertdialog"]')?.textContent).toContain("Close without saving?");
      await act(async () => { [...document.querySelectorAll<HTMLButtonElement>('[role="alertdialog"] button')].find((b) => b.textContent === "Cancel")!.click(); });
      await settle();
      expect(field("How the reason").value).toBe("Read the file");
    }
    await press("Escape");
    await settle();
    await click("Close without saving");
    expect(sheet()).toBeNull();
    expect(put).not.toHaveBeenCalled();
  });

  it("has the words of a button in its name", async () => {
    const unusual = [{ userId: "u2", name: "Asha Sample", flag: "NET_ZERO", reasons: [], params: {}, note: null }];
    await settlementAt({ run: run({ unusual }), can: { decide: true, pay: true }, earlier: [{ id: "s0", lastDay: "2026-01-20", leaveDays: 2, taxFreeUsed: null }] });
    expect(button("Record payment: Wages and everything but gratuity")).toBeTruthy();
    expect(wordsMissing()).toEqual([]);
    await click("Enter decisions");
    expect(wordsMissing()).toEqual([]);
  });

  it("sends everything at once, with half days counted in halves", async () => {
    await settlementAt();
    put.mockResolvedValue({ data: view() });
    await click("Enter decisions");
    for (const [label, value] of [["Why they leave", "RESIGNATION"], ["Employed for a fixed term", "NO"], ["Somebody has checked", "YES"], ["Paid by the piece", "NO"], ["How the reason", "Read the file"], ["Gratuity held back", "NONE"], ["Notice pay", "NONE"], ["Why notice", "Served"], ["Days of unused leave", "12.5"], ["How the unused", "Register"], ["Average salary", "30000"], ["Tax-free gratuity", "0"], ["Tax-free leave", "0"], ["Where these", "Old letters"]] as const) await type(field(label), value);
    await click("Save decisions");
    expect(put).toHaveBeenCalledWith("/hr/salary/settlements/s1/decisions", expect.objectContaining({ seen: 3, decisions: expect.objectContaining({ leave: { halfDays: 25, note: "Register" }, notice: { kind: "NONE", days: 0, ground: null, note: "Served" } }) }));
  });

  it("puts the focus on the server's words when an action is refused", async () => {
    await settlementAt({ decisions: decided() });
    post.mockRejectedValue(refusal(409, "HR_SALARY_STATE", "The account of this person is still open."));
    await click("Work out again");
    await flush(30);
    expect(text()).toContain("The account of this person is still open.");
    expect(document.activeElement?.textContent).toContain("The account of this person is still open.");
  });

  it("approves what was read, after a second yes", async () => {
    await settlementAt({ run: run({ state: "SENT", sentBy: asha, can: { calculate: false, send: false, approve: true, sendBack: true, markPaid: false, discard: false } }), decisions: decided(), can: { decide: false, pay: false } });
    post.mockResolvedValue({ data: {} });
    await click("Approve…");
    expect(facts("Amounts and last days to approve")).toContain("Last day 22 Jan 2027");
    expect(text()).toContain("If the locked month counts the attendance differently after the approval, the page of this settlement says so.");
    expect(text()).not.toContain("is not noticed");
    expect(button("Approve these figures")!.disabled).toBe(true);
    await act(async () => { (field("I have checked") as HTMLInputElement).click(); });
    await click("Approve these figures");
    expect(post).toHaveBeenCalledWith("/hr/salary/runs/s1/approve", { seen: 3, fingerprint: "f".repeat(64) });
  });

  it("records one payment, and a refused day stands beside the date", async () => {
    await settlementAt({ run: run({ state: "APPROVED", can: { calculate: false, send: false, approve: false, sendBack: false, markPaid: false, discard: false } }), can: { decide: false, pay: true } });
    expect(button("Record payment: Gratuity")).toBeUndefined();
    post.mockRejectedValue(refusal(409, "HR_SALARY_STATE", "That day is in another tax year."));
    await click("Record payment: Wages and everything but gratuity");
    await type(field("Paid on"), "2027-01-22");
    await type(field("Reference"), "N-1");
    await click("Record");
    expect(post).toHaveBeenCalledWith("/hr/salary/settlements/s1/paid", { seen: 3, part: "WAGES", paidOn: "2027-01-22", reference: "N-1" });
    const date = field("Paid on");
    expect(document.getElementById(date.getAttribute("aria-describedby")!.split(" ")[0])?.textContent).toBe("That day is in another tax year.");
  });

  it("says who can't approve and why, and hides what is not there", async () => {
    await settlementAt({ run: run({ state: "SENT", approveBarred: "You had a hand in this run, so another person has to approve it." }), can: { decide: false, pay: false } });
    expect(text()).toContain("another person has to approve it");
    expect(button("Approve…")).toBeUndefined();
    act(() => root!.unmount());
    document.body.innerHTML = "";
    routes({});
    mount(createElement(PeopleSalarySettlementPage), "/app/people/salary/settlements/:id", "/app/people/salary/settlements/nobody");
    await settle();
    expect(text()).toContain("We could not find this page");
  });

  it("shows a load error with a way to try again, and a loading state first", async () => {
    routes({ "/hr/salary/settlements/s1": refusal(500, "X", "Something broke.") });
    mount(createElement(PeopleSalarySettlementPage), "/app/people/salary/settlements/:id", "/app/people/salary/settlements/s1");
    expect(document.querySelector('[aria-busy="true"]')).toBeTruthy();
    await settle();
    expect(document.querySelector('[role="alert"]')?.textContent).toContain("Something broke.");
    expect(button("Try again")).toBeTruthy();
  });

  it("is where a link to the run of a settlement leads", async () => {
    routes({ "/hr/salary/runs/s1": run() });
    mount(createElement(PeopleSalaryRunPage), "/app/people/salary/runs/:id", "/app/people/salary/runs/s1");
    await settle();
    expect(router.state.location.pathname).toBe("/app/people/salary/settlements/s1");
  });
});

function decided() {
  return {
    service: { reason: "RESIGNATION", fixedTerm: false, noBreaks: true, pieceRatedOrSeasonal: false, note: "Read the file" },
    gratuityHeldBack: { kind: "NONE", amount: null, note: "" },
    notice: { kind: "NONE", days: 0, ground: null, note: "Served" },
    leave: { halfDays: 0, note: "None" },
    taxFree: { averageSalary: "30000", gratuityUsedBefore: "0", leaveUsedBefore: "0", note: "Letters" }
  };
}

describe("the settlements in Salary runs and next to the exit", () => {
  const list = { items: [], waiting: [{ exitId: "x1", person: asha, lastDay: "2027-01-20" }] };
  it("starts one from a waiting exit, and says why it could not", async () => {
    routes({ "/hr/salary/settlements": list });
    mount(createElement(PeopleSalaryPage), "/app/people/salary", "/app/people/salary?tab=settlements");
    await settle();
    expect(text()).toContain("No final settlement yet");
    post.mockRejectedValue(refusal(409, "HR_SALARY_STATE", "The legal rule about gratuity is not approved."));
    await click("Start settlement of Asha Sample");
    await flush(30);
    expect(document.activeElement?.textContent).toContain("The legal rule about gratuity is not approved.");
  });

  it("offers it on the exit page only to salary people, and never for oneself", async () => {
    routes({ "/hr/salary/settlements": list });
    post.mockResolvedValue({ data: view() });
    mount(createElement(ExitSettlementCard, { exitId: "x1", personId: "u2", accepted: true }));
    await settle();
    await click("Start the final settlement");
    expect(post).toHaveBeenCalledWith("/hr/salary/settlements", { exitId: "x1" });
    expect(router.state.location.pathname).toBe("/app/people/salary/settlements/s1");
    act(() => root!.unmount());
    document.body.innerHTML = "";
    mount(createElement(ExitSettlementCard, { exitId: "x1", personId: "me1", accepted: true }));
    await settle();
    expect(text()).toBe("");
  });

  it("tells the reader which of their months is the final settlement", () => {
    const settlement = { lastDay: "2027-01-20", payments: [{ part: "WAGES", amount: "48250.00", dueOn: "2027-01-22", paidOn: "2027-01-21" }, { part: "GRATUITY", amount: "0.00", dueOn: "2027-02-19", paidOn: null }] };
    mount(createElement(OwnSettlementNote, { result: { settlement } as never }));
    expect(text()).toContain("This is your final settlement.");
    expect(text()).toContain("Paid on");
    expect(text()).toContain("Nothing to pay.");
    act(() => root!.unmount());
    document.body.innerHTML = "";
    // The server says it, so a usual month with gratuity words in it is never taken for one.
    mount(createElement(OwnSettlementNote, { result: { settlement: null, figures: { explanation: [{ code: "GRATUITY" }] } } as never }));
    expect(text()).toBe("");
  });
});

const bonus = (patch: object = {}) => ({
  id: "b1", firstMonth: "2026-04", lastMonth: "2027-03", state: "READY", trial: true, seen: 2,
  decisions: { percent: null, percentNote: "Board", minimumWages: [], minimumWagesNote: "", paidDuringYear: { takeOff: false, note: "None paid" }, people: [], payMonth: "2027-08" },
  startedBy: asha, sentBy: null, approvedBy: null, approvedAt: null, counts: { DUE: 1, NONE: 0, LEFT_OUT: 0, DAYS_UNKNOWN: 0, REFUSED: 1 }, totals: { bonus: "7000.00", paidDuringYear: "0.00", toPay: "7000.00" },
  stopped: null, sentBackReason: "", blockers: ["The bonus of 1 person could not be worked out. Solve each, or leave them out with a reason."], approveBarred: null, notChecked: "Not checked by a payroll professional.", rules: [],
  can: { decide: true, calculate: true, send: false, approve: false, sendBack: false, discard: true }, ...patch
});
const line = (patch: object) => ({ userId: "u2", name: "Asha Sample", employeeCode: "E2", own: false, state: "REFUSED", reason: "No minimum wage for their state.", daysWorked: null, months: [], bonus: null, paidDuringYear: null, toPay: null, steps: [], ...patch });

describe("the statutory bonus page", () => {
  const at = async (people: object[] = [line({})], patch: object = {}) => {
    routes({ "/hr/salary/bonus/b1": bonus(patch), "/hr/salary/bonus/b1/people": { items: people, total: people.length, page: 1 } });
    mount(createElement(PeopleSalaryBonusPage), "/app/people/salary/bonus/:id", "/app/people/salary/bonus/b1");
    await settle();
  };

  it("says that people decide and the usual run pays, shows what is in the way, and hides one's own figures", async () => {
    await at([line({}), line({ userId: "me1", name: "Meera Test", own: true, state: "DUE", reason: null })]);
    expect(text()).toContain("People decide the percent and who gets none. The usual salary run pays it.");
    expect(text()).toContain("could not be worked out. Solve each");
    expect(text()).toContain("Your own line: somebody else checks it.");
    expect(button("Treat differently: Meera Test")).toBeUndefined();
  });

  it("leaves one person out with a reason, keeping the other decisions", async () => {
    await at();
    put.mockResolvedValue({ data: bonus({ state: "NEW", seen: 3 }) });
    await click("Treat differently: Asha Sample");
    await click("Leave out");
    expect(put).not.toHaveBeenCalled();
    await type(field("Why"), "Dismissed for fraud");
    await click("Leave out");
    expect(put).toHaveBeenCalledWith("/hr/salary/bonus/b1/decisions", { seen: 2, decisions: expect.objectContaining({ percentNote: "Board", people: [{ userId: "u2", leftOut: true, minimumWage: null, note: "Dismissed for fraud" }] }) });
  });

  const DAYS = [{ userId: "u5", name: "Anita Desai", recorded: 0, withoutRecord: 260, decided: null }, { userId: "u6", name: "Bela Rao", recorded: 12.5, withoutRecord: 200, decided: null }];
  const UNKNOWN = { counts: { DUE: 0, NONE: 1, LEFT_OUT: 0, DAYS_UNKNOWN: 3, REFUSED: 0 }, days: DAYS, blockers: ["The days worked of 3 people are not known."] };

  it("names whose days worked are not known, with the count and the reason in the list", async () => {
    await at([line({ userId: "u5", name: "Anita Desai", state: "DAYS_UNKNOWN", reason: "Attendance records 0 days." }), line({ state: "NONE", reason: "Wages were above 21,000.00 in every month." })], UNKNOWN);
    expect(text()).toContain("3 people: how many days they worked is not known.");
    expect(facts("People whose days worked are not known")).toBe("Anita DesaiDays in attendance: 0. Paid without a record: 260.Bela RaoDays in attendance: 12.5. Paid without a record: 200.");
    expect(text()).toContain("You are one of them. Somebody else has to decide your days.");
    expect(facts("Bonus by person")).toContain("Attendance records 0 days.");
    expect(facts("Bonus by person")).toContain("Wages were above 21,000.00 in every month.");
    expect(wordsMissing()).toEqual([]);
  });

  it("takes the days worked of each, entered or confirmed, with a reason, and keeps the other decisions", async () => {
    const people = [{ userId: "u6", leftOut: false, minimumWage: "13000.00", note: "Agreement" }, { userId: "u9", leftOut: true, minimumWage: null, note: "Fraud" }];
    await at([], { ...UNKNOWN, decisions: { ...bonus().decisions, people } });
    put.mockResolvedValue({ data: bonus({ state: "NEW", seen: 3 }) });
    await click("Decide the days worked");
    await click("Save the days");
    expect(text()).toContain("Enter the days worked of at least one person.");
    const box = (i: number) => [...document.querySelectorAll("label")].filter((l) => l.textContent === "Days worked in the year").map((l) => document.getElementById(l.htmlFor)!)[i];
    await type(box(0), "245");
    await click("Use the days in attendance (12.5) for Bela Rao");
    await click("Save the days");
    expect(put).not.toHaveBeenCalled();
    expect(text()).toContain("Say why this person is treated differently.");
    await type(field("How the days were found, for everybody"), "Project sheets");
    await click("Save the days");
    expect(put).toHaveBeenCalledWith("/hr/salary/bonus/b1/decisions", { seen: 2, decisions: expect.objectContaining({ people: [people[1], { userId: "u5", leftOut: false, minimumWage: null, days: { worked: 245, recorded: 0, withoutRecord: 260 }, note: "Project sheets" }, { userId: "u6", leftOut: false, minimumWage: "13000.00", days: { worked: 12.5, recorded: 12.5, withoutRecord: 200 }, note: "Project sheets" }] }) });
  });

  const ALL = { mark: "a".repeat(64), waiting: 2, covers: 0, you: true };

  it("counts the days for everybody with one reason, and says that whoever does it is one of them", async () => {
    await at([], { ...UNKNOWN, everybody: ALL });
    expect(text()).toContain("For 2 people the days from when attendance was switched off are enough.");
    put.mockResolvedValue({ data: bonus({ state: "NEW", seen: 3 }) });
    await click("Count the days for everybody");
    const sheet = document.querySelector('[role="dialog"]')!.textContent;
    for (const words of ["It settles the days of 2 people.", "Absent days from while attendance was on are not counted", "You are one of them.", "Another person approves the year and sees this decision."]) expect(sheet).toContain(words);
    await click("Count these days");
    expect(put).not.toHaveBeenCalled();
    await type(field("Why these days count as worked"), "Attendance was not used");
    await click("Count these days");
    expect(put).toHaveBeenCalledWith("/hr/salary/bonus/b1/decisions", { seen: 2, decisions: { ...bonus().decisions, everybody: { countUntracked: true, mark: ALL.mark, note: "Attendance was not used" } } });
  });

  it("offers no decision for everybody where it would settle nobody, and says when a third person is needed", async () => {
    await at([], { ...UNKNOWN, everybody: null, thirdNeeded: "A third person who prepares salary is needed.", days: [{ ...DAYS[0], workedOnDayOff: 8, missingMonths: ["2026-05"] }] });
    expect(button("Count the days for everybody")).toBeUndefined();
    expect(text()).toContain("A third person who prepares salary is needed.");
    expect(facts("People whose days worked are not known")).toContain("Worked on weekly offs or holidays: 8. Paid, but not in the locked attendance: May 2026.");
  });

  it("shows the approver the decision for everybody with its reason and how many people it covers", async () => {
    const decisions = { ...bonus().decisions, everybody: { countUntracked: true, mark: ALL.mark, note: "Attendance was not used" } };
    await at([], { state: "SENT", blockers: [], decisions, counts: { DUE: 2, NONE: 0, LEFT_OUT: 0, DAYS_UNKNOWN: 0, REFUSED: 0 }, everybody: { ...ALL, waiting: 0, covers: 2, you: false }, days: [{ ...DAYS[0], counted: 260 }, { ...DAYS[1], recorded: 250, decided: 40, notUsed: true }], can: { ...bonus().can, approve: true } });
    await click("Approve…");
    const sheet = document.querySelector('[role="dialog"]')!.textContent;
    for (const words of ["By the decision for everybody2 people", "Anita Desai: days worked 260, by the decision for everybody", "Bela Rao: days worked 250, from attendance. The decision (40) is not used", "Count as worked, for everybody", "Attendance was not used", "covers 2 people."]) expect(sheet).toContain(words);
  });

  it("keeps the decision for everybody when the others change, until somebody takes it back", async () => {
    const everybody = { countUntracked: true, mark: ALL.mark, note: "Attendance was not used" };
    await at([], { decisions: { ...bonus().decisions, everybody } });
    put.mockResolvedValue({ data: bonus({ seen: 2, decisions: { ...bonus().decisions, everybody } }) });
    await click("Change decisions");
    await click("Save decisions");
    expect(put.mock.lastCall![1].decisions.everybody).toEqual(everybody);
    await click("Change decisions");
    await type(field("Days from when attendance was switched off"), "NOT");
    await click("Save decisions");
    expect(put.mock.lastCall![1].decisions).not.toHaveProperty("everybody");
  });

  it("keeps decided days when the other decisions are changed, and asks before it closes", async () => {
    const people = [{ userId: "u5", leftOut: false, minimumWage: null, days: { worked: 245, recorded: 0 }, note: "Project sheets" }];
    await at([], { decisions: { ...bonus().decisions, people }, named: [{ userId: "u5", name: "Anita Desai" }] });
    expect(facts("Decisions")).toContain("Days worked: 245 (in attendance: 0)");
    put.mockResolvedValue({ data: bonus({ state: "NEW", seen: 3 }) });
    await click("Change decisions");
    await type(field("Days worked in the year"), "240.5");
    await press("Escape");
    await settle();
    expect(text()).toContain("Close without saving?");
    await act(async () => { [...document.querySelectorAll<HTMLButtonElement>('[role="alertdialog"] button')].find((b) => b.textContent === "Cancel")!.click(); });
    await settle();
    await click("Save decisions");
    expect(put).toHaveBeenCalledWith("/hr/salary/bonus/b1/decisions", { seen: 2, decisions: expect.objectContaining({ people: [{ ...people[0], days: { worked: 240.5, recorded: 0 } }] }) });
  });

  it("shows the approver whose days rest on a person's word, and that a professional's approval has ended", async () => {
    const ended = "The approval of the payroll professional has ended.";
    await at([], { state: "SENT", blockers: [], notChecked: null, approvalEnded: ended, counts: { DUE: 1, NONE: 4, LEFT_OUT: 0, DAYS_UNKNOWN: 0, REFUSED: 0 }, days: [{ ...DAYS[0], decided: 245 }], can: { ...bonus().can, approve: true } });
    expect(text()).toContain(ended);
    await click("Approve…");
    const sheet = document.querySelector('[role="dialog"]')!.textContent;
    for (const words of [ended, "Nothing by the rule4", "Decided by a person1 person", "Anita Desai: days worked 245", "Days in attendance: 0. Paid without a record: 260."]) expect(sheet).toContain(words);
  });

  it("asks whether a bonus paid during the year is taken off, with nothing chosen", async () => {
    await at([], { decisions: null, state: "NEW", totals: null });
    await click("Enter decisions");
    expect(field("Take off a bonus").value).toBe("");
    await click("Save decisions");
    expect(put).not.toHaveBeenCalled();
    expect(text()).toContain("Say which decision the percent rests on.");
  });

  it("shows the refusal of a calculation where the focus goes", async () => {
    await at();
    post.mockRejectedValue(refusal(409, "HR_SALARY_STATE", "March 2027 is not approved."));
    await click("Work out again");
    await flush(30);
    expect(document.activeElement?.textContent).toContain("March 2027 is not approved.");
  });
});

const year = (patch: object = {}) => ({
  year: "2026-04", text: HR_SALARY_YEAR_TEXT, notChecked: null, approvalEnded: null, person: { id: "u2", name: "Asha Sample", employeeCode: "E2", panLast4: "12AB" },
  state: "LESS_TAKEN", regime: "NEW", salary: "900000.00", taxTaken: "1000.00", earlierSalary: "0.00", earlierTaxTaken: "0.00", taxDue: "1001.00", difference: "-1.00", open: ["Nothing is approved for March 2027 yet."],
  months: [{ month: "2026-04", settlement: false, paidOn: null, salary: "75000.00", professionalTax: "200.00", taxTaken: "1000.00" }], before: null, professionalTax: "200.00", earlierProfessionalTax: "0.00", steps: [], problem: null, ...patch
});

describe("the year's figures", () => {
  it("lists every difference, also a small one, and never a zero for what is not known", async () => {
    const person = (patch: object) => ({ userId: "u2", name: "Asha Sample", employeeCode: null, own: false, ...year(), ...patch });
    routes({ "/hr/salary/year-data": { year: "2026-04", text: HR_SALARY_YEAR_TEXT, notChecked: null, approvalEnded: null, items: [person({}), person({ userId: "u3", name: "Ravi Sample", state: "NOT_KNOWN", taxDue: null, difference: null, open: [] })], total: 2, page: 1, counts: { EVEN: 0, LESS_TAKEN: 1, MORE_TAKEN: 0, NOT_KNOWN: 1, open: 1 } } });
    mount(createElement(PeopleSalaryPage), "/app/people/salary", "/app/people/salary?tab=year&year=2026-04");
    await settle();
    expect(text()).toContain("This is not the certificate.");
    expect(text()).toContain("₹1 less was taken than is due.");
    expect(text()).toContain("Nothing is approved for March 2027 yet.");
    expect(facts("Figures of Ravi Sample")).toContain("Tax dueNot known");
  });

  it("shows one person with why the year is not final", async () => {
    routes({ "/hr/salary/year-data/u2": year({ problem: null }) });
    mount(createElement(PeopleSalaryYearPage), "/app/people/salary/year/:userId", "/app/people/salary/year/u2?year=2026-04");
    await settle();
    expect(text()).toContain("This is not the certificate.");
    expect(text()).toContain("The year is not final.");
    expect(text()).toContain("₹1 less was taken than is due.");
    expect(facts("Figures of the year")).toContain("Ends in 12AB");
  });

  it("is not there for one's own", async () => {
    routes({});
    mount(createElement(PeopleSalaryYearPage), "/app/people/salary/year/:userId", "/app/people/salary/year/me1?year=2026-04");
    await settle();
    expect(text()).toContain("We could not find this page");
  });
});

describe("the set-up fields", () => {
  it("does not save a payment for unused leave without what a day is worked out on", async () => {
    serve({});
    const onSave = vi.fn();
    mount(createElement(SetupEntryForm, { seed: { kind: "POLICY", policy: "LEAVE_ENCASHMENT" }, month: "2027-01", payLines: [], saving: false, problem: null, onClose: vi.fn(), onSave }));
    await settle();
    expect(field("A day of leave is worked out on").value).toBe("");
    await type(field("A month counts as"), "30");
    await click("Send for approval");
    expect(onSave).not.toHaveBeenCalled();
    expect(text()).toContain("Choose what a day of unused leave is worth.");
    await type(field("A day of leave is worked out on"), "GROSS");
    await click("Send for approval");
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ values: expect.objectContaining({ basis: "GROSS" }) }));
  });
});

describe("what the server says besides the figures", () => {
  it("shows earlier settlements, other attendance, and that the leave days must be entered by a person", async () => {
    await settlementAt({
      earlier: [{ id: "s0", lastDay: "2025-06-30", leaveDays: 5 }],
      attendance: { text: "The final settlement used other attendance.", days: [{ day: "2027-01-12", settled: "FULL", locked: "NONE" }] },
      suggested: { reason: "RESIGNATION", noticeDaysShort: null, leaveDays: null }
    });
    expect(text()).toContain("Unused leave paid: 5 days.");
    expect(text()).toContain("paid in full by the settlement, not paid in the locked month");
    expect(text()).toContain("No days of unused leave are suggested");
    await click("Enter decisions");
    expect(text()).toContain("A person has to work out the days and enter them.");
  });

  it("shows a flag it knows nothing special about, what a thrown-away run left out, and a closed bonus", async () => {
    routes({
      "/hr/salary/runs/s1": run({
        kind: "MONTH",
        totals: { byCode: [], gross: "0.00", expenses: "0.00", returned: "0.00", deductions: "0.00", netPay: "0.00", employerCosts: "0.00", owed: "0.00" },
        unusual: [{ userId: "u2", name: "Asha Sample", flag: "NOT_SETTLED", reasons: [], note: null }],
        settled: [{ userId: "u3", name: "Bela Sample", attendance: { text: "Can't be compared by day.", days: [] } }],
        earlier: [{ id: "r0", discardedBy: "Dev Sample", discardedAt: "2027-02-02T10:00:00.000Z", leftOut: [{ userId: "u4", name: "Chand Sample", reason: "Disputed days", by: "Dev Sample" }] }],
        closedBonuses: [{ userId: "u5", name: "Elan Sample", how: "CLOSED", label: "Statutory bonus", reason: "Paid by hand", by: "Dev Sample", at: "2027-02-03T10:00:00.000Z" }]
      }),
      "/hr/salary/runs/s1/people": { items: [], total: 0, page: 1 }
    });
    mount(createElement(PeopleSalaryRunPage), "/app/people/salary/runs/:id", "/app/people/salary/runs/s1");
    await settle();
    expect(text()).toContain("Leaves without a final settlement.");
    expect(text()).not.toContain("No reason found.");
    expect(document.querySelector('[aria-label="Begin the settlement for Asha Sample"]')?.getAttribute("href")).toBe("/app/people/salary?tab=settlements");
    expect(text()).toContain("Can't be compared by day.");
    expect(text()).toContain("Chand Sample: Disputed days");
    expect(text()).toContain("Why: Paid by hand");
  });

  it("names people from the answer, says why the reader can't decide, and keeps what a thrown-away bonus had", async () => {
    const decisions = { percent: null, percentNote: "Board", minimumWages: [], minimumWagesNote: "", paidDuringYear: { takeOff: false, note: "" }, people: [{ userId: "u7", leftOut: true, minimumWage: null, note: "Dismissed" }], payMonth: "2027-08" };
    routes({
      "/hr/salary/bonus/b1": bonus({ state: "NEW", totals: null, decisions, decidedBy: asha, named: [{ userId: "u7", name: "Farid Sample" }], decideBarred: "Something is decided about you in this bonus.", can: {}, earlier: [{ id: "b0", discardedBy: { id: "u8", name: "Gita Sample", avatarUrl: null }, discardedAt: "2027-05-01T10:00:00.000Z", decidedBy: asha, decisions }] })
    });
    mount(createElement(PeopleSalaryBonusPage), "/app/people/salary/bonus/:id", "/app/people/salary/bonus/b1");
    await settle();
    expect(text()).toContain("Farid Sample");
    expect(text()).toContain("Something is decided about you in this bonus.");
    expect(text()).toContain("Thrown away by Gita Sample");
    expect(button("Change decisions")).toBeUndefined();
  });
});
