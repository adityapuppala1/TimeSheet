/** My profile: the caller's own joining and exit checklists, a progress bar each. Counts only (the server sends no task titles). */
import { useQuery } from "@tanstack/react-query";
import { HR_CHECKLIST_KIND_LABELS, type HrChecklistRunStatus } from "@timesheet/shared";
import { serverMessage } from "../../lib/payroll";
import { hrChecklistsApi, hrMyChecklistRunsKey } from "../../services/hr-api";
import { Skeleton } from "../ui/skeleton";
import { HrProgressBar } from "./HrProgressRing";
import { HrSpotlightCard } from "./ui";

const STATUS_LABEL: Record<HrChecklistRunStatus, string> = { OPEN: "In progress", DONE: "Done", CANCELLED: "Cancelled" };

export function HrMyChecklistsCard() {
  const q = useQuery({ queryKey: hrMyChecklistRunsKey, queryFn: hrChecklistsApi.myRuns, retry: false });
  const items = q.data?.items ?? [];
  return (
    <HrSpotlightCard role="region" aria-label="Checklists" className="grid min-w-0 gap-2 rounded-xl p-4 shadow-xs">
      <h2 className="text-sm font-semibold">Checklists</h2>
      {q.isLoading && <Skeleton className="h-10 w-full" />}
      {q.isError && <p className="text-sm text-destructive">{serverMessage(q.error, "Could not load your checklists.")}</p>}
      {q.isSuccess && items.length === 0 && <p className="text-sm text-muted-foreground">No checklists yet.</p>}
      {items.length > 0 && (
        <ul className="grid min-w-0 gap-3">
          {items.map((r) => {
            const fraction = r.total > 0 ? r.done / r.total : 0;
            return (
              <li key={`${r.kind}-${r.startedAt}`} className="grid min-w-0 gap-1">
                <div className="flex min-w-0 items-baseline justify-between gap-2 text-sm">
                  <span className="truncate font-medium">{r.templateName}</span>
                  <span className="shrink-0 text-xs text-muted-foreground">{`${r.done} of ${r.total}`}</span>
                </div>
                <HrProgressBar fraction={fraction} />
                <span className="sr-only">{`${Math.round(fraction * 100)} percent done`}</span>
                <p className="text-xs text-muted-foreground">
                  {`${HR_CHECKLIST_KIND_LABELS[r.kind]} · ${STATUS_LABEL[r.status]} · started ${new Date(r.startedAt).toLocaleDateString()}`}
                </p>
              </li>
            );
          })}
        </ul>
      )}
    </HrSpotlightCard>
  );
}
