/**
 * HRMS phase 6: deactivation on the last working day (spec 3.8, C6, C11; plan 6 D1, D8, D9, D14, D17). The exit worker's
 * per-org run (workers/hr-exit.worker.ts, hourly at :30).
 *
 * WHOSE MIDNIGHT (gap fix C1, 2026-12-16; replaces D17's "the server zone's midnight"): the last working day is over at
 * midnight in the PERSON'S zone (User.timezone, the zone their attendance days are counted in), else the workspace zone
 * (serverTimezone: this codebase has no per-workspace zone column, and the daily reminders use the same fallback). A
 * calendar day ends at a different instant in every zone, so the worker runs every hour and each exit is judged on its
 * own person's day (exitDayIsOver): UTC+14 is deactivated up to 8.5 hours before Kolkata, UTC-11 up to 16.5 hours after,
 * DST zones follow their own offset on the day. An unknown zone string falls back to the workspace zone (zonedParts).
 * RESIDUAL: the person sets their own zone (Profile), so a leaver can move their midnight west, at most to UTC-12's end
 * of the same calendar day; the access they keep is never past that day anywhere on Earth.
 *
 * WHAT IT DOES, per org:
 *   1. For each ACCEPTED exit whose last working day is over in its person's zone (see above), oldest first and at most
 *      DEACTIVATION_MAX per run, ONE READ COMMITTED transaction:
 *        - the subject's User row FOR UPDATE, then the HrExit row FOR UPDATE (D14; the same User-then-HrExit order as every
 *          exit write and every exit request's apply, so an LWD_CHANGE approved at the same moment queues behind it or
 *          ahead of it and never deadlocks with it);
 *        - re-check ACCEPTED and the day under the locks, the zone re-read from the locked User row: a rescind, an LWD_CHANGE
 *          or a zone change that committed first wins;
 *        - the last-super-admin guard: the only ACTIVE holder of SUPER_ADMIN (primary role or a UserRole row) is never
 *          deactivated. The exit stays ACCEPTED; deactivationBlockedAt is written ONCE, with one audit row and one notice
 *          to the HR set; later runs re-check quietly until someone else holds the role;
 *        - otherwise deactivateUserTx (no change when already INACTIVE or deleted), the exit COMPLETED (openKey cleared,
 *          D2), and the audit rows hr.exit_completed { exitId } and, when the status changed, user.deactivated
 *          { cause: "exit" }. SYSTEM actor "hr-exit-worker", no actor id: the insert share-locks no User row.
 *      AFTER the commit: revokeUserAccess(userId, "exit") (sessions, feed, reset links, MCP credentials, delegations),
 *      then the "completed" notice. One syncSeatsAfterChange per org run when anyone was completed.
 *   2. The checklist reconcile (D9), once a day (the worker asks for it on the first tick of the server's day that runs), repairing
 *      a missed post-commit hook: an ACCEPTED exit with no OFFBOARDING run created
 *      since its acceptance gets ensureExitChecklist (idempotent: it starts nothing when one exists or HR cancelled one);
 *      an OPEN OFFBOARDING run whose subject's latest exit is WITHDRAWN gets cancelExitChecklist.
 *
 * EXACTLY ONCE: the worker's daily claim (runOncePerTick), the row locks and the status re-check. A second run, or two at
 * once, completes an exit once; the loser finds it COMPLETED and skips it.
 *
 * NEVER FROM A BARE User.lastWorkingDate (C11): only an ACCEPTED HrExit is read. A last day typed into Users > Edit or a
 * CSV with offboarding off deactivates nobody.
 *
 * THE SWITCHES ARE IGNORED (D1): an accepted exit is completed even after offboarding was switched off or the plan
 * downgraded. The decision was made, and a switch must never keep a leaver's access. Nothing here reads the control plane.
 *
 * One failing exit is logged by exit id and error code (never a name or a message) and the rest continue; the next day's
 * run retries it (it is still ACCEPTED and still past its day).
 */
import { Prisma } from "@prisma/client";
import { serverTimezone } from "../../config/env.js";
import { prisma } from "../../config/prisma.js";
import { errorCodeOf } from "../../utils/error-code.js";
import { forEachInOrder } from "../../utils/in-order.js";
import { dateKeyToUtc } from "../../utils/recipient-time.js";
import { todayKeyFor } from "../attendance-day-status.js";
import { auditTx, type AuditProvenance } from "../audit.service.js";
import { HR_TX_OPTIONS } from "../hr-change/hr-change.service.js";
import { syncSeatsAfterChange } from "../seats.service.js";
import { deactivateUserTx, revokeUserAccess } from "../user-access.service.js";
import { HR_EXIT_ENTITY } from "./exit-access.js";
import { cancelExitChecklist, ensureExitChecklist } from "./exit-checklist.js";
import { noticeHrExit } from "./exit-notices.js";

