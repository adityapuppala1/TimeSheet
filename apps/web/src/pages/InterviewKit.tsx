/**
 * WHAT: /app/my-interviews/:id. One interviewer's kit and scorecard. A rating is never filled in by the app: AI only
 * suggests questions and tidies the writer's own notes, shown beside the form and marked as a draft.
 */
import { useMutation, useQuery, useQueryClient, type UseMutationResult } from "@tanstack/react-query";
import { ClipboardCheck, EyeOff, FileText, Sparkles } from "lucide-react";
import { useId, useMemo, useRef, useState, type ReactNode } from "react";
import { useParams } from "react-router";
import {
  HR_INTERVIEW_MODE_LABELS,
  HR_INTERVIEW_NOTES_MAX,
  HR_RATING_LABELS,
  HR_RECOMMENDATION_LABELS,
  hrRatings,
  hrRecommendations,
  hrTidyNotesSchema,
  type HrInterviewPack,
  type HrRating
} from "@timesheet/shared";
import { HrCard } from "../components/hiring/HrCandidateCards";
import { HrProblem } from "../components/hiring/HrConflict";
import { HrScorecardRead } from "../components/hiring/HrScorecardRead";
import { HrConfirmDialog, HrField, HrLoadError, HR_CARD_CLASS } from "../components/people/hr-org-ui";
import { HrPageHeader } from "../components/people/ui";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { Checkbox } from "../components/ui/checkbox";
import { Enter } from "../components/ui/enter";
import { Label } from "../components/ui/label";
import { Skeleton } from "../components/ui/skeleton";
import { Textarea } from "../components/ui/textarea";
import { toast } from "../components/ui/toaster";
import { useUnsavedGuard } from "../hooks/use-unsaved-guard";
import { DocumentViewer, type ViewableDocument } from "../components/ui/document-viewer";
import { dayText, instantDay, parseScoreDraft, parseScoreSubmit, scoreDraft, whenText, type ScoreDraft } from "../lib/hr-interviews";
import { serverMessage } from "../lib/payroll";
import { refreshRecruiting } from "../services/hr-hiring-api";
import { HR_INTERVIEWS_KEY, hrOffersApi } from "../services/hr-offers-api";
import { ActionBar } from "../components/phone/hire/HireActs";

const AI_CARD = "grid min-w-0 gap-3 rounded-xl border border-primary/30 bg-primary/5 p-3 sm:p-4";

function AiTitle({ children }: Readonly<{ children: string }>) {
  return (
    <h2 className="flex flex-wrap items-center gap-2 text-sm font-semibold">
      <Sparkles className="h-4 w-4 text-primary" aria-hidden="true" />
      {children}
      <Badge variant="info">AI draft</Badge>
    </h2>
  );
}

export function InterviewKitPage() {
  const { id = "" } = useParams();
  const pack = useQuery({ queryKey: [...HR_INTERVIEWS_KEY, "pack", id], queryFn: () => hrOffersApi.pack(id), retry: false, refetchOnWindowFocus: false });
  const p = pack.data;
  return (
    <div className="grid min-w-0 gap-5">
      {!p && <HrPageHeader title="Interview scorecard" icon={ClipboardCheck} />}
      {pack.isLoading && <Skeleton className="h-96 w-full" />}
      {pack.isError && <HrLoadError error={pack.error} fallback="The interview could not be loaded." onRetry={() => pack.refetch()} />}
      {p && <Kit key={`${p.interview.id}-${p.mine.submittedAt ?? ""}-${p.mine.reopenedReason ?? ""}`} p={p} />}
    </div>
  );
}

