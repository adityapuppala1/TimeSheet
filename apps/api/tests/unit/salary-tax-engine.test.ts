/** The payroll engine's special cases, each with figures worked out by hand. Rules: EXAMPLE, not approved. */
import { describe, expect, it } from "vitest";
import { statutoryBonus, type BonusMonth } from "../../src/services/salary-tax/engine/bonus.js";
import { correctionBetween } from "../../src/services/salary-tax/engine/corrections.js";
import { Explanation } from "../../src/services/salary-tax/engine/explain.js";
import { taxForYear, type TaxRegime, type YearInput } from "../../src/services/salary-tax/engine/income-tax.js";
import { exitExemptions, gratuity, leaveEncashment, type GratuityFacts } from "../../src/services/salary-tax/engine/leaving.js";
import { rupees } from "../../src/services/salary-tax/engine/money.js";
import { calculateMonth, type MonthInput, type MonthResult, type OneOff } from "../../src/services/salary-tax/engine/month.js";
import { adminShortfall } from "../../src/services/salary-tax/engine/provident-fund.js";
import type { RuleBook } from "../../src/services/salary-tax/engine/rule-book.js";
import { wagesOf, type WageClass } from "../../src/services/salary-tax/engine/wages.js";
import { exampleBook, exampleRule, NEW_REGIME, providentFundValues } from "../fixtures/payroll-example-rules.js";
import { monthInput, only, part, PAY, taxFacts } from "../fixtures/payroll-example-month.js";

const book = exampleBook();
const stop = (code: string) => expect.objectContaining({ name: "PayrollStop", code });
const run = (over: Partial<MonthInput> = {}, rules: RuleBook = book) => calculateMonth(rules, monthInput(over));
const amount = (r: MonthResult, code: string) => [...r.earnings, ...r.deductions, ...r.employerCosts].find((l) => l.code === code)?.amount ?? 0n;
const pf = (over: Partial<MonthInput["providentFund"]>) => ({ providentFund: { ...monthInput().providentFund, ...over } });
const esi = (over: Partial<MonthInput["stateInsurance"]>) => ({ stateInsurance: { ...monthInput().stateInsurance, ...over } });
const once = (code: string, value: string, wageClass: WageClass): OneOff => ({ code, label: code, amount: rupees(value), wageClass, taxable: true, professionalTax: true });

