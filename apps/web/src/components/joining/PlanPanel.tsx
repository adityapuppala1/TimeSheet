/** The joining plan: buddy, first week and 30, 60 and 90 day goals. For a joiner or an employee. */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { HR_FIRST_WEEK_MAX, HR_JOINING_GOALS_MAX, hrGoalDays, hrJoiningPlanSchema, type HrJoiningPlanInput, type HrJoiningPlanView, type HrJoiningSubject } from "@timesheet/shared";
import { dayWithWeekday } from "../../lib/hr-joining";
import { hrExpiryDay } from "../../lib/hr-documents";
import { longDay } from "../../lib/hr-requisitions";
import { newItemId } from "../../lib/hr-hiring";
import { runInBackground } from "../../lib/run-in-background";
import { HR_JOINING_KEY, hrJoiningApi } from "../../services/hr-joining-api";
import { HrProblem } from "../hiring/HrConflict";
import { HrSearchPicker, type Picked } from "../people/HrSearchPicker";
import { HR_SELECT_CLASS } from "../people/hr-org-ui";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { toast } from "../ui/toaster";
import { Load, Panel } from "./joining-ui";
import { useHrWrite } from "./use-hr-write";

const planKey = (subject: HrJoiningSubject, id: string) => [...HR_JOINING_KEY, "plan", subject, id];

export function PlanPanel({ subject, id, quiet = false }: Readonly<{ subject: HrJoiningSubject; id: string; quiet?: boolean }>) {
  const q = useQuery({ queryKey: planKey(subject, id), queryFn: () => hrJoiningApi.plan(subject, id), retry: false, refetchOnWindowFocus: false });
  return (
    <Load q={q} fallback="The joining plan could not be loaded." quiet={quiet}>
      {(plan) => <Plan key={plan.seen} subject={subject} id={id} plan={plan} reload={() => q.refetch()} />}
    </Load>
  );
}

const inputOf = (plan: HrJoiningPlanView): HrJoiningPlanInput => ({
  seen: plan.seen,
  buddyId: plan.buddy?.id ?? null,
  firstWeek: plan.firstWeek.map((w) => ({ id: w.id, day: w.day, title: w.title, withPersonId: w.withPersonId })),
  goals: (plan.goals ?? []).map((g) => ({ id: g.id, dueDay: g.dueDay, title: g.title }))
});

function Plan({ subject, id, plan, reload }: Readonly<{ subject: HrJoiningSubject; id: string; plan: HrJoiningPlanView; reload: () => Promise<unknown> }>) {
  const [editing, setEditing] = useState(false);
  const qc = useQueryClient();
  const set = (next: HrJoiningPlanView) => qc.setQueryData(planKey(subject, id), next);
  if (editing) return <PlanForm subject={subject} id={id} plan={plan} reload={reload} onDone={(next) => { set(next); setEditing(false); }} onCancel={() => setEditing(false)} />;
  return (
    <Panel title="Joining plan" id="plan" actions={plan.can.edit ? <Button variant="outline" className="min-h-[44px]" onClick={() => setEditing(true)}>Edit plan</Button> : undefined}>
      <p className="break-words text-sm text-muted-foreground">{`Joins ${dayWithWeekday(plan.person.joiningDate)}. Buddy: ${plan.buddy?.name ?? "not chosen"}. Manager: ${plan.manager?.name ?? "none"}.`}</p>
      <h3 className="text-sm font-semibold">First week</h3>
      <PlanWeek plan={plan} />
      {plan.goals !== null && <Goals subject={subject} id={id} plan={plan} set={set} reload={reload} />}
    </Panel>
  );
}

export function PlanWeek({ plan }: Readonly<{ plan: HrJoiningPlanView }>) {
  if (plan.firstWeek.length === 0) return <p className="text-sm text-muted-foreground">Nothing planned yet.</p>;
  return (
    <ol className="grid gap-2 border-l-2 border-primary/20 pl-3">
      {plan.firstWeek.map((w) => (
        <li key={w.id} className="min-w-0 text-sm">
          <b>{dayWithWeekday(w.date)}</b>
          <p className="break-words text-muted-foreground">{w.withPerson ? `${w.title}, with ${w.withPerson}` : w.title}</p>
        </li>
      ))}
    </ol>
  );
}

