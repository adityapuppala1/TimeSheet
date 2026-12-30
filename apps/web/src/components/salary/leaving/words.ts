/** Words of the screens about leaving, the statutory bonus and the year. No sum of pay is worked out here. */
import { HR_SALARY_LEAVING_LABELS, type HrSalaryBonusDecisions, type HrSalaryBonusState, type HrSalaryOwnSettlement, type HrSalarySettlementDecisions, type HrSalarySettlementPayment, type HrSalarySettlementView } from "@timesheet/shared";
import { dayName, hasAmount, inr, monthName, RECOVERY_LABELS, stateName, thisMonth, today } from "../../../lib/hr-salary";

export const settlementPath = (id: string) => `/app/people/salary/settlements/${encodeURIComponent(id)}`;
export const bonusPath = (id: string) => `/app/people/salary/bonus/${encodeURIComponent(id)}`;
export const yearPath = (userId: string, year: string) => `/app/people/salary/year/${encodeURIComponent(userId)}?year=${encodeURIComponent(year)}`;

/** An accounting year, from its first month. */
export function accountingYear(firstMonth: string): string {
  const [year, month] = firstMonth.split("-").map(Number);
  const last = new Date(Date.UTC(year, month + 10, 1)).toISOString().slice(0, 7);
  return `${monthName(firstMonth)} to ${monthName(last)}`;
}
/** The tax year runs from April: the one that holds today, and the ones before it. */
export function taxYears(now = new Date(), many = 4): string[] {
  const [year, month] = thisMonth(now).split("-").map(Number);
  const start = month >= 4 ? year : year - 1;
  return Array.from({ length: many }, (_, i) => `${start - i}-04`);
}

/** The server keeps who is treated differently by account; `named` in its answer says who that is. */
export type Names = ReadonlyMap<string, string>;
export const nameOf = (names: Names, userId: string) => names.get(userId) ?? "Somebody whose name is not loaded here";
/** What is different for one person. */
function treatedText(p: HrSalaryBonusDecisions["people"][number]): string {
  if (p.leftOut) return "Gets no bonus";
  return [p.days && `Days worked: ${p.days.worked} (in attendance: ${p.days.recorded})`, p.minimumWage !== null && `Minimum wage ${inr(p.minimumWage)}`].filter(Boolean).join("; ");
}
export function bonusDecisionRows(d: HrSalaryBonusDecisions, names: Names) {
  return [
    { name: "Percent", note: d.percentNote, value: d.percent === null ? "The least the rule asks for" : `${d.percent}%` },
    { name: "Minimum wages for a month", note: d.minimumWagesNote, value: d.minimumWages.length === 0 ? "None entered" : d.minimumWages.map((w) => `${stateName(w.state)}: ${inr(w.amount)}`).join("; ") },
    { name: "Bonus paid during the year", note: d.paidDuringYear.note, value: d.paidDuringYear.takeOff ? "Taken off" : "Not taken off" },
    { name: "Salary run that pays it", value: monthName(d.payMonth) },
    ...(d.everybody ? [{ name: "Days from when attendance was switched off", note: d.everybody.note, value: "Count as worked, for everybody" }] : []),
    ...d.people.map((p) => ({ name: nameOf(names, p.userId), note: p.note, value: treatedText(p) }))
  ];
}

export const BONUS_TONE: Record<HrSalaryBonusState, "muted" | "info" | "warning" | "success"> = { NEW: "muted", READY: "info", SENT: "warning", APPROVED: "success", DISCARDED: "muted" };

/** What is true about one of the two payments, in words. A day that has passed is said, never coloured away. */
export function paymentStatus(p: HrSalarySettlementPayment, now = today()): string {
  if (p.paidOn) return `Paid on ${dayName(p.paidOn)}, reference ${p.reference}`;
  if (p.amount === null) return "Not worked out yet";
  if (!hasAmount(p.amount)) return "Nothing to pay";
  return p.dueOn !== null && p.dueOn < now ? "Not recorded as paid. The last day has passed." : "Not recorded as paid";
}

