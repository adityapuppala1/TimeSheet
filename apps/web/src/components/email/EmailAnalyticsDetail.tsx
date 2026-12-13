/**
 * WHAT: three pieces of the Email templates → Analytics tab that outgrew the page file:
 *   - `OutcomeMixCard`: the all-time delivered / in-flight / failed mix as a donut with a
 *     proportional legend;
 *   - `DayComparisonCard`: today so far against yesterday, outcome by outcome, as paired bars with
 *     a judged delta per row;
 *   - `HourlyBreakdownDialog`: the drill-in behind a bar on the daily chart, one day hour by hour
 *     and template by template.
 * WHY THESE SHAPES: the old cards were a single stacked bar and two text boxes, which read fine on
 * one desktop width and badly everywhere else. A fixed-size donut and paired bars keep their
 * proportions at any width: they sit side by side when there is room and stack when there is not,
 * with no chart that has to shrink below legibility.
 * Chart conventions match pages/EmailTemplates.tsx and pages/Insights.tsx: CSS-variable colours
 * only (both themes work with no JS theme lookup), and outcome colours are reserved status colours
 * in a fixed order — delivered, in flight, failed.
 */
import { useQuery } from "@tanstack/react-query";
import { ChevronLeft, ChevronRight, Search, X } from "lucide-react";
import { useMemo, useState } from "react";
import { Bar, BarChart, CartesianGrid, Cell, Pie, PieChart, ResponsiveContainer, Tooltip as RTooltip, XAxis, YAxis } from "recharts";
import { computeTrend, trendText } from "../../lib/trend";
import { cn } from "../../lib/utils";
import { emailTemplateApi, type EmailAnalytics, type EmailHourlyTemplateRow } from "../../services/api";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "../ui/card";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "../ui/dialog";
import { EmptyState } from "../ui/empty-state";
import { Input } from "../ui/input";
import { Skeleton } from "../ui/skeleton";

export const AXIS_STYLE = { stroke: "hsl(var(--muted-foreground))", fontSize: 12 };
export const TOOLTIP_STYLE = {
  contentStyle: { background: "hsl(var(--popover))", border: "1px solid hsl(var(--border))", borderRadius: 8, color: "hsl(var(--popover-foreground))" }
};
export const GRID_STYLE = { strokeDasharray: "3 3", stroke: "hsl(var(--border))" };

// Delivery outcome is state, not identity — reserved status colors, never reused as a generic
// categorical hue. Order is fixed: delivered, in flight, failed.
export const OUTCOME_COLOR = {
  sent: "hsl(var(--success))",
  queued: "hsl(var(--warning))",
  failed: "hsl(var(--destructive))"
};
export const OUTCOME_LABEL = { sent: "Delivered", queued: "In flight", failed: "Failed" };
const OUTCOMES = ["sent", "queued", "failed"] as const;

/** Share of a total, with one decimal below 10% where a rounded "4%" would hide a real difference. */
function share(n: number, total: number): string {
  if (total <= 0) return "0%";
  const pct = (n / total) * 100;
  return pct > 0 && pct < 10 ? `${pct.toFixed(1)}%` : `${Math.round(pct)}%`;
}

/* ============================== Delivery outcome ============================== */

