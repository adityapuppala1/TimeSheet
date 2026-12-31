/**
 * One goal sheet, as the mockup "My goals" shows it: the goals with their weights, the total, help with a vague goal
 * and the company goal they support. The person drafts, changes and checks in; the reviewer decides. What may be done
 * comes from the server's `can` flags only.
 */
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Check, ChevronDown, Plus, Send, Undo2 } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import {
  HR_PERF_CHECK_IN_LABELS,
  HR_PERF_MAX_GOALS,
  HR_PERF_SHEET_STATUS_LABELS,
  hrPerfGoalProblems,
  type HrPerfEntryView,
  type HrPerfGoal,
  type HrPerfGoalChangeView,
  type HrPerfGoalView,
  type HrPerfGoalWording
} from "@timesheet/shared";
import { newItemId } from "../../lib/hr-hiring";
import { gapParts, newGoal, plainGoal, problemMap, SHEET_VARIANT, weightMessage, weightTotal } from "../../lib/hr-perf";
import { longDay } from "../../lib/hr-requisitions";
import { serverMessage } from "../../lib/payroll";
import { useAutosave } from "../../lib/use-perf";
import { hrPerfApi, hrPerfEntryKey, refreshPerf } from "../../services/hr-perf-api";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Progress } from "../ui/progress";
import { toast } from "../ui/toaster";
import { revealProps } from "../people/ui";
import { HrCheckInSheet, HrGoalFormSheet } from "./HrGoalSheets";
import { AiDraftCard, PerfCard, PerfProblem, SaveProblem, SaveStatus, useAction } from "./HrPerfParts";
import { PerfTextDialog } from "./PerfDialogs";

export interface GoalSheetProps {
  entry: HrPerfEntryView;
  onEntry: (next: HrPerfEntryView) => void;
  reload: () => unknown;
  /** The page's own title, with this sheet's buttons beside it. Left out where the page already has a title. */
  header?: (actions: ReactNode) => ReactNode;
}

type Asking = "return" | "change" | { change: HrPerfGoalChangeView } | null;

