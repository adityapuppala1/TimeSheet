/** WHAT: one measure day by day, as a chart or as a table. The chart is loaded when it is first shown. */
import { BarChart3, Table2 } from "lucide-react";
import { lazy, Suspense, useState } from "react";
import type { BuddyDashboardDay } from "@timesheet/shared";
import { MEASURES, pointsOf, sizeText, type MeasureId } from "../../../lib/buddy-dashboard";
import { Button } from "../../ui/button";
import { Skeleton } from "../../ui/skeleton";

const DayChart = lazy(() => import("./DayChart"));

export function ByDay({ series }: Readonly<{ series: BuddyDashboardDay[] }>) {
  const [measure, setMeasure] = useState<MeasureId>("messages");
  const [asTable, setAsTable] = useState(false);
  const label = MEASURES.find((m) => m.id === measure)!.label;
  const points = pointsOf(series, measure);
  // Delivery times are steps ("under 300 ms") and not amounts, so bars would say more than is known.
  const stepsOnly = measure === "delivery";
  const nothing = points.every((p) => p.value === null && !p.few) && !stepsOnly;
  const table = asTable || stepsOnly;
  const Icon = asTable ? BarChart3 : Table2;

  return (
    <section aria-label="Day by day" className="grid min-w-0 gap-3 rounded-lg border border-border bg-card p-3 sm:p-4">
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <h4 className="min-w-0 flex-1 basis-32 font-semibold">Day by day</h4>
        <select aria-label="What to show" className="focus-ring h-[44px] min-w-0 rounded-md border border-input bg-background px-2 text-sm" value={measure} onChange={(e) => setMeasure(e.target.value as MeasureId)}>
          {MEASURES.map((m) => (
            <option key={m.id} value={m.id}>{m.label}</option>
          ))}
        </select>
        {!stepsOnly && (
          <Button variant="outline" className="h-[44px]" onClick={() => setAsTable(!asTable)}>
            <Icon aria-hidden="true" /> {asTable ? "Show the chart" : "Show as a table"}
          </Button>
        )}
      </div>
      {nothing && !table && <p className="py-8 text-center text-sm text-muted-foreground">Nothing is known of these days yet.</p>}
      {!nothing && !table && (
        <Suspense fallback={<Skeleton className="h-56 w-full" />}>
          <DayChart key={measure} points={points} label={label} inBytes={measure === "storageBytes"} format={measure === "storageBytes" ? sizeText : (v) => v.toLocaleString("en-US")} />
        </Suspense>
      )}
      {table && (
        <div className="max-h-72 overflow-auto rounded-md border border-border" tabIndex={0} role="region" aria-label={`${label}, day by day`}>
          <table className="w-full text-sm">
            <thead className="sticky top-0 bg-muted text-left">
              <tr>
                <th scope="col" className="px-3 py-2 font-semibold">Day</th>
                <th scope="col" className="px-3 py-2 text-right font-semibold">{label}</th>
              </tr>
            </thead>
            <tbody>
              {[...points].reverse().map((p) => (
                <tr key={p.day} className="border-t border-border">
                  <th scope="row" className="whitespace-nowrap px-3 py-1.5 text-left font-normal">{p.label}</th>
                  <td className="px-3 py-1.5 text-right tabular-nums">{p.text}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
