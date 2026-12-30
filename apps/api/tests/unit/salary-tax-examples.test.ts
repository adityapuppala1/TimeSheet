/**
 * The worked examples of docs/superpowers/specs/2026-12-28-salary-and-tax-worked-examples.md. The expected figures were worked out by hand,
 * not copied from the engine. The last test reads that document and compares its tables with the engine, so the two can't drift apart.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { statutoryBonus } from "../../src/services/salary-tax/engine/bonus.js";
import { correctionBetween } from "../../src/services/salary-tax/engine/corrections.js";
import { Explanation } from "../../src/services/salary-tax/engine/explain.js";
import { taxForYear, type YearInput } from "../../src/services/salary-tax/engine/income-tax.js";
import { rupees, showRupees } from "../../src/services/salary-tax/engine/money.js";
import { calculateMonth, type MonthInput, type MonthResult } from "../../src/services/salary-tax/engine/month.js";
import { finalSettlement, type SettlementInput } from "../../src/services/salary-tax/engine/settlement.js";
import { exampleBook, exampleRule, providentFundValues } from "../fixtures/payroll-example-rules.js";
import { monthInput, only, part, PAY, taxFacts } from "../fixtures/payroll-example-month.js";

const book = exampleBook();
const month = (over: Partial<MonthInput> = {}) => calculateMonth(book, monthInput(over));
type Figures = Record<string, bigint>;
const at = (r: MonthResult, code: string) => [...r.earnings, ...r.deductions, ...r.employerCosts].find((l) => l.code === code)?.amount ?? 0n;
const year = (over: Partial<YearInput>): YearInput => ({ salary: 0n, professionalTax: 0n, claims: [], otherIncome: 0n, houseLoss: 0n, age: 35, resident: true, ...over });
const tax = (regime: "NEW" | "OLD", over: Partial<YearInput>) => {
  const t = taxForYear(book.one("INCOME_TAX", `IN/${regime}`, "2026-10-01", "2026-10-31"), year(over), new Explanation());
  return { Income: t.income, "Tax by slabs": t.bySlabs, Rebate: t.rebate, Surcharge: t.surcharge, Cess: t.cess, "Tax for the year": t.tax };
};
const september = (over: Partial<MonthInput> = {}) =>
  monthInput({ month: "2026-09", pay: only("BASIC", "20000"), tax: taxFacts({ earlier: { taxable: rupees("100000"), professionalTax: 0n, taxDeducted: 0n } }), ...over });

const pfFigures = (r: MonthResult): Figures => ({
  "Own PF": at(r, "PF_EMPLOYEE"),
  "Employer PF": at(r, "PF_EMPLOYER_FUND"),
  Pension: at(r, "PF_PENSION"),
  Insurance: at(r, "PF_INSURANCE"),
  "Admin charges": at(r, "PF_ADMIN")
});

/** Example 12, but with something held back and notice. 15 October 2026, 35,000 a month: Basic 20,000, HRA 10,000, Special 5,000. */
function settlement(over: Partial<SettlementInput> = {}) {
  const input = monthInput({ lastWorkingDay: "2026-10-15", loans: [{ code: "LOAN", label: "Loan", outstanding: rupees("20000"), instalment: rupees("2000"), yearlyInterestPercent: null }] });
  return finalSettlement(book, {
    lastMonth: input,
    gratuity: { reason: "RESIGNATION", fixedTerm: false, continuousServiceConfirmed: true, pieceRatedOrSeasonal: false },
    leave: { halfDays: 20, monthlyBase: rupees("35000") },
    exemptions: { averageSalary: rupees("35000"), gratuityUsedBefore: 0n, leaveUsedBefore: 0n },
    ...over
  });
}
describe("what people decide about a settlement", () => {
  const notice = { days: 3, monthlyBase: rupees("35000"), monthCountsAs: 30 };
  it("holds back a part of the gratuity, or all of it, and shows it", () => {
    const full = settlement();
    const part = settlement({ gratuityWithheld: rupees("10000") });
    expect([full.gratuity - part.gratuity, full.total.netPay - part.total.netPay, full.dueWithWages - part.dueWithWages]).toEqual([rupees("10000"), rupees("10000"), 0n]);
    expect(part.explanation.find((e) => e.code === "GRATUITY_WITHHELD")?.amount).toBe(rupees("10000"));
    const none = settlement({ gratuityWithheld: "ALL" });
    expect([none.gratuity, none.total.netPay]).toEqual([0n, full.dueWithWages]);
    // What it was worked out from has the same lines as the result.
    expect(calculateMonth(book, none.input).netPay).toBe(none.total.netPay);
    expect(() => settlement({ gratuityWithheld: full.gratuity + 1n })).toThrow("More is held back than the gratuity comes to");
    expect(() => settlement({ gratuityWithheld: -1n })).toThrow("below zero");
  });
  it("pays three days instead of notice as 3,500.00, taxed as the company's class says", () => {
    const [plain, paid] = [settlement(), settlement({ notice: { ...notice, kind: "PAY", wageClass: "OUTSIDE", taxable: true, professionalTax: false } })];
    expect(at(paid.total, "NOTICE_PAY")).toBe(rupees("3500"));
    expect([paid.total.taxable - plain.total.taxable, paid.gratuity - plain.gratuity]).toEqual([rupees("3500"), 0n]);
  });
  it("takes notice that was not served only as far as the limit allows, never from the gratuity, and carries the rest", () => {
    const [plain, taken] = [settlement({ gratuityWithheld: 0n }), settlement({ notice: { ...notice, days: 60, kind: "TAKE", ground: "AUTHORISED_IN_WRITING" } })];
    // 35,000 / 30 x 60 = 70,000.
    const rest = taken.total.carriedForward.find((c) => c.code === "NOTICE_SHORT")!.amount;
    expect(at(taken.total, "NOTICE_SHORT") + rest).toBe(rupees("70000"));
    expect(rest).toBeGreaterThan(0n);
    expect([taken.gratuity, taken.dueWithWages > 0n]).toEqual([plain.gratuity, true]);
  });
  it("refuses days or a base that can't be", () => {
    for (const wrong of [{ days: 0 }, { days: 1.5 }, { monthCountsAs: 0 }, { monthlyBase: -1n }]) expect(() => settlement({ notice: { ...notice, ...wrong, kind: "TAKE", ground: "ADVANCE" } })).toThrow("days of notice");
  });
});

