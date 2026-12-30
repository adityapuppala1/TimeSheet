/**
 * Pure: how one correction of a month follows another. Each is measured against the last one that was paid, with what an authority has given
 * back since, and never against what an older proposal said at its time.
 */
import { contributedAfter, correctionBetween, givenBack, ownPartOf, type AmountLine, type MonthResult, type Paise, type PaidMonth } from "../salary-tax/engine/index.js";
import { uniqueIds } from "./core.js";
import type { CorrectionDetails } from "./corrections-shared.js";

const REASON = "The month was worked out again with the facts as they are now";
export const monthOf = (details: CorrectionDetails) => details.again as unknown as PaidMonth;
/** What a later comparison needs of a month. Without the explanation, which can be made again. */
const kept = (before: PaidMonth, r: MonthResult): Record<string, unknown> => ({ ...r, contributed: contributedAfter(before, r), explanation: [], yearTax: null, loans: [], carriedForward: [] });

/** `last`: the last paid correction. null: the month itself, `first`. The answer is null when nothing changed. */
export function nextCorrection(last: CorrectionDetails | null, first: MonthResult, again: MonthResult): CorrectionDetails | null {
  const before = last ? monthOf(last) : first;
  const diff = correctionBetween(before, again, REASON);
  if (diff === null) return null;
  // Whoever recorded a return stays a hand in all that is worked out with it, also when another correction was paid in between.
  return { diff, again: kept(before, again), hands: uniqueIds([...(last?.hands ?? []), ...(last?.returned ?? []).map((r) => r.byId)]) };
}

/** An authority has given `back`. `own`: the part that was taken from the person and belongs to them. */
export function afterReturn(details: CorrectionDetails, back: AmountLine[], told: { note: string; byId: string; at: string }): { details: CorrectionDetails; own: Paise } {
  const again = { ...details.again, contributed: givenBack(monthOf(details), back) };
  return { details: { ...details, again, returned: [...(details.returned ?? []), { lines: back, ...told }] }, own: ownPartOf(back) };
}

/** From when on a rejection still stands: since the last correction was paid, or since something was given back after it. */
export const rejectionsCountSince = (paidAt: number, last: CorrectionDetails | null): number => Math.max(paidAt, ...(last?.returned ?? []).map((r) => new Date(r.at).getTime()));