export function OutcomeMixCard({ totals }: { totals: EmailAnalytics["totals"] }) {
  const slices = OUTCOMES.map((outcome) => ({ outcome, value: totals[outcome] })).filter((s) => s.value > 0);
  const deliveredPct = totals.total > 0 ? Math.round((totals.sent / totals.total) * 100) : 0;
  const judged = totals.sent + totals.failed;
  const healthy = judged === 0 || totals.sent / judged >= 0.9;

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Delivery outcome</CardTitle>
        <CardDescription>All-time mix across every template · {totals.total.toLocaleString()} logged.</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col items-center gap-5 sm:flex-row sm:items-center">
        {/* Fixed pixel size, no ResponsiveContainer: a donut has no useful "stretch", and a fixed
            box can never collapse to zero width in a grid cell the way a responsive chart can. */}
        <div className="relative h-36 w-36 shrink-0" role="img" aria-label={`${deliveredPct}% of logged email delivered`}>
          <PieChart width={144} height={144}>
            <Pie
              data={slices.length > 0 ? slices : [{ outcome: "none", value: 1 }]}
              dataKey="value"
              nameKey="outcome"
              innerRadius={50}
              outerRadius={70}
              startAngle={90}
              endAngle={-270}
              stroke="hsl(var(--card))"
              strokeWidth={2}
              isAnimationActive={false}
            >
              {slices.length > 0
                ? slices.map((s) => <Cell key={s.outcome} fill={OUTCOME_COLOR[s.outcome]} />)
                : <Cell fill="hsl(var(--muted))" />}
            </Pie>
            {slices.length > 0 && (
              <RTooltip
                {...TOOLTIP_STYLE}
                formatter={(value: number, name: string) => [value.toLocaleString(), OUTCOME_LABEL[name as keyof typeof OUTCOME_LABEL] ?? name]}
              />
            )}
          </PieChart>
          <div className="pointer-events-none absolute inset-0 grid place-items-center text-center">
            <div>
              <p className={cn("text-2xl leading-none font-black tracking-tight tabular-nums", healthy ? "text-foreground" : "text-destructive")}>
                {deliveredPct}%
              </p>
              <p className="mt-1 text-[11px] text-muted-foreground">delivered</p>
            </div>
          </div>
        </div>

        <div className="grid w-full min-w-0 gap-3">
          {OUTCOMES.map((outcome) => (
            <div key={outcome} className="grid gap-1">
              <div className="flex items-baseline justify-between gap-2 text-sm">
                <span className="inline-flex min-w-0 items-center gap-2">
                  <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: OUTCOME_COLOR[outcome] }} />
                  <span className="truncate">{OUTCOME_LABEL[outcome]}</span>
                </span>
                <span className="shrink-0 tabular-nums">
                  <span className="font-semibold">{totals[outcome].toLocaleString()}</span>
                  <span className="ml-1.5 text-xs text-muted-foreground">{share(totals[outcome], totals.total)}</span>
                </span>
              </div>
              <div className="h-1.5 overflow-hidden rounded-full bg-muted">
                <div
                  className="h-full rounded-full"
                  style={{ width: `${totals.total > 0 ? (totals[outcome] / totals.total) * 100 : 0}%`, background: OUTCOME_COLOR[outcome] }}
                />
              </div>
            </div>
          ))}
          <p className="text-xs text-muted-foreground">
            {totals.test.toLocaleString()} of these were test sends from this screen.
          </p>
        </div>
      </CardContent>
    </Card>
  );
}

/* ============================== Today vs yesterday ============================== */

/** Green or red only when the change carries a judgement; flat and value-neutral changes stay grey. */
function trendTone(trend: ReturnType<typeof computeTrend>): "muted" | "success" | "destructive" {
  if (!trend || trend.direction === "flat" || trend.good === null) return "muted";
  return trend.good ? "success" : "destructive";
}

type DayCounts = EmailAnalytics["today"];

const COMPARISON_ROWS: Array<{ id: "total" | (typeof OUTCOMES)[number]; label: string; color: string; higherIsBetter: boolean | null }> = [
  { id: "total", label: "All sends", color: "hsl(var(--primary))", higherIsBetter: null },
  { id: "sent", label: OUTCOME_LABEL.sent, color: OUTCOME_COLOR.sent, higherIsBetter: true },
  { id: "queued", label: OUTCOME_LABEL.queued, color: OUTCOME_COLOR.queued, higherIsBetter: null },
  { id: "failed", label: OUTCOME_LABEL.failed, color: OUTCOME_COLOR.failed, higherIsBetter: false }
];

