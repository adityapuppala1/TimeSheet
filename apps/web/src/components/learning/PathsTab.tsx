/** Learning paths: courses in order, who gets them by a rule or by name, and how far people are. */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowDown, ArrowUp, Plus, X } from "lucide-react";
import { useEffect, useState } from "react";
import { HR_LEARNING_RULE_LABELS, hrLearningPathAssignSchema, hrLearningPathSchema, hrLearningRuleKinds, type HrLearningCourseList, type HrLearningPathView, type HrLearningRuleKind } from "@timesheet/shared";
import { fieldErrors } from "../../lib/hr-organisation";
import { longDay } from "../../lib/hr-requisitions";
import { runInBackground } from "../../lib/run-in-background";
import { HR_LEARNING_KEY, hrLearningApi } from "../../services/hr-learning-api";
import { HR_TRAINING_KEY, hrTrainingApi } from "../../services/hr-training-api";
import { PlainText } from "../announcements/PlainText";
import { HrProblem } from "../hiring/HrConflict";
import { Load } from "../joining/joining-ui";
import { useHrWrite } from "../joining/use-hr-write";
import { HrConfirmDialog, HrField, HrSheetForm, HR_SELECT_CLASS } from "../people/hr-org-ui";
import { PersonPicker, type PickedPerson } from "../people/PersonPicker";
import { HrEmptyState, HrSheet } from "../people/ui";
import { PersonLine } from "../support/support-ui";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Textarea } from "../ui/textarea";
import { toast } from "../ui/toaster";

const KEY = [...HR_LEARNING_KEY, "paths"] as const;
type Courses = HrLearningCourseList["items"];
const ICON = "h-[44px] w-[44px] shrink-0 p-0";

export function PathsTab({ courses }: Readonly<{ courses: Courses }>) {
  const q = useQuery({ queryKey: KEY, queryFn: hrLearningApi.paths, retry: false });
  const [open, setOpen] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const qc = useQueryClient();
  return (
    <div className="grid min-w-0 gap-3">
      <Button className="min-h-[44px] justify-self-start" onClick={() => setAdding(true)}><Plus className="mr-1.5 h-4 w-4" aria-hidden="true" />New path</Button>
      <Load q={q} fallback="The paths could not be loaded.">
        {({ items }) =>
          items.length === 0 ? (
            <HrEmptyState title="No paths yet" description="A path gives courses one after the other: the next comes when the one before is done." />
          ) : (
            <ul className="grid min-w-0 grid-cols-1 divide-y divide-border rounded-xl border border-border bg-card shadow-xs">
              {items.map((p) => (
                <li key={p.id} className="flex min-w-0 flex-wrap items-center justify-between gap-2 p-3">
                  <button type="button" className="focus-ring grid min-h-[44px] min-w-0 flex-1 basis-60 content-center rounded text-left hover:underline" onClick={() => setOpen(p.id)}>
                    <span className="break-words text-sm font-semibold">{p.title}</span>
                    <span className="break-words text-xs text-muted-foreground">{p.courses.map((c) => c.title).join(", then ")}</span>
                  </button>
                  <p className="text-sm text-muted-foreground">{`${p.counts.active} on it · ${p.counts.done} finished`}</p>
                  {p.archived && <Badge variant="muted">Archived</Badge>}
                </li>
              ))}
            </ul>
          )
        }
      </Load>
      {open !== null && <PathSheet id={open} courses={courses} onClose={() => setOpen(null)} />}
      {adding && <PathForm item={null} courses={courses} onClose={() => setAdding(false)} onSaved={(p) => { setAdding(false); qc.setQueryData([...KEY, p.id], p); setOpen(p.id); }} />}
    </div>
  );
}

function PathSheet({ id, courses, onClose }: Readonly<{ id: string; courses: Courses; onClose: () => void }>) {
  const q = useQuery({ queryKey: [...KEY, id], queryFn: () => hrLearningApi.path(id), retry: false });
  return (
    <HrSheet open onOpenChange={(o) => !o && onClose()} title={q.data?.title ?? "Path"} className="sm:w-[min(42rem,100vw)]">
      <Load q={q} fallback="The path could not be loaded.">{(path) => <PathBody path={path} courses={courses} />}</Load>
    </HrSheet>
  );
}

/** The first courses come in the background after the answer: asked again after these. */
export const ARRIVE_AFTER_MS = [4000, 12_000] as const;
type Ask = { what: "archive" } | { what: "rule"; id: string; name: string } | { what: "person"; id: string; name: string };

