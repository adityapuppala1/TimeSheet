/** One report's chart and table in one card. Both are drawn from the same rows; the choice lives in the address. */
import { Link, useSearchParams } from "react-router";
import { HR_REPORTS, HR_REPORT_BREAKDOWN_LABELS, type HrReportColumnKind, type HrReportRow, type HrReportView } from "@timesheet/shared";
import { cn } from "../../../lib/utils";
import { Segmented } from "../../attendance/attendance-ui";
import { HR_CARD_CLASS } from "../hr-org-ui";
import { InsightBars, InsightLine } from "./Charts";
import { usePhoneFrame } from "../../../lib/phone-look";
import { PhoneRows, type PhoneColumn } from "../../phone/money/PhoneRows";
import { cellText, withFilter } from "./logic";

interface Point {
  label: string;
  values: Array<number | null>;
}

const asNumber = (cell: string | number | null | undefined): number | null => (typeof cell === "number" ? cell : null);

/** The chart's points and series names. TOTAL is never drawn. */
function chartData(view: HrReportView): { points: Point[]; names: string[] } {
  const chart = view.chart!;
  const at = (key: string) => view.columns.findIndex((c) => c.key === key);
  const label = at(chart.labelColumn);
  const values = chart.valueColumns.map(at).filter((i) => i >= 0);
  return {
    names: values.map((i) => view.columns[i]!.label),
    points: view.rows.filter((r) => r.kind !== "TOTAL").map((r) => ({ label: cellText(r.cells[label] ?? null, "TEXT"), values: values.map((i) => asNumber(r.cells[i])) }))
  };
}

/** One sentence that says what the chart says. */
export function chartSummary(view: HrReportView): string {
  const { points, names } = chartData(view);
  const first = points[0];
  const last = points.at(-1);
  if (!first || !last) return "No figures to draw.";
  const name = names[0] ?? HR_REPORTS[view.key].label;
  if (view.chart!.kind === "LINE") {
    return names
      .map((n, i) => `${n} went from ${first.values[i] ?? "-"} (${first.label}) to ${last.values[i] ?? "-"} (${last.label}).`)
      .join(" ");
  }
  const top = points.reduce((best, p) => ((p.values[0] ?? 0) > (best.values[0] ?? 0) ? p : best), first);
  const most = top.values[0] ?? 0;
  return most > 0 ? `Most ${name.toLowerCase()}: ${top.label} (${most}).` : `${name}: 0 so far.`;
}

/** Only for a report with a chart. `low`: on a dashboard tile. */
export function ReportChart({ view, summary, low }: Readonly<{ view: HrReportView; summary: string; low?: boolean }>) {
  const { points, names } = chartData(view);
  if (view.chart!.kind === "LINE") {
    return <InsightLine labels={points.map((p) => p.label)} series={names.map((label, i) => ({ label, values: points.map((p) => p.values[i] ?? null) }))} summary={summary} low={low} />;
  }
  if (names.length === 1) return <InsightBars label={names[0]!} rows={points.map((p) => ({ label: p.label, value: p.values[0] ?? 0 }))} />;
  return (
    <div className="grid min-w-0 gap-3">
      {points.map((p) => (
        <div key={p.label} className="grid min-w-0 gap-1.5">
          <h3 className="text-sm font-semibold">{p.label}</h3>
          <InsightBars label={p.label} rows={names.map((name, i) => ({ label: name, value: p.values[i] ?? 0 }))} />
        </div>
      ))}
    </div>
  );
}

const numeric = (kind: HrReportColumnKind) => kind !== "TEXT" && kind !== "DAY";
const ROW_CLASS: Record<HrReportRow["kind"], string> = { ROW: "", OTHERS: "text-muted-foreground", TOTAL: "font-semibold" };

function cellOf(view: HrReportView, row: HrReportRow, i: number) {
  const text = cellText(row.cells[i] ?? null, view.columns[i]!.kind);
  if (i > 0 || !row.link) return text;
  return <Link to={row.link} className="focus-ring inline-flex min-h-[44px] items-center text-primary underline-offset-4 hover:underline">{text}</Link>;
}

function PhoneTable({ view, caption }: Readonly<{ view: HrReportView; caption: string }>) {
  const columns: PhoneColumn<HrReportRow>[] = view.columns.map((c, i) => ({ head: c.label, right: numeric(c.kind), cell: (row) => cellOf(view, row, i) }));
  return <PhoneRows label={caption} columns={columns} rows={view.rows} keyOf={(r) => `${view.rows.indexOf(r)}-${String(r.cells[0])}`} dim={(r) => r.kind === "OTHERS"} strong={(r) => r.kind === "TOTAL"} />;
}

function Table({ view, caption }: Readonly<{ view: HrReportView; caption: string }>) {
  if (usePhoneFrame()) return <PhoneTable view={view} caption={caption} />;
  return (
    <div className="max-w-full overflow-x-auto rounded-lg border border-border">
      <table className="w-full text-sm">
        <caption className="sr-only">{caption}</caption>
        <thead>
          <tr className="border-b border-border bg-muted/40">
            {view.columns.map((c) => (
              <th key={c.key} scope="col" className={cn("px-3 py-2 font-semibold", numeric(c.kind) ? "text-right" : "text-left")}>{c.label}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {view.rows.map((row, r) => (
            <tr key={`${r}-${String(row.cells[0])}`} className={cn("border-b border-border last:border-0", ROW_CLASS[row.kind])}>
              {view.columns.map((c, i) => (
                <td key={c.key} className={cn("px-3 py-2 tabular-nums", numeric(c.kind) ? "text-right" : "text-left")}>
                  {cellOf(view, row, i)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function ReportChartCard({ view }: Readonly<{ view: HrReportView }>) {
  const [params, setParams] = useSearchParams();
  const { label } = HR_REPORTS[view.key];
  const by = view.filters.by;
  const title = by ? `${label} by ${HR_REPORT_BREAKDOWN_LABELS[by].toLowerCase()}` : label;
  const table = !view.chart || params.get("view") === "table";
  const summary = view.chart ? chartSummary(view) : "";
  return (
    <section className={HR_CARD_CLASS} aria-label={title}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-semibold">{title}</h2>
        {view.chart && (
          <Segmented
            label="Show as"
            value={table ? "table" : "chart"}
            onChange={(v) => setParams(withFilter(params, "view", v === "table" ? "table" : ""), { replace: true })}
            options={[{ value: "chart", label: "Chart" }, { value: "table", label: "Table" }]}
          />
        )}
      </div>
      {summary && <p className="text-xs text-muted-foreground">{summary}</p>}
      {table ? <Table view={view} caption={title} /> : <ReportChart view={view} summary={summary} />}
    </section>
  );
}
