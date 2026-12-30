/**
 * A year's pay as monthly amounts: one twelfth of each line, rounded. What rounding leaves over goes into the one line the set-up names.
 *
 * `closes`: this is the last of that many whole months at this pay in the tax year. It makes up what rounding has added or left out in
 * the months before, so that twelve months pay exactly the year.
 */
import { requireInput } from "./errors.js";
import { atLeastZero, fraction, round, sum, type Paise, type Rounding } from "./money.js";

export function monthlyParts(lines: ReadonlyArray<{ code: string; yearly: Paise }>, rounding: Rounding, restCode: string, closes = 1): Map<string, Paise> {
  requireInput(Number.isInteger(closes) && closes >= 1 && closes <= 12, "A tax year has twelve months.");
  requireInput(lines.every((l) => l.yearly >= 0n) && new Set(lines.map((l) => l.code)).size === lines.length, "A pay line is below zero or listed twice.");
  const twelfth = (yearly: Paise) => round(fraction(yearly, 12n), rounding);
  const amountOf = (yearly: Paise) => atLeastZero(round(fraction(yearly * BigInt(closes), 12n), rounding) - twelfth(yearly) * BigInt(closes - 1));
  const parts = new Map(lines.map((l) => [l.code, amountOf(l.yearly)]));
  const rest = amountOf(sum(lines.map((l) => l.yearly))) - sum([...parts.values()]);
  if (rest !== 0n) {
    const line = parts.get(restCode);
    requireInput(line !== undefined && line + rest >= 0n, "The pay line that takes the rounding difference of the year is not part of this person's pay.");
    parts.set(restCode, line + rest);
  }
  return parts;
}
