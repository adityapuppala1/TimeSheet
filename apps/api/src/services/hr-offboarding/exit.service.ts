/**
 * HRMS phase 6: the exit lifecycle (spec 3.8, 3.11; plan 6 D2-D6, D13-D17). A resignation the person submits from My HR
 * profile (or HR records on their behalf), the manager's then HR's acceptance, withdraw and rescind, the exit interview and
 * the F&F hand-off. HR-initiated exits come from the maker-checker handlers (exit-handlers.ts, PROBATION_TERMINATE), never
 * from here.
 *
 * D2: ONE OPEN EXIT per person: openKey "exit:<userId>" (hrExitOpenKey) while SUBMITTED or ACCEPTED, null otherwise. A P2002 on
 * it is 409 HR_EXIT_OPEN. A pending EXIT_INITIATE or PROBATION_TERMINATE about the person refuses a resignation HR records
 * (409 HR_EXIT_REQUEST_PENDING), read plainly and again under the subject's lock. The person's OWN resignation never reads
 * pending requests (D5 privacy: the refusal would reveal a pending termination): it is SUBMITTED, and the pending request
 * then fails at approval with 409 HR_EXIT_OPEN (exit-handlers.ts).
 *
 * D3: the notice is the profile's own period, else the workspace rule for the employment type, else none. The policy day
 * (notice start + days) is stored at submit, so a later policy change never moves a pending exit. A proposed or accepted
 * last day lies from today to a year ahead (assertHrExitLastDay, 422 HR_EXIT_DAY_INVALID). HR's direct accept refuses a day
 * before the policy day (409 HR_EXIT_NOTICE_SHORT: that needs a NOTICE_WAIVE checker). Acceptance writes User.lastWorkingDate
 * in the same transaction (exit-writes.ts); a rescind clears it only while it still equals the exit's day.
 *
 * D4: the current manager (an active human, not the subject) records "accepted by the manager"; then HR (hr:manage) accepts.
 * With an active manager who has not accepted, HR must say withoutManager (else 409 HR_EXIT_MANAGER_PENDING) and the audit
 * says managerAccepted false. Withdraw: the person or HR while SUBMITTED. Rescind (ACCEPTED, on or before the last day): a
 * resignation by any hr:manage holder; an HR-initiated exit only by an hr:approve holder who was not its maker (403
 * HR_EXIT_FORBIDDEN). SELF RULE: nobody acts on their own exit except to submit or withdraw their own resignation (403
 * HR_EXIT_SELF, on canonical ids through sameUserId). Every refusal for a changed or closed exit is 409 HR_EXIT_DECIDED.
 *
 * D5: hr:view reads every exit EXCEPT their own (absent from the list, the same 404 by id). The subject reads their own exit
 * (never the interview, a request reason, rehireEligible or the F&F detail). The current manager reads their reports' open
 * exits (never a reason). Anyone else: 404.
 *
 * D6: the interview is recorded by HR (hr:manage, not the subject), sealed as one JSON (interviewEnc), replaceable while the
 * exit is not WITHDRAWN. Never in a list, an audit row ({ exitId, subjectUserId } only), a notice, a log or an email.
 *
 * D1: every WRITE needs offboarding on (assertHrmsModuleEnabled("offboarding"): 403 HRMS_MODULE_OFF). Reads of stored exits
 * keep working with it off; the team list is [] when it is off. The control plane is read before any transaction.
 *
 * D14, THE LOCKS: every write runs in one READ COMMITTED transaction (hrSubjectTransaction): the subject's and the actor's
 * User rows FOR UPDATE in one ascending statement (lockProfileSubject), then the HrExit row FOR UPDATE (or, for a create, the
 * open key's P2002), then the writes, then auditTx. Lock contention is 409 HR_REQUEST_BUSY, never a 500.
 *
 * POST-COMMIT RULE: the exit checklist (ensureExitChecklist / cancelExitChecklist, D9) and the notices (noticeHrExit, D16) run
 * only AFTER the commit, through runInBackground, in their own transactions. They never throw and never undo the exit.
 *
 * PLAN 8 R4: an ERASED person (services/hr-erased.ts: the retention erase ran on them) takes no interview, no rehireEligible and no
 * F&F hand-off: 409 HR_PERSON_ERASED, read under the subject's User row lock the write already holds (the erase's apply holds the
 * same row, so the two serialise). The reads are unchanged.
 *
 * D15: audit actions hr.exit_submitted, hr.exit_recorded, hr.exit_manager_accepted, hr.exit_accepted, hr.exit_withdrawn,
 * hr.exit_rescinded, hr.exit_interview_recorded, hr.exit_fnf_handed_off on entity HrExit, with ids, enum codes and booleans
 * only (`subjectUserId` names the person, for the D5 audit-log filter). Never a reason, an answer, a name or a date.
 */
