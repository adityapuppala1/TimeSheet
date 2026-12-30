/**
 * Payslips a second person worked out by hand (review of 2026-12-28), checked again before they were written down here. Rules: EXAMPLE, not
 * approved. Each slip lists EVERY figure of the month: a line that is not listed must be zero.
 */
import { describe, expect, it } from "vitest";
import { contributedAfter, correctionBetween, givenBack, stillTooHigh, type PaidMonth } from "../../src/services/salary-tax/engine/corrections.js";
import { rupees, showRupees } from "../../src/services/salary-tax/engine/money.js";
import { calculateMonth, type Correction, type MonthInput, type MonthResult } from "../../src/services/salary-tax/engine/month.js";
import type { WageClass } from "../../src/services/salary-tax/engine/wages.js";
import { exampleBook, exampleRule, providentFundValues } from "../fixtures/payroll-example-rules.js";
import { monthInput, part, taxFacts } from "../fixtures/payroll-example-month.js";

const book = exampleBook();
const stop = (code: string) => expect.objectContaining({ name: "PayrollStop", code });
const pay = (...parts: Array<[string, string, WageClass]>): MonthInput["pay"] => [{ from: "2019-04-01", components: parts.map(([code, value, c]) => part(code, value, c)) }];
const earlier = (taxable: string, taxDeducted = "0") => taxFacts({ earlier: { taxable: rupees(taxable), professionalTax: 0n, taxDeducted: rupees(taxDeducted) } });
const at = (state: string, taxGroup = "ANY") => ({ state, taxGroup });
const pf = (from: string | null) => ({ memberFrom: from, pensionFrom: from, employeeOnFullWages: false, employerOnFullWages: false, higherPension: false });
const days = (month: string, n: number): MonthInput["unpaid"] => Array.from({ length: n }, (_, i) => ({ day: `${month}-${String(i + 1).padStart(2, "0")}`, part: "FULL" }));
const run = (over: Partial<MonthInput>, rules = book) => calculateMonth(rules, monthInput(over));
const plain = (v: bigint) => showRupees(v).replaceAll(",", "");
/** Everything of a result that is not zero, by its code. */
const slip = (r: MonthResult) => Object.fromEntries([["gross", r.gross], ["net", r.netPay], ["owed", r.owed], ...[...r.deductions, ...r.employerCosts].map((l): [string, bigint] => [l.code, l.amount])].flatMap(([code, v]) => (v === 0n ? [] : [[code, plain(v as bigint)]])));
const figures = (of: Record<string, string>) => Object.fromEntries(Object.entries(of).map(([k, v]) => [k, plain(rupees(v))]));
/** 12% and 12% of 25,000, 8.33% of it, and twice 0.5%. */
const TOP_PF = { PF_EMPLOYEE: "3000", PF_EMPLOYER_FUND: "917", PF_PENSION: "2083", PF_INSURANCE: "125", PF_ADMIN: "125" };
const expense = [{ code: "E", label: "E", amount: rupees("5000") }];

const august = (from: string | null, basic = "50000") => calculateMonth(book, monthInput({ month: "2026-08", pay: pay(["B", basic, "BASIC"]), providentFund: pf(from), tax: earlier("200000") }));
const between = (before: MonthResult, again: MonthResult) => correctionBetween(before, again, "Test")!;

