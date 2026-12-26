/** One course for HR: its rules, its dates and who gets it by itself. */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { HR_TRAINING_TARGET_LABELS, type HrTrainingCourseView, type HrTrainingRuleView, type HrTrainingSessionView } from "@timesheet/shared";
import { sessionText } from "../../lib/hr-training";
import { runInBackground } from "../../lib/run-in-background";
import { HR_TRAINING_KEY, hrTrainingApi } from "../../services/hr-training-api";
import { PlainText } from "../announcements/PlainText";
import { HrProblem } from "../hiring/HrConflict";
import { Facts, Load } from "../joining/joining-ui";
import { useHrWrite } from "../joining/use-hr-write";
import { HrConfirmDialog } from "../people/hr-org-ui";
import { HrSheet } from "../people/ui";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { toast } from "../ui/toaster";
import { AssignSheet } from "./AssignSheet";
import { SessionForm } from "./SessionForm";
import { CourseLink } from "./TrainingParts";

interface Props {
  id: string;
  onClose: () => void;
  onEdit: (c: HrTrainingCourseView) => void;
  /** The people tab, for this course only. */
  onPeople: () => void;
}
export function CourseSheet({ id, onClose, onEdit, onPeople }: Readonly<Props>) {
  const q = useQuery({ queryKey: [...HR_TRAINING_KEY, "course", id], queryFn: () => hrTrainingApi.course(id), retry: false });
  return (
    <HrSheet open onOpenChange={(o) => !o && onClose()} title={q.data?.title ?? "Course"} className="sm:w-[min(40rem,100vw)]">
      <Load q={q} fallback="The course could not be loaded.">{(c) => <Body c={c} onEdit={onEdit} onPeople={onPeople} />}</Load>
    </HrSheet>
  );
}

type Ask = { what: "archive" } | { what: "cancel"; session: HrTrainingSessionView } | { what: "end"; rule: HrTrainingRuleView };
const seatsHeld = (n: number) => (n === 1 ? "1 person loses their seat and is told." : `${n} people lose their seat and are told.`);
function wordsOf(ask: Ask): { title: string; body: string; action: string } {
  if (ask.what === "cancel") return { title: "Cancel this session?", body: ask.session.taken > 0 ? `${seatsHeld(ask.session.taken)} They can choose another one.` : "Nobody has a seat yet.", action: "Cancel the session" };
  if (ask.what === "end") return { title: "Stop giving it by itself?", body: `People who join ${ask.rule.name} later do not get it any more. Those who have it keep it.`, action: "Stop" };
  return { title: "Archive this course?", body: "Nobody new gets it. People who have it can still finish it, and what is done stays in the register.", action: "Archive" };
}

function Body({ c, onEdit, onPeople }: Readonly<{ c: HrTrainingCourseView } & Pick<Props, "onEdit" | "onPeople">>) {
  const qc = useQueryClient();
  const [asked, setAsked] = useState<Ask | null>(null);
  const [open, setOpen] = useState<"assign" | "session" | HrTrainingSessionView | null>(null);
  const write = useHrWrite<HrTrainingCourseView>();
  const reload = () => runInBackground(qc.invalidateQueries({ queryKey: HR_TRAINING_KEY }));
  const done = (said: string) => () => {
    toast.success(said);
    setOpen(null);
    reload();
  };
  const archive = (archived: boolean) => write.run(() => hrTrainingApi.archive(c.id, c.version, archived), done(archived ? "Archived." : "Back in use."));
  const go = (ask: Ask) => {
    setAsked(null);
    if (ask.what === "archive") return archive(true);
    if (ask.what === "cancel") return write.run(() => hrTrainingApi.cancelSession(ask.session.id), done("The session is cancelled."));
    write.run(() => hrTrainingApi.endRule(ask.rule.id), done("Stopped."));
  };
  const words = asked && wordsOf(asked);
  return (
    <div className="grid min-w-0 gap-4">
      {c.archived && <div><Badge variant="muted">Archived</Badge></div>}
      {c.summary && <PlainText text={c.summary} />}
      <CourseLink link={c.link} />
      <Facts rows={factsOf(c)} />
      <div className="flex min-w-0 flex-wrap gap-2">
        {!c.archived && <Button className="min-h-[44px]" onClick={() => setOpen("assign")}>Give this course</Button>}
        <Button variant="outline" className="min-h-[44px]" onClick={onPeople}>See who has it</Button>
        {!c.archived && <Button variant="outline" className="min-h-[44px]" onClick={() => onEdit(c)}>Edit</Button>}
        {c.archived ? <Button variant="outline" className="min-h-[44px]" disabled={write.pending} onClick={() => archive(false)}>Use it again</Button> : <Button variant="ghost" className="min-h-[44px]" disabled={write.pending} onClick={() => setAsked({ what: "archive" })}>Archive</Button>}
      </div>
      <HrProblem text={write.problem} onReload={write.conflict ? reload : undefined} />
      <Sessions c={c} pending={write.pending} onAdd={() => setOpen("session")} onEdit={setOpen} onCancel={(session) => setAsked({ what: "cancel", session })} />
      <Rules rules={c.rules} pending={write.pending} onEnd={(rule) => setAsked({ what: "end", rule })} />
      {open === "assign" && <AssignSheet course={c} onClose={() => setOpen(null)} onSaved={() => { setOpen(null); reload(); }} />}
      {open !== null && open !== "assign" && <SessionForm courseId={c.id} item={open === "session" ? null : open} onClose={() => setOpen(null)} onSaved={done("Saved.")} />}
      {words && asked && <HrConfirmDialog open title={words.title} body={words.body} action={words.action} onConfirm={() => go(asked)} onClose={() => setAsked(null)} />}
    </div>
  );
}

