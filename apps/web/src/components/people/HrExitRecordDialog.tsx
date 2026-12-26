/**
 * "Record an exit" (hr:manage, offboarding on). Step 1 picks the kind: a resignation HR records now, or a termination,
 * end of contract or other exit that an HR admin approves first. Step 2 takes the person, the days and the reason.
 * Checks are the shared schemas', so the messages match the API's. The browser clock is never read: the day windows
 * are the server's, so the days start empty. A full-screen sheet below md.
 */
import { useQueryClient } from "@tanstack/react-query";
import { useId, useRef, useState } from "react";
import { useNavigate } from "react-router";
import {
  HR_EXIT_REASON_MAX,
  HR_EXIT_REQUEST_REASON_MAX,
  HR_EXIT_TYPE_LABELS,
  hrExitInitiateRequestSchema,
  hrExitRecordSchema,
  type HrExitInitiateType
} from "@timesheet/shared";
import { HR_EXIT_NEEDS_APPROVAL, offboardingServerMessage } from "../../lib/hr-offboarding";
import { runInBackground } from "../../lib/run-in-background";
import { hrExitsApi } from "../../services/hr-api";
import { Button } from "../ui/button";
import { DatePicker } from "../ui/date-picker";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "../ui/dialog";
import { FORM_FIELD_FULL, FormSection, RequiredMark } from "../ui/form-section";
import { Label } from "../ui/label";
import { Textarea } from "../ui/textarea";
import { toast } from "../ui/toaster";
import { EXIT_SHEET, FieldError, REHIRE_OPTIONS, RadioField, rehireValue, type RadioChoice, type RehireChoice } from "./hr-exit-form";
import { exitPath } from "./HrExitList";
import { PersonPicker, type PickedPerson } from "./PersonPicker";

type Kind = "RESIGNATION" | HrExitInitiateType;
const KINDS: readonly RadioChoice<Kind>[] = [
  { value: "RESIGNATION", label: HR_EXIT_TYPE_LABELS.RESIGNATION, hint: "They handed in notice. Recorded now." },
  { value: "TERMINATION", label: HR_EXIT_TYPE_LABELS.TERMINATION, hint: "Needs an HR admin's approval." },
  { value: "END_OF_CONTRACT", label: HR_EXIT_TYPE_LABELS.END_OF_CONTRACT, hint: "Needs an HR admin's approval." },
  { value: "OTHER", label: HR_EXIT_TYPE_LABELS.OTHER, hint: "Needs an HR admin's approval." }
];

export function HrExitRecordDialog({ open, onClose }: Readonly<{ open: boolean; onClose: () => void }>) {
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className={`${EXIT_SHEET} sm:max-w-2xl`}>{open && <RecordForm onClose={onClose} />}</DialogContent>
    </Dialog>
  );
}

type Field = "kind" | "person" | "submittedOn" | "proposedLastDay" | "lastWorkingDate" | "reason";

