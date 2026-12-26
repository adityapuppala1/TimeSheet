/**
 * The HR approvals inbox (/app/people/approvals). Four scopes (waiting for me, all pending, my requests,
 * decided), cursor pagination, a ?id=<id> deep link, and the HR_DATA_KEYS banner. Query data holds only
 * MASKED views; a revealed value lives in one HrApprovalCard's state and nowhere else.
 */
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, Inbox } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router";
import { permissions, type HrApprovalScope, type HrChangeRequestView } from "@timesheet/shared";
import { HR_APPROVAL_ERROR_REFRESH, HR_EMPTY_TEXT, HR_KEYS_WARNING, approvalErrorCode, approvalTabs } from "../../lib/hr-approvals";
import { serverMessage } from "../../lib/payroll";
import { runInBackground } from "../../lib/run-in-background";
import { HR_SETTINGS_KEY, hrApi, hrApprovalKey, hrApprovalsApi, hrApprovalsKey } from "../../services/hr-api";
import { useAuthStore } from "../../store/auth";
import { CardError, Segmented } from "../attendance/attendance-ui";
import { Button } from "../ui/button";
import { HrEmptyState } from "./ui";
import { Skeleton } from "../ui/skeleton";
import { toast } from "../ui/toaster";
import { documentsChanged } from "../../lib/hr-documents-changed";
import { HrApprovalCard } from "./HrApprovalCard";

const NO_PERMISSIONS: readonly string[] = [];

export function HrApprovalsInbox() {
  const queryClient = useQueryClient();
  const held = useAuthStore((s) => s.user?.permissions) ?? NO_PERMISSIONS;
  const canApprove = held.includes(permissions.HR_APPROVE);
  const [params] = useSearchParams();
  const deepId = params.get("id");
  const [scope, setScope] = useState<HrApprovalScope>(canApprove ? "waiting" : "pending");

  const settings = useQuery({ queryKey: HR_SETTINGS_KEY, queryFn: hrApi.settings, refetchOnWindowFocus: false });
  const list = useInfiniteQuery({
    queryKey: hrApprovalsKey(scope),
    queryFn: ({ pageParam }) => hrApprovalsApi.list(scope, pageParam),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined
  });
  const pinned = useQuery({ queryKey: hrApprovalKey(deepId), queryFn: () => hrApprovalsApi.get(deepId!), enabled: Boolean(deepId), retry: false });

  const items = useMemo(() => list.data?.pages.flatMap((p) => p.items) ?? [], [list.data]);
  const counts = list.data?.pages[0]?.counts;
  const tabs = approvalTabs(counts, canApprove);
  // A deep-linked request that is not on the loaded pages is shown on top (and only then).
  const extra: HrChangeRequestView | null = pinned.data && !items.some((r) => r.id === pinned.data.id) ? pinned.data : null;

  useEffect(() => {
    if (!deepId) return;
    document.getElementById(`hr-request-${deepId}`)?.scrollIntoView?.({ block: "center" });
  }, [deepId, items.length, extra]);

  // A decision can change documents too (DOCUMENT_CHANGE, DOCUMENT_PURGE).
  const refresh = () => runInBackground(documentsChanged(queryClient));
  const onError = (err: unknown, title: string) => {
    const code = approvalErrorCode(err);
    // Busy means nothing was written: the card stays as it is so the person can simply try again.
    toast.error(title, { description: serverMessage(err, "Try again.") });
    if (code && HR_APPROVAL_ERROR_REFRESH.has(code)) refresh();
  };

  const approve = useMutation({
    mutationFn: ({ r, note }: { r: HrChangeRequestView; note?: string }) => hrApprovalsApi.approve(r.id, r.payloadHash, note),
    onSuccess: () => {
      toast.success("Approved");
      refresh();
    },
    onError: (err) => onError(err, "Could not approve")
  });
  const reject = useMutation({
    mutationFn: ({ r, note }: { r: HrChangeRequestView; note: string }) => hrApprovalsApi.reject(r.id, note),
    onSuccess: () => {
      toast.success("Rejected");
      refresh();
    },
    onError: (err) => onError(err, "Could not reject")
  });
  const cancel = useMutation({
    mutationFn: ({ r, reason }: { r: HrChangeRequestView; reason?: string }) => hrApprovalsApi.cancel(r.id, reason),
    onSuccess: () => {
      toast.success("Request cancelled");
      refresh();
    },
    onError: (err) => onError(err, "Could not cancel")
  });
  // Only the request being mutated is locked, not every card.
  const busyId = (approve.isPending && approve.variables?.r.id) || (reject.isPending && reject.variables?.r.id) || (cancel.isPending && cancel.variables?.r.id) || null;

  const cards = extra ? [extra, ...items] : items;
  return (
    <div className="grid min-w-0 gap-4">
      {settings.data?.encryptionKeysConfigured === false && (
        <p role="alert" className="flex items-start gap-2 rounded-lg border border-warning/40 bg-warning/10 px-3 py-2 text-sm text-warning-ink">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <span>{HR_KEYS_WARNING}</span>
        </p>
      )}
      <Segmented value={scope} onChange={setScope} label="Approvals view" options={tabs.map((t) => ({ value: t.scope, label: t.label, count: t.count ?? undefined }))} />

      {list.isLoading && (
        <div className="grid gap-2" aria-busy="true" aria-label="Loading HR approvals">
          <Skeleton className="h-44 w-full" />
          <Skeleton className="h-44 w-full" />
        </div>
      )}
      {list.isError && <CardError message={serverMessage(list.error, "HR approvals could not be loaded.")} onRetry={() => runInBackground(list.refetch())} />}
      {pinned.isError && deepId && (
        <p role="alert" className="rounded-lg border border-border bg-muted/40 px-3 py-2 text-sm text-muted-foreground">
          That request isn't available to you, or it no longer exists.
        </p>
      )}
      {list.isSuccess && !pinned.isLoading && cards.length === 0 && <HrEmptyState compact icon={Inbox} title={HR_EMPTY_TEXT[scope]} />}
      {cards.length > 0 && (
        <ul key={scope} className="grid min-w-0 gap-3" aria-label="HR change requests">
          {cards.map((r) => (
            <HrApprovalCard
              key={r.id}
              request={r}
              held={held}
              busy={busyId === r.id}
              highlighted={r.id === deepId}
              onApprove={(note) => approve.mutateAsync({ r, note })}
              onReject={(note) => reject.mutateAsync({ r, note })}
              onCancel={(reason) => cancel.mutateAsync({ r, reason })}
              onRevealError={(err) => {
                const code = approvalErrorCode(err);
                if (code && HR_APPROVAL_ERROR_REFRESH.has(code)) refresh();
              }}
            />
          ))}
        </ul>
      )}
      {list.hasNextPage && (
        <Button variant="outline" className="min-h-[44px] justify-self-center" disabled={list.isFetchingNextPage} onClick={() => runInBackground(list.fetchNextPage())}>
          {list.isFetchingNextPage ? "Loading..." : "Load more"}
        </Button>
      )}
    </div>
  );
}