export function DayComparisonCard({ today, yesterday }: { today: DayCounts; yesterday: DayCounts }) {
  const asOf = new Date().toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Today vs. yesterday</CardTitle>
        <CardDescription>
          Today so far (as of {asOf}) against the whole of yesterday — today is still filling up.
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-3.5">
        {COMPARISON_ROWS.map((row) => {
          const now = today[row.id];
          const before = yesterday[row.id];
          const max = Math.max(now, before, 1);
          const trend = computeTrend(now, before, row.higherIsBetter);
          const tone = trendTone(trend);
          return (
            <div key={row.id} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1.5">
              <div className="flex min-w-0 items-center gap-2 text-sm">
                <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: row.color }} />
                <span className={cn("truncate", row.id === "total" && "font-semibold")}>{row.label}</span>
              </div>
              <div className="flex items-center justify-end gap-2 text-sm tabular-nums">
                <span className="font-semibold">{now.toLocaleString()}</span>
                <span className="text-xs text-muted-foreground">vs {before.toLocaleString()}</span>
                <Badge variant={tone} className="min-w-12 justify-center tabular-nums">
                  {trend ? trendText(trend) : "—"}
                </Badge>
              </div>
              {/* Two bars on one scale per row: solid = today, faded = yesterday. */}
              <div className="col-span-2 grid gap-1" aria-hidden>
                <div className="h-2 overflow-hidden rounded-full bg-muted">
                  <div className="h-full rounded-full transition-[width]" style={{ width: `${(now / max) * 100}%`, background: row.color }} />
                </div>
                <div className="h-2 overflow-hidden rounded-full bg-muted">
                  <div className="h-full rounded-full opacity-35 transition-[width]" style={{ width: `${(before / max) * 100}%`, background: row.color }} />
                </div>
              </div>
            </div>
          );
        })}
        <div className="flex flex-wrap gap-x-4 gap-y-1 border-t border-border pt-3 text-[11px] text-muted-foreground">
          <span className="inline-flex items-center gap-1.5"><span className="h-2 w-4 rounded-full bg-foreground/70" />Top bar: today</span>
          <span className="inline-flex items-center gap-1.5"><span className="h-2 w-4 rounded-full bg-foreground/25" />Bottom bar: yesterday</span>
        </div>
      </CardContent>
    </Card>
  );
}

/* ============================== One day, hour by hour ============================== */

const HOURS = Array.from({ length: 24 }, (_, h) => h);
const hourLabel = (h: number) => `${String(h).padStart(2, "0")}:00`;

