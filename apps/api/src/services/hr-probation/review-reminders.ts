/**
 * HRMS phase 5: the daily probation review reminders (spec 3.7, 3.11; plan 5 D2, D11, D12; Review Focus 3), run per
 * org by workers/hr-probation-review.worker.ts at 08:45 server time.
 *
 * THE RULES:
 *   - Per org it does NOTHING (not even a read) unless probationNeedsRequest(): People (HR) core on AND probation on.
 *   - It reads the people the probation list reads (not deactivated, not an agent, not confirmed, with a join or end
 *     date; at most PEOPLE_MAX), and for each, the D2 schedule on the SERVER zone's today.
 *   - Each checkpoint that is OPEN or OVERDUE with NO stored row (matched by checkpointDays alone, as the review
 *     views match them) is CLAIMED by inserting HrProbationReview { status PENDING, remindedAt: now }. The unique
 *     (userId, checkpointDays) key makes the claim: a P2002 means another run (or a submit) got there first, and
 *     nothing is sent. Missed, upcoming and submitted reviews are never claimed.
 *   - ONCE PER CHECKPOINT, EVER: a row that exists is never reminded again (the manager's card shows it). Claimed
 *     BEFORE the notice: a lost notice is better than a repeated one.
 *   - WHO IS TOLD (D11): the person's active manager; with none, the HR digest recipients (hr:manage + hr:view in
 *     one role), never the person themselves. A checkpoint with nobody to tell is not claimed, so it is reminded
 *     once someone can act.
 *   - LEAVERS (plan 6 D7): a person with an open exit (SUBMITTED or ACCEPTED) is skipped: nothing is claimed or sent.
 *   - BOUNDED: at most NOTICES_MAX notice ATTEMPTS per org per run (a failed send still counts: the cap bounds the
 *     work and the mail volume, not the successes); the rest wait for the next day. The run's first claim always goes
 *     through, even when its recipients alone pass the cap, so a large HR fallback set cannot stall every run. A
 *     failing person is logged by id and error code and skipped. Locks: one autocommit INSERT per claim, holding no other lock.
 */
import { hrProbationReviewLabel } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { errorCodeOf } from "../../utils/error-code.js";
import { forEachInOrder } from "../../utils/in-order.js";
import { sameUserId } from "../hr-change/eligibility.js";
import { HR_CHECKLIST_ACTIVE_HUMAN_WHERE } from "../hr-checklists/checklist-rules.js";
import { loadHrDigestRecipients } from "../hr-recipients.js";
import { probationNeedsRequest } from "./probation-access.js";
import { hrProbationCheckpointState, hrProbationDayLabel, type HrProbationScheduledReview } from "./review-rules.js";
import {
  PROBATION_PERSON_SELECT,
  TRACKED_PROBATION_WHERE,
  hrProbationToday,
  loadProbationReviewSettings,
  probationScheduleOf,
  sendProbationReviewNotice,
  type ProbationNoticeCopy,
  type ProbationPersonRow,
  type ProbationReviewSettings
} from "./review.service.js";

const LOG = "[hr-probation-review]";
/** The people read per org per run (as the 7.6 probation reminder). */
const PEOPLE_MAX = 5000;
/** D12: notices per org per run; the rest go the next day. */
export const HR_PROBATION_REMINDER_NOTICES_MAX = 500;

type Person = { id: string; name: string };

export interface HrProbationReminderCounts {
  claimed: number;
  notices: number;
}

const lower = (id: string) => id.toLowerCase();
const atDay = (day: string) => new Date(`${day}T00:00:00.000Z`);

/** D11: the due notice, to the manager (My team) or to HR (the probation view). */
function dueCopy(person: Person, review: HrProbationScheduledReview, toManager: boolean): ProbationNoticeCopy {
  const label = hrProbationReviewLabel(review.checkpointDays, review.final);
  const due = `${person.name}'s ${label} is due by ${hrProbationDayLabel(review.dueOn)}.`;
  return toManager
    ? { title: `${person.name}'s ${label} is due`, body: `${due} Write it from My team.`, link: "/app/team#probation-reviews", emailPath: "/app/team" }
    : {
        title: `${person.name}'s ${label} is due`,
        body: `${due} Write it from Attendance > Organisation > Probation.`,
        link: "/app/attendance/org?view=probation",
        emailPath: "/app/attendance/org"
      };
}

/** The claim (D12): true when this run inserted the PENDING row; false on a P2002 (someone else did). Other errors propagate. */
async function claim(userId: string, review: HrProbationScheduledReview, now: Date): Promise<boolean> {
  try {
    await prisma.hrProbationReview.create({
      data: { userId, checkpointDays: review.checkpointDays, dueOn: atDay(review.dueOn), final: review.final, status: "PENDING", remindedAt: now },
      select: { id: true }
    });
    return true;
  } catch (error) {
    if ((error as { code?: unknown } | null)?.code === "P2002") return false;
    throw error;
  }
}

