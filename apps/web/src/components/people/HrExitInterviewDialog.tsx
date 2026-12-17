/**
 * The exit interview (hr:manage): the five fixed questions, recorded by HR. Every choice must be answered; the two text
 * answers are optional. `HrExitInterviewAnswersView` is the read-only display for hr:view. Never in a list or a log.
 */
import { useQueryClient } from "@tanstack/react-query";
import { useId, useRef, useState } from "react";
import {
  HR_EXIT_INTERVIEW_QUESTIONS,
  HR_EXIT_INTERVIEW_REASONS,
  HR_EXIT_INTERVIEW_REASON_LABELS,
  HR_EXIT_TEXT_MAX,
  HR_EXIT_WOULD_RETURN_LABELS,
  hrExitInterviewSchema,
  hrExitWouldReturnAnswers,
  type HrExitInterviewAnswers,
  type HrExitInterviewReason,
  type HrExitView
} from "@timesheet/shared";
import { offboardingServerMessage } from "../../lib/hr-offboarding";
import { runInBackground } from "../../lib/run-in-background";
import { hrExitsApi } from "../../services/hr-api";
import { Button } from "../ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "../ui/dialog";
import { Label } from "../ui/label";
import { Textarea } from "../ui/textarea";
import { toast } from "../ui/toaster";
import { EXIT_SHEET, FieldError, RadioField, type RadioChoice } from "./hr-exit-form";

const REASONS: readonly RadioChoice<HrExitInterviewReason>[] = HR_EXIT_INTERVIEW_REASONS.map((r) => ({ value: r, label: HR_EXIT_INTERVIEW_REASON_LABELS[r] }));
const RATINGS: readonly RadioChoice<"1" | "2" | "3" | "4" | "5">[] = [
  { value: "1", label: "1 - Not at all" },
  { value: "2", label: "2" },
  { value: "3", label: "3" },
  { value: "4", label: "4" },
  { value: "5", label: "5 - Very well" }
];
const RETURNS: readonly RadioChoice<"YES" | "MAYBE" | "NO">[] = hrExitWouldReturnAnswers.map((a) => ({ value: a, label: HR_EXIT_WOULD_RETURN_LABELS[a] }));
const question = (key: keyof HrExitInterviewAnswers) => HR_EXIT_INTERVIEW_QUESTIONS.find((q) => q.key === key)?.label ?? "";

export function HrExitInterviewDialog({ open, exit, onClose }: Readonly<{ open: boolean; exit: HrExitView; onClose: () => void }>) {
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className={EXIT_SHEET}>{open && <InterviewForm exit={exit} onClose={onClose} />}</DialogContent>
    </Dialog>
  );
}

