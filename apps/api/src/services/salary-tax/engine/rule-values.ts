/**
 * What each kind of legal or company rule holds. SHAPES ONLY: there is no rate, ceiling or slab in this file or anywhere else in the
 * program. Amounts are rupee text ("25000"), percents are text ("8.33", "25/3"), so an entry can be stored and compared exactly.
 */
import { z } from "zod";
import { ROUNDING_MODES } from "./money.js";

const amount = z.string().regex(/^\d{1,13}(\.\d{1,2})?$/, "Write an amount like 25000 or 1250.50.");
const rate = z.string().regex(/^\d{1,4}(\.\d{1,6}|\/[1-9]\d{0,3})?$/, "Write a percent like 12, 8.33 or 25/3.");
const count = z.number().int().min(0).max(1000);
const daysToPay = z.strictObject({ days: count.min(1), counted: z.enum(["WORKING", "CALENDAR"]) });
const rounding = z.strictObject({ unit: z.enum(["0.01", "1", "10"]), mode: z.enum(ROUNDING_MODES) });
const monthNumber = z.number().int().min(1).max(12);

/** Slabs from the lowest up. `inclusive`: the slab begins AT the amount ("25,000 and above"); otherwise only above it ("exceeds 10,000"). */
const rising = <T extends { from: string }>(slabs: readonly T[]) => slabs.every((s, i) => i === 0 || Number(s.from) > Number(slabs[i - 1].from));
const RISING = "Slabs must begin at 0 and rise.";

/** SPLIT_BY_DAYS: when the rule changes inside a month, each part of the month uses its own entry. REFUSE: the month stops. */
const midMonth = z.enum(["SPLIT_BY_DAYS", "REFUSE"]);

export const ruleValueSchemas = {
  /** Section 2(88) of the Code on Social Security and section 2(y) of the Code on Wages. */
  WAGE_DEFINITION: z.strictObject({
    exclusionLimitPercent: rate,
    inKindLimitPercent: rate,
    /** Whether the employer's own PF contribution counts among the excluded payments. */
    employerPfCounts: z.boolean(),
    rounding
  }),
  PROVIDENT_FUND: z.strictObject({
    employeePercent: rate,
    employerPercent: rate,
    /** Taken out of the employer's share. */
    pensionPercent: rate,
    insurancePercent: rate,
    adminPercent: rate,
    adminMinimum: amount,
    wageCeiling: amount,
    pensionCeiling: amount,
    insuranceCeiling: amount,
    /** A member for a part of the month: the ceiling by days, or whole. */
    partMonthCeiling: z.enum(["BY_DAYS", "WHOLE"]),
    midMonth,
    rounding
  }),
  STATE_INSURANCE: z.strictObject({
    employeePercent: rate,
    employerPercent: rate,
    wageCeiling: amount,
    disabledWageCeiling: amount,
    /** A person earning this much a day or less pays no share of their own. null: no such rule. */
    employeeExemptDailyWage: amount.nullable(),
    midMonth,
    rounding
  }),
  /** One entry for a state. `NONE` says, approved, that the state has no such tax. */
  PROFESSIONAL_TAX: z.discriminatedUnion("type", [
    z.strictObject({ type: z.literal("NONE") }),
    z.strictObject({
      type: z.literal("MONTHLY_SLABS"),
      groups: z
        .array(
          z.strictObject({
            /** ANY, or a group the state names, for example WOMEN. */
            group: z.string().min(1).max(30),
            slabs: z
              .array(z.strictObject({ from: amount, inclusive: z.boolean(), tax: amount, months: z.array(z.strictObject({ month: monthNumber, tax: amount })).max(12) }))
              .min(1)
              .refine((s) => Number(s[0].from) === 0 && s[0].inclusive && rising(s), RISING)
          })
        )
        .min(1)
        .refine((g) => new Set(g.map((x) => x.group)).size === g.length, "Each group can be listed once.")
    })
  ]),
  LABOUR_WELFARE_FUND: z.discriminatedUnion("type", [
    z.strictObject({ type: z.literal("NONE") }),
    z.strictObject({ type: z.literal("FLAT"), employee: amount, employer: amount, months: z.array(monthNumber).min(1).max(12), /** true: only for people employed on the last day of the month. */ employedOnLastDay: z.boolean() })
  ]),
  /** One entry for a regime and tax year. */
  INCOME_TAX: z.strictObject({
    standardDeduction: amount,
    professionalTaxDeductible: z.boolean(),
    houseLossAllowed: z.boolean(),
    houseLossLimit: amount,
    ages: z
      .array(z.strictObject({ fromAge: count, slabs: z.array(z.strictObject({ from: amount, percent: rate })).min(1).refine((s) => Number(s[0].from) === 0 && rising(s), RISING) }))
      .min(1)
      .refine((a) => a[0].fromAge === 0 && a.every((x, i) => i === 0 || x.fromAge > a[i - 1].fromAge), "Ages must begin at 0 and rise."),
    /** Exemptions and deductions this regime knows. `limit` null: the whole amount. Anything else is refused by name. */
    claims: z.array(z.strictObject({ code: z.string().min(1).max(40), allowed: z.boolean(), limit: amount.nullable(), label: z.string().min(1).max(80).optional(), confirmedOnly: z.boolean().optional() })),
    rebate: z.strictObject({ incomeLimit: amount, most: amount, easesAboveLimit: z.boolean() }),
    surcharge: z.array(z.strictObject({ above: amount, percent: rate })).refine((s) => s.every((x, i) => i === 0 || Number(x.above) > Number(s[i - 1].above)), RISING),
    cessPercent: rate,
    /** How the year's tax is shared among the months. */
    monthlyMethod: z.enum(["EVENLY", "AVERAGE_RATE"]),
    incomeRounding: rounding,
    taxRounding: rounding,
    monthlyRounding: rounding
  }),
  /** Salary of March that is paid in April: the tax year of the salary month, or the one of the payment. No other month needs an answer. */
  TAX_YEAR_OF_PAY: z.strictObject({ follows: z.enum(["SALARY_MONTH", "PAYMENT_DAY"], "Write SALARY_MONTH or PAYMENT_DAY.") }),
  /** Section 18(3) of the Code on Wages. */
  DEDUCTION_LIMIT: z.strictObject({ percent: rate }),
  BONUS: z.strictObject({
    eligibleUpTo: amount,
    /** Above this monthly wage the bonus is worked out on this amount or the minimum wage, whichever is higher. */
    calculatedUpTo: amount,
    leastPercent: rate,
    mostPercent: rate,
    leastAmount: amount,
    leastDaysWorked: count,
    rounding
  }),
  GRATUITY: z.strictObject({
    leastYears: count,
    fixedTermLeastYears: count,
    daysForYear: count,
    monthCountsAs: count,
    most: amount,
    /** ROUND_YEARS: more than six months count as a year. MONTHS: each completed month counts one twelfth. */
    fixedTermMethod: z.enum(["ROUND_YEARS", "MONTHS"]),
    deathMethod: z.enum(["ROUND_YEARS", "MONTHS"]),
    rounding
  }),
  /** Within how many days after the last working day the wages, and the gratuity, have to be paid. WORKING: working days of the company. */
  LEAVING_PAY_DAYS: z.strictObject({ wages: daysToPay, gratuity: daysToPay }),
  EXIT_EXEMPTIONS: z.strictObject({ gratuityMost: amount, leaveMost: amount, leaveAverageMonths: count, leaveDaysForYear: count, leaveMonthCountsAs: count.min(1) }),
  /** Company policy, dated and approved in the same way. */
  PAY_POLICY: z.strictObject({ earningRounding: rounding, loanInterestRounding: rounding }),
  /** The one rounding of the net pay. */
  NET_PAY: z.strictObject({ rounding }),
  LEAVE_ENCASHMENT: z.strictObject({ monthCountsAs: count.min(1), rounding })
} as const;

