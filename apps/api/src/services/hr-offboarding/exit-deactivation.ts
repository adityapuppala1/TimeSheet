/**
 * HRMS phase 6: deactivation on the last working day (spec 3.8, C6, C11; plan 6 D1, D8, D9, D14, D17). The daily exit
 * worker's per-org run (workers/hr-exit.worker.ts, 00:30 server time).
 *
 * WHAT IT DOES, per org:
 *   1. For each ACCEPTED exit whose last working day is BEFORE the server's today (the end of the last working day is the
 *      server zone's midnight, D17), oldest first and at most DEACTIVATION_MAX per run, ONE READ COMMITTED transaction:
 *        - the subject's User row FOR UPDATE, then the HrExit row FOR UPDATE (D14; the same User-then-HrExit order as every
 *          exit write and every exit request's apply, so an LWD_CHANGE approved at the same moment queues behind it or
 *          ahead of it and never deadlocks with it);
 *        - re-check ACCEPTED and the day under the locks: a rescind or an LWD_CHANGE that committed first wins;
 *        - the last-super-admin guard: the only ACTIVE holder of SUPER_ADMIN (primary role or a UserRole row) is never
 *          deactivated. The exit stays ACCEPTED; deactivationBlockedAt is written ONCE, with one audit row and one notice
 *          to the HR set; later runs re-check quietly until someone else holds the role;
 *        - otherwise deactivateUserTx (no change when already INACTIVE or deleted), the exit COMPLETED (openKey cleared,
 *          D2), and the audit rows hr.exit_completed { exitId } and, when the status changed, user.deactivated
 *          { cause: "exit" }. SYSTEM actor "hr-exit-worker", no actor id: the insert share-locks no User row.
 *      AFTER the commit: revokeUserAccess(userId, "exit") (sessions, feed, reset links, MCP credentials, delegations),
 *      then the "completed" notice. One syncSeatsAfterChange per org run when anyone was completed.
 *   2. The checklist reconcile (D9), repairing a missed post-commit hook: an ACCEPTED exit with no OFFBOARDING run created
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
async function completeExitTx(tx: Prisma.TransactionClient, exitId: string, userId: string, today: string, now: Date): Promise<Outcome> {
  await tx.$queryRaw`SELECT id FROM \`User\` WHERE id = ${userId} FOR UPDATE`;
  await tx.$queryRaw`SELECT id FROM \`HrExit\` WHERE id = ${exitId} FOR UPDATE`;
  const exit = await tx.hrExit.findUnique({
    where: { id: exitId },
    select: { status: true, userId: true, lastWorkingDate: true, deactivationBlockedAt: true }
  });
  // Re-checked under the locks: withdrawn, rescinded, completed by a racing run, or a last day moved to today or later.
  if (exit?.status !== "ACCEPTED" || exit.userId !== userId || !exit.lastWorkingDate || dayKey(exit.lastWorkingDate) >= today) return "skipped";

  if (await isOnlyActiveSuperAdmin(tx, userId)) {
    if (exit.deactivationBlockedAt) return "skipped";
    await tx.hrExit.update({ where: { id: exitId }, data: { deactivationBlockedAt: now } });
    await auditTx(tx, undefined, "hr.exit_deactivation_blocked", HR_EXIT_ENTITY, exitId, { exitId }, WORKER_ACTOR);
    return "blocked";
  }

  const { changed } = await deactivateUserTx(tx, userId);
  await tx.hrExit.update({ where: { id: exitId }, data: { status: "COMPLETED", completedAt: now, openKey: null } });
  await auditTx(tx, undefined, "hr.exit_completed", HR_EXIT_ENTITY, exitId, { exitId }, WORKER_ACTOR);
  if (changed) await auditTx(tx, undefined, "user.deactivated", "User", userId, { cause: "exit" }, WORKER_ACTOR);
  return "completed";
}

/** One exit: its transaction, then (after the commit) the revocation and the notice. Never throws. */
async function completeExit(exit: { id: string; userId: string }, today: string, now: Date): Promise<Outcome> {
  let outcome: Outcome;
  try {
    outcome = await prisma.$transaction((tx) => completeExitTx(tx, exit.id, exit.userId, today, now), HR_TX_OPTIONS);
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

/** D8 per org: ACCEPTED exits with lastWorkingDate < today (server day), at most 500; then the D9 reconcile. Ignores the module switches (D1). */
export async function runHrExitDeactivation(now: Date = new Date()): Promise<HrExitDeactivationCounts> {
  const today = todayKeyFor(now, null, serverTimezone);
  const counts: HrExitDeactivationCounts = { completed: 0, blocked: 0, checklistsStarted: 0, checklistsCancelled: 0 };
  const due = await prisma.hrExit.findMany({
    where: { status: "ACCEPTED", lastWorkingDate: { lt: dateKeyToUtc(today) } },
    select: { id: true, userId: true },
    orderBy: [{ lastWorkingDate: "asc" }, { id: "asc" }],
    take: HR_EXIT_DEACTIVATION_MAX
  });
  await forEachInOrder(due, async (exit) => {
    const outcome = await completeExit(exit, today, now);
    if (outcome === "completed") counts.completed += 1;
    if (outcome === "blocked") counts.blocked += 1;
  });
  // Once per org run, not per person: the billed seat count needs the final headcount.
  if (counts.completed > 0) await syncSeatsAfterChange();
  try {
    await reconcileExitChecklists(counts);
  } catch (error) {
    console.error(`[hr-exit] checklist reconcile failed: ${errorCodeOf(error)}`);
  }
  return counts;
}
