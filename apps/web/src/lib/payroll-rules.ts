/** The console's screen of the legal rules: labels, the form's starting point and reading it back. The server checks the values. */
import { payrollRuleInputSchema, type PayrollPlatformView, type PayrollRuleInput, type PayrollRuleKind, type PayrollRuleView } from "@timesheet/shared";
import { fieldErrors } from "./hr-organisation";
import { dayName } from "./hr-salary";

export const PAYROLL_KIND_LABELS: Record<PayrollRuleKind, string> = {
  WAGE_DEFINITION: "Definition of wages",
  PROVIDENT_FUND: "Provident fund",
  STATE_INSURANCE: "State Insurance",
  PROFESSIONAL_TAX: "Professional tax",
  LABOUR_WELFARE_FUND: "Labour welfare fund",
  INCOME_TAX: "Income tax",
  TAX_YEAR_OF_PAY: "Tax year of pay (March paid in April)",
  DEDUCTION_LIMIT: "Limit on deductions",
  BONUS: "Bonus",
  GRATUITY: "Gratuity",
  LEAVING_PAY_DAYS: "Days to pay on leaving",
  EXIT_EXEMPTIONS: "Tax-free parts at exit",
  FILE_FORMAT: "Format of a file for upload"
};
/** The two answers about March's salary, side by side. Nothing is preselected and neither is called usual: it is a question of law. */
export const TAX_YEAR_ANSWERS = [
  { follows: "SALARY_MONTH", label: "The month the salary is for" },
  { follows: "PAYMENT_DAY", label: "The day it is paid" }
] as const;
const answerOf = (values: unknown) => TAX_YEAR_ANSWERS.find((a) => a.follows === (values as { follows?: unknown } | null)?.follows);
/** The answer a form or an entry holds. null: none. */
export function taxYearAnswer(values: unknown): (typeof TAX_YEAR_ANSWERS)[number] | null {
  try {
    return answerOf(typeof values === "string" ? JSON.parse(values) : values) ?? null;
  } catch {
    return null;
  }
}
export const taxYearAnswerText = (values: unknown): string => `The tax year of March's salary follows: ${taxYearAnswer(values)?.label.toLowerCase() ?? "not said"}.`;

export const RULE_STATE_LABELS = { DRAFT: "Draft, not used", APPROVED: "Approved", WITHDRAWN: "Withdrawn" } as const;

/** Whether this installation may be told that a professional has approved the rules as they are now. */
export const approvalText = (p: PayrollPlatformView): string => {
  // The server still names who approved the earlier version: that approval no longer counts.
  if (p.approval && !p.approvalOutdated) return `Approved by ${p.approval.name}, ${p.approval.qualification}, confirmed on ${dayName(p.approval.confirmedOn)}.`;
  if (p.approvalOutdated) return "Not checked by a payroll professional. An approval was recorded for an earlier version of the calculation and no longer counts.";
  return "Not checked by a payroll professional. Every run is a trial until the approval is recorded.";
};

export interface RuleDraft {
  kind: PayrollRuleKind;
  scope: string;
  from: string;
  to: string;
  values: string;
  title: string;
  reference: string;
  issuedOn: string;
  address: string;
  standing: PayrollRuleInput["standing"];
  note: string;
}

export const ruleDraft = (rule: PayrollRuleView | null): RuleDraft => ({
  kind: rule?.kind ?? "PROVIDENT_FUND",
  scope: rule?.scope ?? "IN",
  from: rule?.from ?? "",
  to: rule?.to ?? "",
  values: rule ? JSON.stringify(rule.values, null, 2) : "{\n}",
  title: rule?.source.title ?? "",
  reference: rule?.source.reference ?? "",
  issuedOn: rule?.source.issuedOn ?? "",
  address: rule?.source.address ?? "",
  standing: rule?.standing ?? "NOT_CONFIRMED",
  note: rule?.note ?? ""
});

export function readRule(d: RuleDraft): { rule: PayrollRuleInput } | { errors: Record<string, string> } {
  let values: unknown;
  try {
    values = JSON.parse(d.values);
  } catch {
    return { errors: { values: "This is not valid JSON." } };
  }
  if (d.kind === "TAX_YEAR_OF_PAY" && !taxYearAnswer(d.values)) return { errors: { values: "Choose one of the two answers." } };
  const parsed = payrollRuleInputSchema.safeParse({
    kind: d.kind,
    scope: d.scope.trim(),
    from: d.from,
    to: d.to || null,
    values,
    source: { title: d.title, reference: d.reference, issuedOn: d.issuedOn, address: d.address },
    standing: d.standing,
    note: d.note
  });
  return parsed.success ? { rule: parsed.data } : { errors: fieldErrors(parsed.error.issues) };
}
