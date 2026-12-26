/** The rules of exits and pay without a database (programme phase 8): contract helpers, due dates, numbers, pay lines, files and columns. */
import { describe, expect, it } from "vitest";
import {
  HR_DEFAULT_EXIT_SETTINGS,
  HR_DEFAULT_PAY_SETTINGS,
  formatHrPayChange,
  hrAttritionTenths,
  hrExitNumbersQuerySchema,
  hrExitSettingsInputSchema,
  hrHideSmallCounts,
  hrPayBasic,
  hrPayChange,
  hrPayRoundCreateSchema,
  hrPaySettingsInputSchema,
  hrRaisePay,
  hrSettlementState,
  type HrPay
} from "@timesheet/shared";

const { groupsOf, groupsOfHalves, headcountOn, leaverNumbers, leftEarly } = await import("../../src/services/hr-exit-work/numbers-rules.js");
const { exitPeriodOf, headcountDays } = await import("../../src/services/hr-exit-work/period.js");
const { hrAreaReminderDue, hrSettlementAlertDue } = await import("../../src/services/hr-exit-work/ticks.js");
const { hrBestCandidate } = await import("../../src/services/hr-exit-work/handover-suggest.js");
const { issueBlock, letterBlock } = await import("../../src/services/hr-letters/exit-letters.js");
const { payInForce, payLiveKey, payRecordState } = await import("../../src/services/hr-pay/records.js");
const { payLineProblem, payRoundCounts, payRoundHash, payRoundMoney } = await import("../../src/services/hr-pay/round-rules.js");
const { payFileAmount, payFileDay, planPayRow } = await import("../../src/services/hr-pay/load-rules.js");
const { changeBefore, payDateProblem } = await import("../../src/services/hr-pay/person.js");
const { lastDayOfMonth, payCells } = await import("../../src/services/hr-pay/export-columns.js");
const { payKnownAt } = await import("../../src/services/hr-pay/export-check.js");

const day = (d: string) => new Date(`${d}T00:00:00.000Z`);
const groups = (...counts: number[]) => counts.map((count, i) => ({ name: `G${i + 1}`, count }));
const PAY = (basic: number, hra = 0): HrPay => ({ currency: "INR", lines: [{ label: "Basic pay", amount: basic, basic: true }, { label: "House rent allowance", amount: hra, basic: false }] });

