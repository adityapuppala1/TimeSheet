/**
 * 7.0.0 — an administrator (ADMIN or SUPER_ADMIN) cancels someone else's approved leave, with a REQUIRED comment.
 *
 * A SUPER_ADMIN goes through POST /leave/requests/:id/admin-cancel { reason } (approved leave only,
 * 5–500 chars); an ADMIN keeps POST /leave/me/requests/:id/cancel { comment }. Either way the reason
 * is told to the person, shown in their leave history and audited. RevokeReasonDialog keeps the
 * confirm disabled until the reason is valid, so the API's 422 is the backstop, not the UX.
 *
 * Only an ADMIN or SUPER_ADMIN can list every approved request (inbox scope=all), so only they see this card.
 * No reason or document is shown here: the list is name, type and dates.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CalendarX2 } from "lucide-react";
import { useMemo, useState } from "react";
import { requestRangeText } from "../../lib/leave-ui";
import { runInBackground } from "../../lib/run-in-background";
import { leaveApi, type LeaveRequestRow } from "../../services/leave-api";
import { Button } from "../ui/button";
import { EmptyState } from "../ui/empty-state";
import { Skeleton } from "../ui/skeleton";
import { toast } from "../ui/toaster";
import { useAuthStore } from "../../store/auth";
import { CardError, SectionCard, todayKey } from "./attendance-ui";
import { RevokeReasonDialog } from "./RevokeReasonDialog";

const serverMessage = (err: unknown, fallback: string) => (err as { response?: { data?: { message?: string } } })?.response?.data?.message ?? fallback;

/** Approved leave that has not yet ended (pure; exported for the unit test). */
export function cancellableByAdmin(rows: readonly LeaveRequestRow[], today: string): LeaveRequestRow[] {
  return rows.filter((r) => r.status === "APPROVED" && r.endDate.slice(0, 10) >= today).sort((a, b) => a.startDate.localeCompare(b.startDate));
}

export function AdminCancelLeave() {
  const queryClient = useQueryClient();
  const today = todayKey();
  const approved = useQuery({ queryKey: ["leave", "inbox", "approved-all"], queryFn: () => leaveApi.approvedAll(), staleTime: 30_000 });
  const rows = useMemo(() => cancellableByAdmin(approved.data?.items ?? [], today), [approved.data, today]);
  const [target, setTarget] = useState<LeaveRequestRow | null>(null);
  const superAdmin = useAuthStore((st) => st.user?.role === "SUPER_ADMIN");

  const cancel = useMutation({
    // A super admin goes through the super-admin endpoint (approved leave only, reason 5–500); an ADMIN keeps the 7.0.0 path.
    mutationFn: ({ id, text }: { id: string; text: string }) => (superAdmin ? leaveApi.superAdminCancel(id, text) : leaveApi.cancelAsAdmin(id, text)),
    onSuccess: () => {
      toast.success("Leave cancelled", { description: "The person is told, with your reason, and the days go back to their balance." });
      setTarget(null);
      runInBackground(queryClient.invalidateQueries({ queryKey: ["leave"] }));
    },
    onError: (err) => toast.error("Could not cancel", { description: serverMessage(err, "Try again.") })
  });

  return (
    <SectionCard
      title="Cancel someone's approved leave"
      description="Administrators only. A reason is required: it is sent to the person, shown in their leave history and kept in the audit log."
    >
      {approved.isLoading && <Skeleton className="h-20 w-full" />}
      {approved.isError && <CardError message="Approved leave could not be loaded." onRetry={() => runInBackground(approved.refetch())} />}
      {approved.data && rows.length === 0 && <EmptyState compact icon={CalendarX2} title="No upcoming approved leave" description="Approved leave that has not ended shows up here." />}
      {rows.length > 0 && (
        <ul className="grid gap-2">
          {rows.map((r) => (
            <li key={r.id} className="flex min-w-0 flex-wrap items-center gap-2 rounded-lg border border-border p-3">
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium">{r.user?.name ?? "Someone"}</p>
                <p className="text-xs text-muted-foreground">
                  {r.leaveType.name} ({r.leaveType.code}), {requestRangeText(r)}
                </p>
              </div>
              <Button variant="outline" size="sm" className="min-h-[44px] sm:min-h-8" onClick={() => setTarget(r)}>
                Cancel leave…
              </Button>
            </li>
          ))}
        </ul>
      )}

      <RevokeReasonDialog
        open={Boolean(target)}
        title={`Cancel ${target?.user?.name ?? "this person"}'s leave?`}
        description={(target ? target.leaveType.name + ", " + requestRangeText(target) + ". " : "") + "The days go back to their balance and they can log time for them again. Leave that has already started can be cancelled too."}
        confirmLabel="Cancel leave"
        pending={cancel.isPending}
        onConfirm={(text) => target && cancel.mutate({ id: target.id, text })}
        onClose={() => setTarget(null)}
      />
    </SectionCard>
  );
}
