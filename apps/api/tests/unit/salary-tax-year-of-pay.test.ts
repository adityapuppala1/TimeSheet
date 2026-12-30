/** Salary of March that is paid in April: no year is chosen without an approved entry, and both answers work. EXAMPLE rules. */
import { describe, expect, it } from "vitest";
import { openExampleRuleBook, type AnyRuleEntry } from "../../src/services/salary-tax/engine/rule-book.js";
import { calculateMonth, ENGINE_VERSION, type MonthInput } from "../../src/services/salary-tax/engine/month.js";
import { rupees } from "../../src/services/salary-tax/engine/money.js";
import { EXAMPLE_RULES, exampleRule } from "../fixtures/payroll-example-rules.js";
import { monthInput, only, taxFacts } from "../fixtures/payroll-example-month.js";

const taxes = (id: "TAX-NEW" | "TAX-OLD") => EXAMPLE_RULES.find((r) => r.id === `EXAMPLE-${id}`)! as Extract<AnyRuleEntry, { kind: "INCOME_TAX" }>;
const nextYear = [exampleRule("TAX-NEW-27", "INCOME_TAX", "IN/NEW", "2027-04-01", "2028-03-31", taxes("TAX-NEW").values), exampleRule("TAX-OLD-27", "INCOME_TAX", "IN/OLD", "2027-04-01", "2028-03-31", taxes("TAX-OLD").values)];
const follows = (answer: "SALARY_MONTH" | "PAYMENT_DAY") => exampleRule("YEAR", "TAX_YEAR_OF_PAY", "IN", "2027-03-01", null, { follows: answer });
const book = (...more: AnyRuleEntry[]) => openExampleRuleBook([...EXAMPLE_RULES, ...more]);
const next = (month: string) => (month.endsWith("-12") ? `${Number(month.slice(0, 4)) + 1}-01` : `${month.slice(0, 5)}${String(Number(month.slice(5)) + 1).padStart(2, "0")}`);
const input = (month: string, over: Partial<MonthInput> = {}) => monthInput({ month, paidIn: next(month), pay: only("BASIC", "100000"), tax: taxFacts({ regime: "OLD" }), ...over });
const taxOf = (r: ReturnType<typeof calculateMonth>) => r.deductions.find((d) => d.code === "INCOME_TAX")?.amount ?? 0n;

describe("salary of March paid in April", () => {
  it("is a calculation of its own version, so an approval of the one before doesn't cover it", () => expect(ENGINE_VERSION).toBeGreaterThan(5));

  it("stops without an entry, and every other month doesn't", () => {
    expect(() => calculateMonth(book(), input("2027-03"))).toThrow("Tax year of pay (all of India): there is no rule");
    for (const month of ["2026-04", "2026-12", "2027-02"]) expect(calculateMonth(book(), input(month)).taxYear).toBe("2026-04");
    // Paid in March itself there is no question.
    expect(calculateMonth(book(), input("2027-03", { paidIn: "2027-03" })).taxYear).toBe("2026-04");
  });

  it("in the year of the salary month it is the last month", () => {
    const earlier = { taxable: rupees("1100000"), professionalTax: rupees("2300"), taxDeducted: rupees("140000") };
    const r = calculateMonth(book(follows("SALARY_MONTH")), input("2027-03", { tax: taxFacts({ regime: "OLD", earlier }) }));
    // 1,63,020 less 1,40,000.
    expect([r.taxYear, taxOf(r)]).toEqual(["2026-04", rupees("23020")]);
    expect(r.ruleIds).toContain("EXAMPLE-YEAR");
  });

  it("in the year of the payment it is the first of twelve, by the rules of the new year", () => {
    expect(() => calculateMonth(book(follows("PAYMENT_DAY")), input("2027-03"))).toThrow("Income tax");
    const r = calculateMonth(book(follows("PAYMENT_DAY"), ...nextYear), input("2027-03"));
    expect([r.taxYear, taxOf(r), r.yearTax.tax]).toEqual(["2027-04", rupees("13585"), rupees("163020")]);
    expect(r.ruleIds).toContain("EXAMPLE-TAX-OLD-27");
  });

  it("then the year before ends with February: eleven months take exactly its tax", () => {
    const only11 = book(follows("PAYMENT_DAY"));
    const earlier = { taxable: 0n, professionalTax: 0n, taxDeducted: 0n };
    for (const month of ["2026-04", "2026-05", "2026-06", "2026-07", "2026-08", "2026-09", "2026-10", "2026-11", "2026-12", "2027-01", "2027-02"]) {
      const r = calculateMonth(only11, input(month, { tax: taxFacts({ regime: "OLD", earlier: { ...earlier } }) }));
      earlier.taxable += r.taxable;
      earlier.professionalTax += r.deductions.find((d) => d.code === "PROFESSIONAL_TAX")?.amount ?? 0n;
      earlier.taxDeducted += taxOf(r);
    }
    // 11,00,000 - 50,000 - 2,300 = 10,47,700: 1,12,500 + 14,310 = 1,26,810, with cess 1,31,882.40, to the next ten 1,31,880.
    expect(earlier).toEqual({ taxable: rupees("1100000"), professionalTax: rupees("2300"), taxDeducted: rupees("131880") });
  });
});

describe("tax with paise from an earlier employer", () => {
  const last = (paidBefore: string, unit: "0.01" | "1") => {
    const rules = EXAMPLE_RULES.map((r) => (r.id === "EXAMPLE-TAX-OLD" ? ({ ...r, values: { ...taxes("TAX-OLD").values, monthlyRounding: { unit, mode: "HALF_UP" } } } as AnyRuleEntry) : r));
    const tax = taxFacts({ regime: "OLD", earlier: { taxable: rupees("600000"), professionalTax: rupees("2300"), taxDeducted: rupees("100000") }, previousEmployer: { taxable: rupees("500000"), professionalTax: 0n, taxDeducted: rupees(paidBefore) } });
    const r = calculateMonth(openExampleRuleBook([...rules, follows("SALARY_MONTH")]), input("2027-03", { tax }));
    return { taken: taxOf(r), how: r.explanation.find((e) => e.code === "INCOME_TAX")!.how };
  };
  it("is settled in the last month by the approved rounding, and the rest of less than one unit is named, not hidden", () => {
    // 1,63,020 - 1,00,000 - 40,000.40 = 23,019.60. In whole rupees 23,020: 40 paise more than the year's tax.
    const whole = last("40000.40", "1");
    expect(whole.taken).toBe(rupees("23020"));
    expect(whole.how).toContain("approved rounding (1) leaves the year 0.40 over");
    // An entry that rounds a month to the paisa leaves nothing.
    const exact = last("40000.40", "0.01");
    expect(exact.taken).toBe(rupees("23019.60"));
    expect(exact.how).not.toContain("approved rounding");
    expect(last("40000", "1").how).not.toContain("approved rounding");
  });
});
