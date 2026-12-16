/**
 * HRMS phase 5: probation reviews, the manager's written review at each checkpoint and at the end of probation
 * (spec 3.1, 3.7, 3.11; plan 5 D2-D4, D11, D13, D15).
 *
 * THE SCHEDULE (D2) is computed, never stored: review-rules.ts#hrProbationSchedule over the join date, the end in
 * force (probationState().endDate) and HrmsSettings.probationReviewCheckpoints, on the SERVER zone's today (D15).
 * A stored row (HrProbationReview, one per (person, checkpointDays)) is matched to a scheduled checkpoint by
 * checkpointDays ALONE, whatever its `final` flag: the unique key is (userId, checkpointDays), so after an
 * extension (or a shortened end) a scheduled checkpoint can land on a row written for another one, and the row
 * then answers for it (submitted, never "overdue but refused"). A SUBMITTED row that matches no checkpoint is
 * history (the old final with its EXTEND). A PENDING row that matches none (the worker's claim of an old final)
 * is ignored.
 *
 * THE RECORD (D3): a rating (1-5), a recommendation (CONFIRM | EXTEND | TERMINATE, advisory: HR decides), and
 * optional strengths and improvements (improvements required for EXTEND and TERMINATE). FINAL once submitted: no
 * edit, no delete. A second submit for a checkpoint is 409 HR_PROBATION_REVIEW_EXISTS.
 *
 * WHO WRITES IT (assignment, spec 3.1, never a permission): the person's CURRENT manager (User.managerId names
 * the actor, an active human). When the person has no active manager, a holder of hr:manage AND hr:view. Never
 * the subject. An HR person whose report has an active manager gets 403 HR_PROBATION_REVIEW_FORBIDDEN.
 *
 * WHO READS IT (D4): hr:view holders and the person's current (active) manager. Nobody else, the subject
 * included (in v1, even one who holds hr:view): 404 HR_PERSON_NOT_FOUND, the same as an unknown id. strengths and
 * improvements are HR free text (TENANT_CLIENT_OMIT): they are named in a select in THIS file only, and never
 * reach an audit row, a log line, a notice, an email, an error or an AI prompt.
 *
 * LOCKS (D13): a submit takes NO User lock. Plain reads of the subject and the manager, then one READ COMMITTED
 * transaction: the review row (a conditional PENDING -> SUBMITTED update, else an insert), then the audit insert
 * (whose FK share lock on the actor comes last). It never locks a User row FOR UPDATE, so it cannot cycle with
 * confirm or the change engine. A P2002 (the worker's claim, or another submit, landed in between) is retried
 * once, then 409 HR_PROBATION_REVIEW_EXISTS; a PENDING claim seen by the existence check (it committed after the
 * update missed) takes the same single retry, then 409 HR_REQUEST_BUSY, never a false "already submitted"; lock
 * contention is 409 HR_REQUEST_BUSY, never a 500. A manager
 * change committed while a submit runs is an accepted residual: the review is by the manager of the moment.
 *
 * NOTICES (D11) go after the commit, through runInBackground, and never throw.
 */
