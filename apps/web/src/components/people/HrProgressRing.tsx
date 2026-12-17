/** Progress visuals for the HR checklist and storage screens. Fill once on mount; static under reduced motion. */
import { useEffect, useState, type ReactNode } from "react";
import { cn } from "../../lib/utils";

const RADIUS = 44;
const LENGTH = 2 * Math.PI * RADIUS;
const TONE = { ok: "text-primary", warning: "text-warning", danger: "text-destructive" } as const;
type Tone = keyof typeof TONE;

const clamp = (fraction: number) => (Number.isFinite(fraction) ? Math.min(1, Math.max(0, fraction)) : 0);

function useFilled(fraction: number) {
  const [shown, setShown] = useState(0);
  useEffect(() => setShown(clamp(fraction)), [fraction]);
  return shown;
}

/** Decorative ring with a centred label. The caller supplies the accessible text or role. */
export function HrProgressRing({ fraction, tone = "ok", className, children }: Readonly<{ fraction: number; tone?: Tone; className?: string; children: ReactNode }>) {
  const shown = useFilled(fraction);
  return (
    <span className={cn("relative grid h-24 w-24 shrink-0 place-items-center", className)}>
      <svg viewBox="0 0 100 100" className="absolute inset-0 h-full w-full -rotate-90" aria-hidden="true">
        <circle cx="50" cy="50" r={RADIUS} fill="none" strokeWidth="8" className="stroke-muted" />
        {shown > 0 && (
          <circle cx="50" cy="50" r={RADIUS} fill="none" strokeWidth="8" strokeLinecap="round" stroke="currentColor" strokeDasharray={LENGTH} strokeDashoffset={LENGTH * (1 - shown)} className={cn(TONE[tone], "motion-safe:transition-[stroke-dashoffset] motion-safe:duration-700 motion-safe:ease-out")} />
        )}
      </svg>
      <span className="relative text-lg font-black tabular-nums">{children}</span>
    </span>
  );
}

/** Decorative thin bar; the figure is always written next to it by the caller. */
export function HrProgressBar({ fraction, className }: Readonly<{ fraction: number; className?: string }>) {
  const shown = useFilled(fraction);
  return (
    <span aria-hidden="true" className={cn("block h-1.5 w-full overflow-hidden rounded-full bg-muted", className)}>
      <span className="block h-full origin-left rounded-full bg-primary motion-safe:transition-transform motion-safe:duration-700 motion-safe:ease-out" style={{ transform: `scaleX(${shown})` }} />
    </span>
  );
}
