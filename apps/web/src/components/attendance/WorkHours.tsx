/**
 * Worked hours from punches (7.x, informational only): the compact marker for Who's in and the
 * week summary on My attendance. Wording lives in lib/work-hours.ts; numbers come from the server.
 * Both render nothing while the feature is off (no `work` / `workHours` in the response).
 */
import { Timer } from "lucide-react";
import type { WorkDay, WorkWeek } from "../../services/attendance-api";
import { shortDay } from "../../lib/attendance-status";
import { cn } from "../../lib/utils";
import { workMarker, workTotalsText, type WorkMarkerTone } from "../../lib/work-hours";
import { Badge } from "../ui/badge";

const TONE: Record<WorkMarkerTone, "info" | "warning" | "muted"> = { overtime: "info", short: "warning", dayoff: "muted", estimate: "muted" };

/**
 * "+1h 05m" / "−45m" / "≈8h 00m". It sits inside clickable rows, so it is not itself focusable: the
 * explanation is a native title plus screen-reader text (the AutoClosedBadge "nested" pattern).
 */
export function WorkMarkerChip({ work, className }: Readonly<{ work?: WorkDay | null; className?: string }>) {
  const m = workMarker(work);
  if (!m) return null;
  return (
    <Badge variant={TONE[m.tone]} className={cn("whitespace-nowrap tabular-nums", className)} title={m.label} data-testid="work-marker">
      <span aria-hidden="true">{m.text}</span>
      <span className="sr-only">{m.label}</span>
    </Badge>
  );
}

/** One line per workspace week (Monday start) in the range on screen. */
export function WorkWeekSummary({ weeks }: Readonly<{ weeks?: WorkWeek[] | null }>) {
  if (!weeks || weeks.length === 0) return null;
  return (
    <section aria-labelledby="work-weeks-title" className="grid min-w-0 gap-2 rounded-lg border border-border bg-card p-3" data-testid="work-weeks">
      <h3 id="work-weeks-title" className="flex items-center gap-1.5 text-sm font-medium">
        <Timer className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
        Worked hours by week
      </h3>
      <ul className="grid gap-1 text-sm">
        {weeks.map((w) => (
          <li key={w.weekStart} className="flex min-w-0 flex-wrap justify-between gap-x-3 gap-y-0.5">
            <span className="text-muted-foreground">Week of {shortDay(w.weekStart)}</span>
            <span className="min-w-0 tabular-nums [overflow-wrap:anywhere]">{workTotalsText(w)}</span>
          </li>
        ))}
      </ul>
      <p className="text-xs text-muted-foreground">From punch-in to punch-out, against your shift or the workspace day. For information only: it does not change pay or leave.</p>
    </section>
  );
}