describe("payslips worked out by hand", () => {
  it.each<[string, Partial<MonthInput>, Record<string, string>]>([
    ["1, Telangana in December", { month: "2026-12", pay: pay(["B", "18000", "BASIC"], ["H", "4000", "HOUSE_RENT"]), state: at("IN-TG"), tax: earlier("176000") }, { gross: "22000", net: "19503", PF_EMPLOYEE: "2160", ESI_EMPLOYEE: "135", PROFESSIONAL_TAX: "200", WELFARE_FUND_EMPLOYEE: "2", PF_EMPLOYER_FUND: "661", PF_PENSION: "1499", PF_INSURANCE: "90", PF_ADMIN: "90", ESI_EMPLOYER: "585", WELFARE_FUND_EMPLOYER: "5" }],
    // Income 1,352,140: 60,000 + 22,821, with cess 86,130. Less 72,000, over two months.
    ["2, Karnataka in February, three unpaid days", { month: "2027-02", pay: pay(["B", "60000", "BASIC"], ["H", "30000", "HOUSE_RENT"], ["S", "30000", "COUNTED"]), unpaid: days("2027-02", 3), tax: earlier("1200000", "72000") }, { gross: "107142.85", net: "96777.85", PROFESSIONAL_TAX: "300", INCOME_TAX: "7065", ...TOP_PF }],
    ["3, a woman in Maharashtra in June", { month: "2026-06", pay: pay(["B", "14000", "BASIC"], ["H", "7000", "HOUSE_RENT"], ["C", "4000", "CONVEYANCE"]), state: at("IN-MH", "WOMEN"), tax: earlier("50000") }, { gross: "25000", net: "23190", PF_EMPLOYEE: "1680", ESI_EMPLOYEE: "105", WELFARE_FUND_EMPLOYEE: "25", PF_EMPLOYER_FUND: "514", PF_PENSION: "1166", PF_INSURANCE: "70", PF_ADMIN: "70", ESI_EMPLOYER: "455", WELFARE_FUND_EMPLOYER: "75" }],
    ["5, the PF ceiling changes in September", { month: "2026-09", pay: pay(["B", "30000", "BASIC"], ["S", "20000", "COUNTED"]), tax: earlier("250000") }, { gross: "50000", net: "47440", PF_EMPLOYEE: "2360", PROFESSIONAL_TAX: "200", PF_EMPLOYER_FUND: "722", PF_PENSION: "1638", PF_INSURANCE: "98", PF_ADMIN: "98" }],
    ["6, surcharge in March", { month: "2027-03", pay: pay(["B", "300000", "BASIC"], ["H", "150000", "HOUSE_RENT"], ["S", "50000", "COUNTED"]), tax: earlier("5500000", "1423000") }, { gross: "500000", net: "366820", PROFESSIONAL_TAX: "200", INCOME_TAX: "129980", ...TOP_PF }],
    ["11, just above the rebate", { month: "2026-04", pay: pay(["B", "110000", "BASIC"]), state: at("IN-TG"), tax: taxFacts() }, { gross: "110000", net: "104100", PF_EMPLOYEE: "1800", PROFESSIONAL_TAX: "200", INCOME_TAX: "3900", PF_EMPLOYER_FUND: "550", PF_PENSION: "1250", PF_INSURANCE: "75", PF_ADMIN: "75" }]
  ])("%s", (_name, over, expected) => expect(slip(run(over))).toEqual(figures(expected)));
});