/** D8: the most exits one org's run completes; the rest wait for the next run. */
export const HR_EXIT_DEACTIVATION_MAX = 500;
/** D9: the most exits one org's reconcile hands over, per direction (start, cancel). */
const RECONCILE_MAX = 500;
/** D9: the reconcile walks its candidates by id in pages of this size (keyset, not "take 500 then filter": a backlog of
 *  exits that already have a run must not hide one that has none), and at most RECONCILE_MAX_PAGES pages per run. */
const RECONCILE_PAGE = 500;
const RECONCILE_MAX_PAGES = 40;

const WORKER_ACTOR: AuditProvenance = { actorType: "SYSTEM", actorLabel: "hr-exit-worker" };

export interface HrExitDeactivationCounts {
  completed: number;
  blocked: number;
  /** Exits handed to ensureExitChecklist (it decides whether a run actually starts). */
  checklistsStarted: number;
  /** Exits handed to cancelExitChecklist. */
  checklistsCancelled: number;
}

type Outcome = "completed" | "blocked" | "skipped";

const dayKey = (d: Date): string => d.toISOString().slice(0, 10);

/** C1: the person's today (their zone, else the workspace zone), as YYYY-MM-DD. */
const personToday = (now: Date, timeZone: string | null | undefined): string => todayKeyFor(now, timeZone, serverTimezone);

/** C1: is `lastWorkingDay` (YYYY-MM-DD) over at `now` for a person in `timeZone`? Their midnight, else the workspace's. */
export function exitDayIsOver(lastWorkingDay: string, now: Date, timeZone: string | null | undefined): boolean {
  return lastWorkingDay < personToday(now, timeZone);
}

/** The latest calendar day anywhere (UTC+14 is the furthest ahead): no last day on or after it can be over yet. */
const latestTodayAnywhere = (now: Date): string => todayKeyFor(now, "Pacific/Kiritimati", serverTimezone);

/**
 * Is `userId` the only ACTIVE holder of SUPER_ADMIN (primary role or a UserRole row)? Plain reads through `tx`, after the
 * subject's lock (D14). The same definition as user-authority.service.ts#countActiveSuperAdmins, read in the transaction.
 *
 * RESIDUAL (the same as user-authority.service.ts#assertNotLastSuperAdmin): the OTHER holders' rows are counted, not
 * locked. If the only other super admin is deactivated by another path in the same instant, both writes can commit and
 * leave none. Locking every super admin's row would serialise every exit against every role change for a race that needs
 * two simultaneous removals of the last two super admins; the platform rescue recovers that workspace.
 */
async function isOnlyActiveSuperAdmin(tx: Prisma.TransactionClient, userId: string): Promise<boolean> {
  const role = await tx.role.findUnique({ where: { name: "SUPER_ADMIN" }, select: { id: true } });
  if (!role) return false;
  const holder = { status: "ACTIVE" as const, deletedAt: null, OR: [{ roleId: role.id }, { userRoles: { some: { roleId: role.id } } }] };
  // The subject first (by id): most leavers hold no SUPER_ADMIN, and then nobody else needs counting.
  const holdsIt = await tx.user.count({ where: { id: userId, ...holder } });
  if (holdsIt === 0) return false;
  return (await tx.user.count({ where: { ...holder, id: { not: userId } } })) === 0;
}

