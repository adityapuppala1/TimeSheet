/**
 * Income tax through a year, worked out by hand from the EXAMPLE rules (not approved, not legal advice). Every expected figure below was
 * computed on paper from the slabs of payroll-example-rules.ts; none was taken from the program.
 *
 * NEW: nothing to 4 lakh, then 5, 10, 15, 20, 25 and 30% from 4, 8, 12, 16, 20 and 24 lakh. Tax at those edges: 0; 20,000; 60,000; 1,20,000; 2,00,000; 3,00,000.
 * OLD: nothing to 2.5 lakh (3 from 60, 5 from 80), 5% to 5 lakh, 20% to 10 lakh, then 30%. Cess 4%; income and tax to ten rupees.
 */
import { describe, expect, it } from "vitest";
import { calculateMonth, Explanation, rupees, taxForYear, type MonthInput, type TaxFacts } from "../../src/services/salary-tax/engine/index.js";
import { exampleBook } from "../fixtures/payroll-example-rules.js";
import { monthInput, only, taxFacts } from "../fixtures/payroll-example-month.js";

const book = exampleBook();
type Regime = "NEW" | "OLD";
const STANDARD = { NEW: 75_000, OLD: 50_000 };
/** `income`: after the standard deduction. */
const yearOf = (regime: Regime, income: number, age = 35, claims: TaxFacts["claims"] = []) =>
  taxForYear(book.one("INCOME_TAX", `IN/${regime}`, "2026-10-01", "2026-10-31"), { salary: rupees(String(income + STANDARD[regime])), professionalTax: 0n, claims, otherIncome: 0n, houseLoss: 0n, age, resident: true }, new Explanation());

describe("the tax of a year at every edge, and a thousand rupees above it", () => {
  // Income, age, tax by slabs, tax with rebate, surcharge and cess.
  it.each([
    ["NEW", 400_000, 35, "0", "0"],
    ["NEW", 401_000, 35, "50", "0"],
    ["NEW", 800_000, 35, "20000", "0"],
    ["NEW", 801_000, 35, "20100", "0"],
    // The rebate takes all of 60,000. A thousand above, the tax may not be more than that thousand: 1,000 + 40.
    ["NEW", 1_200_000, 35, "60000", "0"],
    ["NEW", 1_201_000, 35, "60150", "1040"],
    // Eased to 70,000 here; at 12.71 lakh 70,650 is less than 71,000, so nothing is eased: 73,476.
    ["NEW", 1_270_000, 35, "70500", "72800"],
    ["NEW", 1_271_000, 35, "70650", "73480"],
    ["NEW", 1_600_000, 35, "120000", "124800"],
    ["NEW", 1_601_000, 35, "120200", "125010"],
    ["NEW", 2_000_000, 35, "200000", "208000"],
    ["NEW", 2_001_000, 35, "200250", "208260"],
    ["NEW", 2_400_000, 35, "300000", "312000"],
    ["NEW", 2_401_000, 35, "300300", "312310"],
    ["NEW", 2_401_000, 80, "300300", "312310"],
    ["OLD", 250_000, 35, "0", "0"],
    ["OLD", 251_000, 35, "50", "0"],
    // The rebate ends here, all at once: 12,700 and 4%.
    ["OLD", 500_000, 35, "12500", "0"],
    ["OLD", 501_000, 35, "12700", "13210"],
    ["OLD", 1_000_000, 35, "112500", "117000"],
    ["OLD", 1_001_000, 35, "112800", "117310"],
    ["OLD", 501_000, 59, "12700", "13210"],
    ["OLD", 300_000, 60, "0", "0"],
    ["OLD", 301_000, 60, "50", "0"],
    ["OLD", 500_000, 60, "10000", "0"],
    ["OLD", 501_000, 60, "10200", "10610"],
    ["OLD", 1_000_000, 79, "110000", "114400"],
    ["OLD", 1_001_000, 79, "110300", "114710"],
    ["OLD", 500_000, 80, "0", "0"],
    ["OLD", 501_000, 80, "200", "210"],
    ["OLD", 1_000_000, 80, "100000", "104000"],
    ["OLD", 1_001_000, 80, "100300", "104310"]
  ] as const)("%s, %i, age %i", (regime, income, age, bySlabs, tax) => {
    const year = yearOf(regime, income, age);
    expect([year.bySlabs, year.tax]).toEqual([rupees(bySlabs), rupees(tax)]);
  });

  // Just above a step, tax and surcharge rise by the thousand and no more; the cess comes on top.
  it.each([
    // 3,00,000 + 30% of 26 lakh = 10,80,000.
    ["NEW", 5_000_000, "1123200"],
    ["NEW", 5_001_000, "1124240"],
    // 25,80,000 + 10% = 28,38,000.
    ["NEW", 10_000_000, "2951520"],
    ["NEW", 10_001_000, "2952560"],
    // 55,80,000 + 15% = 64,17,000.
    ["NEW", 20_000_000, "6673680"],
    ["NEW", 20_001_000, "6674720"],
    // 1,75,80,000 + 25%: the new regime stops there.
    ["NEW", 60_000_000, "22854000"],
    // 1,12,500 + 30% of 40 lakh = 13,12,500.
    ["OLD", 5_000_000, "1365000"],
    ["OLD", 5_001_000, "1366040"],
    ["OLD", 6_000_000, "1844700"],
    // 28,12,500 + 10% = 30,93,750.
    ["OLD", 10_000_000, "3217500"],
    ["OLD", 10_001_000, "3218540"],
    // 58,12,500 + 15% = 66,84,375.
    ["OLD", 20_000_000, "6951750"],
    ["OLD", 20_001_000, "6952790"],
    // 1,48,12,500 + 25% = 1,85,15,625; from there 37%.
    ["OLD", 50_000_000, "19256250"],
    ["OLD", 50_001_000, "19257290"],
    ["OLD", 60_000_000, "25379250"]
  ] as const)("surcharge: %s, %i", (regime, income, tax) => expect(yearOf(regime, income).tax).toBe(rupees(tax)));

  it("a claim over its limit counts up to the limit, and one the regime doesn't allow not at all", () => {
    const savings = (amount: string) => [{ code: "SAVINGS", label: "Savings", amount: rupees(amount) }];
    // 11,50,000 less 1,50,000 is 10 lakh: 1,17,000. With 1,49,000 it is 10,01,000: 1,17,310.
    expect(["200000", "150000", "149000"].map((a) => yearOf("OLD", 1_150_000, 35, savings(a)).tax)).toEqual(["117000", "117000", "117310"].map(rupees));
    expect(yearOf("NEW", 1_600_000, 35, savings("150000")).tax).toBe(rupees("124800"));
  });
});

