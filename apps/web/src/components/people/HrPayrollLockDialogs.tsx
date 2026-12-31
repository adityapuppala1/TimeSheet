/**
 * The four lock dialogs of People > Payroll: send for approval, approve and lock, send back, cancel the request.
 * Each says exactly what happens. The hash travels in the request body only and is never shown. A double click sends once.
 */
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useId, useRef, useState } from "react";
import { HR_PAYROLL_NOTE_MAX, HR_PAYROLL_SEND_BACK_MAX, HR_PAYROLL_SEND_BACK_MIN, type HrPayrollMonthView } from "@timesheet/shared";
import { HR_PAYROLL_LOCK_CONSEQUENCE, closesLockDialog, monthTitle, noteProblem, payrollServerMessage, peopleCheckLine } from "../../lib/hr-payroll";
import { pendingBreakdown, pendingFromError } from "../../lib/payroll";
import { runInBackground } from "../../lib/run-in-background";
import { hrPayrollApi } from "../../services/hr-api";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "../ui/dialog";
import { Label } from "../ui/label";
import { useTypedGuard } from "../phone/money/parts";
import { Textarea } from "../ui/textarea";
import { toast } from "../ui/toaster";

const SHEET = "min-w-0 max-md:left-0 max-md:top-0 max-md:h-dvh max-md:max-h-none max-md:w-full max-md:max-w-none max-md:translate-x-0 max-md:translate-y-0 max-md:rounded-none sm:max-w-lg";

interface DialogProps {
  open: boolean;
  month: string;
  onClose: () => void;
}

/** One mutation with the shared success path: a toast, the dialog closes, the payroll keys refresh. */
function useLockAction<V>(month: string, run: (v: V) => Promise<unknown>, success: string, onClose: () => void, onError?: (e: unknown) => boolean) {
  const qc = useQueryClient();
  const inFlight = useRef(false);
  const m = useMutation({
    mutationFn: async (v: V) => {
      if (inFlight.current) return null;
      inFlight.current = true;
      try {
        return await run(v);
      } finally {
        inFlight.current = false;
      }
    },
    onSuccess: async (result) => {
      if (result === null) return;
      toast.success(success, { description: monthTitle(month) });
      onClose();
      await qc.invalidateQueries({ queryKey: ["hr", "payroll"] });
    },
    onError: (err) => {
      if (onError?.(err)) return;
      toast.error("That didn't work", { description: payrollServerMessage(err) });
      if (closesLockDialog(err)) {
        onClose();
        runInBackground(qc.invalidateQueries({ queryKey: ["hr", "payroll"] }));
      }
    }
  });
  return m;
}

export function SendLockDialog({ open, month, pendingTotal, onClose }: Readonly<DialogProps & { pendingTotal: number }>) {
  const guard = useTypedGuard(onClose);
  return (
    <>
      <Dialog open={open} onOpenChange={(o) => !o && guard.close()}>
        <DialogContent className={SHEET}>{open && <SendForm month={month} pendingTotal={pendingTotal} onClose={guard.leave} onTyped={guard.typed} />}</DialogContent>
      </Dialog>
      {guard.dialog}
    </>
  );
}

function SendForm({ month, pendingTotal, onClose, onTyped }: Readonly<{ month: string; pendingTotal: number; onClose: () => void; onTyped: (text: string) => void }>) {
  const id = useId();
  const [force, setForce] = useState(false);
  const [note, setNote] = useState("");
  const [blocked, setBlocked] = useState<ReturnType<typeof pendingFromError>>(null);
  const waiting = blocked?.pending.total ?? pendingTotal;
  const send = useLockAction(
    month,
    () => hrPayrollApi.requestLock(month, { force: force && waiting > 0, note: note.trim() === "" ? null : note.trim() }),
    "Sent for lock approval",
    onClose,
    (err) => {
      const pending = pendingFromError(err);
      if (pending) setBlocked(pending);
      return pending !== null;
    }
  );
  const tooLong = note.trim().length > HR_PAYROLL_NOTE_MAX;
  const needsForce = waiting > 0 && !force;
  const breakdown = blocked ? ": " + pendingBreakdown(blocked.pending) : "";
  return (
    <>
      <DialogHeader>
        <DialogTitle>{`Send ${monthTitle(month)} for lock approval`}</DialogTitle>
        <DialogDescription>{`Someone else in HR checks these figures and locks them. ${HR_PAYROLL_LOCK_CONSEQUENCE}`}</DialogDescription>
      </DialogHeader>
      <form
        className="grid min-w-0 gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          if (!needsForce && !tooLong) send.mutate(undefined);
        }}
      >
        {waiting > 0 && (
          <div role="alert" className="grid gap-2 rounded-xl border border-warning/40 bg-warning/10 p-3 text-sm">
            <p>{`${waiting} ${waiting === 1 ? "item is" : "items are"} still waiting${breakdown}. Locking now freezes the month without them.`}</p>
            <div className="flex min-w-0 items-start gap-2">
              <Checkbox id={`${id}-force`} checked={force} onCheckedChange={(v) => setForce(v === true)} className="mt-1" />
              <Label htmlFor={`${id}-force`} className="min-w-0 break-words font-normal">{`Lock even though ${waiting} ${waiting === 1 ? "item is" : "items are"} pending`}</Label>
            </div>
          </div>
        )}
        <div className="grid min-w-0 gap-1.5">
          <Label htmlFor={`${id}-note`}>Note for the approver (optional)</Label>
          <Textarea id={`${id}-note`} rows={3} value={note} aria-describedby={`${id}-help`} aria-invalid={tooLong ? true : undefined} onChange={(e) => {
              setNote(e.target.value);
              onTyped(e.target.value);
            }} />
          <p id={`${id}-help`} className="text-xs text-muted-foreground">
            {tooLong ? `Keep it to ${HR_PAYROLL_NOTE_MAX} characters or fewer.` : "The approver sees this. It isn't emailed or kept in the audit log. Don't type personal details."}
          </p>
        </div>
        <DialogFooter className="gap-2">
          <Button type="button" variant="outline" className="min-h-[44px]" disabled={send.isPending} onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" className="min-h-[44px]" disabled={send.isPending || needsForce || tooLong}>
            {send.isPending ? "Sending..." : "Send for lock approval"}
          </Button>
        </DialogFooter>
      </form>
    </>
  );
}