describe("income tax is never taken without pay", () => {
  const october = (unpaid: number) => run({ pay: pay(["B", "200000", "BASIC"]), state: at("IN-TG"), unpaid: days("2026-10", unpaid), expenses: expense, tax: earlier("1200000", "146250") });
  it("8, a whole month without pay: the expense is repaid, and the tax waits", () => {
    const r = october(31);
    expect(slip(r)).toEqual(figures({ net: "5000" }));
    // Income 2,125,000: 200,000 + 31,250, with cess 240,500. Less 146,250, over six months: 15,708.33.
    expect(plain(r.taxNotTaken)).toBe("15708.00");
    expect(r.remarks.join(" ")).toMatch(/later months/i);
  });
  it("takes all of it when the pay is enough, and only what is left when it is not", () => {
    const [enough, short] = [october(28), october(29)];
    expect([enough.gross, enough.deductionsTotal, enough.netPay, enough.taxNotTaken].map(plain)).toEqual(["19354.84", "19020.00", "5334.84", "0.00"]);
    expect(slip(enough)).toMatchObject(figures({ PF_EMPLOYEE: "2323", PROFESSIONAL_TAX: "150", INCOME_TAX: "16547" }));
    // 12,903.23 less PF 1,548 leaves 11,355.23, and 16,267 is due.
    expect([short.netPay, short.taxNotTaken, short.owed].map(plain)).toEqual(["5000.23", "4912.00", "0.00"]);
    expect(slip(short)).toMatchObject(figures({ PF_EMPLOYEE: "1548", INCOME_TAX: "11355" }));
  });
  it("catches up in the next month", () => {
    const next = (deducted: string) => run({ month: "2026-11", pay: pay(["B", "200000", "BASIC"]), state: at("IN-TG"), tax: earlier("1200000", deducted) }).deductions.find((d) => d.code === "INCOME_TAX")!.amount;
    // 1,200,000 + 5 x 200,000 = 2,200,000: tax 240,500. Less 146,250, over five months.
    expect(plain(next("146250"))).toBe("18850.00");
  });
  it("says that a professional must decide when no month is left", () => {
    const r = run({ month: "2027-03", pay: pay(["B", "200000", "BASIC"]), state: at("IN-TG"), unpaid: days("2027-03", 31), tax: earlier("2200000", "200000") });
    expect(plain(r.taxNotTaken)).toBe("40500.00");
    expect(r.remarks.join(" ")).toContain("payroll professional must decide");
  });
  it("12, never takes a repaid expense for the welfare fund either", () => {
    const r = run({ month: "2026-12", unpaid: days("2026-12", 31), expenses: expense, tax: earlier("400000") });
    expect(slip(r)).toEqual(figures({ net: "5000", owed: "50", WELFARE_FUND_EMPLOYEE: "50", WELFARE_FUND_EMPLOYER: "100" }));
  });
});

describe("a correction carries its contributions", () => {
  const NOW = { PROFESSIONAL_TAX: "200", ...TOP_PF };
  const LATE_PF = { "PF_EMPLOYEE_2026-08": "1800", "PF_EMPLOYER_FUND_2026-08": "550", "PF_PENSION_2026-08": "1250", "PF_INSURANCE_2026-08": "75", "PF_ADMIN_2026-08": "75" };
  const october = (...corrections: Correction[]) => run({ corrections, tax: earlier("300000") });
  it("9, provident fund that was missed in August", () => {
    const r = october(between(august(null), august("2019-04-01")));
    expect(slip(r)).toEqual(figures({ gross: "50000", net: "45000", ...NOW, ...LATE_PF }));
    expect(r.tooHigh).toEqual([]);
  });
  it("9b, provident fund taken by mistake: listed, and never paid back by itself", () => {
    const r = october(between(august("2019-04-01"), august(null)));
    expect(slip(r)).toEqual(figures({ gross: "50000", net: "46800", ...NOW }));
    expect(Object.fromEntries(r.tooHigh.map((l) => [l.code, plain(l.amount)]))).toEqual(figures(LATE_PF));
    expect(r.remarks.join(" ")).toContain("with the authority");
  });
  it("13, a late rise and missed provident fund", () => {
    const r = october(between(august(null), august("2019-04-01", "51000")));
    expect(slip(r)).toEqual(figures({ gross: "51000", net: "46000", ...NOW, ...LATE_PF }));
  });
  it("less pay and missed provident fund: the pay comes back as an overpayment, the contributions are made", () => {
    const r = october(between(august(null), august("2019-04-01", "49000")));
    expect(slip(r)).toEqual(figures({ gross: "50000", net: "44000", "OVERPAID_2026-08": "1000", ...NOW, ...LATE_PF }));
  });
  it("14, an overpayment of March that is larger than the pay of April stops with the next step", () => {
    const c: Correction = { forMonth: "2026-03", reason: "Test", earnings: -rupees("1000"), taxable: -rupees("1000"), deductions: [], employerCosts: [], net: -rupees("1000") };
    expect(() => run({ month: "2026-04", unpaid: days("2026-04", 30), tax: taxFacts(), corrections: [c] })).toThrow(stop("NEEDS_DECISION"));
    expect(() => run({ month: "2026-04", unpaid: days("2026-04", 30), tax: taxFacts(), corrections: [c] })).toThrow(/2026-03.*later month/);
  });
});