function PathBody({ path, courses }: Readonly<{ path: HrLearningPathView; courses: Courses }>) {
  const qc = useQueryClient();
  const write = useHrWrite<HrLearningPathView>();
  const [open, setOpen] = useState<"edit" | "assign" | null>(null);
  const [asked, setAsked] = useState<Ask | null>(null);
  const [assignedAt, setAssignedAt] = useState(0);
  const keep = (next: HrLearningPathView) => {
    qc.setQueryData([...KEY, path.id], next);
    runInBackground(qc.invalidateQueries({ queryKey: KEY, exact: true }));
  };
  const done = (said: string) => (next: HrLearningPathView) => {
    keep(next);
    toast.success(said);
  };
  const reload = () => {
    write.clear();
    runInBackground(qc.invalidateQueries({ queryKey: KEY }));
  };
  useEffect(() => {
    if (!assignedAt) return;
    const timers = ARRIVE_AFTER_MS.map((ms) => setTimeout(() => runInBackground(qc.invalidateQueries({ queryKey: KEY })), ms));
    return () => timers.forEach(clearTimeout);
  }, [assignedAt, qc]);
  const archive = (archived: boolean) => write.run(() => hrLearningApi.archivePath(path.id, path.version, archived), done(archived ? "Archived." : "Back in use."));
  const go = (ask: Ask) => {
    setAsked(null);
    if (ask.what === "archive") return archive(true);
    if (ask.what === "rule") return write.run(() => hrLearningApi.endRule(ask.id), done("Stopped."));
    write.run(() => hrLearningApi.takeBack(ask.id), done("Taken off the path."));
  };
  const words = asked && {
    archive: { title: "Archive this path?", body: "Nobody gets it and nobody is moved on in it. The courses people have stay.", action: "Archive" },
    rule: { title: "Stop giving it by this rule?", body: "Nobody new gets it this way. Who is on the path stays on it.", action: "Stop" },
    person: { title: "Take this person off the path?", body: "They get no further course of it. Courses they have stay in the register.", action: "Take off" }
  }[asked.what];
  return (
    <div className="grid min-w-0 gap-4">
      {path.archived && <div><Badge variant="muted">Archived</Badge></div>}
      {path.summary && <PlainText text={path.summary} />}
      <ol className="grid min-w-0 list-decimal gap-1 pl-5 text-sm">
        {path.courses.map((c) => (
          <li key={c.courseId} className="break-words">
            {c.title}
            <span className="text-muted-foreground">{c.dueDays === null ? " · no due date" : ` · ${c.dueDays} days to do it`}</span>
            {!c.published && <Badge variant="warning" className="ml-2">Not published</Badge>}
          </li>
        ))}
      </ol>
      <div className="flex min-w-0 flex-wrap gap-2">
        {!path.archived && <Button className="min-h-[44px]" onClick={() => setOpen("assign")}>Assign</Button>}
        {!path.archived && <Button variant="outline" className="min-h-[44px]" onClick={() => setOpen("edit")}>Edit</Button>}
        {path.archived ? <Button variant="outline" className="min-h-[44px]" disabled={write.pending} onClick={() => archive(false)}>Use it again</Button> : <Button variant="ghost" className="min-h-[44px]" disabled={write.pending} onClick={() => setAsked({ what: "archive" })}>Archive</Button>}
      </div>
      <HrProblem text={write.problem} onReload={write.conflict ? reload : undefined} />
      {assignedAt > 0 && <p role="status" className="rounded-lg border border-border bg-muted/30 px-3 py-2 text-sm">They are on the path. Their first courses and messages are on the way, so the numbers below change in a moment.</p>}
      {path.rules.length > 0 && (
        <section aria-label="Rules" className="grid min-w-0 gap-1 border-t border-border pt-4">
          <h3 className="text-sm font-semibold">Given by itself to</h3>
          <ul className="grid min-w-0 divide-y divide-border">
            {path.rules.map((r) => {
              const name = r.name ? `${HR_LEARNING_RULE_LABELS[r.kind]}: ${r.name}` : HR_LEARNING_RULE_LABELS[r.kind];
              return (
                <li key={r.id} className="flex min-w-0 flex-wrap items-center justify-between gap-2 py-1">
                  <p className="min-w-0 break-words text-sm">{`${name}, since ${longDay(r.since)}`}</p>
                  <Button variant="ghost" className="min-h-[44px]" aria-label={`Stop: ${name}`} disabled={write.pending} onClick={() => setAsked({ what: "rule", id: r.id, name })}>Stop</Button>
                </li>
              );
            })}
          </ul>
        </section>
      )}
      <section aria-label="People" className="grid min-w-0 gap-1 border-t border-border pt-4">
        <h3 className="text-sm font-semibold">{`People (${path.people.length})`}</h3>
        {path.people.length === 0 && <p className="text-sm text-muted-foreground">Nobody is on it yet.</p>}
        <ul className="grid min-w-0 divide-y divide-border">
          {path.people.map((p) => (
            <li key={p.enrolmentId} className="flex min-w-0 flex-wrap items-center justify-between gap-2 py-1.5">
              <PersonLine person={p.person} sub={p.finishedOn ? `Finished ${longDay(p.finishedOn)}` : `${p.done} of ${p.of} courses done`} />
              {!p.finishedOn && <Button variant="ghost" className="min-h-[44px]" aria-label={`Take ${p.person.name} off the path`} disabled={write.pending} onClick={() => setAsked({ what: "person", id: p.enrolmentId, name: p.person.name })}>Take off</Button>}
            </li>
          ))}
        </ul>
      </section>
      {open === "edit" && <PathForm item={path} courses={courses} onClose={() => setOpen(null)} onSaved={(next) => { setOpen(null); keep(next); }} />}
      {open === "assign" && <AssignPath path={path} onClose={() => setOpen(null)} onSaved={(next) => { setOpen(null); keep(next); setAssignedAt(Date.now()); }} />}
      {asked && words && <HrConfirmDialog open title={words.title} body={words.body} action={words.action} onConfirm={() => go(asked)} onClose={() => setAsked(null)} />}
    </div>
  );
}