import type { Prisma } from "@prisma/client";
import {
  hrProbationReviewLabel,
  hrProbationReviewSubmitSchema,
  permissions,
  type HrMyProbationReviewItem,
  type HrMyProbationReviews,
  type HrPersonRef,
  type HrProbationCheckpointState,
  type HrProbationCheckpointView,
  type HrProbationPersonView,
  type HrProbationReviewInput,
  type HrProbationReviewView
} from "@timesheet/shared";
import { serverTimezone } from "../../config/env.js";
import { prisma } from "../../config/prisma.js";
import { AppError } from "../../middleware/error.js";
import { errorCodeOf } from "../../utils/error-code.js";
import { forEachInOrder } from "../../utils/in-order.js";
import { runInBackground } from "../../utils/run-in-background.js";
import { todayKeyFor } from "../attendance-day-status.js";
import { getAttendanceSettings } from "../attendance-settings.service.js";
import { auditTx } from "../audit.service.js";
import { sameUserId } from "../hr-change/eligibility.js";
import { HR_TX_OPTIONS, isHrLockContention } from "../hr-change/hr-change.service.js";
import type { HrActor } from "../hr-change/registry.js";
import { HR_CHECKLIST_ACTIVE_HUMAN_WHERE } from "../hr-checklists/checklist-rules.js";
import { loadHrDigestRecipients } from "../hr-recipients.js";
import { assertHrmsModuleEnabled, getHrmsSettings } from "../hrms-settings.service.js";
import { templates } from "../mail-templates.js";
import { dispatchNotification, type NotificationCategory } from "../notify.service.js";
import { COUNTED_PEOPLE } from "../people-visibility.service.js";
import { assertProbationOn, isProbationOn, probationState } from "../probation.service.js";
import { hasOpenHrExit, mayManageProbation, pendingProbationDecisionUserIds, pendingProbationExtensionUserIds, probationNeedsRequest } from "./probation-access.js";
import { hrProbationCheckpointState, hrProbationDaysToDue, hrProbationSchedule, type HrProbationScheduledReview } from "./review-rules.js";
import { isFinalReviewMissing } from "./final-review-gate.js";

const LOG = "[hr-probation-review]";
const CATEGORY = "hr.probation_reminder" satisfies NotificationCategory;
/** The template key every probation notice shares (D16: no new mail template). */
const TEMPLATE_KEY = "hr.probation";
const USER_ID_MAX = 191;
/** The manager's card reads at most this many direct reports. */
const REPORTS_MAX = 500;
/** D3: the states a review may be written in. "missed" too: off the card and the reminders, still writable. */
const WRITABLE: ReadonlySet<HrProbationCheckpointState> = new Set(["open", "overdue", "missed"]);
const HR_PROBATION_LINK = "/app/attendance/org?view=probation";

const notFound = () => new AppError(404, "Person not found", { code: "HR_PERSON_NOT_FOUND" });
const exists = () => new AppError(409, "This review was already submitted.", { code: "HR_PROBATION_REVIEW_EXISTS" });
const invalidCheckpoint = () => new AppError(422, "Choose a review from the list.", { code: "HR_PROBATION_CHECKPOINT_INVALID" });
const busy = () => new AppError(409, "Someone else is changing this person's probation. Try again.", { code: "HR_REQUEST_BUSY" });
const holds = (actor: Pick<HrActor, "permissions">, key: string) => actor.permissions.includes(key);
const lower = (id: string) => id.toLowerCase();
/** A @db.Date column as YYYY-MM-DD (Prisma returns it at UTC midnight). */
const dateKey = (d: Date) => d.toISOString().slice(0, 10);
const atDay = (day: string) => new Date(`${day}T00:00:00.000Z`);
/** D15: "today" for reviews is the server zone's day. */
export const hrProbationToday = (now: Date) => todayKeyFor(now, null, serverTimezone);

/* ------------------------------------------------------------------ *
 * The person and their schedule
 * ------------------------------------------------------------------ */

/** What a schedule and a person view need of a User row. Exported for the reminder worker. */
export const PROBATION_PERSON_SELECT = {
  id: true,
  name: true,
  avatarUrl: true,
  status: true,
  joinDate: true,
  probationEndDate: true,
  probationConfirmedAt: true,
  managerId: true
} as const satisfies Prisma.UserSelect;
export type ProbationPersonRow = Prisma.UserGetPayload<{ select: typeof PROBATION_PERSON_SELECT }>;

/** The people whose probation the list and the worker track: not deactivated, not confirmed, with a date. */
export const TRACKED_PROBATION_WHERE: Prisma.UserWhereInput = {
  ...COUNTED_PEOPLE,
  probationConfirmedAt: null,
  OR: [{ joinDate: { not: null } }, { probationEndDate: { not: null } }]
};

/** The settings a schedule needs: the 7.6 probation months and reminder days, and the HR checkpoints. */
export interface ProbationReviewSettings {
  months: number;
  reminderDays: number;
  checkpoints: readonly number[];
}