function Kit({ p }: Readonly<{ p: HrInterviewPack }>) {
  const [viewing, setViewing] = useState<ViewableDocument | null>(null);
  const i = p.interview;
  const description = `${p.candidate.name} · ${i.round.name} · ${dayText(i.startsAt, i.timeZone)}`;
  const actions = p.resume ? (
    <Button variant="outline" className="min-h-[44px]" onClick={() => setViewing({ name: p.resume?.fileName ?? "resume", load: () => hrOffersApi.resume(p.interview.id) })}>
      <FileText className="mr-1.5 h-4 w-4" aria-hidden="true" />
      View résumé
    </Button>
  ) : undefined;
  return (
    <>
      <Enter>
        <HrPageHeader title="Interview scorecard" icon={ClipboardCheck} description={description} crumbLabel={i.round.name} actions={actions} />
      </Enter>
      {p.resume && <p className="text-xs text-muted-foreground">The résumé file itself may contain contact details.</p>}
      <DocumentViewer document={viewing} onClose={() => setViewing(null)} />
      <Enter delay={0.05}>
        <About p={p} />
      </Enter>
      <Enter delay={0.1} className="grid min-w-0 items-start gap-4 lg:grid-cols-[minmax(0,1fr)_22rem]">
        {p.mine.submittedAt && !p.mine.reopenedReason ? (
          <>
            <Submitted p={p} />
            <Side p={p} />
          </>
        ) : (
          <Scorecard p={p} />
        )}
      </Enter>
    </>
  );
}

function About({ p }: Readonly<{ p: HrInterviewPack }>) {
  const i = p.interview;
  const years = p.candidate.experienceYears;
  const person = [p.candidate.headline, years === null ? "" : `${years} years of experience`].filter(Boolean).join(" · ");
  return (
    <section aria-label="About this interview" className={HR_CARD_CLASS}>
      <p className="break-words text-sm font-medium">{`${i.job.code} · ${i.job.title}`}</p>
      <p className="break-words text-sm">{`${whenText(i.startsAt, i.timeZone)} · ${HR_INTERVIEW_MODE_LABELS[i.mode]}`}</p>
      {person && <p className="break-words text-sm text-muted-foreground">{person}</p>}
      {i.place && <p className="break-words text-sm">{i.place}</p>}
      {i.link && <a href={i.link} target="_blank" rel="noreferrer" className="focus-ring inline-flex min-h-[44px] items-center justify-self-start break-all rounded-sm text-sm text-primary underline">Join the call</a>}
      {i.note && <p className="whitespace-pre-wrap break-words text-sm">{i.note}</p>}
      {p.guidance && (
        <div className="min-w-0">
          <h2 className="text-xs text-muted-foreground">Guidance for this round</h2>
          <p className="whitespace-pre-wrap break-words text-sm">{p.guidance}</p>
        </div>
      )}
    </section>
  );
}

function Submitted({ p }: Readonly<{ p: HrInterviewPack }>) {
  return (
    <section aria-label="Your feedback" className={HR_CARD_CLASS}>
      <h2 className="text-sm font-semibold">{`Your feedback, submitted on ${instantDay(p.mine.submittedAt!)}`}</h2>
      <p className="text-xs text-muted-foreground">It is locked. HR can reopen it if something needs correcting.</p>
      <ul className="grid min-w-0 gap-2">
        {p.mine.skills.map((s) => (
          <li key={s.skill} className="min-w-0">
            <p className="break-words text-sm font-medium">{s.skill}</p>
            <p className="text-xs text-muted-foreground">{s.rating === null ? "Not covered" : `${s.rating} of 5. ${HR_RATING_LABELS[s.rating]}`}</p>
            {s.evidence && <p className="whitespace-pre-wrap break-words text-sm">{s.evidence}</p>}
          </li>
        ))}
      </ul>
      {p.mine.strengths && <p className="whitespace-pre-wrap break-words text-sm"><b>Strengths:</b> {p.mine.strengths}</p>}
      {p.mine.concerns && <p className="whitespace-pre-wrap break-words text-sm"><b>Concerns:</b> {p.mine.concerns}</p>}
      {p.mine.recommendation && <p className="text-sm"><b>Recommendation:</b> {HR_RECOMMENDATION_LABELS[p.mine.recommendation]}</p>}
    </section>
  );
}

