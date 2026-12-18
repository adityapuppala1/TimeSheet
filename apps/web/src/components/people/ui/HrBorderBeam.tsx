import { cn } from "../../../lib/utils";

/**
 * Magic UI "Border Beam", CSS only: a short bright arc travelling round the edge of the parent. Put it as the
 * LAST child of a `relative` card (it is absolutely positioned, aria-hidden, takes no pointer events). Turned
 * off under prefers-reduced-motion (`.hr-beam` in index.css). House rule: at most ONE per page, on the single
 * thing the person should do next. `duration` is seconds for one lap.
 */
export function HrBorderBeam({ className, duration = 6 }: Readonly<{ className?: string; duration?: number }>) {
  return <span aria-hidden="true" data-hr-beam="" className={cn("hr-beam", className)} style={{ ["--hr-beam-duration" as string]: `${duration}s` }} />;
}
