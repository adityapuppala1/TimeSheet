/**
 * Late marks (7.x): the words the screens use for a person's month and their proposals. Pure, so the
 * wording is tested once (tests/unit/late-marks.test.ts) and the components stay thin.
 *
 * The server decides everything (api attendance-late-mark.service.ts); these only describe it. The
 * day wording mirrors the server's dayWord / deductionText so a toast, a card and an email agree.
 */
import type { LateMarkRow, LateMarkStatus } from "../services/attendance-api";

/** The server's bounds for a waive / reverse reason (REVOKE_REASON_MIN / MAX). */
export const LATE_MARK_REASON = { min: 5, max: 500 } as const;

/** "0.5 day", "1 day", "1.5 days". */
export function dayWord(n: number): string {
  const v = Math.round(n * 100) / 100;
  return `${v} ${v === 0.5 || v === 1 ? "day" : "days"}`;
}

/** "0.5 day of Casual leave and 0.5 unpaid day" / "1 unpaid day" / "nothing". */
export function deductionText(deducted: number, unpaid: number, typeName: string | null): string {
  const parts: string[] = [];
  if (deducted > 0) parts.push(`${dayWord(deducted)} of ${typeName ?? "leave"}`);
  if (unpaid > 0) parts.push(dayWord(unpaid).replace(/ (days?)$/, " unpaid $1"));
  return parts.length ? parts.join(" and ") : "nothing";
}

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const SHORT = MONTHS.map((m) => m.slice(0, 3));

/** "2026-12" -> "December 2026". */
export function monthLabel(month: string): string {
  const [y, m] = month.split("-").map(Number);
  return MONTHS[m - 1] ? `${MONTHS[m - 1]} ${y}` : month;
}

/** ["2026-12-01", "2026-12-04"] -> "Dec 1, Dec 4". Calendar days, never instants. */
export function lateDatesText(dates: readonly string[]): string {
  return [...dates]
    .sort((x, y) => x.localeCompare(y))
    .map((d) => {
      const [, m, day] = d.split("-").map(Number);
      return SHORT[m - 1] ? `${SHORT[m - 1]} ${day}` : d;
    })
    .join(", ");
}

/**
 * "Late this month: 2 of 3". With repeat on, past a crossing the count runs on to the next one
 * ("4 of 6"); with repeat off, once the one proposal is made it says so.
 */
export function lateProgressText(lateCount: number, threshold: number, repeat: boolean): string {
  const n = Math.max(0, lateCount);
  if (n < threshold) return `Late this month: ${n} of ${threshold}`;
  if (!repeat) return `Late this month: ${n} (the limit of ${threshold} is reached)`;
  const next = (Math.floor(n / threshold) + 1) * threshold;
  return `Late this month: ${n} of ${next}`;
}

/** One late away from a proposal? (the server's nearThreshold, for the gentle warning tone). */
export function oneLateAway(lateCount: number, threshold: number, repeat: boolean): boolean {
  if (lateCount <= 0 || threshold < 2) return false;
  if (!repeat && lateCount >= threshold) return false;
  return lateCount % threshold === threshold - 1;
}

const STATUS_TEXT: Record<LateMarkStatus, string> = {
  PROPOSED: "Waiting for review",
  CONFIRMED: "Deducted",
  WAIVED: "Waived",
  VOID: "No longer applies",
  REVERSED: "Reversed"
};

/** The status in words; a confirmed one whose late days changed says it is being looked at again. */
export function lateMarkStatusText(m: Pick<LateMarkRow, "status" | "needsReview">): string {
  if (m.status === "CONFIRMED" && m.needsReview) return "Deducted, under review";
  return STATUS_TEXT[m.status];
}

/** The badge tone for a status. */
export function lateMarkTone(m: Pick<LateMarkRow, "status" | "needsReview">): "warning" | "destructive" | "secondary" | "success" {
  if (m.status === "PROPOSED" || (m.status === "CONFIRMED" && m.needsReview)) return "warning";
  if (m.status === "CONFIRMED") return "destructive";
  if (m.status === "WAIVED" || m.status === "REVERSED") return "success";
  return "secondary";
}

/** What the proposal means for the balance, in words. */
export function lateMarkOutcomeText(m: Pick<LateMarkRow, "status" | "proposedDays" | "deductedDays" | "unpaidDays" | "leaveType">): string {
  const type = m.leaveType?.name ?? null;
  if (m.status === "CONFIRMED") return `Deducted: ${deductionText(m.deductedDays, m.unpaidDays, type)}`;
  if (m.status === "REVERSED") return `Was ${deductionText(m.deductedDays, m.unpaidDays, type)}; given back`;
  if (m.status === "WAIVED") return `${dayWord(m.proposedDays)} waived, nothing deducted`;
  if (m.status === "VOID") return "The late days behind it changed; nothing deducted";
  const from = type ? "of " + type + " (as far as the balance covers it)" : "unpaid";
  return `Proposed: ${dayWord(m.proposedDays)} ${from}`;
}

/** The decisions that need a reason. "keep" = Keep as is on a confirmed deduction flagged for review. */
export type LateMarkReasonAction = "waive" | "reverse" | "keep";

/** Only a confirmed deduction flagged for review can be kept as is (the server checks again). Pure. */
export function canKeepAsIs(m: Pick<LateMarkRow, "status" | "needsReview">): boolean {
  return m.status === "CONFIRMED" && m.needsReview;
}

/** The reason box's label. A keep is recorded and audited but changes nothing for the person, so
 *  they are not told. Pure. */
export function lateMarkReasonLabel(action: LateMarkReasonAction): string {
  if (action === "keep") return "Why keep it as is (required, recorded in the audit log)";
  return action === "waive" ? "Why waive it (required, the person is told)" : "Why reverse it (required, the person is told)";
}

/** Why a waive / reverse / keep reason cannot be sent yet, or null when it can (the server checks again). */
export function lateMarkReasonProblem(reason: string, action: LateMarkReasonAction = "waive"): string | null {
  const n = reason.trim().length;
  if (n < LATE_MARK_REASON.min) return `Give a reason of at least ${LATE_MARK_REASON.min} characters; ${action === "keep" ? "it is recorded" : "the person is told"}.`;
  if (n > LATE_MARK_REASON.max) return `Keep the reason under ${LATE_MARK_REASON.max} characters.`;
  return null;
}

/** The Breakdown line: "3 late-mark proposals for 2 people". Shown only at or above minGroupSize. */
export function lateMarksLine(m: { byUser: Readonly<Record<string, number>>; total: number }): string {
  const people = Object.values(m.byUser).filter((n) => n > 0).length;
  const who = people === 1 ? "1 person" : String(people) + " people";
  return `${m.total} late-mark ${m.total === 1 ? "proposal" : "proposals"} for ${who}`;
}

/** "Needs attention" badge text for one person ("2 late marks" / "1 late mark"), or null for none. */
export function openLateMarksText(count: number | undefined): string | null {
  if (!count || count <= 0) return null;
  return `${count} late ${count === 1 ? "mark" : "marks"}`;
}
