/** Small shared pieces of the phase 8 exit and pay screens. */
import { Info, TriangleAlert } from "lucide-react";
import type { ReactNode } from "react";
import type { HrOrgPerson } from "@timesheet/shared";
import { stepState } from "../../lib/hr-ui-kit";
import { cn } from "../../lib/utils";
import { PersonAvatar } from "../attendance/attendance-ui";
import { revealProps, type HrStep } from "../people/ui";
import { Badge } from "../ui/badge";

export function WorkCard({ title, badge, order = 0, className, children }: Readonly<{ title: string; badge?: ReactNode; order?: number; className?: string; children: ReactNode }>) {
  return (
    <section aria-label={title} {...revealProps(order, cn("grid min-w-0 content-start gap-3 rounded-xl border border-border bg-card p-4 shadow-xs", className))}>
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
        <h2 className="min-w-0 break-words text-base font-semibold">{title}</h2>
        {badge}
      </div>
      {children}
    </section>
  );
}

export function NoteBox({ tone = "info", role, children }: Readonly<{ tone?: "info" | "warn" | "ok"; role?: "status" | "alert"; children: ReactNode }>) {
  const Icon = tone === "warn" ? TriangleAlert : Info;
  const colours = { info: "border-info/30 bg-info/10", warn: "border-warning/40 bg-warning/10", ok: "border-success/30 bg-success/10" };
  return (
    <div role={role} className={cn("flex min-w-0 items-start gap-2 rounded-lg border p-3 text-sm", colours[tone])}>
      <Icon className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
      <div className="min-w-0 break-words">{children}</div>
    </div>
  );
}

export function PersonHeader({ person, line, children }: Readonly<{ person: HrOrgPerson; line: string; children?: ReactNode }>) {
  return (
    <div {...revealProps(0, "grid min-w-0 gap-3 rounded-xl border border-border bg-card p-4 shadow-xs")}>
      <div className="flex min-w-0 items-center gap-3">
        <PersonAvatar name={person.name} avatarUrl={person.avatarUrl} className="h-12 w-12" />
        <div className="min-w-0">
          <p className="break-words font-semibold">{person.name}</p>
          <p className="break-words text-xs text-muted-foreground">{line}</p>
        </div>
      </div>
      {children}
    </div>
  );
}

export function Tag({ tone, children }: Readonly<{ tone: "muted" | "info" | "warning" | "success" | "destructive"; children: ReactNode }>) {
  return <Badge variant={tone}>{children}</Badge>;
}

const RAIL = { done: "border-success", current: "border-primary", upcoming: "border-border" } as const;
const RAIL_TEXT = { done: " (done)", current: " (current step)", upcoming: " (not yet)" } as const;

/** Up to so many steps fit side by side on the smallest phone. */
const FITS = 4;
/** The mockup's line steps: one coloured line per step. More than fit on a phone scroll inside themselves. */
export function StepRail({ label, steps, current }: Readonly<{ label: string; steps: readonly HrStep[]; current: number }>) {
  const fits = steps.length <= FITS;
  const list = (
    <ol aria-label={label} className={cn("flex gap-2", !fits && "min-w-max md:min-w-0")}>
      {steps.map((s, i) => {
        const state = stepState(i, current);
        return (
          <li key={s.id} aria-current={state === "current" ? "step" : undefined} data-state={state} className={cn("relative grid content-start gap-0.5 border-t-[3px] pt-2", fits ? "min-w-0 flex-1" : "w-32 md:w-auto md:min-w-0 md:flex-1", RAIL[state])}>
            <span className="break-words text-xs font-semibold">
              {s.label}
              <span className="sr-only">{RAIL_TEXT[state]}</span>
            </span>
            {s.hint && <span className="break-words text-xs text-muted-foreground">{s.hint}</span>}
          </li>
        );
      })}
    </ol>
  );
  if (fits) return list;
  return (
    <div className="focus-ring min-w-0 overflow-x-auto rounded" tabIndex={0} role="group" aria-label={`${label}, scrolls sideways on a small screen`}>
      {list}
    </div>
  );
}