import { randomUUID } from "node:crypto";
import type { Prisma } from "@prisma/client";
import {
  hrExitAcceptSchema,
  hrExitListViews,
  hrExitRecordSchema,
  hrResignSchema,
  hrStrictObject,
  permissions,
  type HrExitListView,
  type HrExitStatus,
  type HrExitSummary,
  type HrExitView,
  type HrExitsPage,
  type HrMyExitState,
  type HrMyExitView,
  type HrTeamExitItem
} from "@timesheet/shared";
import { z } from "zod";
import { prisma } from "../../config/prisma.js";
import { AppError } from "../../middleware/error.js";
import { runInBackground } from "../../utils/run-in-background.js";
import { auditTx, type AuditProvenance } from "../audit.service.js";
import { sameUserId } from "../hr-change/eligibility.js";
import type { HrActor } from "../hr-change/registry.js";
import { HR_CHECKLIST_ACTIVE_HUMAN_WHERE } from "../hr-checklists/checklist-rules.js";
import { assertHrUserNotErased } from "../hr-erased.js";
import { hrSubjectTransaction, lockProfileSubject } from "../hr-profile/profile.service.js";
import { assertHrmsModuleEnabled, getHrmsSettings, isHrmsModuleOn } from "../hrms-settings.service.js";
import {
  assertHrExitLastDay,
  assertHrExitSubmittedOn,
  HR_EXIT_ENTITY,
  hrExitNoticeDays,
  hrExitNotFound,
  hrExitOpenKey,
  pendingExitCreatingRequest
} from "./exit-access.js";
import { ensureExitClearance } from "../hr-exit-work/clearance.js";
import { cancelExitChecklist, ensureExitChecklist } from "./exit-checklist.js";
import { noticeHrExit } from "./exit-notices.js";
import { hrExitCutsNotice, hrExitPolicyLastDay, hrExitTransition, parseHrExitInterviewBody, type HrExitAction } from "./exit-rules.js";
import {
  EXIT_SELECT,
  exitDayKey,
  exitPersonRefs,
  hrExitSummaries,
  hrExitToday,
  hrExitViewOf,
  hrMyExitViewOf,
  hrTeamExitItemOf,
  sealExitInterview,
  sealExitReason,
  type ExitRow
} from "./exit-views.js";
import { acceptSubmittedExitTx, hrExitDecided, hrExitOpen } from "./exit-writes.js";
import { EMPLOYEE_WHERE, assertEmployee } from "../people-visibility.service.js";

const NOTICE_TAG = "hr-exit-notice";
const CHECKLIST_TAG = "hr-exit-checklist";
/** User and HrExit ids are VARCHAR(191). */
const ID_MAX = 191;
/** The manager's card reads at most this many direct reports; the HR list pages by this many. */
const REPORTS_MAX = 500;
const PAGE_SIZE = 25;
const OPEN_STATUSES: HrExitStatus[] = ["SUBMITTED", "ACCEPTED"];

/* ------------------------------------------------------------------ *
 * Errors (fixed texts, stable codes; never an input, a name or a date)
 * ------------------------------------------------------------------ */

const busy = () => new AppError(409, "Someone else is changing this exit. Try again.", { code: "HR_REQUEST_BUSY" });
const selfExit = () => new AppError(403, "Someone else must handle your own exit.", { code: "HR_EXIT_SELF" });
const lastSuperAdmin = () =>
  new AppError(409, "This person is the workspace's only super admin. Make someone else a super admin first, then record their exit.", {
    code: "HR_EXIT_LAST_SUPER_ADMIN"
  });

/** Round 3: is `userId` the only ACTIVE holder of SUPER_ADMIN (primary role or a UserRole row)? The same definition as
 *  exit-deactivation.ts#isOnlyActiveSuperAdmin, which still blocks the deactivation itself; this refuses the HR record up front. */
async function isOnlyActiveSuperAdmin(userId: string): Promise<boolean> {
  const role = await prisma.role.findUnique({ where: { name: "SUPER_ADMIN" }, select: { id: true } });
  if (!role) return false;
  const holder = { status: "ACTIVE" as const, deletedAt: null, OR: [{ roleId: role.id }, { userRoles: { some: { roleId: role.id } } }] };
  if ((await prisma.user.count({ where: { id: userId, ...holder } })) === 0) return false;
  return (await prisma.user.count({ where: { ...holder, id: { not: userId } } })) === 0;
}
const forbidden = () => new AppError(403, "You can't do this for this exit.", { code: "HR_EXIT_FORBIDDEN" });
const personNotFound = () => new AppError(404, "Person not found", { code: "HR_PERSON_NOT_FOUND" });
const requestPending = () =>
  new AppError(409, "Another exit request for this person is waiting for approval.", { code: "HR_EXIT_REQUEST_PENDING" });
const noticeShort = () =>
  new AppError(409, "This last day cuts the notice period short. Ask for a notice waiver.", { code: "HR_EXIT_NOTICE_SHORT" });
const managerPending = () =>
  new AppError(409, "Their manager hasn't accepted yet. Accept anyway, or wait.", { code: "HR_EXIT_MANAGER_PENDING" });
const cursorInvalid = () => new AppError(422, "This list has changed. Reload it.", { code: "HR_CURSOR_INVALID" });

const VIEW_MESSAGE = "Choose Open, Left or Withdrawn.";
const CURSOR_MESSAGE = "This list has changed. Reload it.";
/** GET /exits?view=&cursor= (strict: an unknown, repeated or nested key is refused; no z.coerce). */
const listQuerySchema = hrStrictObject({
  view: z.enum(hrExitListViews, VIEW_MESSAGE).optional(),
  cursor: z.string(CURSOR_MESSAGE).min(1, CURSOR_MESSAGE).max(ID_MAX, CURSOR_MESSAGE).optional()
});

/* ------------------------------------------------------------------ *
 * Small helpers
 * ------------------------------------------------------------------ */

