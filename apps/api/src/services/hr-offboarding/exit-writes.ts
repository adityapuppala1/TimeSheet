/**
 * HRMS phase 6: the three exit writers every path shares (spec 3.8; plan 6 D2, D3, D7, D14). Task 1, real; the signatures
 * are final. Task 2's direct accept and Task 3's handlers (EXIT_INITIATE, PROBATION_TERMINATE, NOTICE_WAIVE, LWD_CHANGE)
 * call these and nothing else writes an accepted exit's day.
 *
 * THE CALLER HOLDS THE D14 LOCKS: the subject's User row FOR UPDATE (lockProfileSubject, or the engine's own lock around a
 * handler's apply) is taken before any of these runs. acceptSubmittedExitTx and setExitLastDayTx then take the HrExit row
 * FOR UPDATE themselves and re-read it under the lock, so a concurrent accept or withdraw is seen, never overwritten: a row
 * no longer in the expected status is 409 HR_EXIT_DECIDED. createAcceptedExitTx relies on the unique openKey instead (one
 * open exit per person, D2): a P2002 on it is 409 HR_EXIT_OPEN.
 *
 * D3: every accepted day is mirrored to User.lastWorkingDate in the SAME transaction (leave encashment already reads it).
 * Programme phase 8 D9: they also write when the final settlement is due, in the same transaction.
 * Days are "YYYY-MM-DD" keys in, DATE columns out (UTC midnight, dateKeyToUtc). The callers validate the day window; these
 * writers do not re-check it.
 */
import type { Prisma } from "@prisma/client";
import type { HrExitType } from "@timesheet/shared";
import { AppError } from "../../middleware/error.js";
import { dateKeyToUtc } from "../../utils/recipient-time.js";
import { sameUserId } from "../hr-change/eligibility.js";
import { movedSettlementColumns, newSettlementColumns } from "../hr-exit-work/due-date.js";
import { hrExitNotFound, hrExitOpenKey } from "./exit-access.js";

/** D2: one open exit per person. */
export const hrExitOpen = (): AppError => new AppError(409, "This person already has an open exit.", { code: "HR_EXIT_OPEN" });
/** D4: the exit was accepted, withdrawn or completed meanwhile. */
export const hrExitDecided = (): AppError => new AppError(409, "This exit was already decided or withdrawn.", { code: "HR_EXIT_DECIDED" });

const DAY_MS = 86_400_000;
const dayKey = (d: Date): string => d.toISOString().slice(0, 10);
const addDays = (day: string, n: number): string => dayKey(new Date(dateKeyToUtc(day).getTime() + n * DAY_MS));

const isUniqueViolation = (error: unknown): boolean => (error as { code?: unknown } | null)?.code === "P2002";

/** The HrExit row FOR UPDATE, then re-read under the lock; unknown is the 404. `expectUserId` (optional, Task 1 review): the
 *  subject whose User row the caller locked; an exit of anyone else is the same 404, so a writer never touches an exit whose
 *  subject it does not hold. */
async function lockExit(
  tx: Prisma.TransactionClient,
  exitId: string,
  expectUserId?: string
): Promise<{ id: string; userId: string; status: string; lastWorkingDate: Date | null; fnfDays: number | null; fnfDayKind: string | null }> {
  await tx.$queryRaw`SELECT id FROM \`HrExit\` WHERE id = ${exitId} FOR UPDATE`;
  const row = await tx.hrExit.findUnique({ where: { id: exitId }, select: { id: true, userId: true, status: true, lastWorkingDate: true, fnfDays: true, fnfDayKind: true } });
  if (!row) throw hrExitNotFound();
  if (expectUserId !== undefined && !sameUserId(row.userId, expectUserId)) throw hrExitNotFound();
  return row;
}

/**
 * An exit created ALREADY ACCEPTED by an approved request (EXIT_INITIATE, PROBATION_TERMINATE; D2, D7): submittedOn is
 * `today`, the maker is the submitter, the checker the acceptor; policyLastDay is today + noticeDays (null with no rule).
 * Writes User.lastWorkingDate. A P2002 on the open key is 409 HR_EXIT_OPEN.
 */
