/**
 * What the performance services share (programme phase 6): the caller, the refusals, the locks and the transaction.
 *
 * LOCK ORDER: HrPerfCycle, HrPerfEntry rows by id, then the sheet, review, feedback and change rows. Tables of other phases are
 * only read. READ COMMITTED: what is read after a lock is the committed state, so every rule is checked again under it.
 */
import { Prisma } from "@prisma/client";
import { permissions, type HrPerfProblem } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { AppError } from "../../middleware/error.js";
import { isUniqueViolation } from "../../utils/unique-index.js";
import { HR_TX_OPTIONS, isHrLockContention } from "../hr-change/hr-change.service.js";
import type { HrHiringActor } from "../hr-approval-requests/approval-requests.service.js";
import { may } from "../hr-approval-requests/views.js";
import { hrPersonRecordErased } from "../hr-erased.js";
import { hrOrgBusy } from "../hr-organisation/org-shared.js";

export type Tx = Prisma.TransactionClient;
export type HrPerfActor = HrHiringActor;

export const mayView = (actor: HrPerfActor) => may(actor, permissions.HR_VIEW);
export const mayManage = (actor: HrPerfActor) => may(actor, permissions.HR_MANAGE);
export const mayConfigure = (actor: HrPerfActor) => may(actor, permissions.HR_CONFIG);

/* ---------- Refusals: fixed sentences, stable codes ---------- */

const refuse = (status: number, code: string, message: string) => new AppError(status, message, { code });

export const perfForbidden = () => new AppError(403, "Forbidden");
export const perfCycleNotFound = () => refuse(404, "HR_PERF_CYCLE_NOT_FOUND", "This review cycle was not found.");
export const perfEntryNotFound = () => refuse(404, "HR_PERF_ENTRY_NOT_FOUND", "This review was not found.");
export const perfRequestNotFound = () => refuse(404, "HR_PERF_REQUEST_NOT_FOUND", "This feedback request was not found.");
export const perfPlanNotFound = () => refuse(404, "HR_PERF_PLAN_NOT_FOUND", "This improvement plan was not found.");
export const perfChanged = () => refuse(409, "HR_PERF_CHANGED", "This changed in the meantime. Load the latest, then try again.");
export const perfSettingsChanged = () => refuse(409, "HR_PERF_SETTINGS_CHANGED", "Somebody else changed these settings. Load the latest, then make your change again.");
export const perfState = (message: string) => refuse(409, "HR_PERF_STATE", message);
export const perfNotStarted = () => refuse(409, "HR_PERF_NOT_STARTED", "This step has not started yet.");
export const perfGoalsNotApproved = () => refuse(409, "HR_PERF_GOALS_NOT_APPROVED", "The goals must be approved first.");
export const perfSelfWaiting = () => refuse(409, "HR_PERF_SELF_WAITING", "Wait for the self review, or until its due date has passed.");
export const perfNothingToRate = () => refuse(409, "HR_PERF_NOTHING_TO_RATE", "There is nothing to rate: goals are left out and no competency applies. Ask HR.");
export const perfChangeWaiting = () => refuse(409, "HR_PERF_CHANGE_WAITING", "A change to the goals is waiting for a decision. Finish that first.");
export const perfNoReviewer = () => refuse(409, "HR_PERF_NO_REVIEWER", "Somebody has no active manager. Choose a reviewer for them.");
export const perfReminded = () => refuse(409, "HR_PERF_REMINDED", "People were already reminded of this step today.");
export const perfInvalid = (message: string) => refuse(422, "HR_PERF_INVALID", message);
export const perfPersonInvalid = () => refuse(422, "HR_PERF_PERSON_INVALID", "Choose an active person who can take this part.");
/** An anonymous round: this person can read the answers (peers.service.ts). */
export const perfReadsAnswers = () => refuse(422, "HR_PERF_PERSON_INVALID", "Somebody you chose can read anonymous feedback as an HR admin, so they cannot be asked for it. Choose another person.");
export const perfLinkInvalid = () => refuse(422, "HR_PERF_LINK_INVALID", "Link a company goal in use, or a project you belong to.");
export const perfOwn = () => refuse(403, "HR_PERF_OWN", "Somebody else has to do this for your own review.");
export const perfNotInPlan = () => refuse(403, "HR_PERF_NOT_IN_PLAN", "Peer feedback, calibration and improvement plans are not included in this plan.");
/** The router answers with `problems` beside the message. */
export const perfIncomplete = (problems: HrPerfProblem[]) => new AppError(422, "Some parts are missing. Fix them, then send it again.", { code: "HR_PERF_INCOMPLETE", details: { problems } });