export function HrGoalSheet({ entry, onEntry, reload, header }: Readonly<GoalSheetProps>) {
  const qc = useQueryClient();
  const sheet = entry.sheet;
  const period = { start: entry.cycle.periodStart, end: entry.cycle.periodEnd };
  const saved = (sheet?.goals ?? []).map(plainGoal);
  const draft = useAutosave<HrPerfGoal[]>({
    initial: saved,
    // Approved goals move on by check-ins and changes, not by this draft: there is nothing to overwrite then.
    version: entry.can.editGoals ? (sheet?.version ?? 0) : 0,
    save: (goals, version) => hrPerfApi.saveGoals(entry.id, version, goals),
    // Kept in the cache too, so switching tabs or pages never shows the text as it was before.
    onSaved: (goals, result) =>
      qc.setQueryData<HrPerfEntryView>(hrPerfEntryKey(entry.id), (now) => {
        if (!now?.sheet) return now;
        const known = new Map(now.sheet.goals.map((g) => [g.id, g]));
        return { ...now, sheet: { ...now.sheet, version: result.version, goals: goals.map((g) => ({ ...g, linked: known.get(g.id)?.linked ?? null, checkIns: known.get(g.id)?.checkIns ?? [] })) } };
      })
  });
  const [proposal, setProposal] = useState<HrPerfGoal[] | null>(null);
  const [editing, setEditing] = useState<{ goal: HrPerfGoal; isNew: boolean } | null>(null);
  const [checking, setChecking] = useState<HrPerfGoalView | null>(null);
  const [asking, setAsking] = useState<Asking>(null);
  // Once sending was refused, the messages follow the goals, so a fixed goal loses its message.
  const [tried, setTried] = useState(false);
  const action = useAction();

  const editable = entry.can.editGoals;
  const changing = proposal !== null;
  let goals: HrPerfGoal[] = saved;
  if (editable) goals = draft.value;
  if (proposal) goals = proposal;
  const canEdit = editable || changing;
  const setGoals = (next: HrPerfGoal[]) => (changing ? setProposal(next) : draft.change(next));
  const views = new Map((sheet?.goals ?? []).map((g) => [g.id, g]));
  const pending = sheet?.changes.find((c) => c.status === "PENDING");
  const problems = tried ? problemMap(hrPerfGoalProblems(goals, period)) : {};
  const found = { ...problems, ...action.fields };
  // A refusal that names goals: the dialog makes way, so the messages can be read beside them.
  useEffect(() => {
    if (Object.keys(action.fields).length > 0) setAsking(null);
  }, [action.fields]);
  const done = (next: HrPerfEntryView, message: string) => {
    toast.success(message);
    setAsking(null);
    setProposal(null);
    setTried(false);
    onEntry(next);
    refreshPerf(qc);
  };
  const act = (path: string, body: object | (() => Promise<object>), message: string) => action.run(async () => hrPerfApi.act(entry.id, path, typeof body === "function" ? await body() : body), (next) => done(next, message));
  const sheetVersion = async () => ({ version: editable ? await draft.flush() : (sheet?.version ?? 0) });

  const submit = () => {
    const missing = problemMap(hrPerfGoalProblems(goals, period));
    setTried(true);
    if (Object.keys(missing).length === 0) act("goals/submit", sheetVersion, "Sent to your manager");
  };
  const add = () => setEditing({ goal: newGoal(newItemId()), isNew: true });

  const actions = (
    <div className="flex flex-wrap items-center gap-2">
      {editable && <SaveStatus state={draft.state} />}
      {canEdit && (
        <Button type="button" variant="outline" className="min-h-[44px]" disabled={goals.length >= HR_PERF_MAX_GOALS} onClick={add}>
          <Plus className="mr-1.5 h-4 w-4" aria-hidden="true" />
          Add goal
        </Button>
      )}
      {entry.can.submitGoals && (
        <Button type="button" className="min-h-[44px]" disabled={action.busy} onClick={submit}>
          <Send className="mr-1.5 h-4 w-4" aria-hidden="true" />
          Send for approval
        </Button>
      )}
      {entry.can.withdrawGoals && !pending && (
        <Button type="button" variant="outline" className="min-h-[44px]" disabled={action.busy} onClick={() => act("goals/withdraw", sheetVersion, "Taken back")}>
          <Undo2 className="mr-1.5 h-4 w-4" aria-hidden="true" />
          Take back
        </Button>
      )}
      {entry.can.changeGoals && !changing && !pending && (
        <Button type="button" variant="outline" className="min-h-[44px]" onClick={() => setProposal(saved)}>Propose a change</Button>
      )}
      {changing && (
        <>
          <Button type="button" variant="ghost" className="min-h-[44px]" onClick={() => setProposal(null)}>Discard the change</Button>
          <Button
            type="button"
            className="min-h-[44px]"
            onClick={() => {
              const missing = problemMap(hrPerfGoalProblems(goals, period));
              setTried(true);
              if (Object.keys(missing).length === 0) setAsking("change");
            }}
          >
            Send change
          </Button>
        </>
      )}
      {entry.can.decideGoals && !pending && sheet?.status === "SUBMITTED" && (
        <>
          <Button type="button" variant="outline" className="min-h-[44px]" disabled={action.busy} onClick={() => setAsking("return")}>Send back</Button>
          <Button type="button" className="min-h-[44px]" disabled={action.busy} onClick={() => act("goals/decision", { version: sheet.version, decision: "APPROVE", note: "" }, "Goals approved")}>
            <Check className="mr-1.5 h-4 w-4" aria-hidden="true" />
            Approve goals
          </Button>
        </>
      )}
    </div>
  );

  return (
    <div className="grid min-w-0 gap-4">
      {header ? header(actions) : <div className="flex min-w-0 justify-end">{actions}</div>}
      {sheet && (
        <p className="flex min-w-0 flex-wrap items-center gap-2 text-sm">
          <Badge variant={SHEET_VARIANT[sheet.status]}>{sheet.status === "SUBMITTED" && entry.can.decideGoals ? "Waiting for you" : HR_PERF_SHEET_STATUS_LABELS[sheet.status]}</Badge>
          {sheet.note && <span className="min-w-0 break-words text-muted-foreground">{sheet.note}</span>}
        </p>
      )}
      {changing && <p className="rounded-lg border border-border bg-muted/30 px-3 py-2 text-sm">You are proposing a change. The approved goals stay in force until your manager agrees.</p>}
      <SaveProblem state={draft.state} problem={draft.problem} onReload={reload} onTryAgain={draft.flush} />
      <PerfProblem problem={action.problem} stale={action.stale} onReload={reload} />

      <div className="grid min-w-0 grid-cols-1 items-start gap-4 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <div className="grid min-w-0 gap-4">
          {pending && <PendingChange entry={entry} change={pending} busy={action.busy} onDecide={(decision) => (decision === "RETURN" ? setAsking({ change: pending }) : act(`goals/changes/${encodeURIComponent(pending.id)}/decision`, { version: sheet?.version ?? 0, decision, note: "" }, "Change approved"))} onWithdraw={() => act(`goals/changes/${encodeURIComponent(pending.id)}/withdraw`, { version: sheet?.version ?? 0 }, "Change withdrawn")} />}
          <PerfCard title="Goals">
            {goals.length === 0 && <p className="text-sm text-muted-foreground">No goals yet.</p>}
            {found.goals && <p role="alert" className="text-sm text-destructive">{found.goals}</p>}
            <ul className="grid min-w-0 divide-y divide-border">
              {goals.map((g, i) => (
                <GoalRow
                  key={g.id}
                  index={i}
                  goal={g}
                  view={views.get(g.id)}
                  problems={found}
                  editable={canEdit}
                  onWeight={(weight) => setGoals(goals.map((x) => (x.id === g.id ? { ...x, weight } : x)))}
                  onEdit={() => setEditing({ goal: g, isNew: false })}
                  onCheckIn={entry.can.checkIn && !changing && views.has(g.id) ? () => setChecking(views.get(g.id)!) : undefined}
                />
              ))}
            </ul>
          </PerfCard>
        </div>
        <div className="grid min-w-0 gap-4">
          <TotalWeight goals={goals} period={period} editing={canEdit} />
          {entry.can.aiGoalWording && canEdit && <GoalWording entry={entry} goals={goals} onUse={(goal) => setEditing({ goal, isNew: false })} />}
          {[...views.values()].filter((g) => g.linked?.kind === "GOAL").map((g) => (
            <PerfCard key={g.id} title="Company goal" index={2}>
              <p className="break-words text-sm font-medium">{g.linked!.name}</p>
              {g.linked!.owner && <p className="break-words text-xs text-muted-foreground">{`Owner: ${g.linked!.owner}`}</p>}
              {g.linked!.progress !== null && (
                <>
                  <Progress value={g.linked!.progress} aria-label={`Progress of ${g.linked!.name}`} />
                  <p className="text-xs text-muted-foreground">{`${g.linked!.progress}% complete`}</p>
                </>
              )}
            </PerfCard>
          ))}
        </div>
      </div>

      {editing && (
        <HrGoalFormSheet
          entry={entry}
          goal={editing.goal}
          isNew={editing.isNew}
          onClose={() => setEditing(null)}
          onSave={(next) => {
            setGoals(editing.isNew ? [...goals, next] : goals.map((g) => (g.id === next.id ? next : g)));
            setEditing(null);
          }}
          onRemove={() => {
            setGoals(goals.filter((g) => g.id !== editing.goal.id));
            setEditing(null);
          }}
        />
      )}
      {checking && <HrCheckInSheet entry={entry} goal={checking} onClose={() => setChecking(null)} onDone={(next) => { setChecking(null); onEntry(next); }} />}
      {asking === "change" && (
        <PerfTextDialog title="Send the change" description="Your manager sees the goals before and after, with your reason." label="Why the goals should change" action="Send change" busy={action.busy} problem={action.problem} onClose={() => setAsking(null)} onSubmit={(reason) => act("goals/changes", { version: sheet?.version ?? 0, goals, reason }, "Change sent")} />
      )}
      {asking === "return" && (
        <PerfTextDialog title="Send the goals back" label="What should change" action="Send back" busy={action.busy} problem={action.problem} onClose={() => setAsking(null)} onSubmit={(note) => act("goals/decision", { version: sheet?.version ?? 0, decision: "RETURN", note }, "Sent back")} />
      )}
      {asking && typeof asking === "object" && (
        <PerfTextDialog title="Send the change back" label="What should change" action="Send back" busy={action.busy} problem={action.problem} onClose={() => setAsking(null)} onSubmit={(note) => act(`goals/changes/${encodeURIComponent(asking.change.id)}/decision`, { version: sheet?.version ?? 0, decision: "RETURN", note }, "Sent back")} />
      )}
    </div>
  );
}

