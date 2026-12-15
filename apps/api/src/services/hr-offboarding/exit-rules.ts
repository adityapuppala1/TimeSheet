/**
 * HRMS phase 6: the exit lifecycle's pure rules (spec 3.8; plan 6 D3, D4, D17). No Prisma, no clock: every caller hands in
 * the server zone's today ("YYYY-MM-DD", D17), so the web never reads the browser clock and the tests need no fake time.
 *
 *   - hrExitPolicyLastDay (D3): the notice start + the notice days, or null when there is no notice rule.
 *   - hrExitDayAllowed (D3): a last working day from today to a year ahead (the shared window rule).
 *   - hrExitCutsNotice (D3): a last day before the policy day shortens the notice and needs a NOTICE_WAIVE checker. With
 *     no rule nothing is cut short.
 *   - hrExitTransition (D2, D4, D6, D7): may this action run on an exit in this status? "ok", "repeat" (the action's own
 *     outcome is already there: accepting an ACCEPTED exit, withdrawing a WITHDRAWN one) or "closed" (anything else). The
 *     services answer both refusals with 409 HR_EXIT_DECIDED; the split is for the views and the tests.
 *   - hrExitDaysToLastDay (D17): whole days from today to the last day; negative once it has passed; null without one.
 *   - parseHrExitInterviewBody (D6): the interview body, the five answers plus an optional rehireEligible (route and service).
 */
import { hrExitInterviewSchema, hrExitLastDayInWindow, type HrExitInterviewAnswers, type HrExitStatus } from "@timesheet/shared";
import { z } from "zod";

const DAY_MS = 86_400_000;
const DAY_SHAPE = /^\d{4}-\d{2}-\d{2}$/;

/** A YYYY-MM-DD key at UTC midnight, in ms (calendar arithmetic only: no zone can shift it). */
function dayMs(day: string): number {
  const [y, m, d] = day.split("-").map(Number);
  return Date.UTC(y, m - 1, d);
}

/** D3: `noticeStart` + `noticeDays` (YYYY-MM-DD), or null with no rule (or a malformed start). */
export function hrExitPolicyLastDay(noticeStart: string, noticeDays: number | null): string | null {
  if (noticeDays === null || !Number.isInteger(noticeDays) || noticeDays < 0 || !DAY_SHAPE.test(noticeStart)) return null;
  return new Date(dayMs(noticeStart) + noticeDays * DAY_MS).toISOString().slice(0, 10);
}

/** D3: from `today` to `today` + 365, both included. */
export function hrExitDayAllowed(day: string, today: string): boolean {
  return hrExitLastDayInWindow(day, today);
}

/** D3: true when `lastDay` is before the policy day (a notice waiver is needed). No rule: never. */
export function hrExitCutsNotice(lastDay: string, policyLastDay: string | null): boolean {
  return policyLastDay !== null && lastDay < policyLastDay;
}

/** The exit actions the lifecycle judges by status. */
export type HrExitAction = "manager_accept" | "accept" | "withdraw" | "rescind" | "interview" | "fnf_handoff";
export type HrExitTransitionResult = "ok" | "closed" | "repeat";

/** Per action: the statuses it runs in, and the status that already is its outcome. */
const TRANSITIONS: Record<HrExitAction, { from: readonly HrExitStatus[]; repeat: HrExitStatus | null }> = {
  // D4: the manager, then HR, accept a SUBMITTED resignation.
  manager_accept: { from: ["SUBMITTED"], repeat: "ACCEPTED" },
  accept: { from: ["SUBMITTED"], repeat: "ACCEPTED" },
  // D4: the person or HR withdraw while SUBMITTED; a rescind undoes an ACCEPTED exit (also WITHDRAWN).
  withdraw: { from: ["SUBMITTED"], repeat: "WITHDRAWN" },
  rescind: { from: ["ACCEPTED"], repeat: "WITHDRAWN" },
  // D6: the interview can be recorded or replaced while the exit is not WITHDRAWN.
  interview: { from: ["SUBMITTED", "ACCEPTED", "COMPLETED"], repeat: null },
  // D7: F&F inputs are handed off once the exit is accepted (the leaver is often gone by then).
  fnf_handoff: { from: ["ACCEPTED", "COMPLETED"], repeat: null }
};

/** D2/D4/D6/D7: "ok" when `action` may run on an exit in `status`; "repeat" when its outcome is already there; else "closed". */
export function hrExitTransition(status: HrExitStatus, action: HrExitAction): HrExitTransitionResult {
  const rule = TRANSITIONS[action];
  if (rule.from.includes(status)) return "ok";
  return rule.repeat === status ? "repeat" : "closed";
}

/** D17: whole days from `today` to `lastDay` (negative once passed); null without a last day. */
export function hrExitDaysToLastDay(lastDay: string | null, today: string): number | null {
  if (lastDay === null || !DAY_SHAPE.test(lastDay) || !DAY_SHAPE.test(today)) return null;
  return Math.round((dayMs(lastDay) - dayMs(today)) / DAY_MS);
}

/** D6: rehireEligible may ride with the interview: given (true, false or null) it is written, absent it is kept. It is never
 *  sealed with the answers. */
const interviewRehireSchema = z.boolean("Choose yes or no.").nullable();

/** The interview body: the five answers (the strict shared schema) plus an optional rehireEligible. Any ZodError is the
 *  route's 422 HR_EXIT_INVALID. */
export function parseHrExitInterviewBody(body: unknown): { answers: HrExitInterviewAnswers; rehireEligible: boolean | null | undefined } {
  if (body === null || typeof body !== "object" || Array.isArray(body) || !("rehireEligible" in body)) {
    return { answers: hrExitInterviewSchema.parse(body), rehireEligible: undefined };
  }
  const { rehireEligible, ...rest } = body as Record<string, unknown>;
  return { answers: hrExitInterviewSchema.parse(rest), rehireEligible: interviewRehireSchema.parse(rehireEligible) };
}
