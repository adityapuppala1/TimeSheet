/**
 * Super admins only: approved attendance corrections of the last 90 days, each with "Revoke
 * correction…". Mirrors the V22 revoke-a-day flow: RevokeReasonDialog keeps the confirm disabled
 * until the reason is 5–500 characters, the API (POST /attendance/regularizations/:id/revoke)
 * cancels the request and voids the punch it wrote in one transaction, audits it and tells the
 * person, who may then file a new correction for that day.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Undo2 } from "lucide-react";
import { useState } from "react";
import { runInBackground } from "../../lib/run-in-background";
import { regularizationApi, type RegularizationRow } from "../../services/attendance-api";
import { useAuthStore } from "../../store/auth";
import { Button } from "../ui/button";
import { EmptyState } from "../ui/empty-state";
import { Skeleton } from "../ui/skeleton";
import { toast } from "../ui/toaster";
import { CardError, SectionCard } from "./attendance-ui";
import { REGULARIZATION_KEY, timeOf, useRegularization } from "./Regularization";
import { RevokeReasonDialog } from "./RevokeReasonDialog";

const serverMessage = (err: unknown, fallback: string) => (err as { response?: { data?: { message?: string } } })?.response?.data?.message ?? fallback;

/** "09:00–17:30" or "09:00 (no punch-out)" (pure apart from the browser zone; exported for the unit test). */
export function correctionTimes(r: Pick<RegularizationRow, "punchInAt" | "punchOutAt">): string {
  // Other people's punches: on the clock of whoever looks, as in every team list.
  const at = (iso: string) => timeOf(iso, (i) => new Date(i));
  return r.punchOutAt ? `${at(r.punchInAt)}–${at(r.punchOutAt)}` : `${at(r.punchInAt)} (no punch-out)`;
}

export function ApprovedCorrections() {
  const superAdmin = useAuthStore((st) => st.user?.role === "SUPER_ADMIN");
  const reg = useRegularization();
  const enabled = superAdmin && Boolean(reg);
  const queryClient = useQueryClient();
  const approved = useQuery({ queryKey: [...REGULARIZATION_KEY, "approved"], queryFn: regularizationApi.approved, enabled, staleTime: 30_000 });
  const [target, setTarget] = useState<RegularizationRow | null>(null);

  const revoke = useMutation({
    mutationFn: ({ id, reason }: { id: string; reason: string }) => regularizationApi.revoke(id, reason),
    onSuccess: () => {
      toast.success("Correction revoked", { description: "The person is told, with your reason, and may ask for a new correction for that day." });
      setTarget(null);
      runInBackground(queryClient.invalidateQueries({ queryKey: ["attendance"] }));
    },
    onError: (err) => {
      toast.error("Could not revoke", { description: serverMessage(err, "Try again.") });
      runInBackground(queryClient.invalidateQueries({ queryKey: [...REGULARIZATION_KEY, "approved"] }));
    }
  });

  if (!enabled) return null;
  const items = approved.data?.items ?? [];
  return (
    <SectionCard title="Approved corrections" description="Super admins only. Revoke an approved correction made in error; a reason is required and the person is told." headingId="att-reg-approved">
      {approved.isLoading && <Skeleton className="h-16 w-full" />}
      {approved.isError && <CardError message="Approved corrections could not be loaded." onRetry={() => runInBackground(approved.refetch())} />}
      {approved.data && items.length === 0 && <EmptyState compact icon={Undo2} title="No approved corrections" description="Corrections approved in the last 90 days show up here." />}
      {items.length > 0 && (
        <ul className="grid gap-2">
          {items.map((r) => (
            <li key={r.id} className="flex min-w-0 flex-wrap items-center gap-2 rounded-lg border border-border p-3">
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium">{r.user?.name ?? "Someone"}</p>
                <p className="text-xs text-muted-foreground">
                  {r.workDate} · {correctionTimes(r)}
                </p>
              </div>
              <Button variant="outline" size="sm" className="min-h-[44px] sm:min-h-8" onClick={() => setTarget(r)}>
                Revoke correction…
              </Button>
            </li>
          ))}
        </ul>
      )}
      <RevokeReasonDialog
        open={Boolean(target)}
        title={`Revoke ${target?.user?.name ?? "this person"}'s correction?`}
        description={(target ? `${target.workDate}, ${correctionTimes(target)}. ` : "") + "The correction is cancelled and the punch it wrote is voided (kept on record). The person can ask for a new correction for that day."}
        confirmLabel="Revoke correction"
        pending={revoke.isPending}
        onConfirm={(reason) => target && revoke.mutate({ id: target.id, reason })}
        onClose={() => setTarget(null)}
      />
    </SectionCard>
  );
}
