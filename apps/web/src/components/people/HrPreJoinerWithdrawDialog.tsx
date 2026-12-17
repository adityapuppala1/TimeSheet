/** Withdraw a joiner: a fixed reason list (D3, never free text), the retention line, and a confirm. */
import { useQueryClient } from "@tanstack/react-query";
import { useId, useRef, useState } from "react";
import { HR_PRE_JOINER_WITHDRAW_REASON_LABELS, hrPreJoinerWithdrawReasons, type HrPreJoinerWithdrawReason } from "@timesheet/shared";
import { HR_PRE_JOINER_WITHDRAW_NOTE, preJoinerServerMessage } from "../../lib/hr-pre-joiners";
import { runInBackground } from "../../lib/run-in-background";
import { hrPreJoinersApi } from "../../services/hr-api";
import { Button } from "../ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "../ui/dialog";
import { Label } from "../ui/label";
import { toast } from "../ui/toaster";

export interface HrPreJoinerWithdrawDialogProps {
  open: boolean;
  preJoinerId: string;
  name: string;
  onClose: () => void;
}

export function HrPreJoinerWithdrawDialog({ open, preJoinerId, name, onClose }: Readonly<HrPreJoinerWithdrawDialogProps>) {
  const base = useId();
  const qc = useQueryClient();
  const [reason, setReason] = useState<HrPreJoinerWithdrawReason | "">("");
  const [problem, setProblem] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const inFlight = useRef(false);

  const close = () => {
    setReason("");
    setProblem(null);
    onClose();
  };
  const submit = async () => {
    if (inFlight.current) return;
    if (reason === "") {
      setProblem("Choose a reason.");
      return;
    }
    inFlight.current = true;
    setSending(true);
    setProblem(null);
    try {
      await hrPreJoinersApi.withdraw(preJoinerId, reason);
      toast.success("Joiner withdrawn.");
      await Promise.all([qc.invalidateQueries({ queryKey: ["hr", "pre-joiners"] }), qc.invalidateQueries({ queryKey: ["hr", "checklists"] })]);
      close();
    } catch (err) {
      setProblem(preJoinerServerMessage(err, "Could not withdraw. Try again."));
    } finally {
      inFlight.current = false;
      setSending(false);
    }
  };

  const errId = `${base}-error`;
  return (
    <Dialog open={open} onOpenChange={(o) => !o && !sending && close()}>
      <DialogContent className="min-w-0 sm:max-w-md">
        <DialogHeader className="border-b border-border pb-3">
          <DialogTitle>Withdraw this joiner</DialogTitle>
          <DialogDescription className="break-words">{`${name}: ${HR_PRE_JOINER_WITHDRAW_NOTE}`}</DialogDescription>
        </DialogHeader>
        <form
          className="grid min-w-0 gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            runInBackground(submit());
          }}
        >
          <div className="grid min-w-0 gap-1.5">
            <Label htmlFor={`${base}-reason`}>Reason</Label>
            <select
              id={`${base}-reason`}
              className="focus-ring min-h-[44px] w-full min-w-0 rounded-md border border-input bg-background px-3 text-sm"
              value={reason}
              aria-describedby={problem ? errId : undefined}
              onChange={(e) => setReason(e.target.value as HrPreJoinerWithdrawReason | "")}
            >
              <option value="">Choose a reason</option>
              {hrPreJoinerWithdrawReasons.map((r) => (
                <option key={r} value={r}>
                  {HR_PRE_JOINER_WITHDRAW_REASON_LABELS[r]}
                </option>
              ))}
            </select>
          </div>
          {problem && (
            <p id={errId} role="alert" className="text-sm text-destructive">
              {problem}
            </p>
          )}
          <DialogFooter className="gap-2">
            <Button type="button" variant="outline" className="min-h-[44px]" disabled={sending} onClick={close}>
              Keep them
            </Button>
            <Button type="submit" variant="destructive" className="min-h-[44px]" disabled={sending}>
              {sending ? "Withdrawing..." : "Withdraw"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