describe("somebody who left in an earlier month", () => {
  const gone = (over: Partial<MonthInput>) => run({ afterLeaving: true, lastWorkingDay: "2026-09-20", settleLoans: true, pay: [], tax: earlier("280000"), ...over });
  const once = (value: string, wageClass: WageClass, professionalTax = false) => [{ code: "O", label: "O", amount: rupees(value), wageClass, taxable: true, professionalTax }];
  it("gets a correction, and nothing else of a month", () => {
    // August, 3,000 more: own PF 1,800 and the employer's 1,950 were missed too.
    const r = gone({ corrections: [between(august(null), august("2019-04-01", "53000"))] });
    expect(slip(r)).toEqual(figures({ gross: "3000", net: "1200", "PF_EMPLOYEE_2026-08": "1800", "PF_EMPLOYER_FUND_2026-08": "550", "PF_PENSION_2026-08": "1250", "PF_INSURANCE_2026-08": "75", "PF_ADMIN_2026-08": "75" }));
    expect(r.taxable).toBe(rupees("3000"));
  });
  it("gets a payment made once, and gives back half of it at most", () => {
    const r = gone({ oneOffs: once("10000", "OUTSIDE"), recoveries: [{ code: "R", label: "R", ground: "ADVANCE", amount: rupees("7000") }] });
    expect(slip(r)).toEqual(figures({ gross: "10000", net: "5000", R: "5000" }));
    expect(r.carriedForward.map((c) => plain(c.amount))).toEqual(["2000.00"]);
  });
  it("a payment on leaving is never used for a recovery", () => {
    const r = gone({ oneOffs: once("10000", "EXIT_PAYMENT"), recoveries: [{ code: "R", label: "R", ground: "ADVANCE", amount: rupees("7000") }] });
    expect(slip(r)).toEqual(figures({ gross: "10000", net: "10000" }));
  });
  it("pays income tax at once, because no month follows", () => {
    // 1,500,000 + 100,000 - 75,000 = 1,525,000: 60,000 + 48,750, with cess 113,100. Less 100,000.
    expect(slip(gone({ oneOffs: once("100000", "OUTSIDE"), tax: earlier("1500000", "100000") }))).toEqual(figures({ gross: "100000", net: "86900", INCOME_TAX: "13100" }));
  });
  it("stops when the payment counts as wages or for professional tax", () => {
    expect(() => gone({ oneOffs: once("1000", "COUNTED") })).toThrow(stop("NEEDS_DECISION"));
    expect(() => gone({ oneOffs: once("1000", "OUTSIDE", true) })).toThrow(stop("NEEDS_DECISION"));
  });
  it("is refused with days of the month, or without a last day before it", () => {
    expect(() => gone({ unpaid: days("2026-10", 1) })).toThrow(stop("INPUT_INVALID"));
    expect(() => gone({ lastWorkingDay: "2026-10-01" })).toThrow(stop("INPUT_INVALID"));
    expect(() => gone({ lastWorkingDay: null })).toThrow(stop("INPUT_INVALID"));
    expect(() => gone({ pay: pay(["B", "50000", "BASIC"]) })).toThrow(stop("INPUT_INVALID"));
  });
});

