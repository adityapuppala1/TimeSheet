/**
 * The two charts of insights: labelled bars (the app's RankedBars, one hue, the number beside each bar) and a line
 * per series with its value written at every point. Lines differ by dash and marker, never by colour alone.
 * The table beside a chart is the caller's, so the Chart and Table choice sits in the card.
 */
import { CartesianGrid, LabelList, Line, LineChart, ResponsiveContainer, XAxis, YAxis } from "recharts";
import { usePrefersReducedMotion } from "../../../lib/use-motion";
import { cn } from "../../../lib/utils";
import { RankedBars } from "../../RankedBars";

export interface Series {
  label: string;
  values: Array<number | null>;
}

const LINES = [
  { stroke: "hsl(var(--primary))", dash: undefined, square: false, words: "solid line, round marks" },
  { stroke: "hsl(var(--foreground))", dash: "7 5", square: true, words: "dashed line, square marks" },
  { stroke: "hsl(var(--muted-foreground))", dash: "2 4", square: false, words: "dotted line, round marks" }
] as const;

function Marker({ cx, cy, square, stroke }: Readonly<{ cx?: number; cy?: number; square: boolean; stroke: string }>) {
  if (cx === undefined || cy === undefined) return null;
  return square ? <rect x={cx - 4} y={cy - 4} width={8} height={8} fill="hsl(var(--card))" stroke={stroke} strokeWidth={2} /> : <circle cx={cx} cy={cy} r={4} fill={stroke} />;
}

export function InsightLine({ labels, series, summary, low = false }: Readonly<{ labels: string[]; series: Series[]; summary: string; low?: boolean }>) {
  const reduced = usePrefersReducedMotion();
  const lines = series.slice(0, LINES.length);
  const data = labels.map((label, i) => ({ label, ...Object.fromEntries(lines.map((s, n) => [`v${n}`, s.values[i] ?? null])) }));
  return (
    <div className="grid min-w-0 gap-2">
      {lines.length > 1 && (
        <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs" aria-label="Chart legend">
          {lines.map((s, n) => (
            <li key={s.label} className="inline-flex items-center gap-1.5">
              <svg width="34" height="10" viewBox="0 0 34 10" aria-hidden="true">
                <path d="M0 5H34" stroke={LINES[n]!.stroke} strokeWidth="2" strokeDasharray={LINES[n]!.dash} fill="none" />
                <Marker cx={17} cy={5} square={LINES[n]!.square} stroke={LINES[n]!.stroke} />
              </svg>
              {`${s.label}: ${LINES[n]!.words}`}
            </li>
          ))}
        </ul>
      )}
      <div className={cn("w-full min-w-0", low ? "h-40" : "h-64")} role="img" aria-label={summary}>
        <ResponsiveContainer width="100%" height="100%">
          <LineChart data={data} margin={{ top: 20, right: 16, bottom: 0, left: -16 }}>
            <CartesianGrid vertical={false} stroke="hsl(var(--border))" />
            <XAxis dataKey="label" tick={{ fontSize: 11, fill: "hsl(var(--muted-foreground))" }} tickLine={false} axisLine={false} />
            <YAxis allowDecimals={false} domain={["auto", "auto"]} tick={{ fontSize: 11, fill: "hsl(var(--muted-foreground))" }} tickLine={false} axisLine={false} />
            {lines.map((s, n) => (
              <Line
                key={s.label}
                dataKey={`v${n}`}
                name={s.label}
                stroke={LINES[n]!.stroke}
                strokeWidth={2}
                strokeDasharray={LINES[n]!.dash}
                isAnimationActive={!reduced}
                dot={(p: { cx?: number; cy?: number; index?: number }) => <Marker key={p.index} cx={p.cx} cy={p.cy} square={LINES[n]!.square} stroke={LINES[n]!.stroke} />}
              >
                {lines.length === 1 && <LabelList dataKey={`v${n}`} position="top" fontSize={11} fill="hsl(var(--foreground))" />}
              </Line>
            ))}
          </LineChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
}

/** Plain counts: the app's RankedBars, in the order given. */
export function InsightBars({ rows, label }: Readonly<{ rows: Array<{ label: string; value: number }>; label: string }>) {
  const words = rows.map((r) => `${r.label} ${r.value}`).join(", ");
  return <RankedBars bars={rows} ariaLabel={`${label}. ${words}`} valueHeading={label} labelHeading="Group" formatValue={(v) => v.toLocaleString("en-US")} />;
}

/** Bars whose value reads in words of their own ("54 of 60"), in the same look. `share` is 0 to 1. */
export function ShareBars({ rows, label }: Readonly<{ rows: Array<{ id: string; label: string; share: number; text: string }>; label: string }>) {
  return (
    <ul role="img" aria-label={`${label}. ${rows.map((r) => [r.label, r.text].join(" ")).join(", ")}`} className="grid gap-1.5">
      {rows.map((r) => (
        <li key={r.id} className="grid min-w-0 grid-cols-[minmax(0,7.5rem)_minmax(0,1fr)] items-center gap-2 text-xs sm:grid-cols-[minmax(0,12rem)_minmax(0,1fr)]">
          <span className="truncate text-muted-foreground" title={r.label}>{r.label}</span>
          <span className="flex min-w-0 items-center gap-1.5 border-l border-border/70">
            <span aria-hidden="true" className="block h-4 min-w-0 rounded-r-[4px] bg-primary" style={{ width: `${Math.min(1, Math.max(0, r.share)) * 72}%` }} />
            <span className="shrink-0 font-medium tabular-nums text-foreground">{r.text}</span>
          </span>
        </li>
      ))}
    </ul>
  );
}
