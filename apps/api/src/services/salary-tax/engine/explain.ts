/** The line by line account of a result. Each line can be checked by hand, and names the rules it used. */
import type { Paise } from "./money.js";

export interface ExplainedLine {
  /** Stable, for example PF_EMPLOYEE. */
  code: string;
  label: string;
  /** How it was worked out, with the figures. */
  how: string;
  amount: Paise;
  ruleIds: string[];
}

export class Explanation {
  readonly lines: ExplainedLine[] = [];

  add(code: string, label: string, how: string, amount: Paise, rules: ReadonlyArray<{ id: string }> = []): Paise {
    this.lines.push({ code, label, how, amount, ruleIds: [...new Set(rules.map((r) => r.id))] });
    return amount;
  }

  ruleIds(): string[] {
    return [...new Set(this.lines.flatMap((l) => l.ruleIds))].sort((a, b) => a.localeCompare(b));
  }
}