function RatingRow({ skill, value, onChange, disabled, error }: Readonly<{ skill: string; value: HrRating | null; onChange: (next: HrRating) => void; disabled: boolean; error?: string }>) {
  return (
    <div className="grid gap-1">
      <div role="group" aria-label={`Rating for ${skill}`} className="flex flex-wrap gap-1.5">
        {hrRatings.map((r) => (
          <Button key={r} type="button" variant={value === r ? "default" : "outline"} className="h-11 w-11 p-0" disabled={disabled} aria-pressed={value === r} aria-invalid={error ? true : undefined} aria-label={`${r} of 5, ${HR_RATING_LABELS[r]}`} title={HR_RATING_LABELS[r]} onClick={() => onChange(r)}>
            {r}
          </Button>
        ))}
      </div>
      {value !== null && <p className="text-xs text-muted-foreground">{HR_RATING_LABELS[value]}</p>}
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    </div>
  );
}

function Scorecard({ p }: Readonly<{ p: HrInterviewPack }>) {
  const qc = useQueryClient();
  const id = useId();
  const box = useRef<HTMLFormElement>(null);
  const skills = p.interview.skills;
  const start = useMemo(() => scoreDraft(skills, p.mine), [skills, p.mine]);
  const [d, setD] = useState<ScoreDraft>(start);
  const [baseline, setBaseline] = useState(() => JSON.stringify(start));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [problem, setProblem] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const dirty = JSON.stringify(d) !== baseline;
  const dirtyRef = useRef(false);
  dirtyRef.current = dirty;
  const blocker = useUnsavedGuard(dirtyRef, dirty);
  const set = (patch: Partial<ScoreDraft>) => setD((now) => ({ ...now, ...patch }));
  const setSkill = (index: number, patch: Partial<ScoreDraft["skills"][number]>) => setD((now) => ({ ...now, skills: now.skills.map((s, i) => (i === index ? { ...s, ...patch } : s)) }));
  const focusProblem = () => setTimeout(() => box.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus(), 0);

  const save = useMutation({
    mutationFn: () => hrOffersApi.saveScorecard(p.interview.id, parseScoreDraft(d).input!),
    onSuccess: () => {
      setBaseline(JSON.stringify(d));
      toast.success("Draft saved. Only you can see it.");
    },
    onError: (err: unknown) => setProblem(serverMessage(err, "Could not save your draft. Try again."))
  });
  const send = useMutation({
    mutationFn: () => hrOffersApi.submitScorecard(p.interview.id, parseScoreSubmit(d).input!),
    onSuccess: () => {
      dirtyRef.current = false;
      setBaseline(JSON.stringify(d));
      toast.success("Feedback submitted");
      refreshRecruiting(qc);
    },
    onError: (err: unknown) => setProblem(serverMessage(err, "Could not submit. Try again."))
  });
  const saveDraft = () => {
    setProblem(null);
    const parsed = parseScoreDraft(d);
    setErrors(parsed.errors);
    if (parsed.input) save.mutate();
  };
  const submit = () => {
    setProblem(null);
    const parsed = parseScoreSubmit(d);
    setErrors(parsed.errors);
    if (parsed.input) setConfirming(true);
    else focusProblem();
  };
  const busy = save.isPending || send.isPending;
  const notesField = p.can.save ? (
    <HrField label="Your rough notes" error={errors.notes} help="Only you see these. They are deleted when you submit. Save the draft to keep them.">
      {(props) => <Textarea {...props} rows={4} maxLength={HR_INTERVIEW_NOTES_MAX} value={d.notes} onChange={(e) => set({ notes: e.target.value })} />}
    </HrField>
  ) : null;
  const plainNotes = notesField && <section aria-label="Your rough notes" className={HR_CARD_CLASS}>{notesField}</section>;
  const notes = p.can.tidyNotes ? <Tidy interviewId={p.interview.id} notes={d.notes}>{notesField}</Tidy> : plainNotes;

  return (
    <>
      <form ref={box} noValidate aria-label="Scorecard" className={HR_CARD_CLASS} onSubmit={(e) => { e.preventDefault(); submit(); }}>
        {p.mine.reopenedReason && <p className="rounded-lg border border-warning/40 bg-warning/10 px-3 py-2 text-sm">{`HR reopened your feedback: ${p.mine.reopenedReason}`}</p>}
        {d.skills.map((s, i) => (
          <div key={s.skill} role="group" aria-label={s.skill} className="grid min-w-0 gap-2 border-b border-border pb-3">
            <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
              <h2 className="min-w-0 break-words text-sm font-semibold">
                {s.skill}
                {!s.notCovered && <span className="text-destructive" aria-hidden="true"> *</span>}
              </h2>
              <div className="flex min-h-[44px] items-center gap-2">
                <Checkbox id={`${id}-nc-${i}`} checked={s.notCovered} onCheckedChange={(v) => setSkill(i, v === true ? { notCovered: true, rating: null, evidence: "" } : { notCovered: false })} />
                <Label htmlFor={`${id}-nc-${i}`}>Not covered</Label>
              </div>
            </div>
            <RatingRow skill={s.skill} value={s.rating} disabled={s.notCovered} error={errors[`skills.${i}.rating`]} onChange={(rating) => setSkill(i, { rating })} />
            {!s.notCovered && (
              <HrField label="Evidence" required error={errors[`skills.${i}.evidence`]} help={s.evidence ? undefined : "What did you see or hear? One example is enough."}>
                {(props) => <Textarea {...props} rows={2} maxLength={2000} value={s.evidence} onChange={(e) => setSkill(i, { evidence: e.target.value })} />}
              </HrField>
            )}
          </div>
        ))}
        {errors.skills && <p role="alert" className="text-sm text-destructive">{errors.skills}</p>}
        <HrField label="Strengths" error={errors.strengths}>{(props) => <Textarea {...props} rows={2} maxLength={2000} value={d.strengths} onChange={(e) => set({ strengths: e.target.value })} />}</HrField>
        <HrField label="Concerns" error={errors.concerns}>{(props) => <Textarea {...props} rows={2} maxLength={2000} value={d.concerns} onChange={(e) => set({ concerns: e.target.value })} />}</HrField>
        <div className="grid gap-2">
          <h2 className="text-sm font-semibold">Your recommendation<span className="text-destructive" aria-hidden="true"> *</span></h2>
          <div role="group" aria-label="Recommendation" className="flex flex-wrap gap-1.5">
            {hrRecommendations.map((r) => (
              <Button key={r} type="button" variant={d.recommendation === r ? "default" : "outline"} className="min-h-[44px]" aria-pressed={d.recommendation === r} aria-invalid={errors.recommendation ? true : undefined} onClick={() => set({ recommendation: r })}>
                {HR_RECOMMENDATION_LABELS[r]}
              </Button>
            ))}
          </div>
          {errors.recommendation && <p role="alert" className="text-sm text-destructive">{errors.recommendation}</p>}
        </div>
        {!p.can.submit && <p className="text-xs text-muted-foreground">You can submit from the time the interview starts.</p>}
        <HrProblem text={problem} />
        <ActionBar className="flex min-w-0 flex-wrap justify-end gap-2 border-t border-border pt-3">
          {p.can.save && <Button type="button" variant="outline" className="min-h-[44px]" disabled={busy} onClick={saveDraft}>{save.isPending ? "Saving..." : "Save draft"}</Button>}
          {p.can.submit && <Button type="submit" className="min-h-[44px]" disabled={busy}>{send.isPending ? "Submitting..." : "Submit feedback"}</Button>}
        </ActionBar>
        <HrConfirmDialog
          open={confirming}
          title="Submit your feedback?"
          body="It is locked after this, and your rough notes are deleted."
          action="Submit feedback"
          onClose={() => setConfirming(false)}
          onConfirm={() => {
            setConfirming(false);
            send.mutate();
          }}
        />
        <HrConfirmDialog open={blocker.state === "blocked"} title="Leave without saving?" body="What you changed here will be lost." action="Leave" onClose={() => blocker.reset?.()} onConfirm={() => blocker.proceed?.()} />
      </form>
      <Side p={p} notes={notes} />
    </>
  );
}

