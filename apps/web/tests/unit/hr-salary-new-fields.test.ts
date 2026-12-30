// @vitest-environment jsdom
/** What payroll part 3 says beside its figures: the words a note has to answer, where a settlement begins, decisions that were replaced, and tax-free amounts used before. */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, createElement, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { RouterProvider, createMemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { permissions } from "@timesheet/shared";
import { PeopleSalaryBonusPage } from "../../src/components/salary/leaving/BonusPage";
import { PeopleSalarySettlementPage } from "../../src/components/salary/leaving/SettlementPage";
import { taxFreeBefore } from "../../src/components/salary/leaving/words";
import { SalaryItems } from "../../src/components/salary/SalaryItems";
import { PeopleSalaryRunPage } from "../../src/pages/PeopleSalaryRun";
import { useAuthStore } from "../../src/store/auth";

const get = vi.fn();
const post = vi.fn();
vi.mock("../../src/services/api", async (original) => ({
  ...(await original<typeof import("../../src/services/api")>()),
  api: { get: (...a: unknown[]) => get(...a), put: vi.fn(), post: (...a: unknown[]) => post(...a), defaults: { baseURL: "/api" } },
  fileUrl: () => null
}));

let root: Root | undefined;
const signIn = (held: string[] = []) => useAuthStore.setState({ user: { id: "me1", name: "Meera Test", role: "EMPLOYEE", permissions: held } as never, hydrated: true } as never);
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal("Request", class { url: string; signal: AbortSignal; method = "GET"; constructor(url: string, init?: { signal?: AbortSignal }) { this.url = url; this.signal = init?.signal as AbortSignal; } });
  get.mockReset();
  post.mockReset();
  signIn();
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
const settle = async () => {
  for (let i = 0; i < 6; i++) await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
};
const text = () => document.body.textContent ?? "";
const named = (label: string) => document.querySelector<HTMLElement>(`[aria-label="${label}"]`);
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
const refusal = (status: number, code: string, message: string) => Object.assign(new Error(message), { isAxiosError: true, response: { status, data: { code, message } } });

const STATUS = { entitled: { core: true, salary: true }, enabled: { core: true, salary: true } };
const ACCESS = { prepare: true, approve: true, setup: true, view: true, proofs: false, files: false, tax: false, own: false, notChecked: null };
const routes = (extra: Record<string, unknown>) =>
  get.mockImplementation(async (url: string) => {
    if (url.endsWith("/status")) return { data: STATUS };
    const all: Record<string, unknown> = { "/hr/salary/access": ACCESS, ...extra };
    if (!(url in all)) throw refusal(404, "HR_SALARY_NOT_FOUND", "This was not found.");
    return { data: all[url] };
  });

const asha = { id: "u2", name: "Asha Sample", avatarUrl: null };
const run = (patch: object = {}) => ({
  id: "r1", kind: "MONTH", month: "2027-03", state: "READY", trial: false, notChecked: null, approvalEnded: null, seen: 3, done: 1, total: 1,
  startedBy: asha, sentBy: null, approvedBy: null, approvedAt: null, paidOn: null, payBy: [], counts: { OK: 1, REFUSED: 0, LEFT_OUT: 0 }, fingerprint: "f".repeat(64),
  totals: { byCode: [], gross: "0.00", expenses: "0.00", returned: "0.00", deductions: "0.00", netPay: "0.00", employerCosts: "0.00", owed: "0.00" },
  attendanceVersion: 1, outOfDate: false, refused: [], leftOut: [], settled: [], unusual: [], closed: [], closedBonuses: [], undecided: [], blockers: [], stopped: null, legal: null, sentBackReason: "", reference: "", rules: [], approveBarred: null,
  can: { calculate: true, send: false, approve: false, sendBack: false, markPaid: false, discard: true }, ...patch
});
const runAt = async (patch: object, extra: Record<string, unknown> = {}) => {
  routes({ "/hr/salary/runs/r1": run(patch), "/hr/salary/runs/r1/people": { items: [], total: 0, page: 1 }, ...extra });
  mount(createElement(PeopleSalaryRunPage), "/app/people/salary/runs/:id", "/app/people/salary/runs/r1");
  await settle();
};
const flag = (patch: object) => ({ userId: "u9", name: "Bela Sample", flag: "NOT_SETTLED", reasons: [], note: null, ...patch });
const DETAIL = "Settled up to 30 June 2026. Nobody has paid 1 to 14 July 2026.";

const settlementView = (patch: object = {}, runPatch: object = {}) => ({
  run: run({ id: "s1", kind: "SETTLEMENT", month: "2027-01", ...runPatch }), person: asha, exitId: "x1", lastDay: "2027-01-20", decisions: null, decidedBy: null, earlier: [], attendance: null,
  suggested: { reason: null, noticeDaysShort: null, leaveDays: null }, payments: [], can: { decide: true, pay: false }, ...patch
});
const settlementAt = async (patch: object = {}, runPatch: object = {}) => {
  routes({ "/hr/salary/settlements/s1": settlementView(patch, runPatch) });
  mount(createElement(PeopleSalarySettlementPage), "/app/people/salary/settlements/:id", "/app/people/salary/settlements/s1");
  await settle();
};

describe("what a note has to answer", () => {
  const unusual = [flag({ flag: "PAID_AFTER_SETTLEMENT", detail: DETAIL })];
  it("stands under the flag in the run, in the note form and in the approval", async () => {
    await runAt({ unusual, can: { approve: true } });
    expect(named("Unusual changes")!.textContent).toContain(DETAIL);
    await click("Write a note on Bela Sample: Paid again after a final settlement, without a new joining day");
    expect(document.querySelector('[role="dialog"]')!.textContent).toContain(DETAIL);
    await click("Cancel");
    await click("Approve…");
    expect(document.querySelector('[role="dialog"]')!.textContent).toContain(DETAIL);
  });

  it("stands under the flag of a settlement, in its note form and in its approval", async () => {
    await settlementAt({}, { unusual: [flag({ flag: "LEAVE_PAID_BEFORE", detail: "Pays 8 days; the earlier one paid 5." })], can: { approve: true } });
    expect(named("Worth a look")!.textContent).toContain("the earlier one paid 5.");
    await click("Write a note: Pays unused leave, and an earlier final settlement did as well");
    expect(document.querySelector('[role="dialog"]')!.textContent).toContain("the earlier one paid 5.");
    await click("Cancel");
    await click("Approve…");
    expect(document.querySelector('[role="dialog"]')!.textContent).toContain("the earlier one paid 5.");
  });
});

describe("Begin the settlement", () => {
  const started = { run: { id: "s7" } };
  it("begins the settlement of the accepted exit and opens it", async () => {
    post.mockResolvedValue({ data: started });
    await runAt({ unusual: [flag({ exitId: "x9" })] }, { "/hr/salary/settlements": { items: [], waiting: [] } });
    await click("Begin the settlement for Bela Sample");
    expect(post).toHaveBeenCalledWith("/hr/salary/settlements", { exitId: "x9" });
    expect(router.state.location.pathname).toBe("/app/people/salary/settlements/s7");
  });

  it("opens the one that is there already instead of beginning another", async () => {
    await runAt({ unusual: [flag({ exitId: "x9" })] }, { "/hr/salary/settlements": { items: [{ id: "old", exitId: "x9", state: "DISCARDED" }, { id: "s3", exitId: "x9", state: "READY" }], waiting: [] } });
    await click("Begin the settlement for Bela Sample");
    expect(post).not.toHaveBeenCalled();
    expect(router.state.location.pathname).toBe("/app/people/salary/settlements/s3");
  });

  it("shows why it could not be begun", async () => {
    post.mockRejectedValue(refusal(409, "HR_SALARY_STATE", "It begins on the last working day."));
    await runAt({ unusual: [flag({ exitId: "x9" })] }, { "/hr/salary/settlements": { items: [], waiting: [] } });
    await click("Begin the settlement for Bela Sample");
    expect(document.querySelector('[role="alert"]')!.textContent).toContain("It begins on the last working day.");
  });

  it("offers the exit, and no settlement, for an earlier employment that was never settled", async () => {
    signIn([permissions.HR_VIEW]);
    await runAt({ unusual: [flag({ flag: "EARLIER_NOT_SETTLED", exitId: "x4", detail: "Neither settled here nor recorded as paid: the employment up to 17 April 2026" })] });
    expect(named("Unusual changes")!.textContent).toContain("Neither settled here nor recorded as paid");
    expect(document.querySelector('[aria-label="Open the exit of Bela Sample"]')!.getAttribute("href")).toBe("/app/people/exits/x4");
    expect(document.querySelector('[aria-label="Begin the settlement for Bela Sample"]')).toBeNull();
  });

  it("links to recording the exit when there is no accepted one", async () => {
    signIn([permissions.HR_MANAGE]);
    await runAt({ unusual: [flag({ exitId: null, detail: "The account was closed without an accepted exit." })] });
    expect(named("Record the exit of Bela Sample")!.getAttribute("href")).toBe("/app/people/exits");
    expect(named("Begin the settlement for Bela Sample")).toBeNull();
  });

  it("says whom to ask when the reader can't record an exit", async () => {
    await runAt({ unusual: [flag({ exitId: null })] });
    expect(text()).toContain("Ask somebody in HR to record it first.");
    expect(named("Record the exit of Bela Sample")).toBeNull();
  });

  it("goes to the list of settlements when the run doesn't name the exit", async () => {
    await runAt({ unusual: [flag({})] });
    expect(named("Begin the settlement for Bela Sample")!.getAttribute("href")).toBe("/app/people/salary?tab=settlements");
  });
});

describe("the statutory bonus among the payments made once", () => {
  const item = (patch: object) => ({ id: "i1", kind: "ONE_OFF", person: asha, month: "2027-04", state: "ACTIVE", version: 1, label: "Statutory bonus", amount: "8400.00", open: "8400.00", instalment: null, yearlyInterestPercent: null, ground: null, agreement: "Approved", closedReason: null, wageClass: null, history: [], enteredBy: null, ...patch });
  const closeText = async (patch: object) => {
    routes({ "/hr/salary/loans": { items: [item(patch)], total: 1, page: 1 } });
    mount(createElement(SalaryItems, { mayPrepare: true }));
    await settle();
    await click(`Close ${(patch as { label?: string }).label ?? "Statutory bonus"} of Asha Sample`);
    return document.querySelector('[role="dialog"]')!.textContent;
  };
  it("is told by the bonus year it pays, whatever its name", async () => {
    expect(await closeText({ label: "Annual bonus", bonusYearId: "b1" })).toContain("The bonus is not paid then.");
  });
  it("is not told by its name", async () => {
    expect(await closeText({ bonusYearId: null })).toContain("The rest is not taken or paid any more.");
  });
});

describe("decisions that were replaced", () => {
  it("says who changed a decision of a month, and keeps what was thrown away as it was", async () => {
    const leftOut = [{ userId: "u4", name: "Chand Sample", reason: "Disputed days", by: "Dev Sample" }];
    await runAt({ earlier: [
      { id: "n1", discardedBy: null, discardedAt: null, replacedBy: "Gita Sample", replacedAt: "2027-02-05T10:00:00.000Z", leftOut },
      { id: "r0", discardedBy: "Dev Sample", discardedAt: "2027-02-02T10:00:00.000Z", leftOut }
    ] });
    const section = named("Left out before")!.textContent;
    expect(section).toContain("Changed by Gita Sample on 5 Feb 2027.");
    expect(section).toContain("Thrown away by Dev Sample on 2 Feb 2027.");
    expect(section).not.toContain("Thrown away by Gita");
  });

  it("says who changed a decision of a bonus", async () => {
    const decisions = { percent: null, percentNote: "Board", minimumWages: [], minimumWagesNote: "", paidDuringYear: { takeOff: false, note: "" }, people: [], payMonth: "2027-08" };
    routes({ "/hr/salary/bonus/b1": { id: "b1", firstMonth: "2026-04", lastMonth: "2027-03", state: "NEW", trial: false, seen: 1, decisions, decidedBy: asha, named: [], startedBy: asha, sentBy: null, approvedBy: null, approvedAt: null, counts: { DUE: 0, NONE: 0, LEFT_OUT: 0, REFUSED: 0 }, totals: null, stopped: null, sentBackReason: "", blockers: [], approveBarred: null, decideBarred: null, notChecked: null, rules: [], can: {},
      earlier: [{ id: "b1", discardedBy: null, discardedAt: null, replacedBy: { id: "u8", name: "Gita Sample", avatarUrl: null }, replacedAt: "2027-05-01T10:00:00.000Z", decidedBy: asha, decisions }] } });
    mount(createElement(PeopleSalaryBonusPage), "/app/people/salary/bonus/:id", "/app/people/salary/bonus/b1");
    await settle();
    expect(text()).toContain("Decisions by Asha Sample. Changed by Gita Sample on 1 May 2027.");
    expect(text()).not.toContain("Thrown away");
  });
});

describe("tax-free amounts used before", () => {
  const earlier = (taxFreeUsed: unknown, id = "s0") => ({ id, lastDay: "2025-06-30", leaveDays: 5, taxFreeUsed });

  it("takes the most of each, and knows when one is not known", () => {
    expect(taxFreeBefore()).toEqual({ gratuity: null, leave: null, unknown: false });
    expect(taxFreeBefore([earlier({ gratuity: "900.00", leave: "20000.00" }), earlier({ gratuity: "100000.00", leave: "3000.00" }), earlier(null)])).toEqual({ gratuity: "100000.00", leave: "20000.00", unknown: true });
  });

  it("offers them as suggestions that are taken on purpose", async () => {
    await settlementAt({ earlier: [earlier({ gratuity: "100000.00", leave: "20000.00" })] });
    await click("Enter decisions");
    expect(field("Tax-free gratuity used before").value).toBe("");
    await click("Use it: the suggestion for tax-free gratuity used before");
    await click("Use it: the suggestion for tax-free leave pay used before");
    expect(field("Tax-free gratuity used before").value).toBe("100000.00");
    expect(field("Tax-free leave pay used before").value).toBe("20000.00");
  });

  it("says when it is not known here any more", async () => {
    await settlementAt({ earlier: [earlier(null)] });
    await click("Enter decisions");
    expect(text()).toContain("is not known here any more");
    expect(button("Use it: the suggestion for tax-free gratuity used before")).toBeUndefined();
  });
});

describe("refusals of a person", () => {
  const SENTENCE = "The set-up has other figures from before than June 2026 was approved with. Enter those again, or enter everything the company paid them in this tax year.";
  const refused = (code: string) => [{ userId: "u9", name: "Bela Sample", code, reason: SENTENCE }];

  it("shows the whole sentence, and the set-up where it helps", async () => {
    for (const code of ["EARLIER_MONTHS_DIFFER", "EARLIER_BY_HAND", "EARLIER_TWICE"]) {
      await runAt({ refused: refused(code) });
      expect(text(), code).toContain(SENTENCE);
      expect(named("Open Salary set-up for Bela Sample")!.getAttribute("href"), code).toBe("/app/people/salary/setup");
      act(() => root!.unmount());
      root = undefined;
      document.body.innerHTML = "";
    }
  });

  it("offers no set-up where an entry there would not help, or to somebody who may not set up", async () => {
    for (const code of ["OTHER_JOINING_DAY", "SETTLED_IN_MONTH", "TAX_FREE_USED"]) {
      await runAt({ refused: refused(code) });
      expect(text(), code).toContain(SENTENCE);
      expect(named("Open Salary set-up for Bela Sample"), code).toBeNull();
      act(() => root!.unmount());
      root = undefined;
      document.body.innerHTML = "";
    }
    await runAt({ refused: refused("EARLIER_BY_HAND") }, { "/hr/salary/access": { ...ACCESS, setup: false } });
    expect(named("Open Salary set-up for Bela Sample")).toBeNull();
  });
});