export function ApproveLockDialog({ open, month, view, onClose }: Readonly<DialogProps & { view: HrPayrollMonthView }>) {
  const req = view.lockRequest;
  const approve = useLockAction(month, (hash: string) => hrPayrollApi.approveLock(month, { reviewHash: hash }), "Month locked", onClose);
  const blocked = req === null || req.stale || req.expired;
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className={SHEET}>
        <DialogHeader>
          <DialogTitle>{`Approve and lock ${monthTitle(month)}`}</DialogTitle>
          <DialogDescription>{HR_PAYROLL_LOCK_CONSEQUENCE}</DialogDescription>
        </DialogHeader>
        <div className="grid min-w-0 gap-3 text-sm">
          <p>{peopleCheckLine(view.peopleCheck.joined.length, view.peopleCheck.leaving.length)}</p>
          {req && (
            <p className="break-words text-muted-foreground">{`Sent by ${req.requestedBy.name}${req.force ? ", with items still pending" : ""}.`}</p>
          )}
          {req?.note && (
            <p className="break-words rounded-xl border border-border bg-muted/30 p-2">
              <span className="block text-xs text-muted-foreground">Their note</span>
              {req.note}
            </p>
          )}
          {req?.expired && <p role="alert" className="text-destructive">This request is too old. Ask for it to be sent again.</p>}
          {req?.stale && !req.expired && <p role="alert" className="text-destructive">The figures changed after this was sent. Ask for it to be sent again.</p>}
        </div>
        <DialogFooter className="gap-2">
          <Button type="button" variant="outline" className="min-h-[44px]" disabled={approve.isPending} onClick={onClose}>
            Cancel
          </Button>
          <Button type="button" className="min-h-[44px]" disabled={approve.isPending || blocked} onClick={() => req && approve.mutate(req.reviewHash)}>
            {approve.isPending ? "Locking..." : "Approve and lock"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function SendBackDialog({ open, month, onClose }: Readonly<DialogProps>) {
  const guard = useTypedGuard(onClose);
  return (
    <>
      <Dialog open={open} onOpenChange={(o) => !o && guard.close()}>
        <DialogContent className={SHEET}>{open && <SendBackForm month={month} onClose={guard.leave} onTyped={guard.typed} />}</DialogContent>
      </Dialog>
      {guard.dialog}
    </>
  );
}

function SendBackForm({ month, onClose, onTyped }: Readonly<{ month: string; onClose: () => void; onTyped: (text: string) => void }>) {
  const id = useId();
  const [reason, setReason] = useState("");
  const [touched, setTouched] = useState(false);
  const field = useRef<HTMLTextAreaElement>(null);
  const problem = noteProblem(reason, HR_PAYROLL_SEND_BACK_MIN, HR_PAYROLL_SEND_BACK_MAX);
  const back = useLockAction(month, (r: string) => hrPayrollApi.sendBack(month, r), "Sent back", onClose);
  return (
    <>
      <DialogHeader>
        <DialogTitle>{`Send ${monthTitle(month)} back`}</DialogTitle>
        <DialogDescription>The request is cleared and the person who sent it sees your reason in TimeSphere. The month stays open.</DialogDescription>
      </DialogHeader>
      <form
        className="grid min-w-0 gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          setTouched(true);
          if (problem) field.current?.focus();
          else back.mutate(reason.trim());
        }}
      >
        <div className="grid min-w-0 gap-1.5">
          <Label htmlFor={`${id}-reason`}>Reason (required)</Label>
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
            {touched && problem ? problem : `${HR_PAYROLL_SEND_BACK_MIN} to ${HR_PAYROLL_SEND_BACK_MAX} characters. It isn't emailed or kept in the audit log.`}
          </p>
        </div>
        <DialogFooter className="gap-2">
          <Button type="button" variant="outline" className="min-h-[44px]" disabled={back.isPending} onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" className="min-h-[44px]" disabled={back.isPending}>
            {back.isPending ? "Sending..." : "Send back"}
          </Button>
        </DialogFooter>
      </form>
    </>
  );
}

export function CancelLockDialog({ open, month, onClose }: Readonly<DialogProps>) {
  const cancel = useLockAction(month, () => hrPayrollApi.cancelLock(month), "Request cancelled", onClose);
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="min-w-0 sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{`Cancel the request for ${monthTitle(month)}?`}</DialogTitle>
          <DialogDescription>The month goes back to Open. Nothing is locked. You can send it for approval again later.</DialogDescription>
        </DialogHeader>
        <DialogFooter className="gap-2">
          <Button type="button" variant="outline" className="min-h-[44px]" disabled={cancel.isPending} onClick={onClose}>
            Keep the request
          </Button>
          <Button type="button" variant="destructive" className="min-h-[44px]" disabled={cancel.isPending} onClick={() => cancel.mutate(undefined)}>
            {cancel.isPending ? "Cancelling..." : "Cancel request"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