describe("a part of a month", () => {
  const four: Partial<MonthInput> = { pay: pay(["B", "40000", "BASIC"], ["H", "40000", "HOUSE_RENT"], ["C", "20000", "CONVEYANCE"]), state: at("IN-MH", "MEN"), tax: taxFacts() };
  const joiner = { ...four, joinedOn: "2026-10-10" };
  const three: Array<[string, Partial<MonthInput>]> = [
    ["4a, a joiner who was a member before", joiner],
    ["4b, a joiner who became a member that day", { ...joiner, providentFund: pf("2026-10-10") }],
    ["4c, a leaver with as many days", { ...four, lastWorkingDay: "2026-10-22" }]
  ];
  it.each(three)("%s has the whole ceiling", (_name, over) => expect(slip(run(over))).toEqual(figures({ gross: "70967.75", net: "67767.75", PROFESSIONAL_TAX: "200", ...TOP_PF })));
  it.each(three)("%s has 22 of 31 days of it when the rule reduces it", (_name, over) => {
    const byDays = exampleBook([exampleRule("PF-2", "PROVIDENT_FUND", "IN", "2026-09-17", null, { ...providentFundValues("25000"), partMonthCeiling: "BY_DAYS" })]);
    // 25,000 x 22 / 31 = 17,741.94, and 12% of it.
    expect(slip(run(over, byDays)).PF_EMPLOYEE).toBe("2129.00");
  });
});

describe("the welfare fund", () => {
  const LEFT = { gross: "16129.03", net: "14774.03", PF_EMPLOYEE: "1355", PF_EMPLOYER_FUND: "415", PF_PENSION: "940", PF_INSURANCE: "56", PF_ADMIN: "56" };
  const leaver = { month: "2026-12", lastWorkingDay: "2026-12-10", tax: earlier("400000") };
  it("7, is for people employed on the last day of the month", () => {
    expect(slip(run(leaver))).toEqual(figures(LEFT));
    expect(slip(run({ ...leaver, lastWorkingDay: "2026-12-31" }))).toMatchObject(figures({ WELFARE_FUND_EMPLOYEE: "50", WELFARE_FUND_EMPLOYER: "100" }));
    expect(slip(run({ ...leaver, lastWorkingDay: "2027-01-05" }))).toMatchObject(figures({ WELFARE_FUND_EMPLOYEE: "50", WELFARE_FUND_EMPLOYER: "100" }));
  });
  it("is for everybody employed in the month where the state's rule says so", () => {
    const all = exampleBook([exampleRule("LWF-KA", "LABOUR_WELFARE_FUND", "IN-KA", "2025-01-01", null, { type: "FLAT", employee: "50", employer: "100", months: [12], employedOnLastDay: false })]);
    expect(slip(run(leaver, all))).toEqual(figures({ ...LEFT, net: "14724.03", WELFARE_FUND_EMPLOYEE: "50", WELFARE_FUND_EMPLOYER: "100" }));
  });
});

describe("pay in kind", () => {
  it("10, is refused until a professional has decided how it counts", () => {
    expect(() => run({ pay: pay(["B", "30000", "BASIC"], ["K", "4000", "IN_KIND"]) })).toThrow(stop("NEEDS_DECISION"));
    expect(() => run({ oneOffs: [{ code: "K", label: "K", amount: 100n, wageClass: "IN_KIND", taxable: true, professionalTax: true }] })).toThrow(/in kind/i);
  });
});