describe("a month", () => {
  it.each([
    ["no pay", { pay: [] }],
    ["a pay that begins too late", { pay: only("BASIC", "1", "BASIC", "2026-10-02") }],
    ["pay out of order", { pay: [...only("BASIC", "1"), ...only("BASIC", "1")] }],
    ["a part listed twice", { pay: [{ from: "2019-04-01", components: [PAY[0], PAY[0]] }] }],
    ["an unknown class", { pay: only("BASIC", "1", "GUESS" as WageClass) }],
    ["a class that changes inside the month", { pay: [...only("X", "1"), ...only("X", "1", "HOUSE_RENT", "2026-10-05")] }],
    ["an amount below zero", { expenses: [{ code: "T", label: "T", amount: -1n }] }],
    ["an unpaid day in another month", { unpaid: [{ day: "2026-09-30", part: "FULL" as const }] }],
    ["a day unpaid twice", { unpaid: [{ day: "2026-10-05", part: "FULL" as const }, { day: "2026-10-05", part: "HALF" as const }] }],
    ["an unpaid day before the first day", { joinedOn: "2026-10-10", unpaid: [{ day: "2026-10-05", part: "FULL" as const }], ...pf({ memberFrom: "2026-10-10", pensionFrom: "2026-10-10" }) }],
    ["a month after the last day", { lastWorkingDay: "2026-09-30" }],
    ["a month before the first day", { joinedOn: "2026-11-01" }],
    ["a day that does not exist", { joinedOn: "2026-02-30" }],
    ["a missing state", { state: { state: "Karnataka", taxGroup: "ANY" } }],
    ["a recovery without a ground", { recoveries: [{ code: "R", label: "R", ground: "FINE" as never, amount: 1n }] }]
  ] as Array<[string, Partial<MonthInput>]>)("refuses %s", (_name, over) => expect(() => run(over)).toThrow(stop("INPUT_INVALID")));

  it("refuses a state without rules and a person without a PAN", () => {
    expect(() => run({ state: { state: "IN-TN", taxGroup: "ANY" } })).toThrow(stop("STATE_NOT_SUPPORTED"));
    expect(() => run({ tax: taxFacts({ hasPan: false }) })).toThrow(stop("NEEDS_DECISION"));
  });
  it("never quotes an amount in a refusal", () => {
    expect(() => run({ pay: [{ from: "2019-04-01", components: [{ ...PAY[0], monthly: -987654n }] }] })).toThrow(/^\D*$/);
  });
  it("pays joiners and leavers by day, and a rise from its day", () => {
    // 22 of 31 days; 1 to 10 October; 10,000 x 9/31 + 13,100 x 22/31 = 2,903.226 + 9,296.774.
    expect(run({ joinedOn: "2026-10-10", ...pf({ memberFrom: "2026-10-10", pensionFrom: "2026-10-10" }) }).gross).toBe(rupees("35483.87"));
    expect(run({ lastWorkingDay: "2026-10-10" }).gross).toBe(rupees("16129.03"));
    expect(run({ pay: [...only("BASIC", "10000"), ...only("BASIC", "13100", "BASIC", "2026-10-10")] }).gross).toBe(rupees("12200"));
  });
  it("pays nothing for a whole month without pay", () => {
    const r = run({ unpaid: Array.from({ length: 31 }, (_, i) => ({ day: `2026-10-${String(i + 1).padStart(2, "0")}`, part: "FULL" as const })) });
    expect([r.gross, r.deductionsTotal, r.employerCostsTotal, r.netPay, r.owed]).toEqual([0n, 0n, 0n, 0n, 0n]);
  });
  it("says why somebody owes money, and takes no recovery then", () => {
    // Employed on the last day of December without pay: the welfare fund is due all the same.
    const unpaid = Array.from({ length: 31 }, (_, i) => ({ day: `2026-12-${String(i + 1).padStart(2, "0")}`, part: "FULL" as const }));
    const r = run({ month: "2026-12", unpaid, recoveries: [{ code: "ADVANCE", label: "Advance", ground: "ADVANCE", amount: rupees("100") }] });
    expect(r.netPay).toBe(0n);
    expect([r.owed, r.deductionsTotal]).toEqual([rupees("50"), rupees("50")]);
    expect(r.owedReason).toContain("more than the pay");
    expect(r.carriedForward[0].amount).toBe(rupees("100"));
    expect(r.remarks.join(" ")).toContain("above the limit for deductions");
  });
  it("repays expenses without tax or contribution, and never uses them for a recovery", () => {
    const [plain, more] = [run(), run({ expenses: [{ code: "TRAVEL", label: "Travel", amount: rupees("4000") }] })];
    expect(more.netPay - plain.netPay).toBe(rupees("4000"));
    expect([more.deductionsTotal, more.taxable, more.wages]).toEqual([plain.deductionsTotal, plain.taxable, plain.wages]);
  });
});

