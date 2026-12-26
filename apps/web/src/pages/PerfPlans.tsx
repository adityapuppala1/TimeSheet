/** WHAT: /app/people/performance/plans and /plans/:planId. Improvement plans; the server says who sees which. */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ClipboardCheck, Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router";
import {
  HR_IMPROVEMENT_OUTCOME_LABELS,
  HR_IMPROVEMENT_PLAN_STATUS_LABELS,
  HR_PERF_CHECK_IN_LABELS,
  HR_PERF_PAGE_SIZE,
  hrImprovementOutcomes,
  hrImprovementPlanCloseSchema,
  hrImprovementPlanExtendSchema,
  hrImprovementPlanInputSchema,
  hrImprovementPlanNoteSchema,
  hrImprovementPlanStatuses,
  hrPerfCheckInStatuses,
  type HrImprovementPlanInput,
  type HrImprovementPlanStatus,
  type HrImprovementPlanView
} from "@timesheet/shared";
import { HrPager } from "../components/hiring/HrPager";
import { PerfCard, PerfLink, PerfNotFound, PerfProblem, PerfRefreshFailed, useAction } from "../components/performance/HrPerfParts";
import { HrSearchPicker, type Picked } from "../components/people/HrSearchPicker";
import { HrConfirmDialog, HrField, HrLoadError, HrSheetForm, HR_SELECT_CLASS } from "../components/people/hr-org-ui";
import { HrEmptyState, HrPageHeader, revealProps } from "../components/people/ui";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { Input } from "../components/ui/input";
import { Skeleton } from "../components/ui/skeleton";
import { Textarea } from "../components/ui/textarea";
import { toast } from "../components/ui/toaster";
import { todayKey } from "../components/attendance/attendance-ui";
import { addDayKeys } from "../lib/attendance-calendar";
import { newItemId } from "../lib/hr-hiring";
import { goneAsNull } from "../lib/hr-perf";
import { fieldErrors } from "../lib/hr-organisation";
import { longDay } from "../lib/hr-requisitions";
import { HR_PERF_KEY, hrPerfApi, refreshPerf } from "../services/hr-perf-api";
import { useAuthStore } from "../store/auth";

export function PerfPlansPage() {
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const [status, setStatus] = useState<HrImprovementPlanStatus | "">("");
  const [page, setPage] = useState(1);
  const person = params.get("person");
  const [creating, setCreating] = useState(person !== null);
  const list = useQuery({ queryKey: [...HR_PERF_KEY, "plans", status, page], queryFn: () => hrPerfApi.plans({ status: status || undefined, page }), retry: false });
  const add = list.data?.canCreate ? (
    <Button type="button" className="min-h-[44px]" onClick={() => setCreating(true)}>
      <Plus className="mr-1.5 h-4 w-4" aria-hidden="true" />
      New plan
    </Button>
  ) : undefined;
  const close = () => {
    setCreating(false);
    setParams({}, { replace: true });
  };
  return (
    <div className="grid min-w-0 gap-5">
      <HrPageHeader title="Improvement plans" icon={ClipboardCheck} description="Targets, support and review dates for somebody who needs them." actions={add} />
      <select aria-label="Status" className={`${HR_SELECT_CLASS} sm:w-52`} value={status} onChange={(e) => { setStatus(e.target.value as HrImprovementPlanStatus | ""); setPage(1); }}>
        <option value="">All plans</option>
        {hrImprovementPlanStatuses.map((s) => <option key={s} value={s}>{HR_IMPROVEMENT_PLAN_STATUS_LABELS[s]}</option>)}
      </select>
      {list.isLoading && <Skeleton className="h-40 w-full" />}
      {list.isError && <HrLoadError error={list.error} fallback="The plans could not be loaded." onRetry={() => list.refetch()} />}
      {list.data?.items.length === 0 && <HrEmptyState icon={ClipboardCheck} title="No plans" description="Plans you run or may see show up here." />}
      {list.data && list.data.items.length > 0 && (
        <ul className="grid min-w-0 gap-2">
          {list.data.items.map((p, i) => (
            <li key={p.id} {...revealProps(i, "flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-card p-3 shadow-xs")}>
              <div className="min-w-0">
                <p className="break-words text-sm font-medium">{p.person.name}</p>
                <p className="break-words text-xs text-muted-foreground">{[`${longDay(p.startsOn)} to ${longDay(p.endsOn)}`, p.manager && `Manager: ${p.manager.name}`, p.nextReviewOn && `Next review ${longDay(p.nextReviewOn)}`].filter(Boolean).join(" · ")}</p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Badge variant={p.status === "ACTIVE" ? "info" : "muted"}>{p.outcome ? HR_IMPROVEMENT_OUTCOME_LABELS[p.outcome] : HR_IMPROVEMENT_PLAN_STATUS_LABELS[p.status]}</Badge>
                <PerfLink to={`/app/people/performance/plans/${encodeURIComponent(p.id)}`} label={`Open the plan for ${p.person.name}`}>Open</PerfLink>
              </div>
            </li>
          ))}
        </ul>
      )}
      <HrPager page={page} total={list.data?.total ?? 0} size={HR_PERF_PAGE_SIZE} onPage={setPage} />
      {creating && <PlanForm person={person ? { id: person, name: params.get("name") ?? "This person" } : null} saved={null} onClose={close} onDone={(next) => void navigate(`/app/people/performance/plans/${encodeURIComponent(next.id)}`)} />}
    </div>
  );
}