/** One exit's transaction (step 1 of the header). The caller does the post-commit work. */
async function completeExitTx(tx: Prisma.TransactionClient, exitId: string, userId: string, now: Date): Promise<Outcome> {
  await tx.$queryRaw`SELECT id FROM \`User\` WHERE id = ${userId} FOR UPDATE`;
  await tx.$queryRaw`SELECT id FROM \`HrExit\` WHERE id = ${exitId} FOR UPDATE`;
  const exit = await tx.hrExit.findUnique({
    where: { id: exitId },
    select: { status: true, userId: true, lastWorkingDate: true, deactivationBlockedAt: true }
  });
  // C1: the zone from the locked row (a plain read after the lock sees what committed before it).
  const person = await tx.user.findUnique({ where: { id: userId }, select: { timezone: true } });
  // Re-checked under the locks: withdrawn, rescinded, completed by a racing run, or a last day not over in their zone.
  if (exit?.status !== "ACCEPTED" || exit.userId !== userId || !exit.lastWorkingDate || !exitDayIsOver(dayKey(exit.lastWorkingDate), now, person?.timezone)) {
    return "skipped";
  }

  if (await isOnlyActiveSuperAdmin(tx, userId)) {
    if (exit.deactivationBlockedAt) return "skipped";
    await tx.hrExit.update({ where: { id: exitId }, data: { deactivationBlockedAt: now } });
    await auditTx(tx, undefined, "hr.exit_deactivation_blocked", HR_EXIT_ENTITY, exitId, { exitId }, WORKER_ACTOR);
    return "blocked";
  }

  const { changed } = await deactivateUserTx(tx, userId);
  await tx.hrExit.update({ where: { id: exitId }, data: { status: "COMPLETED", completedAt: now, openKey: null } });
  await auditTx(tx, undefined, "hr.exit_completed", HR_EXIT_ENTITY, exitId, { exitId }, WORKER_ACTOR);
  // Programme phase 8 D14: the holder is inactive now, so the position counts as vacant (hrVacancyOf). The holder is not cleared.
  const position = await tx.hrPosition.findUnique({ where: { holderId: userId }, select: { id: true, code: true, status: true } });
  if (position?.status === "OPEN") await auditTx(tx, undefined, "hr.position_vacated", "HrPosition", position.id, { code: position.code, exitId, subjectUserId: userId }, WORKER_ACTOR);
  if (changed) await auditTx(tx, undefined, "user.deactivated", "User", userId, { cause: "exit" }, WORKER_ACTOR);
  return "completed";
}

/** One exit: its transaction, then (after the commit) the revocation and the notice. Never throws. */
async function completeExit(exit: { id: string; userId: string }, now: Date): Promise<Outcome> {
  let outcome: Outcome;
  try {
    outcome = await prisma.$transaction((tx) => completeExitTx(tx, exit.id, exit.userId, now), HR_TX_OPTIONS);
  } catch (error) {
    console.error(`[hr-exit] exit ${exit.id} not completed: ${errorCodeOf(error)}`);
    return "skipped";
  }
  if (outcome === "completed") {
    await revokeUserAccess(exit.userId, "exit");
    await noticeHrExit("completed", exit.id, null);
  } else if (outcome === "blocked") {
    await noticeHrExit("deactivation_blocked", exit.id, null);
  }
  return outcome;
}

/**
 * Walks candidate rows by ascending id, one page at a time (`page(afterId)` returns up to RECONCILE_PAGE rows with an id
 * greater than `afterId`), and keeps what `pick` chooses from each page, until RECONCILE_MAX are picked, the rows run out
 * or RECONCILE_MAX_PAGES pages were read. Duplicates are dropped.
 */
async function pickByPages<T extends { id: string }>(page: (afterId: string | null) => Promise<T[]>, pick: (rows: T[]) => Promise<string[]>): Promise<string[]> {
  const picked = new Set<string>();
  let afterId: string | null = null;
  for (let pages = 0; pages < RECONCILE_MAX_PAGES && picked.size < RECONCILE_MAX; pages += 1) {
    const rows = await page(afterId);
    for (const id of await pick(rows)) picked.add(id);
    if (rows.length < RECONCILE_PAGE) break;
    afterId = rows.at(-1)!.id;
  }
  return [...picked].slice(0, RECONCILE_MAX);
}

const afterIdWhere = (afterId: string | null) => (afterId === null ? {} : { id: { gt: afterId } });

/** D9: of these ACCEPTED exits, the ones with no OFFBOARDING run created since their acceptance (one batched read). */
async function missingAChecklist(accepted: Array<{ id: string; userId: string; acceptedAt: Date | null }>): Promise<string[]> {
  if (accepted.length === 0) return [];
  const runs = await prisma.hrChecklistRun.findMany({
    where: { kind: "OFFBOARDING", subjectUserId: { in: [...new Set(accepted.map((e) => e.userId))] } },
    select: { subjectUserId: true, createdAt: true }
  });
  return accepted
    .filter((exit) => {
      const since = exit.acceptedAt?.getTime() ?? 0;
      return !runs.some((run) => run.subjectUserId === exit.userId && run.createdAt.getTime() >= since);
    })
    .map((exit) => exit.id);
}

/** D9: ACCEPTED exits with no OFFBOARDING run created since their acceptance. */
function exitsMissingAChecklist(): Promise<string[]> {
  return pickByPages(
    (afterId) =>
      prisma.hrExit.findMany({
        where: { status: "ACCEPTED", ...afterIdWhere(afterId) },
        select: { id: true, userId: true, acceptedAt: true },
        orderBy: { id: "asc" },
        take: RECONCILE_PAGE
      }),
    missingAChecklist
  );
}

