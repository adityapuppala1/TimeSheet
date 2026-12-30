/**
 * What must hold for ANY person and month. Inputs are made by a small generator with fixed seeds, so a failure names its seed and comes back
 * every time.
 */
import { describe, expect, it } from "vitest";
import { correctionBetween } from "../../src/services/salary-tax/engine/corrections.js";
import { Explanation } from "../../src/services/salary-tax/engine/explain.js";
import { taxForYear } from "../../src/services/salary-tax/engine/income-tax.js";
import { rupees, sum } from "../../src/services/salary-tax/engine/money.js";
import { calculateMonth, type MonthInput, type MonthResult } from "../../src/services/salary-tax/engine/month.js";
import { openExampleRuleBook } from "../../src/services/salary-tax/engine/rule-book.js";
import { EXAMPLE_RULES, exampleBook, exampleRule, NEW_REGIME, providentFundValues } from "../fixtures/payroll-example-rules.js";
import { monthInput, part, taxFacts } from "../fixtures/payroll-example-month.js";

const RUNS = 400;
const seeds = Array.from({ length: RUNS }, (_, i) => i + 1);
/** mulberry32. */
function generator(seed: number) {
  let a = seed * 0x9e3779b9;
  const next = () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const upTo = (n: number) => Math.floor(next() * (n + 1));
  return { upTo, yes: (chance = 0.5) => next() < chance, amount: (most: number) => `${upTo(most)}.${String(upTo(99)).padStart(2, "0")}`, pick: <T>(all: readonly T[]): T => all[upTo(all.length - 1)] };
}

const MONTHS = ["2026-04", "2026-08", "2026-09", "2026-10", "2026-12", "2027-02", "2027-03"];

function anyMonth(seed: number): MonthInput {
  const g = generator(seed);
  const month = g.pick(MONTHS);
  const most = g.pick([20_000, 60_000, 900_000]);
  const pay = (from: string) => ({ from, components: [part("BASIC", g.amount(most), "BASIC"), part("HRA", g.amount(most), "HOUSE_RENT"), part("SPECIAL", g.amount(most), "COUNTED"), part("CONVEYANCE", g.amount(5000), "CONVEYANCE")] });
  const joinedOn = g.yes(0.2) ? `${month}-${String(1 + g.upTo(14)).padStart(2, "0")}` : "2019-04-01";
  const lastWorkingDay = g.yes(0.2) ? `${month}-${String(16 + g.upTo(12))}` : null;
  const day = () => `${month}-${String(15 + g.upTo(1)).padStart(2, "0")}`;
  const state = g.pick(["IN-KA", "IN-MH", "IN-TG", "IN-DL"]);
  return monthInput({
    month,
    joinedOn,
    lastWorkingDay,
    pay: g.yes(0.3) ? [pay("2019-04-01"), pay(`${month}-10`)] : [pay("2019-04-01")],
    unpaid: g.pick([[], [{ day: day(), part: "FULL" as const }], [{ day: "15", part: "HALF" as const }, { day: "15", part: "HALF" as const }].map((u) => ({ ...u, day: `${month}-15` }))]),
    oneOffs: g.yes(0.3) ? [{ code: "INCENTIVE", label: "Incentive", amount: rupees(g.amount(most)), wageClass: "OUTSIDE", taxable: true, professionalTax: true }] : [],
    expenses: g.yes(0.3) ? [{ code: "TRAVEL", label: "Travel", amount: rupees(g.amount(9000)) }] : [],
    returned: seed % 4 === 0 ? [{ code: "RETURN:1", label: "Returned", amount: BigInt(seed * 137) }] : [],
    recoveries: g.yes(0.4) ? [{ code: "ADVANCE", label: "Advance", ground: "ADVANCE", amount: rupees(g.amount(most)) }] : [],
    loans: g.yes(0.4) ? [{ code: "LOAN", label: "Loan", outstanding: rupees(g.amount(most)), instalment: rupees(g.amount(9000)), yearlyInterestPercent: g.pick([null, "7.5"]) }] : [],
    settleLoans: g.yes(0.2),
    providentFund: { memberFrom: joinedOn, pensionFrom: g.yes(0.7) ? joinedOn : null, notInPensionReason: "Test", employeeOnFullWages: g.yes(0.2), employerOnFullWages: g.yes(0.1), higherPension: false },
    stateInsurance: { workplaceCovered: g.yes(0.8), coveredEarlierInPeriod: g.yes(0.3), disabled: g.yes(0.1), employerShareWaived: false },
    state: { state, taxGroup: state === "IN-MH" ? g.pick(["MEN", "WOMEN"]) : "ANY" },
    tax: taxFacts({ regime: g.pick(["NEW", "OLD"]), age: g.pick([30, 62, 81]), otherIncome: rupees(g.amount(50_000)), earlier: { taxable: rupees(g.amount(500_000)), professionalTax: 0n, taxDeducted: rupees(g.amount(20_000)) } })
  });
}

