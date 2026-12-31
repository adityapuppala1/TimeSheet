/**
 * The manager's review, as the mockup "Review" shows it: goals and competencies to rate, the comments, and beside them
 * the score by weight, the work in the period and peer feedback. AI may draft a comment and point at gaps; it never
 * suggests a rating.
 */
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Check, Send, Sparkles } from "lucide-react";
import { useState, type ReactNode } from "react";
import { HR_PERF_GAP_LABELS, hrPerfReviewProblems, hrPerfScore, type HrPerfCommentDraft, type HrPerfEntryView, type HrPerfGapList, type HrPerfReviewContent } from "@timesheet/shared";
import { gapParts, problemMap, ratedGoals, reviewForm } from "../../lib/hr-perf";
import { longDay } from "../../lib/hr-requisitions";
import { todayKey } from "../attendance/attendance-ui";
import { serverMessage } from "../../lib/payroll";
import { runInBackground } from "../../lib/run-in-background";
import { useAutosave } from "../../lib/use-perf";
import { hrPerfApi, hrPerfEntryKey, refreshPerf } from "../../services/hr-perf-api";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { Label } from "../ui/label";
import { Textarea } from "../ui/textarea";
import { toast } from "../ui/toaster";
import { HrConfirmDialog, HrField } from "../people/hr-org-ui";
import { AiDraftCard, PerfCard, PerfProblem, RatingButtons, SaveProblem, SaveStatus, useAction } from "./HrPerfParts";
import { PeerCard, ReviewRead, ScoreCard, WorkFactsCard } from "./HrReviewParts";

interface Props {
  entry: HrPerfEntryView;
  onEntry: (next: HrPerfEntryView) => void;
  reload: () => unknown;
  header: (actions: ReactNode) => ReactNode;
}

const TWO_COLUMNS = "grid min-w-0 grid-cols-1 items-start gap-4 lg:grid-cols-[minmax(0,1fr)_20rem]";

export function HrManagerReview(props: Readonly<Props>) {
  if (props.entry.can.editReview) return <ReviewForm {...props} />;
  return <ReviewShown {...props} />;
}

function waitingFor(entry: HrPerfEntryView): string {
  if (entry.as === "SELF") return "You will see your manager's review when the result is published.";
  const opens = entry.cycle.phases.REVIEW.startsOn;
  if (opens > todayKey()) return `The manager review opens on ${longDay(opens)}.`;
  if (entry.cycle.phases.GOALS && !entry.goalsLeftOut && entry.sheet?.status !== "APPROVED") return "The review starts once the goals are approved.";
  return "There is no review to show yet.";
}

function ReviewShown({ entry, onEntry, reload, header }: Readonly<Props>) {
  // Version 0 is a review nobody has written yet: say what it waits for instead of showing empty cards.
  const review = entry.review && (entry.review.status === "SUBMITTED" || entry.review.version > 0) ? entry.review : null;
  return (
    <div className="grid min-w-0 gap-4">
      {header(null)}
      <div className={TWO_COLUMNS}>
        <div className="grid min-w-0 gap-4">
          {review ? <ReviewRead entry={entry} review={review} /> : <p className="rounded-xl border border-border bg-card p-4 text-sm text-muted-foreground">{waitingFor(entry)}</p>}
        </div>
        <div className="grid min-w-0 gap-4">
          {review?.score && <ScoreCard score={review.score} levels={entry.scale.levels.length} note="Out of {levels}, by weight." />}
          <WorkFactsCard entry={entry} />
          <PeerCard entry={entry} onEntry={onEntry} reload={reload} />
        </div>
      </div>
    </div>
  );
}

