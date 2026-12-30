/** /app/training: my courses. What is still to do stands first; each one says what I can do with it now. */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { GraduationCap } from "lucide-react";
import { useId, useState } from "react";
import { Link } from "react-router";
import type { HrMyTraining, HrTrainingGoalRef } from "@timesheet/shared";
import { PlainText } from "../components/announcements/PlainText";
import { HrProblem } from "../components/hiring/HrConflict";
import { Load } from "../components/joining/joining-ui";
import { useHrWrite } from "../components/joining/use-hr-write";
import { HrConfirmDialog, HrField, HR_CARD_CLASS, HR_SELECT_CLASS } from "../components/people/hr-org-ui";
import { HrEmptyState, HrPageHeader, revealProps } from "../components/people/ui";
import { CertificateSheet } from "../components/training/CertificateSheet";
import { FinishDialog } from "../components/training/FinishDialog";
import { Certificate, CourseLink, TrainingStateBadge } from "../components/training/TrainingParts";
import { Button } from "../components/ui/button";
import { toast } from "../components/ui/toaster";
import { seatsLeft, sessionText, trainingLine } from "../lib/hr-training";
import { runInBackground } from "../lib/run-in-background";
import { useHrmsStatus } from "../lib/use-hrms";
import { HR_MY_TRAINING_KEY, hrTrainingApi } from "../services/hr-training-api";

type Item = HrMyTraining["items"][number];
const OPEN = new Set(["TO_DO", "OVERDUE", "CHECK"]);
const summary = (n: number) => (n === 1 ? "1 course to do." : `${n} courses to do.`);
function headline(mine: HrMyTraining | undefined): string {
  const todo = (mine?.items ?? []).filter((i) => i.state === "TO_DO" || i.state === "OVERDUE").length;
  return todo === 0 ? "Your courses and certificates." : summary(todo);
}

export function MyTrainingPage() {
  const q = useQuery({ queryKey: HR_MY_TRAINING_KEY, queryFn: hrTrainingApi.mine, retry: false });
  return (
    <div className="grid min-w-0 gap-5">
      <HrPageHeader title="My training" icon={GraduationCap} description={headline(q.data)} />
      <Load q={q} fallback="Your training could not be loaded.">
        {({ items, goals }) =>
          items.length === 0 ? (
            <HrEmptyState title="You have no courses" description="When HR gives you one, it shows here with the day it is due." />
          ) : (
            <div className="grid min-w-0 gap-6">
              <Group title="To do" items={items.filter((i) => OPEN.has(i.state))} goals={goals} />
              <Group title="Done" items={items.filter((i) => !OPEN.has(i.state))} goals={goals} />
            </div>
          )
        }
      </Load>
    </div>
  );
}

function Group({ title, items, goals }: Readonly<{ title: string; items: Item[]; goals: HrTrainingGoalRef[] }>) {
  if (items.length === 0) return null;
  return (
    <section aria-label={title} className="grid min-w-0 gap-3">
      <h2 className="text-sm font-semibold">{title}</h2>
      <ul className="grid min-w-0 grid-cols-1 gap-3 lg:grid-cols-2">
        {items.map((r, i) => <li key={r.id} {...revealProps(i, "min-w-0")}><Course r={r} goals={goals} /></li>)}
      </ul>
    </section>
  );
}