const holds = (actor: HrActor, key: string) => actor.permissions.includes(key);
const validId = (id: unknown): id is string => typeof id === "string" && id !== "" && id.length <= ID_MAX;
const ipOf = (actor: HrActor): AuditProvenance | undefined => (actor.ip ? { ipAddress: actor.ip } : undefined);
const dayOrNull = (d: Date | null): string | null => (d ? exitDayKey(d) : null);
const atDay = (day: string) => new Date(`${day}T00:00:00.000Z`);

function requireManage(actor: HrActor): void {
  if (!holds(actor, permissions.HR_MANAGE)) throw forbidden();
}

/** "ok", else 409 HR_EXIT_DECIDED ("repeat" and "closed" alike). */
function assertTransition(status: string, action: HrExitAction): void {
  if (hrExitTransition(status as HrExitStatus, action) !== "ok") throw hrExitDecided();
}

const SUBJECT_SELECT = { id: true, name: true, avatarUrl: true, status: true, deletedAt: true, isAgent: true, accountType: true, managerId: true, employmentType: true } as const;
type SubjectRow = Prisma.UserGetPayload<{ select: typeof SUBJECT_SELECT }>;

/** An active human (not deleted, not an agent), as the database spells their id; null otherwise. */
async function activeHuman(db: Prisma.TransactionClient, userId: unknown): Promise<SubjectRow | null> {
  if (!validId(userId)) return null;
  return db.user.findFirst({ where: { id: userId, ...HR_CHECKLIST_ACTIVE_HUMAN_WHERE }, select: SUBJECT_SELECT });
}

/** The actor's canonical id (the audit row's and the lock's). An actor the database does not know may not write. */
async function canonicalActorId(actor: HrActor): Promise<string> {
  if (!validId(actor.id)) throw forbidden();
  const row = await prisma.user.findUnique({ where: { id: actor.id }, select: { id: true } });
  if (!row) throw forbidden();
  return row.id;
}

/** D3: the profile's own period ?? the workspace rule for the employment type ?? null. */
async function noticeDaysFor(subject: Pick<SubjectRow, "id" | "employmentType">): Promise<number | null> {
  const [profile, settings] = await Promise.all([
    prisma.employeeProfile.findUnique({ where: { userId: subject.id }, select: { noticePeriodDays: true } }),
    getHrmsSettings()
  ]);
  return hrExitNoticeDays(profile?.noticePeriodDays ?? null, settings.noticeDaysByType ?? {}, subject.employmentType ?? null);
}

/** The subject's current manager's canonical id, when that manager is an active human other than the subject; else null. */
async function activeManagerId(db: Prisma.TransactionClient, subject: { id: string; managerId: string | null }): Promise<string | null> {
  if (subject.managerId === null || sameUserId(subject.managerId, subject.id)) return null;
  const m = await db.user.findFirst({ where: { id: subject.managerId, ...HR_CHECKLIST_ACTIVE_HUMAN_WHERE }, select: { id: true } });
  return m?.id ?? null;
}

/** The person's open exit (SUBMITTED or ACCEPTED), if any. */
function openExitOf(db: Prisma.TransactionClient, userId: string): Promise<ExitRow | null> {
  return db.hrExit.findFirst({ where: { userId, status: { in: OPEN_STATUSES } }, select: EXIT_SELECT });
}

/** An exit for an HR action (D4, D5): unknown -> 404 HR_EXIT_NOT_FOUND; the caller's own -> 403 HR_EXIT_SELF. */
async function exitForHrWrite(actor: HrActor, exitId: string): Promise<ExitRow> {
  if (!validId(exitId)) throw hrExitNotFound();
  const exit = await prisma.hrExit.findUnique({ where: { id: exitId }, select: EXIT_SELECT });
  if (!exit) throw hrExitNotFound();
  if (sameUserId(actor.id, exit.userId)) throw selfExit();
  return exit;
}

/**
 * D14: one READ COMMITTED transaction holding the subject's and the actor's User rows FOR UPDATE (one ascending statement),
 * then, when `exitId` is given, the HrExit row FOR UPDATE and its re-read (a row now about someone else, or gone, is the
 * 404). Contention is 409 HR_REQUEST_BUSY.
 */
function exitTransaction<T>(
  ids: { subjectId: string; actorId: string; exitId?: string },
  fn: (tx: Prisma.TransactionClient, exit: ExitRow | null) => Promise<T>
): Promise<T> {
  return hrSubjectTransaction(async (tx) => {
    await lockProfileSubject(tx, ids.subjectId, ids.actorId);
    if (ids.exitId === undefined) return fn(tx, null);
    await tx.$queryRaw`SELECT id FROM \`HrExit\` WHERE id = ${ids.exitId} FOR UPDATE`;
    const exit = await tx.hrExit.findUnique({ where: { id: ids.exitId }, select: EXIT_SELECT });
    if (!exit || !sameUserId(exit.userId, ids.subjectId)) throw hrExitNotFound();
    return fn(tx, exit);
  }, busy);
}

/** The exit row re-read through `db` (after a write, for the view). */
async function reread(db: Prisma.TransactionClient, exitId: string): Promise<ExitRow> {
  const row = await db.hrExit.findUnique({ where: { id: exitId }, select: EXIT_SELECT });
  if (!row) throw hrExitNotFound();
  return row;
}

const isUniqueViolation = (error: unknown) => (error as { code?: unknown } | null)?.code === "P2002";

