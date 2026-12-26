/**
 * HRMS phase 6: the rules the five exit maker-checker handlers share (plan 6 D3, D7, D15, D16). Task 3. Used by
 * exit-handlers.ts (EXIT_INITIATE, NOTICE_WAIVE, LWD_CHANGE, FNF_SIGNOFF) and hr-probation/probation-terminate.handler.ts
 * (PROBATION_TERMINATE). Its own module so the terminate handler can use them without importing exit-handlers.ts, which
 * imports the terminate handler for its registration (no cycle).
 *
 *   - THE DAY RULE (D3, D17): a last working day lies from the server zone's today to today + 365 (exit-access.ts's
 *     assertHrExitLastDay: 422 HR_EXIT_DAY_INVALID with the shared fixed text). Checked in readBefore, so at create AND again at approval (a day that passed while the
 *     request waited is refused, never applied: C11 would deactivate the next night).
 *   - ONE EXIT (D2, D7): an open exit (SUBMITTED or ACCEPTED) refuses a new one with 409 HR_EXIT_OPEN, and a PENDING,
 *     unexpired request of ANOTHER exit-creating kind refuses with 409 HR_EXIT_REQUEST_PENDING. "Another": at approval the
 *     request being decided is itself still PENDING; the same kind twice is the engine's pendingKey (HR_REQUEST_PENDING).
 *   - THE VALUES the engine seals and masks (D7). Every handler's field is "exit". A value is a fixed shape, so one mask
 *     reads them all, and never as an ISO date or anything the mask contains whole (the engine's checkedMask):
 *       "none"                -> "No exit"
 *       "<TYPE>|<YYYY-MM-DD>" -> "<Type label>, last day 14 Feb 2027"
 *       "notice:<YYYY-MM-DD>" -> "Notice ends 14 Feb 2027"
 *       "last:<YYYY-MM-DD>"   -> "Last day 14 Feb 2027"
 *       "HANDED_OFF" / "SIGNED_OFF" -> "Handed off" / "Signed off"
 *     anything else "XXXX".
 *   - THE AUDIT (D15): ids, codes, booleans and days only, written against the HrExit entity with `subjectUserId` in the
 *     metadata (the plan 5 `ownProbationRows` shape, so the Audit log can drop a person's own exit rows: Task 6).
 *   - AFTER AN ACCEPTANCE (D9, D16): the exit checklist starts, then the notices go, both after the commit and never throwing.
 *
 * Locks: everything here reads through the caller's transaction client, under the engine's User lock, PLAINLY (the apply
 * locks the HrExit row itself, D14). The settings and profile rows are read, never locked.
 */
import type { HrChangeKind, Prisma } from "@prisma/client";
import { z } from "zod";
import { HR_EXIT_DAY_MESSAGE, HR_EXIT_TYPE_LABELS, hrExitTypes, type HrExitType } from "@timesheet/shared";
import { serverTimezone } from "../../config/env.js";
import { prisma } from "../../config/prisma.js";
import { AppError } from "../../middleware/error.js";
import { todayKeyFor } from "../attendance-day-status.js";
import { auditTx } from "../audit.service.js";
import { sameUserId } from "../hr-change/eligibility.js";
import { HR_EXIT_CREATING_KINDS, HR_EXIT_ENTITY, assertHrExitLastDay, hrExitNoticeDays } from "./exit-access.js";
import { ensureExitClearance } from "../hr-exit-work/clearance.js";
import { ensureExitChecklist } from "./exit-checklist.js";
import { noticeHrExit } from "./exit-notices.js";
import { hrExitOpen } from "./exit-writes.js";
import { ACTIVE_EMPLOYEE_WHERE } from "../people-visibility.service.js";

/** Every exit handler's field (D7): one pending request per kind and person. */
export const HR_EXIT_FIELD = "exit";
/** The statuses of an open exit (D2). */
export const HR_EXIT_OPEN_STATUSES = ["SUBMITTED", "ACCEPTED"] as const;
const HRMS_SETTINGS_ID = "global";
const ID_MAX = 191;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;
const DAY_KEY = /^(\d{4})-(\d{2})-(\d{2})$/;