function Goals({ subject, id, plan, set, reload }: Readonly<{ subject: HrJoiningSubject; id: string; plan: HrJoiningPlanView; set: (next: HrJoiningPlanView) => void; reload: () => Promise<unknown> }>) {
  const write = useHrWrite<HrJoiningPlanView>();
  return (
    <>
      <h3 className="text-sm font-semibold">30, 60 and 90 day goals</h3>
      {plan.goals?.length === 0 && <p className="text-sm text-muted-foreground">No goals yet.</p>}
      <ul className="grid min-w-0 gap-2">
        {plan.goals?.map((g) => (
          <li key={g.id} className="flex min-w-0 items-start gap-3 text-sm">
            {plan.can.markGoals && (
              <label className="grid h-11 w-11 shrink-0 cursor-pointer place-items-center">
                <Checkbox
                  aria-label={`Done: ${g.title}`}
                  checked={g.doneAt !== null}
                  disabled={write.pending}
                  onCheckedChange={(v) => write.run(() => hrJoiningApi.markGoal(subject, id, g.id, plan.seen, v === true), set)}
                />
              </label>
            )}
            <div className="min-w-0 flex-1">
              <p className="break-words">{g.title}</p>
              <p className="text-xs text-muted-foreground">{[`Day ${g.dueDay}, ${hrExpiryDay(g.dueOn)}`, g.doneAt && `done ${longDay(g.doneAt)}`].filter(Boolean).join(" · ")}</p>
            </div>
            {g.overdue && <Badge variant="destructive">Overdue</Badge>}
          </li>
        ))}
      </ul>
      <HrProblem text={write.problem} onReload={write.conflict ? () => { write.clear(); runInBackground(reload()); } : undefined} />
    </>
  );
}