export async function loadProbationReviewSettings(): Promise<ProbationReviewSettings> {
  const [attendance, hrms] = await Promise.all([getAttendanceSettings(), getHrmsSettings()]);
  return {
    months: Number(attendance.probationMonths ?? 3),
    reminderDays: Number(attendance.probationReminderDays ?? 14),
    checkpoints: hrms.probationReviewCheckpoints
  };
}

/** The 7.6 state on the server's today (the end in force, extended, status, settled). */
function stateOf(person: ProbationPersonRow, settings: ProbationReviewSettings, today: string) {
  return probationState(
    {
      joinDate: person.joinDate ? dateKey(person.joinDate) : null,
      probationEndDate: person.probationEndDate ? dateKey(person.probationEndDate) : null,
      confirmedAt: person.probationConfirmedAt?.toISOString() ?? null
    },
    settings.months,
    today,
    settings.reminderDays
  );
}

/** D2 for one person. A deactivated person has no schedule (their stored reviews still read). */
export function probationScheduleOf(person: ProbationPersonRow, settings: ProbationReviewSettings, today: string): HrProbationScheduledReview[] {
  if (person.status === "INACTIVE") return [];
  const state = stateOf(person, settings, today);
  return hrProbationSchedule(
    {
      joinDate: person.joinDate ? dateKey(person.joinDate) : null,
      endDate: state.endDate,
      confirmed: person.probationConfirmedAt !== null,
      settled: state.settled
    },
    settings.checkpoints
  );
}

/** The subject as the database has them (canonical id), or null for a malformed or unknown id, an agent or a deleted user. */
async function findPerson(userId: unknown): Promise<ProbationPersonRow | null> {
  if (typeof userId !== "string" || userId === "" || userId.length > USER_ID_MAX) return null;
  return prisma.user.findFirst({ where: { id: userId, isAgent: false, deletedAt: null }, select: PROBATION_PERSON_SELECT });
}

const ACTIVE_HUMAN_REF = { id: true, name: true, avatarUrl: true } as const;

/** Who the actor is to this person (D3, D4). `reviewer` is the actor's own row when they may write the review. */
interface ProbationAccess {
  self: boolean;
  mayRead: boolean;
  /** The person's active manager, or null. */
  manager: HrPersonRef | null;
  reviewer: HrPersonRef | null;
}

async function accessOf(actor: HrActor, person: ProbationPersonRow): Promise<ProbationAccess> {
  const self = sameUserId(actor.id, person.id);
  // A person recorded as their own manager has no manager (as the reminder worker reads it): HR writes the review.
  const managerId = person.managerId === null || sameUserId(person.managerId, person.id) ? null : person.managerId;
  const manager = managerId === null ? null : await prisma.user.findFirst({ where: { id: managerId, ...HR_CHECKLIST_ACTIVE_HUMAN_WHERE }, select: ACTIVE_HUMAN_REF });
  const isManager = !self && manager !== null && sameUserId(manager.id, actor.id);
  let reviewer: HrPersonRef | null = null;
  if (isManager) reviewer = manager;
  else if (!self && manager === null && holds(actor, permissions.HR_MANAGE) && holds(actor, permissions.HR_VIEW) && actor.id.length <= USER_ID_MAX) {
    reviewer = await prisma.user.findFirst({ where: { id: actor.id, ...HR_CHECKLIST_ACTIVE_HUMAN_WHERE }, select: ACTIVE_HUMAN_REF });
  }
  return { self, mayRead: !self && (isManager || holds(actor, permissions.HR_VIEW)), manager, reviewer };
}

/* ------------------------------------------------------------------ *
 * Views
 * ------------------------------------------------------------------ */

const REVIEW_SELECT = {
  id: true,
  checkpointDays: true,
  dueOn: true,
  final: true,
  status: true,
  reviewerId: true,
  rating: true,
  recommendation: true,
  // D4: HR free text, omitted by the tenant client. Named here, and in no other select.
  strengths: true,
  improvements: true,
  submittedAt: true
} as const satisfies Prisma.HrProbationReviewSelect;
type ReviewRow = Prisma.HrProbationReviewGetPayload<{ select: typeof REVIEW_SELECT }>;
type SubmittedRow = ReviewRow & { rating: number; recommendation: NonNullable<ReviewRow["recommendation"]>; submittedAt: Date };