/** Turns the rough notes into sentences, shown beside them. It is put in by hand and never sets a rating. */
function Tidy({ interviewId, notes, children }: Readonly<{ interviewId: string; notes: string; children: ReactNode }>) {
  const [problem, setProblem] = useState<string | null>(null);
  const tidy: UseMutationResult<{ text: string }, unknown, string> = useMutation({
    mutationFn: (text: string) => hrOffersApi.tidyNotes(interviewId, text),
    onMutate: () => setProblem(null),
    onError: (err: unknown) => setProblem(serverMessage(err, "Could not tidy your notes. Try again."))
  });
  const run = () => {
    const parsed = hrTidyNotesSchema.safeParse({ notes });
    if (!parsed.success) {
      setProblem("Write your notes first.");
      return;
    }
    tidy.mutate(parsed.data.notes);
  };
  return (
    <section aria-label="Tidy my notes" className={AI_CARD}>
      <AiTitle>Tidy my notes</AiTitle>
      {children}
      <p className="text-xs text-muted-foreground">Turns notes into clear sentences using only what you wrote.</p>
      <Button type="button" variant="outline" className="min-h-[44px] justify-self-start" disabled={tidy.isPending} onClick={run}>{tidy.isPending ? "Tidying..." : "Tidy"}</Button>
      {tidy.data && (
        <HrField label="Draft" help="Copy what you want into the evidence boxes and change it as you like.">
          {(props) => <Textarea {...props} rows={5} readOnly value={tidy.data.text} />}
        </HrField>
      )}
      <HrProblem text={problem} />
    </section>
  );
}

