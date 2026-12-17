/**
 * Accept a resignation (hr:manage). The day defaults to the proposed one. A day that cuts the notice turns the primary
 * button into "Ask for a notice waiver" and asks for a reason (an HR admin decides it). When the manager hasn't
 * accepted yet, accepting asks "Accept without the manager?" first and then sends withoutManager true.
 */
import { useQueryClient } from "@tanstack/react-query";
import { useId, useRef, useState } from "react";
import { HR_EXIT_REQUEST_REASON_MAX, hrExitAcceptSchema, hrExitLastDayRequestSchema, type HrExitView } from "@timesheet/shared";
import { HR_EXIT_NEEDS_APPROVAL, exitDayText, isEarlierThanNotice, offboardingServerMessage } from "../../lib/hr-offboarding";
import { runInBackground } from "../../lib/run-in-background";
import { hrExitsApi } from "../../services/hr-api";
import { Button } from "../ui/button";
import { DatePicker } from "../ui/date-picker";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "../ui/dialog";
import { Label } from "../ui/label";
import { Textarea } from "../ui/textarea";
import { toast } from "../ui/toaster";
import { EXIT_SHEET, FieldError, REHIRE_OPTIONS, RadioField, rehireValue, type RehireChoice } from "./hr-exit-form";

export function HrExitAcceptDialog({ open, exit, onClose }: Readonly<{ open: boolean; exit: HrExitView; onClose: () => void }>) {
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className={EXIT_SHEET}>{open && <AcceptForm exit={exit} onClose={onClose} />}</DialogContent>
    </Dialog>
  );
}

function AcceptForm({ exit, onClose }: Readonly<{ exit: HrExitView; onClose: () => void }>) {
  const qc = useQueryClient();
  const base = useId();
  const [day, setDay] = useState(exit.proposedLastDay);
  const [rehire, setRehire] = useState<RehireChoice>("unset");
  const [reason, setReason] = useState("");
  const [asking, setAsking] = useState(false);
  const [problem, setProblem] = useState<{ field: "day" | "reason"; message: string } | null>(null);
  const [serverProblem, setServerProblem] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const inFlight = useRef(false);

  const cuts = isEarlierThanNotice(day, exit.policyLastDay);
  const managerPending = exit.manager !== null && !exit.managerAccepted;
  const name = exit.subject.name;

  const done = async (message: string) => {
    toast.success(message);
    await Promise.all([qc.invalidateQueries({ queryKey: ["hr", "exits"] }), qc.invalidateQueries({ queryKey: ["hr", "approvals"] })]);
    onClose();
  };
  const run = async (action: () => Promise<void>) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setSending(true);
    setServerProblem(null);
    try {
      await action();
    } catch (e) {
      setServerProblem(offboardingServerMessage(e));
      runInBackground(qc.invalidateQueries({ queryKey: ["hr", "exits"] }));
    } finally {
      inFlight.current = false;
      setSending(false);
    }
  };

  const accept = (withoutManager: boolean) => {
    const parsed = hrExitAcceptSchema.safeParse({ lastWorkingDate: day, withoutManager, rehireEligible: rehireValue(rehire) });
    if (!parsed.success) return setProblem({ field: "day", message: parsed.error.issues[0].message });
    setProblem(null);
    return run(async () => {
      await hrExitsApi.accept(exit.id, parsed.data);
      await done(`Accepted. ${name}'s last day is ${exitDayText(parsed.data.lastWorkingDate)}.`);
    });
  };
  const askWaiver = () => {
    const parsed = hrExitLastDayRequestSchema.safeParse({ lastWorkingDate: day, reason });
    if (!parsed.success) {
      const field = parsed.error.issues[0].path[0] === "reason" ? "reason" : "day";
      setProblem({ field, message: parsed.error.issues[0].message });
      document.getElementById(`${base}-${field}`)?.focus();
      return;
    }
    setProblem(null);
    return run(async () => {
      await hrExitsApi.requestNoticeWaiver(exit.id, parsed.data);
      await done(HR_EXIT_NEEDS_APPROVAL);
    });
  };

  const submit = () => {
    if (cuts) return askWaiver();
    if (managerPending && !asking) return setAsking(true);
    return accept(managerPending);
  };

  const dayError = problem?.field === "day" ? problem.message : null;
  const reasonError = problem?.field === "reason" ? problem.message : null;
  if (asking) {
    return (
      <>
        <DialogHeader className="border-b border-border pb-3">
          <DialogTitle>Accept without the manager?</DialogTitle>
          <DialogDescription className="break-words">{`${exit.manager?.name ?? "Their manager"} hasn't accepted ${name}'s resignation yet. If you go on, the last day becomes ${exitDayText(day)} and the audit log notes that the manager hadn't accepted.`}</DialogDescription>
        </DialogHeader>
        {serverProblem && (
          <p role="alert" className="text-sm text-destructive">
            {serverProblem}
          </p>
        )}
        <DialogFooter className="gap-2">
          <Button type="button" variant="outline" className="min-h-[44px]" disabled={sending} onClick={() => setAsking(false)}>
            Wait for the manager
          </Button>
          <Button type="button" className="min-h-[44px]" disabled={sending} onClick={() => runInBackground(Promise.resolve(accept(true)))}>
            {sending ? "Sending..." : "Accept without the manager"}
          </Button>
        </DialogFooter>
      </>
    );
  }
  return (
    <>
      <DialogHeader className="border-b border-border pb-3">
        <DialogTitle>{`Accept ${name}'s resignation`}</DialogTitle>
        <DialogDescription className="break-words">{exit.policyLastDay ? `Their notice period ends on ${exitDayText(exit.policyLastDay)}.` : "There's no notice rule for them, so any day from today works."}</DialogDescription>
      </DialogHeader>
      <form
        className="grid min-w-0 gap-4"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          runInBackground(Promise.resolve(submit()));
        }}
      >
        <div className="grid min-w-0 gap-1.5">
          <Label htmlFor={`${base}-day`}>Last working day *</Label>
          <DatePicker id={`${base}-day`} value={day} onChange={setDay} className="min-h-[44px] w-full" />
          {cuts && (
            <p role="status" className="text-sm text-muted-foreground">
              That's earlier than the notice period. An HR admin has to agree to a waiver first.
            </p>
          )}
          <FieldError id={`${base}-day-err`} message={dayError} />
        </div>
        {cuts ? (
          <div className="grid min-w-0 gap-1.5">
            <Label htmlFor={`${base}-reason`}>Reason (for the approver) *</Label>
            <Textarea id={`${base}-reason`} rows={3} maxLength={HR_EXIT_REQUEST_REASON_MAX} aria-invalid={Boolean(reasonError)} aria-describedby={reasonError ? `${base}-reason-err` : undefined} value={reason} onChange={(e) => setReason(e.target.value)} />
            <FieldError id={`${base}-reason-err`} message={reasonError} />
          </div>
        ) : (
          <RadioField legend="Can they be hired again?" name={`${base}-rehire`} value={rehire} options={REHIRE_OPTIONS} onChange={setRehire} columns />
        )}
        {managerPending && !cuts && <p className="text-sm text-muted-foreground">{`${exit.manager?.name ?? "Their manager"} hasn't accepted yet.`}</p>}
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
            {buttonLabel(sending, cuts)}
          </Button>
        </DialogFooter>
      </form>
    </>
  );
}

function buttonLabel(sending: boolean, cuts: boolean): string {
  if (sending) return "Sending...";
  return cuts ? "Ask for a notice waiver" : "Accept";
}