/** A SUBMITTED resignation (D2, D3). The id is generated by the caller, BEFORE the reason was sealed (its AAD binds it). */
async function createResignationTx(
  tx: Prisma.TransactionClient,
  data: {
    id: string;
    userId: string;
    submittedOn: string;
    submittedById: string;
    recordedById: string | null;
    noticeDays: number | null;
    proposedLastDay: string;
    reasonEnc: string | null;
  }
): Promise<void> {
  const policyLastDay = hrExitPolicyLastDay(data.submittedOn, data.noticeDays);
  try {
    await tx.hrExit.create({
      data: {
        id: data.id,
        userId: data.userId,
        type: "RESIGNATION",
        status: "SUBMITTED",
        openKey: hrExitOpenKey(data.userId),
        submittedOn: atDay(data.submittedOn),
        submittedById: data.submittedById,
        recordedById: data.recordedById,
        noticeDays: data.noticeDays,
        policyLastDay: policyLastDay === null ? null : atDay(policyLastDay),
        proposedLastDay: atDay(data.proposedLastDay),
        reasonEnc: data.reasonEnc
      },
      select: { id: true }
    });
  } catch (error) {
    if (isUniqueViolation(error)) throw hrExitOpen();
    throw error;
  }
}

/** Under the subject's lock: still an active human, no open exit (D2) and, on HR's paths only, no pending exit-creating request
 *  (D7). `now` null skips the request read: the person's own resignation must not learn of a pending termination (D5). */
async function assertMayOpenExit(tx: Prisma.TransactionClient, userId: string, now: Date | null): Promise<void> {
  const person = await activeHuman(tx, userId);
  if (!person) throw personNotFound();
  // An exit is an employee's. One that is open already may still be decided and finished.
  assertEmployee(person);
  if (await openExitOf(tx, userId)) throw hrExitOpen();
  if (now && (await pendingExitCreatingRequest(tx, userId, now))) throw requestPending();
}

/* ------------------------------------------------------------------ *
 * The person (D3, D5)
 * ------------------------------------------------------------------ */

/** Signed in. The caller's open exit (D5), whether they may resign now, their notice days and the policy day if they resigned
 *  today (the server's today, D17). No module gate on the read; canResign needs offboarding on. */
export async function getMyExitState(actor: HrActor, now: Date = new Date()): Promise<HrMyExitState> {
  const none: HrMyExitState = { exit: null, canResign: false, noticeDays: null, policyLastDayIfToday: null };
  if (!validId(actor.id)) return none;
  const me = await prisma.user.findFirst({ where: { id: actor.id, deletedAt: null, isAgent: false }, select: SUBJECT_SELECT });
  if (!me) return none;
  const moduleOn = await isHrmsModuleOn("offboarding");
  const open = await openExitOf(prisma, me.id);
  const noticeDays = await noticeDaysFor(me);
  return {
    exit: open ? await hrMyExitViewOf(prisma, open, moduleOn) : null,
    canResign: moduleOn && open === null && me.status === "ACTIVE" && me.accountType === EMPLOYEE_WHERE.accountType,
    noticeDays,
    policyLastDayIfToday: hrExitPolicyLastDay(hrExitToday(now), noticeDays)
  };
}

/** D2, D3: the caller resigns (offboarding on; an active human). SUBMITTED, the policy day stored, the reason sealed; audit
 *  hr.exit_submitted; after the commit, the "submitted" notice. */
export async function submitResignation(actor: HrActor, body: unknown, now: Date = new Date()): Promise<HrMyExitView> {
  const input = hrResignSchema.parse(body);
  await assertHrmsModuleEnabled("offboarding");
  const today = hrExitToday(now);
  assertHrExitLastDay(input.proposedLastDay, today);
  const me = await activeHuman(prisma, actor.id);
  if (!me) throw personNotFound();
  assertEmployee(me);
  if (await openExitOf(prisma, me.id)) throw hrExitOpen();
  // D5: no pending-request check here; a pending EXIT_INITIATE / PROBATION_TERMINATE then fails at approval (HR_EXIT_OPEN).
  const noticeDays = await noticeDaysFor(me);
  // D2: the row id first, so the sealed reason is bound to it.
  const exitId = randomUUID();
  const reasonEnc = sealExitReason(exitId, input.reason);
  const view = await exitTransaction({ subjectId: me.id, actorId: me.id }, async (tx) => {
    await assertMayOpenExit(tx, me.id, null);
    await createResignationTx(tx, {
      id: exitId,
      userId: me.id,
      submittedOn: today,
      submittedById: me.id,
      recordedById: null,
      noticeDays,
      proposedLastDay: input.proposedLastDay,
      reasonEnc
    });
    await auditTx(tx, me.id, "hr.exit_submitted", HR_EXIT_ENTITY, exitId, { exitId, subjectUserId: me.id, type: "RESIGNATION" }, ipOf(actor));
    return hrMyExitViewOf(tx, await reread(tx, exitId), true);
  });
  runInBackground(noticeHrExit("submitted", exitId, me.id), NOTICE_TAG);
  return view;
}