function ReviewForm({ entry, onEntry, reload, header }: Readonly<Props>) {
  const qc = useQueryClient();
  const draft = useAutosave<HrPerfReviewContent>({
    initial: reviewForm(entry),
    version: entry.review?.version ?? 0,
    save: (content, version) => hrPerfApi.saveReview(entry.id, version, content),
    onSaved: (content, result) =>
      qc.setQueryData<HrPerfEntryView>(hrPerfEntryKey(entry.id), (now) => now && { ...now, review: { status: "DRAFT", submittedAt: null, by: now.review?.by ?? null, returnedNote: now.review?.returnedNote ?? "", score: null, version: result.version, content } })
  });
  // Once a submit was refused, the messages follow what is typed, so a filled field loses its message.
  const [tried, setTried] = useState(false);
  const action = useAction();
  const [asking, setAsking] = useState(false);
  const d = draft.value;
  const goals = ratedGoals(entry);
  const problems = tried ? problemMap(hrPerfReviewProblems(d, { goals, competencies: entry.competencies })) : {};
  const found = { ...problems, ...action.fields };
  const self = entry.self?.status === "SUBMITTED" ? entry.self.content : null;
  const goalAt = (id: string) => d.goals.find((g) => g.goalId === id)!;
  const setGoal = (id: string, patch: { rating?: number; comment?: string }) => draft.change((now) => ({ ...now, goals: now.goals.map((g) => (g.goalId === id ? { ...g, ...patch } : g)) }));
  const set = (patch: Partial<HrPerfReviewContent>) => draft.change((now) => ({ ...now, ...patch }));
  const score = hrPerfScore({
    goalsWeight: entry.cycle.goalsWeight,
    competenciesWeight: entry.cycle.competenciesWeight,
    goals: goals.map((g) => ({ weight: g.weight, rating: goalAt(g.id).rating })),
    competencies: d.competencies.map((c) => ({ rating: c.rating }))
  });
  const submit = () => {
    const missing = problemMap(hrPerfReviewProblems(d, { goals, competencies: entry.competencies }));
    setTried(true);
    if (Object.keys(missing).length === 0) setAsking(true);
  };
  const send = () => {
    setAsking(false);
    action.run(
      async () => hrPerfApi.act(entry.id, "review/submit", { version: await draft.flush() }),
      (next) => {
        toast.success("Review submitted");
        onEntry(next);
        refreshPerf(qc);
      }
    );
  };
  const actions = (
    <div className="flex flex-wrap items-center gap-2">
      <SaveStatus state={draft.state} />
      <Button type="button" variant="outline" className="min-h-[44px]" onClick={() => runInBackground(draft.flush().catch(() => undefined))}>Save draft</Button>
      <Button type="button" className="min-h-[44px]" disabled={action.busy} onClick={submit}>
        <Send className="mr-1.5 h-4 w-4" aria-hidden="true" />
        Submit review
      </Button>
    </div>
  );
  return (
    <div className="grid min-w-0 gap-4">
      {header(actions)}
      <HrConfirmDialog open={asking} title="Submit this review?" body="Your answers are locked once it is sent." action="Submit" onConfirm={send} onClose={() => setAsking(false)} />
      {entry.review?.returnedNote && <p className="rounded-lg border border-warning/40 bg-warning/10 px-3 py-2 text-sm">{`HR sent this back: ${entry.review.returnedNote}`}</p>}
      <SaveProblem state={draft.state} problem={draft.problem} onReload={reload} onTryAgain={draft.flush} />
      <PerfProblem problem={action.problem} stale={action.stale} onReload={reload} />
      {Object.keys(found).length > 0 && <p role="alert" className="text-sm text-destructive">{`${Object.keys(found).length} things to fill in before you submit. They are marked below.`}</p>}
      <div className={TWO_COLUMNS}>
        <div className="grid min-w-0 gap-4">
          {goals.length > 0 && (
            <PerfCard title="Goals" aside={<Badge variant="muted">{`${entry.cycle.goalsWeight}% of score`}</Badge>}>
              <ul className="grid min-w-0 divide-y divide-border">
                {goals.map((g) => {
                  const theirs = self?.goals.find((x) => x.goalId === g.id);
                  return (
                    <li key={g.id} id={`perf-goal-${g.id}`} tabIndex={-1} className="focus-ring grid min-w-0 gap-2 rounded-sm py-3 first:pt-0 last:pb-0">
                      <div className="flex min-w-0 flex-wrap items-start justify-between gap-3">
                        <div className="min-w-0 flex-1 basis-48">
                          <p className="break-words text-sm font-semibold">{g.title}</p>
                          {theirs?.comment && <p className="whitespace-pre-wrap break-words text-xs text-muted-foreground">{theirs.comment}</p>}
                          <p className="text-xs">{theirs?.rating ? `Weight ${g.weight}% · Self rating ${theirs.rating}` : `Weight ${g.weight}%`}</p>
                        </div>
                        <RatingButtons scale={entry.scale} label={`Rating of ${g.title}`} value={goalAt(g.id).rating} error={found[`goals.${g.id}.rating`]} onChange={(rating) => setGoal(g.id, { rating })} />
                      </div>
                      <HrField label={`Reason for your rating of ${g.title}`} required error={found[`goals.${g.id}.comment`]}>{(p) => <Textarea {...p} rows={2} maxLength={2000} value={goalAt(g.id).comment} onChange={(e) => setGoal(g.id, { comment: e.target.value })} />}</HrField>
                    </li>
                  );
                })}
              </ul>
            </PerfCard>
          )}
          {entry.competencies.length > 0 && (
            <PerfCard title="Competencies" index={1} aside={<Badge variant="muted">{`${entry.cycle.competenciesWeight}% of score`}</Badge>}>
              <ul className="grid min-w-0 divide-y divide-border">
                {entry.competencies.map((c) => (
                  <li key={c.id} className="flex min-w-0 flex-wrap items-center justify-between gap-2 py-3 first:pt-0 last:pb-0">
                    <p className="min-w-0 flex-1 basis-40 break-words text-sm font-semibold">{c.name}</p>
                    <RatingButtons scale={entry.scale} label={`Rating of ${c.name}`} value={d.competencies.find((x) => x.competencyId === c.id)?.rating ?? null} error={found[`competencies.${c.id}`]} onChange={(rating) => set({ competencies: d.competencies.map((x) => (x.competencyId === c.id ? { ...x, rating } : x)) })} />
                  </li>
                ))}
              </ul>
            </PerfCard>
          )}
          <PerfCard title="Your comments" index={2}>
            {entry.can.aiComment && <CommentDraft entry={entry} flush={draft.flush} onInsert={(text) => draft.change((now) => ({ ...now, strengths: [now.strengths, text].filter(Boolean).join("\n").slice(0, 4000) }))} />}
            {entry.can.aiGaps && <Gaps entry={entry} flush={draft.flush} />}
            <HrField label="Strengths" required error={found.strengths}>{(p) => <Textarea {...p} rows={4} maxLength={4000} value={d.strengths} onChange={(e) => set({ strengths: e.target.value })} />}</HrField>
            <HrField label="What to improve" required error={found.improvements}>{(p) => <Textarea {...p} rows={4} maxLength={4000} value={d.improvements} onChange={(e) => set({ improvements: e.target.value })} />}</HrField>
            <HrField label="Development" error={found.development}>{(p) => <Textarea {...p} rows={3} maxLength={4000} value={d.development} onChange={(e) => set({ development: e.target.value })} />}</HrField>
            <div className="grid gap-2">
              <div className="flex min-h-[44px] items-center gap-3">
                <Checkbox id="perf-promotion" checked={d.promotion.suggested} onCheckedChange={(v) => set({ promotion: { ...d.promotion, suggested: v === true } })} />
                <Label htmlFor="perf-promotion">Suggest a promotion</Label>
              </div>
              <p className="text-xs text-muted-foreground">Only you and HR see this. The person never does.</p>
              {d.promotion.suggested && <HrField label="Why">{(p) => <Textarea {...p} rows={2} maxLength={1000} value={d.promotion.note} onChange={(e) => set({ promotion: { ...d.promotion, note: e.target.value } })} />}</HrField>}
            </div>
          </PerfCard>
        </div>
        <div className="grid min-w-0 gap-4">
          <ScoreCard score={score} levels={entry.scale.levels.length} note={score.complete ? "Out of {levels}, by weight. Final after calibration." : "So far. Out of {levels}, by weight."} />
          <WorkFactsCard entry={entry} />
          <PeerCard entry={entry} onEntry={(next) => runInBackground(draft.flush().then(() => onEntry(next)))} reload={reload} />
        </div>
      </div>
    </div>
  );
}