/** D17: the server zone's today. */
export const hrExitToday = (now: Date = new Date()): string => todayKeyFor(now, null, serverTimezone);

export const hrExitRequestPending = (): AppError =>
  new AppError(409, "Another exit request for this person is waiting for approval.", { code: "HR_EXIT_REQUEST_PENDING" });
/** D4: nobody acts on their own exit except to resign or withdraw their own resignation. */
export const hrExitSelf = (): AppError => new AppError(403, "Someone else must handle your own exit.", { code: "HR_EXIT_SELF" });
/** D4 before the engine (whose own maker rule would say 403 HR_NOT_MAKER): a request about the caller themselves. */
export function assertNotOwnExit(actor: { id: string }, subjectUserId: string): void {
  if (sameUserId(actor.id, subjectUserId)) throw hrExitSelf();
}
const personNotFound = (): AppError => new AppError(404, "Person not found", { code: "HR_PERSON_NOT_FOUND" });

/** A real calendar day "YYYY-MM-DD" (UTC), or null. */
function realDay(value: string): { y: number; m: number; d: number } | null {
  const match = DAY_KEY.exec(value);
  if (!match) return null;
  const [y, m, d] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const date = new Date(Date.UTC(y, m - 1, d));
  if (date.getUTCFullYear() !== y || date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d) return null;
  return { y, m, d };
}

/** The stored payloads' day: a real calendar day. The window is the readBefore's (it needs the server's today). */
export const hrExitPayloadDay = z.string().refine((v) => realDay(v) !== null, HR_EXIT_DAY_MESSAGE);
/** The stored payloads' exit id: 1-191 characters (VARCHAR(191)). */
export const hrExitPayloadId = z.string().min(1).max(ID_MAX);

/** "14 Feb 2027" for "2027-02-14" (UTC); null for anything else. */
export function hrExitDayLabel(value: string): string | null {
  const day = typeof value === "string" ? realDay(value) : null;
  return day ? `${day.d} ${MONTHS[day.m - 1]} ${day.y}` : null;
}

/** The sealed values (see the header). */
export const hrExitValue = {
  none: "none",
  created: (type: HrExitType, day: string) => `${type}|${day}`,
  notice: (day: string) => `notice:${day}`,
  last: (day: string) => `last:${day}`
} as const;

const PREFIXED: readonly (readonly [string, string])[] = [
  ["notice:", "Notice ends"],
  ["last:", "Last day"]
];
const FNF_MASKS: Readonly<Record<string, string>> = { HANDED_OFF: "Handed off", SIGNED_OFF: "Signed off" };

function createdMask(value: string): string | null {
  const bar = value.indexOf("|");
  if (bar < 0) return null;
  const type = value.slice(0, bar);
  const label = hrExitDayLabel(value.slice(bar + 1));
  if (!label || !(hrExitTypes as readonly string[]).includes(type)) return null;
  return `${HR_EXIT_TYPE_LABELS[type as HrExitType]}, last day ${label}`;
}

/** D7: the one mask for every exit handler's values; "XXXX" for anything unexpected. */
export function hrExitMask(value: string): string {
  if (typeof value !== "string") return "XXXX";
  if (value === hrExitValue.none) return "No exit";
  if (Object.hasOwn(FNF_MASKS, value)) return FNF_MASKS[value];
  for (const [prefix, words] of PREFIXED) {
    if (!value.startsWith(prefix)) continue;
    const label = hrExitDayLabel(value.slice(prefix.length));
    return label ? `${words} ${label}` : "XXXX";
  }
  return createdMask(value) ?? "XXXX";
}

/** D3: from today to a year ahead, on the server's today (exit-access.ts's assertHrExitLastDay, the one rule every caller uses:
 *  422 HR_EXIT_DAY_INVALID with the fixed text). */
export function assertHrExitDay(day: string, today: string = hrExitToday()): void {
  assertHrExitLastDay(day, today);
}

