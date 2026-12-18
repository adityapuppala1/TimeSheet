/** A completeness ring and the three things most worth filling next. Reads only the HR profile view; changes nothing. */
import { CheckCircle2 } from "lucide-react";
import type { HrProfileView } from "@timesheet/shared";
import { profileCompleteness } from "../../lib/hr-profile";
import { HrProgressRing } from "./HrProgressRing";
import { HrSpotlightCard } from "./ui";

export function HrProfileCompleteness({ view, who = "Your" }: Readonly<{ view: HrProfileView; who?: string }>) {
  const c = profileCompleteness(view);
  const pct = Math.round((c.done / c.total) * 100);
  return (
    <HrSpotlightCard role="region" aria-label="Profile completeness" className="flex min-w-0 flex-wrap items-center gap-4 rounded-xl p-4 shadow-xs">
      <HrProgressRing fraction={c.done / c.total} tone={pct < 50 ? "warning" : "ok"}>
        <span aria-hidden="true" className="text-base">{`${pct}%`}</span>
        <span className="sr-only">{`${pct} percent complete`}</span>
      </HrProgressRing>
      <div className="grid min-w-0 flex-1 basis-56 gap-1.5">
        <h2 className="text-sm font-semibold">{`${who} HR record is ${c.done} of ${c.total} filled`}</h2>
        {c.missing.length === 0 ? (
          <p className="flex items-center gap-1.5 text-sm text-muted-foreground">
            <CheckCircle2 className="h-4 w-4 text-primary" aria-hidden="true" />
            Everything is filled in.
          </p>
        ) : (
          <>
            <p className="text-xs text-muted-foreground">Still to add</p>
            <ul className="flex min-w-0 flex-wrap gap-1.5">
              {c.missing.slice(0, 3).map((m) => (
                <li key={m} className="rounded-full border border-border bg-muted/40 px-2.5 py-1 text-xs">
                  {m}
                </li>
              ))}
              {c.missing.length > 3 && <li className="px-1 py-1 text-xs text-muted-foreground">{`and ${c.missing.length - 3} more`}</li>}
            </ul>
          </>
        )}
      </div>
    </HrSpotlightCard>
  );
}