describe("wages", () => {
  const parts = (...p: Array<[string, WageClass]>) => ({ pay: [{ from: "2019-04-01", components: p.map(([value, c]) => part(c, value, c)) }] });
  it("counts house rent, conveyance, awards and overtime for the limit of deductions only", () => {
    const { wages } = run(parts(["30000", "BASIC"], ["8000", "HOUSE_RENT"], ["2000", "CONVEYANCE"], ["1000", "AWARD"], ["1000", "OVERTIME"], ["500", "COMMISSION"]));
    expect([wages.socialSecurity, wages.payment]).toEqual([rupees("30000"), rupees("42000")]);
  });
  it("counts pay in kind up to 15% of the other wages", () => {
    const rule = book.one("WAGE_DEFINITION", "IN", "2026-10-01", "2026-10-31");
    const wages = (inKind: string) => wagesOf({ parts: [{ wageClass: "BASIC", amount: rupees("30000") }, { wageClass: "IN_KIND", amount: rupees(inKind) }], purpose: "SOCIAL_SECURITY", rule });
    expect([wages("4000"), wages("9000")]).toEqual([rupees("34000"), rupees("34500")]);
  });
  it("leaves payments on leaving out of the comparison", () => {
    expect(run({ oneOffs: [once("NOTICE", "900000", "EXIT_PAYMENT")] }).wages.socialSecurity).toBe(rupees("35000"));
  });
  it("counts the employer's PF among the excluded payments only when the rule says so", () => {
    const rules = exampleBook([exampleRule("WAGES", "WAGE_DEFINITION", "IN", "2025-11-21", null, { exclusionLimitPercent: "50", inKindLimitPercent: "15", employerPfCounts: true, rounding: { unit: "0.01", mode: "HALF_UP" } })]);
    const pay = parts(["20000", "BASIC"], ["19000", "HOUSE_RENT"]);
    expect(run(pay).wages.socialSecurity).toBe(rupees("20000"));
    // Wages w = 20,000 + (19,000 + p) - half of (39,000 + p), and p is 12% of w: 20,744.50 and 2,489.
    const r = run(pay, rules);
    expect([r.wages.socialSecurity, r.wages.wholeMonth, amount(r, "PF_EMPLOYER_FUND") + amount(r, "PF_PENSION")]).toEqual(["20744.5", "20744.5", "2489"].map(rupees));
    // At the ceiling the contribution stays 3,000: 30,000 + (40,000 + 3,000) - half of 73,000.
    expect(run(parts(["30000", "BASIC"], ["40000", "HOUSE_RENT"]), rules).wages.socialSecurity).toBe(rupees("36500"));
    // Not a member: nothing of the employer's.
    expect(run({ ...pay, ...pf({ memberFrom: null, pensionFrom: null, notMemberReason: "Test" }) }, rules).wages.socialSecurity).toBe(rupees("20000"));
    // Half a month: half of everything, 10,372.32 and 1,245 (12% of 10,372.5 is 1,244.70).
    expect(run({ ...pay, month: "2026-11", unpaid: Array.from({ length: 15 }, (_, i) => ({ day: `2026-11-${String(i + 1).padStart(2, "0")}`, part: "FULL" as const })) }, rules).wages.socialSecurity).toBe(rupees("10372.5"));
  });
});

