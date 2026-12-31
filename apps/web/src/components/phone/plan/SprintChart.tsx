/** Work left, for a narrow screen: the same figures as the desktop chart, with small axes and a key under it. */
import { Area, ComposedChart, Line, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";

export interface ChartPoint {
  date: string;
  remaining: number | null;
  ideal: number | null;
}

export default function SprintChart({ data, counts }: Readonly<{ data: ChartPoint[]; counts: boolean }>) {
  const real = counts ? "Open tickets" : "Points left";
  return (
    <>
      <div className="plan-chart" role="img" aria-label={`Work left, day by day, from ${data[0]?.date} to ${data.at(-1)?.date}`}>
        <ResponsiveContainer width="100%" height="100%">
          <ComposedChart data={data} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
            <XAxis dataKey="date" stroke="hsl(var(--muted-foreground))" fontSize={12} tickLine={false} interval="preserveStartEnd" minTickGap={24} />
            <YAxis width={30} stroke="hsl(var(--muted-foreground))" fontSize={12} tickLine={false} axisLine={false} allowDecimals={false} />
            <Tooltip contentStyle={{ background: "hsl(var(--popover))", border: "1px solid hsl(var(--border))", borderRadius: 8, color: "hsl(var(--popover-foreground))" }} />
            <Area type="monotone" dataKey="remaining" name={real} stroke="hsl(var(--primary))" strokeWidth={2.5} fill="hsl(var(--primary) / 0.12)" connectNulls={false} isAnimationActive={false} />
            {!counts && <Line type="linear" dataKey="ideal" name="Plan" stroke="hsl(var(--muted-foreground))" strokeDasharray="4 4" strokeWidth={1.5} dot={false} isAnimationActive={false} />}
          </ComposedChart>
        </ResponsiveContainer>
      </div>
      <p className="plan-key">
        <span data-k="real">{real}</span>
        {!counts && <span data-k="plan">Plan</span>}
      </p>
    </>
  );
}
