/**
 * EXAMPLE, not approved. Rules for the tests of the payroll engine and for the worked examples, and for nothing else.
 *
 * Many figures repeat what official texts said on 2026-12-28 (the table of legal rules in the plan names them), others are only plausible.
 * NONE has been approved by a payroll professional. The app can't load this file: it lies outside src, every entry has the state
 * EXAMPLE, and openRuleBook refuses such an entry (salary-tax-boundary.test.ts proves the three).
 */
import { openExampleRuleBook, type AnyRuleEntry, type RuleBook, type RuleEntry } from "../../src/services/salary-tax/engine/rule-book.js";
import type { RuleKind, RuleValues } from "../../src/services/salary-tax/engine/rule-values.js";

export const EXAMPLE_NOTE = "EXAMPLE, not approved";
const RUPEE = { unit: "1", mode: "HALF_UP" } as const;
const PAISA = { unit: "0.01", mode: "HALF_UP" } as const;
const TEN = { unit: "10", mode: "HALF_UP" } as const;

export function exampleRule<K extends RuleKind>(id: string, kind: K, scope: string, from: string, to: string | null, values: RuleValues<K>): RuleEntry<K> {
  return { id: `EXAMPLE-${id}`, kind, scope, from, to, source: { title: EXAMPLE_NOTE, reference: EXAMPLE_NOTE, issuedOn: from, address: "none" }, approval: { state: "EXAMPLE", note: EXAMPLE_NOTE }, values };
}

export const providentFundValues = (ceiling: string): RuleValues<"PROVIDENT_FUND"> => ({
  employeePercent: "12",
  employerPercent: "12",
  pensionPercent: "8.33",
  insurancePercent: "0.5",
  adminPercent: "0.5",
  adminMinimum: "500",
  wageCeiling: ceiling,
  pensionCeiling: ceiling,
  insuranceCeiling: ceiling,
  partMonthCeiling: "WHOLE",
  midMonth: "SPLIT_BY_DAYS",
  rounding: RUPEE
});

const surcharge = [
  { above: "5000000", percent: "10" },
  { above: "10000000", percent: "15" },
  { above: "20000000", percent: "25" }
];
const both = { cessPercent: "4", monthlyMethod: "EVENLY", incomeRounding: TEN, taxRounding: TEN, monthlyRounding: RUPEE } as const;

export const NEW_REGIME: RuleValues<"INCOME_TAX"> = {
  ...both,
  standardDeduction: "75000",
  professionalTaxDeductible: false,
  houseLossAllowed: false,
  houseLossLimit: "0",
  ages: [
    {
      fromAge: 0,
      slabs: [
        { from: "0", percent: "0" },
        { from: "400000", percent: "5" },
        { from: "800000", percent: "10" },
        { from: "1200000", percent: "15" },
        { from: "1600000", percent: "20" },
        { from: "2000000", percent: "25" },
        { from: "2400000", percent: "30" }
      ]
    }
  ],
  claims: [
    { code: "SAVINGS", allowed: false, limit: null },
    { code: "HOUSE_RENT", allowed: false, limit: null }
  ],
  rebate: { incomeLimit: "1200000", most: "60000", easesAboveLimit: true },
  surcharge
};
const oldSlabs = (free: string, second: Array<{ from: string; percent: string }>) => [{ from: "0", percent: "0" }, { from: free, percent: second[0].percent }, ...second.slice(1)];
export const OLD_REGIME: RuleValues<"INCOME_TAX"> = {
  ...both,
  standardDeduction: "50000",
  professionalTaxDeductible: true,
  houseLossAllowed: true,
  houseLossLimit: "200000",
  ages: [
    { fromAge: 0, slabs: oldSlabs("250000", [{ from: "250000", percent: "5" }, { from: "500000", percent: "20" }, { from: "1000000", percent: "30" }]) },
    { fromAge: 60, slabs: oldSlabs("300000", [{ from: "300000", percent: "5" }, { from: "500000", percent: "20" }, { from: "1000000", percent: "30" }]) },
    { fromAge: 80, slabs: oldSlabs("500000", [{ from: "500000", percent: "20" }, { from: "1000000", percent: "30" }]) }
  ],
  claims: [
    { code: "SAVINGS", allowed: true, limit: "150000" },
    { code: "HOUSE_RENT", allowed: true, limit: null }
  ],
  rebate: { incomeLimit: "500000", most: "12500", easesAboveLimit: false },
  surcharge: [...surcharge, { above: "50000000", percent: "37" }]
};

