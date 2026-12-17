/**
 * "End employment" from the probation view (hr:manage): the last working day, whether they can be hired again, and
 * the reason for the approver. It sends a request; an HR admin decides it in HR approvals (D7). Checks are the
 * shared schema's. A full-screen sheet below md.
 */
import { useQueryClient } from "@tanstack/react-query";
import { useId, useRef, useState } from "react";
import { HR_EXIT_REQUEST_REASON_MAX, hrProbationTerminationRequestSchema } from "@timesheet/shared";
import { offboardingServerMessage } from "../../lib/hr-offboarding";
import { runInBackground } from "../../lib/run-in-background";
import { hrProbationApi } from "../../services/hr-api";
import { Button } from "../ui/button";
import { DatePicker } from "../ui/date-picker";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "../ui/dialog";
import { Label } from "../ui/label";
import { Textarea } from "../ui/textarea";
import { toast } from "../ui/toaster";

const SHEET = "min-w-0 max-md:left-0 max-md:top-0 max-md:h-dvh max-md:max-h-none max-md:w-full max-md:max-w-none max-md:translate-x-0 max-md:translate-y-0 max-md:rounded-none sm:max-w-lg";
const REHIRE = [
  { value: "yes", label: "Yes" },
  { value: "no", label: "No" },
  { value: "unset", label: "Not decided" }
] as const;
type Rehire = (typeof REHIRE)[number]["value"];
const rehireValue = (r: Rehire): boolean | null => (r === "unset" ? null : r === "yes");

export interface HrProbationTerminateTarget {
  userId: string;
  name: string;
  /** A review recommends ending employment. */
  recommended: boolean;
}

export function HrProbationTerminateDialog({ target, onClose }: Readonly<{ target: HrProbationTerminateTarget | null; onClose: () => void }>) {
  return (
    <Dialog open={target !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className={SHEET}>{target && <TerminateForm key={target.userId} target={target} onClose={onClose} />}</DialogContent>
    </Dialog>
  );
}

function TerminateForm({ target, onClose }: Readonly<{ target: HrProbationTerminateTarget; onClose: () => void }>) {
  const qc = useQueryClient();
  const base = useId();
  const [day, setDay] = useState("");
  const [rehire, setRehire] = useState<Rehire>("unset");
  const [reason, setReason] = useState("");
  const [problems, setProblems] = useState<{ field: "lastWorkingDate" | "reason"; message: string } | null>(null);
  const [serverProblem, setServerProblem] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const inFlight = useRef(false);

  const submit = async () => {
    if (inFlight.current) return;
    setServerProblem(null);
    const parsed = hrProbationTerminationRequestSchema.safeParse({ lastWorkingDate: day, rehireEligible: rehireValue(rehire), reason });
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      const field = issue.path[0] === "reason" ? "reason" : "lastWorkingDate";
      setProblems({ field, message: issue.message });
      document.getElementById(`${base}-${field}`)?.focus();
      return;
    }
    setProblems(null);
    inFlight.current = true;
    setSending(true);
    try {
      await hrProbationApi.requestTermination(target.userId, parsed.data);
      toast.success("Sent for approval. An HR admin decides it in HR approvals.");
      await Promise.all([qc.invalidateQueries({ queryKey: ["hr", "probation"] }), qc.invalidateQueries({ queryKey: ["hr", "approvals"] }), qc.invalidateQueries({ queryKey: ["attendance", "probation"] })]);
      onClose();
    } catch (err) {
      setServerProblem(offboardingServerMessage(err));
      runInBackground(qc.invalidateQueries({ queryKey: ["hr", "probation"] }));
    } finally {
      inFlight.current = false;
      setSending(false);
    }
  };

  const dayError = problems?.field === "lastWorkingDate" ? problems.message : null;
  const reasonError = problems?.field === "reason" ? problems.message : null;
  return (
    <>
      <DialogHeader>
        <DialogTitle>End employment</DialogTitle>
        <DialogDescription className="break-words">
          For {target.name}. An HR admin decides this request before anything changes.
          {!target.recommended && " No review recommends this."}
        </DialogDescription>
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
          <Label htmlFor={`${base}-lastWorkingDate`}>Last working day *</Label>
          <div aria-invalid={Boolean(dayError)} aria-describedby={dayError ? `${base}-day-err` : undefined}>
            <DatePicker id={`${base}-lastWorkingDate`} value={day} onChange={setDay} className="min-h-[44px] w-full" />
          </div>
          {dayError && (
            <p id={`${base}-day-err`} role="alert" className="text-sm text-destructive">
              {dayError}
            </p>
          )}
        </div>
        <fieldset className="grid min-w-0 gap-1.5">
          <legend className="text-sm font-medium">Can they be hired again?</legend>
          <div role="radiogroup" className="grid min-w-0 gap-1 sm:grid-cols-3">
            {REHIRE.map((r) => (
              <label key={r.value} className="flex min-h-[44px] min-w-0 cursor-pointer items-center gap-2 rounded-xl border border-border bg-card px-3 text-sm transition-colors hover:bg-primary/5 has-[:checked]:border-primary/50 has-[:checked]:bg-primary/5">
                <input type="radio" name={`${base}-rehire`} value={r.value} checked={rehire === r.value} onChange={() => setRehire(r.value)} />
                <span className="min-w-0 break-words">{r.label}</span>
              </label>
            ))}
          </div>
        </fieldset>
        <div className="grid min-w-0 gap-1.5">
          <Label htmlFor={`${base}-reason`}>Reason (for the approver) *</Label>
          <Textarea
            id={`${base}-reason`}
            rows={3}
            maxLength={HR_EXIT_REQUEST_REASON_MAX}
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
          <Button type="submit" variant="destructive" className="min-h-[44px]" disabled={sending}>
            {sending ? "Sending..." : "Send for approval"}
          </Button>
        </DialogFooter>
      </form>
    </>
  );
}