function GoalRow({ goal: g, view, problems, editable, onWeight, onEdit, onCheckIn, index }: Readonly<{ goal: HrPerfGoal; view?: HrPerfGoalView; problems: Record<string, string>; editable: boolean; onWeight: (next: number) => void; onEdit: () => void; onCheckIn?: () => void; index: number }>) {
  const name = g.title || "Untitled goal";
  const latest = view?.checkIns[0];
  const own = Object.entries(problems).filter(([path]) => path.startsWith(`goals.${g.id}.`));
  return (
    <li {...revealProps(index, "flex min-w-0 flex-wrap items-center gap-3 py-3 first:pt-0 last:pb-0")}>
      <div className="min-w-0 flex-1 basis-48">
        <p className="break-words text-sm font-semibold">{name}</p>
        {g.measure ? <p className="break-words text-xs text-muted-foreground">{g.measure}</p> : <Badge variant="warning">Needs a measure</Badge>}
        {g.dueOn && <p className="text-xs text-muted-foreground">{`Due ${longDay(g.dueOn)}`}</p>}
        <div className="mt-1.5 flex min-w-0 flex-wrap items-center gap-2">
          {g.category && <Badge variant="muted">{g.category}</Badge>}
          {g.link && view?.linked && <Badge variant="secondary">{`Supports: ${view.linked.name}`}</Badge>}
          {g.link && view && !view.linked && <Badge variant="muted">No longer available</Badge>}
          {latest && <Badge variant={latest.status === "ON_TRACK" ? "success" : "warning"}>{`${HR_PERF_CHECK_IN_LABELS[latest.status]}, ${latest.progress}%`}</Badge>}
        </div>
        {own.map(([path, message]) => <p key={path} role="alert" className="text-sm text-destructive">{message}</p>)}
        {view && view.checkIns.length > 0 && (
          <details className="group min-w-0 text-xs">
            <summary className="focus-ring flex min-h-[44px] cursor-pointer items-center gap-1 rounded-sm">
              {`Check-ins (${view.checkIns.length})`}
              <ChevronDown className="h-4 w-4 text-muted-foreground group-open:rotate-180" aria-hidden="true" />
            </summary>
            <ul className="grid gap-1">
              {view.checkIns.map((c) => <li key={c.id} className="break-words text-muted-foreground">{[longDay(c.at), c.by?.name, `${c.progress}%`, HR_PERF_CHECK_IN_LABELS[c.status], c.comment].filter(Boolean).join(" · ")}</li>)}
            </ul>
          </details>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {editable ? (
          <label className="flex items-center gap-1 text-sm">
            <span className="relative"><span className="sr-only">{`Weight for ${name}`}</span></span>
            <Input type="number" inputMode="numeric" min={0} max={100} className="min-h-[44px] w-20" value={g.weight} onChange={(e) => onWeight(Math.min(100, Math.max(0, Math.round(Number(e.target.value) || 0))))} />
            <span aria-hidden="true">%</span>
          </label>
        ) : (
          <span className="text-sm font-semibold tabular-nums">{`${g.weight}%`}</span>
        )}
        {editable && <Button type="button" variant="ghost" className="min-h-[44px]" aria-label={`Edit ${name}`} onClick={onEdit}>Edit</Button>}
        {onCheckIn && <Button type="button" variant="outline" className="min-h-[44px]" aria-label={`Check in on ${name}`} onClick={onCheckIn}>Check in</Button>}
      </div>
    </li>
  );
}

function TotalWeight({ goals, period, editing }: Readonly<{ goals: HrPerfGoal[]; period: { start: string; end: string }; editing: boolean }>) {
  const total = weightTotal(goals);
  const message = weightMessage(goals, period);
  return (
    <PerfCard title="Total weight" index={1}>
      <p className="text-3xl font-extrabold tabular-nums">{`${total}%`}</p>
      <Progress value={Math.min(100, total)} aria-label="Total weight" />
      {/* "Ready to send" only means something to whoever is writing the sheet. */}
      {editing && (
        <p aria-live="polite">
          <Badge variant={message.ready ? "success" : "warning"}>{message.text}</Badge>
        </p>
      )}
    </PerfCard>
  );
}

function Marked({ text }: Readonly<{ text: string }>) {
  return <>{gapParts(text).map((p, i) => (p.gap ? <mark key={i} className="rounded bg-warning/25 px-0.5 text-foreground">{p.text}</mark> : <span key={i}>{p.text}</span>))}</>;
}

/** AI rewrites a vague goal. Nothing changes until the person opens it, fills the gaps and saves. */
function GoalWording({ entry, goals, onUse }: Readonly<{ entry: HrPerfEntryView; goals: HrPerfGoal[]; onUse: (goal: HrPerfGoal) => void }>) {
  const [chosen, setChosen] = useState("");
  const [answer, setAnswer] = useState<{ id: string; text: HrPerfGoalWording } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const titled = goals.filter((g) => g.title.trim() !== "");
  const goal = titled.find((g) => g.id === chosen) ?? titled.find((g) => !g.measure.trim()) ?? titled[0];
  const ask = useMutation({
    mutationFn: (g: HrPerfGoal) => hrPerfApi.goalWording(entry.id, { title: g.title, measure: g.measure, category: g.category }),
    onSuccess: (text, g) => setAnswer({ id: g.id, text }),
    onError: (err: unknown) => setProblem(serverMessage(err, "Could not draft a measure. Try again."))
  });
  const run = () => {
    setProblem(null);
    if (goal) ask.mutate(goal);
  };
  if (!goal) return null;
  const shown = answer?.id === goal.id ? answer.text : null;
  return (
    <AiDraftCard
      title="Make this goal measurable"
      busy={ask.isPending}
      source={shown ? "You fill in the numbers." : undefined}
      onAgain={shown ? run : undefined}
      actions={
        shown ? (
          <Button type="button" variant="outline" className="min-h-[44px]" onClick={() => onUse({ ...goal, title: shown.title, measure: shown.measure })}>
            <Check className="mr-1.5 h-4 w-4" aria-hidden="true" />
            Use this
          </Button>
        ) : (
          <Button type="button" variant="outline" className="min-h-[44px]" disabled={ask.isPending} onClick={run}>{ask.isPending ? "Drafting..." : "Draft a measure"}</Button>
        )
      }
    >
      <select aria-label="Goal to reword" className="focus-ring min-h-[44px] w-full min-w-0 rounded-md border border-input bg-background px-3 text-sm" value={goal.id} onChange={(e) => { setChosen(e.target.value); setProblem(null); }}>
        {titled.map((g) => <option key={g.id} value={g.id}>{g.title}</option>)}
      </select>
      {shown && (
        <div className="min-w-0 break-words">
          <p className="font-semibold"><Marked text={shown.title} /></p>
          <p><Marked text={shown.measure} /></p>
        </div>
      )}
      {problem && <p role="alert" className="text-destructive">{problem}</p>}
    </AiDraftCard>
  );
}

function PendingChange({ entry, change, busy, onDecide, onWithdraw }: Readonly<{ entry: HrPerfEntryView; change: HrPerfGoalChangeView; busy: boolean; onDecide: (decision: "APPROVE" | "RETURN") => void; onWithdraw: () => void }>) {
  const list = (label: string, goals: HrPerfGoal[]) => (
    <div className="min-w-0">
      <h3 className="text-xs font-semibold text-muted-foreground">{label}</h3>
      <ul className="grid gap-1 text-sm">
        {goals.map((g) => <li key={g.id} className="break-words">{`${g.title} · ${g.weight}% · ${g.measure}`}</li>)}
      </ul>
    </div>
  );
  return (
    <PerfCard title="A change is waiting">
      <p className="break-words text-sm">{change.reason}</p>
      <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2">
        {list("Approved now", change.before)}
        {list("Proposed", change.after)}
      </div>
      <div className="flex flex-wrap gap-2">
        {entry.can.decideGoals && (
          <>
            <Button type="button" variant="outline" className="min-h-[44px]" disabled={busy} onClick={() => onDecide("RETURN")}>Send back</Button>
            <Button type="button" className="min-h-[44px]" disabled={busy} onClick={() => onDecide("APPROVE")}>Approve change</Button>
          </>
        )}
        {entry.as === "SELF" && <Button type="button" variant="outline" className="min-h-[44px]" disabled={busy} onClick={onWithdraw}>Withdraw the change</Button>}
      </div>
    </PerfCard>
  );
}