/** By the number in the document. */
export const EXAMPLES: Record<string, () => Figures> = {
  "1": () => {
    const r = month();
    return { Gross: r.gross, "Wages for PF and ESI": r.wages.socialSecurity, ...pfFigures(r), "Professional tax": at(r, "PROFESSIONAL_TAX"), "Income tax": at(r, "INCOME_TAX"), "Net pay": r.netPay };
  },
  "2": () => {
    const r = month({ unpaid: [{ day: "2026-10-05", part: "FULL" }, { day: "2026-10-06", part: "FULL" }, { day: "2026-10-07", part: "HALF" }] });
    return { Basic: at(r, "BASIC"), HRA: at(r, "HRA"), Special: at(r, "SPECIAL"), Gross: r.gross, "Wages for PF and ESI": r.wages.socialSecurity, "Net pay": r.netPay };
  },
  "3": () => {
    const r = month({ pay: [{ from: "2019-04-01", components: [part("BASIC", "20000", "BASIC"), part("HRA", "25000", "HOUSE_RENT"), part("CONVEYANCE", "15000", "CONVEYANCE")] }] });
    return { Gross: r.gross, "Wages for PF and ESI": r.wages.socialSecurity };
  },
  "4": () => pfFigures(calculateMonth(book, september())),
  "5": () => {
    const r = month({ pay: [{ from: "2019-04-01", components: [part("BASIC", "12345", "BASIC"), part("HRA", "6000", "HOUSE_RENT")] }] });
    return { "Wages for PF and ESI": r.wages.socialSecurity, "Own ESI": at(r, "ESI_EMPLOYEE"), "Employer ESI": at(r, "ESI_EMPLOYER") };
  },
  "6": () => {
    const r = month({ month: "2026-04", pay: [{ from: "2019-04-01", components: [part("BASIC", "100000", "BASIC"), part("HRA", "50000", "HOUSE_RENT"), part("SPECIAL", "50000", "COUNTED")] }], tax: taxFacts() });
    return { "Income of the year": r.yearTax.income, "Tax for the year": r.yearTax.tax, "Income tax": at(r, "INCOME_TAX"), "Own PF": at(r, "PF_EMPLOYEE"), "Net pay": r.netPay };
  },
  "7": () => tax("NEW", { salary: rupees("1285000") }),
  "8": () => tax("NEW", { salary: rupees("5085000") }),
  "9": () => tax("OLD", { salary: rupees("1200000"), professionalTax: rupees("2500"), claims: [{ code: "SAVINGS", label: "Savings", amount: rupees("180000") }] }),
  "10": () => {
    const before = calculateMonth(book, september({ month: "2026-08", pay: only("BASIC", "20000") }));
    const again = calculateMonth(book, september({ month: "2026-08", pay: [...only("BASIC", "20000"), ...only("BASIC", "24000", "BASIC", "2026-08-17")] }));
    const correction = correctionBetween(before, again, "Pay rise from 17 August, approved late");
    const r = month({ corrections: correction ? [correction] : [] });
    return { "Arrears in October": at(r, "ARREARS_2026-08"), "Own ESI for August": at(r, "ESI_EMPLOYEE_2026-08"), "Employer ESI for August": at(r, "ESI_EMPLOYER_2026-08"), Gross: r.gross, "Net pay": r.netPay };
  },
  "11": () => {
    const r = month({ loans: [{ code: "LOAN", label: "Loan", outstanding: rupees("100000"), instalment: rupees("10000"), yearlyInterestPercent: "12" }], recoveries: [{ code: "ADVANCE", label: "Advance", ground: "ADVANCE", amount: rupees("30000") }] });
    return { "Room for recoveries": r.explanation.find((l) => l.code === "ROOM_FOR_RECOVERIES")?.amount ?? 0n, "Advance taken": at(r, "ADVANCE"), "Advance carried forward": r.carriedForward[0]?.amount ?? 0n, "Loan paid": at(r, "LOAN"), "Loan outstanding": r.loans[0].outstanding, "Net pay": r.netPay };
  },
  "12": () => {
    const months = Array.from({ length: 12 }, (_, i) => ({ month: `2026-${String(i + 1).padStart(2, "0")}`, monthlyWages: rupees("18000"), earnedWages: rupees(i === 0 ? "9000" : "18000"), minimumWage: rupees("12000") }));
    return { Bonus: statutoryBonus({ book, on: "2027-03-31", months, daysWorked: 300, percent: "25/3" }, new Explanation()) };
  },
  "14": () => {
    const r = month({ month: "2026-12", pay: [{ from: "2019-04-01", components: [part("BASIC", "12000", "BASIC"), part("HRA", "8000", "HOUSE_RENT")] }], state: { state: "IN-TG", taxGroup: "ANY" }, tax: taxFacts({ earlier: { taxable: rupees("160000"), professionalTax: rupees("1200"), taxDeducted: 0n } }) });
    return {
      Gross: r.gross,
      "Wages for PF and ESI": r.wages.socialSecurity,
      "Own PF": at(r, "PF_EMPLOYEE"),
      "Own ESI": at(r, "ESI_EMPLOYEE"),
      "Employer ESI": at(r, "ESI_EMPLOYER"),
      "Professional tax": at(r, "PROFESSIONAL_TAX"),
      "Own welfare fund": at(r, "WELFARE_FUND_EMPLOYEE"),
      "Employer welfare fund": at(r, "WELFARE_FUND_EMPLOYER"),
      "Net pay": r.netPay
    };
  },
  "13": () => {
    const s = settlement();
    return {
      "Pay for the last month": s.total.earnings.slice(0, 3).reduce((t, l) => t + l.amount, 0n),
      "Leave encashment": s.leaveEncashment,
      Gratuity: s.gratuity,
      "Own PF": at(s.total, "PF_EMPLOYEE"),
      "Loan paid": at(s.total, "LOAN"),
      "Loan outstanding": s.total.loans[0].outstanding,
      "Net pay": s.total.netPay,
      "Due with the wages": s.dueWithWages
    };
  }
};

