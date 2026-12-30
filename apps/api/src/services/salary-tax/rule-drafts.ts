/**
 * What official texts said on 2026-12-28 (the table "Legal rules" of docs/superpowers/plans/2026-12-28-salary-and-tax.md), as DRAFTS that the
 * platform owner can load. Nothing here is ever used by a calculation: loading only fills the list, each entry still needs a second person
 * and a professional. `standing` is that of the weakest figure in the entry, and the note says which one it is.
 */
import type { PayrollRuleInput } from "@timesheet/shared";

export const RULE_DRAFTS_READ_ON = "2026-12-28";
const gazette = (year: number, number: number) => `https://egazette.gov.in/WriteReadData/${year}/${number}.pdf`;
const PAISA = { unit: "0.01", mode: "HALF_UP" };
const RUPEE = { unit: "1", mode: "HALF_UP" };
const TEN = { unit: "10", mode: "HALF_UP" };
const CODES_FROM = "2025-11-21";
/** For a source that names no first day: the note says so. */
const TAX_YEAR = { from: "2026-04-01", to: "2027-03-31" };
const NO_FIRST_DAY = "The first day was not found in the source; 1 April 2026 is only the start of the tax year.";
const NO_DATE = `The page has no date; the day shown is the day it was read (${RULE_DRAFTS_READ_ON}).`;

const providentFund = (ceiling: string) => ({ employeePercent: "12", employerPercent: "12", pensionPercent: "8.33", insurancePercent: "0.5", adminPercent: "0.5", adminMinimum: "500", wageCeiling: ceiling, pensionCeiling: ceiling, insuranceCeiling: ceiling, partMonthCeiling: "WHOLE", midMonth: "SPLIT_BY_DAYS", rounding: RUPEE });
const steps = (...slabs: Array<[from: string, percent: string]>) => slabs.map(([from, percent]) => ({ from, percent }));
const nothingBelow = { from: "0", inclusive: true, tax: "0", months: [] };
const above = (from: string, tax: string, february?: string) => ({ from, inclusive: false, tax, months: february ? [{ month: 2, tax: february }] : [] });
const surcharge = [{ above: "5000000", percent: "10" }, { above: "10000000", percent: "15" }, { above: "20000000", percent: "25" }];
const incomeTax = { cessPercent: "4", monthlyMethod: "EVENLY", incomeRounding: TEN, taxRounding: TEN, monthlyRounding: RUPEE, claims: [], houseLossAllowed: false, houseLossLimit: "0" };
const PART_MONTH = "The professional decides: whether people who join or leave inside a month have the whole ceiling, as entered here, or only the part of their days.";
const METHOD = "The professional decides: even shares or the average rate, and the rounding of each month.";

export interface RuleDraft {
  key: string;
  rule: PayrollRuleInput;
}
const draft = (key: string, rule: PayrollRuleInput): RuleDraft => ({ key, rule });

