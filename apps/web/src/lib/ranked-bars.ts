/**
 * Pure data shaping for the ranked horizontal-bar charts on the Reports page.
 *
 * WHY a lib function: the page used to chart every project in API order, so 60 projects made an
 * unreadable axis. Sorting, the top-N cut and the "Other" tail are rules, and rules get unit tests —
 * the component only draws what this returns.
 */
export interface RankedItem {
  label: string;
  value: number;
}

export interface RankedResult {
  /** Top N, biggest first, then the "Other" bucket when something was cut. */
  bars: RankedItem[];
  /** Every item, biggest first — the accessible table shows all of them, not just the top N. */
  all: RankedItem[];
  /** How many items were folded into "Other"; 0 when nothing was. */
  otherCount: number;
  total: number;
}

/** Biggest first; ties keep alphabetical order so the chart does not reshuffle between refetches. */
export function sortRanked(items: readonly RankedItem[]): RankedItem[] {
  return items
    .filter((i) => Number.isFinite(i.value))
    .slice()
    .sort((a, b) => b.value - a.value || a.label.localeCompare(b.label));
}

/**
 * Top `n` items plus one "Other (N projects)" bar for the rest. A single leftover item is shown as
 * itself, never as "Other (1 project)" — a bucket that hides exactly one name saves no space.
 */
export function topNWithOther(items: readonly RankedItem[], n: number, noun = "item", plural = `${noun}s`): RankedResult {
  const all = sortRanked(items);
  const total = all.reduce((sum, i) => sum + i.value, 0);
  const limit = Math.max(1, Math.floor(n));
  if (all.length <= limit + 1) return { bars: all, all, otherCount: 0, total };
  const head = all.slice(0, limit);
  const tail = all.slice(limit);
  const other: RankedItem = {
    label: `Other (${tail.length} ${tail.length === 1 ? noun : plural})`,
    value: tail.reduce((sum, i) => sum + i.value, 0)
  };
  return { bars: [...head, other], all, otherCount: tail.length, total };
}

/** Puts items in a fixed order; anything not in `order` follows, alphabetically. Missing keys are
 *  kept at zero so a priority with no tickets still has a row instead of silently vanishing. */
export function inFixedOrder(items: readonly RankedItem[], order: readonly string[]): RankedItem[] {
  const byLabel = new Map(items.map((i) => [i.label, i.value]));
  const known = order.map((label) => ({ label, value: byLabel.get(label) ?? 0 }));
  const extra = items.filter((i) => !order.includes(i.label)).sort((a, b) => a.label.localeCompare(b.label));
  return [...known, ...extra];
}