function RecordForm({ onClose }: Readonly<{ onClose: () => void }>) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const base = useId();
  const [step, setStep] = useState<1 | 2>(1);
  const [kind, setKind] = useState<Kind | null>(null);
  const [person, setPerson] = useState<PickedPerson | null>(null);
  const personId = person?.id ?? "";
  const [submittedOn, setSubmittedOn] = useState("");
  const [day, setDay] = useState("");
  const [rehire, setRehire] = useState<RehireChoice>("unset");
  const [reason, setReason] = useState("");
  const [problem, setProblem] = useState<{ field: Field; message: string } | null>(null);
  const [serverProblem, setServerProblem] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const inFlight = useRef(false);

  const resignation = kind === "RESIGNATION";
  const fail = (field: Field, message: string) => {
    setProblem({ field, message });
    document.getElementById(`${base}-${field}`)?.focus();
  };
  const err = (field: Field) => (problem?.field === field ? problem.message : null);

  const next = () => {
    if (!kind) return fail("kind", "Choose the kind of exit.");
    setProblem(null);
    setStep(2);
  };

  const submit = async () => {
    if (inFlight.current || !kind) return;
    setServerProblem(null);
    if (!personId) return fail("person", "Choose the person who is leaving.");
    const parsed = resignation
      ? hrExitRecordSchema.safeParse({ submittedOn, proposedLastDay: day, reason })
      : hrExitInitiateRequestSchema.safeParse({ type: kind, lastWorkingDate: day, rehireEligible: rehireValue(rehire), reason });
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      const head = String(issue.path[0] ?? "");
      const map: Record<string, Field> = { submittedOn: "submittedOn", proposedLastDay: "proposedLastDay", lastWorkingDate: "lastWorkingDate", reason: "reason" };
      return fail(map[head] ?? "reason", issue.message);
    }
    setProblem(null);
    inFlight.current = true;
    setSending(true);
    try {
      if (resignation) {
        const exit = await hrExitsApi.record(personId, parsed.data as Parameters<typeof hrExitsApi.record>[1]);
        toast.success("Resignation recorded.");
        await qc.invalidateQueries({ queryKey: ["hr", "exits"] });
        onClose();
        await navigate(exitPath(exit.id));
      } else {
        await hrExitsApi.requestInitiate(personId, parsed.data as Parameters<typeof hrExitsApi.requestInitiate>[1]);
        toast.success(HR_EXIT_NEEDS_APPROVAL);
        await Promise.all([qc.invalidateQueries({ queryKey: ["hr", "exits"] }), qc.invalidateQueries({ queryKey: ["hr", "approvals"] })]);
        onClose();
      }
    } catch (e) {
      setServerProblem(offboardingServerMessage(e));
    } finally {
      inFlight.current = false;
      setSending(false);
    }
  };

  const kindLabel = kind ? HR_EXIT_TYPE_LABELS[kind] : "";
  const stepText = step === 1 ? "Step 1 of 2. What kind of exit is it?" : `Step 2 of 2. ${kindLabel}`;
  const dayField: Field = resignation ? "proposedLastDay" : "lastWorkingDate";
  const reasonMax = resignation ? HR_EXIT_REASON_MAX : HR_EXIT_REQUEST_REASON_MAX;
  const reasonLabel = resignation ? "Reason" : "Reason (for the approver)";
  return (
    <>
      <DialogHeader className="border-b border-border pb-3">
        <DialogTitle>Record an exit</DialogTitle>
        <DialogDescription className="break-words">{stepText}</DialogDescription>
      </DialogHeader>
      <form
        className="grid min-w-0 gap-4"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          if (step === 1) next();
          else runInBackground(submit());
        }}
      >
        {step === 1 && <RadioField legend={<>Kind of exit<RequiredMark /></>} name={`${base}-kind`} value={kind} options={KINDS} onChange={setKind} error={err("kind")} errorId={`${base}-kind-err`} />}
        {step === 2 && (
          <>
            <FormSection title="Person">
              <div className={FORM_FIELD_FULL}>
                <PersonPicker label="Person" required formatError={offboardingServerMessage} value={person} onChange={setPerson} inputId={`${base}-person`} errorId={`${base}-person-err`} error={err("person")} />
                <FieldError id={`${base}-person-err`} message={err("person")} />
              </div>
            </FormSection>
            <FormSection title="Dates">
            {resignation && (
              <div className="grid min-w-0 gap-1.5">
                <Label htmlFor={`${base}-submittedOn`}>Day they handed in notice<RequiredMark /></Label>
                <DatePicker id={`${base}-submittedOn`} value={submittedOn} onChange={setSubmittedOn} className="min-h-[44px] w-full" />
                <p className="text-xs text-muted-foreground">Up to 30 days ago.</p>
                <FieldError id={`${base}-submittedOn-err`} message={err("submittedOn")} />
              </div>
            )}
            <div className="grid min-w-0 gap-1.5">
              <Label htmlFor={`${base}-${dayField}`}>{resignation ? "Proposed last working day" : "Last working day"}<RequiredMark /></Label>
              <DatePicker id={`${base}-${dayField}`} value={day} onChange={setDay} className="min-h-[44px] w-full" />
              <p className="text-xs text-muted-foreground">From today to a year ahead.</p>
              <FieldError id={`${base}-day-err`} message={err("proposedLastDay") ?? err("lastWorkingDate")} />
            </div>
            </FormSection>
            <FormSection title="Details">
            {!resignation && <div className={FORM_FIELD_FULL}><RadioField legend="Can they be hired again?" name={`${base}-rehire`} value={rehire} options={REHIRE_OPTIONS} onChange={setRehire} columns /></div>}
            <div className={`grid min-w-0 gap-1.5 ${FORM_FIELD_FULL}`}>
              <Label htmlFor={`${base}-reason`}>{reasonLabel}{!resignation && <RequiredMark />}</Label>
              <Textarea id={`${base}-reason`} aria-required={resignation ? undefined : "true"} rows={3} maxLength={reasonMax} aria-invalid={Boolean(err("reason"))} aria-describedby={err("reason") ? `${base}-reason-err` : undefined} value={reason} onChange={(e) => setReason(e.target.value)} />
              <FieldError id={`${base}-reason-err`} message={err("reason")} />
            </div>
            </FormSection>
          </>
        )}
        {serverProblem && (
          <p role="alert" className="text-sm text-destructive">
            {serverProblem}
          </p>
        )}
        <DialogFooter className="gap-2">
          {step === 2 ? (
            <Button type="button" variant="outline" className="min-h-[44px]" disabled={sending} onClick={() => setStep(1)}>
              Back
            </Button>
          ) : (
            <Button type="button" variant="outline" className="min-h-[44px]" onClick={onClose}>
              Cancel
            </Button>
          )}
          <Button type="submit" className="min-h-[44px]" disabled={sending}>
            {stepLabel(step, resignation, sending)}
          </Button>
        </DialogFooter>
      </form>
    </>
  );
}

function stepLabel(step: 1 | 2, resignation: boolean, sending: boolean): string {
  if (step === 1) return "Next";
  if (sending) return "Sending...";
  return resignation ? "Record resignation" : "Send for approval";
}