function Side({ p, notes }: Readonly<{ p: HrInterviewPack; notes?: ReactNode }>) {
  const questions = useMutation({ mutationFn: () => hrOffersApi.questions(p.interview.id) });
  const submitted = p.interview.interviewers.filter((x) => x.feedback === "SUBMITTED").map((x) => x.person.name);
  return (
    <div className="grid min-w-0 gap-4">
      {p.can.suggestQuestions && (
        <section aria-label="Questions to ask" className={AI_CARD}>
          <AiTitle>Questions to ask</AiTitle>
          {questions.data && questions.data.items.length === 0 && <p className="text-sm">Every skill of this round has evidence.</p>}
          {questions.data && (
            <ul className="grid min-w-0 gap-2">
              {questions.data.items.map((q) => <li key={`${q.skill}-${q.question}`} className="break-words text-sm"><b>{`${q.skill}:`}</b> {q.question}</li>)}
            </ul>
          )}
          <p className="text-xs text-muted-foreground">From the job's must-have skills that have no evidence yet.</p>
          {questions.isError && <p role="alert" className="text-sm text-destructive">{serverMessage(questions.error, "Could not suggest questions. Try again.")}</p>}
          <Button type="button" variant="outline" className="min-h-[44px] justify-self-start" disabled={questions.isPending} onClick={() => questions.mutate()}>
            {questions.isPending && "Thinking..."}
            {!questions.isPending && (questions.data ? "Try again" : "Suggest questions")}
          </Button>
        </section>
      )}
      {notes}
      {p.others === null && (
        <p className="flex items-start gap-2 rounded-xl border border-border bg-muted/30 p-3 text-sm">
          <EyeOff className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <span className="min-w-0 break-words">{submitted.length > 0 ? `${submitted.join(", ")} submitted feedback. You can read it after you submit yours.` : "Feedback from others is hidden until you submit yours."}</span>
        </p>
      )}
      {p.others !== null && p.others.length > 0 && (
        <HrCard title="Other feedback from this interview">
          {p.others.map((card) => <HrScorecardRead key={card.interviewer?.id ?? card.submittedAt} card={card} />)}
        </HrCard>
      )}
    </div>
  );
}