export const EXAMPLE_RULES: readonly AnyRuleEntry[] = [
  exampleRule("WAGES", "WAGE_DEFINITION", "IN", "2025-11-21", null, { exclusionLimitPercent: "50", inKindLimitPercent: "15", employerPfCounts: false, rounding: PAISA }),
  exampleRule("PF-1", "PROVIDENT_FUND", "IN", "2025-11-21", "2026-09-16", providentFundValues("15000")),
  exampleRule("PF-2", "PROVIDENT_FUND", "IN", "2026-09-17", null, providentFundValues("25000")),
  exampleRule("ESI", "STATE_INSURANCE", "IN", "2025-11-21", null, {
    employeePercent: "0.75",
    employerPercent: "3.25",
    wageCeiling: "21000",
    disabledWageCeiling: "25000",
    employeeExemptDailyWage: null,
    midMonth: "SPLIT_BY_DAYS",
    rounding: { unit: "1", mode: "UP" }
  }),
  exampleRule("PT-KA", "PROFESSIONAL_TAX", "IN-KA", "2025-04-01", null, {
    type: "MONTHLY_SLABS",
    groups: [{ group: "ANY", slabs: [{ from: "0", inclusive: true, tax: "0", months: [] }, { from: "25000", inclusive: true, tax: "200", months: [{ month: 2, tax: "300" }] }] }]
  }),
  exampleRule("PT-MH", "PROFESSIONAL_TAX", "IN-MH", "2023-04-01", null, {
    type: "MONTHLY_SLABS",
    groups: [
      {
        group: "MEN",
        slabs: [
          { from: "0", inclusive: true, tax: "0", months: [] },
          { from: "7500", inclusive: false, tax: "175", months: [] },
          { from: "10000", inclusive: false, tax: "200", months: [{ month: 2, tax: "300" }] }
        ]
      },
      { group: "WOMEN", slabs: [{ from: "0", inclusive: true, tax: "0", months: [] }, { from: "25000", inclusive: false, tax: "200", months: [{ month: 2, tax: "300" }] }] }
    ]
  }),
  exampleRule("PT-TG", "PROFESSIONAL_TAX", "IN-TG", "2025-04-01", null, {
    type: "MONTHLY_SLABS",
    groups: [{ group: "ANY", slabs: [{ from: "0", inclusive: true, tax: "0", months: [] }, { from: "15000", inclusive: false, tax: "150", months: [] }, { from: "20000", inclusive: false, tax: "200", months: [] }] }]
  }),
  exampleRule("PT-DL", "PROFESSIONAL_TAX", "IN-DL", "2020-01-01", null, { type: "NONE" }),
  exampleRule("LWF-KA", "LABOUR_WELFARE_FUND", "IN-KA", "2025-01-01", null, { type: "FLAT", employee: "50", employer: "100", months: [12], employedOnLastDay: true }),
  exampleRule("LWF-MH", "LABOUR_WELFARE_FUND", "IN-MH", "2024-06-01", null, { type: "FLAT", employee: "25", employer: "75", months: [6, 12], employedOnLastDay: true }),
  exampleRule("LWF-TG", "LABOUR_WELFARE_FUND", "IN-TG", "2025-01-01", null, { type: "FLAT", employee: "2", employer: "5", months: [12], employedOnLastDay: true }),
  exampleRule("LWF-DL", "LABOUR_WELFARE_FUND", "IN-DL", "2020-01-01", null, { type: "NONE" }),
  exampleRule("TAX-NEW", "INCOME_TAX", "IN/NEW", "2026-04-01", "2027-03-31", NEW_REGIME),
  exampleRule("TAX-OLD", "INCOME_TAX", "IN/OLD", "2026-04-01", "2027-03-31", OLD_REGIME),
  exampleRule("LIMIT", "DEDUCTION_LIMIT", "IN", "2025-11-21", null, { percent: "50" }),
  exampleRule("BONUS", "BONUS", "IN", "2025-11-21", null, { eligibleUpTo: "21000", calculatedUpTo: "7000", leastPercent: "25/3", mostPercent: "20", leastAmount: "100", leastDaysWorked: 30, rounding: RUPEE }),
  exampleRule("GRATUITY", "GRATUITY", "IN", "2025-11-21", null, {
    leastYears: 5,
    fixedTermLeastYears: 1,
    daysForYear: 15,
    monthCountsAs: 26,
    most: "2000000",
    fixedTermMethod: "ROUND_YEARS",
    deathMethod: "MONTHS",
    rounding: RUPEE
  }),
  exampleRule("LEAVING", "LEAVING_PAY_DAYS", "IN", "2025-11-21", null, { wages: { days: 2, counted: "WORKING" }, gratuity: { days: 30, counted: "CALENDAR" } }),
  exampleRule("EXIT", "EXIT_EXEMPTIONS", "IN", "2026-04-01", null, { gratuityMost: "2000000", leaveMost: "2500000", leaveAverageMonths: 10, leaveDaysForYear: 30, leaveMonthCountsAs: 30 }),
  exampleRule("POLICY", "PAY_POLICY", "COMPANY", "2020-01-01", null, { earningRounding: PAISA, loanInterestRounding: RUPEE }),
  exampleRule("NET", "NET_PAY", "COMPANY", "2020-01-01", null, { rounding: PAISA }),
  exampleRule("LEAVE", "LEAVE_ENCASHMENT", "COMPANY", "2020-01-01", null, { monthCountsAs: 30, rounding: PAISA })
];

/** The example rules, with some exchanged: an entry with the number of another takes its place. */
export function exampleBook(changes: readonly AnyRuleEntry[] = [], without: readonly string[] = []): RuleBook {
  const gone = new Set([...changes.map((c) => c.id), ...without.map((id) => `EXAMPLE-${id}`)]);
  return openExampleRuleBook([...EXAMPLE_RULES.filter((r) => !gone.has(r.id)), ...changes]);
}