const MONTHS = ["2026-04", "2026-05", "2026-06", "2026-07", "2026-08", "2026-09", "2026-10", "2026-11", "2026-12", "2027-01", "2027-02", "2027-03"];
/** Month after month, each with what the months before it paid and deducted. `facts`: what holds in that month. */
function throughYear(months: readonly string[], monthly: string, facts: (month: string) => Partial<TaxFacts>, over: Partial<MonthInput> = {}): string[] {
  const earlier = { taxable: 0n, professionalTax: 0n, taxDeducted: 0n };
  return months.map((month) => {
    const r = calculateMonth(book, monthInput({ month, pay: only("BASIC", monthly), ...over, tax: taxFacts({ ...facts(month), earlier: { ...earlier } }) }));
    const of = (code: string) => r.deductions.find((d) => d.code === code)?.amount ?? 0n;
    earlier.taxable += r.taxable;
    earlier.professionalTax += of("PROFESSIONAL_TAX");
    earlier.taxDeducted += of("INCOME_TAX");
    return String(of("INCOME_TAX") / 100n) + (of("INCOME_TAX") % 100n === 0n ? "" : "?");
  });
}
const total = (list: readonly string[]) => list.reduce((t, x) => t + Number(x), 0);

describe("the months together take the tax of the year, to the paisa", () => {
  it("in the new regime", () => {
    // 18,00,000 - 75,000 = 17,25,000: 1,20,000 + 25,000 = 1,45,000, with cess 1,50,800. A twelfth is 12,566.67.
    const taken = throughYear(MONTHS, "150000", () => ({}));
    expect([taken[0], total(taken)]).toEqual(["12567", 150_800]);
  });

  // Professional tax of Karnataka in the examples: 200 a month and 300 in February, 2,500 a year.
  it("in the old regime with a claim over its limit", () => {
    // 12,00,000 - 50,000 - 2,500 - 1,50,000 = 9,97,500: 12,500 + 99,500 = 1,12,000, with cess 1,16,480.
    const taken = throughYear(MONTHS, "100000", () => ({ regime: "OLD", claims: [{ code: "SAVINGS", label: "Savings", amount: rupees("180000") }] }));
    expect([taken[0], total(taken)]).toEqual(["9707", 116_480]);
  });

  it("after a change of regime in October, the last six months make up the difference", () => {
    // Old: 18,00,000 - 50,000 - 2,500 - 1,50,000 = 15,97,500: 1,12,500 + 1,79,250 = 2,91,750, with cess 3,03,420.
    const claims = [{ code: "SAVINGS", label: "Savings", amount: rupees("150000") }];
    const taken = throughYear(MONTHS, "150000", (m) => ({ regime: m < "2026-10" ? "NEW" : "OLD", claims }));
    // Six months of the new regime's 12,567 or 12,566, then (3,03,420 - 75,400) / 6 = 38,003.33.
    expect(taken.slice(0, 6).every((t) => t === "12567" || t === "12566")).toBe(true);
    expect([taken[6], total(taken)]).toEqual(["38003", 303_420]);
  });

  it("when a claim is refused in January, the last three months make it up", () => {
    // Without the claim: 11,47,500: 1,12,500 + 44,250 = 1,56,750, with cess 1,63,020.
    const taken = throughYear(MONTHS, "100000", (m) => ({ regime: "OLD", claims: m < "2027-01" ? [{ code: "SAVINGS", label: "Savings", amount: rupees("150000") }] : [] }));
    expect(total(taken)).toBe(163_020);
  });

  it("with an earlier employer, whose salary and tax count in the year", () => {
    const previousEmployer = { taxable: rupees("600000"), professionalTax: rupees("1000"), taxDeducted: rupees("20000") };
    const from = MONTHS.slice(6);
    const joined = { joinedOn: "2026-10-01", pay: only("BASIC", "150000", "BASIC", "2026-10-01") };
    // 15,00,000 - 75,000 = 14,25,000: 60,000 + 33,750 = 93,750, with cess 97,500; less 20,000 is 77,500, a sixth 12,916.67.
    const taken = throughYear(from, "150000", () => ({ previousEmployer }), joined);
    expect([taken[0], total(taken)]).toEqual(["12917", 77_500]);
    // Old: less 50,000 and professional tax 1,000 + 1,300 = 14,47,700: 1,12,500 + 1,34,310, with cess 2,56,682.40; less 20,000.
    expect(total(throughYear(from, "150000", () => ({ regime: "OLD", previousEmployer }), joined))).toBe(236_680);
  });
});