function emptyPlan(): HrImprovementPlanInput {
  const today = todayKey();
  const later = addDayKeys(today, 90);
  const half = addDayKeys(today, 45);
  return { reason: "", targets: [{ id: newItemId(), text: "", dueOn: later }], support: "", reviewDates: [half, later], startsOn: today, endsOn: later };
}

function DateList({ label, dates, onChange, error }: Readonly<{ label: string; dates: string[]; onChange: (next: string[]) => void; error?: string }>) {
  return (
    <fieldset className="grid min-w-0 gap-2">
      <legend className="text-sm font-medium">{label}</legend>
      {dates.map((date, i) => (
        <div key={i} className="flex min-w-0 items-center gap-1">
          <Input type="date" aria-label={`Review date ${i + 1}`} className="min-h-[44px] min-w-0 flex-1" value={date} onChange={(e) => onChange(dates.map((x, at) => (at === i ? e.target.value : x)))} />
          <Button type="button" variant="ghost" className="min-h-[44px] min-w-[44px] px-0" aria-label={`Remove review date ${i + 1}`} disabled={dates.length === 1} onClick={() => onChange(dates.filter((_, at) => at !== i))}>
            <Trash2 className="h-4 w-4" aria-hidden="true" />
          </Button>
        </div>
      ))}
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      <Button type="button" variant="outline" className="min-h-[44px] justify-self-start" disabled={dates.length >= 12} onClick={() => onChange([...dates, ""])}>Add a review date</Button>
    </fieldset>
  );
}

const patchOne = (all: HrImprovementPlanInput["targets"], id: string, patch: object) => all.map((x) => (x.id === id ? { ...x, ...patch } : x));

