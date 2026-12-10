/**
 * The period by day: a stacked bar of how many people were present, late, on leave, absent and
 * unexplained. Weekends and holidays are shaded and labelled in the legend. The status colours are
 * the attendance module's own `--status-*` tokens, every series also has an icon in the legend, and
 * unexplained is hatched, so the chart is never colour alone. A text summary sits under it.
 */
import { Bar, BarChart, CartesianGrid, ReferenceArea, ResponsiveContainer, Tooltip as ChartTip, XAxis, YAxis } from "recharts";
import { trendSummary, type TrendPoint } from "../../../lib/attendance-insights";
import { usePrefersReducedMotion } from "../../../lib/use-motion";
import { AttendanceStatusBadge } from "../AttendanceStatusBadge";

const TOOLTIP_STYLE = {
  borderRadius: 8,
  border: "1px solid hsl(var(--border))",
  background: "hsl(var(--popover))",
  color: "hsl(var(--popover-foreground))",
  fontSize: 12
};

const KIND_NOTE = { WORKING: "", WEEKEND: " (weekend)", HOLIDAY: " (holiday)" } as const;
const INK = (token: string) => `hsl(var(--status-${token}))`;
const SERIES = [
  { key: "present", label: "Present", fill: INK("present") },
  { key: "late", label: "Late", fill: INK("late") },
  { key: "leave", label: "On leave", fill: INK("leave") },
  { key: "absent", label: "Absent (reason given)", fill: INK("absent") },
  { key: "unexplained", label: "Unexplained", fill: "url(#unexplained-hatch)" }
] as const;

export function TrendLegend({ lateness }: Readonly<{ lateness: boolean }>) {
  return (
    <ul className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs" aria-label="Chart legend">
      <li><AttendanceStatusBadge statusKey="PRESENT" /></li>
      {lateness && <li><AttendanceStatusBadge statusKey="LATE" /></li>}
      <li><AttendanceStatusBadge statusKey="LEAVE" /></li>
      <li><AttendanceStatusBadge statusKey="ABSENT" label="Absent, reason given" /></li>
      <li className="inline-flex items-center gap-1.5">
        <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true" className="rounded-sm border" style={{ borderColor: INK("absent") }}>
          <path d="M-2 4l4-4M0 14L14 0M10 16l6-6" stroke={INK("absent")} strokeWidth="1.5" />
        </svg>
        <span className="font-semibold">Unexplained</span>
      </li>
      <li className="inline-flex items-center gap-1.5 text-muted-foreground">
        <span className="h-3.5 w-3.5 rounded-sm bg-muted" aria-hidden="true" />
        Weekend or holiday
      </li>
    </ul>
  );
}

export function AttendanceTrendChart({ points, lateness }: Readonly<{ points: readonly TrendPoint[]; lateness: boolean }>) {
  const reduced = usePrefersReducedMotion();
  const summary = trendSummary(points);
  const series = SERIES.filter((s) => lateness || s.key !== "late");
  return (
    <div className="grid min-w-0 gap-2">
      <TrendLegend lateness={lateness} />
      <div className="h-64 w-full min-w-0" role="img" aria-label={`Attendance by day. ${summary}`}>
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={points as TrendPoint[]} margin={{ top: 4, right: 8, bottom: 0, left: -16 }}>
            <defs>
              <pattern id="unexplained-hatch" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
                <rect width="6" height="6" fill="hsl(var(--background))" />
                <rect width="2.5" height="6" fill={INK("absent")} />
              </pattern>
            </defs>
            <CartesianGrid strokeDasharray="3 3" className="stroke-border" vertical={false} />
            {points.filter((p) => p.kind !== "WORKING").map((p) => (
              <ReferenceArea key={p.date} x1={p.label} x2={p.label} fill="hsl(var(--muted))" fillOpacity={0.9} ifOverflow="extendDomain" />
            ))}
            <XAxis dataKey="label" tick={{ fontSize: 10 }} axisLine={false} tickLine={false} interval="preserveStartEnd" minTickGap={16} />
            <YAxis tick={{ fontSize: 10 }} axisLine={false} tickLine={false} allowDecimals={false} width={34} />
            <ChartTip
              contentStyle={TOOLTIP_STYLE}
              cursor={{ fill: "hsl(var(--muted))", fillOpacity: 0.4 }}
              formatter={(v: number, name: string) => [v, SERIES.find((s) => s.key === name)?.label ?? name]}
              labelFormatter={(label: string, payload) => {
                const kind = (payload?.[0]?.payload as TrendPoint | undefined)?.kind;
                return `${label}${kind ? KIND_NOTE[kind] : ""}`;
              }}
            />
            {series.map((s) => (
              <Bar key={s.key} dataKey={s.key} stackId="day" fill={s.fill} isAnimationActive={!reduced} />
            ))}
          </BarChart>
        </ResponsiveContainer>
      </div>
      <p className="text-xs text-muted-foreground">{summary}</p>
    </div>
  );
}
