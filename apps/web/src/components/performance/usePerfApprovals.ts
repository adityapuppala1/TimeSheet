/**
 * My approvals' goal sheets and goal changes. They only open the sheet: a decision is made against the goals the
 * manager has read, never from a row.
 */
import { useQuery } from "@tanstack/react-query";
import { listRead, type ApprovalSource } from "../../lib/my-approvals";
import { runInBackground } from "../../lib/run-in-background";
import { usePerfAccess } from "../../lib/use-perf";
import { HR_PERF_INBOX_KEY, hrPerfApi } from "../../services/hr-perf-api";

export function usePerfApprovals(countOnly = false): ApprovalSource[] {
  const waiting = usePerfAccess().data?.waiting ?? 0;
  const inbox = useQuery({ queryKey: HR_PERF_INBOX_KEY, queryFn: hrPerfApi.inbox, enabled: waiting > 0, ...listRead(countOnly) });
  if (waiting === 0) return [];
  const rows = (inbox.data?.items ?? []).map((item) => ({
    key: `goals-${item.kind}-${item.changeId ?? item.entryId}`,
    type: "goals" as const,
    name: item.person.name,
    subject: item.kind === "GOAL_CHANGE" ? `${item.cycle} goal change` : `${item.cycle} goals`,
    since: item.since,
    details: [item.kind === "GOAL_CHANGE" ? "Asks to change approved goals" : "Sent for approval"],
    open: `/app/reviews/${encodeURIComponent(item.entryId)}?tab=goals`
  }));
  return [
    {
      type: "goals",
      rows,
      total: inbox.data?.total ?? 0,
      loading: inbox.isLoading,
      error: inbox.isError ? (inbox.error ?? true) : null,
      retry: () => runInBackground(inbox.refetch()),
      moreAt: "/app/team/reviews"
    }
  ];
}