const EXPECTED: Record<string, Record<string, string>> = {
  "1": { Gross: "50000", "Wages for PF and ESI": "35000", "Own PF": "3000", "Employer PF": "917", Pension: "2083", Insurance: "125", "Admin charges": "125", "Professional tax": "200", "Income tax": "0", "Net pay": "46800" },
  "2": { Basic: "27580.65", HRA: "13790.32", Special: "4596.77", Gross: "45967.74", "Wages for PF and ESI": "32177.42", "Net pay": "42767.74" },
  "3": { Gross: "60000", "Wages for PF and ESI": "30000" },
  "4": { "Own PF": "2080", "Employer PF": "636", Pension: "1444", Insurance: "87", "Admin charges": "87" },
  "5": { "Wages for PF and ESI": "12345", "Own ESI": "93", "Employer ESI": "402" },
  "6": { "Income of the year": "2325000", "Tax for the year": "292500", "Income tax": "24375", "Own PF": "1800", "Net pay": "173625" },
  "7": { Income: "1210000", "Tax by slabs": "61500", Rebate: "51500", Surcharge: "0", Cess: "400", "Tax for the year": "10400" },
  "8": { Income: "5010000", "Tax by slabs": "1083000", Rebate: "0", Surcharge: "7000", Cess: "43600", "Tax for the year": "1133600" },
  "9": { Income: "997500", "Tax by slabs": "112000", Rebate: "0", Surcharge: "0", Cess: "4480", "Tax for the year": "116480" },
  "10": { "Arrears in October": "1935.48", "Own ESI for August": "15", "Employer ESI for August": "63", Gross: "51935.48", "Net pay": "48720.48" },
  "11": { "Room for recoveries": "21800", "Advance taken": "21800", "Advance carried forward": "8200", "Loan paid": "0", "Loan outstanding": "101000", "Net pay": "25000" },
  "12": { Bonus: "11500" },
  "13": { "Pay for the last month": "24193.54", "Leave encashment": "11666.67", Gratuity: "161538", "Own PF": "2032", "Loan paid": "10064.77", "Loan outstanding": "9935.23", "Net pay": "185301.44", "Due with the wages": "23763.44" },
  "14": { Gross: "20000", "Wages for PF and ESI": "12000", "Own PF": "1440", "Own ESI": "90", "Employer ESI": "390", "Professional tax": "150", "Own welfare fund": "2", "Employer welfare fund": "5", "Net pay": "18318" }
};

