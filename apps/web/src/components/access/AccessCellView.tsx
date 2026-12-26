/** One state of one module for one column. Each state has its own icon AND word, so it never rests on colour. */
import { Ban, Check, CircleSlash, Lock, Minus, Power, SquareMinus, type LucideIcon } from "lucide-react";
import type { AccessStateKey } from "@timesheet/shared";
import { cn } from "../../lib/utils";

export const STATE_LOOK: Record<AccessStateKey, { icon: LucideIcon; short: string; long: string; className: string }> = {
  on: { icon: Check, short: "On", long: "On", className: "border-primary/40 bg-primary/10 text-primary" },
  off: { icon: Minus, short: "Off", long: "Off", className: "border-dashed border-muted-foreground/60 bg-background text-foreground" },
  partly: { icon: SquareMinus, short: "Some", long: "Partly on", className: "border-amber-500/60 bg-amber-500/10 text-amber-800 dark:text-amber-200" },
  always_on: { icon: Lock, short: "Always", long: "Always on", className: "border-transparent bg-muted/60 text-muted-foreground" },
  not_in_plan: { icon: CircleSlash, short: "Plan", long: "Not in your plan", className: "border-transparent bg-muted/40 text-muted-foreground" },
  module_off: { icon: Power, short: "Closed", long: "Switched off for the workspace", className: "border-transparent bg-muted/40 text-muted-foreground" },
  not_available: { icon: Ban, short: "N/A", long: "Not available for this role", className: "border-transparent text-muted-foreground" }
};

export function StateChip({ state, changed = false, className }: Readonly<{ state: AccessStateKey; changed?: boolean; className?: string }>) {
  const look = STATE_LOOK[state];
  return (
    <span className={cn("relative inline-flex h-9 min-w-[3.75rem] flex-col items-center justify-center rounded-md border px-1 leading-none", look.className, className)}>
      <look.icon className="h-3.5 w-3.5" aria-hidden="true" />
      <span className="mt-0.5 text-[10px] font-semibold">{look.short}</span>
      {changed && <span aria-hidden="true" className="absolute -right-1 -top-1 h-2.5 w-2.5 rounded-full border-2 border-card bg-amber-500" />}
    </span>
  );
}

export function StateLegend({ states = Object.keys(STATE_LOOK) as AccessStateKey[] }: Readonly<{ states?: readonly AccessStateKey[] }>) {
  return (
    <ul aria-label="What the cells mean" className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
      {states.map((state) => {
        const look = STATE_LOOK[state];
        return (
          <li key={state} className="inline-flex items-center gap-1.5">
            <look.icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            {look.short === look.long ? look.long : `${look.short}: ${look.long.toLowerCase()}`}
          </li>
        );
      })}
      <li className="inline-flex items-center gap-1.5">
        <span aria-hidden="true" className="h-2.5 w-2.5 rounded-full bg-amber-500" />
        Changed, not saved
      </li>
    </ul>
  );
}
