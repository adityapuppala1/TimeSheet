/** Every refusal of the payroll engine. It stops the calculation; there is never a fallback figure. */
export type PayrollStopCode =
  | "RULE_MISSING"
  | "RULE_NOT_APPROVED"
  | "RULE_OVERLAP"
  | "RULE_INVALID"
  | "RULE_EXAMPLE_ONLY"
  | "RULE_CHANGES_MID_MONTH"
  | "STATE_NOT_SUPPORTED"
  | "INPUT_INVALID"
  | "NEEDS_DECISION";

export class PayrollStop extends Error {
  constructor(
    readonly code: PayrollStopCode,
    message: string
  ) {
    super(message);
    this.name = "PayrollStop";
  }
}

/** Refuses a wrong input. The message never quotes an amount: it can end up in a log. */
export function requireInput(ok: boolean, message: string): asserts ok {
  if (!ok) throw new PayrollStop("INPUT_INVALID", message);
}
