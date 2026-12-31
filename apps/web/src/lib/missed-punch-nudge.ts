/**
 * WHAT: the pure decision for the in-app "you have not punched in yet" nudge. No email, no server
 * notification — it only reads what GET /attendance/me/today already says plus the local clock.
 *
 * It fires AFTER the person's expected start plus a grace, so it is a late reminder, not the
 * morning prompt (that is lib/punch-in-gate.ts). Both numbers live here, in one place.
 */
import type { MyToday } from "../services/attendance-api";

/** Used only when neither the person's shift nor the workspace configures a start: 10:00. */
export const DEFAULT_EXPECTED_START_MINUTE = 10 * 60;
/** Minutes after the expected start before the nudge appears. */
export const NUDGE_GRACE_MINUTES = 30;

export function nudgeDismissKey(userId: string, localDate: string): string {
  return `attendance.missed-punch-dismissed.${userId}.${localDate}`;
}

export interface NudgeInput {
  today: MyToday | null | undefined;
  /** Minutes since local midnight. */
  nowMinute: number;
  dismissed: boolean;
}

export function expectedStartMinute(today: MyToday): number {
  return today.shift?.startMinute ?? today.expectedStartMinute ?? DEFAULT_EXPECTED_START_MINUTE;
}

export function shouldNudgeMissedPunch({ today, nowMinute, dismissed }: NudgeInput): boolean {
  if (dismissed || !today?.enabled || today.punchInMode === "OFF") return false;
  if (today.record || !today.isWorkingDay) return false;
  // Weekend, holiday and approved leave all arrive as a non-PRESENT/ABSENT/PENDING working flag, but
  // guard on the status too so a future server change cannot nudge someone on leave.
  if (today.status === "WEEKEND" || today.status === "HOLIDAY" || today.status === "LEAVE") return false;
  return nowMinute >= expectedStartMinute(today) + NUDGE_GRACE_MINUTES;
}

/**
 * Whether today is the person's day off: a weekend, a holiday or approved leave, and they did not come in all the same. Nobody is asked
 * for today's time then; the server's own reminder keeps the same rule. By the status only: `isWorkingDay` is false as well for accounts
 * nobody expects a punch from, and those do log time.
 */
export function restsToday(today: MyToday | null | undefined): boolean {
  if (!today?.enabled || today.record) return false;
  return today.status === "WEEKEND" || today.status === "HOLIDAY" || today.status === "LEAVE";
}

export function readNudgeDismissed(userId: string, localDate: string): boolean {
  try {
    return window.localStorage.getItem(nudgeDismissKey(userId, localDate)) === "1";
  } catch {
    return false;
  }
}

export function writeNudgeDismissed(userId: string, localDate: string): void {
  try {
    window.localStorage.setItem(nudgeDismissKey(userId, localDate), "1");
  } catch {
    /* storage unavailable: the nudge returns on reload, which is harmless */
  }
}
