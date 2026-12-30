/** Each person of one course: how far, their quizzes, the answers of one attempt (recorded), one more attempt, and who waits for HR. */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Link } from "react-router";
import { hrLearningMoreAttemptsSchema, type HrLearningAttemptResult, type HrLearningCourseResults } from "@timesheet/shared";
import { HR_LEARNING_KEY, hrLearningApi } from "../../services/hr-learning-api";
import { HrProblem } from "../hiring/HrConflict";
import { Load } from "../joining/joining-ui";
import { useHrWrite } from "../joining/use-hr-write";
import { HrConfirmDialog, HrField, HrSheetForm, HR_CARD_CLASS } from "../people/hr-org-ui";
import { HrEmptyState, HrSheet } from "../people/ui";
import { PersonLine } from "../support/support-ui";
import { TrainingStateBadge } from "../training/TrainingParts";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Textarea } from "../ui/textarea";
import { toast } from "../ui/toaster";
import { download, ShareBar } from "./LearnParts";
import { Review } from "./QuizView";

type Person = HrLearningCourseResults["people"][number];
type Quiz = Person["quizzes"][number];
type Ask = { what: "attempt"; person: string; quiz: Quiz } | { what: "more"; person: Person; quiz: Quiz } | { what: "certificate"; id: string };
const OPEN_STATES = new Set(["TO_DO", "OVERDUE", "CHECK", "EXPIRING"]);

export function ResultsTab({ courseId }: Readonly<{ courseId: string }>) {
  const key = [...HR_LEARNING_KEY, "results", courseId];
  const q = useQuery({ queryKey: key, queryFn: () => hrLearningApi.results(courseId), retry: false });
  const [asked, setAsked] = useState<Ask | null>(null);
  const [shown, setShown] = useState<{ title: string; result: HrLearningAttemptResult } | null>(null);
  const read = useHrWrite<HrLearningAttemptResult>("The answers could not be opened.");
  const openAttempt = (ask: Extract<Ask, { what: "attempt" }>) => {
    setAsked(null);
    read.run(() => hrLearningApi.openAttempt(ask.quiz.latestAttemptId!), (result) => setShown({ title: `${ask.person}: ${ask.quiz.title}`, result }));
  };
  return (
    <div className="grid min-w-0 gap-3">
      <HrProblem text={read.problem} />
      <Load q={q} fallback="The results could not be loaded.">
        {({ people }) =>
          people.length === 0 ? (
            <HrEmptyState title="Nobody has this course yet" description="Give it to people in the training register, or open it in the catalogue." />
          ) : (
            <ul className="grid min-w-0 grid-cols-1 gap-3 lg:grid-cols-2">
              {people.map((p) => (
                <li key={p.recordId} className={`${HR_CARD_CLASS} content-start`}>
                  <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
                    <PersonLine person={p.person} />
                    <TrainingStateBadge state={p.state} />
                  </div>
                  <ShareBar share={p.share} label={`Progress of ${p.person.name}`} />
                  {p.share.of > 0 && p.share.done === p.share.of && OPEN_STATES.has(p.state) && (
                    <p className="rounded-lg border border-warning/50 bg-warning/10 px-3 py-2 text-sm">
                      {"Every lesson is done, and the course is not closed. "}
                      <Link to={`/app/people/training?tab=people&course=${encodeURIComponent(courseId)}`} className="focus-ring rounded font-medium text-primary underline underline-offset-2">Confirm it in the training register</Link>
                    </p>
                  )}
                  {p.quizzes.map((z) => <QuizLine key={z.lessonId} person={p} quiz={z} busy={read.pending} onAsk={setAsked} />)}
                  {p.certificateId && <Button variant="ghost" className="min-h-[44px] justify-self-start" aria-label={`Certificate of ${p.person.name}`} onClick={() => setAsked({ what: "certificate", id: p.certificateId! })}>Certificate</Button>}
                </li>
              ))}
            </ul>
          )
        }
      </Load>
      {asked?.what === "attempt" && <HrConfirmDialog open title="Open these answers?" body="That you opened them is recorded." action="Open" onConfirm={() => openAttempt(asked)} onClose={() => setAsked(null)} />}
      {asked?.what === "certificate" && <HrConfirmDialog open title="Download this certificate?" body="That you opened it is recorded." action="Download" onConfirm={() => { const { id } = asked; setAsked(null); download(() => hrLearningApi.certificate(id)); }} onClose={() => setAsked(null)} />}
      {asked?.what === "more" && <MoreAttempt ask={asked} listKey={key} onClose={() => setAsked(null)} />}
      {shown && (
        <HrSheet open onOpenChange={(o) => !o && setShown(null)} title={shown.title} description={`Attempt ${shown.result.number}: ${shown.result.scorePercent}%, ${shown.result.passed ? "passed" : "not passed"}.`} className="sm:w-[min(42rem,100vw)]">
          {shown.result.review ? <Review review={shown.result.review} passed={shown.result.passed} own={false} /> : <p className="text-sm text-muted-foreground">No answers to show.</p>}
        </HrSheet>
      )}
    </div>
  );
}

