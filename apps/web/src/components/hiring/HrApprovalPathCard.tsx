/** "Who will approve": the path the form would take now, asked again shortly after it changes. */
import type { UseQueryResult } from "@tanstack/react-query";
import type { HrRequisitionPath } from "@timesheet/shared";
import { HR_APPROVER_LABELS, HR_OUTCOME_LABELS } from "../../lib/hr-chains";
import { HrLoadError, HR_CARD_CLASS } from "../people/hr-org-ui";
import { Skeleton } from "../ui/skeleton";

export const PATH_BLOCKED = "Nobody can approve this yet. Ask HR to check the requisition approval chain and its fallback person.";

export function HrApprovalPathCard({ ready, path }: Readonly<{ ready: boolean; path: UseQueryResult<HrRequisitionPath> }>) {
  return (
    <section aria-labelledby="hr-path-title" aria-live="polite" className={HR_CARD_CLASS}>
      <h2 id="hr-path-title" className="text-sm font-semibold">Who will approve</h2>
      {!ready && <p className="text-sm text-muted-foreground">Choose a department and a hire by date to see who approves.</p>}
      {ready && path.isLoading && <Skeleton className="h-20 w-full" />}
      {ready && path.isError && <HrLoadError error={path.error} fallback="The approval path could not be loaded." onRetry={() => path.refetch()} />}
      {ready && path.data && (
        <>
          <ol className="grid min-w-0 gap-2">
            {path.data.steps.map((s, i) => (
              <li key={`${s.approver}-${i}`} className="min-w-0 border-l-2 border-border pl-3">
                <p className="break-words text-sm font-medium">{s.person?.name ?? HR_APPROVER_LABELS[s.approver]}</p>
                <p className="break-words text-xs text-muted-foreground">{s.outcome === "ASK" ? HR_APPROVER_LABELS[s.approver] : `${HR_APPROVER_LABELS[s.approver]}. ${HR_OUTCOME_LABELS[s.outcome]}`}</p>
              </li>
            ))}
          </ol>
          <p className="break-words text-sm text-muted-foreground">{path.data.budgetNote}</p>
          {path.data.blocked && <p role="alert" className="rounded-lg border border-warning/40 bg-warning/10 px-3 py-2 text-sm">{PATH_BLOCKED}</p>}
        </>
      )}
    </section>
  );
}
