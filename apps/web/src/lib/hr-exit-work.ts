/** Words and tones of the phase 8 exit screens (pure). Dates are formatted only; the server decides every state. */
import {
  HR_EXIT_FNF_STATUS_LABELS,
  HR_SETTLEMENT_DAY_KIND_LABELS,
  HR_SETTLEMENT_STATE_LABELS,
  type HrClearanceAreaView,
  type HrClearanceItem,
  type HrClearanceState,
  type HrExitSettlement,
  type HrSettlementState
} from "@timesheet/shared";
import { serverMessage } from "./payroll";

type Tone = "muted" | "info" | "warning" | "success" | "destructive";

/** A plain day as it is; a moment in time (signed, approved, asked) as the day it was for the reader, not the day in UTC. */
const dayOf = (value: string) => (value.length > 10 ? new Date(value).toLocaleDateString("en-CA") : value);
const format = (day: string, options: Intl.DateTimeFormatOptions) => new Date(`${dayOf(day)}T12:00:00Z`).toLocaleDateString("en-GB", { timeZone: "UTC", ...options }).replace(",", "");
/** "23 Dec". */
export const shortDay = (day: string) => format(day, { day: "numeric", month: "short" });
/** "Wed 23 December". */
export const dueDay = (day: string) => format(day, { weekday: "short", day: "numeric", month: "long" });
/** "Monday 21 December 2026". */
export const longDay = (day: string) => format(day, { weekday: "long", day: "numeric", month: "long", year: "numeric" });
/** "Mon 21 Dec". */
export const weekShortDay = (day: string) => format(day, { weekday: "short", day: "numeric", month: "short" });
/** Whole days from one server day to another. No clock. */
export const daysBetween = (from: string, to: string) => Math.round((Date.parse(`${to.slice(0, 10)}T00:00:00Z`) - Date.parse(`${from.slice(0, 10)}T00:00:00Z`)) / 86_400_000);
/** "Monday 21 December". */
export const weekDay = (day: string) => format(day, { weekday: "long", day: "numeric", month: "long" });
/** "today", "Tomorrow", "3 days left" or "passed": the last working day, by the workspace's own day. */
export function daysLeftText(today: string, day: string): string {
  const days = daysBetween(today, day);
  if (days < 0) return "passed";
  if (days === 0) return "today";
  return days === 1 ? "Tomorrow" : `${days} days left`;
}
/** "22 December". */
export const monthDay = (day: string) => format(day, { day: "numeric", month: "long" });

/** "EC-0017 · Senior engineer · Engineering · Manager: Meera Joshi". What the server left out is left out here. */
export const leaverLine = (l: { employeeCode?: string | null; designation?: string; department?: string; managerName?: string | null }) =>
  [l.employeeCode, l.designation, l.department, l.managerName && `Manager: ${l.managerName}`].filter(Boolean).join(" · ");

export const exitMessage = (error: unknown, fallback = "That did not go through. Try again.") => serverMessage(error, fallback);

export const CLEARANCE_TONES: Record<HrClearanceState, Tone> = { OPEN: "warning", CLEARED: "success", WITH_NOTE: "info" };
export const SETTLEMENT_TONES: Record<HrSettlementState, Tone> = { NOT_SET: "muted", WAITING: "muted", DUE_SOON: "warning", DUE_TODAY: "warning", OVERDUE: "destructive", PAID_ON_TIME: "success", PAID_LATE: "warning", PAID: "success" };

export function settlementHeading(s: HrExitSettlement): string {
  if (s.paidOn) return HR_SETTLEMENT_STATE_LABELS[s.state];
  return s.dueOn ? `Due ${dueDay(s.dueOn)}` : HR_SETTLEMENT_STATE_LABELS.NOT_SET;
}

/** "Tomorrow." or "In 3 days.", by the workspace's own day. */
function dueIn(dueOn: string | null, today: string | undefined): string {
  if (!dueOn || !today) return "";
  const days = daysBetween(today, dueOn);
  if (days < 1) return "";
  return days === 1 ? " Tomorrow." : ` In ${days} days.`;
}

export function settlementRule(s: HrExitSettlement, today?: string): string {
  if (s.days === null || s.dayKind === null) return "This exit was accepted before due dates were kept.";
  const kind = HR_SETTLEMENT_DAY_KIND_LABELS[s.dayKind];
  const rule = `${s.days} ${s.days === 1 ? kind.replace("days", "day") : kind} after the last working day.`;
  if (s.state === "DUE_TODAY") return `${rule} Today.`;
  if (s.state === "OVERDUE") return `${rule} The day has passed.`;
  return s.paidOn ? rule : `${rule}${dueIn(s.dueOn, today)}`;
}

export const figuresText = (s: HrExitSettlement) => (s.status === "SIGNED_OFF" ? "Signed off" : HR_EXIT_FNF_STATUS_LABELS[s.status]);

/** "Manager, IT and Admin": commas, and the word only before the last name. */
export function nameList(names: readonly string[], word: "and" | "or"): string {
  if (names.length < 2) return names.join("");
  return `${names.slice(0, -1).join(", ")} ${word} ${names[names.length - 1]}`;
}

/** "Suresh Nair or Kavya Reddy"; nobody named: HR does it. */
export const ownerNames = (area: HrClearanceAreaView): string => nameList(area.owners.map((o) => o.name), "or") || "HR";

export function signerLine(area: HrClearanceAreaView): string {
  if (area.state !== "OPEN" && area.clearedBy) {
    const on = area.clearedAt ? ` on ${shortDay(area.clearedAt)}` : "";
    return `Signed by ${area.clearedBy.name}${on}`;
  }
  if (area.area === "MANAGER" && area.owners.length > 0) return ownerNames(area);
  return `Signed by ${ownerNames(area)}`;
}

export const itemText = (item: HrClearanceItem) => [item.label, item.detail].filter(Boolean).join(" · ");
export const ITEM_LINK_LABELS: Record<HrClearanceItem["kind"], string> = { HANDOVER: "Handover list", ASSETS: "Assets", EXPENSES: "Expenses", TASK: "Exit task" };

/** A note is needed with something open, and when HR signs for people the area has of its own. */
export function needsClearNote(area: HrClearanceAreaView, me: string | undefined): boolean {
  if (area.items.length > 0) return true;
  return area.owners.length > 0 && !area.owners.some((o) => o.id === me);
}

export const isMyArea = (area: HrClearanceAreaView, me: string | undefined) => area.can.clear || area.can.reopen || area.owners.some((o) => o.id === me);