function PlanForm({ person, saved, onClose, onDone }: Readonly<{ person: Picked | null; saved: HrImprovementPlanView | null; onClose: () => void; onDone: (next: HrImprovementPlanView) => void }>) {
  const qc = useQueryClient();
  // Only hr:config may name a manager; for everybody else the server takes the caller.
  const config = useAuthStore((s) => s.user?.permissions.includes("hr:config") === true);
  const [who, setWho] = useState<Picked | null>(person);
  const [manager, setManager] = useState<Picked | null>(null);
  const [d, setD] = useState<HrImprovementPlanInput>(() => saved?.plan ?? emptyPlan());
  const [tried, setTried] = useState(false);
  const action = useAction();
  // Worked out on every render once a save was tried, so a filled field loses its message.
  const parsed = hrImprovementPlanInputSchema.safeParse(d);
  const errors: Record<string, string> = !tried || parsed.success ? {} : fieldErrors(parsed.error.issues);
  if (tried && !saved && !who) errors.personId = "Choose the person.";
  const set = (patch: Partial<HrImprovementPlanInput>) => setD((now) => ({ ...now, ...patch }));
  const setTarget = (id: string, patch: { text?: string; dueOn?: string }) => setD((now) => ({ ...now, targets: patchOne(now.targets, id, patch) }));
  return (
    <HrSheetForm
      title={saved ? "Edit plan" : "New improvement plan"}
      description="The person sees it only once HR starts it."
      onClose={onClose}
      saving={action.busy}
      problem={action.problem}
      action="Save draft"
      onSubmit={() => {
        setTried(true);
        if (!parsed.success || (!saved && !who)) return;
        action.run(
          () => (saved ? hrPerfApi.savePlan(saved.id, saved.version, parsed.data) : hrPerfApi.createPlan({ personId: who!.id, managerId: manager?.id ?? null, plan: parsed.data })),
          (next) => {
            toast.success("Draft saved");
            refreshPerf(qc);
            onDone(next);
          }
        );
      }}
    >
      {!saved && (
        <>
          <HrSearchPicker label="Person" required value={who} onChange={setWho} search={hrPerfApi.people} searchKey="perf-people" error={errors.personId} />
          {config ? (
            <HrSearchPicker label="Manager for this plan" value={manager} onChange={setManager} search={hrPerfApi.people} searchKey="perf-people" help="Leave empty to use their manager." />
          ) : (
            <p className="text-sm text-muted-foreground">You will be the manager for this plan.</p>
          )}
        </>
      )}
      <HrField label="Why this plan is needed" required error={errors.reason}>{(p) => <Textarea {...p} rows={3} maxLength={2000} value={d.reason} onChange={(e) => set({ reason: e.target.value })} />}</HrField>
      <fieldset className="grid min-w-0 gap-2">
        <legend className="text-sm font-medium">Targets</legend>
        {d.targets.map((t, i) => (
          <div key={t.id} className="grid min-w-0 gap-2 rounded-lg border border-border p-2">
            <HrField label={`Target ${i + 1}`} required error={errors[`targets.${i}.text`]}>{(p) => <Textarea {...p} rows={2} maxLength={500} value={t.text} onChange={(e) => setTarget(t.id, { text: e.target.value })} />}</HrField>
            <HrField label={`Target ${i + 1} due`} required>{(p) => <Input {...p} type="date" className="min-h-[44px]" value={t.dueOn} onChange={(e) => setTarget(t.id, { dueOn: e.target.value })} />}</HrField>
            {d.targets.length > 1 && <Button type="button" variant="ghost" className="min-h-[44px] justify-self-start" onClick={() => set({ targets: d.targets.filter((x) => x.id !== t.id) })}>{`Remove target ${i + 1}`}</Button>}
          </div>
        ))}
        {errors.targets && <p role="alert" className="text-sm text-destructive">{errors.targets}</p>}
        <Button type="button" variant="outline" className="min-h-[44px] justify-self-start" disabled={d.targets.length >= 8} onClick={() => set({ targets: [...d.targets, { id: newItemId(), text: "", dueOn: d.endsOn }] })}>Add a target</Button>
      </fieldset>
      <HrField label="Support the person gets" required error={errors.support}>{(p) => <Textarea {...p} rows={3} maxLength={2000} value={d.support} onChange={(e) => set({ support: e.target.value })} />}</HrField>
      <HrField label="Starts" required error={errors.startsOn}>{(p) => <Input {...p} type="date" className="min-h-[44px]" value={d.startsOn} onChange={(e) => set({ startsOn: e.target.value })} />}</HrField>
      <HrField label="Ends" required error={errors.endsOn}>{(p) => <Input {...p} type="date" className="min-h-[44px]" value={d.endsOn} onChange={(e) => set({ endsOn: e.target.value })} />}</HrField>
      <DateList label="Review dates" dates={d.reviewDates} onChange={(reviewDates) => set({ reviewDates })} error={errors.reviewDates} />
    </HrSheetForm>
  );
}