const isSubmitted = (row: ReviewRow | undefined): row is SubmittedRow =>
  row?.status === "SUBMITTED" && row.rating !== null && row.recommendation !== null && row.submittedAt !== null;

function reviewViewOf(row: SubmittedRow, refs: ReadonlyMap<string, HrPersonRef>): HrProbationReviewView {
  return {
    id: row.id,
    checkpointDays: row.checkpointDays,
    dueOn: dateKey(row.dueOn),
    final: row.final,
    rating: row.rating,
    recommendation: row.recommendation,
    strengths: row.strengths,
    improvements: row.improvements,
    reviewer: row.reviewerId === null ? null : (refs.get(lower(row.reviewerId)) ?? null),
    submittedAt: row.submittedAt.toISOString()
  };
}

/** The schedule merged with the stored rows, by checkpointDays alone; SUBMITTED rows off the schedule as history; by dueOn. */
function checkpointViews(schedule: readonly HrProbationScheduledReview[], rows: readonly ReviewRow[], today: string, refs: ReadonlyMap<string, HrPersonRef>): HrProbationCheckpointView[] {
  const byDays = new Map(rows.map((r) => [r.checkpointDays, r]));
  const scheduled = new Set(schedule.map((s) => s.checkpointDays));
  const planned = schedule.map((s): HrProbationCheckpointView => {
    const row = byDays.get(s.checkpointDays);
    const submitted = isSubmitted(row);
    return {
      checkpointDays: s.checkpointDays,
      dueOn: s.dueOn,
      final: s.final,
      state: hrProbationCheckpointState(s, today, submitted),
      daysToDue: hrProbationDaysToDue(s.dueOn, today),
      review: submitted ? reviewViewOf(row, refs) : null
    };
  });
  const history = rows
    .filter((r): r is SubmittedRow => isSubmitted(r) && !scheduled.has(r.checkpointDays))
    .map((r): HrProbationCheckpointView => ({
      checkpointDays: r.checkpointDays,
      dueOn: dateKey(r.dueOn),
      final: r.final,
      state: "submitted",
      daysToDue: hrProbationDaysToDue(dateKey(r.dueOn), today),
      review: reviewViewOf(r, refs)
    }));
  return [...planned, ...history].sort((a, b) => a.dueOn.localeCompare(b.dueOn) || a.checkpointDays - b.checkpointDays);
}

async function refsFor(ids: readonly string[]): Promise<Map<string, HrPersonRef>> {
  const unique = [...new Set(ids.map(lower))];
  if (unique.length === 0) return new Map();
  const users = await prisma.user.findMany({ where: { id: { in: unique } }, select: ACTIVE_HUMAN_REF });
  return new Map(users.map((u) => [lower(u.id), u]));
}