/** D4: the caller withdraws their own SUBMITTED resignation (offboarding on). No open exit -> 404; accepted -> 409. */
export async function withdrawMyResignation(actor: HrActor, now: Date = new Date()): Promise<HrMyExitView> {
  await assertHrmsModuleEnabled("offboarding");
  if (!validId(actor.id)) throw hrExitNotFound();
  const open = await openExitOf(prisma, actor.id);
  if (!open) throw hrExitNotFound();
  assertTransition(open.status, "withdraw");
  if (open.type !== "RESIGNATION") throw hrExitDecided();
  const view = await exitTransaction({ subjectId: open.userId, actorId: open.userId, exitId: open.id }, async (tx, exit) => {
    assertTransition(exit!.status, "withdraw");
    await tx.hrExit.update({ where: { id: open.id }, data: { status: "WITHDRAWN", openKey: null, withdrawnAt: now, withdrawnById: open.userId } });
    await auditTx(tx, open.userId, "hr.exit_withdrawn", HR_EXIT_ENTITY, open.id, { exitId: open.id, subjectUserId: open.userId }, ipOf(actor));
    return hrMyExitViewOf(tx, await reread(tx, open.id), true);
  });
  runInBackground(noticeHrExit("withdrawn", open.id, open.userId), NOTICE_TAG);
  return view;
}

/* ------------------------------------------------------------------ *
 * The manager (D4, D5)
 * ------------------------------------------------------------------ */

/** Signed in. The caller's current direct reports' open exits (D5: never a reason). [] (never 403) when offboarding is off, or for
 *  someone who is not an active human or has no reports. */
// `now` is part of the final signature (Task 1 seam); the team card needs no day arithmetic.
export async function listTeamExits(actor: HrActor, _now: Date = new Date()): Promise<{ items: HrTeamExitItem[] }> {
  if (!validId(actor.id) || !(await isHrmsModuleOn("offboarding"))) return { items: [] };
  const me = await activeHuman(prisma, actor.id);
  if (!me) return { items: [] };
  const reports = (
    await prisma.user.findMany({ where: { managerId: me.id, deletedAt: null, ...EMPLOYEE_WHERE }, select: { id: true }, orderBy: { id: "asc" }, take: REPORTS_MAX })
  ).filter((r) => !sameUserId(r.id, me.id));
  if (reports.length === 0) return { items: [] };
  const rows = await prisma.hrExit.findMany({
    where: { userId: { in: reports.map((r) => r.id) }, status: { in: OPEN_STATUSES } },
    select: EXIT_SELECT,
    orderBy: [{ proposedLastDay: "asc" }, { id: "asc" }]
  });
  const refs = await exitPersonRefs(prisma, rows.map((r) => r.userId));
  return { items: rows.flatMap((r) => (refs.has(r.userId.toLowerCase()) ? [hrTeamExitItemOf(r, refs.get(r.userId.toLowerCase())!)] : [])) };
}

/** D4: the subject's CURRENT manager (an active human, not the subject) records "Accepted by the manager" on a SUBMITTED
 *  resignation (offboarding on). Anyone else -> 404 HR_EXIT_NOT_FOUND; the subject -> 403 HR_EXIT_SELF; already accepted -> 409. */
export async function managerAcceptExit(actor: HrActor, exitId: string, now: Date = new Date()): Promise<HrTeamExitItem> {
  await assertHrmsModuleEnabled("offboarding");
  if (!validId(exitId) || !validId(actor.id)) throw hrExitNotFound();
  const found = await prisma.hrExit.findUnique({ where: { id: exitId }, select: EXIT_SELECT });
  if (!found) throw hrExitNotFound();
  if (sameUserId(actor.id, found.userId)) throw selfExit();
  const subject = await prisma.user.findUnique({ where: { id: found.userId }, select: { id: true, managerId: true } });
  const managerId = subject ? await activeManagerId(prisma, subject) : null;
  if (managerId === null || !sameUserId(managerId, actor.id)) throw hrExitNotFound();
  assertTransition(found.status, "manager_accept");
  if (found.managerAcceptedAt !== null) throw hrExitDecided();

  const item = await exitTransaction({ subjectId: found.userId, actorId: managerId, exitId: found.id }, async (tx, exit) => {
    // Re-read under the subject's lock: a manager change committed first wins (the new manager accepts).
    const lockedSubject = await tx.user.findUnique({ where: { id: found.userId }, select: { id: true, managerId: true } });
    const current = lockedSubject ? await activeManagerId(tx, lockedSubject) : null;
    if (current === null || !sameUserId(current, managerId)) throw hrExitNotFound();
    assertTransition(exit!.status, "manager_accept");
    if (exit!.managerAcceptedAt !== null) throw hrExitDecided();
    await tx.hrExit.update({ where: { id: found.id }, data: { managerAcceptedAt: now, managerAcceptedById: managerId } });
    await auditTx(tx, managerId, "hr.exit_manager_accepted", HR_EXIT_ENTITY, found.id, { exitId: found.id, subjectUserId: found.userId }, ipOf(actor));
    const row = await reread(tx, found.id);
    const refs = await exitPersonRefs(tx, [row.userId]);
    return hrTeamExitItemOf(row, refs.get(row.userId.toLowerCase())!);
  });
  return item;
}

/* ------------------------------------------------------------------ *
 * HR reads (hr:view; no module gate: 4a D12)
 * ------------------------------------------------------------------ */

const TABS: Record<HrExitListView, { statuses: HrExitStatus[]; field: "proposedLastDay" | "createdAt"; dir: "asc" | "desc" }> = {
  open: { statuses: OPEN_STATUSES, field: "proposedLastDay", dir: "asc" },
  left: { statuses: ["COMPLETED"], field: "createdAt", dir: "desc" },
  withdrawn: { statuses: ["WITHDRAWN"], field: "createdAt", dir: "desc" }
};

/** hr:view (else 403 HR_EXIT_FORBIDDEN). Open (by proposed last day), Left and Withdrawn (newest first); 25 a page; a cursor
 *  naming no row of the list -> 422 HR_CURSOR_INVALID. D5: the caller's own exit is OMITTED (never a blank row). */
