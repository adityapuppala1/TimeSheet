import { Check } from "lucide-react";
import type { ReactNode } from "react";
import { stepState } from "../../../lib/hr-ui-kit";
import { cn } from "../../../lib/utils";

const STATE_TEXT = { done: " (done)", current: " (current step)", upcoming: " (not yet)" } as const;

export interface HrStep {
  id: string;
  label: string;
  /** Short line under the label (a date, "Waiting on HR"). */
  hint?: ReactNode;
}

/**
 * A numbered step rail (React Bits "Stepper" idea, CSS only). An ordered list, so a screen reader hears
 * "list, 3 items"; the active step carries aria-current="step" and each state is also written as visually
 * hidden text, never colour alone. `current` is the index of the active step (steps.length = all done, -1 = none).
 * Horizontal from `sm` up when `orientation` is "auto" (the default: vertical at 360px), or always one way.
 */
export function HrStepper({
  steps,
  current,
  orientation = "auto",
  className,
  label
}: Readonly<{ steps: readonly HrStep[]; current: number; orientation?: "auto" | "vertical" | "horizontal"; className?: string; label?: string }>) {
  const horizontal = orientation !== "vertical";
  return (
    <ol aria-label={label} className={cn("hr-stepper grid min-w-0 gap-3", horizontal && (orientation === "auto" ? "sm:grid-flow-col sm:auto-cols-fr" : "grid-flow-col auto-cols-fr"), className)}>
      {steps.map((s, i) => {
        const state = stepState(i, current);
        return (
          <li key={s.id} aria-current={state === "current" ? "step" : undefined} data-state={state} className="hr-step relative flex min-w-0 items-start gap-3">
            <span
              aria-hidden="true"
              className={cn(
                "grid h-8 w-8 shrink-0 place-items-center rounded-full border text-xs font-semibold transition-colors",
                state === "done" && "border-primary bg-primary text-primary-foreground",
                state === "current" && "border-primary bg-primary/10 text-primary ring-4 ring-primary/15",
                state === "upcoming" && "border-border bg-muted text-muted-foreground"
              )}
            >
              {state === "done" ? <Check className="h-4 w-4" /> : i + 1}
            </span>
            <span className="grid min-w-0 gap-0.5 pt-1">
              <span className={cn("min-w-0 break-words text-sm", state === "upcoming" ? "text-muted-foreground" : "font-medium")}>
                {s.label}
                <span className="sr-only">{STATE_TEXT[state]}</span>
              </span>
              {s.hint && <span className="min-w-0 break-words text-xs text-muted-foreground">{s.hint}</span>}
            </span>
          </li>
        );
      })}
    </ol>
  );
}