describe("worked examples", () => {
  it.each(Object.keys(EXPECTED))("example %s", (number) => {
    expect(EXAMPLES[number]()).toEqual(Object.fromEntries(Object.entries(EXPECTED[number]).map(([k, v]) => [k, rupees(v)])));
  });

  it("are the ones in the document", () => {
    const text = readFileSync(new URL("../../../../docs/superpowers/specs/2026-12-28-salary-and-tax-worked-examples.md", import.meta.url), "utf8");
    const told: Record<string, Record<string, string>> = {};
    for (const section of text.split(/^## Example /m).slice(1)) {
      const number = section.split(":")[0];
      const rows = [...section.matchAll(/^\| ([^|]+) \| [^|]+ \| \*\*([\d,.]+)\*\* \|$/gm)];
      told[number] = Object.fromEntries(rows.map((r) => [r[1], r[2]]));
    }
    const worked = Object.fromEntries(Object.keys(EXPECTED).map((n) => [n, Object.fromEntries(Object.entries(EXAMPLES[n]()).map(([k, v]) => [k, showRupees(v)]))]));
    expect(told).toEqual(worked);
  });
});

/** The table EPFO published for September 2026 (its FAQ on the wage ceiling, question 7). It shows paise, so rounding is set to paise here. */
describe("EPFO's own table for September 2026, 20,000 a month", () => {
  const PAISA = { unit: "0.01", mode: "HALF_UP" } as const;
  const paise = exampleBook([
    exampleRule("PF-1", "PROVIDENT_FUND", "IN", "2025-11-21", "2026-09-16", { ...providentFundValues("15000"), rounding: PAISA }),
    exampleRule("PF-2", "PROVIDENT_FUND", "IN", "2026-09-17", null, { ...providentFundValues("25000"), rounding: PAISA })
  ]);
  const base = monthInput().providentFund;
  it.each([
    ["A, a member from 17 September", { ...base, memberFrom: "2026-09-17", pensionFrom: "2026-09-17" }, ["1120", "342.53", "777.47", "46.67", "46.67"]],
    ["B, on full wages, in the pension scheme from 17 September", { ...base, pensionFrom: "2026-09-17", employeeOnFullWages: true, employerOnFullWages: true }, ["2400", "1622.53", "777.47", null, "100"]],
    ["C, on the ceiling before", base, ["2080", "636.13", "1443.87", "86.67", "86.67"]]
  ])("scenario %s", (_name, providentFund, expected) => {
    const got = Object.values(pfFigures(calculateMonth(paise, september({ providentFund }))));
    expect(got.map((v, i) => (expected[i] === null ? null : v))).toEqual(expected.map((v) => (v === null ? null : rupees(v))));
  });

  it.each([
    ["10000", "1200", "833", "367", "50"],
    ["15000", "1800", "1250", "550", "75"],
    ["20000", "2400", "1666", "734", "100"],
    ["25000", "3000", "2083", "917", "125"]
  ])("from October (question 13): %s", (wages, own, pension, fund, other) => {
    const f = pfFigures(month({ pay: only("BASIC", wages) }));
    expect(f).toEqual({ "Own PF": rupees(own), Pension: rupees(pension), "Employer PF": rupees(fund), Insurance: rupees(other), "Admin charges": rupees(other) });
  });
  it("from October (question 13): 35,000, never in the pension scheme", () => {
    const f = pfFigures(month({ pay: only("BASIC", "35000"), providentFund: { ...base, pensionFrom: null } }));
    expect(f).toEqual({ "Own PF": rupees("3000"), Pension: 0n, "Employer PF": rupees("3000"), Insurance: rupees("125"), "Admin charges": rupees("125") });
  });
});

it("PAY adds up to the pay the document names", () => expect(PAY.reduce((t, c) => t + c.monthly, 0n)).toBe(rupees("50000")));
