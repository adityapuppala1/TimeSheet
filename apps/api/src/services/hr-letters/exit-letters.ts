/**
 * When a relieving or an experience letter can be made (programme phase 8 D13): for a person with an accepted or completed exit, also after
 * their account ended, and issued from the last working day on. Open clearance is no reason to wait. The letter says nothing about why.
 */
import type { Prisma } from "@prisma/client";
import type { HrStaffLetterKind } from "@timesheet/shared";
import { hrLetterDay } from "../hr-offers/terms.js";
import { hrToday } from "../hr-positions/position-shared.js";

export const isExitLetter = (kind: string): boolean => kind === "RELIEVING" || kind === "EXPERIENCE";

/** The last working day of the exit a letter would be about. null: there is none. */
export async function exitDayOf(db: Prisma.TransactionClient, userId: string | null): Promise<Date | null> {
  if (userId === null) return null;
  const exit = await db.hrExit.findFirst({ where: { userId, status: { in: ["ACCEPTED", "COMPLETED"] }, erasedAt: null }, orderBy: [{ acceptedAt: "desc" }, { createdAt: "desc" }], select: { lastWorkingDate: true } });
  return exit?.lastWorkingDate ?? null;
}

/** Why a letter of this kind cannot be written now, or null. */
export function letterBlock(kind: HrStaffLetterKind, person: { open: boolean }, exitDay: Date | null): string | null {
  if (isExitLetter(kind)) return exitDay === null ? "This letter is for somebody whose exit is accepted." : null;
  return person.open ? null : "A letter can be made for a joiner who has accepted, or an active employee.";
}
/** Why it cannot be issued today, or null. Assumes that it can be written. */
export function issueBlock(kind: HrStaffLetterKind, exitDay: Date | null, today: Date = hrToday()): string | null {
  if (!isExitLetter(kind) || exitDay === null || today >= exitDay) return null;
  return `The last working day is ${hrLetterDay(exitDay)}. The letter can be issued from then on.`;
}