export async function listHrExits(actor: HrActor, query: unknown, now: Date = new Date()): Promise<HrExitsPage> {
  if (!holds(actor, permissions.HR_VIEW)) throw forbidden();
  const q = listQuerySchema.parse(query ?? {});
  const tab = TABS[q.view ?? "open"];
  const base: Prisma.HrExitWhereInput = { status: { in: tab.statuses }, NOT: { userId: actor.id } };
  const filters: Prisma.HrExitWhereInput[] = [base];
  if (q.cursor !== undefined) {
    const at = await prisma.hrExit.findFirst({ where: { AND: [base, { id: q.cursor }] }, select: { id: true, proposedLastDay: true, createdAt: true } });
    if (!at) throw cursorInvalid();
    const beyond = tab.dir === "asc" ? "gt" : "lt";
    const value = at[tab.field];
    filters.push({ OR: [{ [tab.field]: { [beyond]: value } }, { [tab.field]: value, id: { [beyond]: at.id } }] });
  }
  const rows = await prisma.hrExit.findMany({
    where: { AND: filters },
    select: EXIT_SELECT,
    orderBy: [{ [tab.field]: tab.dir }, { id: tab.dir }],
    take: PAGE_SIZE + 1
  });
  const page = rows.slice(0, PAGE_SIZE);
  return { items: await hrExitSummaries(prisma, page, now), nextCursor: rows.length > PAGE_SIZE ? page[page.length - 1].id : null };
}

/** hr:view. Unknown, or the caller's own (D5) -> 404 HR_EXIT_NOT_FOUND. The only HR reader of the reason and the interview. */
export async function getHrExit(actor: HrActor, exitId: string, now: Date = new Date()): Promise<HrExitView> {
  if (!holds(actor, permissions.HR_VIEW) || !validId(exitId)) throw hrExitNotFound();
  const exit = await prisma.hrExit.findUnique({ where: { id: exitId }, select: EXIT_SELECT });
  if (!exit || sameUserId(actor.id, exit.userId)) throw hrExitNotFound();
  return hrExitViewOf(prisma, actor, exit, now);
}

/**
 * Plan 8 R1: one person's exit for People's person page (hr:view, else 403 HR_EXIT_FORBIDDEN; the route gates first). Their open
 * exit (SUBMITTED or ACCEPTED), else their newest COMPLETED one (the Left tab's order); a WITHDRAWN exit is never returned. The
 * caller's own id, compared on the route id AND on the loaded row's id (the id column's collation folds case and pads trailing
 * spaces), is { exit: null }: the same shape as "no exit", so an hr:view holder never learns of their own exit here (plan 6 D5).
 * An unknown person is { exit: null } too. A summary only: never a reason or an interview.
 */
export async function getHrExitByPerson(actor: HrActor, userId: string, now: Date = new Date()): Promise<{ exit: HrExitSummary | null }> {
  if (!holds(actor, permissions.HR_VIEW)) throw forbidden();
  const none = { exit: null };
  if (!validId(userId) || sameUserId(actor.id, userId)) return none;
  const open = await openExitOf(prisma, userId);
  const row =
    open ??
    (await prisma.hrExit.findFirst({
      where: { userId, status: "COMPLETED" },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      select: EXIT_SELECT
    }));
  if (!row || sameUserId(actor.id, row.userId)) return none;
  const [summary] = await hrExitSummaries(prisma, [row], now);
  return { exit: summary };
}

/* ------------------------------------------------------------------ *
 * HR writes (hr:manage; offboarding on)
 * ------------------------------------------------------------------ */

/** D2, D3: HR records a resignation handed in on paper (hr:manage, not self). submittedOn up to 30 days back is the notice start;
 *  SUBMITTED, recordedById = HR; audit hr.exit_recorded; after the commit the "submitted" notice. */
export async function recordResignation(actor: HrActor, userId: string, body: unknown, now: Date = new Date()): Promise<HrExitView> {
  requireManage(actor);
  const input = hrExitRecordSchema.parse(body);
  await assertHrmsModuleEnabled("offboarding");
  if (!validId(userId)) throw personNotFound();
  if (sameUserId(actor.id, userId)) throw selfExit();
  const subject = await activeHuman(prisma, userId);
  if (!subject) throw personNotFound();
  // Again on the LOADED row's id (Task 6 review): the id column's collation pads trailing spaces and folds width, so a route id
  // that differs from yours can still find your own row.
  if (sameUserId(actor.id, subject.id)) throw selfExit();
  assertEmployee(subject);
  if (await isOnlyActiveSuperAdmin(subject.id)) throw lastSuperAdmin();
  const today = hrExitToday(now);
  assertHrExitSubmittedOn(input.submittedOn, today);
  assertHrExitLastDay(input.proposedLastDay, today);
  if (await openExitOf(prisma, subject.id)) throw hrExitOpen();
  if (await pendingExitCreatingRequest(prisma, subject.id, now)) throw requestPending();
  const actorId = await canonicalActorId(actor);
  const noticeDays = await noticeDaysFor(subject);
  const exitId = randomUUID();
  const reasonEnc = sealExitReason(exitId, input.reason);
  const view = await exitTransaction({ subjectId: subject.id, actorId }, async (tx) => {
    await assertMayOpenExit(tx, subject.id, now);
    await createResignationTx(tx, {
      id: exitId,
      userId: subject.id,
      submittedOn: input.submittedOn,
      submittedById: subject.id,
      recordedById: actorId,
      noticeDays,
      proposedLastDay: input.proposedLastDay,
      reasonEnc
    });
    await auditTx(tx, actorId, "hr.exit_recorded", HR_EXIT_ENTITY, exitId, { exitId, subjectUserId: subject.id, type: "RESIGNATION" }, ipOf(actor));
    return hrExitViewOf(tx, actor, await reread(tx, exitId), now);
  });
  runInBackground(noticeHrExit("submitted", exitId, actorId), NOTICE_TAG);
  return view;
}

