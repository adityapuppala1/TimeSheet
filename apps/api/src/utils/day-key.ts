/**
 * Arithmetic on day keys (YYYY-MM-DD).
 *
 * Day keys are compared as text, so they must have four-digit years. The day after 9999-12-31 is
 * "+010000-01-01", which cuts to "+010000-01", sorts BEFORE "9999-12-31" and never moves on: every
 * `for (d = from; d <= to; d = next(d))` up to that day ran for ever, and the ones that collect
 * their days took all the memory. So leaving those years is refused, here and nowhere else.
 */
import { isRealDay } from "@timesheet/shared";
import { z } from "zod";
import { AppError } from "../middleware/error.js";

/** What a request may name: a day that exists, in the years 1900 to 2199 (packages/shared/src/days.ts). */
export const dayKeySchema = (message = "Use YYYY-MM-DD.") => z.string(message).refine(isRealDay, message);

/** A moment or a day sent as text, in the same years. */
export const reportMomentSchema = z.coerce.date().min(new Date("1900-01-01T00:00:00Z"), "Choose a later date.").max(new Date("2199-12-31T23:59:59Z"), "Choose an earlier date.");

const OUT_OF_RANGE = "That date is out of range. Choose one in the years 1900 to 2199.";

export const DAY_SHAPE = /^\d{4}-\d{2}-\d{2}$/;

/** For the readers that leave out a date they can't use: one in an impossible year is refused instead, not read as "no limit". */
export function assertDayYear(dateKey: string): void {
  if (dateKey < "1900-01-01" || dateKey > "2199-12-31") throw new AppError(422, OUT_OF_RANGE);
}

/** `dateKey` moved by whole days; 422 when that leaves the four-digit years, or when `dateKey` is no date. */
export function moveDayKey(dateKey: string, days: number): string {
  const day = new Date(`${dateKey}T00:00:00Z`);
  day.setUTCDate(day.getUTCDate() + days);
  const year = day.getUTCFullYear();
  if (Number.isNaN(year) || year < 0 || year > 9999) throw new AppError(422, OUT_OF_RANGE);
  return day.toISOString().slice(0, 10);
}

/** The longest range a board or report works through day by day: three years. The date pickers' presets end at one. */
export const MAX_REPORT_DAYS = 1096;

/** 422 when [from, to], both included, is longer than `maxDays`, or when one of them is no date. */
export function assertDaysAtMost(from: Date, to: Date, maxDays: number): void {
  const days = (to.getTime() - from.getTime()) / 86_400_000 + 1;
  if (Number.isNaN(days)) throw new AppError(422, "Use dates as YYYY-MM-DD.");
  if (days > maxDays) throw new AppError(422, `Ask for at most ${maxDays} days at a time.`);
}