describe("provident fund", () => {
  it("asks why somebody within the ceiling is left out", () => {
    const low = { pay: only("BASIC", "20000") };
    expect(() => run({ ...low, ...pf({ memberFrom: null, pensionFrom: null }) })).toThrow(stop("NEEDS_DECISION"));
    expect(() => run({ ...low, ...pf({ memberFrom: "2026-11-01", pensionFrom: null }) })).toThrow(stop("NEEDS_DECISION"));
    expect(() => run({ ...low, ...pf({ pensionFrom: null }) })).toThrow(stop("NEEDS_DECISION"));
    expect(amount(run({ ...low, ...pf({ memberFrom: null, pensionFrom: null, notMemberReason: "Works abroad" }) }), "PF_EMPLOYEE")).toBe(0n);
    expect(amount(run(pf({ memberFrom: null, pensionFrom: null })), "PF_EMPLOYEE")).toBe(0n);
  });
  it("refuses a pension on higher wages and a pension without membership", () => {
    expect(() => run(pf({ higherPension: true }))).toThrow(stop("NEEDS_DECISION"));
    expect(() => run(pf({ memberFrom: null }))).toThrow(stop("INPUT_INVALID"));
    expect(() => run(pf({ memberFrom: "2026-01-01" }))).toThrow(stop("INPUT_INVALID"));
  });
  it("leaves the whole employer's part in the fund without a pension, and uses full wages when agreed", () => {
    const r = run(pf({ pensionFrom: null, employeeOnFullWages: true, employerOnFullWages: true }));
    expect(["PF_EMPLOYEE", "PF_EMPLOYER_FUND", "PF_PENSION", "PF_INSURANCE", "PF_ADMIN"].map((c) => amount(r, c))).toEqual([4200, 4200, 0, 125, 175].map((n) => rupees(String(n))));
  });
  it("keeps the wages each contribution was worked out on, each with its own ceiling", () => {
    const wages = (over: object = {}, rules = book) => Object.values(run(over, rules).fundWages!);
    // Own, employer, pension, insurance. 35,000 under a ceiling of 25,000; then full wages where that is agreed.
    expect(wages()).toEqual(["25000", "25000", "25000", "25000"].map(rupees));
    expect(wages(pf({ pensionFrom: null, employeeOnFullWages: true, employerOnFullWages: true }))).toEqual(["35000", "35000", "0", "25000"].map(rupees));
    expect(wages(pf({ memberFrom: null, pensionFrom: null }))).toEqual([0n, 0n, 0n, 0n]);
    // 35,000 x 15/31 = 16,935.48.
    expect(wages({ joinedOn: "2026-10-17", ...pf({ memberFrom: "2026-10-17", pensionFrom: "2026-10-17" }) })).toEqual(["16935.48", "16935.48", "16935.48", "16935.48"].map(rupees));
  });
  it("reduces the ceiling of a part month by days, or not, as the rule says", () => {
    const joined = { joinedOn: "2026-10-17", ...pf({ memberFrom: "2026-10-17", pensionFrom: "2026-10-17" }) };
    const byDays = exampleBook([exampleRule("PF-2", "PROVIDENT_FUND", "IN", "2026-09-17", null, { ...providentFundValues("25000"), partMonthCeiling: "BY_DAYS" })]);
    // Wages 35,000 x 15/31 = 16,935.48. By days the ceiling is 12,096.77, whole it is 25,000.
    expect(amount(run(joined, byDays), "PF_EMPLOYEE")).toBe(rupees("1452"));
    expect(amount(run(joined), "PF_EMPLOYEE")).toBe(rupees("2032"));
  });
  it("stops when splitting a month is not approved", () => {
    const rules = exampleBook([exampleRule("PF-2", "PROVIDENT_FUND", "IN", "2026-09-17", null, { ...providentFundValues("25000"), midMonth: "REFUSE" })]);
    expect(() => run({ month: "2026-09" }, rules)).toThrow(stop("RULE_CHANGES_MID_MONTH"));
  });
  it("knows what the establishment's charges fall short of the least amount", () => {
    expect([adminShortfall(book, "2026-10", rupees("380")), adminShortfall(book, "2026-10", rupees("500"))]).toEqual([rupees("120"), 0n]);
  });
});

describe("Employees' State Insurance", () => {
  const at = (value: string, over: Partial<MonthInput["stateInsurance"]> = {}, rules = book) => {
    const r = run({ pay: only("BASIC", value), ...esi(over) }, rules);
    return [amount(r, "ESI_EMPLOYEE"), amount(r, "ESI_EMPLOYER")].map(String);
  };
  it("covers up to the ceiling, higher for disabled people, and until the period ends", () => {
    expect(at("21000")).toEqual(["15800", "68300"]);
    expect(at("21000.01")).toEqual(["0", "0"]);
    expect(at("25000", { disabled: true })).toEqual(["18800", "81300"]);
    expect(at("30000", { coveredEarlierInPeriod: true })).toEqual(["22500", "97500"]);
    expect(at("10000", { workplaceCovered: false })).toEqual(["0", "0"]);
  });
  it("leaves out the employer's share the Government pays, and the own share of a very low wage when a rule says so", () => {
    expect(at("10000", { disabled: true, employerShareWaived: true })).toEqual(["7500", "0"]);
    const rules = exampleBook([
      exampleRule("ESI", "STATE_INSURANCE", "IN", "2025-11-21", null, { employeePercent: "0.75", employerPercent: "3.25", wageCeiling: "21000", disabledWageCeiling: "25000", employeeExemptDailyWage: "176", midMonth: "REFUSE", rounding: { unit: "1", mode: "UP" } })
    ]);
    expect(at("5456", {}, rules)).toEqual(["0", "17800"]);
    expect(at("5457", {}, rules)).toEqual(["4100", "17800"]);
  });
});

