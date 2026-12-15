/**
 * "Resign" from My HR profile. The last working day defaults to the policy day; an earlier day is allowed and
 * says what happens (HR decides). Checks are the shared schema's, so the messages match the API's. A full-screen
 * sheet below md. The browser clock is never read: the policy day and the day windows are the server's.
 */
import { useQueryClient } from "@tanstack/react-query";
import { useId, useRef, useState } from "react";
import { HR_EXIT_REASON_MAX, hrResignSchema, type HrMyExitState } from "@timesheet/shared";
import { EARLIER_THAN_NOTICE, isEarlierThanNotice, noticeLine, offboardingServerMessage } from "../../lib/hr-offboarding";
import { runInBackground } from "../../lib/run-in-background";
import { hrExitsApi } from "../../services/hr-api";
import { Button } from "../ui/button";
import { DatePicker } from "../ui/date-picker";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "../ui/dialog";
import { Label } from "../ui/label";
import { Textarea } from "../ui/textarea";
import { toast } from "../ui/toaster";

const SHEET = "min-w-0 max-md:left-0 max-md:top-0 max-md:h-dvh max-md:max-h-none max-md:w-full max-md:max-w-none max-md:translate-x-0 max-md:translate-y-0 max-md:rounded-none sm:max-w-lg";

export function HrResignDialog({ open, state, onClose }: Readonly<{ open: boolean; state: HrMyExitState; onClose: () => void }>) {
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className={SHEET}>{open && <ResignForm state={state} onClose={onClose} />}</DialogContent>
    </Dialog>
  );
}

function ResignForm({ state, onClose }: Readonly<{ state: HrMyExitState; onClose: () => void }>) {
  const qc = useQueryClient();
  const base = useId();
  const [day, setDay] = useState(state.policyLastDayIfToday ?? "");
  const [reason, setReason] = useState("");
  const [problems, setProblems] = useState<{ field: "proposedLastDay" | "reason"; message: string } | null>(null);
  const [serverProblem, setServerProblem] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const inFlight = useRef(false);
  const earlier = isEarlierThanNotice(day, state.policyLastDayIfToday);

  const submit = async () => {
    if (inFlight.current) return;
    setServerProblem(null);
    const parsed = hrResignSchema.safeParse({ proposedLastDay: day, reason });
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      const field = issue.path[0] === "reason" ? "reason" : "proposedLastDay";
      setProblems({ field, message: issue.message });
      document.getElementById(`${base}-${field}`)?.focus();
      return;
    }
    setProblems(null);
    inFlight.current = true;
    setSending(true);
    try {
      await hrExitsApi.resign(parsed.data);
      toast.success("Resignation sent. Your manager and HR are told.");
      await Promise.all([qc.invalidateQueries({ queryKey: ["hr", "exits"] }), qc.invalidateQueries({ queryKey: ["hr", "profile"] })]);
      onClose();
    } catch (err) {
      setServerProblem(offboardingServerMessage(err));
      runInBackground(qc.invalidateQueries({ queryKey: ["hr", "exits"] }));
    } finally {
      inFlight.current = false;
      setSending(false);
    }
  };

  const fieldError = (field: string) => (problems?.field === field ? problems.message : null);
  const dayError = fieldError("proposedLastDay");
  const reasonError = fieldError("reason");
  return (
    <>
      <DialogHeader>
        <DialogTitle>Resign</DialogTitle>
        <DialogDescription className="break-words">{noticeLine(state.noticeDays, state.policyLastDayIfToday)}</DialogDescription>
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
          <Label htmlFor={`${base}-proposedLastDay`}>Your last working day *</Label>
          <div aria-invalid={Boolean(dayError)} aria-describedby={dayError ? `${base}-day-err` : undefined}>
            <DatePicker id={`${base}-proposedLastDay`} value={day} onChange={setDay} className="min-h-[44px] w-full" />
          </div>
          {earlier && (
            <p role="status" className="text-sm text-muted-foreground">
              {EARLIER_THAN_NOTICE}
            </p>
          )}
          {dayError && (
            <p id={`${base}-day-err`} role="alert" className="text-sm text-destructive">
              {dayError}
            </p>
          )}
        </div>
        <div className="grid min-w-0 gap-1.5">
          <Label htmlFor={`${base}-reason`}>Reason (optional; HR reads it)</Label>
          <Textarea
            id={`${base}-reason`}
            rows={3}
            maxLength={HR_EXIT_REASON_MAX}
            aria-invalid={Boolean(reasonError)}
            aria-describedby={reasonError ? `${base}-reason-err` : undefined}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
          />
          {reasonError && (
            <p id={`${base}-reason-err`} role="alert" className="text-sm text-destructive">
              {reasonError}
            </p>
          )}
        </div>
        {serverProblem && (
          <p role="alert" className="text-sm text-destructive">
            {serverProblem}
          </p>
        )}
        <DialogFooter className="gap-2">
          <Button type="button" variant="outline" className="min-h-[44px]" disabled={sending} onClick={onClose}>
            Not now
          </Button>
          <Button type="submit" className="min-h-[44px]" disabled={sending}>
            {sending ? "Sending..." : "Send resignation"}
          </Button>
        </DialogFooter>
      </form>
    </>
  );
}