export function PerfPlanPage() {
  const { planId = "" } = useParams();
  const qc = useQueryClient();
  const key = [...HR_PERF_KEY, "plan", planId];
  const view = useQuery({ queryKey: key, queryFn: () => hrPerfApi.plan(planId).catch(goneAsNull), retry: false, gcTime: 0, refetchOnWindowFocus: false });
  const plan = view.data;
  return (
    <div className="grid min-w-0 gap-4">
      <HrPageHeader title={plan ? `Improvement plan: ${plan.person.name}` : "Improvement plan"} icon={ClipboardCheck} description={plan ? `${longDay(plan.startsOn)} to ${longDay(plan.endsOn)}` : undefined} />
      {view.isLoading && <Skeleton className="h-96 w-full" />}
      {view.isError && !plan && <HrLoadError error={view.error} fallback="The plan could not be loaded." onRetry={() => view.refetch()} />}
      {view.isError && plan && <PerfRefreshFailed onRetry={() => view.refetch()} />}
      {plan === null && <PerfNotFound />}
      {plan && <Plan plan={plan} onPlan={(next) => { qc.setQueryData(key, next); refreshPerf(qc); }} reload={() => view.refetch()} />}
    </div>
  );
}

type Panel = "edit" | "note" | "extend" | "close" | "remove" | null;

