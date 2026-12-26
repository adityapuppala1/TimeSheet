/** The reader's own scheduled reports: what, when, to whom, last sent, pause and remove. */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Mail } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router";
import {
  HR_DELIVERY_PROBLEM_LABELS,
  HR_REPORTS,
  HR_REPORT_BREAKDOWN_LABELS,
  HR_REPORT_PERIOD_LABELS,
  type HrDelivery
} from "@timesheet/shared";
import { HR_DELIVERIES_KEY, hrInsightsApi } from "../../../lib/hr-insights-api";
import { serverMessage } from "../../../lib/payroll";
import { runInBackground } from "../../../lib/run-in-background";
import { HrConfirmDialog, HrLoadError, HR_CARD_CLASS } from "../hr-org-ui";
import { HrEmptyState, revealProps } from "../ui";
import { Badge } from "../../ui/badge";
import { Button } from "../../ui/button";
import { Skeleton } from "../../ui/skeleton";
import { toast } from "../../ui/toaster";
import { cadenceText, shortDay } from "./logic";

function filterText(d: HrDelivery): string {
  const parts = [d.filters.period ? HR_REPORT_PERIOD_LABELS[d.filters.period] : "", d.filters.half ?? "", d.filters.by ? `by ${HR_REPORT_BREAKDOWN_LABELS[d.filters.by].toLowerCase()}` : ""];
  return parts.filter(Boolean).join(", ");
}

export function ScheduledList() {
  const qc = useQueryClient();
  const [removing, setRemoving] = useState<HrDelivery | null>(null);
  const list = useQuery({ queryKey: HR_DELIVERIES_KEY, queryFn: hrInsightsApi.deliveries, retry: false });
  const refresh = () => runInBackground(qc.invalidateQueries({ queryKey: HR_DELIVERIES_KEY }));
  const failed = (err: unknown) => toast.error("Could not save", { description: serverMessage(err, "Try again.") });
  const pause = useMutation({ mutationFn: (d: HrDelivery) => hrInsightsApi.setDeliveryActive(d.id, !d.active), onSuccess: refresh, onError: failed });
  const remove = useMutation({ mutationFn: (d: HrDelivery) => hrInsightsApi.removeDelivery(d.id), onSuccess: refresh, onError: failed });

  if (list.isLoading) return <Skeleton className="h-40 w-full" />;
  if (list.isError) return <HrLoadError error={list.error} fallback="Your scheduled reports could not be loaded." onRetry={() => list.refetch()} />;
  const items = list.data?.items ?? [];
  if (items.length === 0) return <HrEmptyState icon={Mail} title="Nothing is scheduled yet" description="Open a report and choose “Send by mail”." />;
  return (
    <>
      <ul aria-label="Scheduled reports" className={HR_CARD_CLASS}>
        {items.map((d, i) => {
          const label = HR_REPORTS[d.report].label;
          const stopped = d.problem === "OWNER_LOST_ACCESS";
          let state = d.active ? "On" : "Paused";
          if (stopped) state = "Stopped";
          return (
            <li key={d.id} {...revealProps(i, "grid min-w-0 gap-2 border-b border-border pb-3 last:border-0 last:pb-0 lg:grid-cols-[minmax(0,1.2fr)_minmax(0,1.2fr)_minmax(0,1.2fr)_5rem_minmax(0,1fr)_auto] lg:items-center")}>
              <div className="min-w-0">
                <Link to={`/app/people/reports/${d.report}`} className="focus-ring inline-flex min-h-[44px] items-center break-words text-sm font-semibold hover:underline">{label}</Link>
                <p className="break-words text-xs text-muted-foreground">{filterText(d)}</p>
              </div>
              <p className="text-sm">{cadenceText(d)}</p>
              <p className="min-w-0 break-words text-sm">
                <span className="sr-only">To </span>
                {d.people.map((p) => (p.mayOpen ? p.name : `${p.name} (cannot open it)`)).join(", ")}
              </p>
              <p className="text-sm">
                <span className="text-muted-foreground lg:sr-only">Last sent </span>
                {d.lastSentAt ? shortDay(d.lastSentAt.slice(0, 10)) : "Never"}
              </p>
              <div className="min-w-0">
                <Badge variant={d.problem ? "warning" : "secondary"}>{state}</Badge>
                {d.problem && <p className="mt-1 break-words text-xs">{HR_DELIVERY_PROBLEM_LABELS[d.problem]}</p>}
              </div>
              <div className="flex flex-wrap gap-2 lg:justify-end">
                {!stopped && (
                  <Button variant="outline" className="min-h-[44px]" disabled={pause.isPending} aria-label={`${d.active ? "Pause" : "Resume"} ${label}`} onClick={() => pause.mutate(d)}>
                    {d.active ? "Pause" : "Resume"}
                  </Button>
                )}
                <Button variant="outline" className="min-h-[44px] text-destructive" aria-label={`Remove ${label}`} onClick={() => setRemoving(d)}>Remove</Button>
              </div>
            </li>
          );
        })}
      </ul>
      <HrConfirmDialog
        open={removing !== null}
        title="Remove this scheduled report?"
        body="No more mail is sent for it."
        action="Remove"
        onConfirm={() => {
          if (removing) remove.mutate(removing);
          setRemoving(null);
        }}
        onClose={() => setRemoving(null)}
      />
    </>
  );
}
