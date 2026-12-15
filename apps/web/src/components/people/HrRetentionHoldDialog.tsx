/** Put a retention case on hold: a reason from a fixed list and an optional "until" day. A hold stops erasure. */
import { useQueryClient } from "@tanstack/react-query";
import { useId, useRef, useState } from "react";
import { HR_RETENTION_HOLD_LABELS, hrRetentionHoldReasons, hrRetentionHoldSchema, type HrRetentionCaseView, type HrRetentionHoldReason } from "@timesheet/shared";
import { offboardingServerMessage } from "../../lib/hr-offboarding";
import { runInBackground } from "../../lib/run-in-background";
import { hrRetentionApi } from "../../services/hr-api";
import { Button } from "../ui/button";
import { DatePicker } from "../ui/date-picker";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "../ui/dialog";
import { Label } from "../ui/label";
import { toast } from "../ui/toaster";
import { EXIT_SHEET, FieldError, RadioField, type RadioChoice } from "./hr-exit-form";

const REASONS: readonly RadioChoice<HrRetentionHoldReason>[] = hrRetentionHoldReasons.map((r) => ({ value: r, label: HR_RETENTION_HOLD_LABELS[r] }));

export function HrRetentionHoldDialog({ target, onClose }: Readonly<{ target: HrRetentionCaseView | null; onClose: () => void }>) {
  return (
    <Dialog open={target !== null} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className={EXIT_SHEET}>{target && <HoldForm key={target.id} item={target} onClose={onClose} />}</DialogContent>
    </Dialog>
  );
}

function HoldForm({ item, onClose }: Readonly<{ item: HrRetentionCaseView; onClose: () => void }>) {
  const qc = useQueryClient();
  const base = useId();
  const [reason, setReason] = useState<HrRetentionHoldReason | null>(null);
  const [until, setUntil] = useState("");
  const [problem, setProblem] = useState<{ field: "reason" | "until"; message: string } | null>(null);
  const [serverProblem, setServerProblem] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const inFlight = useRef(false);

  const submit = async () => {
    if (inFlight.current) return;
    setServerProblem(null);
    const parsed = hrRetentionHoldSchema.safeParse({ reason, until: until === "" ? null : until });
    if (!parsed.success) {
      setProblem({ field: parsed.error.issues[0].path[0] === "until" ? "until" : "reason", message: parsed.error.issues[0].message });
      return;
    }
    setProblem(null);
    inFlight.current = true;
    setSending(true);
    try {
      await hrRetentionApi.hold(item.id, parsed.data);
      toast.success("Put on hold. Nothing will be erased.");
      await qc.invalidateQueries({ queryKey: ["hr", "retention"] });
      onClose();
    } catch (e) {
      setServerProblem(offboardingServerMessage(e));
    } finally {
      inFlight.current = false;
      setSending(false);
    }
  };

  return (
    <>
      <DialogHeader>
        <DialogTitle>{`Hold: ${item.label}`}</DialogTitle>
        <DialogDescription className="break-words">While a record is on hold, nothing about it is erased. Release it when the reason ends.</DialogDescription>
      </DialogHeader>
      <form
        className="grid min-w-0 gap-4"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          runInBackground(submit());
        }}
      >
        <RadioField legend="Why is it on hold? *" name={`${base}-reason`} value={reason} options={REASONS} onChange={setReason} error={problem?.field === "reason" ? problem.message : null} errorId={`${base}-reason-err`} />
        <div className="grid min-w-0 gap-1.5">
          <Label htmlFor={`${base}-until`}>Hold until (optional)</Label>
          <DatePicker id={`${base}-until`} value={until} onChange={setUntil} className="min-h-[44px] w-full" />
          <p className="text-xs text-muted-foreground">Leave empty to hold it until someone releases it.</p>
          <FieldError id={`${base}-until-err`} message={problem?.field === "until" ? problem.message : null} />
        </div>
        {serverProblem && (
          <p role="alert" className="text-sm text-destructive">
            {serverProblem}
          </p>
        )}
        <DialogFooter className="gap-2">
          <Button type="button" variant="outline" className="min-h-[44px]" disabled={sending} onClick={onClose}>
            Not yet
          </Button>
          <Button type="submit" className="min-h-[44px]" disabled={sending}>
            {sending ? "Saving..." : "Put on hold"}
          </Button>
        </DialogFooter>
      </form>
    </>
  );
}
