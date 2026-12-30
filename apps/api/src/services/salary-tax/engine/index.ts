/**
 * The payroll engine for India (docs/superpowers/plans/2026-12-28-salary-and-tax.md). PURE: no database, clock, network, environment or
 * random value, and nothing outside this folder but zod. It moves no money, files nothing and gives no tax advice.
 *
 * The app comes in through this file only. Not checked by a payroll professional. `openExampleRuleBook` is left out here on purpose.
 */
export { PayrollStop, type PayrollStopCode } from "./errors.js";
export { openRuleBook, type AnyRuleEntry, type RuleApproval, type RuleBook, type RuleEntry } from "./rule-book.js";
export { RULE_LABELS, ruleName, ruleValueSchemas, type RuleKind, type RuleValues } from "./rule-values.js";
export { rupees, showRupees, type Paise } from "./money.js";
export { monthlyParts } from "./monthly.js";
export { firstDay, lastDay, monthDays, nextMonth, serviceBetween } from "./dates.js";
export { ABOVE_LIMIT_REMARK, calculateMonth, ENGINE_VERSION, NOT_CHECKED, TAX_NO_LATER_REMARK, wholeMonthWages, type AmountLine, type Correction, type MonthInput, type MonthResult, type OneOff, type PayComponent, type TaxFacts } from "./month.js";
export { contributedAfter, correctionBetween, givenBack, ownPartOf, stillTooHigh, type PaidMonth } from "./corrections.js";
export { finalSettlement, type SettlementInput, type SettlementNotice, type SettlementResult } from "./settlement.js";
export { goesWithPayment, taxedIn, taxYearOf, taxYearSpan, yearOfMonth, type PayMonthOf, type TaxYear } from "./tax-year.js";
export { assertBonusPercent, isAboveBonusLimit, statutoryBonus, type BonusMonth } from "./bonus.js";
export { isAboveHighestRate, taxForYear, TAX_REGIMES, type TaxClaim, type TaxRegime, type YearInput, type YearTax } from "./income-tax.js";
export { adminShortfall, type ProvidentFundFacts } from "./provident-fund.js";
export { Explanation, type ExplainedLine } from "./explain.js";
export { LEAVING_REASONS, type LeavingReason } from "./leaving.js";
export { RECOVERY_GROUNDS, type Loan, type Recovery, type RecoveryGround } from "./recoveries.js";
export { WAGE_CLASSES, type WageClass } from "./wages.js";
