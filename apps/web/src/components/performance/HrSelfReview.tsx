/** The person's own review: what they achieved for each goal, and their own ratings. Saved as they type. */
import { useQueryClient } from "@tanstack/react-query";
import { Send } from "lucide-react";
import { useState, type ReactNode } from "react";
import { hrPerfSelfProblems, type HrPerfEntryView, type HrPerfSelfContent } from "@timesheet/shared";
import { problemMap, ratedGoals, selfForm } from "../../lib/hr-perf";
import { longDay } from "../../lib/hr-requisitions";
import { runInBackground } from "../../lib/run-in-background";
import { useAutosave } from "../../lib/use-perf";
import { hrPerfApi, hrPerfEntryKey, refreshPerf } from "../../services/hr-perf-api";
import { Button } from "../ui/button";
import { Textarea } from "../ui/textarea";
import { toast } from "../ui/toaster";
import { HrConfirmDialog, HrField } from "../people/hr-org-ui";
import { PerfCard, PerfProblem, RatingButtons, SaveProblem, SaveStatus, useAction } from "./HrPerfParts";
import { ReviewRead } from "./HrReviewParts";

interface Props {
  entry: HrPerfEntryView;
  onEntry: (next: HrPerfEntryView) => void;
  reload: () => unknown;
  header: (actions: ReactNode) => ReactNode;
}

export function HrSelfReview(props: Readonly<Props>) {
  const { entry } = props;
  if (entry.can.editSelf) return <SelfForm {...props} />;
  if (entry.self?.status === "SUBMITTED") return <div className="grid min-w-0 gap-4"><ReviewRead entry={entry} self={entry.self} /></div>;
  const opens = entry.cycle.phases.SELF;
  return <p className="rounded-xl border border-border bg-card p-4 text-sm text-muted-foreground">{entry.as === "SELF" && opens ? `Your self review opens on ${longDay(opens.startsOn)}.` : "The self review has not been submitted."}</p>;
}

/** Why the self review cannot be submitted yet: the server's `goalsSettledBlock`, said before anything is sent. */
export function selfSubmitBlocked(entry: Pick<HrPerfEntryView, "goalsLeftOut" | "sheet"> & { cycle: { phases: { GOALS: unknown } } }): string | null {
  if (!entry.cycle.phases.GOALS || entry.goalsLeftOut) return null;
  if (entry.sheet?.status !== "APPROVED") return "You can submit once your goals are approved.";
  return entry.sheet.changes.some((c) => c.status === "PENDING") ? "You can submit once the change to your goals is decided." : null;
}

const rateOne = (all: HrPerfSelfContent["competencies"], id: string, rating: number) => all.map((x) => (x.competencyId === id ? { ...x, rating } : x));