function InterviewForm({ exit, onClose }: Readonly<{ exit: HrExitView; onClose: () => void }>) {
  const qc = useQueryClient();
  const base = useId();
  const held = exit.interview;
  const [mainReason, setMainReason] = useState<HrExitInterviewReason | null>(held?.mainReason ?? null);
  const [wentWell, setWentWell] = useState(held?.wentWell ?? "");
  const [improve, setImprove] = useState(held?.improve ?? "");
  const [support, setSupport] = useState<"1" | "2" | "3" | "4" | "5" | null>(held ? (String(held.managerSupport) as "1") : null);
  const [wouldReturn, setWouldReturn] = useState<"YES" | "MAYBE" | "NO" | null>(held?.wouldReturn ?? null);
  const [problem, setProblem] = useState<{ field: string; message: string } | null>(null);
  const [serverProblem, setServerProblem] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const inFlight = useRef(false);
  const err = (f: string) => (problem?.field === f ? problem.message : null);

  const submit = async () => {
    if (inFlight.current) return;
    setServerProblem(null);
    const parsed = hrExitInterviewSchema.safeParse({ mainReason, wentWell, improve, managerSupport: support === null ? undefined : Number(support), wouldReturn });
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      setProblem({ field: String(issue.path[0] ?? "mainReason"), message: issue.message });
      return;
    }
    setProblem(null);
    inFlight.current = true;
    setSending(true);
    try {
      await hrExitsApi.saveInterview(exit.id, parsed.data);
      toast.success("Exit interview saved.");
      await qc.invalidateQueries({ queryKey: ["hr", "exits"] });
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
      <DialogHeader className="border-b border-border pb-3">
        <DialogTitle>{held ? "Edit exit interview" : "Record exit interview"}</DialogTitle>
        <DialogDescription className="break-words">{`Five questions, asked of ${exit.subject.name} in conversation. Only HR sees the answers. Don't type health details.`}</DialogDescription>
      </DialogHeader>
      <form
        className="grid max-h-[70dvh] min-w-0 gap-4 overflow-y-auto pr-1 max-md:max-h-none"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          runInBackground(submit());
        }}
      >
        <RadioField legend={`1. ${question("mainReason")} *`} name={`${base}-reason`} value={mainReason} options={REASONS} onChange={setMainReason} error={err("mainReason")} errorId={`${base}-reason-err`} />
        <div className="grid min-w-0 gap-1.5">
          <Label htmlFor={`${base}-well`}>{`2. ${question("wentWell")}`}</Label>
          <Textarea id={`${base}-well`} rows={3} maxLength={HR_EXIT_TEXT_MAX} aria-invalid={Boolean(err("wentWell"))} aria-describedby={err("wentWell") ? `${base}-well-err` : undefined} value={wentWell} onChange={(e) => setWentWell(e.target.value)} />
          <FieldError id={`${base}-well-err`} message={err("wentWell")} />
        </div>
        <div className="grid min-w-0 gap-1.5">
          <Label htmlFor={`${base}-improve`}>{`3. ${question("improve")}`}</Label>
          <Textarea id={`${base}-improve`} rows={3} maxLength={HR_EXIT_TEXT_MAX} aria-invalid={Boolean(err("improve"))} aria-describedby={err("improve") ? `${base}-improve-err` : undefined} value={improve} onChange={(e) => setImprove(e.target.value)} />
          <FieldError id={`${base}-improve-err`} message={err("improve")} />
        </div>
        <RadioField legend={`4. ${question("managerSupport")} *`} name={`${base}-support`} value={support} options={RATINGS} onChange={setSupport} error={err("managerSupport")} errorId={`${base}-support-err`} />
        <RadioField legend={`5. ${question("wouldReturn")} *`} name={`${base}-return`} value={wouldReturn} options={RETURNS} onChange={setWouldReturn} error={err("wouldReturn")} errorId={`${base}-return-err`} columns />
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
            {sending ? "Saving..." : "Save interview"}
          </Button>
        </DialogFooter>
      </form>
    </>
  );
}

/** Read-only answers, as a definition list. */
export function HrExitInterviewAnswersView({ answers }: Readonly<{ answers: HrExitInterviewAnswers }>) {
  const rows: { label: string; value: string }[] = [
    { label: question("mainReason"), value: HR_EXIT_INTERVIEW_REASON_LABELS[answers.mainReason] },
    { label: question("wentWell"), value: answers.wentWell ?? "No answer" },
    { label: question("improve"), value: answers.improve ?? "No answer" },
    { label: question("managerSupport"), value: `${answers.managerSupport} out of 5` },
    { label: question("wouldReturn"), value: HR_EXIT_WOULD_RETURN_LABELS[answers.wouldReturn] }
  ];
  return (
    <dl className="grid min-w-0 gap-3">
      {rows.map((r) => (
        <div key={r.label} className="grid min-w-0 gap-0.5">
          <dt className="text-xs text-muted-foreground">{r.label}</dt>
          <dd className="min-w-0 whitespace-pre-wrap break-words text-sm">{r.value}</dd>
        </div>
      ))}
    </dl>
  );
}
