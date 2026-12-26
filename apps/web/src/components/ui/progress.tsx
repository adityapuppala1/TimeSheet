import * as React from "react";
import * as ProgressPrimitive from "@radix-ui/react-progress";
import { cn } from "../../lib/utils";

export const Progress = React.forwardRef<
  React.ElementRef<typeof ProgressPrimitive.Root>,
  /* `indicatorClassName` so a caller can colour the FILL — a utilisation meter that turns amber
     past 75% and red past 90% needs the bar itself to change, and `className` only ever reached
     the track. Optional, so every existing call site keeps the primary fill it had. */
  React.ComponentPropsWithoutRef<typeof ProgressPrimitive.Root> & { indicatorClassName?: string }
>(({ className, value, indicatorClassName, ...props }, ref) => (
  <ProgressPrimitive.Root
    ref={ref}
    // Radix reads this for aria-valuenow: without it a screen reader hears a bar with no value. Clamped, as it refuses more than 100.
    value={value == null ? value : Math.min(100, Math.max(0, value))}
    className={cn("relative h-2 w-full overflow-hidden rounded-full bg-muted", className)}
    {...props}
  >
    <ProgressPrimitive.Indicator
      className={cn("h-full w-full flex-1 bg-primary transition-transform", indicatorClassName)}
      style={{ transform: `translateX(-${100 - (value ?? 0)}%)` }}
    />
  </ProgressPrimitive.Root>
));
Progress.displayName = ProgressPrimitive.Root.displayName;