/* ---------- Transactions and locks ---------- */

/** One write transaction. A loss to lock contention is 409 HR_REQUEST_BUSY; a unique key met is what a lost race looks like. */
export async function perfTransaction<T>(work: (tx: Tx) => Promise<T>, timeout = 15_000): Promise<T> {
  try {
    return await prisma.$transaction(work, { ...HR_TX_OPTIONS, timeout });
  } catch (error) {
    if (isHrLockContention(error)) throw hrOrgBusy();
    if (isUniqueViolation(error)) throw perfChanged();
    throw error;
  }
}

export async function lockCycle(tx: Tx, id: string): Promise<void> {
  await tx.$queryRaw`SELECT id FROM \`HrPerfCycle\` WHERE id = ${id} FOR UPDATE`;
}

/** Entries of one cycle: the cycle in share mode, so publishing, finishing and closing wait for this write, then the rows by id. */
export async function lockEntries(tx: Tx, cycleId: string, entryIds: readonly string[]): Promise<void> {
  await tx.$queryRaw`SELECT id FROM \`HrPerfCycle\` WHERE id = ${cycleId} LOCK IN SHARE MODE`;
  if (entryIds.length === 0) return;
  // The primary key by force: read through another index, the rows would be locked in that index's order.
  await tx.$queryRaw`SELECT id FROM \`HrPerfEntry\` FORCE INDEX (PRIMARY) WHERE id IN (${Prisma.join([...new Set(entryIds)].sort())}) ORDER BY id FOR UPDATE`;
}

/** Nothing is written on an erased record any more (409 HR_PERSON_ERASED). Ask under the lock: the erase takes the same row. */
export function assertNotErased(row: { erasedAt: Date | null }): void {
  if (row.erasedAt !== null) throw hrPersonRecordErased();
}

/**
 * A draft save (D21): the entry's row in share mode, so an erase either has not begun or is done, then the one conditional UPDATE.
 * Drafts of the same entry do not wait for each other. `save` answers how many rows it changed.
 */
export async function saveUnderEntry(entryId: string, save: (tx: Tx) => Promise<{ count: number }>): Promise<void> {
  await perfTransaction(async (tx) => {
    const [row] = await tx.$queryRaw<Array<{ erasedAt: Date | null }>>`SELECT erasedAt FROM \`HrPerfEntry\` WHERE id = ${entryId} LOCK IN SHARE MODE`;
    if (!row) throw perfChanged();
    assertNotErased(row);
    if ((await save(tx)).count === 0) throw perfChanged();
  });
}

export async function lockPlan(tx: Tx, id: string): Promise<void> {
  await tx.$queryRaw`SELECT id FROM \`HrImprovementPlan\` WHERE id = ${id} FOR UPDATE`;
}

/** Raises the versions of everything below an entry, so a draft save that is still on its way cannot land on it any more. */
export async function raiseBelow(tx: Tx, entryIds: readonly string[]): Promise<void> {
  const where = { entryId: { in: [...entryIds] } };
  const version = { increment: 1 };
  await tx.hrPerfSheet.updateMany({ where, data: { version } });
  await tx.hrPerfReview.updateMany({ where, data: { version } });
  await tx.hrPerfPeerRequest.updateMany({ where, data: { version } });
}

export const iso = (at: Date | null): string | null => at?.toISOString() ?? null;
