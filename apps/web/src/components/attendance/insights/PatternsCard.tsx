/** Punch-in time distribution and absences by weekday, both straight from the server's group aggregates. */
import { WEEKDAY_SHORT } from "../../../lib/attendance-analytics";
import type { GroupSummary } from "../../../services/attendance-api";
import { CountBars, HistogramChart, SuppressedNote } from "../AttendanceAnalytics";

/** Monday first, the way a work week reads. */
const WEEK_ORDER = [1, 2, 3, 4, 5, 6, 0];

export function PatternsCard({ group, min }: Readonly<{ group: GroupSummary; min: number }>) {
  if (group.suppressed || !group.aggregates) return <SuppressedNote people={group.people} min={min} />;
  const a = group.aggregates;
  const weekdays = WEEK_ORDER.map((i) => ({ key: String(i), label: WEEKDAY_SHORT[i], count: a.absencesByWeekday[i] ?? 0 }));
  const anyAbsence = weekdays.some((w) => w.count > 0);
  return (
    <div className="grid min-w-0 gap-4 lg:grid-cols-[1.6fr_1fr]">
      <div className="grid min-w-0 gap-1">
        <h4 className="text-xs font-semibold">Punch-in times</h4>
        <p className="text-xs text-muted-foreground">Punch-ins per half hour, in each person's own timezone.</p>
        {a.punchHistogram.length === 0 ? (
          <p className="text-xs text-muted-foreground">No punch-ins in this period.</p>
        ) : (
          <HistogramChart data={a.punchHistogram} xKey="bucket" valueLabel="Punch-ins" ariaLabel={"Punch-in distribution: " + a.punchHistogram.map((b) => `${b.bucket} ${b.count}`).join(", ")} />
        )}
      </div>
      <div className="grid min-w-0 content-start gap-1">
        <h4 className="text-xs font-semibold">Absences by weekday</h4>
        <p className="mb-1 text-xs text-muted-foreground">Working days nobody punched in on, once the day was over.</p>
        <CountBars rows={anyAbsence ? weekdays : []} empty="No absences in this period." />
      </div>
    </div>
  );
}