export const RULE_DRAFTS: readonly RuleDraft[] = [
  draft("WAGES-2025", {
    kind: "WAGE_DEFINITION", scope: "IN", from: CODES_FROM, to: null, standing: "CONFIRMED",
    values: { exclusionLimitPercent: "50", inKindLimitPercent: "15", employerPfCounts: false, rounding: PAISA },
    source: { title: "Code on Social Security 2020 (No. 36 of 2020)", reference: "Section 2(88)", issuedOn: "2020-09-28", address: gazette(2020, 222111) },
    note: "The professional decides: the class of each allowance, whether the employer's PF counts in the 50% test, and 15% of which amount."
  }),
  draft("PF-BEFORE-2026-09", {
    kind: "PROVIDENT_FUND", scope: "IN", from: "2026-05-29", to: "2026-09-16", standing: "EXPLAINED_ONLY", values: providentFund("15000"),
    source: { title: "S.O. 2702(E)", reference: "Seen as a reference only", issuedOn: "2026-05-29", address: "https://labour.gov.in" },
    note: `The ceiling was seen as a reference only, and its first day must be checked. ${PART_MONTH} Insurance 0.5%, charges 0.5% and the least charge come from an FAQ of the EPFO, September 2026.`
  }),
  draft("PF-2026-09", {
    kind: "PROVIDENT_FUND", scope: "IN", from: "2026-09-17", to: null, standing: "EXPLAINED_ONLY", values: providentFund("25000"),
    source: { title: "S.O. 5109(E); EPF Scheme 2026, G.S.R. 525(E), para. 18; Pension Scheme 2026, G.S.R. 527(E), para. 4", reference: "Gazette 2026/273957, 2026/275186, 2026/273951", issuedOn: "2026-09-17", address: gazette(2026, 273957) },
    note: `Confirmed: 12%, pension 8.33%, ceiling. Explained only (FAQ of the EPFO, September 2026): insurance 0.5%, charges 0.5%, least charge 500, sharing September by days. ${PART_MONTH}`
  }),
  draft("ESI-2026-11", {
    kind: "STATE_INSURANCE", scope: "IN", from: "2026-11-21", to: null, standing: "NOT_CONFIRMED",
    values: { employeePercent: "0.75", employerPercent: "3.25", wageCeiling: "21000", disabledWageCeiling: "25000", employeeExemptDailyWage: null, midMonth: "SPLIT_BY_DAYS", rounding: { unit: "1", mode: "UP" } },
    source: { title: "Social Security (Central) Rules 2026, G.S.R. 344(E), rule 19; ceiling in gazette 2026/278112", reference: "Gazette 2026/272366 and 2026/278112. The number of the second could not be read.", issuedOn: "2026-11-20", address: gazette(2026, 278112) },
    note: "Confirmed: both rates and both ceilings. NOT confirmed: whether people on very low wages still pay no share of their own. The entry says that there is no such rule. The ceiling before 21 November 2026 is not entered."
  }),
  draft("PT-TG", {
    kind: "PROFESSIONAL_TAX", scope: "IN-TG", from: TAX_YEAR.from, to: null, standing: "CONFIRMED",
    values: { type: "MONTHLY_SLABS", groups: [{ group: "ANY", slabs: [nothingBelow, above("15000", "150"), above("20000", "200")] }] },
    source: { title: "First Schedule, as amended up to date, Commercial Taxes Department", reference: "First Schedule", issuedOn: RULE_DRAFTS_READ_ON, address: "https://tgct.gov.in" },
    note: `Read on the department's site; the amending order was not read. ${NO_DATE} ${NO_FIRST_DAY}`
  }),
  draft("PT-KA", {
    kind: "PROFESSIONAL_TAX", scope: "IN-KA", from: "2025-04-01", to: null, standing: "CONFIRMED",
    values: { type: "MONTHLY_SLABS", groups: [{ group: "ANY", slabs: [nothingBelow, { ...above("25000", "200", "300"), inclusive: true }] }] },
    source: { title: "Karnataka Act 33 of 2025", reference: "Schedule", issuedOn: "2025-04-01", address: "https://dpal.karnataka.gov.in" },
    note: "The day shown is the first day of the change. The professional decides what counts as salary."
  }),
  draft("PT-MH", {
    kind: "PROFESSIONAL_TAX", scope: "IN-MH", from: "2023-04-01", to: null, standing: "CONFIRMED",
    values: { type: "MONTHLY_SLABS", groups: [{ group: "MEN", slabs: [nothingBelow, above("7500", "175"), above("10000", "200", "300")] }, { group: "WOMEN", slabs: [nothingBelow, above("25000", "200", "300")] }] },
    source: { title: "Rate schedules from 1 April 2023; Act 19 of 2023", reference: "Schedule I", issuedOn: "2023-04-06", address: "https://mahagst.gov.in" },
    note: "The set-up of each person says MEN or WOMEN. Another group stops the calculation."
  }),
  draft("LWF-TG", {
    kind: "LABOUR_WELFARE_FUND", scope: "IN-TG", from: TAX_YEAR.from, to: null, standing: "EXPLAINED_ONLY", values: { type: "FLAT", employee: "2", employer: "5", months: [12], employedOnLastDay: true },
    source: { title: "Labour Welfare Fund Act 1987 (No. 34 of 1987)", reference: "Sections 2 and 10(1); Rules 1988, rule 6", issuedOn: "1987-01-01", address: "https://labour.telangana.gov.in" },
    note: `Confirmed: both amounts. Explained only: that December is the month, and that it is for people employed on its last day. Only the year of the Act is known. ${NO_FIRST_DAY}`
  }),
  draft("LWF-KA", {
    kind: "LABOUR_WELFARE_FUND", scope: "IN-KA", from: "2025-01-10", to: null, standing: "EXPLAINED_ONLY", values: { type: "FLAT", employee: "50", employer: "100", months: [12], employedOnLastDay: true },
    source: { title: "Bill 44 of 2024, reported as Act 5 of 2025", reference: "As passed by the Assembly", issuedOn: "2025-01-10", address: "https://kla.kar.nic.in" },
    note: "The bill was read, not the Act, also for the rule that only people employed on the last day of December pay. The department's copy of the Act still shows 20 and 40. The first year must be checked."
  }),
  draft("LWF-MH", {
    kind: "LABOUR_WELFARE_FUND", scope: "IN-MH", from: TAX_YEAR.from, to: null, standing: "CONFIRMED", values: { type: "FLAT", employee: "25", employer: "75", months: [6, 12], employedOnLastDay: true },
    source: { title: "Act 25 of 2024", reference: "Section 6BB(2), in the Welfare Board's copy of the Act", issuedOn: "2024-01-01", address: "https://mlwb.in" },
    note: `Only the year of the Act is known. ${NO_FIRST_DAY}`
  }),
  draft("TAX-NEW-2026", {
    kind: "INCOME_TAX", scope: "IN/NEW", ...TAX_YEAR, standing: "CONFIRMED",
    values: {
      ...incomeTax,
      standardDeduction: "75000",
      professionalTaxDeductible: false,
      ages: [{ fromAge: 0, slabs: steps(["0", "0"], ["400000", "5"], ["800000", "10"], ["1200000", "15"], ["1600000", "20"], ["2000000", "25"], ["2400000", "30"]) }],
      rebate: { incomeLimit: "1200000", most: "60000", easesAboveLimit: true },
      surcharge
    },
    source: { title: "Income-tax Act 2025 (No. 30 of 2025); Finance Act 2026", reference: "Sections 19, 156, 202, 392 and 516", issuedOn: "2026-03-30", address: gazette(2025, 265620) },
    note: METHOD
  }),
  draft("TAX-OLD-2026", {
    kind: "INCOME_TAX", scope: "IN/OLD", ...TAX_YEAR, standing: "NOT_CONFIRMED",
    values: {
      ...incomeTax,
      standardDeduction: "50000",
      professionalTaxDeductible: true,
      ages: [
        { fromAge: 0, slabs: steps(["0", "0"], ["250000", "5"], ["500000", "20"], ["1000000", "30"]) },
        { fromAge: 60, slabs: steps(["0", "0"], ["300000", "5"], ["500000", "20"], ["1000000", "30"]) },
        { fromAge: 80, slabs: steps(["0", "0"], ["500000", "20"], ["1000000", "30"]) }
      ],
      rebate: { incomeLimit: "500000", most: "12500", easesAboveLimit: false },
      surcharge: [...surcharge, { above: "50000000", percent: "37" }]
    },
    source: { title: "Finance Act 2026; Income-tax Act 2025 (No. 30 of 2025)", reference: "First Schedule; sections 19, 156, 392 and 516", issuedOn: "2026-03-30", address: gazette(2026, 271439) },
    note: `Confirmed: steps, standard deduction, rebate, surcharge, cess. NOT confirmed and therefore left out: every claim and the loss from a house. Not read: that professional tax is deductible. ${METHOD}`
  }),
  draft("LIMIT-2025", {
    kind: "DEDUCTION_LIMIT", scope: "IN", from: CODES_FROM, to: null, standing: "CONFIRMED", values: { percent: "50" },
    source: { title: "Code on Wages 2019 (No. 29 of 2019)", reference: "Section 18(3); Wages (Central) Rules 2026, rule 13, gazette 2026/272365", issuedOn: "2019-08-08", address: gazette(2026, 272365) },
    note: "The professional decides whether income tax and contributions count in the limit."
  }),
  draft("BONUS", {
    kind: "BONUS", scope: "IN", from: CODES_FROM, to: null, standing: "NOT_CONFIRMED",
    values: { eligibleUpTo: "21000", calculatedUpTo: "7000", leastPercent: "25/3", mostPercent: "20", leastAmount: "100", leastDaysWorked: 30, rounding: RUPEE },
    source: { title: "Code on Wages 2019 (No. 29 of 2019)", reference: "Section 26", issuedOn: "2019-08-08", address: "https://labour.gov.in" },
    note: "Confirmed: the percents, 100 rupees and 30 days. NOT confirmed: the limits of 21,000 and 7,000, reported for 25 August 2026."
  }),
  draft("GRATUITY", {
    kind: "GRATUITY", scope: "IN", from: CODES_FROM, to: null, standing: "EXPLAINED_ONLY",
    values: { leastYears: 5, fixedTermLeastYears: 1, daysForYear: 15, monthCountsAs: 26, most: "2000000", fixedTermMethod: "ROUND_YEARS", deathMethod: "MONTHS", rounding: RUPEE },
    source: { title: "Code on Social Security 2020 (No. 36 of 2020)", reference: "Section 53; Central Rules 2026, rule 33", issuedOn: "2020-09-28", address: gazette(2020, 222111) },
    note: "Explained only (FAQ of the Labour Ministry, December 2026): the highest amount of 20 lakh. The professional decides the method for a fixed term and for death."
  }),
  draft("LEAVING-PAY-DAYS", {
    kind: "LEAVING_PAY_DAYS", scope: "IN", from: CODES_FROM, to: null, standing: "EXPLAINED_ONLY",
    values: { wages: { days: 2, counted: "WORKING" }, gratuity: { days: 30, counted: "CALENDAR" } },
    source: { title: "Code on Wages 2019 (No. 29 of 2019); Code on Social Security 2020 (No. 36 of 2020)", reference: "Section 17(2); section 56", issuedOn: "2019-08-08", address: "https://labour.gov.in" },
    note: "Wages: two working days after removal, dismissal, resignation or closure. Gratuity: 30 days, explained only. The professional confirms both numbers, and the day the 30 days count from."
  }),
  draft("EXIT-EXEMPTIONS", {
    kind: "EXIT_EXEMPTIONS", scope: "IN", from: TAX_YEAR.from, to: null, standing: "NOT_CONFIRMED",
    values: { gratuityMost: "2000000", leaveMost: "2500000", leaveAverageMonths: 10, leaveDaysForYear: 30, leaveMonthCountsAs: 30 },
    source: { title: "Income-tax Act 2025 (No. 30 of 2025)", reference: "Schedule on salaries, no. 5 and 14", issuedOn: "2025-08-21", address: gazette(2025, 265620) },
    note: "NOT confirmed: both highest amounts (20 lakh and 25 lakh). Confirmed: ten months' average and 30 days a year."
  })
];