function SelfForm({ entry, onEntry, reload, header }: Readonly<Props>) {
  const qc = useQueryClient();
  const draft = useAutosave<HrPerfSelfContent>({
    initial: selfForm(entry),
    version: entry.self?.version ?? 0,
    save: (content, version) => hrPerfApi.saveSelf(entry.id, version, content),
    onSaved: (content, result) =>
      qc.setQueryData<HrPerfEntryView>(hrPerfEntryKey(entry.id), (now) => now && { ...now, self: { status: "DRAFT", submittedAt: null, version: result.version, content } })
  });
  // Once a submit was refused, the messages follow what is typed, so a filled field loses its message.
  const [tried, setTried] = useState(false);
  const action = useAction();
  const [asking, setAsking] = useState(false);
  const blocked = selfSubmitBlocked(entry);
  const d = draft.value;
  const goals = ratedGoals(entry);
  const problems = tried ? problemMap(hrPerfSelfProblems(d, { goals, competencies: entry.competencies })) : {};
  const found = { ...problems, ...action.fields };
  const goalAt = (id: string) => d.goals.find((g) => g.goalId === id)!;
  const setGoal = (id: string, patch: { rating?: number; comment?: string }) => draft.change((now) => ({ ...now, goals: now.goals.map((g) => (g.goalId === id ? { ...g, ...patch } : g)) }));
  const setCompetency = (id: string, rating: number) => draft.change((now) => ({ ...now, competencies: rateOne(now.competencies, id, rating) }));
  const submit = () => {
    const missing = problemMap(hrPerfSelfProblems(d, { goals, competencies: entry.competencies }));
    setTried(true);
    if (Object.keys(missing).length === 0) setAsking(true);
  };
  const send = () => {
    setAsking(false);
    action.run(
      async () => hrPerfApi.act(entry.id, "self/submit", { version: await draft.flush() }),
      (next) => {
        toast.success("Self review submitted");
        onEntry(next);
        refreshPerf(qc);
      }
    );
  };
  return (
    <div className="grid min-w-0 gap-4">
      {header(
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <SaveStatus state={draft.state} />
          <Button type="button" variant="outline" className="min-h-[44px]" onClick={() => runInBackground(draft.flush().catch(() => undefined))}>Save draft</Button>
          <Button type="button" className="min-h-[44px]" disabled={action.busy || Boolean(blocked)} aria-describedby={blocked ? "self-blocked" : undefined} onClick={submit}>
            <Send className="mr-1.5 h-4 w-4" aria-hidden="true" />
            Submit self review
          </Button>
          {blocked && <p id="self-blocked" className="min-w-0 text-sm text-muted-foreground">{blocked}</p>}
        </div>
      )}
      <HrConfirmDialog open={asking} title="Submit your self review?" body="Your answers are locked once it is sent." action="Submit" onConfirm={send} onClose={() => setAsking(false)} />
      <SaveProblem state={draft.state} problem={draft.problem} onReload={reload} onTryAgain={draft.flush} />
      <PerfProblem problem={action.problem} stale={action.stale} onReload={reload} />
      {Object.keys(found).length > 0 && <p role="alert" className="text-sm text-destructive">{`${Object.keys(found).length} things to fill in before you submit. They are marked below.`}</p>}
      {goals.length > 0 && (
        <PerfCard title="Goals">
          <ul className="grid min-w-0 divide-y divide-border">
            {goals.map((g) => (
              <li key={g.id} className="grid min-w-0 gap-2 py-3 first:pt-0 last:pb-0">
                <div className="min-w-0">
                  <p className="break-words text-sm font-semibold">{g.title}</p>
                  <p className="break-words text-xs text-muted-foreground">{`${g.measure} · Weight ${g.weight}%`}</p>
                </div>
                <RatingButtons scale={entry.scale} label={`Your rating of ${g.title}`} value={goalAt(g.id).rating} error={found[`goals.${g.id}.rating`]} onChange={(rating) => setGoal(g.id, { rating })} />
                <HrField label={`What you achieved for ${g.title}`} required error={found[`goals.${g.id}.comment`]}>{(p) => <Textarea {...p} rows={2} maxLength={2000} value={goalAt(g.id).comment} onChange={(e) => setGoal(g.id, { comment: e.target.value })} />}</HrField>
              </li>
            ))}
          </ul>
        </PerfCard>
      )}
      {entry.competencies.length > 0 && (
        <PerfCard title="Competencies" index={1}>
          <ul className="grid min-w-0 divide-y divide-border">
            {entry.competencies.map((c) => (
              <li key={c.id} className="flex min-w-0 flex-wrap items-center justify-between gap-2 py-3 first:pt-0 last:pb-0">
                <div className="min-w-0 flex-1 basis-40">
                  <p className="break-words text-sm font-semibold">{c.name}</p>
                  {c.description && <p className="break-words text-xs text-muted-foreground">{c.description}</p>}
                </div>
                <RatingButtons scale={entry.scale} label={`Your rating of ${c.name}`} value={d.competencies.find((x) => x.competencyId === c.id)?.rating ?? null} error={found[`competencies.${c.id}`]} onChange={(rating) => setCompetency(c.id, rating)} />
              </li>
            ))}
          </ul>
        </PerfCard>
      )}
      <PerfCard title="Your comments" index={2}>
        <HrField label="Highlights" error={found.highlights}>{(p) => <Textarea {...p} rows={4} maxLength={4000} value={d.highlights} onChange={(e) => draft.change((now) => ({ ...now, highlights: e.target.value }))} />}</HrField>
        <HrField label="What support would help" error={found.support}>{(p) => <Textarea {...p} rows={3} maxLength={4000} value={d.support} onChange={(e) => draft.change((now) => ({ ...now, support: e.target.value }))} />}</HrField>
      </PerfCard>
    </div>
  );
}