export async function createAcceptedExitTx(
  tx: Prisma.TransactionClient,
  input: {
    userId: string;
    type: HrExitType;
    lastWorkingDate: string;
    noticeDays: number | null;
    rehireEligible: boolean | null;
    makerId: string;
    checkerId: string;
    requestId: string;
    today: string;
  }
): Promise<{ exitId: string }> {
  const lastDay = dateKeyToUtc(input.lastWorkingDate);
  const settlement = await newSettlementColumns(tx, lastDay);
  let exitId: string;
  try {
    const row = await tx.hrExit.create({
      data: {
        userId: input.userId,
        type: input.type,
        status: "ACCEPTED",
        openKey: hrExitOpenKey(input.userId),
        submittedOn: dateKeyToUtc(input.today),
        submittedById: input.makerId,
        noticeDays: input.noticeDays,
        policyLastDay: input.noticeDays === null ? null : dateKeyToUtc(addDays(input.today, input.noticeDays)),
        proposedLastDay: lastDay,
        lastWorkingDate: lastDay,
        acceptedAt: new Date(),
        acceptedById: input.checkerId,
        requestId: input.requestId,
        makerId: input.makerId,
        rehireEligible: input.rehireEligible,
        ...settlement
      },
      select: { id: true }
    });
    exitId = row.id;
  } catch (error) {
    if (isUniqueViolation(error)) throw hrExitOpen();
    throw error;
  }
  await tx.user.update({ where: { id: input.userId }, data: { lastWorkingDate: lastDay } });
  return { exitId };
}

/**
 * A SUBMITTED resignation accepted with its last working day (HR's direct accept, Task 2; NOTICE_WAIVE's apply, Task 3).
 * Re-reads the exit FOR UPDATE; anything but SUBMITTED is 409 HR_EXIT_DECIDED. `rehireEligible` is written only when given.
 * `expectUserId` (optional): the locked subject; an exit of another person is 404 HR_EXIT_NOT_FOUND.
 * Writes User.lastWorkingDate.
 */
export async function acceptSubmittedExitTx(
  tx: Prisma.TransactionClient,
  exitId: string,
  input: { lastWorkingDate: string; acceptedById: string; requestId: string | null; rehireEligible?: boolean | null; expectUserId?: string }
): Promise<void> {
  const exit = await lockExit(tx, exitId, input.expectUserId);
  if (exit.status !== "SUBMITTED") throw hrExitDecided();
  const lastDay = dateKeyToUtc(input.lastWorkingDate);
  await tx.hrExit.update({
    where: { id: exit.id },
    data: {
      status: "ACCEPTED",
      lastWorkingDate: lastDay,
      acceptedAt: new Date(),
      acceptedById: input.acceptedById,
      ...(input.requestId === null ? {} : { requestId: input.requestId }),
      ...(input.rehireEligible === undefined ? {} : { rehireEligible: input.rehireEligible }),
      ...(await newSettlementColumns(tx, lastDay))
    }
  });
  await tx.user.update({ where: { id: exit.userId }, data: { lastWorkingDate: lastDay } });
}

/**
 * An ACCEPTED exit's last working day moved (LWD_CHANGE's apply, Task 3; D3). Re-reads the exit FOR UPDATE; anything but
 * ACCEPTED is 409 HR_EXIT_DECIDED. Writes User.lastWorkingDate. Returns the day it replaced. `expectUserId` (optional): the
 * locked subject; an exit of another person is 404 HR_EXIT_NOT_FOUND.
 */
export async function setExitLastDayTx(tx: Prisma.TransactionClient, exitId: string, lastWorkingDate: string, expectUserId?: string): Promise<{ from: string }> {
  const exit = await lockExit(tx, exitId, expectUserId);
  if (exit.status !== "ACCEPTED" || exit.lastWorkingDate === null) throw hrExitDecided();
  const lastDay = dateKeyToUtc(lastWorkingDate);
  const settlement = await movedSettlementColumns(tx, exit, lastDay);
  await tx.hrExit.update({ where: { id: exit.id }, data: { lastWorkingDate: lastDay, ...settlement, settlementVersion: { increment: 1 } } });
  await tx.user.update({ where: { id: exit.userId }, data: { lastWorkingDate: lastDay } });
  return { from: dayKey(exit.lastWorkingDate) };
}