describe("professional tax and welfare fund", () => {
  const of = (state: string, taxGroup: string, value: string, month = "2026-10", more = {}) => {
    const r = run({ month, pay: only("BASIC", value), state: { state, taxGroup, ...more } });
    return [amount(r, "PROFESSIONAL_TAX"), amount(r, "WELFARE_FUND_EMPLOYEE"), amount(r, "WELFARE_FUND_EMPLOYER")].map((a) => Number(a / 100n));
  };
  it.each([
    ["IN-KA", "ANY", "24999.99", "2026-10", [0, 0, 0]],
    ["IN-KA", "WOMEN", "25000", "2026-10", [200, 0, 0]],
    ["IN-KA", "ANY", "25000", "2027-02", [300, 0, 0]],
    ["IN-KA", "ANY", "25000", "2026-12", [200, 50, 100]],
    ["IN-MH", "MEN", "7500", "2026-10", [0, 0, 0]],
    ["IN-MH", "MEN", "7500.01", "2026-10", [175, 0, 0]],
    ["IN-MH", "MEN", "10001", "2027-02", [300, 0, 0]],
    ["IN-MH", "WOMEN", "25000", "2026-12", [0, 25, 75]],
    ["IN-TG", "ANY", "15000", "2026-10", [0, 0, 0]],
    ["IN-TG", "ANY", "15001", "2026-10", [150, 0, 0]],
    ["IN-TG", "ANY", "20000", "2027-02", [150, 0, 0]],
    ["IN-TG", "ANY", "20001", "2027-02", [200, 0, 0]],
    ["IN-TG", "ANY", "20001", "2026-12", [200, 2, 5]],
    ["IN-DL", "ANY", "90000", "2026-12", [0, 0, 0]]
  ])("%s %s with %s in %s", (state, group, value, month, expected) => expect(of(state, group, value, month)).toEqual(expected));
  it("respects a stated exemption and refuses a group the state doesn't know", () => {
    expect(of("IN-KA", "ANY", "30000", "2026-12", { professionalTaxExemptReason: "Senior citizen", welfareFundExemptReason: "Manager" })).toEqual([0, 0, 0]);
    expect(() => of("IN-MH", "ANY", "30000")).toThrow(stop("NEEDS_DECISION"));
  });
});

describe("income tax of a year", () => {
  const year = (regime: TaxRegime, salary: string, over: Partial<YearInput> = {}) =>
    taxForYear(book.one("INCOME_TAX", `IN/${regime}`, "2026-10-01", "2026-10-31"), { salary: rupees(salary), professionalTax: 0n, claims: [], otherIncome: 0n, houseLoss: 0n, age: 35, resident: true, ...over }, new Explanation());
  it("uses the age for the old regime, for residents only", () => {
    // Income 6,00,000: 12,500 + 20,000; 10,000 + 20,000; 20,000. With 4% cess.
    expect([35, 59, 60, 79, 80].map((age) => year("OLD", "650000", { age }).tax)).toEqual(["33800", "33800", "31200", "31200", "20800"].map(rupees));
    expect(year("OLD", "650000", { age: 80, resident: false }).tax).toBe(rupees("33800"));
    expect(year("NEW", "1500000", { age: 80 }).tax).toBe(year("NEW", "1500000").tax);
  });
  it("gives the rebate up to its limit, to residents only", () => {
    expect(year("NEW", "1275000").tax).toBe(0n);
    expect(year("NEW", "1275000", { resident: false }).tax).toBe(rupees("62400"));
    expect(year("OLD", "550000").tax).toBe(0n);
    // The old regime has no easing: 12,500 + 20% of 10 = 12,502, with cess 13,002.08.
    expect(year("OLD", "550010").tax).toBe(rupees("13000"));
  });
  it("counts claims, house loss and professional tax only as the regime allows", () => {
    const more = { professionalTax: rupees("2500"), houseLoss: rupees("300000"), claims: [{ code: "SAVINGS", label: "Savings", amount: rupees("200000") }] };
    expect(year("OLD", "2000000", more).income).toBe(rupees("1597500"));
    expect(year("NEW", "2000000", more).income).toBe(rupees("1925000"));
    expect(() => year("OLD", "2000000", { claims: [{ code: "NEW_IDEA", label: "?", amount: 1n }] })).toThrow(stop("NEEDS_DECISION"));
    expect(() => year("OLD", "2000000", { claims: [...more.claims, ...more.claims] })).toThrow(stop("INPUT_INVALID"));
  });
  it("never makes an income below zero", () => expect([year("NEW", "40000").income, year("OLD", "0", { houseLoss: rupees("5") }).tax]).toEqual([0n, 0n]));
  it("deducts nothing when too much was deducted before", () => {
    const r = run({ tax: taxFacts({ earlier: { taxable: rupees("300000"), professionalTax: 0n, taxDeducted: rupees("9000") } }) });
    expect(amount(r, "INCOME_TAX")).toBe(0n);
    expect(r.explanation.find((l) => l.code === "INCOME_TAX")?.how).toContain("More was deducted than is due");
  });
  it("stops in a tax year without rules", () => expect(() => run({ month: "2027-04" })).toThrow(stop("RULE_MISSING")));
  it("spreads a one-off payment evenly, or taxes it at once, as the rule says", () => {
    const pay = only("BASIC", "150000");
    const input = { month: "2026-04", pay, oneOffs: [once("INCENTIVE", "120000", "OUTSIDE")], tax: taxFacts() };
    const byRate = exampleBook([exampleRule("TAX-NEW", "INCOME_TAX", "IN/NEW", "2026-04-01", "2027-03-31", { ...NEW_REGIME, monthlyMethod: "AVERAGE_RATE" })]);
    // Income 18,45,000: 1,20,000 + 49,000 = 1,69,000, with cess 1,75,760. A twelfth, or 2,70,000 of 19,20,000 of it.
    expect(amount(run(input), "INCOME_TAX")).toBe(rupees("14647"));
    expect(amount(run(input, byRate), "INCOME_TAX")).toBe(rupees("24716"));
  });
});