interface RunState {
  readonly now: Date;
  readonly today: string;
  readonly settings: ProbationReviewSettings;
  /** `${lower(userId)}:${checkpointDays}` of every stored row. */
  readonly taken: ReadonlySet<string>;
  /** Active managers by lower-cased id. */
  readonly managers: ReadonlyMap<string, Person>;
  hr: Person[] | null;
  counts: HrProbationReminderCounts;
  /** Notices dispatched this run, sent or failed: what the cap counts. */
  attempts: number;
  full: boolean;
}

async function recipientsFor(person: ProbationPersonRow, run: RunState): Promise<{ to: Person[]; toManager: boolean }> {
  const manager = person.managerId === null ? undefined : run.managers.get(lower(person.managerId));
  if (manager !== undefined && !sameUserId(manager.id, person.id)) return { to: [manager], toManager: true };
  run.hr ??= await loadHrDigestRecipients();
  return { to: run.hr.filter((r) => !sameUserId(r.id, person.id)), toManager: false };
}

/** One person's due, unclaimed checkpoints: claimed and announced, within the run's notice budget. */
async function remindPerson(person: ProbationPersonRow, run: RunState): Promise<void> {
  const due = probationScheduleOf(person, run.settings, run.today).filter((review) => {
    if (run.taken.has(`${lower(person.id)}:${review.checkpointDays}`)) return false;
    const state = hrProbationCheckpointState(review, run.today, false);
    return state === "open" || state === "overdue";
  });
  if (due.length === 0) return;
  const { to, toManager } = await recipientsFor(person, run);
  if (to.length === 0) return;
  await forEachInOrder(due, async (review) => {
    if (run.full) return;
    // The run's first claim always goes through (attempts 0), whatever the size of its recipient set.
    if (run.attempts > 0 && run.attempts + to.length > HR_PROBATION_REMINDER_NOTICES_MAX) {
      run.full = true;
      return;
    }
    if (!(await claim(person.id, review, run.now))) return;
    run.counts.claimed += 1;
    run.attempts += to.length;
    const copy = dueCopy(person, review, toManager);
    await forEachInOrder(to, async (recipient) => {
      if (await sendProbationReviewNotice(recipient, copy, person.id)) run.counts.notices += 1;
    });
  });
}

/** Plan 6 D7: people with an open exit (SUBMITTED or ACCEPTED) are leaving, so their reviews are not chased. One query. */
async function withoutLeavers(people: ProbationPersonRow[]): Promise<ProbationPersonRow[]> {
  if (people.length === 0) return people;
  const open = await prisma.hrExit.findMany({ where: { userId: { in: people.map((p) => p.id) }, status: { in: ["SUBMITTED", "ACCEPTED"] } }, select: { userId: true } });
  const leaving = new Set(open.map((e) => lower(e.userId)));
  return people.filter((p) => !leaving.has(lower(p.id)));
}

/** D12. Per org: a no-op unless probationNeedsRequest(). Returns counts; never throws for one person. */
export async function runHrProbationReviewReminders(now: Date = new Date()): Promise<HrProbationReminderCounts> {
  if (!(await probationNeedsRequest())) return { claimed: 0, notices: 0 };
  const tracked = await prisma.user.findMany({ where: TRACKED_PROBATION_WHERE, select: PROBATION_PERSON_SELECT, orderBy: { id: "asc" }, take: PEOPLE_MAX });
  const people = await withoutLeavers(tracked);
  if (people.length === 0) return { claimed: 0, notices: 0 };

  const settings = await loadProbationReviewSettings();
  const rows = await prisma.hrProbationReview.findMany({ where: { userId: { in: people.map((p) => p.id) } }, select: { userId: true, checkpointDays: true } });
  const managerIds = [...new Set(people.flatMap((p) => (p.managerId === null ? [] : [lower(p.managerId)])))];
  const managers =
    managerIds.length === 0
      ? []
      : await prisma.user.findMany({ where: { id: { in: managerIds }, ...HR_CHECKLIST_ACTIVE_HUMAN_WHERE }, select: { id: true, name: true } });
  const run: RunState = {
    now,
    today: hrProbationToday(now),
    settings,
    taken: new Set(rows.map((r) => `${lower(r.userId)}:${r.checkpointDays}`)),
    managers: new Map(managers.map((m) => [lower(m.id), m])),
    hr: null,
    counts: { claimed: 0, notices: 0 },
    attempts: 0,
    full: false
  };
  await forEachInOrder(people, async (person) => {
    if (run.full) return;
    try {
      await remindPerson(person, run);
    } catch (error) {
      console.error(`${LOG} reminding for person ${person.id} failed: ${errorCodeOf(error)}`);
    }
  });
  return { claimed: run.counts.claimed, notices: run.counts.notices };
}