/** One of the reader's own two payments. */
export function ownPaymentStatus(p: HrSalaryOwnSettlement["payments"][number], now = today()): string {
  if (p.paidOn) return `Paid on ${dayName(p.paidOn)}.`;
  if (!hasAmount(p.amount)) return "Nothing to pay.";
  if (p.dueOn === null) return "Not recorded as paid.";
  const by = `To be paid by ${dayName(p.dueOn)}.`;
  return p.dueOn < now ? `${by} Not recorded as paid, and that day has passed.` : by;
}
/** `leaveDays` of an earlier settlement; null: not kept any more. */
export function earlierLeave(leaveDays: number | null): string {
  if (leaveDays === null) return "How much unused leave it paid is not kept any more.";
  return `Unused leave paid: ${leaveDays} ${leaveDays === 1 ? "day" : "days"}.`;
}
/** Then the records suggest no days, and a person has to enter them. */
export const paidLeaveBefore = (view: Pick<HrSalarySettlementView, "earlier" | "suggested">): boolean => view.suggested.leaveDays === null && (view.earlier ?? []).some((e) => e.leaveDays !== 0);

/**
 * What earlier settlements here say was free of tax: the most of each, because the decisions can't say less than any of them. null: none
 * says. `unknown`: one of them doesn't know it any more.
 */
export function taxFreeBefore(earlier: HrSalarySettlementView["earlier"] = []): { gratuity: string | null; leave: string | null; unknown: boolean } {
  const most = (of: "gratuity" | "leave") => earlier.flatMap((e) => (e.taxFreeUsed ? [e.taxFreeUsed[of]] : [])).sort((a, b) => Number(b) - Number(a))[0] ?? null;
  return { gratuity: most("gratuity"), leave: most("leave"), unknown: earlier.some((e) => e.taxFreeUsed === null) };
}

const days = (halfDays: number) => `${halfDays / 2} ${halfDays === 2 ? "day" : "days"}`;
/** What people decided, each with what they wrote. */
export function decisionRows(d: HrSalarySettlementDecisions): Array<{ name: string; note: string; value: string }> {
  const held = d.gratuityHeldBack;
  const heldText = { NONE: "None", ALL: "All of it", PART: inr(held.amount) }[held.kind];
  const notice = { NONE: "Neither paid nor taken", PAY: `The company pays ${d.notice.days} days`, TAKE: `${d.notice.days} days not served, taken from the pay (${RECOVERY_LABELS[d.notice.ground ?? ""] ?? ""})` }[d.notice.kind];
  return [
    { name: "Why they leave", value: `${HR_SALARY_LEAVING_LABELS[d.service.reason]}${d.service.fixedTerm ? ", on a fixed term" : ""}`, note: d.service.note },
    { name: "Breaks in service", value: d.service.noBreaks ? "Checked by a person" : "Not checked", note: d.service.pieceRatedOrSeasonal ? "Paid by the piece or hour, or only for a season" : "" },
    { name: "Gratuity held back", value: heldText, note: held.note },
    { name: "Notice", value: notice, note: d.notice.note },
    { name: "Unused leave to pay", value: days(d.leave.halfDays), note: d.leave.note },
    { name: "Average salary for the tax-free part", value: inr(d.taxFree.averageSalary), note: "" },
    { name: "Tax-free gratuity used before", value: inr(d.taxFree.gratuityUsedBefore), note: "" },
    { name: "Tax-free leave pay used before", value: inr(d.taxFree.leaveUsedBefore), note: d.taxFree.note }
  ];
}

/** The difference between tax taken and tax due, in words. null: it can't be worked out, which is never the same as none. */
export function differenceText(difference: string | null): string {
  if (difference === null) return "Not known";
  if (!hasAmount(difference)) return "No difference";
  return difference.startsWith("-") ? `${inr(difference.slice(1))} less was taken than is due` : `${inr(difference)} more was taken than is due`;
}