function CommentDraft({ entry, flush, onInsert }: Readonly<{ entry: HrPerfEntryView; flush: () => Promise<unknown>; onInsert: (text: string) => void }>) {
  const [answer, setAnswer] = useState<HrPerfCommentDraft | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const ask = useMutation({
    mutationFn: async () => {
      await flush();
      return hrPerfApi.commentDraft(entry.id);
    },
    onSuccess: setAnswer,
    onError: (err: unknown) => setProblem(serverMessage(err, "Could not draft a comment. Try again."))
  });
  const run = () => {
    setProblem(null);
    ask.mutate();
  };
  const show = (goalId: string) => {
    const row = document.getElementById(`perf-goal-${goalId}`);
    row?.focus();
    row?.scrollIntoView?.({ block: "center" });
  };
  if (!answer && !problem && !ask.isPending) {
    return (
      <Button type="button" variant="outline" className="min-h-[44px] justify-self-start" onClick={run}>
        <Sparkles className="mr-1.5 h-4 w-4 text-primary" aria-hidden="true" />
        Draft a comment with AI
      </Button>
    );
  }
  const sentences = answer?.sentences ?? [];
  return (
    <AiDraftCard
      title="Comment draft"
      busy={ask.isPending}
      source="Uses goals, check-ins, the self review and closed work. Leave, health and complaints are never used."
      onAgain={run}
      actions={
        sentences.length > 0 ? (
          <Button type="button" variant="outline" className="min-h-[44px]" onClick={() => onInsert(sentences.map((s) => s.text).join(" "))}>
            <Check className="mr-1.5 h-4 w-4" aria-hidden="true" />
            Insert and edit
          </Button>
        ) : undefined
      }
    >
      {ask.isPending && <p className="text-muted-foreground">Drafting...</p>}
      {problem && <p role="alert" className="text-destructive">{problem}</p>}
      {answer && sentences.length === 0 && <p>There is not enough to draft from yet.</p>}
      {sentences.map((s, i) => (
        <p key={i} className="break-words">
          {gapParts(s.text).map((p, j) => (p.gap ? <mark key={j} className="rounded bg-warning/25 px-0.5 text-foreground">{p.text}</mark> : <span key={j}>{p.text}</span>))}{" "}
          {s.sources.map((source, j) =>
            source.goalId ? (
              <button key={j} type="button" onClick={() => show(source.goalId!)} className="focus-ring mr-1 inline-flex min-h-[44px] items-center rounded-md bg-info/10 px-2 text-xs font-semibold text-info-ink">{source.label}</button>
            ) : (
              <Badge key={j} variant="info" className="mr-1">{source.label}</Badge>
            )
          )}
        </p>
      ))}
    </AiDraftCard>
  );
}

