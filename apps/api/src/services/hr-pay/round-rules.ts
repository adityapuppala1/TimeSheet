/** Pure rules of pay reviews (programme phase 8 D18, D20): what stops a line, what the raises cost, and what exactly an approval covers. */
import { createHash } from "node:crypto";
import { hrPayBasic, hrPayDecisions, hrPayTotal, type HrPay, type HrPayDecision, type HrPayRoundKind, type HrPayRoundView, type HrPayRowProblem } from "@timesheet/shared";

export interface PayLineFacts {
  kind: HrPayRoundKind;
  decision: HrPayDecision;
  active: boolean;
  leaving: boolean;
  /** Another change of this pay waits for a decision. */
  waiting: boolean;
  /** The pay in force on the first day of the review; for a load, any live record. */
  current: { id: string; currency: string; total: number } | null;
  baseRecordId: string | null;
  currency: string;
  newTotal: number | null;
  /** Null without one. */
  designationInUse: boolean | null;
}

type Rule = [HrPayRowProblem, (l: PayLineFacts) => boolean];
const LOAD_PROBLEMS: readonly Rule[] = [
  ["LEFT", (l) => !l.active],
  ["WAITING", (l) => l.waiting],
  ["PAY_CHANGED", (l) => l.current !== null]
];
const REVIEW_PROBLEMS: readonly Rule[] = [
  ["LEFT", (l) => !l.active],
  ["LEAVING", (l) => l.leaving],
  ["WAITING", (l) => l.waiting],
  ["NO_PAY", (l) => l.current === null],
  ["PAY_CHANGED", (l) => l.current?.id !== l.baseRecordId],
  ["OTHER_CURRENCY", (l) => l.current?.currency !== l.currency],
  ["LOWER", (l) => l.newTotal !== null && l.newTotal < (l.current?.total ?? 0)],
  ["DESIGNATION_GONE", (l) => l.designationInUse === false]
];

/** Somebody whose pay stays needs nothing, so nothing stops that line. */
export function payLineProblem(line: PayLineFacts): HrPayRowProblem | null {
  if (line.decision === "NO_CHANGE") return null;
  const rules = line.kind === "LOAD" ? LOAD_PROBLEMS : REVIEW_PROBLEMS;
  return rules.find(([, stops]) => stops(line))?.[0] ?? null;
}

export const isPayChange = (d: HrPayDecision) => d === "RAISE" || d === "PROMOTION";

export interface CountedLine {
  decision: HrPayDecision;
  problem: HrPayRowProblem | null;
  pay: HrPay | null;
  currentTotal: number | null;
}

/** Added up from the lines each time, never kept as a counter. */
export function payRoundCounts(lines: readonly CountedLine[], minBasicPercent: number): HrPayRoundView["counts"] {
  const of = (d: HrPayDecision) => lines.filter((l) => l.decision === d).length;
  return {
    ...(Object.fromEntries(hrPayDecisions.map((d) => [d, of(d)])) as Record<HrPayDecision, number>),
    problems: lines.filter((l) => l.problem !== null).length,
    belowBasic: lines.filter((l) => l.pay !== null && !hrPayBasic(l.pay, minBasicPercent).ok).length
  };
}

export function payRoundMoney(lines: readonly CountedLine[], budget: number | null): NonNullable<HrPayRoundView["money"]> {
  const cost = lines.reduce((sum, l) => (l.pay !== null && isPayChange(l.decision) && l.currentTotal !== null ? sum + hrPayTotal(l.pay) - l.currentTotal : sum), 0);
  return { budget, cost, left: budget === null ? null : budget - cost, over: budget !== null && cost > budget };
}

export interface HashedLine {
  id: string;
  userId: string;
  version: number;
  decision: string;
  effectiveFrom: string | null;
  baseRecordId: string | null;
  designationId: string | null;
  pay: HrPay | null;
  note: string;
}
export interface HashedRound {
  id: string;
  version: number;
  effectiveFrom: string;
  currency: string;
  budget: number | null;
  overBudgetNote: string;
}
/** What the approver approves: every line and the frame around them. Of the values, not of the sealed text, so a new key changes nothing. */
export function payRoundHash(round: HashedRound, lines: readonly HashedLine[]): string {
  const sorted = [...lines].sort((a, b) => a.id.localeCompare(b.id));
  const rows = sorted.map((l) => [l.id, l.userId, l.version, l.decision, l.effectiveFrom, l.baseRecordId, l.designationId, l.pay && [l.pay.currency, l.pay.lines.map((p) => [p.label, p.amount, p.basic])], l.note]);
  const frame = [round.id, round.version, round.effectiveFrom, round.currency, round.budget, round.overBudgetNote];
  return createHash("sha256").update(JSON.stringify([frame, rows])).digest("hex");
}