function PathForm({ item, courses, onClose, onSaved }: Readonly<{ item: HrLearningPathView | null; courses: Courses; onClose: () => void; onSaved: (p: HrLearningPathView) => void }>) {
  const [title, setTitle] = useState(item?.title ?? "");
  const [summary, setSummary] = useState(item?.summary ?? "");
  const [steps, setSteps] = useState(item?.courses.map((c) => ({ courseId: c.courseId, dueDays: c.dueDays === null ? "" : String(c.dueDays) })) ?? []);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const write = useHrWrite<HrLearningPathView>("Could not save the path. Try again.");
  const titleOf = (id: string) => courses.find((c) => c.id === id)?.title ?? item?.courses.find((c) => c.courseId === id)?.title ?? "A course";
  const choices = courses.filter((c) => !c.archived && c.status !== "NONE" && !steps.some((s) => s.courseId === c.id));
  const move = (at: number, step: -1 | 1) => {
    const next = [...steps];
    [next[at], next[at + step]] = [next[at + step]!, next[at]!];
    setSteps(next);
  };
  const setDays = (i: number, dueDays: string) => setSteps(steps.map((x, at) => (at === i ? { ...x, dueDays } : x)));
  const submit = () => {
    const parsed = hrLearningPathSchema.safeParse({ title, summary, courses: steps.map((s) => ({ courseId: s.courseId, dueDays: s.dueDays.trim() === "" ? null : Number(s.dueDays) })) });
    setErrors(parsed.success ? {} : fieldErrors(parsed.error.issues));
    if (!parsed.success) return write.setProblem("Check the marked fields.");
    write.run(() => (item ? hrLearningApi.savePath(item.id, item.version, parsed.data) : hrLearningApi.createPath(parsed.data)), (next) => {
      toast.success("Saved.");
      onSaved(next);
    });
  };
  return (
    <HrSheetForm title={item ? "Edit the path" : "New path"} onClose={onClose} onSubmit={submit} saving={write.pending} problem={write.problem}>
      <HrField label="Name" required error={errors.title}>{(p) => <Input {...p} className="min-h-[44px]" maxLength={150} value={title} onChange={(e) => setTitle(e.target.value)} />}</HrField>
      <HrField label="Description" error={errors.summary}>{(p) => <Textarea {...p} rows={3} maxLength={2000} value={summary} onChange={(e) => setSummary(e.target.value)} />}</HrField>
      <fieldset className="grid min-w-0 gap-2">
        <legend className="text-sm font-medium">Courses, in order</legend>
        {errors.courses && <p role="alert" className="text-sm text-destructive">{errors.courses}</p>}
        <ol className="grid min-w-0 gap-2">
          {steps.map((s, i) => (
            <li key={s.courseId} className="grid min-w-0 gap-2 rounded-lg border border-border p-2">
              <div className="flex min-w-0 items-center gap-1">
                <p className="min-w-0 flex-1 break-words text-sm font-medium">{`${i + 1}. ${titleOf(s.courseId)}`}</p>
                <Button type="button" variant="ghost" className={ICON} aria-label={`Move ${titleOf(s.courseId)} up`} disabled={i === 0} onClick={() => move(i, -1)}><ArrowUp className="h-4 w-4" aria-hidden="true" /></Button>
                <Button type="button" variant="ghost" className={ICON} aria-label={`Move ${titleOf(s.courseId)} down`} disabled={i === steps.length - 1} onClick={() => move(i, 1)}><ArrowDown className="h-4 w-4" aria-hidden="true" /></Button>
                <Button type="button" variant="ghost" className={ICON} aria-label={`Remove ${titleOf(s.courseId)}`} onClick={() => setSteps(steps.filter((_, at) => at !== i))}><X className="h-4 w-4" aria-hidden="true" /></Button>
              </div>
              <HrField label={`Days for course ${i + 1}`} help="Empty: no due date." error={errors[`courses.${i}.dueDays`]}>{(p) => <Input {...p} type="number" inputMode="numeric" min={1} max={365} className="min-h-[44px] sm:max-w-32" value={s.dueDays} onChange={(e) => setDays(i, e.target.value)} />}</HrField>
            </li>
          ))}
        </ol>
        {steps.length < 30 && (
          <select aria-label="Add a course" className={HR_SELECT_CLASS} value="" onChange={(e) => e.target.value && setSteps([...steps, { courseId: e.target.value, dueDays: "30" }])}>
            <option value="">Add a course</option>
            {choices.map((c) => <option key={c.id} value={c.id}>{c.status === "DRAFT" ? `${c.title} (draft)` : c.title}</option>)}
          </select>
        )}
      </fieldset>
    </HrSheetForm>
  );
}

