/** Everything the old Insights page showed that the sections above do not: kept, not deleted. */
import { CalendarDays, Hourglass, TrendingUp } from "lucide-react";
import { countRows } from "../../../lib/attendance-analytics";
import type { TeamAnalytics, TeamFilterParams } from "../../../services/attendance-api";
import { StatCard } from "../../ui/stat-card";
import { CountBars, InsightsList, OvertimeFigure, PeopleTable, SectionCard } from "../AttendanceAnalytics";

export function MoreDetail({ data, from, to, filters }: Readonly<{ data: TeamAnalytics; from: string; to: string; filters: TeamFilterParams }>) {
  const a = data.group.aggregates;
  const drifting = data.people.filter((p) => p.drifting).length;
  return (
    <section aria-labelledby="ti-more" className="grid min-w-0 gap-3">
      <div>
        <h3 id="ti-more" className="text-sm font-semibold">More detail</h3>
        <p className="text-xs text-muted-foreground">The rest of the figures: timesheets, reasons, overtime, each person's own trend and suggestions.</p>
      </div>
      {a && (
        <div className="grid min-w-0 grid-cols-1 gap-2 min-[480px]:grid-cols-3">
          <StatCard label="No timesheet" value={a.presentNoTimesheet.days} icon={<Hourglass className="h-4 w-4" />} hint="Present days with no time logged." />
          <StatCard label="Absence rate" value={a.absenceRate == null ? "—" : `${Math.round(a.absenceRate * 100)}%`} icon={<CalendarDays className="h-4 w-4" />} hint="Absent days divided by present plus absent days." />
          <StatCard label="Drifting later" value={drifting} icon={<TrendingUp className="h-4 w-4" />} hint="People whose punch-in moves 10+ minutes later a week." />
        </div>
      )}
      {a && (
        <SectionCard title="Missed-day reasons" description="Why people said they were away, when they gave a reason.">
          <CountBars rows={countRows(a.missedReasons)} empty="No reasons given in this period." />
        </SectionCard>
      )}
      <OvertimeFigure data={data.overtime} min={data.minGroupSize} />
      <PeopleTable data={data} />
      <InsightsList audience="team" from={from} to={to} filters={filters} />
    </section>
  );
}