/** D9: of these OPEN runs' subjects, the latest exit of each, when that exit is WITHDRAWN (one batched read). */
async function latestExitWithdrawn(open: Array<{ id: string; subjectUserId: string | null }>): Promise<string[]> {
  const subjects = [...new Set(open.map((run) => run.subjectUserId).filter((id): id is string => id !== null))];
  if (subjects.length === 0) return [];
  const exits = await prisma.hrExit.findMany({
    where: { userId: { in: subjects } },
    select: { id: true, userId: true, status: true },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }]
  });
  const latest = new Map<string, { id: string; status: string }>();
  for (const exit of exits) if (!latest.has(exit.userId)) latest.set(exit.userId, exit);
  return [...latest.values()].filter((exit) => exit.status === "WITHDRAWN").map((exit) => exit.id);
}

/** D9: the latest exit of each subject of an OPEN OFFBOARDING run, when that exit is WITHDRAWN. */
function withdrawnExitsWithAnOpenRun(): Promise<string[]> {
  return pickByPages(
    (afterId) =>
      prisma.hrChecklistRun.findMany({
        where: { kind: "OFFBOARDING", status: "OPEN", subjectUserId: { not: null }, ...afterIdWhere(afterId) },
        select: { id: true, subjectUserId: true },
        orderBy: { id: "asc" },
        take: RECONCILE_PAGE
      }),
    latestExitWithdrawn
  );
}

/** Step 2 of the header. ensureExitChecklist and cancelExitChecklist never throw (their contract). */
async function reconcileExitChecklists(counts: HrExitDeactivationCounts): Promise<void> {
  const toStart = await exitsMissingAChecklist();
  await forEachInOrder(toStart, async (exitId) => {
    await ensureExitChecklist(exitId);
    counts.checklistsStarted += 1;
  });
  const toCancel = await withdrawnExitsWithAnOpenRun();
  await forEachInOrder(toCancel, async (exitId) => {
    await cancelExitChecklist(exitId);
    counts.checklistsCancelled += 1;
  });
}

/** C1: of these ACCEPTED exits, the ones whose last day is over in their person's zone (one batched read of the zones). */
async function overInTheirZone(exits: ReadonlyArray<{ id: string; userId: string; lastWorkingDate: Date | null }>, now: Date): Promise<Array<{ id: string; userId: string }>> {
  if (exits.length === 0) return [];
  const people = await prisma.user.findMany({ where: { id: { in: [...new Set(exits.map((e) => e.userId))] } }, select: { id: true, timezone: true } });
  const zoneOf = new Map(people.map((p) => [p.id.toLowerCase(), p.timezone]));
  return exits
    .filter((e) => e.lastWorkingDate !== null && exitDayIsOver(dayKey(e.lastWorkingDate), now, zoneOf.get(e.userId.toLowerCase())))
    .map((e) => ({ id: e.id, userId: e.userId }));
}

export interface HrExitDeactivationOptions {
  /** Run the D9 checklist reconcile too (the worker: on the first tick of the server's day that runs). Default true. */
  reconcile?: boolean;
}

/** D8 per org: ACCEPTED exits whose last working day is over in their person's zone (C1), at most 500; then, when asked, the
 *  D9 reconcile. Ignores the module switches (D1). */
export async function runHrExitDeactivation(now: Date = new Date(), options: HrExitDeactivationOptions = {}): Promise<HrExitDeactivationCounts> {
  const counts: HrExitDeactivationCounts = { completed: 0, blocked: 0, checklistsStarted: 0, checklistsCancelled: 0 };
  // Candidates: a last day before the latest calendar day anywhere. Those not yet over in their own zone (at most the last
  // day or two) sort last, so they never crowd out a due one; they are dropped before any transaction.
  const candidates = await prisma.hrExit.findMany({
    where: { status: "ACCEPTED", lastWorkingDate: { lt: dateKeyToUtc(latestTodayAnywhere(now)) } },
    select: { id: true, userId: true, lastWorkingDate: true },
    orderBy: [{ lastWorkingDate: "asc" }, { id: "asc" }],
    take: HR_EXIT_DEACTIVATION_MAX
  });
  const due = await overInTheirZone(candidates, now);
  await forEachInOrder(due, async (exit) => {
    const outcome = await completeExit(exit, now);
    if (outcome === "completed") counts.completed += 1;
    if (outcome === "blocked") counts.blocked += 1;
  });
  // Once per org run, not per person: the billed seat count needs the final headcount.
  if (counts.completed > 0) await syncSeatsAfterChange();
  if (options.reconcile === false) return counts;
  try {
    await reconcileExitChecklists(counts);
  } catch (error) {
    console.error(`[hr-exit] checklist reconcile failed: ${errorCodeOf(error)}`);
  }
  return counts;
}