/** D3, D4: HR accepts a SUBMITTED resignation with its last day. A day before the policy day -> 409 HR_EXIT_NOTICE_SHORT; an active
 *  manager who has not accepted, without `withoutManager` -> 409 HR_EXIT_MANAGER_PENDING. Writes User.lastWorkingDate; audit
 *  hr.exit_accepted { managerAccepted }; after the commit ensureExitChecklist and the "accepted" notice. */
export async function acceptExit(actor: HrActor, exitId: string, body: unknown, now: Date = new Date()): Promise<HrExitView> {
  requireManage(actor);
  const input = hrExitAcceptSchema.parse(body);
  await assertHrmsModuleEnabled("offboarding");
  const found = await exitForHrWrite(actor, exitId);
  assertTransition(found.status, "accept");
  assertHrExitLastDay(input.lastWorkingDate, hrExitToday(now));
  if (hrExitCutsNotice(input.lastWorkingDate, dayOrNull(found.policyLastDay))) throw noticeShort();
  // The person must still be an active, counted human (deactivated, deleted or an agent since: 404).
  const subject = await activeHuman(prisma, found.userId);
  if (!subject) throw personNotFound();
  if (found.managerAcceptedAt === null && !input.withoutManager && (await activeManagerId(prisma, subject)) !== null) throw managerPending();
  const actorId = await canonicalActorId(actor);

  const view = await exitTransaction({ subjectId: found.userId, actorId, exitId: found.id }, async (tx, exit) => {
    assertTransition(exit!.status, "accept");
    if (hrExitCutsNotice(input.lastWorkingDate, dayOrNull(exit!.policyLastDay))) throw noticeShort();
    const locked = await activeHuman(tx, found.userId);
    if (!locked) throw personNotFound();
    const managerAccepted = exit!.managerAcceptedAt !== null;
    const hasManager = (await activeManagerId(tx, locked)) !== null;
    if (hasManager && !managerAccepted && !input.withoutManager) throw managerPending();
    await acceptSubmittedExitTx(tx, found.id, {
      lastWorkingDate: input.lastWorkingDate,
      acceptedById: actorId,
      requestId: null,
      // D6: the acceptance sets it; null ("not set", the schema's default) clears it.
      rehireEligible: input.rehireEligible,
      expectUserId: found.userId
    });
    await auditTx(
      tx,
      actorId,
      "hr.exit_accepted",
      HR_EXIT_ENTITY,
      found.id,
      { exitId: found.id, subjectUserId: found.userId, type: exit!.type, managerAccepted },
      ipOf(actor)
    );
    return hrExitViewOf(tx, actor, await reread(tx, found.id), now);
  });
  runInBackground(ensureExitChecklist(found.id).then(() => ensureExitClearance(found.id)), CHECKLIST_TAG);
  runInBackground(noticeHrExit("accepted", found.id, actorId), NOTICE_TAG);
  return view;
}

/** D4: HR withdraws a SUBMITTED resignation (not self). Audit hr.exit_withdrawn; after the commit the "withdrawn" notice. */
export async function withdrawExit(actor: HrActor, exitId: string, now: Date = new Date()): Promise<HrExitView> {
  requireManage(actor);
  await assertHrmsModuleEnabled("offboarding");
  const found = await exitForHrWrite(actor, exitId);
  assertTransition(found.status, "withdraw");
  const actorId = await canonicalActorId(actor);
  const view = await exitTransaction({ subjectId: found.userId, actorId, exitId: found.id }, async (tx, exit) => {
    assertTransition(exit!.status, "withdraw");
    await tx.hrExit.update({ where: { id: found.id }, data: { status: "WITHDRAWN", openKey: null, withdrawnAt: now, withdrawnById: actorId } });
    await auditTx(tx, actorId, "hr.exit_withdrawn", HR_EXIT_ENTITY, found.id, { exitId: found.id, subjectUserId: found.userId }, ipOf(actor));
    return hrExitViewOf(tx, actor, await reread(tx, found.id), now);
  });
  runInBackground(noticeHrExit("withdrawn", found.id, actorId), NOTICE_TAG);
  return view;
}

/** D4: an ACCEPTED exit undone on or before its last day. A resignation: hr:manage; an HR-initiated exit: hr:approve and not its
 *  maker (403 HR_EXIT_FORBIDDEN). WITHDRAWN; User.lastWorkingDate cleared only while it equals the exit's day; audit
 *  hr.exit_rescinded; after the commit the exit checklist is cancelled and the "rescinded" notice goes. */
