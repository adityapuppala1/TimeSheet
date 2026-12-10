/**
 * KPI tiles for Team → Insights. Every number is a server figure for the filtered group; the small
 * "vs previous period" line comes from asking the same endpoint for the period before, never from
 * an estimate. A figure the server withheld (small group) or could not compute is "—", never 0.
 */
import { ArrowDownRight, ArrowUpRight, CalendarDays, Clock, Hourglass, Minus, Plane, SearchX, Timer } from "lucide-react";
import type { ReactNode } from "react";
import { deltaOf, daysText, peopleText, type Delta, type DeltaKind } from "../../../lib/attendance-insights";
import { minuteText, pctText } from "../../../lib/attendance-analytics";
import { cn } from "../../../lib/utils";
import type { TeamAnalytics, WorkFigures } from "../../../services/attendance-api";
import { Skeleton } from "../../ui/skeleton";

type Tone = "good" | "bad" | "neutral";

const DIRECTION_ICON = { up: ArrowUpRight, down: ArrowDownRight, flat: Minus } as const;
const DIRECTION_WORD = { up: "up ", down: "down ", flat: "" } as const;

function DeltaLine({ delta, higherIsBetter }: Readonly<{ delta: Delta | null; higherIsBetter: boolean | null }>) {
  if (!delta) return <p className="text-xs text-muted-foreground">No earlier period to compare</p>;
  let tone: Tone = "neutral";
  if (higherIsBetter !== null && delta.direction !== "flat") tone = (delta.direction === "up") === higherIsBetter ? "good" : "bad";
  const Icon = DIRECTION_ICON[delta.direction];
  const word = DIRECTION_WORD[delta.direction];
  return (
    <p className={cn("flex items-center gap-1 text-xs", tone === "good" && "text-success-ink", tone === "bad" && "text-destructive-ink", tone === "neutral" && "text-muted-foreground")}>
      <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      <span>
        {word}
        {delta.text} vs previous period
      </span>
    </p>
  );
}

function Kpi({ label, icon, value, context, definition, delta, higherIsBetter }: Readonly<{
  label: string;
  icon: ReactNode;
  value: ReactNode;
  context: string;
  definition: string;
  delta?: Delta | null;
  higherIsBetter?: boolean | null;
}>) {
  return (
    <li className="grid min-w-0 content-start gap-1 rounded-lg border border-border bg-card p-3" title={definition}>
      <div className="flex min-w-0 items-center justify-between gap-2 text-muted-foreground">
        <p className="truncate text-xs font-semibold uppercase tracking-wide">{label}</p>
        <span className="shrink-0 opacity-80" aria-hidden="true">{icon}</span>
      </div>
      <p className="text-2xl font-black tracking-tight tabular-nums">{value}</p>
      <p className="text-xs text-foreground/80">{context}</p>
      {delta !== undefined && <DeltaLine delta={delta} higherIsBetter={higherIsBetter ?? null} />}
      <p className="text-[11px] leading-snug text-muted-foreground">{definition}</p>
    </li>
  );
}

const del = (cur: number | null | undefined, prev: number | null | undefined, kind: DeltaKind) => deltaOf(cur, prev, kind);

function workContext(w: WorkFigures): string {
  const parts = [`${w.shortDays} short ${w.shortDays === 1 ? "day" : "days"}`];
  if (w.dayOffHours > 0) parts.push(`${w.dayOffHours} h on days off`);
  if (w.estimateDays > 0) parts.push(`${w.estimateDays} estimated ${w.estimateDays === 1 ? "day" : "days"} left out`);
  return parts.join(", ");
}

export function InsightsKpis({ current, previous, unexplained, periodDays, hidden }: Readonly<{
  current: TeamAnalytics;
  previous: TeamAnalytics | undefined;
  unexplained: { days: number; people: number } | undefined;
  /** The selected period, in days: the unexplained figure covers exactly it. */
  periodDays: number;
  hidden: string | null;
}>) {
  const t = current.overview.totals;
  const p = previous?.overview.totals ?? null;
  if (!t) return <p className="rounded-md border border-dashed border-border p-3 text-xs text-muted-foreground">{hidden}</p>;
  const lateness = current.lateness.enabled;
  return (
    <ul className="grid min-w-0 grid-cols-1 gap-2 min-[480px]:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-5" aria-label="Key figures">
      <Kpi
        label="Attendance"
        icon={<CalendarDays className="h-4 w-4" />}
        value={pctText(t.presenceRate)}
        context={`${t.presentDays} present, ${t.absentDays} absent person-days`}
        definition="Present days divided by present plus absent days. Holidays, weekends and leave do not count against anyone."
        delta={del(t.presenceRate, p?.presenceRate, "points")}
        higherIsBetter
      />
      {lateness && (
        <Kpi
          label="On time"
          icon={<Clock className="h-4 w-4" />}
          value={pctText(t.onTimeRate)}
          context={`${t.lateDays ?? 0} late punch-ins`}
          definition={`Punch-ins at or before each person's start: their shift start plus its grace minutes, or ${minuteText(current.lateness.expectedStartMinute)}, the workspace start time.`}
          delta={del(t.onTimeRate, p?.onTimeRate, "points")}
          higherIsBetter
        />
      )}
      <Kpi
        label="Average punch-in"
        icon={<Timer className="h-4 w-4" />}
        value={minuteText(t.averagePunchMinute)}
        context={`Across ${peopleText(t.people)}`}
        definition="The mean time of day people punched in on working days, in each person's own timezone."
        delta={del(t.averagePunchMinute, p?.averagePunchMinute, "minutes")}
        higherIsBetter={null}
      />
      <Kpi
        label="Leave days"
        icon={<Plane className="h-4 w-4" />}
        value={t.leaveDays}
        context={daysText(t.leaveDays) + " of approved leave"}
        definition="Person-days on approved leave in this period. Not counted as absence."
        delta={del(t.leaveDays, p?.leaveDays, "days")}
        higherIsBetter={null}
      />
      {t.work && (
        <Kpi
          label="Overtime"
          icon={<Hourglass className="h-4 w-4" />}
          value={`${t.work.overtimeHours} h`}
          context={workContext(t.work)}
          definition="Hours worked past each person's expected day (shift or workspace day), counted only above the overtime threshold, from completed punch-in and punch-out pairs. Auto-closed days are estimates and are left out. Informational only."
          delta={del(t.work.overtimeHours, p?.work?.overtimeHours, "hours")}
          higherIsBetter={null}
        />
      )}
      <Kpi
        label="Unexplained"
        icon={<SearchX className="h-4 w-4" />}
        value={unexplained ? unexplained.days : "—"}
        context={unexplained ? `${daysText(unexplained.days)} across ${peopleText(unexplained.people)}` : "Not available right now"}
        definition={`Past working days in the last ${periodDays} days with no punch, no leave and no reason given. Follows the selected period; today is not counted until it is over.`}
      />
    </ul>
  );
}

export function InsightsKpisSkeleton() {
  return (
    <div className="grid min-w-0 grid-cols-1 gap-2 min-[480px]:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-5" aria-busy="true" aria-label="Loading key figures">
      {[0, 1, 2, 3, 4].map((i) => (
        <Skeleton key={i} className="h-36 w-full" />
      ))}
    </div>
  );
}