function Course({ r, goals }: Readonly<{ r: Item; goals: HrTrainingGoalRef[] }>) {
  const qc = useQueryClient();
  const [asked, setAsked] = useState<"finish" | "upload" | null>(null);
  const write = useHrWrite<HrMyTraining>();
  const id = useId();
  const learning = useHrmsStatus()?.enabled.learning === true;
  const keep = (said: string) => (next: HrMyTraining) => {
    qc.setQueryData(HR_MY_TRAINING_KEY, next);
    toast.success(said);
  };
  return (
    <article aria-labelledby={id} className={`${HR_CARD_CLASS} h-full content-start`}>
      <div className="flex min-w-0 flex-wrap items-start justify-between gap-2">
        <div className="grid min-w-0 gap-0.5">
          <h3 id={id} className="break-words text-base font-semibold">{r.course.title}</h3>
          <p className="text-xs text-muted-foreground">{[trainingLine(r), r.course.provider].filter(Boolean).join(" · ")}</p>
        </div>
        <TrainingStateBadge state={r.state} />
      </div>
      {r.course.summary && <PlainText text={r.course.summary} />}
      {r.returnNote && <p className="rounded-lg border border-warning/50 bg-warning/10 p-3 text-sm"><span className="font-medium">HR sent your certificate back: </span>{r.returnNote}</p>}
      {r.state === "CHECK" && <p className="text-sm text-muted-foreground">HR is checking your certificate. You can replace it until then.</p>}
      <CourseLink link={r.course.link} />
      {learning && r.hasLessons && (
        <Button asChild variant="outline" className="min-h-[44px] justify-self-start">
          <Link to={`/app/learning/courses/${encodeURIComponent(r.course.id)}`}>{OPEN.has(r.state) ? "Continue in Learn" : "Open in Learn"}</Link>
        </Button>
      )}
      <Certificate r={r} />
      {(r.can.chooseSession || r.session) && <Session r={r} pending={write.pending} onChoose={(sessionId) => write.run(() => hrTrainingApi.chooseMine(r.id, r.version, sessionId), keep(sessionId ? "Your seat is booked." : "Your seat is free again."))} />}
      {r.can.linkGoal && (goals.length > 0 || r.goal) && <Goal r={r} goals={goals} pending={write.pending} onLink={(goal) => write.run(() => hrTrainingApi.linkGoal(r.id, r.version, goal), keep("Saved."))} />}
      <HrProblem text={write.problem} onReload={write.conflict ? () => runInBackground(qc.invalidateQueries({ queryKey: HR_MY_TRAINING_KEY })) : undefined} />
      <div className="flex min-w-0 flex-wrap gap-2">
        {r.can.finish && <Button className="min-h-[44px]" disabled={write.pending} onClick={() => setAsked("finish")}>I have done it</Button>}
        {r.can.upload && <Button className="min-h-[44px]" variant={r.state === "CHECK" ? "outline" : "default"} disabled={write.pending} onClick={() => setAsked("upload")}>{r.certificate ? "Replace the certificate" : "Add the certificate"}</Button>}
      </div>
      {asked === "finish" && <FinishDialog title={r.course.title} onClose={() => setAsked(null)} onSave={(day) => { setAsked(null); write.run(() => hrTrainingApi.finishMine(r.id, r.version, day), keep("Marked as done.")); }} />}
      {asked === "upload" && <CertificateSheet r={r} onClose={() => setAsked(null)} onSaved={(next) => { setAsked(null); keep("Sent to HR to check.")(next); }} />}
    </article>
  );
}

function Session({ r, pending, onChoose }: Readonly<{ r: Item; pending: boolean; onChoose: (sessionId: string | null) => void }>) {
  const [leaving, setLeaving] = useState(false);
  if (r.session) {
    return (
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-lg border border-border px-3 py-2">
        <p className="min-w-0 break-words text-sm"><span className="text-muted-foreground">Your session: </span>{sessionText({ ...r.session, seats: null })}</p>
        {r.can.chooseSession && <Button variant="ghost" className="min-h-[44px]" disabled={pending} onClick={() => setLeaving(true)}>Give up my seat</Button>}
        <HrConfirmDialog open={leaving} title="Give up your seat?" body="Somebody else can take it. You can choose another session." action="Give up my seat" onConfirm={() => { setLeaving(false); onChoose(null); }} onClose={() => setLeaving(false)} />
      </div>
    );
  }
  if (r.sessions.length === 0) return null;
  return (
    <HrField label="Choose a session">
      {(p) => (
        <select {...p} className={HR_SELECT_CLASS} disabled={pending} value="" onChange={(e) => onChoose(e.target.value)}>
          <option value="" disabled>Choose a day</option>
          {r.sessions.map((s) => <option key={s.id} value={s.id} disabled={seatsLeft(s) === 0}>{sessionText(s)}</option>)}
        </select>
      )}
    </HrField>
  );
}

const goalKey = (g: { entryId: string; goalId: string }) => `${g.entryId}/${g.goalId}`;
function Goal({ r, goals, pending, onLink }: Readonly<{ r: Item; goals: HrTrainingGoalRef[]; pending: boolean; onLink: (goal: { entryId: string; goalId: string } | null) => void }>) {
  const all = r.goal && !goals.some((g) => goalKey(g) === goalKey(r.goal!)) ? [r.goal, ...goals] : goals;
  const pick = (key: string) => {
    const goal = all.find((g) => goalKey(g) === key);
    onLink(goal ? { entryId: goal.entryId, goalId: goal.goalId } : null);
  };
  return (
    <HrField label="Helps with my goal" help="It then stands on your review.">
      {(p) => (
        <select {...p} className={HR_SELECT_CLASS} disabled={pending} value={r.goal ? goalKey(r.goal) : ""} onChange={(e) => pick(e.target.value)}>
          <option value="">No goal</option>
          {all.map((g) => <option key={goalKey(g)} value={goalKey(g)}>{g.title}</option>)}
        </select>
      )}
    </HrField>
  );
}