describe("what was contributed once is never taken twice", () => {
  /** August again and again; each version is paid before the next. What the person has at the end, and what the company contributed. */
  type Version = Partial<MonthInput>;
  const month = (over: Version = {}) => calculateMonth(book, monthInput({ month: "2026-08", pay: pay(["B", "50000", "BASIC"]), providentFund: pf("2019-04-01"), tax: earlier("200000"), ...over }));
  const small = (basic: string, unpaid = 0): Version => ({ pay: pay(["B", basic, "BASIC"]), unpaid: days("2026-08", unpaid) });
  const GONE: Version = { unpaid: days("2026-08", 31) };
  const next = (before: PaidMonth, over: Version): { c: Correction | null; paid: PaidMonth } => {
    const again = month(over);
    return { c: correctionBetween(before, again, "Test"), paid: { ...again, contributed: contributedAfter(before, again) } };
  };
  const missed = (lines: readonly { amount: bigint }[]) => lines.reduce((t, l) => t + (l.amount > 0n ? l.amount : 0n), 0n);
  const all = (lines: readonly { code: string; amount: bigint }[] | undefined) => Object.fromEntries((lines ?? []).map((l) => [l.code, plain(l.amount)]));
  const story = (first: Version, ...later: Version[]) => {
    let paid: PaidMonth = month(first);
    let has = paid.netPay;
    let company = paid.employerCostsTotal;
    const steps: Array<Correction | null> = [];
    for (const over of later) {
      const { c, paid: now } = next(paid, over);
      has += (c?.earnings ?? 0n) - missed(c?.deductions ?? []);
      company += missed(c?.employerCosts ?? []);
      steps.push(c);
      paid = now;
    }
    return { has: plain(has), company: plain(company), steps, paid };
  };
  const EMPLOYER = { PF_EMPLOYER_FUND: "550.00", PF_PENSION: "1250.00", PF_INSURANCE: "75.00", PF_ADMIN: "75.00" };

  it("down and up: the person has 48,000 again, and the company contributed 1,950 once", () => {
    const { has, company, steps, paid } = story({}, GONE, {});
    expect([has, company]).toEqual(["48000.00", "1950.00"]);
    expect(all(steps[0]!.deductions)).toEqual({ PF_EMPLOYEE: "-1800.00", PROFESSIONAL_TAX: "-200.00" });
    expect([steps[1]!.deductions, steps[1]!.employerCosts, plain(steps[1]!.net)]).toEqual([[], [], "50000.00"]);
    expect(all(steps[1]!.usedUp)).toEqual({ PF_EMPLOYEE: "1800.00", PROFESSIONAL_TAX: "200.00", ...EMPLOYER });
    expect(stillTooHigh(paid)).toEqual([]);
    // Worked out once more: nothing changed. Also while something still lies too high.
    expect(next(paid, {}).c).toBeNull();
    expect(next(story({}, GONE).paid, GONE).c).toBeNull();
  });
  it("the next salary takes nothing for it and says why", () => {
    const { steps } = story({}, GONE, {});
    const r = run({ month: "2026-10", pay: pay(["B", "50000", "BASIC"]), corrections: [steps[1]!], tax: earlier("300000") });
    // 100,000 less the 3,000 and 200 of October itself.
    expect([r.gross, r.deductions.filter((l) => l.code !== "INCOME_TAX").reduce((t, l) => t + l.amount, 0n)].map(plain)).toEqual(["100000.00", "3200.00"]);
    expect(r.employerCosts.some((l) => l.code.includes("2026-08"))).toBe(false);
    expect(r.explanation.find((e) => e.code === "USED_UP_PF_EMPLOYEE_2026-08")?.how).toContain("nothing is taken or paid");
  });
  it("down, up, and up again: only what is above the first contribution is missing", () => {
    // 12% of 10,000 is 1,200 and of 14,000 is 1,680; 0.75% is 75 and 105. There is no professional tax on so little.
    const { steps, has } = story(small("10000"), GONE, small("10000"), small("14000"));
    expect([all(steps[1]!.deductions), all(steps[2]!.deductions), steps[2]!.usedUp]).toEqual([{}, { PF_EMPLOYEE: "480.00", ESI_EMPLOYEE: "30.00" }, []]);
    expect(has).toBe("12215.00");
    // Straight up past it, in one step.
    const once = story(small("10000"), GONE, small("14000"));
    expect([all(once.steps[1]!.deductions), all(once.steps[1]!.usedUp).PF_EMPLOYEE, once.has, once.company]).toEqual([{ PF_EMPLOYEE: "480.00", ESI_EMPLOYEE: "30.00" }, "1200.00", "12215.00", plain(month(small("14000")).employerCostsTotal)]);
  });
  it("partly up: the rest stays too high", () => {
    // 16 of 31 days of 10,000 are 5,161.29, and 12% of that is 619; 0.75% is 39, rounded up.
    const { steps, paid } = story(small("10000"), GONE, small("10000", 15));
    expect([all(steps[1]!.deductions), all(steps[1]!.usedUp).PF_EMPLOYEE, all(stillTooHigh(paid)).PF_EMPLOYEE]).toEqual([{}, "619.00", "581.00"]);
    // Down again: 619 more lies too high, not 1,200.
    expect(all(next(paid, GONE).c!.deductions)).toEqual({ PF_EMPLOYEE: "-619.00", ESI_EMPLOYEE: "-39.00" });
  });
  it("between the pension and the fund: each account counts for itself, and moving back costs nothing", () => {
    const fundOnly: Version = { providentFund: { ...pf("2019-04-01"), pensionFrom: null, notInPensionReason: "Test" } };
    const { steps, company, paid } = story({}, fundOnly, {});
    expect(all(steps[0]!.employerCosts)).toEqual({ PF_EMPLOYER_FUND: "1250.00", PF_PENSION: "-1250.00" });
    expect([all(steps[1]!.employerCosts), all(steps[1]!.usedUp)]).toEqual([{ PF_EMPLOYER_FUND: "-1250.00" }, { PF_PENSION: "1250.00" }]);
    // 1,950 and the 1,250 that the other account needed. It lies too high in the fund now.
    expect([company, all(stillTooHigh(paid))]).toEqual(["3200.00", { PF_EMPLOYER_FUND: "1250.00" }]);
  });
  it("what an authority gave back is taken and contributed again, and no more than lies too high can be given back", () => {
    const { paid } = story({}, GONE);
    const back = { ...paid, contributed: givenBack(paid, stillTooHigh(paid)) };
    const { c } = next(back, {});
    expect([all(c!.deductions), all(c!.employerCosts), c!.usedUp]).toEqual([{ PF_EMPLOYEE: "1800.00", PROFESSIONAL_TAX: "200.00" }, EMPLOYER, []]);
    const part = { ...paid, contributed: givenBack(paid, [{ code: "PF_EMPLOYEE", amount: rupees("500") }]) };
    expect(all(next(part, {}).c!.deductions)).toEqual({ PF_EMPLOYEE: "500.00" });
    for (const amount of ["1800.01", "0"]) expect(() => givenBack(paid, [{ code: "PF_EMPLOYEE", amount: rupees(amount) }])).toThrow(stop("INPUT_INVALID"));
  });
});

describe("the employer's PF in the comparison with half of the pay", () => {
  it("is cut in September like the contribution itself", () => {
    const rules = exampleBook([exampleRule("WAGES", "WAGE_DEFINITION", "IN", "2025-11-21", null, { exclusionLimitPercent: "50", inKindLimitPercent: "15", employerPfCounts: true, rounding: { unit: "0.01", mode: "HALF_UP" } })]);
    const r = run({ month: "2026-09", pay: pay(["B", "30000", "BASIC"], ["H", "30000", "HOUSE_RENT"]), tax: earlier("300000") }, rules);
    // 12% of 15,000 x 16/30 + 25,000 x 14/30 is 2,360. Wages: 30,000 + 32,360 less half of 62,360. With 3,000 it would be 31,500.
    expect([r.wages.socialSecurity, r.wages.wholeMonth].map(plain)).toEqual(["31180.00", "31180.00"]);
    const [fund, pension] = ["PF_EMPLOYER_FUND", "PF_PENSION"].map((code) => r.employerCosts.find((l) => l.code === code)!.amount);
    expect(plain(fund! + pension!)).toBe("2360.00");
  });
});