describe("small groups", () => {
  it("a small group is hidden, and never the only one that is missing", () => {
    // 9 + 6 + 3: the 3 alone could be worked out from the total, so the 6 joins it.
    expect(hrHideSmallCounts(groups(9, 6, 3))).toEqual({ items: [{ name: "G1", count: 9 }], others: 9, hidden: false, total: 18 });
    expect(hrHideSmallCounts(groups(3))).toEqual({ items: [], others: null, hidden: true, total: null });
    expect(hrHideSmallCounts(groups(9, 3, 2))).toMatchObject({ items: [{ count: 9 }], others: 5 });
    // Groups of one size go together: which of them stands first says nothing.
    expect(hrHideSmallCounts(groups(6, 6, 1))).toEqual({ items: [], others: 13, hidden: false, total: 13 });
    expect(hrHideSmallCounts(groups(5, 5))).toMatchObject({ others: null, total: 10 });
    expect(hrHideSmallCounts([])).toEqual({ items: [], others: null, hidden: false, total: 0 });
  });

  it("no answer leaves a rest of one to four people, whatever the counts", () => {
    for (let a = 0; a <= 8; a++)
      for (let b = 0; b <= 8; b++)
        for (let c = 0; c <= 8; c++) {
          const out = hrHideSmallCounts(groups(a, b, c).filter((g) => g.count > 0));
          for (const i of out.items) expect(i.count).toBeGreaterThanOrEqual(5);
          if (out.others !== null) expect(out.others).toBeGreaterThanOrEqual(5);
          if (!out.hidden) expect(out.items.reduce((n, i) => n + i.count, 0) + (out.others ?? 0)).toBe(out.total);
        }
  });

  it("two windows that share a half year are made of halves that are hidden on their own", () => {
    const [first, second, third] = [Array(6).fill("Sales"), [...Array(5).fill("Sales"), "Legal"], Array(5).fill("Legal")] as string[][];
    const early = groupsOfHalves([first, second]);
    expect(early.items.concat({ name: "rest", count: early.others ?? 0 }).reduce((n, i) => n + i.count, 0)).toBe(12);
    // One lawyer left in the second half: neither window says so.
    expect(JSON.stringify([early, groupsOfHalves([second, third])])).not.toContain('"count":1');
    expect(groupsOf(["A", "A"])).toMatchObject({ hidden: true, total: null });
  });

  it("the departments of the leavers too: one person of a half year does not follow from two windows", () => {
    const left = (department: string, lastDay: string, n: number) => Array.from({ length: n }, () => ({ resigned: true, joined: null, lastDay: day(lastDay), department }));
    // Legal: four in the first half, one in the second. Five in all, which one window alone would show.
    const all = [...left("Sales", "2026-03-31", 6), ...left("Legal", "2026-04-30", 4), ...left("Sales", "2026-08-31", 6), ...left("Legal", "2026-09-30", 1)];
    const { departments } = leaverNumbers(all, [100], day("2026-07-01"));
    expect(departments.items.map((i) => i.name)).not.toContain("Legal");
    expect(departments.items.reduce((n, i) => n + i.count, 0) + (departments.others ?? 0)).toBe(17);
    expect(leaverNumbers(all.slice(0, 10), [100], day("2026-01-01")).departments).toMatchObject({ others: 10 });
  });

  it("the twelve months end in June or December only", () => {
    for (const to of ["2026-06", "2026-12"]) expect(hrExitNumbersQuerySchema.parse({ to })).toEqual({ to });
    expect(hrExitNumbersQuerySchema.parse({})).toEqual({});
    for (const to of ["2026-01", "2026-07", "2026-6", "1999-12", "2026-12-31"]) expect(hrExitNumbersQuerySchema.safeParse({ to }).success, to).toBe(false);
    expect(hrExitNumbersQuerySchema.safeParse({ from: "2026-01" }).success).toBe(false);
    expect(exitPeriodOf("2026-12")).toMatchObject({ from: "2026-01", to: "2026-12" });
    expect([exitPeriodOf(undefined, day("2026-12-26")).to, exitPeriodOf(undefined, day("2026-06-30")).to, exitPeriodOf(undefined, day("2026-07-01")).to]).toEqual(["2026-06", "2025-12", "2026-06"]);
    expect(headcountDays(exitPeriodOf("2026-06")).map((d) => d.toISOString().slice(0, 10))).toEqual(expect.arrayContaining(["2025-07-01", "2026-07-01"]));
  });

  it("attrition: leavers per hundred, half up, null without people", () => {
    expect(hrAttritionTenths(10, Array(13).fill(120))).toBe(83);
    expect(hrAttritionTenths(1, [16])).toBe(63);
    expect(hrAttritionTenths(3, [0, 0])).toBeNull();
    const people = [{ id: "a", joined: day("2026-01-01"), left: null }, { id: "b", joined: day("2026-01-01"), left: day("2026-03-31") }, { id: "c", joined: day("2026-01-01"), left: "UNKNOWN" as const }];
    expect([headcountOn(people, day("2026-03-31")), headcountOn(people, day("2026-04-01")), headcountOn(people, day("2025-12-31"))]).toEqual([2, 1, 0]);
    expect([leftEarly({ joined: day("2025-05-01"), lastDay: day("2026-04-30") }), leftEarly({ joined: day("2025-05-01"), lastDay: day("2026-05-01") })]).toEqual([true, false]);
    expect(leaverNumbers([], [], day("2026-01-01"))).toMatchObject({ leavers: 0, averageHeadcount: 0, attritionTenths: null });
  });
});