async function personViewOf(actor: HrActor, person: ProbationPersonRow, access: ProbationAccess, now: Date): Promise<HrProbationPersonView> {
  const settings = await loadProbationReviewSettings();
  const today = hrProbationToday(now);
  const state = stateOf(person, settings, today);
  const rows = await prisma.hrProbationReview.findMany({ where: { userId: person.id }, select: REVIEW_SELECT });
  const refs = await refsFor(rows.flatMap((r) => (r.reviewerId === null ? [] : [r.reviewerId])));
  const checkpoints = checkpointViews(probationScheduleOf(person, settings, today), rows, today, refs);
  const pendingExtension = [...(await pendingProbationExtensionUserIds([person.id]))].some((id) => sameUserId(id, person.id));
  const needsRequest = await probationNeedsRequest();
  const probationOn = needsRequest || (await isProbationOn());
  // Plan 6 D7: a waiting PROBATION_TERMINATE, or an open exit, blocks a confirm too (as confirmProbation refuses).
  const pendingDecision = [...(await pendingProbationDecisionUserIds([person.id]))].some((id) => sameUserId(id, person.id));
  const leaving = await hasOpenHrExit(person.id);
  const confirmed = person.probationConfirmedAt !== null;
  const extendable = !confirmed && !pendingExtension && !leaving && !access.self;
  // Gap fix C5: a confirm before the extended end needs the extended final review (or an hr:approve override with a reason).
  const finalReviewRequired =
    needsRequest &&
    (await isFinalReviewMissing(prisma, {
      userId: person.id,
      joinDate: person.joinDate ? dateKey(person.joinDate) : null,
      confirmed,
      state,
      checkpoints: settings.checkpoints,
      today
    }));
  return {
    subject: { id: person.id, name: person.name, avatarUrl: person.avatarUrl },
    manager: access.manager,
    joinDate: person.joinDate ? dateKey(person.joinDate) : null,
    endDate: state.endDate,
    extended: state.extended,
    status: state.status,
    checkpoints,
    pendingExtension,
    finalReviewRequired,
    canOverrideFinalReview: finalReviewRequired && mayManageProbation(actor) && holds(actor, permissions.HR_APPROVE) && !access.self,
    can: {
      submit: needsRequest && !confirmed && access.reviewer !== null && checkpoints.some((c) => WRITABLE.has(c.state)),
      requestExtension: needsRequest && extendable && holds(actor, permissions.HR_MANAGE) && state.endDate !== null,
      // Never self: the subject never reads this view (D4), and with People (HR) on confirm refuses a super admin's own too.
      confirm: probationOn && mayManageProbation(actor) && !confirmed && !pendingDecision && !leaving && !access.self
    }
  };
}

/** hr:view, or the current manager (an active human); anyone else, the subject, an unknown id, an agent or a deleted user -> 404
 *  HR_PERSON_NOT_FOUND. The schedule merged with the person's rows (submitted reviews off the schedule included). No module gate on
 *  the read (4a D12): stored reviews still read with People (HR) off. */
export async function getHrProbationPerson(actor: HrActor, userId: string, now: Date = new Date()): Promise<HrProbationPersonView> {
  const person = await findPerson(userId);
  if (!person) throw notFound();
  const access = await accessOf(actor, person);
  if (!access.mayRead) throw notFound();
  return personViewOf(actor, person, access, now);
}

/** Signed in. The actor's current direct reports, each scheduled; items open or overdue and not submitted, by dueOn. [] (never 403)
 *  when People (HR) core or probation is off, or for someone with no reports. One batched read of the reports' review rows. */
export async function listMyProbationReviews(actor: HrActor, now: Date = new Date()): Promise<HrMyProbationReviews> {
  if (!(await probationNeedsRequest())) return { items: [] };
  if (typeof actor.id !== "string" || actor.id === "" || actor.id.length > USER_ID_MAX) return { items: [] };
  const me = await prisma.user.findFirst({ where: { id: actor.id, ...HR_CHECKLIST_ACTIVE_HUMAN_WHERE }, select: { id: true } });
  if (!me) return { items: [] };
  const reports = (
    await prisma.user.findMany({ where: { AND: [TRACKED_PROBATION_WHERE, { managerId: me.id }] }, select: PROBATION_PERSON_SELECT, orderBy: { name: "asc" }, take: REPORTS_MAX })
  ).filter((p) => !sameUserId(p.id, me.id));
  if (reports.length === 0) return { items: [] };
  const settings = await loadProbationReviewSettings();
  const today = hrProbationToday(now);
  const rows = await prisma.hrProbationReview.findMany({
    where: { userId: { in: reports.map((p) => p.id) } },
    select: { userId: true, checkpointDays: true, status: true }
  });
  const submitted = new Set(rows.filter((r) => r.status === "SUBMITTED").map((r) => `${lower(r.userId)}:${r.checkpointDays}`));
  const items = reports.flatMap((person) => {
    const endDate = stateOf(person, settings, today).endDate;
    return probationScheduleOf(person, settings, today).flatMap((s): HrMyProbationReviewItem[] => {
      const state = hrProbationCheckpointState(s, today, submitted.has(`${lower(person.id)}:${s.checkpointDays}`));
      if ((state !== "open" && state !== "overdue") || endDate === null) return [];
      return [
        {
          subject: { id: person.id, name: person.name, avatarUrl: person.avatarUrl },
          checkpointDays: s.checkpointDays,
          dueOn: s.dueOn,
          final: s.final,
          state,
          daysToDue: hrProbationDaysToDue(s.dueOn, today),
          endDate
        }
      ];
    });
  });
  return { items: items.sort((a, b) => a.dueOn.localeCompare(b.dueOn) || a.subject.name.localeCompare(b.subject.name)) };
}

