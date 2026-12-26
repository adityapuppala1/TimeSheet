/** An HR report as a dashboard tile: its figures, its chart cut to what fits, its notes, and the way to the whole report. */
import { BarChart3 } from "lucide-react";
import { Link } from "react-router";
import { HR_REPORT_BREAKDOWN_LABELS, HR_REPORT_NOTE_LABELS, type HrReportView } from "@timesheet/shared";
import { cellText } from "../people/insights/logic";
import { chartSummary, ReportChart } from "../people/insights/ReportChartCard";
import { Card, CardContent, CardHeader, CardTitle } from "../ui/card";
import { EmptyState } from "../ui/empty-state";

/** So every tile is about as tall: five bars, whether one for each group or several. */
const MAX_BARS = 5;

interface Cut {
  view: HrReportView;
  /** Said under the chart, or null when everything is on the tile. */
  more: string | null;
}
/** The first few groups, or the latest months; a line keeps every month. The total is never drawn. */
function cut(view: HrReportView): Cut {
  const rows = view.rows.filter((r) => r.kind !== "TOTAL");
  const max = Math.max(1, Math.floor(MAX_BARS / Math.max(1, view.chart?.valueColumns.length ?? 1)));
  if (view.chart?.kind !== "BARS" || rows.length <= max) return { view, more: null };
  const { labelColumn } = view.chart;
  const months = view.columns.find((c) => c.key === labelColumn)?.label === HR_REPORT_BREAKDOWN_LABELS.MONTH;
  const more = `${rows.length - max} more in the report.`;
  if (months) return { view: { ...view, rows: rows.slice(-max) }, more: `Latest months: ${max}. ${more}` };
  return { view: { ...view, rows: rows.slice(0, max) }, more };
}

export function HrReportTile({ title, report }: Readonly<{ title: string; report: HrReportView }>) {
  const { view, more } = cut(report);
  const summary = report.chart ? chartSummary(report) : "";
  const notes = report.notes.map((note) => HR_REPORT_NOTE_LABELS[note]);
  const nothing = report.summary.length === 0 && view.rows.length === 0;
  return (
    <Card className="flex h-full min-w-0 flex-col">
      <CardHeader className="pb-2">
        <CardTitle className="text-sm">{title}</CardTitle>
        {report.periodText && <p className="text-xs text-muted-foreground">{report.periodText}</p>}
      </CardHeader>
      <CardContent className="flex min-w-0 grow flex-col gap-3">
        {nothing && <EmptyState compact icon={BarChart3} title="Nothing to show yet" description={notes.join(" ") || "There are no figures for this period."} className="grow content-center" />}
        {report.summary.length > 0 && (
          <dl className="grid grid-cols-2 gap-x-4 gap-y-2">
            {report.summary.map((figure) => (
              <div key={figure.label} className="min-w-0">
                <dt className="text-xs text-muted-foreground">{figure.label}</dt>
                <dd className="text-lg font-semibold tabular-nums">{cellText(figure.value, figure.kind)}</dd>
              </div>
            ))}
          </dl>
        )}
        {report.chart && view.rows.length > 0 && (
          <>
            <p className="text-xs text-muted-foreground">{summary}</p>
            <ReportChart view={view} summary={summary} low />
          </>
        )}
        {more && <p className="text-xs text-muted-foreground">{more}</p>}
        {!nothing && notes.map((note) => (
          <p key={note} className="text-xs text-muted-foreground">{note}</p>
        ))}
        <Link to={`/app/people/reports/${report.key}`} className="focus-ring mt-auto inline-flex min-h-[44px] items-center self-start text-sm font-medium text-primary underline-offset-4 hover:underline">
          Open the report<span className="sr-only">: {title}</span>
        </Link>
      </CardContent>
    </Card>
  );
}