/** `YYYY-MM-DD` ± n days, on the calendar (not 24h steps, which a DST change would break). */
export function shiftDay(dayKey: string, days: number): string {
  const d = new Date(`${dayKey}T00:00:00`);
  d.setDate(d.getDate() + days);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** A local `Date` as `YYYY-MM-DD` — never `toISOString()`, which is UTC and is yesterday's date
 *  for the first hours of every day east of Greenwich. */
export function localKey(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

interface HourlyBreakdownDialogProps {
  /** The day to show, `YYYY-MM-DD`; null closes the dialog. */
  date: string | null;
  onDateChange: (date: string | null) => void;
}

export function HourlyBreakdownDialog({ date, onDateChange }: HourlyBreakdownDialogProps) {
  const [selectedHour, setSelectedHour] = useState<number | null>(null);
  const [search, setSearch] = useState("");
  const hourly = useQuery({
    queryKey: ["email-templates", "analytics", "hourly", date],
    queryFn: () => emailTemplateApi.hourly(date!),
    enabled: Boolean(date)
  });
  const data = hourly.data;
  const isToday = date === localKey(new Date());

  const goTo = (next: string | null) => {
    setSelectedHour(null);
    if (next === null) setSearch("");
    onDateChange(next);
  };

  const peak = useMemo(() => {
    if (!data) return null;
    const best = data.hours.reduce((a, b) => (b.total > a.total ? b : a), data.hours[0]);
    return best && best.total > 0 ? best : null;
  }, [data]);

  const rows = useMemo(() => {
    if (!data) return [];
    const needle = search.trim().toLowerCase();
    const count = (row: EmailHourlyTemplateRow) => (selectedHour === null ? row.total : row.hours[selectedHour]);
    return data.templates
      .filter((row) => count(row) > 0 && (!needle || row.key.toLowerCase().includes(needle)))
      .sort((a, b) => count(b) - count(a) || a.key.localeCompare(b.key));
  }, [data, search, selectedHour]);

  const chartData = useMemo(() => (data?.hours ?? []).map((h) => ({ ...h, label: String(h.hour).padStart(2, "0") })), [data]);
  const title = date
    ? new Date(`${date}T00:00:00`).toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long", year: "numeric" })
    : "";

  return (
    <Dialog open={Boolean(date)} onOpenChange={(open) => !open && goTo(null)}>
      <DialogContent className="max-h-[92vh] w-[min(96vw,1040px)] max-w-none overflow-x-hidden overflow-y-auto sm:rounded-xl">
        <DialogHeader>
          <div className="flex flex-wrap items-start justify-between gap-3 pr-8">
            <div className="grid gap-1">
              <DialogTitle>{title}</DialogTitle>
              <DialogDescription>
                Every logged send that day, hour by hour and template by template. Click an hour on the chart to focus it.
              </DialogDescription>
            </div>
            <div className="flex items-center gap-1">
              <Button variant="outline" size="sm" onClick={() => date && goTo(shiftDay(date, -1))} aria-label="Previous day">
                <ChevronLeft className="h-4 w-4" />
              </Button>
              <Button variant="outline" size="sm" onClick={() => date && goTo(shiftDay(date, 1))} disabled={isToday} aria-label="Next day">
                <ChevronRight className="h-4 w-4" />
              </Button>
            </div>
          </div>
        </DialogHeader>

        {hourly.isLoading && (
          <div className="grid gap-3">
            <Skeleton className="h-16 w-full" />
            <Skeleton className="h-48 w-full" />
            <Skeleton className="h-40 w-full" />
          </div>
        )}
        {hourly.isError && <EmptyState compact title="Couldn't load this day" description="Close and try again in a moment." />}

        {data && data.totals.total === 0 && <EmptyState compact title="No email was logged on this day" />}

        {data && data.totals.total > 0 && (
          <div className="grid min-w-0 gap-4">
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              <SummaryTile label="Sends" value={data.totals.total.toLocaleString()} />
              <SummaryTile label="Delivered" value={data.totals.sent.toLocaleString()} className="text-success" />
              <SummaryTile label="Failed" value={data.totals.failed.toLocaleString()} className={data.totals.failed > 0 ? "text-destructive" : undefined} />
              <SummaryTile
                label="Busiest hour"
                value={peak ? `${hourLabel(peak.hour)}` : "—"}
                hint={peak ? `${peak.total.toLocaleString()} sends` : undefined}
              />
            </div>

            <div className="rounded-lg border border-border p-3">
              <div className="h-48 min-w-0">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart
                    data={chartData}
                    margin={{ left: -16, right: 4, top: 4, bottom: 0 }}
                    onClick={(state) => {
                      const index = state?.activeTooltipIndex;
                      if (typeof index !== "number") return;
                      setSelectedHour((current) => (current === index ? null : index));
                    }}
                    style={{ cursor: "pointer" }}
                  >
                    <CartesianGrid {...GRID_STYLE} vertical={false} />
                    <XAxis dataKey="label" {...AXIS_STYLE} interval="preserveStartEnd" minTickGap={8} />
                    <YAxis {...AXIS_STYLE} allowDecimals={false} />
                    <RTooltip {...TOOLTIP_STYLE} labelFormatter={(label: string) => `${label}:00 – ${label}:59`} />
                    {OUTCOMES.map((outcome, i) => (
                      <Bar
                        key={outcome}
                        dataKey={outcome}
                        name={OUTCOME_LABEL[outcome]}
                        stackId="outcome"
                        fill={OUTCOME_COLOR[outcome]}
                        radius={i === OUTCOMES.length - 1 ? [3, 3, 0, 0] : [0, 0, 0, 0]}
                        isAnimationActive={false}
                      >
                        {chartData.map((point) => (
                          <Cell key={point.hour} fillOpacity={selectedHour === null || selectedHour === point.hour ? 1 : 0.3} />
                        ))}
                      </Bar>
                    ))}
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </div>

            <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
              <div className="flex flex-wrap items-center gap-2 text-sm">
                <span className="font-semibold">Per-template breakdown</span>
                {selectedHour !== null ? (
                  <Badge variant="info" className="gap-1">
                    {hourLabel(selectedHour)} – {String(selectedHour).padStart(2, "0")}:59
                    <button type="button" onClick={() => setSelectedHour(null)} aria-label="Show the whole day" className="-mr-1 rounded-sm hover:opacity-70">
                      <X className="h-3 w-3" />
                    </button>
                  </Badge>
                ) : (
                  <span className="text-xs text-muted-foreground">whole day</span>
                )}
              </div>
              <div className="relative sm:w-56">
                <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" aria-hidden />
                <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Filter templates…" aria-label="Filter templates" className="h-9 pl-8" />
              </div>
            </div>

            {rows.length === 0 ? (
              <EmptyState compact title={selectedHour !== null ? "Nothing was sent in that hour" : "No template matches that filter"} />
            ) : (
              <div className="overflow-x-auto rounded-lg border border-border">
                <table className="w-full text-sm md:min-w-[620px]">
                  <thead className="bg-muted/40 text-xs text-muted-foreground">
                    <tr>
                      <th className="px-3 py-2 text-left font-medium">Template</th>
                      <th className="px-3 py-2 text-right font-medium">{selectedHour === null ? "Sends" : "In hour"}</th>
                      <th className="px-3 py-2 text-right font-medium">{selectedHour === null ? "Failed" : "Failed in hour"}</th>
                      <th className="hidden px-3 py-2 text-left font-medium md:table-cell">
                        <span className="flex justify-between gap-2 tabular-nums">
                          <span>00</span><span>06</span><span>12</span><span>18</span><span>23</span>
                        </span>
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((row) => (
                      <HourlyRow key={row.key} row={row} selectedHour={selectedHour} onSelectHour={setSelectedHour} />
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {rows.some((row) => row.shared) && (
            <p className="text-xs text-muted-foreground">
              Rows marked <Badge variant="warning">shared</Badge> are one log category that feeds two templates — their counts are
              the same pair, so don't add them together.
            </p>
            )}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

function SummaryTile({ label, value, hint, className }: { label: string; value: string; hint?: string; className?: string }) {
  return (
    <div className="min-w-0 rounded-lg border border-border p-3">
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className={cn("truncate text-lg font-bold tabular-nums", className)}>{value}</p>
      {hint && <p className="truncate text-[11px] text-muted-foreground">{hint}</p>}
    </div>
  );
}

function HourlyRow({
  row,
  selectedHour,
  onSelectHour
}: {
  row: EmailHourlyTemplateRow;
  selectedHour: number | null;
  onSelectHour: (hour: number | null) => void;
}) {
  const peak = Math.max(...row.hours, 1);
  const count = selectedHour === null ? row.total : row.hours[selectedHour];
  const failed = selectedHour === null ? row.failed : row.failedHours[selectedHour];
  return (
    <tr className="border-t border-border">
      <td className="px-3 py-2">
        <span className="flex min-w-0 flex-wrap items-center gap-1.5">
          <span className={cn("font-medium break-all", !row.mapped && "font-mono text-xs")}>{row.key}</span>
          {row.shared && <Badge variant="warning" title={`Shared with ${row.sharedWith.join(", ")}`}>shared</Badge>}
          {!row.mapped && <Badge variant="muted">not a template</Badge>}
          {row.test > 0 && <Badge variant="muted">{row.test} test</Badge>}
        </span>
      </td>
      <td className="px-3 py-2 text-right tabular-nums">{count.toLocaleString()}</td>
      <td className={cn("px-3 py-2 text-right tabular-nums", failed > 0 ? "font-semibold text-destructive" : "text-muted-foreground")}>
        {failed.toLocaleString()}
      </td>
      <td className="hidden px-3 py-2 md:table-cell">
        {/* 24-cell heat strip: darker = more sends in that hour, red = something failed in it. */}
        <div className="flex h-5 min-w-[192px] gap-px">
          {HOURS.map((h) => {
            const n = row.hours[h];
            const f = row.failedHours[h];
            const intensity = n === 0 ? 0 : 0.25 + 0.75 * (n / peak);
            const failedNote = f > 0 ? `, ${f} failed` : "";
            const cellLabel = `${hourLabel(h)} · ${n} send${n === 1 ? "" : "s"}${failedNote}`;
            return (
              <button
                key={h}
                type="button"
                onClick={() => onSelectHour(selectedHour === h ? null : h)}
                title={cellLabel}
                aria-label={cellLabel}
                className={cn(
                  "flex-1 rounded-[2px] transition-opacity",
                  n === 0 && "bg-muted",
                  selectedHour !== null && selectedHour !== h && "opacity-40",
                  selectedHour === h && "ring-1 ring-foreground"
                )}
                style={n === 0 ? undefined : { background: f > 0 ? OUTCOME_COLOR.failed : "hsl(var(--primary))", opacity: selectedHour === null || selectedHour === h ? intensity : intensity * 0.4 }}
              />
            );
          })}
        </div>
      </td>
    </tr>
  );
}
