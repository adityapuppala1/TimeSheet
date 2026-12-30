/** An invented person for the payroll engine tests: 50,000 rupees a month in Karnataka, long employed. */
import { rupees } from "../../src/services/salary-tax/engine/money.js";
import type { MonthInput, PayComponent, TaxFacts } from "../../src/services/salary-tax/engine/month.js";
import type { WageClass } from "../../src/services/salary-tax/engine/wages.js";

export const part = (code: string, monthly: string, wageClass: WageClass): PayComponent => ({ code, label: code, monthly: rupees(monthly), wageClass, taxable: true, professionalTax: true });
export const PAY = [part("BASIC", "30000", "BASIC"), part("HRA", "15000", "HOUSE_RENT"), part("SPECIAL", "5000", "COUNTED")];

const nothing = { taxable: 0n, professionalTax: 0n, taxDeducted: 0n };
export const taxFacts = (over: Partial<TaxFacts> = {}): TaxFacts => ({
  regime: "NEW",
  age: 35,
  resident: true,
  hasPan: true,
  claims: [],
  otherIncome: 0n,
  houseLoss: 0n,
  otherTaxDeducted: 0n,
  earlier: nothing,
  previousEmployer: nothing,
  ...over
});

/** October 2026, with six months of the same pay before it. */
export const monthInput = (over: Partial<MonthInput> = {}): MonthInput => ({
  month: "2026-10",
  joinedOn: "2019-04-01",
  lastWorkingDay: null,
  pay: [{ from: "2019-04-01", components: PAY }],
  unpaid: [],
  oneOffs: [],
  expenses: [],
  corrections: [],
  recoveries: [],
  loans: [],
  settleLoans: false,
  providentFund: { memberFrom: "2019-04-01", pensionFrom: "2019-04-01", employeeOnFullWages: false, employerOnFullWages: false, higherPension: false },
  stateInsurance: { workplaceCovered: true, coveredEarlierInPeriod: false, disabled: false, employerShareWaived: false },
  state: { state: "IN-KA", taxGroup: "ANY" },
  tax: taxFacts({ earlier: { taxable: rupees("300000"), professionalTax: rupees("1200"), taxDeducted: 0n } }),
  ...over
});
export const only = (code: string, monthly: string, wageClass: WageClass = "BASIC", from = "2019-04-01"): MonthInput["pay"] => [{ from, components: [part(code, monthly, wageClass)] }];