export async function rescindExit(actor: HrActor, exitId: string, now: Date = new Date()): Promise<HrExitView> {
  await assertHrmsModuleEnabled("offboarding");
  const found = await exitForHrWrite(actor, exitId);
  const mayRescind = (row: ExitRow) =>
    row.type === "RESIGNATION" ? holds(actor, permissions.HR_MANAGE) : holds(actor, permissions.HR_APPROVE) && !(row.makerId !== null && sameUserId(actor.id, row.makerId));
  if (!mayRescind(found)) throw forbidden();
  const today = hrExitToday(now);
  const beforeLastDay = (row: ExitRow) => row.lastWorkingDate !== null && exitDayKey(row.lastWorkingDate) >= today;
  assertTransition(found.status, "rescind");
  if (!beforeLastDay(found)) throw hrExitDecided();
  const actorId = await canonicalActorId(actor);

  const view = await exitTransaction({ subjectId: found.userId, actorId, exitId: found.id }, async (tx, exit) => {
    assertTransition(exit!.status, "rescind");
    if (!beforeLastDay(exit!)) throw hrExitDecided();
    if (!mayRescind(exit!)) throw forbidden();
    await tx.hrExit.update({ where: { id: found.id }, data: { status: "WITHDRAWN", openKey: null, withdrawnAt: now, withdrawnById: actorId } });
    // D3: clear the mirror only while it still says this exit's day (someone may have edited it since).
    const user = await tx.user.findUnique({ where: { id: found.userId }, select: { lastWorkingDate: true } });
    if (user?.lastWorkingDate && exitDayKey(user.lastWorkingDate) === exitDayKey(exit!.lastWorkingDate!)) {
      await tx.user.update({ where: { id: found.userId }, data: { lastWorkingDate: null } });
    }
    await auditTx(tx, actorId, "hr.exit_rescinded", HR_EXIT_ENTITY, found.id, { exitId: found.id, subjectUserId: found.userId, type: exit!.type }, ipOf(actor));
    return hrExitViewOf(tx, actor, await reread(tx, found.id), now);
  });
  runInBackground(cancelExitChecklist(found.id), CHECKLIST_TAG);
  runInBackground(noticeHrExit("rescinded", found.id, actorId), NOTICE_TAG);
  return view;
}

/** Plan 6 D11: an exit whose details the retention erase removed takes no interview and no hand-off (409 HR_EXIT_DECIDED). */
function assertNotErased(row: ExitRow): void {
  if (row.erasedAt) throw hrExitDecided();
}

/** D6: HR records (or replaces) the exit interview while the exit is not WITHDRAWN or erased (hr:manage, not self). Sealed as one
 *  JSON; rehireEligible written when given; audit hr.exit_interview_recorded { exitId, subjectUserId } only. No notice. */
export async function recordExitInterview(actor: HrActor, exitId: string, body: unknown): Promise<HrExitView> {
  requireManage(actor);
  const { answers, rehireEligible } = parseHrExitInterviewBody(body);
  await assertHrmsModuleEnabled("offboarding");
  const found = await exitForHrWrite(actor, exitId);
  assertTransition(found.status, "interview");
  assertNotErased(found);
  const actorId = await canonicalActorId(actor);
  const sealed = sealExitInterview(found.id, answers);
  const now = new Date();
  return exitTransaction({ subjectId: found.userId, actorId, exitId: found.id }, async (tx, exit) => {
    // Plan 8 R4: under the subject's lock (held by exitTransaction), the person, then the exit row.
    await assertHrUserNotErased(tx, exit!.userId);
    assertTransition(exit!.status, "interview");
    assertNotErased(exit!);
    await tx.hrExit.update({
      where: { id: found.id },
      data: { interviewEnc: sealed, interviewAt: now, interviewById: actorId, ...(rehireEligible === undefined ? {} : { rehireEligible }) }
    });
    await auditTx(tx, actorId, "hr.exit_interview_recorded", HR_EXIT_ENTITY, found.id, { exitId: found.id, subjectUserId: found.userId }, ipOf(actor));
    return hrExitViewOf(tx, actor, await reread(tx, found.id), now);
  });
}

/** D7: HR marks "F&F inputs handed off" on an ACCEPTED or COMPLETED exit (hr:manage, not self); once (409 HR_EXIT_DECIDED after).
 *  The FNF_SIGNOFF request (Task 3) then needs a checker. Audit hr.exit_fnf_handed_off. */
export async function handOffExitFnf(actor: HrActor, exitId: string): Promise<HrExitView> {
  requireManage(actor);
  await assertHrmsModuleEnabled("offboarding");
  const found = await exitForHrWrite(actor, exitId);
  assertTransition(found.status, "fnf_handoff");
  assertNotErased(found);
  if (found.fnfStatus !== "PENDING") throw hrExitDecided();
  const actorId = await canonicalActorId(actor);
  const now = new Date();
  return exitTransaction({ subjectId: found.userId, actorId, exitId: found.id }, async (tx, exit) => {
    // Plan 8 R4: under the subject's lock (held by exitTransaction), the person, then the exit row.
    await assertHrUserNotErased(tx, exit!.userId);
    assertTransition(exit!.status, "fnf_handoff");
    assertNotErased(exit!);
    if (exit!.fnfStatus !== "PENDING") throw hrExitDecided();
    await tx.hrExit.update({ where: { id: found.id }, data: { fnfStatus: "HANDED_OFF", fnfHandedOffAt: now, fnfHandedOffById: actorId } });
    await auditTx(tx, actorId, "hr.exit_fnf_handed_off", HR_EXIT_ENTITY, found.id, { exitId: found.id, subjectUserId: found.userId }, ipOf(actor));
    return hrExitViewOf(tx, actor, await reread(tx, found.id), now);
  });
}