const book = exampleBook();
const amounts = (r: MonthResult) => (["earnings", "expenses", "returned", "deductions", "employerCosts"] as const).map((k) => sum(r[k].map((l) => l.amount)));

describe("any month", () => {
  it.each(seeds)("seed %i adds up, is never negative without a reason, and is explained", (seed) => {
    const input = anyMonth(seed);
    const kept = structuredClone(input);
    const r = calculateMonth(book, input);
    expect(input).toEqual(kept);
    expect(amounts(r)).toEqual([r.gross, r.expensesTotal, r.returnedTotal, r.deductionsTotal, r.employerCostsTotal]);
    expect(r.gross + r.expensesTotal + r.returnedTotal - r.deductionsTotal + r.rounding).toBe(r.netPay - r.owed);
    // Repaid expenses and returned contributions are always paid in full, and income tax never makes anybody owe.
    const apart = r.expensesTotal + r.returnedTotal;
    expect(r.netPay >= apart && r.owed >= 0n && (r.netPay === apart || r.owed === 0n)).toBe(true);
    // And change nothing else of the month.
    const rest: Partial<ReturnType<typeof calculateMonth>> = { ...calculateMonth(book, { ...input, returned: [] }) };
    delete rest.netPay;
    delete rest.returned;
    delete rest.returnedTotal;
    delete rest.explanation;
    expect(r).toMatchObject(rest);
    expect(r.owed === 0n || !r.deductions.some((l) => l.code === "INCOME_TAX")).toBe(true);
    expect(r.owed > 0n).toBe(r.owedReason !== null);
    expect([...r.earnings, ...r.deductions, ...r.employerCosts].every((l) => l.amount >= 0n)).toBe(true);

    // Every line of the result has its line in the explanation, with the same amount.
    for (const l of [...r.earnings, ...r.deductions, ...r.employerCosts]) expect(r.explanation.find((e) => e.code === l.code)?.amount).toBe(l.amount);
    expect(r.explanation.every((e) => e.how !== "")).toBe(true);
    expect(r.example).toBe(true);
    expect(r.ruleIds.every((id) => id.startsWith("EXAMPLE-"))).toBe(true);

    // Recoveries stay in the limit and nothing of them is lost.
    const taken = r.deductions.find((d) => d.code === "ADVANCE")?.amount ?? 0n;
    expect(taken + sum(r.carriedForward.map((c) => c.amount))).toBe(sum(input.recoveries.map((c) => c.amount)));
    for (const [i, loan] of r.loans.entries()) expect(loan.outstanding + loan.paid).toBe(input.loans[i].outstanding + loan.interest);
    const free = r.deductions.filter((d) => d.code === "ADVANCE" || d.code === "LOAN").reduce((t, d) => t + d.amount, 0n);
    if (free > 0n) expect(r.deductionsTotal * 2n <= r.wages.payment).toBe(true);
    expect(r.wages.socialSecurity * 2n + 1n >= r.earnings.filter((e) => e.code !== "INCENTIVE").reduce((t, e) => t + e.amount, 0n)).toBe(true);
  });

  it("the same input gives the same result, in whatever order the rules come", () => {
    const turned = openExampleRuleBook([...EXAMPLE_RULES].reverse());
    for (const seed of seeds.slice(0, 100)) expect(calculateMonth(turned, anyMonth(seed))).toEqual(calculateMonth(book, anyMonth(seed)));
  });

  it("a rule cut into two equal entries gives the same contributions", () => {
    const whole = exampleBook([exampleRule("PF-1", "PROVIDENT_FUND", "IN", "2025-11-21", null, providentFundValues("25000"))], ["PF-2"]);
    const cut = exampleBook([exampleRule("PF-1", "PROVIDENT_FUND", "IN", "2025-11-21", "2026-09-16", providentFundValues("25000"))]);
    for (const seed of seeds) {
      const input = { ...anyMonth(seed), month: "2026-09", joinedOn: "2019-04-01", lastWorkingDay: null, unpaid: [], pay: [anyMonth(seed).pay[0]] };
      input.providentFund = { ...input.providentFund, memberFrom: "2019-04-01", pensionFrom: "2019-04-01" };
      const of = (r: MonthResult) => [r.deductions, r.employerCosts];
      expect(of(calculateMonth(cut, input))).toEqual(of(calculateMonth(whole, input)));
    }
  });

  it("another unpaid day never raises the pay", () => {
    for (const seed of seeds) {
      const input = { ...anyMonth(seed), joinedOn: "2019-04-01", lastWorkingDay: null, unpaid: [] as MonthInput["unpaid"] };
      let before = calculateMonth(book, input).gross;
      for (let d = 1; d <= 28; d += 1) {
        input.unpaid = [...input.unpaid, { day: `${input.month}-${String(d).padStart(2, "0")}`, part: "FULL" }];
        const now = calculateMonth(book, input).gross;
        expect(now <= before).toBe(true);
        before = now;
      }
    }
  });

  it("a corrected month and its correction pay what the right month would have paid", () => {
    let seen = 0;
    for (const seed of seeds) {
      const right = { ...anyMonth(seed), expenses: [] };
      const wrong = { ...right, pay: [{ ...right.pay[0], components: right.pay[0].components.map((c) => ({ ...c, monthly: (c.monthly * 4n) / 5n })) }] };
      const [paid, again] = [calculateMonth(book, wrong), calculateMonth(book, right)];
      const c = correctionBetween(paid, again, "Test");
      if (c === null) continue;
      seen += 1;
      expect(paid.gross + c.earnings).toBe(again.gross);
      expect(paid.taxable + c.taxable).toBe(again.taxable);
      expect(paid.employerCostsTotal + sum(c.employerCosts.map((l) => l.amount))).toBe(again.employerCostsTotal);
      expect(correctionBetween(again, paid, "Test")?.net).toBe(-c.net);
    }
    expect(seen).toBeGreaterThan(300);
  });
});

