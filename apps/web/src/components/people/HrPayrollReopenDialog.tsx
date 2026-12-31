/** Ask to re-open a locked month. A request, not an action: another HR approver decides it in HR approvals. */
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useId, useRef, useState } from "react";
import { HR_PAYROLL_REOPEN_REASON_MAX, HR_PAYROLL_REOPEN_REASON_MIN } from "@timesheet/shared";
import { HR_PAYROLL_REOPEN_SENT, HR_PAYROLL_REOPEN_WARNING, monthTitle, noteProblem, payrollServerMessage } from "../../lib/hr-payroll";
import { hrPayrollApi } from "../../services/hr-api";
import { Button } from "../ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "../ui/dialog";
import { Label } from "../ui/label";
import { useTypedGuard } from "../phone/money/parts";
import { Textarea } from "../ui/textarea";
import { toast } from "../ui/toaster";

const SHEET = "min-w-0 max-md:left-0 max-md:top-0 max-md:h-dvh max-md:max-h-none max-md:w-full max-md:max-w-none max-md:translate-x-0 max-md:translate-y-0 max-md:rounded-none sm:max-w-lg";

export function HrPayrollReopenDialog({ open, month, version, onClose }: Readonly<{ open: boolean; month: string; version: number; onClose: () => void }>) {
  const guard = useTypedGuard(onClose);
  return (
    <>
      <Dialog open={open} onOpenChange={(o) => !o && guard.close()}>
        <DialogContent className={SHEET}>{open && <Form month={month} version={version} onClose={guard.leave} onTyped={guard.typed} />}</DialogContent>
      </Dialog>
      {guard.dialog}
    </>
  );
}

function Form({ month, version, onClose, onTyped }: Readonly<{ month: string; version: number; onClose: () => void; onTyped: (text: string) => void }>) {
  const id = useId();
  const qc = useQueryClient();
  const [reason, setReason] = useState("");
  const [touched, setTouched] = useState(false);
  const field = useRef<HTMLTextAreaElement>(null);
  const inFlight = useRef(false);
  const problem = noteProblem(reason, HR_PAYROLL_REOPEN_REASON_MIN, HR_PAYROLL_REOPEN_REASON_MAX);
  const ask = useMutation({
    mutationFn: async () => {
      if (inFlight.current) return null;
      inFlight.current = true;
      try {
        return await hrPayrollApi.requestReopen(month, { version, reason: reason.trim() });
      } finally {
        inFlight.current = false;
      }
    },
    onSuccess: async (result) => {
      if (result === null) return;
      toast.success(HR_PAYROLL_REOPEN_SENT);
      onClose();
      await Promise.all([qc.invalidateQueries({ queryKey: ["hr", "payroll"] }), qc.invalidateQueries({ queryKey: ["hr", "approvals"] })]);
    },
    onError: (err) => toast.error("Could not send the request", { description: payrollServerMessage(err) })
  });
  return (
    <>
      <DialogHeader>
        <DialogTitle>{`Ask to re-open ${monthTitle(month)}`}</DialogTitle>
        <DialogDescription>{`The month stays locked until another HR approver agrees. After re-opening, attendance and leave for it can change, and the next lock saves version ${version + 1}.`}</DialogDescription>
      </DialogHeader>
      <form
        className="grid min-w-0 gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          setTouched(true);
          if (problem) field.current?.focus();
          else ask.mutate();
        }}
      >
        <div className="grid min-w-0 gap-1.5">
          <Label htmlFor={`${id}-reason`}>Why does this month need to re-open? (required)</Label>
          <Textarea
            id={`${id}-reason`}
            ref={field}
            rows={3}
            value={reason}
            aria-required="true"
            aria-describedby={`${id}-help`}
            aria-invalid={touched && problem ? true : undefined}
            onChange={(e) => {
              setReason(e.target.value);
              onTyped(e.target.value);
            }}
          />
          <p id={`${id}-help`} className={touched && problem ? "text-xs text-destructive" : "text-xs text-muted-foreground"}>
            {touched && problem ? problem : `${HR_PAYROLL_REOPEN_REASON_MIN} to ${HR_PAYROLL_REOPEN_REASON_MAX} characters. The approver sees it.`}
          </p>
        </div>
        <p className="text-xs text-muted-foreground">{HR_PAYROLL_REOPEN_WARNING}</p>
        <DialogFooter className="gap-2">
          <Button type="button" variant="outline" className="min-h-[44px]" disabled={ask.isPending} onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" className="min-h-[44px]" disabled={ask.isPending}>
            {ask.isPending ? "Sending..." : "Send for approval"}
          </Button>
        </DialogFooter>
      </form>
    </>
  );
}