describe("the final settlement", () => {
  it("its state follows from two days and the warning day", () => {
    const at = (today: string, paidOn: string | null = null, dueOn: string | null = "2026-12-10") => hrSettlementState({ dueOn, paidOn, warnFrom: "2026-12-08" }, today);
    expect([at("2026-12-07"), at("2026-12-08"), at("2026-12-10"), at("2026-12-11")]).toEqual(["WAITING", "DUE_SOON", "DUE_TODAY", "OVERDUE"]);
    expect([at("2027-01-01", "2026-12-10"), at("2027-01-01", "2026-12-11"), at("2027-01-01", "2026-12-11", null), at("2027-01-01", null, null)]).toEqual(["PAID_ON_TIME", "PAID_LATE", "PAID", "NOT_SET"]);
  });

  it("alerts: from the warning day, daily until three days late, then weekly", () => {
    const due = (today: string, remindedOn: string | null) => hrSettlementAlertDue({ dueOn: day("2026-12-10"), warnDays: 2, remindedOn: remindedOn ? day(remindedOn) : null }, day(today));
    expect([due("2026-12-07", null), due("2026-12-08", null), due("2026-12-08", "2026-12-08"), due("2026-12-13", "2026-12-12")]).toEqual([false, true, false, true]);
    expect([due("2026-12-14", "2026-12-13"), due("2026-12-20", "2026-12-13")]).toEqual([false, true]);
  });

  it("an area is asked at once, on the last day, and weekly", () => {
    const due = (today: string, toldOn: string | null) => hrAreaReminderDue({ lastDay: day("2026-12-10"), toldOn: toldOn ? day(toldOn) : null }, day(today));
    expect([due("2026-12-01", null), due("2026-12-05", "2026-12-01"), due("2026-12-10", "2026-12-08"), due("2026-12-11", "2026-12-10"), due("2026-12-17", "2026-12-10")]).toEqual([true, false, true, false, true]);
  });

  it("the settings: every check has one area that is on, and the manager's area names nobody", () => {
    const on = { ...HR_DEFAULT_EXIT_SETTINGS, clearanceOn: true };
    expect(hrExitSettingsInputSchema.safeParse(on).success).toBe(true);
    const areas = (change: (a: (typeof on.areas)[number]) => object) => ({ ...on, areas: on.areas.map((a) => ({ ...a, ...change(a) })) });
    for (const bad of [areas((a) => (a.area === "IT" ? { on: false } : {})), areas((a) => (a.area === "ADMIN" ? { checks: ["ASSETS"] } : {})), areas((a) => (a.area === "MANAGER" ? { ownerIds: ["11111111-1111-4111-8111-111111111111"] } : {})), { ...on, settlementDays: 0 }, { ...on, areas: on.areas.slice(1) }])
      expect(hrExitSettingsInputSchema.safeParse(bad).success).toBe(false);
    expect(hrPaySettingsInputSchema.safeParse(HR_DEFAULT_PAY_SETTINGS).success).toBe(true);
  });
});

describe("handover and letters", () => {
  it("suggests who resolved most there, then who has least open, then by name", () => {
    const c = (id: string, resolved: number, open: number) => ({ id, name: id, resolved, open });
    expect(hrBestCandidate([c("a", 1, 0), c("b", 3, 9)])).toEqual({ id: "b", why: "RESOLVED_HERE" });
    expect(hrBestCandidate([c("b", 0, 2), c("a", 0, 2), c("z", 0, 3)])).toEqual({ id: "a", why: "ON_PROJECT" });
    expect(hrBestCandidate([])).toBeNull();
  });

  it("an exit letter needs an accepted exit, and is issued on the last day at the earliest", () => {
    expect(letterBlock("RELIEVING", { open: true }, null)).toContain("exit is accepted");
    expect(letterBlock("EXPERIENCE", { open: false }, day("2026-12-10"))).toBeNull();
    expect(issueBlock("RELIEVING", day("2026-12-10"), day("2026-12-09"))).toContain("last working day");
    expect(issueBlock("RELIEVING", day("2026-12-10"), day("2026-12-10"))).toBeNull();
    expect(issueBlock("CONFIRMATION", day("2026-12-10"), day("2026-12-01"))).toBeNull();
  });
});