function Plan({ plan, onPlan, reload }: Readonly<{ plan: HrImprovementPlanView; onPlan: (next: HrImprovementPlanView) => void; reload: () => unknown }>) {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [panel, setPanel] = useState<Panel>(null);
  const action = useAction();
  const { can } = plan;
  const done = (next: HrImprovementPlanView) => {
    setPanel(null);
    toast.success("Saved");
    onPlan(next);
  };
  const button = (label: string, onClick: () => void, outline = true) => (
    <Button type="button" variant={outline ? "outline" : "default"} className="min-h-[44px]" disabled={action.busy} onClick={onClick}>{label}</Button>
  );
  return (
    <div className="grid min-w-0 gap-4">
      <div className="flex flex-wrap items-center gap-2">
        <Badge variant={plan.status === "ACTIVE" ? "info" : "muted"}>{HR_IMPROVEMENT_PLAN_STATUS_LABELS[plan.status]}</Badge>
        {plan.manager && <span className="text-sm text-muted-foreground">{`Manager: ${plan.manager.name}`}</span>}
        {plan.readAt && <span className="text-sm text-muted-foreground">{`Read by the person on ${longDay(plan.readAt)}`}</span>}
      </div>
      <div className="flex flex-wrap gap-2">
        {can.edit && button("Edit", () => setPanel("edit"))}
        {can.note && button("Add review note", () => setPanel("note"))}
        {can.extend && button("Extend", () => setPanel("extend"))}
        {can.close && button("Close plan", () => setPanel("close"))}
        {can.remove && button("Delete draft", () => setPanel("remove"))}
        {can.start && button("Start plan", () => action.run(() => hrPerfApi.planAct(plan.id, "start", { version: plan.version }), done), false)}
        {can.markRead && button("I have read this", () => action.run(() => hrPerfApi.planAct(plan.id, "read", { version: plan.version }), done), false)}
      </div>
      {can.markRead && <p className="text-xs text-muted-foreground">It means you have read it, not that you agree.</p>}
      <PerfProblem problem={action.problem} stale={action.stale} onReload={reload} />
      <PerfCard title="Why">
        <p className="whitespace-pre-wrap break-words text-sm">{plan.plan.reason}</p>
      </PerfCard>
      <PerfCard title="Targets" index={1}>
        <ul className="grid divide-y divide-border">
          {plan.plan.targets.map((t) => (
            <li key={t.id} className="py-2">
              <p className="whitespace-pre-wrap break-words text-sm">{t.text}</p>
              <p className="text-xs text-muted-foreground">{`Due ${longDay(t.dueOn)}`}</p>
            </li>
          ))}
        </ul>
      </PerfCard>
      <PerfCard title="Support" index={2}>
        <p className="whitespace-pre-wrap break-words text-sm">{plan.plan.support}</p>
      </PerfCard>
      <PerfCard title="Reviews" index={3}>
        <p className="break-words text-sm">{`Review dates: ${plan.plan.reviewDates.map(longDay).join(", ")}`}</p>
        <ul className="grid divide-y divide-border">
          {plan.notes.map((n) => (
            <li key={n.reviewDate} className="py-2">
              <p className="flex flex-wrap items-center gap-2 text-sm font-medium">
                {longDay(n.reviewDate)}
                <Badge variant={n.progress === "ON_TRACK" ? "success" : "warning"}>{HR_PERF_CHECK_IN_LABELS[n.progress]}</Badge>
              </p>
              <p className="whitespace-pre-wrap break-words text-sm">{n.note}</p>
              {n.by && <p className="text-xs text-muted-foreground">{n.by.name}</p>}
            </li>
          ))}
        </ul>
      </PerfCard>
      {plan.outcome && (
        <PerfCard title="Outcome">
          <p className="text-sm font-semibold">{HR_IMPROVEMENT_OUTCOME_LABELS[plan.outcome]}</p>
          <p className="whitespace-pre-wrap break-words text-sm">{plan.outcomeNote}</p>
        </PerfCard>
      )}
      {panel === "edit" && <PlanForm person={null} saved={plan} onClose={() => setPanel(null)} onDone={done} />}
      {panel === "note" && <NoteForm plan={plan} onClose={() => setPanel(null)} onDone={done} />}
      {panel === "extend" && <ExtendForm plan={plan} onClose={() => setPanel(null)} onDone={done} />}
      {panel === "close" && <CloseForm plan={plan} onClose={() => setPanel(null)} onDone={done} />}
      <HrConfirmDialog
        open={panel === "remove"}
        title="Delete this draft?"
        body="The person has not seen it."
        action="Delete draft"
        onClose={() => setPanel(null)}
        onConfirm={() => {
          setPanel(null);
          action.run(
            () => hrPerfApi.removePlan(plan.id, plan.version),
            () => {
              refreshPerf(qc);
              void navigate("/app/people/performance/plans", { replace: true });
            }
          );
        }}
      />
    </div>
  );
}

interface FormProps {
  plan: HrImprovementPlanView;
  onClose: () => void;
  onDone: (next: HrImprovementPlanView) => void;
}

function NoteForm({ plan, onClose, onDone }: Readonly<FormProps>) {
  const open = plan.plan.reviewDates.filter((d) => !plan.notes.some((n) => n.reviewDate === d));
  const [reviewDate, setReviewDate] = useState(open[0] ?? plan.plan.reviewDates[0] ?? "");
  const [progress, setProgress] = useState<(typeof hrPerfCheckInStatuses)[number]>("ON_TRACK");
  const [note, setNote] = useState("");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const action = useAction();
  return (
    <HrSheetForm
      title="Add review note"
      description="The person can read this note."
      onClose={onClose}
      saving={action.busy}
      problem={action.problem}
      action="Add note"
      onSubmit={() => {
        const parsed = hrImprovementPlanNoteSchema.safeParse({ version: plan.version, reviewDate, progress, note });
        setErrors(parsed.success ? {} : fieldErrors(parsed.error.issues));
        if (parsed.success) action.run(() => hrPerfApi.planAct(plan.id, "notes", parsed.data), onDone);
      }}
    >
      <HrField label="Review date" required>
        {(p) => (
          <select {...p} className={HR_SELECT_CLASS} value={reviewDate} onChange={(e) => setReviewDate(e.target.value)}>
            {plan.plan.reviewDates.map((d) => <option key={d} value={d}>{longDay(d)}</option>)}
          </select>
        )}
      </HrField>
      <HrField label="Progress" required>
        {(p) => (
          <select {...p} className={HR_SELECT_CLASS} value={progress} onChange={(e) => setProgress(e.target.value as typeof progress)}>
            {hrPerfCheckInStatuses.map((s) => <option key={s} value={s}>{HR_PERF_CHECK_IN_LABELS[s]}</option>)}
          </select>
        )}
      </HrField>
      <HrField label="What was discussed" required error={errors.note}>{(p) => <Textarea {...p} rows={4} maxLength={2000} value={note} onChange={(e) => setNote(e.target.value)} />}</HrField>
    </HrSheetForm>
  );
}