function Gaps({ entry, flush }: Readonly<{ entry: HrPerfEntryView; flush: () => Promise<unknown> }>) {
  const [answer, setAnswer] = useState<HrPerfGapList | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const ask = useMutation({
    mutationFn: async () => {
      await flush();
      return hrPerfApi.gaps(entry.id);
    },
    onSuccess: setAnswer,
    onError: (err: unknown) => setProblem(serverMessage(err, "Could not check the comments. Try again."))
  });
  const name = (id: string) => entry.sheet?.goals.find((g) => g.id === id)?.title ?? "A goal";
  const gaps = (answer?.goals ?? []).filter((g) => g.gaps.length > 0);
  return (
    <div className="grid min-w-0 gap-2">
      <Button type="button" variant="outline" className="min-h-[44px] justify-self-start" disabled={ask.isPending} onClick={() => { setProblem(null); ask.mutate(); }}>
        {ask.isPending ? "Checking..." : "Check my comments with AI"}
      </Button>
      {problem && <p role="alert" className="text-sm text-destructive">{problem}</p>}
      {answer && (
        <AiDraftCard title="What your comments leave out">
          {gaps.length === 0 && <p>Nothing missing was found.</p>}
          <ul className="grid gap-1">
            {gaps.map((g) => <li key={g.goalId} className="break-words"><b>{name(g.goalId)}</b>{`: ${g.gaps.map((x) => HR_PERF_GAP_LABELS[x]).join(". ")}.`}</li>)}
          </ul>
        </AiDraftCard>
      )}
    </div>
  );
}