describe("corrections", () => {
  const august = (value: string) => calculateMonth(book, monthInput({ month: "2026-08", pay: only("BASIC", value) }));
  it("takes back an overpayment within the limit and says that contributions were too high", () => {
    const c = correctionBetween(august("14000"), august("10000"), "Wrong pay");
    // PF 1,680 less 1,200; ESI 105 less 75. These 510 are listed, not paid back: only the 4,000 of pay are taken.
    expect(c?.net).toBe(-rupees("3490"));
    const r = run({ corrections: c ? [c] : [] });
    expect(amount(r, "OVERPAID_2026-08")).toBe(rupees("4000"));
    expect(r.netPay).toBe(rupees("42800"));
    expect(r.remarks.join(" ")).toContain("were too high");
  });
  it("is nothing when nothing changed, and refuses another month or a sum that does not add up", () => {
    expect(correctionBetween(august("14000"), august("14000"), "x")).toBeNull();
    expect(() => correctionBetween(august("14000"), run(), "x")).toThrow(stop("INPUT_INVALID"));
    const c = correctionBetween(august("10000"), august("14000"), "Late rise");
    expect(() => run({ corrections: c ? [{ ...c, net: c.net + 1n }] : [] })).toThrow(stop("INPUT_INVALID"));
    expect(() => run({ month: "2026-08", corrections: c ? [c] : [] })).toThrow(stop("INPUT_INVALID"));
  });
});

