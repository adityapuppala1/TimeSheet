/**
 * WHAT: one bar a day. A day with fewer than 5 people is hatched and a day nothing is known of is grey, so neither looks like 0. With
 * the keyboard the arrow keys go from day to day, and the line under the chart says the day; a mouse gets the same as a tooltip.
 */
import { useState, type KeyboardEvent } from "react";
import { Bar, BarChart, CartesianGrid, Cell, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { axisTicks, chartSummary, type DayPoint } from "../../../lib/buddy-dashboard";
import { usePrefersReducedMotion } from "../../../lib/use-motion";

const TICK = { fontSize: 11, fill: "hsl(var(--muted-foreground))" };
const HATCH = "url(#buddy-few)";
const GREY = "hsl(var(--muted-foreground) / 0.18)";

function DayTip({ active, payload }: Readonly<{ active?: boolean; payload?: { payload: DayPoint }[] }>) {
  const point = active ? payload?.[0]?.payload : undefined;
  if (!point) return null;
  return (
    <div className="rounded-lg border border-border bg-popover px-2.5 py-1.5 text-xs text-popover-foreground shadow-md">
      <p className="text-muted-foreground">{point.label}</p>
      <p className="font-semibold">{point.text}</p>
    </div>
  );
}

const Key = ({ fill, text }: Readonly<{ fill: string; text: string }>) => (
  <li className="inline-flex items-center gap-1.5">
    <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
      <rect width="14" height="14" rx="3" fill={fill} stroke="hsl(var(--muted-foreground))" />
    </svg>
    {text}
  </li>
);

const Hatch = () => (
  <defs>
    <pattern id="buddy-few" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
      <rect width="6" height="6" fill="hsl(var(--card))" />
      <rect width="2.5" height="6" fill="hsl(var(--muted-foreground))" />
    </pattern>
  </defs>
);

export default function DayChart({ points, label, inBytes, format }: Readonly<{ points: DayPoint[]; label: string; inBytes: boolean; format: (value: number) => string }>) {
  const reduced = usePrefersReducedMotion();
  const [at, setAt] = useState<number | null>(null);
  const ticks = axisTicks(Math.max(1, ...points.map((p) => p.value ?? 0)), inBytes);
  const highest = ticks[4];
  const data = points.map((p) => ({ ...p, fewMark: p.few ? highest * 0.08 : 0, unknown: p.value === null && !p.few ? highest : 0 }));
  const chosen = at === null ? undefined : points[at];
  const few = points.some((p) => p.few);
  const unknown = data.some((p) => p.unknown);
  const soFar = points.some((p) => p.today && p.value !== null);

  const move = (event: KeyboardEvent) => {
    const last = points.length - 1;
    const to = { ArrowLeft: Math.max(0, (at ?? last + 1) - 1), ArrowRight: Math.min(last, (at ?? -1) + 1), Home: 0, End: last }[event.key];
    if (to === undefined) return;
    event.preventDefault();
    setAt(to);
  };

  return (
    <div className="grid min-w-0 gap-2">
      <svg width="0" height="0" className="absolute" aria-hidden="true">
        <Hatch />
      </svg>
      <div
        role="group"
        aria-roledescription="chart"
        aria-label={`${chartSummary(points, label)} Use the left and right arrow keys to go through the days.`}
        tabIndex={0}
        onKeyDown={move}
        onBlur={() => setAt(null)}
        className="focus-ring h-56 w-full min-w-0 rounded-md"
      >
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={data} margin={{ top: 8, right: 4, bottom: 0, left: 0 }} barCategoryGap={points.length > 40 ? 1 : "18%"} accessibilityLayer={false}>
            <CartesianGrid vertical={false} stroke="hsl(var(--border))" />
            <XAxis dataKey="label" tickFormatter={(text: string) => (text.endsWith("so far)") ? "Today" : text)} tick={TICK} tickLine={false} axisLine={false} interval="preserveStartEnd" minTickGap={24} />
            <YAxis tick={TICK} tickLine={false} axisLine={false} allowDecimals={false} width={52} domain={[0, highest]} ticks={ticks} tickFormatter={format} />
            <Tooltip content={<DayTip />} cursor={{ fill: "hsl(var(--muted))", fillOpacity: 0.6 }} isAnimationActive={!reduced} />
            {chosen && <ReferenceLine x={chosen.label} stroke="hsl(var(--foreground))" strokeWidth={2} />}
            <Bar dataKey="value" stackId="day" fill="var(--chart-1)" isAnimationActive={!reduced} radius={[3, 3, 0, 0]}>
              {data.map((p) => (
                <Cell key={p.day} {...(p.today ? { fillOpacity: 0.35, stroke: "var(--chart-1)", strokeDasharray: "3 2", strokeWidth: 1.5 } : {})} />
              ))}
            </Bar>
            <Bar dataKey="fewMark" stackId="day" fill={HATCH} stroke="hsl(var(--muted-foreground))" isAnimationActive={false} />
            <Bar dataKey="unknown" stackId="day" fill={GREY} isAnimationActive={false} />
          </BarChart>
        </ResponsiveContainer>
      </div>
      {(few || unknown || soFar) && (
        <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground" aria-label="Marks in the chart">
          {few && <Key fill={HATCH} text="Fewer than 5 people, so not shown" />}
          {unknown && <Key fill={GREY} text="Not known" />}
          {soFar && <Key fill="color-mix(in srgb, var(--chart-1) 35%, transparent)" text="Today, so far (in no total)" />}
        </ul>
      )}
      <p className="min-h-[20px] text-sm" aria-live="polite" data-chart-day>{chosen ? `${chosen.label}: ${chosen.text}` : ""}</p>
    </div>
  );
}
