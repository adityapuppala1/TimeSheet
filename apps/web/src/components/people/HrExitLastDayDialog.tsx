/**
 * A request about the last day: "Change last day" on an accepted exit, or "Ask for a notice waiver" on a submitted
 * one. Both are requests an HR admin decides in HR approvals. The reason (3-500 characters) is for the approver.
 */
import { useQueryClient } from "@tanstack/react-query";
import { useId, useRef, useState } from "react";
import { HR_EXIT_REQUEST_REASON_MAX, hrExitLastDayRequestSchema, type HrExitView } from "@timesheet/shared";
import { HR_EXIT_NEEDS_APPROVAL, exitDayText, offboardingServerMessage } from "../../lib/hr-offboarding";
import { runInBackground } from "../../lib/run-in-background";
import { hrExitsApi } from "../../services/hr-api";
import { Button } from "../ui/button";
import { DatePicker } from "../ui/date-picker";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "../ui/dialog";
import { Label } from "../ui/label";
import { Textarea } from "../ui/textarea";
import { toast } from "../ui/toaster";
import { EXIT_SHEET, FieldError } from "./hr-exit-form";

export type LastDayMode = "change" | "waiver";

export function HrExitLastDayDialog({ open, mode, exit, onClose }: Readonly<{ open: boolean; mode: LastDayMode; exit: HrExitView; onClose: () => void }>) {
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className={EXIT_SHEET}>{open && <LastDayForm mode={mode} exit={exit} onClose={onClose} />}</DialogContent>
    </Dialog>
  );
}

function LastDayForm({ mode, exit, onClose }: Readonly<{ mode: LastDayMode; exit: HrExitView; onClose: () => void }>) {
  const qc = useQueryClient();
  const base = useId();
  const [day, setDay] = useState(exit.lastWorkingDate ?? exit.proposedLastDay);
  const [reason, setReason] = useState("");
  const [problem, setProblem] = useState<{ field: "day" | "reason"; message: string } | null>(null);
  const [serverProblem, setServerProblem] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const inFlight = useRef(false);
  const waiver = mode === "waiver";

  const submit = async () => {
    if (inFlight.current) return;
    setServerProblem(null);
    const parsed = hrExitLastDayRequestSchema.safeParse({ lastWorkingDate: day, reason });
    if (!parsed.success) {
      const field = parsed.error.issues[0].path[0] === "reason" ? "reason" : "day";
      setProblem({ field, message: parsed.error.issues[0].message });
      document.getElementById(`${base}-${field}`)?.focus();
      return;
    }
    setProblem(null);
    inFlight.current = true;
    setSending(true);
    try {
      await (waiver ? hrExitsApi.requestNoticeWaiver(exit.id, parsed.data) : hrExitsApi.requestLastDayChange(exit.id, parsed.data));
      toast.success(HR_EXIT_NEEDS_APPROVAL);
      await Promise.all([qc.invalidateQueries({ queryKey: ["hr", "exits"] }), qc.invalidateQueries({ queryKey: ["hr", "approvals"] })]);
      onClose();
    } catch (e) {
      setServerProblem(offboardingServerMessage(e));
      runInBackground(qc.invalidateQueries({ queryKey: ["hr", "exits"] }));
    } finally {
      inFlight.current = false;
      setSending(false);
    }
  };

  const dayError = problem?.field === "day" ? problem.message : null;
  const reasonError = problem?.field === "reason" ? problem.message : null;
  const current = exit.lastWorkingDate ? `The last day is ${exitDayText(exit.lastWorkingDate)} now.` : `The proposed last day is ${exitDayText(exit.proposedLastDay)}.`;
  return (
    <>
      <DialogHeader className="border-b border-border pb-3">
        <DialogTitle>{waiver ? "Ask for a notice waiver" : "Change last day"}</DialogTitle>
        <DialogDescription className="break-words">{`${current} An HR admin decides this request before anything changes.`}</DialogDescription>
      </DialogHeader>
      <form
        className="grid min-w-0 gap-4"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          runInBackground(submit());
        }}
      >
        <div className="grid min-w-0 gap-1.5">
          <Label htmlFor={`${base}-day`}>New last working day *</Label>
          <DatePicker id={`${base}-day`} value={day} onChange={setDay} className="min-h-[44px] w-full" />
          <FieldError id={`${base}-day-err`} message={dayError} />
        </div>
        <div className="grid min-w-0 gap-1.5">
          <Label htmlFor={`${base}-reason`}>Reason (for the approver) *</Label>
          <Textarea id={`${base}-reason`} rows={3} maxLength={HR_EXIT_REQUEST_REASON_MAX} aria-invalid={Boolean(reasonError)} aria-describedby={reasonError ? `${base}-reason-err` : undefined} value={reason} onChange={(e) => setReason(e.target.value)} />
          <FieldError id={`${base}-reason-err`} message={reasonError} />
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
            {sending ? "Sending..." : "Send for approval"}
          </Button>
        </DialogFooter>
      </form>
    </>
  );
}
