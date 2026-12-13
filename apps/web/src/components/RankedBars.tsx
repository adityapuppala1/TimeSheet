/**
 * A ranked horizontal bar list: full label on the left, bar, then the value at the bar's own end.
 *
 * WHY divs and not recharts: these lists are label-heavy (project and activity names), and a chart
 * axis truncates or drops long labels while a CSS grid column wraps, truncates with a `title` and
 * never overflows at 375px. One hue (--primary) because rank, not identity, is the message; every
 * bar carries its text value, so nothing depends on colour alone.
 *
 * The container is `role="img"` with the caller's aria-label (the numbers in words), and an optional
 * "Table" toggle swaps to a real table of ALL rows for screen readers and for anyone who wants
 * exact figures.
 */
import { useId, useState } from "react";
import { Table2, BarChart3 } from "lucide-react";
import { Button } from "./ui/button";
import { cn } from "../lib/utils";
import type { RankedItem } from "../lib/ranked-bars";

interface Props {
  bars: readonly RankedItem[];
  ariaLabel: string;
  formatValue: (value: number) => string;
  /** Column title for the value, used by the table view. */
  valueHeading: string;
  labelHeading: string;
  /** Every row, for the table view. Omit to hide the Table toggle. */
  tableRows?: readonly RankedItem[];
  /** Optional per-row extra text, e.g. a share %, shown in the table and the hover title. */
  extra?: (item: RankedItem) => string | undefined;
  /** Table column title for `extra`. */
  extraHeading?: string;
  /** Shown instead of an empty list. */
  emptyText?: string;
  className?: string;
}

export function RankedBars({ bars, ariaLabel, formatValue, valueHeading, labelHeading, tableRows, extra, extraHeading = "Share", emptyText = "No data to show yet.", className }: Props) {
  const [view, setView] = useState<"chart" | "table">("chart");
  const tableId = useId();
  const max = Math.max(0, ...bars.map((b) => b.value));

  // An empty role="img" list would announce "top 0 bars" and draw nothing.
  if (bars.length === 0) return <p className={cn("py-6 text-center text-sm text-muted-foreground", className)}>{emptyText}</p>;

  return (
    <div className={cn("min-w-0", className)}>
      {tableRows && tableRows.length > 0 && (
        <div className="mb-2 flex justify-end">
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="h-[44px] gap-1.5 px-2 text-xs sm:h-7"
            aria-pressed={view === "table"}
            aria-controls={tableId}
            onClick={() => setView((v) => (v === "chart" ? "table" : "chart"))}
          >
            {/* One constant name + aria-pressed: a label that flips AND a pressed state contradict
                each other for a screen reader. */}
            {view === "chart" ? <Table2 className="h-3.5 w-3.5" aria-hidden /> : <BarChart3 className="h-3.5 w-3.5" aria-hidden />}
            Table view
          </Button>
        </div>
      )}
      <div id={tableId}>
        {view === "chart" || !tableRows ? (
          <ul role="img" aria-label={ariaLabel} className="grid gap-1.5">
            {bars.map((b, i) => {
              // 82% leaves room for the value label inside the row, so the longest bar's number is
              // never clipped at the card edge.
              const pct = max > 0 ? (b.value / max) * 82 : 0;
              const note = extra?.(b);
              const noteText = note ? ` (${note})` : "";
              const title = `${b.label}: ${formatValue(b.value)}${noteText}`;
              return (
                <li
                  key={`${i}-${b.label}`}
                  title={title}
                  className="grid min-w-0 grid-cols-[minmax(0,7.5rem)_minmax(0,1fr)] items-center gap-2 text-xs sm:grid-cols-[minmax(0,12rem)_minmax(0,1fr)]"
                >
                  <span className="truncate text-muted-foreground" title={b.label}>
                    {b.label}
                  </span>
                  <span className="flex min-w-0 items-center gap-1.5 border-l border-border/70">
                    <span
                      // Shrinkable (not shrink-0): with a long value at 375px the bar gives way
                      // instead of pushing the number past the card edge.
                      className="block h-4 min-w-0 rounded-r-[4px] bg-primary"
                      style={{ width: `${Math.max(b.value > 0 ? 0.5 : 0, pct)}%` }}
                      aria-hidden
                    />
                    <span className="shrink-0 font-medium tabular-nums text-foreground">{formatValue(b.value)}</span>
                  </span>
                </li>
              );
            })}
          </ul>
        ) : (
          <div className="max-w-full overflow-x-auto rounded-lg border border-border">
            <table className="w-full text-sm">
              <caption className="sr-only">{ariaLabel}</caption>
              <thead>
                <tr className="border-b border-border bg-muted/40">
                  <th scope="col" className="px-3 py-2 text-left font-semibold">{labelHeading}</th>
                  <th scope="col" className="px-3 py-2 text-right font-semibold">{valueHeading}</th>
                  {extra && <th scope="col" className="px-3 py-2 text-right font-semibold">{extraHeading}</th>}
                </tr>
              </thead>
              <tbody>
                {tableRows.map((r, i) => (
                  <tr key={`${i}-${r.label}`} className="border-b border-border last:border-0">
                    <td className="max-w-[16rem] truncate px-3 py-2" title={r.label}>{r.label}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{formatValue(r.value)}</td>
                    {extra && <td className="px-3 py-2 text-right tabular-nums text-muted-foreground">{extra(r)}</td>}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
