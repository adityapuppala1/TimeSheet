/**
 * The punch-in pop-up's biometric-style visual. Presentation only: it is told which phase the flow is
 * in and draws it; it holds no logic and calls nothing.
 *
 *   idle       a fingerprint under a quietly breathing ring
 *   locating   a map pin with pulsing radar rings and a sweeping arc
 *   verifying  a face frame with a scan line passing over it
 *   saving     the ring spins
 *   done       the ring closes and the icon morphs to a check
 *   error      a red ring and an alert mark (no animation to wait on)
 *
 * MOTION: every moving part is a transform or opacity on its own layer (rotate, scale, translateY),
 * declared in index.css behind `prefers-reduced-motion: no-preference` and driven by CSS alone, so
 * there is no requestAnimationFrame and no layout. Under reduced motion each phase is a still picture
 * with the same meaning; the check just appears. The one stroke-dashoffset (the check being drawn)
 * runs once, on a 24px path.
 */
import { AlertTriangle, Fingerprint, MapPin, ScanFace } from "lucide-react";
import { cn } from "../lib/utils";

export type ScanMode = "idle" | "locating" | "verifying" | "saving" | "done" | "error";

const RING_R = 56;
const RING_C = 2 * Math.PI * RING_R;

const TONE: Record<ScanMode, string> = {
  idle: "text-primary",
  locating: "text-primary",
  verifying: "text-primary",
  saving: "text-primary",
  done: "text-success",
  error: "text-destructive"
};

/** A closed ring when done, hidden when idle, otherwise the quarter arc that spins. */
function dashOffset(mode: ScanMode): number {
  if (mode === "done") return 0;
  if (mode === "idle") return RING_C;
  return RING_C * 0.72;
}

export function PunchScan({ mode, accuracyLabel, className }: Readonly<{ mode: ScanMode; accuracyLabel?: string | null; className?: string }>) {
  const tone = TONE[mode];
  return (
    <div className={cn("grid justify-items-center gap-1.5", className)} data-testid="punch-scan" data-mode={mode}>
      <div className={cn("scan-stage relative grid h-32 w-32 place-items-center", tone)} data-mode={mode}>
        <svg viewBox="0 0 128 128" className="absolute inset-0 h-full w-full" aria-hidden="true" focusable="false">
          {/* the track, always there */}
          <circle cx="64" cy="64" r={RING_R} fill="none" stroke="currentColor" strokeOpacity="0.14" strokeWidth="3" />
          {/* the progress ring: a quarter arc that sweeps, a full ring when done */}
          <g transform="rotate(-90 64 64)">
          <circle
            cx="64"
            cy="64"
            r={RING_R}
            fill="none"
            stroke="currentColor"
            strokeWidth="3"
            strokeLinecap="round"
            className={cn("scan-arc", (mode === "locating" || mode === "verifying" || mode === "saving") && "scan-arc-spin")}
            strokeDasharray={RING_C}
            strokeDashoffset={dashOffset(mode)}
            style={{ transformOrigin: "64px 64px", opacity: mode === "idle" ? 0 : 1 }}
          />
          </g>
        </svg>

        {mode === "locating" && (
          <>
            <span className="scan-pulse absolute h-20 w-20 rounded-full border-2 border-current" />
            <span className="scan-pulse scan-pulse-late absolute h-20 w-20 rounded-full border-2 border-current" />
          </>
        )}
        {mode === "idle" && <span className="scan-breathe absolute h-24 w-24 rounded-full border border-current opacity-20" />}

        <span className="relative grid h-20 w-20 place-items-center overflow-hidden rounded-full bg-current/10">
          {mode === "idle" && <Fingerprint className="h-11 w-11" strokeWidth={1.5} />}
          {mode === "locating" && <MapPin className="scan-pin h-10 w-10" strokeWidth={1.75} />}
          {(mode === "verifying" || mode === "saving") && <ScanFace className="h-10 w-10" strokeWidth={1.5} />}
          {mode === "error" && <AlertTriangle className="h-10 w-10" strokeWidth={1.75} />}
          {mode === "done" && (
            <svg viewBox="0 0 24 24" className="h-11 w-11" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M5 12.5l4.5 4.5L19 7.5" className="scan-check" pathLength={1} strokeDasharray={1} />
            </svg>
          )}
          {(mode === "locating" || mode === "verifying") && <span className="scan-line absolute inset-x-2 top-0 h-0.5 rounded-full bg-current" />}
        </span>
      </div>
      {accuracyLabel && (
        <p className="scan-fade rounded-full border border-border bg-muted/50 px-2.5 py-0.5 text-xs text-muted-foreground" data-testid="punch-accuracy">
          Location found · {accuracyLabel}
        </p>
      )}
    </div>
  );
}
