/** People in a cycle, as a reviewer or HR sees them in a list: states and what is late, never a rating. */
import type { ReactNode } from "react";
import { Link } from "react-router";
import { HR_PERF_ENTRY_STATE_LABELS, HR_PERF_SHEET_STATUS_LABELS, HR_PERF_STEP_LABELS, type HrPerfEntryRow } from "@timesheet/shared";
import { SHEET_VARIANT } from "../../lib/hr-perf";
import { PersonAvatar } from "../attendance/attendance-ui";
import { Badge } from "../ui/badge";
import { revealProps } from "../people/ui";

const SELF_WORDS = { NONE: "Self review not started", DRAFT: "Self review started", SUBMITTED: "Self review in" } as const;
const REVIEW_WORDS = { NONE: "Review not started", DRAFT: "Review started", SUBMITTED: "Review submitted" } as const;

export function HrEntryRows({ rows, asReviewer, showReviewer, showCycle, extra }: Readonly<{ rows: HrPerfEntryRow[]; asReviewer?: boolean; showReviewer?: boolean; showCycle?: boolean; extra?: (row: HrPerfEntryRow) => ReactNode }>) {
  return (
    <ul className="grid min-w-0 gap-2">
      {rows.map((r, i) => (
        <li key={r.id} {...revealProps(i, "flex min-w-0 flex-wrap items-center gap-3 rounded-xl border border-border bg-card p-3 shadow-xs")}>
          <Link to={`/app/reviews/${encodeURIComponent(r.id)}`} className="focus-ring flex min-h-[44px] min-w-0 flex-1 basis-56 items-center gap-2 rounded-sm">
            <PersonAvatar name={r.person.name} className="h-8 w-8" />
            <span className="min-w-0">
              <span className="block break-words text-sm font-medium">{r.person.name}</span>
              <span className="block break-words text-xs text-muted-foreground">{[r.designation, r.department, showCycle && r.cycle.name, showReviewer && `Reviewer: ${r.reviewer?.name ?? "nobody"}`].filter(Boolean).join(" · ")}</span>
            </span>
          </Link>
          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
            {r.state !== "ACTIVE" && <Badge variant="secondary">{HR_PERF_ENTRY_STATE_LABELS[r.state]}</Badge>}
            {r.goals && <Badge variant={SHEET_VARIANT[r.goals]}>{`Goals: ${asReviewer && r.goals === "SUBMITTED" ? "Waiting for you" : HR_PERF_SHEET_STATUS_LABELS[r.goals]}`}</Badge>}
            {r.goalChangeWaiting && <Badge variant="warning">Goal change waiting</Badge>}
            {r.self && <Badge variant={r.self === "SUBMITTED" ? "success" : "muted"}>{SELF_WORDS[r.self]}</Badge>}
            <Badge variant={r.review === "SUBMITTED" ? "success" : "muted"}>{REVIEW_WORDS[r.review]}</Badge>
            {r.overdue.map((step) => <Badge key={step} variant="destructive">{`${HR_PERF_STEP_LABELS[step]} overdue`}</Badge>)}
            {r.managerNow && <Badge variant="warning">{`Manager now: ${r.managerNow.name}`}</Badge>}
          </div>
          {extra?.(r)}
        </li>
      ))}
    </ul>
  );
}
