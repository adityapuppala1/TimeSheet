/** WHAT: does Buddy Chat work, and if not: each open problem, since when, and what to do. */
import { BellOff, CircleAlert, CircleCheck, CircleHelp, CircleOff, type LucideIcon } from "lucide-react";
import type { BuddyDashboard, BuddyHealthState } from "@timesheet/shared";
import { momentText, sinceText, STATE_TEXT } from "../../../lib/buddy-dashboard";
import { relativeTime } from "../../../lib/attendance-team";
import { cn } from "../../../lib/utils";

const LOOK: Record<BuddyHealthState, { icon: LucideIcon; ink: string; box: string }> = {
  WORKING: { icon: CircleCheck, ink: "text-success-ink", box: "border-success/40 bg-success/10" },
  ATTENTION: { icon: CircleAlert, ink: "text-warning-ink", box: "border-warning/50 bg-warning/10" },
  NOT_WORKING: { icon: CircleAlert, ink: "text-destructive-ink", box: "border-destructive/50 bg-destructive/10" },
  OFF: { icon: CircleOff, ink: "text-muted-foreground", box: "border-border bg-muted/50" },
  UNKNOWN: { icon: CircleHelp, ink: "text-muted-foreground", box: "border-border bg-muted/50" }
};

export function Status({ data }: Readonly<{ data: BuddyDashboard }>) {
  const look = LOOK[data.status];
  return (
    <div className={cn("grid min-w-0 gap-3 rounded-lg border p-3 sm:p-4", look.box)} data-status={data.status}>
      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
        <p className="flex min-w-0 flex-1 basis-52 items-center gap-2 font-bold" role="status">
          <look.icon className={cn("h-5 w-5 shrink-0", look.ink)} aria-hidden="true" />
          {STATE_TEXT[data.status]}
        </p>
        <p className="text-xs text-muted-foreground">
          {data.checkedAt ? `Checked ${relativeTime(data.checkedAt)}` : "Not checked yet"}
          {data.countedAt ? `, figures counted ${momentText(data.countedAt)}` : ", nothing counted yet"}
        </p>
      </div>
      {data.off && <p className="text-sm">{data.off.message} What was counted before is still shown.</p>}
      {data.problems.length > 0 && (
        <ul className="grid min-w-0 gap-2" aria-label="Open problems">
          {data.problems.map((problem) => (
            <li key={problem.code} className="grid min-w-0 gap-1 rounded-md border border-border bg-card p-3 text-sm" data-problem={problem.code}>
              <p className="wrap-anywhere font-semibold">{problem.text}</p>
              <p className="wrap-anywhere"><span className="font-semibold">What to do: </span>{problem.todo}</p>
              <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
                <span>{sinceText(problem.since)}</span>
                {!problem.alertOn && (
                  <span className="inline-flex items-center gap-1 rounded-full bg-muted px-2 py-0.5 font-semibold text-foreground">
                    <BellOff className="h-3 w-3" aria-hidden="true" /> Alert is off
                  </span>
                )}
              </p>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