describe("bonus", () => {
  const months = (monthly: string, minimum = "0", count = 12): BonusMonth[] => Array.from({ length: count }, () => ({ month: "2026-10", monthlyWages: rupees(monthly), earnedWages: rupees(monthly), minimumWage: rupees(minimum) }));
  const bonus = (m: BonusMonth[], percent = "25/3", daysWorked = 300) => statutoryBonus({ book, on: "2027-03-31", months: m, daysWorked, percent }, new Explanation());
  it("follows the limits", () => {
    expect(bonus(months("6000"))).toBe(rupees("6000"));
    expect(bonus(months("21000"), "20")).toBe(rupees("16800"));
    expect(bonus(months("21000.01"))).toBe(0n);
    expect(bonus(months("6000"), "25/3", 29)).toBe(0n);
    expect(bonus(months("500", "0", 1))).toBe(rupees("100"));
    for (const percent of ["8.33", "20.01"]) expect(() => bonus(months("6000"), percent)).toThrow(stop("INPUT_INVALID"));
  });
  it("names the limits in plain numbers, and the wage before the days: more days would change nothing", () => {
    expect(() => bonus(months("6000"), "8")).toThrow("The bonus must be between 8.33% and 20%. Leave the percent empty for exactly the least.");
    expect(() => bonus(months("6000"), "21")).toThrow(/between 8\.33% and 20%\.$/);
    const explain = new Explanation();
    expect(statutoryBonus({ book, on: "2027-03-31", months: months("21000.01"), daysWorked: 0, percent: "25/3" }, explain)).toBe(0n);
    expect(explain.lines[0]!.how).toContain("above 21,000.00");
    const usual = new Explanation();
    statutoryBonus({ book, on: "2027-03-31", months: months("6000"), daysWorked: 300, percent: "25/3" }, usual);
    expect(usual.lines.map((l) => l.how).join(" ")).toContain("8.33%");
    expect(usual.lines.map((l) => l.how).join(" ")).not.toContain("25/3");
  });
});

describe("leaving", () => {
  const facts = (over: Partial<GratuityFacts> = {}): GratuityFacts => ({ joinedOn: "2020-01-01", lastDay: "2026-06-30", reason: "RESIGNATION", fixedTerm: false, continuousServiceConfirmed: true, pieceRatedOrSeasonal: false, ...over });
  const paid = (over: Partial<GratuityFacts> = {}, wages = "26000") => gratuity({ book, facts: facts(over), lastWages: rupees(wages) }, new Explanation());
  it("counts years: exactly six months are not a year, one day more is", () => {
    // 26,000 / 26 x 15 = 15,000 for a year.
    expect(paid().amount).toBe(rupees("90000"));
    expect(paid({ lastDay: "2026-07-01" }).amount).toBe(rupees("105000"));
  });
  it("needs five years, but not on death, disablement or the end of a fixed term", () => {
    const short = { joinedOn: "2024-01-01", lastDay: "2026-10-31" };
    expect(paid(short).amount).toBe(0n);
    expect(paid({ ...short, reason: "DISABLEMENT" }).amount).toBe(rupees("45000"));
    // 34 months by twelfths.
    expect(paid({ ...short, reason: "DEATH" }).amount).toBe(rupees("42500"));
    expect(paid({ ...short, reason: "FIXED_TERM_ENDED", fixedTerm: true }).amount).toBe(rupees("45000"));
    expect(paid({ joinedOn: "2026-01-01", lastDay: "2026-10-31", reason: "FIXED_TERM_ENDED", fixedTerm: true }).amount).toBe(0n);
  });
  it("stops at the highest amount and asks people about breaks and piece rates", () => {
    expect(paid({}, "900000")).toEqual({ amount: rupees("2000000"), byFormula: rupees("3115385") });
    expect(() => paid({ continuousServiceConfirmed: false })).toThrow(stop("NEEDS_DECISION"));
    expect(() => paid({ pieceRatedOrSeasonal: true })).toThrow(stop("NEEDS_DECISION"));
  });
  it("pays half days of leave", () => expect(leaveEncashment({ book, on: "2026-10-15", halfDays: 5, monthlyBase: rupees("30000") }, new Explanation())).toBe(rupees("2500")));
  it("frees the least of the amounts from tax, less what was used before", () => {
    const of = (over = {}) =>
      exitExemptions({ book, on: "2026-10-31", gratuity: { amount: rupees("90000"), byFormula: rupees("90000") }, leave: rupees("500000"), averageSalary: rupees("30000"), leaveHalfDays: 800, completedYears: 20, gratuityUsedBefore: 0n, leaveUsedBefore: 0n, ...over }, new Explanation());
    expect(of()).toEqual({ gratuity: rupees("90000"), leave: rupees("300000") });
    expect(of({ completedYears: 2 }).leave).toBe(rupees("60000"));
    expect(of({ leave: rupees("1000") }).leave).toBe(rupees("1000"));
    expect(of({ gratuityUsedBefore: rupees("1950000"), leaveUsedBefore: rupees("2600000") })).toEqual({ gratuity: rupees("50000"), leave: 0n });
  });
});
