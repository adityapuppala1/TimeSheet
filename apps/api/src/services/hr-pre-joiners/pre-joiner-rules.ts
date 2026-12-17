/**
 * HRMS phase 4b: the pre-joiner's pure rules (spec 3.6, G5, C6; plan 4b D1, D2, D3, D5, D8, D10, D16).
 *
 * No Prisma, no clock, no I/O: every function takes the facts it needs (dates as "YYYY-MM-DD" day keys,
 * "today" from the caller's hrChecklistToday(), the server zone's day, D16) and answers. The pre-joiner
 * services (create, edit, accept, withdraw, the views; conversion in Task 6) and the checklist engine's
 * second subject (Task 4) decide through these, so each rule has one definition and is tested without a
 * database.
 *
 * Day arithmetic is whole UTC days on the calendar date (the shared hrDaysUntil): a day key never carries
 * a time or a zone, so a window never shifts with the server's offset or a DST change.
 */
import {
  HR_PRE_JOINER_CONVERT_WINDOW_DAYS,
  HR_PRE_JOINER_PLANNED_FUTURE_DAYS,
  HR_PRE_JOINER_PLANNED_PAST_DAYS,
  HR_PRE_JOINER_RETENTION_DAYS,
  hrDaysUntil,
  type HrPreJoinerJoinState,
  type HrPreJoinerStatus as SharedHrPreJoinerStatus,
  type HrSeatHeadroomView
} from "@timesheet/shared";
import { todayKeyFor } from "../attendance-day-status.js";

const DAY_MS = 86_400_000;

/** A pre-joiner action the transition table answers for (D3; "start" and "upload" are Tasks 4 and 5). */
export type HrPreJoinerAction = "edit" | "accept" | "withdraw" | "convert" | "start" | "upload";
/** "ok" = allowed; "repeat" = already there (a success that writes and audits nothing, 4a D7); "closed" = JOINED or
 *  WITHDRAWN (409 HR_PRE_JOINER_CLOSED); "changed" = any other refusal (409 HR_PRE_JOINER_CHANGED). */
export type HrPreJoinerTransitionResult = "ok" | "repeat" | "closed" | "changed";

/** D16: upcoming | today | past, and whole days from today to plannedJoinDate (negative when past). */
export function hrPreJoinerJoinState(plannedJoinDate: string, today: string): { joinState: HrPreJoinerJoinState; daysToJoin: number } {
  const daysToJoin = hrDaysUntil(plannedJoinDate, today);
  if (daysToJoin === 0) return { joinState: "today", daysToJoin };
  return { joinState: daysToJoin > 0 ? "upcoming" : "past", daysToJoin };
}

/** D1: plannedJoinDate within [today - 30, today + 365], both ends included. */
export function hrPreJoinerPlannedDateAllowed(plannedJoinDate: string, today: string): boolean {
  const days = hrDaysUntil(plannedJoinDate, today);
  return days >= -HR_PRE_JOINER_PLANNED_PAST_DAYS && days <= HR_PRE_JOINER_PLANNED_FUTURE_DAYS;
}

/** D8: joinDate within [today - 30, today + 30], both ends included. */
export function hrPreJoinerConvertDateAllowed(joinDate: string, today: string): boolean {
  return Math.abs(hrDaysUntil(joinDate, today)) <= HR_PRE_JOINER_CONVERT_WINDOW_DAYS;
}

/** D2: withdrawnAt's server-zone day + 180, or null when not WITHDRAWN (or no withdrawal time is stored). */
export function hrPreJoinerRetainUntil(status: SharedHrPreJoinerStatus, withdrawnAt: Date | null, serverTimezone: string): string | null {
  if (status !== "WITHDRAWN" || withdrawnAt === null) return null;
  const withdrawnOn = todayKeyFor(withdrawnAt, null, serverTimezone);
  return new Date(Date.parse(`${withdrawnOn}T00:00:00Z`) + HR_PRE_JOINER_RETENTION_DAYS * DAY_MS).toISOString().slice(0, 10);
}

/** D3 + D9: what each status allows. JOINED and WITHDRAWN are terminal: every action there is "closed" except the one repeat
 *  (withdrawing a WITHDRAWN one; the caller compares the reason). Converting is only from ACCEPTED: from OFFERED it is "changed"
 *  (conversion answers its own 409 HR_PRE_JOINER_NOT_ACCEPTED before its transaction, D8). */
const TRANSITIONS: Record<SharedHrPreJoinerStatus, Record<HrPreJoinerAction, HrPreJoinerTransitionResult>> = {
  OFFERED: { edit: "ok", accept: "ok", withdraw: "ok", convert: "changed", start: "ok", upload: "ok" },
  ACCEPTED: { edit: "ok", accept: "repeat", withdraw: "ok", convert: "ok", start: "ok", upload: "ok" },
  JOINED: { edit: "closed", accept: "closed", withdraw: "closed", convert: "closed", start: "closed", upload: "closed" },
  WITHDRAWN: { edit: "closed", accept: "closed", withdraw: "repeat", convert: "closed", start: "closed", upload: "closed" }
};

/** D3: the transition table. "repeat" = already there (success, no audit); "closed" = JOINED/WITHDRAWN; "changed" = any other refusal. */
export function hrPreJoinerTransition(from: SharedHrPreJoinerStatus, action: HrPreJoinerAction): HrPreJoinerTransitionResult {
  return TRANSITIONS[from][action];
}

/** D5: advisory, never a reservation. free = max(0, limit - used). */
export function hrSeatHeadroomView(headroom: { limit: number; used: number }, acceptedWaiting: number): HrSeatHeadroomView {
  return { limit: headroom.limit, used: headroom.used, free: Math.max(0, headroom.limit - headroom.used), acceptedWaiting };
}

/** D10: whether a pre-joiner counts as an active checklist subject (OFFERED or ACCEPTED). */
export function isHrPreJoinerActive(status: SharedHrPreJoinerStatus): boolean {
  return status === "OFFERED" || status === "ACCEPTED";
}
