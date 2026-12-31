/**
 * Deciding several timesheets at once: the bulk route, the one identity check that covers the batch, and the one reason for a
 * rejection. Used by Timesheet approvals and, on a phone, by My approvals. At most 100 entries (the route's own limit).
 */
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Loader2, ShieldX } from "lucide-react";
import { useState } from "react";
import { runInBackground } from "../lib/run-in-background";
import { useFaceStatus } from "../lib/use-face-status";
import { timesheetApi } from "../services/api";
import { FaceVerificationDialog } from "./FaceVerificationDialog";
import { Button } from "./ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "./ui/dialog";
import { Textarea } from "./ui/textarea";
import { toast } from "./ui/toaster";
import { buzz } from "../lib/phone-motion";

export function useBulkTimesheetDecision(selected: ReadonlySet<string>, clear: () => void) {
  const queryClient = useQueryClient();
  const faceStatus = useFaceStatus();
  const [rejectOpen, setRejectOpen] = useState(false);
  const [reason, setReason] = useState("");
  /** Face-gated batch parking spot. */
  const [pendingIds, setPendingIds] = useState<string[] | null>(null);

  const closeReject = () => {
    setRejectOpen(false);
    setReason("");
  };

  const decide = useMutation({
    mutationFn: (payload: Parameters<typeof timesheetApi.decideBulk>[0]) => timesheetApi.decideBulk(payload),
    onSuccess: ({ done, failed }, variables) => {
      const verb = variables.decision === "approve" ? "Approved" : "Rejected";
      if (done > 0) buzz(variables.decision === "approve" ? "approved" : "done");
      if (failed.length > 0) {
        // Named, not summarised: a refused row usually means its status changed under the
        // reviewer, which is worth knowing rather than hiding in a count.
        toast.warning(`${verb} ${done}, ${failed.length} refused`, {
          description: failed.map((f) => f.reason).slice(0, 3).join(" · ")
        });
      } else {
        const noun = done === 1 ? "entry" : "entries";
        toast.success(`${verb} ${done} ${noun}`, {
          description: "Each submitter gets the same notification a single decision sends."
        });
      }
      clear();
      closeReject();
      runInBackground(queryClient.invalidateQueries({ queryKey: ["timesheets"] }));
      runInBackground(queryClient.invalidateQueries({ queryKey: ["dashboard"] }));
    },
    onError: (err: any) => toast.error("Bulk decision failed", { description: err?.response?.data?.message ?? "Try again." })
  });

  const approve = (ids: string[]) => {
    if (faceStatus.data?.requiredForApproval) {
      setPendingIds(ids);
      return;
    }
    decide.mutate({ ids, decision: "approve" });
  };

  const dialogs = (
    <>
      {/* One identity check covers the whole batch — it asserts the APPROVER's presence at
          decision time, and ten webcam captures for ten ticks would teach managers to avoid the
          gate rather than use it. */}
      <FaceVerificationDialog
        open={pendingIds !== null}
        onOpenChange={(open) => !open && setPendingIds(null)}
        context="APPROVAL"
        actionLabel={`approve ${pendingIds?.length ?? 0} timesheets`}
        onVerified={(verificationId) => {
          const ids = pendingIds;
          setPendingIds(null);
          if (ids?.length) decide.mutate({ ids, decision: "approve", faceVerificationId: verificationId });
        }}
      />

      <Dialog open={rejectOpen} onOpenChange={(open) => !open && closeReject()}>
        <DialogContent className="w-[min(95vw,520px)] max-w-none">
          <DialogHeader>
            <DialogTitle>Reject {selected.size} entr{selected.size === 1 ? "y" : "ies"}?</DialogTitle>
            <DialogDescription>
              One reason goes to every submitter, word for word — write it the way {selected.size === 1 ? "that person" : "each of them"} should read it.
              Each rejection sends the same notification a single rejection sends.
            </DialogDescription>
          </DialogHeader>
          <Textarea
            rows={3}
            maxLength={500}
            aria-label="Rejection reason"
            value={reason}
            placeholder="e.g. Logged against the wrong project — please re-submit under HICS-OPS."
            onChange={(event) => setReason(event.target.value)}
          />
          <DialogFooter>
            <Button variant="ghost" onClick={closeReject}>
              Cancel
            </Button>
            <Button
              variant="destructive"
              disabled={!reason.trim() || decide.isPending}
              onClick={() => decide.mutate({ ids: [...selected], decision: "reject", reason: reason.trim() })}
            >
              {decide.isPending ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <ShieldX className="mr-2 h-4 w-4" />}
              Reject {selected.size}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );

  return { approve, reject: () => setRejectOpen(true), pending: decide.isPending, dialogs };
}