describe("any year", () => {
  const taxOf = (regime: "NEW" | "OLD", salary: bigint, age = 35) =>
    taxForYear(book.one("INCOME_TAX", `IN/${regime}`, "2026-10-01", "2026-10-31"), { salary, professionalTax: 0n, claims: [], otherIncome: 0n, houseLoss: 0n, age, resident: true }, new Explanation());

  it.each(["NEW", "OLD"] as const)("%s: more salary never means less tax", (regime) => {
    let before = 0n;
    for (let salary = 0n; salary < rupees("60000000"); salary += rupees("33337")) {
      const { tax } = taxOf(regime, salary);
      expect(tax >= before).toBe(true);
      before = tax;
    }
  });

  it("just above the rebate and each surcharge step nobody keeps less than at the step", () => {
    const steps = [["NEW", "1275000"], ["NEW", "5075000"], ["NEW", "10075000"], ["NEW", "20075000"], ["OLD", "5050000"], ["OLD", "10050000"], ["OLD", "20050000"], ["OLD", "50050000"]] as const;
    for (const [regime, at] of steps) {
      const start = taxOf(regime, rupees(at));
      for (let more = 10n; more < 200_000n; more += 777n) {
        const now = taxOf(regime, rupees(at) + more * 100n);
        // Tax and surcharge rise by no more than the income. Cess comes on top of that.
        const of = (t: typeof now) => t.bySlabs - t.rebate + t.surcharge;
        expect(of(now) - of(start) <= now.income - start.income).toBe(true);
      }
    }
  });

  it.each(["EVENLY", "AVERAGE_RATE"] as const)("%s: twelve months deduct the tax of the year", (monthlyMethod) => {
    const own = exampleBook([exampleRule("TAX-NEW", "INCOME_TAX", "IN/NEW", "2026-04-01", "2027-03-31", { ...NEW_REGIME, monthlyMethod })]);
    const names = ["2026-04", "2026-05", "2026-06", "2026-07", "2026-08", "2026-09", "2026-10", "2026-11", "2026-12", "2027-01", "2027-02", "2027-03"];
    for (const seed of seeds.slice(0, 40)) {
      const g = generator(seed);
      const pay = [{ from: "2019-04-01", components: [part("BASIC", String(50_000 + g.upTo(400_000)), "BASIC")] }];
      const earlier = { taxable: 0n, professionalTax: 0n, taxDeducted: 0n };
      let last: MonthResult | null = null;
      for (const [i, month] of names.entries()) {
        const oneOffs: MonthInput["oneOffs"] = i === 5 ? [{ code: "INCENTIVE", label: "Incentive", amount: rupees(g.amount(300_000)), wageClass: "OUTSIDE", taxable: true, professionalTax: true }] : [];
        last = calculateMonth(own, monthInput({ month, pay, oneOffs, tax: taxFacts({ earlier: { ...earlier } }) }));
        earlier.taxable += last.taxable;
        earlier.taxDeducted += last.deductions.find((d) => d.code === "INCOME_TAX")?.amount ?? 0n;
      }
      expect(earlier.taxDeducted).toBe(last?.yearTax.tax);
      expect(last?.yearTax.tax).toBe(taxOf("NEW", earlier.taxable).tax);
    }
  });
});