/* ------------------------------------------------------------------ *
 * Submit
 * ------------------------------------------------------------------ */

const isUniqueViolation = (error: unknown) => (error as { code?: unknown } | null)?.code === "P2002";

/** Thrown inside the write transaction (rolling it back) when the existence check finds a PENDING row: the worker's claim
 *  committed after the conditional update missed. Nobody submitted, so it is retried, never reported as "already submitted". */
class ClaimLandedMidWrite extends Error {}

/** The review row: a PENDING row (the worker's claim) flipped to SUBMITTED, else a SUBMITTED insert; then the audit row. dueOn and
 *  final are rewritten from the current schedule (a join-date edit since the claim makes the claimed ones stale). ONE retry, shared:
 *  a P2002 (a claim or another submit landed between the update and the insert; a second is 409 EXISTS) or a PENDING row at the
 *  existence check (a claim landed between the update and the check; a second is 409 BUSY). Only a SUBMITTED row is 409 EXISTS. */
async function writeReview(actor: HrActor, subjectId: string, target: HrProbationScheduledReview, input: HrProbationReviewInput, reviewerId: string, now: Date, retried = false): Promise<string> {
  const where = { userId: subjectId, checkpointDays: target.checkpointDays };
  const data = {
    status: "SUBMITTED" as const,
    dueOn: atDay(target.dueOn),
    final: target.final,
    reviewerId,
    rating: input.rating,
    recommendation: input.recommendation,
    strengths: input.strengths,
    improvements: input.improvements,
    submittedAt: now
  };
  try {
    return await prisma.$transaction(async (tx) => {
      const flipped = await tx.hrProbationReview.updateMany({ where: { ...where, status: "PENDING" }, data });
      let id: string;
      if (flipped.count === 1) {
        const row = await tx.hrProbationReview.findFirst({ where, select: { id: true } });
        if (!row) throw exists();
        id = row.id;
      } else {
        const found = await tx.hrProbationReview.findFirst({ where, select: { status: true } });
        if (found?.status === "PENDING") throw new ClaimLandedMidWrite();
        if (found) throw exists();
        id = (await tx.hrProbationReview.create({ data: { ...where, ...data }, select: { id: true } })).id;
      }
      // Ids and a day count only: never the rating, the recommendation or any text (D14).
      await auditTx(tx, reviewerId, "hr.probation_review_submitted", "HrProbationReview", id, { reviewId: id, subjectUserId: subjectId, checkpointDays: target.checkpointDays }, actor.ip ? { ipAddress: actor.ip } : undefined);
      return id;
    }, HR_TX_OPTIONS);
  } catch (error) {
    const claimLanded = error instanceof ClaimLandedMidWrite;
    if (claimLanded || isUniqueViolation(error)) {
      if (!retried) return writeReview(actor, subjectId, target, input, reviewerId, now, true);
      throw claimLanded ? busy() : exists();
    }
    if (isHrLockContention(error)) throw busy();
    throw error;
  }
}

/** D3. Order: the strict schema -> People (HR) core and probation on -> the person (404 as on read) -> self (403 for an hr:view
 *  holder, else 404) -> who writes (403 HR_PROBATION_REVIEW_FORBIDDEN) -> not confirmed (409) -> a checkpoint of the current schedule
 *  in state open, overdue or missed (422; 409 when already submitted) -> the READ COMMITTED write and audit -> after the commit, the
 *  D11 "submitted" notice. Returns the person view. */
