/** On Team training: how far the people who report to me are with courses that have lessons, and suggesting one. No score, no answer. */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { hrLearningSuggestSchema, type HrTeamLearning } from "@timesheet/shared";
import { useDebouncedValue } from "../../hooks/use-debounced-value";
import { longDay } from "../../lib/hr-requisitions";
import { HR_LEARNING_KEY, hrLearningApi } from "../../services/hr-learning-api";
import { Load } from "../joining/joining-ui";
import { useHrWrite } from "../joining/use-hr-write";
import { HrField, HrSheetForm, HR_SELECT_CLASS } from "../people/hr-org-ui";
import { PersonLine } from "../support/support-ui";
import { TrainingStateBadge } from "../training/TrainingParts";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Textarea } from "../ui/textarea";
import { toast } from "../ui/toaster";
import { ShareBar } from "./LearnParts";

const KEY = [...HR_LEARNING_KEY, "team"] as const;
const ANSWER = { OPEN: ["Waiting", "info"], ACCEPTED: ["Accepted", "success"], DECLINED: ["Declined", "muted"] } as const;

export function TeamLearning() {
  const q = useQuery({ queryKey: KEY, queryFn: hrLearningApi.team, retry: false });
  return <Load q={q} fallback="The courses of your team could not be loaded." quiet>{(team) => <Body team={team} />}</Load>;
}

function Body({ team }: Readonly<{ team: HrTeamLearning }>) {
  const [suggesting, setSuggesting] = useState(false);
  if (team.people.length === 0) return null;
  return (
    <section aria-label="Courses with lessons" className="grid min-w-0 gap-3">
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-semibold">Courses with lessons</h2>
        {team.can.suggest && <Button variant="outline" className="min-h-[44px]" onClick={() => setSuggesting(true)}>Suggest a course</Button>}
      </div>
      {team.items.length === 0 ? (
        <p className="text-sm text-muted-foreground">Nobody in your team has one.</p>
      ) : (
        <ul className="grid min-w-0 grid-cols-1 divide-y divide-border rounded-xl border border-border bg-card shadow-xs">
          {team.items.map((r) => (
            <li key={`${r.person.id}:${r.courseId}`} className="grid min-w-0 grid-cols-1 items-center gap-x-4 gap-y-1.5 p-3 md:grid-cols-[minmax(0,2fr)_minmax(0,3fr)_minmax(0,3fr)_10rem]">
              <PersonLine person={r.person} />
              <div className="min-w-0">
                <p className="break-words text-sm font-medium">{r.title}</p>
                <p className="text-xs text-muted-foreground">{[r.dueOn ? `Due ${longDay(r.dueOn)}` : "No due date", r.optional ? "Their choice" : null].filter(Boolean).join(" · ")}</p>
              </div>
              <ShareBar share={r.share} label={`Progress of ${r.person.name} in ${r.title}`} />
              <div><TrainingStateBadge state={r.state} /></div>
            </li>
          ))}
        </ul>
      )}
      {team.suggestions.length > 0 && (
        <div className="grid min-w-0 gap-1">
          <h3 className="text-sm font-semibold">Your suggestions</h3>
          <ul className="grid min-w-0 divide-y divide-border">
            {team.suggestions.map((s) => (
              <li key={s.id} className="flex min-w-0 flex-wrap items-center justify-between gap-2 py-2 text-sm">
                <span className="min-w-0 break-words">{`${s.person.name}: ${s.title}`}</span>
                <Badge variant={ANSWER[s.state][1]}>{ANSWER[s.state][0]}</Badge>
              </li>
            ))}
          </ul>
        </div>
      )}
      {suggesting && <Suggest team={team} onClose={() => setSuggesting(false)} />}
    </section>
  );
}

function Suggest({ team, onClose }: Readonly<{ team: HrTeamLearning; onClose: () => void }>) {
  const qc = useQueryClient();
  const [userId, setUser] = useState("");
  const [courseId, setCourse] = useState("");
  const [search, setSearch] = useState("");
  const [note, setNote] = useState("");
  const [error, setError] = useState<{ userId?: string; courseId?: string }>({});
  const term = useDebouncedValue(search.trim(), 250);
  const catalogue = useQuery({ queryKey: [...HR_LEARNING_KEY, "catalogue", { q: term || undefined }], queryFn: () => hrLearningApi.catalogue({ q: term || undefined }), retry: false });
  const write = useHrWrite<HrTeamLearning>("Could not suggest the course. Try again.");
  const submit = () => {
    const parsed = hrLearningSuggestSchema.safeParse({ userId, courseId, note });
    setError({ userId: userId ? undefined : "Choose a person.", courseId: courseId ? undefined : "Choose a course." });
    if (!parsed.success) return write.setProblem("Check the marked fields.");
    write.run(() => hrLearningApi.suggest(parsed.data), (next) => {
      qc.setQueryData(KEY, next);
      toast.success("Suggested.");
      onClose();
    });
  };
  const more = (catalogue.data?.total ?? 0) > (catalogue.data?.items.length ?? 0);
  return (
    <HrSheetForm title="Suggest a course" description="The person decides. There is no due date." onClose={onClose} onSubmit={submit} saving={write.pending} problem={write.problem} action="Suggest">
      <HrField label="Person" required error={error.userId}>
        {(p) => (
          <select {...p} className={HR_SELECT_CLASS} value={userId} onChange={(e) => setUser(e.target.value)}>
            <option value="">Choose one</option>
            {team.people.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
          </select>
        )}
      </HrField>
      <HrField label="Search the catalogue" help={more ? "There are more: search for one." : undefined}>{(p) => <Input {...p} type="search" className="min-h-[44px]" maxLength={100} value={search} onChange={(e) => { setSearch(e.target.value); setCourse(""); }} />}</HrField>
      <HrField label="Course" required error={error.courseId}>
        {(p) => (
          <select {...p} className={HR_SELECT_CLASS} value={courseId} onChange={(e) => setCourse(e.target.value)}>
            <option value="">Choose one</option>
            {(catalogue.data?.items ?? []).map((c) => <option key={c.courseId} value={c.courseId}>{c.title}</option>)}
          </select>
        )}
      </HrField>
      <HrField label="A few words" help="Optional.">{(p) => <Textarea {...p} rows={2} maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} />}</HrField>
    </HrSheetForm>
  );
}