/** The subject is an active employee (the engine checks it at create; this holds at approval too). */
export async function assertHrExitActiveSubject(tx: Prisma.TransactionClient, userId: string): Promise<void> {
  const person = await tx.user.findFirst({ where: { id: userId, ...ACTIVE_EMPLOYEE_WHERE }, select: { id: true } });
  if (!person) throw personNotFound();
}

/** D2: no SUBMITTED or ACCEPTED exit for this person (409 HR_EXIT_OPEN). */
export async function assertNoOpenExit(tx: Prisma.TransactionClient, userId: string): Promise<void> {
  if (await hasOpenExit(tx, userId)) throw hrExitOpen();
}

/** Has this person a SUBMITTED or ACCEPTED exit? Plain read through `db`. */
export async function hasOpenExit(db: Prisma.TransactionClient, userId: string): Promise<boolean> {
  const open = await db.hrExit.findFirst({ where: { userId, status: { in: [...HR_EXIT_OPEN_STATUSES] } }, select: { id: true } });
  return open !== null;
}

/** D7: no PENDING, unexpired request of an exit-creating kind OTHER than `ownKind` about this person (409
 *  HR_EXIT_REQUEST_PENDING). `ownKind` null: every exit-creating kind counts (the exit-about kinds). */
export async function assertNoOtherExitRequest(tx: Prisma.TransactionClient, userId: string, ownKind: HrChangeKind | null, now: Date = new Date()): Promise<void> {
  const kinds = HR_EXIT_CREATING_KINDS.filter((k) => k !== ownKind);
  const row = await tx.hrChangeRequest.findFirst({
    where: { kind: { in: kinds }, status: "PENDING", expiresAt: { gt: now }, subjectUserId: userId },
    select: { id: true }
  });
  if (row) throw hrExitRequestPending();
}

/** D3: the notice in force for this person (profile override ?? the rule for their employment type ?? null), read plainly
 *  through `tx`. A missing settings row is no rule. */
export async function hrExitNoticeDaysOf(tx: Prisma.TransactionClient, userId: string): Promise<number | null> {
  // One after the other: a transaction client runs one statement at a time.
  const person = await tx.user.findUnique({ where: { id: userId }, select: { employmentType: true } });
  const profile = await tx.employeeProfile.findUnique({ where: { userId }, select: { noticePeriodDays: true } });
  const settings = await tx.hrmsSettings.findUnique({ where: { id: HRMS_SETTINGS_ID }, select: { noticeDaysByType: true } });
  const byType = settings?.noticeDaysByType;
  const rules = byType !== null && typeof byType === "object" && !Array.isArray(byType) ? (byType as Record<string, number>) : {};
  return hrExitNoticeDays(profile?.noticePeriodDays ?? null, rules, person?.employmentType ?? null);
}

/** D15: hr.exit_accepted, ids and codes only. */
export async function auditHrExitAccepted(
  tx: Prisma.TransactionClient,
  checkerId: string,
  m: { exitId: string; subjectUserId: string; type: HrExitType; managerAccepted: boolean; requestId: string }
): Promise<void> {
  await auditTx(tx, checkerId, "hr.exit_accepted", HR_EXIT_ENTITY, m.exitId, {
    exitId: m.exitId,
    subjectUserId: m.subjectUserId,
    type: m.type,
    managerAccepted: m.managerAccepted,
    requestId: m.requestId
  });
}

/** The exit an approved request created or accepted (its requestId), or null. Plain read, after the commit. */
export async function hrExitIdOfRequest(requestId: string): Promise<string | null> {
  const row = await prisma.hrExit.findFirst({ where: { requestId }, select: { id: true } });
  return row?.id ?? null;
}

/** D9, D16, after the acceptance committed: the exit checklist, then the notices (the subject included). Neither throws. */
export async function afterHrExitAccepted(exitId: string, checkerId: string): Promise<void> {
  await ensureExitChecklist(exitId);
  await ensureExitClearance(exitId);
  await noticeHrExit("accepted", exitId, checkerId);
}