function PlanForm({ subject, id, plan, reload, onDone, onCancel }: Readonly<{ subject: HrJoiningSubject; id: string; plan: HrJoiningPlanView; reload: () => Promise<unknown>; onDone: (next: HrJoiningPlanView) => void; onCancel: () => void }>) {
  const [form, setForm] = useState(() => inputOf(plan));
  const [buddy, setBuddy] = useState<Picked | null>(plan.buddy ? { id: plan.buddy.id, name: plan.buddy.name } : null);
  const [names, setNames] = useState<Record<string, string>>(() => Object.fromEntries(plan.firstWeek.flatMap((w) => (w.withPersonId && w.withPerson ? [[w.withPersonId, w.withPerson]] : []))));
  const write = useHrWrite<HrJoiningPlanView>("The plan could not be saved. Try again.");
  const search = async (q: string) => (await hrJoiningApi.colleagues(subject, id, q)).map((p) => ({ id: p.id, name: p.name }));
  const week = (at: number, patch: Partial<HrJoiningPlanInput["firstWeek"][number]>) => setForm({ ...form, firstWeek: form.firstWeek.map((w, i) => (i === at ? { ...w, ...patch } : w)) });
  const goal = (at: number, patch: Partial<HrJoiningPlanInput["goals"][number]>) => setForm({ ...form, goals: form.goals.map((g, i) => (i === at ? { ...g, ...patch } : g)) });
  const submit = () => {
    const parsed = hrJoiningPlanSchema.safeParse({ ...form, buddyId: buddy?.id ?? null });
    if (!parsed.success) return write.setProblem(parsed.error.issues[0].message);
    write.run(() => hrJoiningApi.savePlan(subject, id, parsed.data), (next) => {
      toast.success("Plan saved.");
      onDone(next);
    });
  };
  return (
    <Panel title="Joining plan" id="plan">
      <form
        noValidate
        aria-label="Joining plan"
        className="grid min-w-0 gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <HrSearchPicker label="Buddy" value={buddy} onChange={setBuddy} search={search} searchKey={`plan-buddy-${id}`} help="The buddy sees the first week only." />
        <h3 className="text-sm font-semibold">First week</h3>
        {form.firstWeek.map((w, at) => (
          <fieldset key={w.id} className="grid min-w-0 gap-2 rounded-lg border border-border p-2 sm:grid-cols-[7rem_minmax(0,1fr)_auto]">
            <legend className="sr-only">{`Line ${at + 1}`}</legend>
            <select className={HR_SELECT_CLASS} aria-label={`Day of line ${at + 1}`} value={w.day} onChange={(e) => week(at, { day: Number(e.target.value) })}>
              {[1, 2, 3, 4, 5].map((d) => <option key={d} value={d}>{`Day ${d}`}</option>)}
            </select>
            <Input className="min-h-[44px]" aria-label={`What happens, line ${at + 1}`} maxLength={120} value={w.title} onChange={(e) => week(at, { title: e.target.value })} />
            <Button type="button" variant="ghost" size="icon" className="h-11 w-11" aria-label={`Remove line ${at + 1}`} onClick={() => setForm({ ...form, firstWeek: form.firstWeek.filter((_, i) => i !== at) })}>
              <Trash2 className="h-4 w-4" aria-hidden="true" />
            </Button>
            <div className="sm:col-span-3">
              <HrSearchPicker
                label={`With (line ${at + 1})`}
                value={w.withPersonId ? { id: w.withPersonId, name: names[w.withPersonId] ?? "Chosen person" } : null}
                onChange={(p) => {
                  if (p) setNames({ ...names, [p.id]: p.name });
                  week(at, { withPersonId: p?.id ?? null });
                }}
                search={search}
                searchKey={`plan-with-${id}`}
              />
            </div>
          </fieldset>
        ))}
        <Button type="button" variant="outline" className="min-h-[44px] justify-self-start" disabled={form.firstWeek.length >= HR_FIRST_WEEK_MAX} onClick={() => setForm({ ...form, firstWeek: [...form.firstWeek, { id: newItemId(), day: 1, title: "", withPersonId: null }] })}>
          <Plus className="mr-1.5 h-4 w-4" aria-hidden="true" />
          Add a line
        </Button>
        <h3 className="text-sm font-semibold">30, 60 and 90 day goals</h3>
        {form.goals.map((g, at) => (
          <div key={g.id} className="grid min-w-0 gap-2 sm:grid-cols-[7rem_minmax(0,1fr)_auto]">
            <Label className="sr-only" htmlFor={`goal-day-${g.id}`}>{`Due day of goal ${at + 1}`}</Label>
            <select id={`goal-day-${g.id}`} className={HR_SELECT_CLASS} value={g.dueDay} onChange={(e) => goal(at, { dueDay: Number(e.target.value) as 30 })}>
              {hrGoalDays.map((d) => <option key={d} value={d}>{`${d} days`}</option>)}
            </select>
            <Input className="min-h-[44px]" aria-label={`Goal ${at + 1}`} maxLength={200} disabled={plan.goals?.some((x) => x.id === g.id && x.doneAt !== null)} value={g.title} onChange={(e) => goal(at, { title: e.target.value })} />
            <Button type="button" variant="ghost" size="icon" className="h-11 w-11" aria-label={`Remove goal ${at + 1}`} onClick={() => setForm({ ...form, goals: form.goals.filter((_, i) => i !== at) })}>
              <Trash2 className="h-4 w-4" aria-hidden="true" />
            </Button>
          </div>
        ))}
        <Button type="button" variant="outline" className="min-h-[44px] justify-self-start" disabled={form.goals.length >= HR_JOINING_GOALS_MAX} onClick={() => setForm({ ...form, goals: [...form.goals, { id: newItemId(), dueDay: 30, title: "" }] })}>
          <Plus className="mr-1.5 h-4 w-4" aria-hidden="true" />
          Add a goal
        </Button>
        <HrProblem text={write.problem} onReload={write.conflict ? () => { write.clear(); runInBackground(reload()); onCancel(); } : undefined} />
        <div className="flex flex-wrap gap-2">
          <Button type="submit" className="min-h-[44px]" disabled={write.pending}>{write.pending ? "Saving..." : "Save plan"}</Button>
          <Button type="button" variant="ghost" className="min-h-[44px]" onClick={onCancel}>Cancel</Button>
        </div>
      </form>
    </Panel>
  );
}