export async function submitHrProbationReview(actor: HrActor, userId: string, body: unknown, now: Date = new Date()): Promise<HrProbationPersonView> {
  const input = hrProbationReviewSubmitSchema.parse(body);
  await assertHrmsModuleEnabled("core");
  await assertProbationOn();
  const person = await findPerson(userId);
  if (!person) throw notFound();
  const access = await accessOf(actor, person);
  if (access.self) {
    if (holds(actor, permissions.HR_VIEW)) throw new AppError(403, "You can't review your own probation.", { code: "HR_PROBATION_SELF_REVIEW" });
    throw notFound();
  }
  if (!access.mayRead) throw notFound();
  if (access.reviewer === null) throw new AppError(403, "Their manager writes this review.", { code: "HR_PROBATION_REVIEW_FORBIDDEN" });
  if (person.probationConfirmedAt !== null) throw new AppError(409, "This person's employment is already confirmed.", { code: "PROBATION_ALREADY_CONFIRMED" });

  const today = hrProbationToday(now);
  const target = probationScheduleOf(person, await loadProbationReviewSettings(), today).find((s) => s.checkpointDays === input.checkpointDays);
  if (!target) throw invalidCheckpoint();
  const stored = await prisma.hrProbationReview.findFirst({ where: { userId: person.id, checkpointDays: target.checkpointDays }, select: { status: true } });
  if (stored?.status === "SUBMITTED") throw exists();
  if (!WRITABLE.has(hrProbationCheckpointState(target, today, false))) throw invalidCheckpoint();

  await writeReview(actor, person.id, target, input, access.reviewer.id, now);
  runInBackground(noticeReviewSubmitted(access.reviewer, person, target), "hr-probation-review");
  return personViewOf(actor, person, access, now);
}

/* ------------------------------------------------------------------ *
 * Notices (D11)
 * ------------------------------------------------------------------ */

export interface ProbationNoticeCopy {
  title: string;
  body: string;
  /** In-app link (may carry a query or a hash). */
  link: string;
  /** The email button's plain /app path. */
  emailPath: string;
}

/** One probation notice (category hr.probation_reminder, BCC-exempt by its prefix; template key hr.probation), in-app and email.
 *  Never throws: a failure is logged by user id and error code only. */
export async function sendProbationReviewNotice(recipient: { id: string; name: string }, copy: ProbationNoticeCopy, subjectUserId: string): Promise<boolean> {
  try {
    await dispatchNotification({
      userId: recipient.id,
      category: CATEGORY,
      title: copy.title,
      body: copy.body,
      link: copy.link,
      metadata: { probationUserId: subjectUserId },
      email: {
        templateKey: TEMPLATE_KEY,
        vars: { name: recipient.name, subject: copy.title, message: copy.body },
        fallback: { subject: copy.title, html: templates.hrNotice({ name: recipient.name, subject: copy.title, message: copy.body, path: copy.emailPath }) }
      }
    });
    return true;
  } catch (error) {
    console.error(`${LOG} a notice to ${recipient.id} failed: ${errorCodeOf(error)}`);
    return false;
  }
}

/** D11: "<reviewer> submitted <name>'s <label>" to the HR digest recipients, minus the reviewer and the subject. Never the rating, the
 *  recommendation or any text. Never throws. */
async function noticeReviewSubmitted(reviewer: { id: string; name: string }, subject: { id: string; name: string }, target: HrProbationScheduledReview): Promise<void> {
  try {
    const recipients = (await loadHrDigestRecipients()).filter((r) => !sameUserId(r.id, reviewer.id) && !sameUserId(r.id, subject.id));
    const copy: ProbationNoticeCopy = {
      title: `${reviewer.name} submitted ${subject.name}'s ${hrProbationReviewLabel(target.checkpointDays, target.final)}`,
      body: "Open Probation to decide what happens next.",
      link: HR_PROBATION_LINK,
      emailPath: "/app/attendance/org"
    };
    await forEachInOrder(recipients, async (r) => {
      await sendProbationReviewNotice(r, copy, subject.id);
    });
  } catch (error) {
    console.error(`${LOG} the submitted notice for ${subject.id} failed: ${errorCodeOf(error)}`);
  }
}
