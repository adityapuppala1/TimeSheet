/** Applications as rows that stack on a phone: the job page's table and the Candidates page. */
import { Link } from "react-router";
import { HR_APPLICATION_STATUS_LABELS, type HrApplicationList, type HrApplicationStatus } from "@timesheet/shared";
import { daysCount } from "../../lib/hr-hiring";
import { cardStepBadge } from "../../lib/hr-interviews";
import { longDay } from "../../lib/hr-requisitions";
import { revealProps } from "../people/ui";
import { Badge } from "../ui/badge";

export const APPLICATION_VARIANTS: Record<HrApplicationStatus, "info" | "success" | "muted"> = { ACTIVE: "info", HIRED: "success", REJECTED: "muted", WITHDRAWN: "muted" };

function StepBadge({ card, rounds }: Readonly<{ card: HrApplicationList["items"][number]; rounds?: ReadonlyArray<{ name: string }> }>) {
  const badge = card.status === "ACTIVE" ? cardStepBadge(card.nextStep, rounds) : null;
  return badge && <Badge variant={badge.warning ? "warning" : "muted"}>{badge.text}</Badge>;
}

export function HrApplicationRows({ items, showJob, rounds }: Readonly<{ items: HrApplicationList["items"]; showJob: boolean; rounds?: ReadonlyArray<{ name: string }> }>) {
  return (
    <ul className="grid min-w-0 gap-2">
      {items.map((a, i) => (
        <li key={a.id} {...revealProps(i, "min-w-0")}>
          <Link to={`/app/hiring/candidates/${encodeURIComponent(a.id)}`} className="focus-ring grid min-w-0 gap-2 rounded-xl border border-border bg-card p-3 shadow-xs transition-colors hover:border-primary/35 md:grid-cols-[minmax(0,2fr)_minmax(0,1.5fr)_minmax(0,1.4fr)] md:items-center">
            <div className="min-w-0">
              <p className="break-words text-sm font-medium">{a.name}</p>
              {a.headline && <p className="break-words text-xs text-muted-foreground">{a.headline}</p>}
            </div>
            <div className="min-w-0 text-xs text-muted-foreground">
              {showJob && <p className="break-words">{`${a.job.code} · ${a.job.title}`}</p>}
              <p className="break-words">{`${a.source.name} · applied ${longDay(a.appliedAt)}`}</p>
            </div>
            <div className="flex min-w-0 flex-wrap items-center gap-1.5 md:justify-end">
              <Badge variant="secondary">{a.stageName}</Badge>
              <Badge variant={APPLICATION_VARIANTS[a.status]}>{HR_APPLICATION_STATUS_LABELS[a.status]}</Badge>
              <StepBadge card={a} rounds={rounds} />
              {a.waiting && <Badge variant="warning">{`Waiting on us, ${daysCount(a.stageDays)}`}</Badge>}
              {a.possibleDuplicate && <Badge variant="info">Possible duplicate</Badge>}
            </div>
          </Link>
        </li>
      ))}
    </ul>
  );
}
