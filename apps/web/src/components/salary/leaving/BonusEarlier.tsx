/** Decisions of before, of bonuses that were thrown away or changed since: who decided what, and who ended it. Nothing about the reader is in it. */
import { ChevronRight } from "lucide-react";
import type { HrSalaryBonusView } from "@timesheet/shared";
import { endedText } from "../RunConfirm";
import { WorkCard } from "../../exit-work/exit-ui";
import { Decided } from "./shared";
import { bonusDecisionRows, type Names } from "./words";

export function BonusEarlier({ earlier, names }: Readonly<{ earlier: NonNullable<HrSalaryBonusView["earlier"]>; names: Names }>) {
  if (earlier.length === 0) return null;
  const changed = earlier.some((e) => e.replacedAt);
  return (
    <WorkCard title={changed ? "Decided before" : "Thrown away before"}>
      <ul aria-label={changed ? "Decisions of before" : "Bonuses thrown away before"} className="grid min-w-0 divide-y divide-border">
        {earlier.map((e) => {
          const ended = endedText(e.discardedBy?.name ?? null, e.discardedAt, e.replacedBy?.name, e.replacedAt);
          return (
            <li key={`${e.id}|${e.replacedAt ?? ""}`} className="grid min-w-0 gap-1 py-2">
              <p className="break-words text-sm">{`Decisions by ${e.decidedBy?.name ?? "nobody on record"}. ${ended}`}</p>
              <details className="group min-w-0">
                <summary className="focus-ring flex min-h-[44px] cursor-pointer list-none items-center gap-2 rounded text-sm font-medium"><ChevronRight className="h-4 w-4 shrink-0 motion-safe:transition-transform group-open:rotate-90" aria-hidden="true" />What had been decided</summary>
                <Decided label={e.replacedAt ? "Decisions changed since" : "Decisions thrown away"} rows={bonusDecisionRows(e.decisions, names)} />
              </details>
            </li>
          );
        })}
      </ul>
    </WorkCard>
  );
}