function QuizLine({ person, quiz, busy, onAsk }: Readonly<{ person: Person; quiz: Quiz; busy: boolean; onAsk: (ask: Ask) => void }>) {
  const { name } = person.person;
  const tries = quiz.attempts === 1 ? "1 attempt" : `${quiz.attempts} attempts`;
  const best = quiz.best === null ? null : `best ${quiz.best}%`;
  const left = quiz.attemptsLeft === null ? null : `${quiz.attemptsLeft} left`;
  const stuck = quiz.attemptsLeft === 0 && !quiz.passed && OPEN_STATES.has(person.state);
  return (
    <div className="grid min-w-0 gap-1 border-t border-border pt-2">
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
        <p className="min-w-0 break-words text-sm font-medium">{quiz.title}</p>
        {quiz.attempts > 0 && <Badge variant={quiz.passed ? "success" : "muted"}>{quiz.passed ? "Passed" : "Not passed"}</Badge>}
      </div>
      <p className="text-xs text-muted-foreground">{[tries, best, left].filter(Boolean).join(" · ")}</p>
      <div className="flex flex-wrap gap-2">
        {quiz.latestAttemptId && <Button variant="outline" className="min-h-[44px]" aria-label={`Answers of ${name}, ${quiz.title}`} disabled={busy} onClick={() => onAsk({ what: "attempt", person: name, quiz })}>Latest answers</Button>}
        {stuck && <Button variant="outline" className="min-h-[44px]" aria-label={`One more attempt for ${name}, ${quiz.title}`} onClick={() => onAsk({ what: "more", person, quiz })}>Allow one more attempt</Button>}
      </div>
    </div>
  );
}

function MoreAttempt({ ask, listKey, onClose }: Readonly<{ ask: Extract<Ask, { what: "more" }>; listKey: readonly unknown[]; onClose: () => void }>) {
  const qc = useQueryClient();
  const [reason, setReason] = useState("");
  const [error, setError] = useState("");
  const write = useHrWrite<HrLearningCourseResults>("Could not allow another attempt.");
  const submit = () => {
    const parsed = hrLearningMoreAttemptsSchema.safeParse({ recordId: ask.person.recordId, lessonId: ask.quiz.lessonId, reason });
    setError(parsed.success ? "" : (parsed.error.issues[0]?.message ?? ""));
    if (!parsed.success) return write.setProblem("Check the marked fields.");
    write.run(() => hrLearningApi.moreAttempt(parsed.data), (next) => {
      qc.setQueryData(listKey, next);
      toast.success("One more attempt is allowed.");
      onClose();
    });
  };
  return (
    <HrSheetForm title="Allow one more attempt" description={`${ask.person.person.name}: ${ask.quiz.title}`} onClose={onClose} onSubmit={submit} saving={write.pending} problem={write.problem} action="Allow">
      <HrField label="Why" required error={error || undefined} help="Kept in the audit log. The person is told.">{(p) => <Textarea {...p} rows={3} maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} />}</HrField>
    </HrSheetForm>
  );
}