describe("pay", () => {
  it("raises every line half up, and says the change towards zero", () => {
    expect(hrRaisePay(PAY(1_200_000, 333), 850)).toEqual(PAY(1_302_000, 361));
    expect([hrPayChange(1_200_000, 1_302_000), hrPayChange(3, 2), hrPayChange(0, 5)]).toEqual([850, -3333, null]);
    expect([formatHrPayChange(850), formatHrPayChange(-225), formatHrPayChange(1000), formatHrPayChange(5)]).toEqual(["8.5%", "-2.25%", "10%", "0.05%"]);
    expect([hrPayBasic(PAY(499, 501), 50).ok, hrPayBasic(PAY(500, 500), 50).ok, hrPayBasic(PAY(1, 99), 0).ok]).toEqual([false, true, true]);
  });

  it("the record in force is the latest live one that has started", () => {
    const r = (id: string, effectiveFrom: string, live = true, endedAs: string | null = null) => ({ id, effectiveFrom, live, endedAs, pay: PAY(100), total: 100 });
    const all = [r("later", "2027-04-01"), r("wrong", "2026-10-01", false, "REMOVED"), r("now", "2026-04-01"), r("old", "2026-04-01", false, "REPLACED"), r("first", "2025-04-01")];
    expect(payInForce(all, "2026-12-26")?.id).toBe("now");
    expect(payInForce(all, "2025-03-31")).toBeNull();
    expect(all.map((x) => payRecordState(x, "now", "2026-12-26"))).toEqual(["UPCOMING", "REMOVED", "CURRENT", "REPLACED", "PAST"]);
    expect(changeBefore([r("b", "2027-01-01"), r("a", "2026-01-01")].map((x, i) => ({ ...x, total: i === 0 ? 110 : 100 })), { ...r("b", "2027-01-01"), total: 110 })).toBe(1000);
    expect(payLiveKey("u", "2026-04-01")).toBe("u:2026-04-01");
    expect(payLiveKey("u".repeat(191), "2026-04-01")).toMatch(/^[0-9a-f]{64}$/);
  });

  it("the first day: at most a year back or ahead, never before they joined", () => {
    const at = (d: string, joinDate: string | null = "2026-06-01") => payDateProblem(d, { today: day("2026-12-26"), joinDate });
    expect([at("2026-06-01"), at("2027-12-01")]).toEqual([null, null]);
    expect(at("2026-05-31")).toContain("joining date");
    expect(at("2025-01-01")).toContain("too long ago");
    expect(at("2028-01-01")).toContain("next year");
  });

  const line = { kind: "REVIEW" as const, decision: "RAISE" as const, active: true, leaving: false, waiting: false, current: { id: "r1", currency: "INR", total: 100 }, baseRecordId: "r1", currency: "INR", newTotal: 110, designationInUse: null };
  it("what stops a line of a review, and of a load", () => {
    expect(payLineProblem(line)).toBeNull();
    for (const [change, problem] of [
      [{ active: false }, "LEFT"], [{ leaving: true }, "LEAVING"], [{ waiting: true }, "WAITING"], [{ current: null }, "NO_PAY"], [{ baseRecordId: "r0" }, "PAY_CHANGED"],
      [{ currency: "USD" }, "OTHER_CURRENCY"], [{ newTotal: 99 }, "LOWER"], [{ designationInUse: false }, "DESIGNATION_GONE"]
    ] as const) expect(payLineProblem({ ...line, ...change }), problem).toBe(problem);
    expect(payLineProblem({ ...line, decision: "NO_CHANGE", active: false })).toBeNull();
    expect(payLineProblem({ ...line, kind: "LOAD" })).toBe("PAY_CHANGED");
    expect(payLineProblem({ ...line, kind: "LOAD", current: null, baseRecordId: null })).toBeNull();
  });

  it("the cost is added up from the lines; only raises count", () => {
    const l = (decision: "OPEN" | "NO_CHANGE" | "RAISE" | "PROMOTION", pay: HrPay | null) => ({ decision, problem: null, pay, currentTotal: 100 });
    const lines = [l("RAISE", PAY(110)), l("PROMOTION", PAY(30, 100)), l("NO_CHANGE", null), l("OPEN", null)];
    expect(payRoundMoney(lines, 39)).toEqual({ budget: 39, cost: 40, left: -1, over: true });
    expect(payRoundMoney(lines, null)).toEqual({ budget: null, cost: 40, left: null, over: false });
    expect(payRoundCounts(lines, 50)).toEqual({ OPEN: 1, NO_CHANGE: 1, RAISE: 1, PROMOTION: 1, problems: 0, belowBasic: 1 });
  });

  it("an approval covers every figure, person, day and note, in any order of the lines", () => {
    const round = { id: "r", version: 3, effectiveFrom: "2027-04-01", currency: "INR", budget: 1000, overBudgetNote: "" };
    const a = { id: "a", userId: "u1", version: 1, decision: "RAISE", effectiveFrom: null, baseRecordId: "x", designationId: null, pay: PAY(110), note: "" };
    const b = { ...a, id: "b", userId: "u2" };
    const hash = payRoundHash(round, [a, b]);
    expect(payRoundHash(round, [b, a])).toBe(hash);
    for (const other of [payRoundHash({ ...round, budget: 1001 }, [a, b]), payRoundHash(round, [a]), payRoundHash(round, [{ ...a, pay: PAY(111) }, b]), payRoundHash(round, [{ ...a, note: "x" }, b]), payRoundHash(round, [{ ...a, designationId: "d" }, b])]) expect(other).not.toBe(hash);
  });

  it("a pay file: whole numbers, real days, and messages that repeat nothing", () => {
    expect(["12,00,000", " 1200000 ", "", "12.5", "-3", "1e6", "₹12", "9".repeat(17)].map(payFileAmount)).toEqual([1_200_000, 1_200_000, 0, null, null, null, null, null]);
    expect(["2026-02-28", "2026-02-30", "28/02/2026"].map(payFileDay)).toEqual(["2026-02-28", null, null]);
    const parts = [{ label: "Basic pay", basic: true }, { label: "HRA", basic: false }];
    const person = { userId: "u", joinDate: "2026-01-01", hasPay: false, inReview: false, own: false };
    const plan = (amounts: string[], who: Partial<typeof person> | null = {}, effectiveFrom = "2026-04-01") => planPayRow({ person: "asha@x.io", effectiveFrom, amounts }, parts, "INR", who === null ? undefined : { ...person, ...who }, "2027-12-26");
    expect(plan(["1000", ""])).toEqual({ userId: "u", effectiveFrom: "2026-04-01", pay: { currency: "INR", lines: [{ label: "Basic pay", amount: 1000, basic: true }, { label: "HRA", amount: 0, basic: false }] } });
    for (const refused of [plan(["1000", "MARKER"]), plan(["1000"]), plan(["1", "1"], null), plan(["1", "1"], { own: true }), plan(["1", "1"], { hasPay: true }), plan(["1", "1"], {}, "2025-12-31"), plan(["1", "1"], {}, "2028-01-01"), plan(["", ""])]) {
      expect(typeof refused).toBe("string");
      expect(refused).not.toMatch(/MARKER|asha/);
    }
  });

  it("the payroll columns always add up, also for a part that has no column", () => {
    const parts = HR_DEFAULT_PAY_SETTINGS.components;
    const pay: HrPay = { currency: "INR", lines: [{ label: " basic PAY ", amount: 600, basic: true }, { label: "Car", amount: 50, basic: false }, { label: "House rent allowance", amount: 350, basic: false }] };
    const cells = payCells({ pay, total: 1000, effectiveFrom: "2026-04-01" }, parts);
    expect(cells).toEqual(["1000", "INR", "2026-04-01", "600", "0", "350", "0", "50"]);
    expect(cells.slice(3).reduce((n, c) => n + Number(c), 0)).toBe(1000);
    expect(payCells(null, parts)).toEqual(Array(8).fill(""));
    expect([lastDayOfMonth("2028-02"), lastDayOfMonth("2026-12")]).toEqual(["2028-02-29", "2026-12-31"]);
  });

  it("what was known at the lock: a later approval or removal does not count then", () => {
    const s = (id: string, from: string, approvedAt: string, endedAt: string | null = null) => ({ id, userId: "u", effectiveFrom: day(from), approvedAt: day(approvedAt), endedAt: endedAt ? day(endedAt) : null });
    const spells = [s("new", "2026-11-01", "2026-12-05"), s("old", "2026-04-01", "2026-04-01", "2026-12-06")];
    expect([payKnownAt(spells, "2026-11-30", null), payKnownAt(spells, "2026-11-30", day("2026-12-01")), payKnownAt(spells, "2026-03-31", null)]).toEqual(["new", "old", null]);
  });

  it("a load asks for no budget, cycle or proposals, and a review needs their last day", () => {
    const base = { name: "April", kind: "REVIEW", effectiveFrom: "2027-04-01", currency: "INR", budget: null, managersPropose: false, proposeBy: null, cycleId: null, departmentIds: [] };
    expect(hrPayRoundCreateSchema.safeParse(base).success).toBe(true);
    for (const bad of [{ ...base, kind: "LOAD", budget: 5 }, { ...base, managersPropose: true }, { ...base, proposeBy: "2027-03-01" }, { ...base, status: "DONE" }]) expect(hrPayRoundCreateSchema.safeParse(bad).success).toBe(false);
  });
});