function doneBy(c: HrTrainingCourseView): string {
  if (c.needsCertificate) return "A certificate, checked by HR";
  return c.selfComplete ? "The person" : "HR";
}
const factsOf = (c: HrTrainingCourseView): ReadonlyArray<readonly [string, string]> => [
  ["Provider", c.provider || "Your own"],
  ["Marked as done by", doneBy(c)],
  ["Valid for", c.validMonths === null ? "It never ends" : monthsText(c.validMonths)],
  ["People", `${c.counts.open} to do, ${c.counts.overdue} overdue, ${c.counts.done} done`]
];
const monthsText = (n: number) => (n === 1 ? "1 month" : `${n} months`);

function Sessions({ c, pending, onAdd, onEdit, onCancel }: Readonly<{ c: HrTrainingCourseView; pending: boolean; onAdd: () => void; onEdit: (s: HrTrainingSessionView) => void; onCancel: (s: HrTrainingSessionView) => void }>) {
  const now = new Date().toISOString();
  return (
    <section aria-label="Sessions" className="grid min-w-0 gap-2 border-t border-border pt-4">
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-semibold">Sessions</h3>
        {!c.archived && <Button variant="outline" className="min-h-[44px]" onClick={onAdd}>Add a session</Button>}
      </div>
      {c.sessions.length === 0 && <p className="text-sm text-muted-foreground">None. People take the course when it suits them.</p>}
      <ul className="grid min-w-0 divide-y divide-border">
        {c.sessions.map((s) => (
          <li key={s.id} className="flex min-w-0 flex-wrap items-center justify-between gap-2 py-2">
            <span className="min-w-0 break-words text-sm">{s.seats === null ? `${sessionText(s)} · ${s.taken} booked` : sessionText(s)}</span>
            {s.cancelled && <Badge variant="muted">Cancelled</Badge>}
            {!s.cancelled && s.startsAt <= now && <Badge variant="muted">Past</Badge>}
            {!s.cancelled && s.startsAt > now && (
              <span className="flex gap-1">
                <Button variant="ghost" className="min-h-[44px]" aria-label={`Edit the session of ${sessionText(s)}`} onClick={() => onEdit(s)}>Edit</Button>
                <Button variant="ghost" className="min-h-[44px]" aria-label={`Cancel the session of ${sessionText(s)}`} disabled={pending} onClick={() => onCancel(s)}>Cancel</Button>
              </span>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

function Rules({ rules, pending, onEnd }: Readonly<{ rules: HrTrainingRuleView[]; pending: boolean; onEnd: (r: HrTrainingRuleView) => void }>) {
  return (
    <section aria-label="Given by itself" className="grid min-w-0 gap-2 border-t border-border pt-4">
      <h3 className="text-sm font-semibold">Given by itself</h3>
      {rules.length === 0 && <p className="text-sm text-muted-foreground">To nobody. Give it to a department or a job title, and newcomers get it too.</p>}
      <ul className="grid min-w-0 divide-y divide-border">
        {rules.map((r) => (
          <li key={r.id} className="flex min-w-0 flex-wrap items-center justify-between gap-2 py-2">
            <span className="min-w-0 break-words text-sm">{`${HR_TRAINING_TARGET_LABELS[r.kind]}: ${r.name}, ${r.dueDays} days to do it`}</span>
            <Button variant="ghost" className="min-h-[44px]" aria-label={`Stop giving it to ${r.name}`} disabled={pending} onClick={() => onEnd(r)}>Stop</Button>
          </li>
        ))}
      </ul>
    </section>
  );
}