const PEOPLE_MAX = 200;
function AssignPath({ path, onClose, onSaved }: Readonly<{ path: HrLearningPathView; onClose: () => void; onSaved: (p: HrLearningPathView) => void }>) {
  const [kind, setKind] = useState<"PERSON" | HrLearningRuleKind>("PERSON");
  const [people, setPeople] = useState<PickedPerson[]>([]);
  const [target, setTarget] = useState("");
  const [error, setError] = useState("");
  const options = useQuery({ queryKey: [...HR_TRAINING_KEY, "options"], queryFn: hrTrainingApi.options, retry: false, enabled: kind === "DEPARTMENT" || kind === "DESIGNATION" });
  const write = useHrWrite<HrLearningPathView>("The path was not assigned. Try again.");
  const choices = (kind === "DEPARTMENT" ? options.data?.departments : options.data?.designations) ?? [];
  const inputOf = () => {
    if (kind === "PERSON") return { kind, ids: people.map((p) => p.id) };
    if (kind === "NEW_JOINER") return { kind };
    return { kind, targetId: target };
  };
  const submit = () => {
    const parsed = hrLearningPathAssignSchema.safeParse(inputOf());
    let wrong = "";
    if (!parsed.success) wrong = kind === "PERSON" ? (parsed.error.issues[0]?.message ?? "") : "Choose one.";
    setError(wrong);
    if (!parsed.success) return write.setProblem("Check the marked fields.");
    write.run(() => hrLearningApi.assignPath(path.id, parsed.data), (next) => {
      toast.success("Assigned.");
      onSaved(next);
    });
  };
  return (
    <HrSheetForm title="Assign this path" description={path.title} onClose={onClose} onSubmit={submit} saving={write.pending} problem={write.problem} action="Assign">
      <HrField label="Who gets it?" required>
        {(p) => (
          <select {...p} className={HR_SELECT_CLASS} value={kind} onChange={(e) => { setKind(e.target.value as "PERSON" | HrLearningRuleKind); setTarget(""); setError(""); }}>
            <option value="PERSON">People I choose</option>
            {hrLearningRuleKinds.map((k) => <option key={k} value={k}>{HR_LEARNING_RULE_LABELS[k]}</option>)}
          </select>
        )}
      </HrField>
      {kind === "PERSON" && (
        <div className="grid min-w-0 gap-2">
          {people.length < PEOPLE_MAX && <PersonPicker key={people.length} label="Add a person" required value={null} onChange={(p) => p && !people.some((x) => x.id === p.id) && setPeople([...people, p])} error={error || undefined} />}
          {people.length > 0 && (
            <ul aria-label="Chosen people" className="flex min-w-0 flex-wrap gap-2">
              {people.map((p) => (
                <li key={p.id} className="flex min-w-0 items-center rounded-full border border-border pl-3 text-sm">
                  <span className="min-w-0 break-words">{p.name}</span>
                  <button type="button" className="focus-ring grid h-[44px] w-[44px] place-items-center rounded-full" aria-label={`Remove ${p.name}`} onClick={() => setPeople(people.filter((x) => x.id !== p.id))}><X className="h-4 w-4" aria-hidden="true" /></button>
                </li>
              ))}
            </ul>
          )}
          {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        </div>
      )}
      {(kind === "DEPARTMENT" || kind === "DESIGNATION") && (
        <HrField label={HR_LEARNING_RULE_LABELS[kind]} required error={error || undefined} help="People who join it later get the path too, until you stop this.">
          {(p) => (
            <select {...p} className={HR_SELECT_CLASS} value={target} onChange={(e) => setTarget(e.target.value)}>
              <option value="">Choose one</option>
              {choices.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          )}
        </HrField>
      )}
      {kind === "NEW_JOINER" && <p className="text-sm text-muted-foreground">Everybody whose account is made from now on gets it.</p>}
    </HrSheetForm>
  );
}