export type RuleKind = keyof typeof ruleValueSchemas;
export type RuleValues<K extends RuleKind> = z.infer<(typeof ruleValueSchemas)[K]>;

/** Where a rule holds, in words. A state without a name here keeps its code. */
const SCOPE_NAMES: Readonly<Record<string, string>> = { IN: "all of India", "IN/NEW": "new regime", "IN/OLD": "old regime", COMPANY: "company", "IN-TG": "Telangana", "IN-KA": "Karnataka", "IN-MH": "Maharashtra" };
/** "Karnataka" for "IN-KA". */
export const stateInWords = (state: string): string => SCOPE_NAMES[state] ?? state;
export const ruleName = (kind: RuleKind, scope: string): string => `${RULE_LABELS[kind]} (${SCOPE_NAMES[scope] ?? scope})`;
export const RULE_LABELS: Record<RuleKind, string> = {
  WAGE_DEFINITION: "Definition of wages",
  PROVIDENT_FUND: "Provident fund",
  STATE_INSURANCE: "Employees' State Insurance",
  PROFESSIONAL_TAX: "Professional tax",
  LABOUR_WELFARE_FUND: "Labour welfare fund",
  INCOME_TAX: "Income tax",
  TAX_YEAR_OF_PAY: "Tax year of pay",
  DEDUCTION_LIMIT: "Limit for deductions",
  BONUS: "Statutory bonus",
  GRATUITY: "Gratuity",
  LEAVING_PAY_DAYS: "Days to pay on leaving",
  EXIT_EXEMPTIONS: "Tax exemptions on leaving",
  PAY_POLICY: "Company pay policy",
  NET_PAY: "Rounding of net pay",
  LEAVE_ENCASHMENT: "Leave encashment"
};