function ExtendForm({ plan, onClose, onDone }: Readonly<FormProps>) {
  const [endsOn, setEndsOn] = useState(plan.plan.endsOn);
  const [reviewDates, setReviewDates] = useState(plan.plan.reviewDates);
  const [manager, setManager] = useState<Picked | null>(plan.manager ? { id: plan.manager.id, name: plan.manager.name } : null);
  const [reason, setReason] = useState("");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const action = useAction();
  return (
    <HrSheetForm
      title="Extend plan"
      description="Reason, targets and support stay as the person read them."
      onClose={onClose}
      saving={action.busy}
      problem={action.problem}
      action="Extend"
      onSubmit={() => {
        const parsed = hrImprovementPlanExtendSchema.safeParse({ version: plan.version, endsOn, reviewDates, managerId: manager?.id ?? "", reason });
        setErrors(parsed.success ? {} : fieldErrors(parsed.error.issues));
        if (parsed.success) action.run(() => hrPerfApi.planAct(plan.id, "extend", parsed.data), onDone);
      }}
    >
      <HrField label="Ends" required error={errors.endsOn}>{(p) => <Input {...p} type="date" className="min-h-[44px]" value={endsOn} onChange={(e) => setEndsOn(e.target.value)} />}</HrField>
      <DateList label="Review dates" dates={reviewDates} onChange={setReviewDates} error={errors.reviewDates} />
      <HrSearchPicker label="Manager" required value={manager} onChange={setManager} search={hrPerfApi.people} searchKey="perf-people" error={errors.managerId && "Choose the manager."} />
      <HrField label="Reason" required error={errors.reason}>{(p) => <Textarea {...p} rows={3} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} />}</HrField>
    </HrSheetForm>
  );
}

function CloseForm({ plan, onClose, onDone }: Readonly<FormProps>) {
  const [outcome, setOutcome] = useState("");
  const [note, setNote] = useState("");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const action = useAction();
  return (
    <HrSheetForm
      title="Close plan"
      onClose={onClose}
      saving={action.busy}
      problem={action.problem}
      action="Close plan"
      onSubmit={() => {
        const parsed = hrImprovementPlanCloseSchema.safeParse({ version: plan.version, outcome, note });
        setErrors(parsed.success ? {} : fieldErrors(parsed.error.issues));
        if (parsed.success) action.run(() => hrPerfApi.planAct(plan.id, "close", parsed.data), onDone);
      }}
    >
      <HrField label="Outcome" required error={errors.outcome}>
        {(p) => (
          <select {...p} className={HR_SELECT_CLASS} value={outcome} onChange={(e) => setOutcome(e.target.value)}>
            <option value="">Choose</option>
            {hrImprovementOutcomes.map((o) => <option key={o} value={o}>{HR_IMPROVEMENT_OUTCOME_LABELS[o]}</option>)}
          </select>
        )}
      </HrField>
      <HrField label="How it ended" required error={errors.note}>{(p) => <Textarea {...p} rows={4} maxLength={2000} value={note} onChange={(e) => setNote(e.target.value)} />}</HrField>
    </HrSheetForm>
  );
}
