/**
 * HR settings, Approval chains: who approves each kind of request and in what order, with a panel that tests the chain
 * on screen (saved or not). Unsaved edits are kept per kind while this sub-page is mounted.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowDown, ArrowUp, FlaskConical, Plus, Save, Trash2 } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import {
  HR_APPROVAL_CHAIN_LABELS,
  HR_CHAIN_MAX_STEPS,
  canConfigureHrms,
  hrApprovalChainKinds,
  hrChainApprovers,
  HR_EXPENSE_CONDITION_LABELS,
  HR_EXPENSE_IN_BUDGET_LABELS,
  hrChainConditions,
  type HrApprovalChainInput,
  type HrApprovalChainKind,
  type HrApprovalChainView
} from "@timesheet/shared";
import { HR_APPROVER_LABELS, HR_CONDITION_LABELS, HR_OUTCOME_LABELS, moveStep, parseChainDraft, toChainDraft, type ChainDraft, type StepDraft } from "../../lib/hr-chains";
import { serverMessage } from "../../lib/payroll";
import { runInBackground } from "../../lib/run-in-background";
import { HR_APPROVAL_CHAINS_KEY, hrApprovalChainsApi } from "../../services/hr-org-api";
import { useAuthStore } from "../../store/auth";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Skeleton } from "../ui/skeleton";
import { Switch } from "../ui/switch";
import { Tabs, TabsContent, TabsTrigger } from "../ui/tabs";
import { toast } from "../ui/toaster";
import { HR_CARD_CLASS, HR_SELECT_CLASS, HrLoadError, HrReadOnlyNote } from "./hr-org-ui";
import { PersonPicker, type PickedPerson } from "./PersonPicker";
import { HrTabsList, revealProps } from "./ui";

/** A goal change is decided by the reviewer, so its chain is not used and has no tab. */
const SHOWN_KINDS = hrApprovalChainKinds.filter((k) => k !== "GOAL_CHANGE");

export function HrApprovalChainsSettings({ readOnly }: Readonly<{ readOnly: boolean }>) {
  const user = useAuthStore((s) => s.user);
  const locked = readOnly || !canConfigureHrms(user);
  const chains = useQuery({ queryKey: HR_APPROVAL_CHAINS_KEY, queryFn: hrApprovalChainsApi.list, refetchOnWindowFocus: false });
  const [kind, setKind] = useState<HrApprovalChainKind>("REQUISITION");
  const [drafts, setDrafts] = useState<Partial<Record<HrApprovalChainKind, ChainDraft>>>({});
  if (chains.isLoading) return <Skeleton className="h-64 w-full" />;
  if (chains.isError) return <HrLoadError error={chains.error} fallback="Approval chains could not be loaded." onRetry={() => chains.refetch()} />;
  const view = chains.data?.find((c) => c.kind === kind);
  return (
    <div className="grid min-w-0 gap-4 motion-safe:animate-fade-in">
      <div className="min-w-0">
                <p className="text-sm text-muted-foreground">Who approves each request, and in what order. The same person is never asked twice, and nobody approves their own request.</p>
      </div>
      {locked && <HrReadOnlyNote>You can see these chains but not change them. Changing them needs the HR configuration permission.</HrReadOnlyNote>}
      <Tabs value={kind} onValueChange={(v) => setKind(v as HrApprovalChainKind)} className="grid min-w-0 gap-4">
        <HrTabsList className="h-auto w-full flex-wrap justify-start sm:w-fit">
          {SHOWN_KINDS.map((k) => (
            <TabsTrigger key={k} value={k} className="min-h-[44px]">
              {HR_APPROVAL_CHAIN_LABELS[k]}
              {drafts[k] && <span className="ml-1" aria-label="unsaved changes">*</span>}
            </TabsTrigger>
          ))}
        </HrTabsList>
        <TabsContent value={kind} className="mt-0">
          {view ? (
            <ChainEditor
              key={kind}
              view={view}
              locked={locked}
              draft={drafts[kind] ?? toChainDraft(view)}
              dirty={Boolean(drafts[kind])}
              onChange={(d) => setDrafts((all) => ({ ...all, [kind]: d }))}
              onSaved={() => setDrafts((all) => ({ ...all, [kind]: undefined }))}
            />
          ) : (
            <p className="text-sm text-muted-foreground">No chain for this kind yet.</p>
          )}
        </TabsContent>
      </Tabs>
    </div>
  );
}

function ChainEditor({ view, draft, dirty, locked, onChange, onSaved }: Readonly<{ view: HrApprovalChainView; draft: ChainDraft; dirty: boolean; locked: boolean; onChange: (d: ChainDraft) => void; onSaved: () => void }>) {
  const qc = useQueryClient();
  const [problem, setProblem] = useState<string | null>(null);
  const [announce, setAnnounce] = useState("");
  const added = useRef(0);
  const focusNext = useRef<string | null>(null);
  const listRef = useRef<HTMLOListElement>(null);
  const label = HR_APPROVAL_CHAIN_LABELS[view.kind];

  // A moved step keeps the keyboard: focus returns to the same button, or to the other one at an end of the list.
  useEffect(() => {
    const wanted = focusNext.current;
    if (!wanted) return;
    focusNext.current = null;
    const buttons = [...(listRef.current?.querySelectorAll<HTMLButtonElement>("button[data-move]") ?? [])];
    const same = buttons.find((b) => b.dataset.move === wanted);
    const other = buttons.find((b) => b.dataset.move?.split("|")[0] === wanted.split("|")[0] && !b.disabled);
    (same && !same.disabled ? same : other)?.focus();
  }, [draft.steps]);

  const save = useMutation({
    mutationFn: (input: HrApprovalChainInput) => hrApprovalChainsApi.save(view.kind, input),
    onSuccess: (saved) => {
      qc.setQueryData<HrApprovalChainView[]>(HR_APPROVAL_CHAINS_KEY, (all) => all?.map((c) => (c.kind === saved.kind ? saved : c)));
      setProblem(null);
      toast.success("Saved");
      onSaved();
      runInBackground(qc.invalidateQueries({ queryKey: HR_APPROVAL_CHAINS_KEY }));
    },
    onError: (err: unknown) => setProblem(serverMessage(err, "Could not save. Try again."))
  });

  const setStep = (uid: string, patch: Partial<StepDraft>) => onChange({ ...draft, steps: draft.steps.map((s) => (s.uid === uid ? { ...s, ...patch } : s)) });
  const move = (index: number, by: -1 | 1) => {
    focusNext.current = `${draft.steps[index].uid}|${by}`;
    setAnnounce(`${HR_APPROVER_LABELS[draft.steps[index].approver]} moved to step ${index + by + 1}`);
    onChange({ ...draft, steps: moveStep(draft.steps, index, by) });
  };
  const addStep = () => {
    added.current += 1;
    onChange({ ...draft, steps: [...draft.steps, { uid: `${view.kind}-new-${added.current}-${draft.steps.length}`, approver: "REPORTING_MANAGER", person: null, condition: "ALWAYS", days: "2" }] });
  };
  const submit = () => {
    const parsed = parseChainDraft(draft);
    setProblem(parsed.problem);
    if (parsed.input) save.mutate(parsed.input);
  };

  return (
    <div className="grid min-w-0 items-start gap-4 xl:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
      <section aria-label={`${label} steps`} className={HR_CARD_CLASS}>
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-semibold">{`${label} steps`}</h3>
          <div className="flex flex-wrap gap-2">
            {!view.inUse && <Badge variant="secondary">Not used yet</Badge>}
            {!view.configured && <Badge variant="secondary">Suggested, not saved</Badge>}
          </div>
        </div>
        {!view.inUse && <p className="text-xs text-muted-foreground">No requests use this chain yet. It is saved for when they do.</p>}
        <ol ref={listRef} className="grid min-w-0 gap-2">
          {draft.steps.map((s, i) => (
            <StepRow key={s.uid} step={s} index={i} total={draft.steps.length} locked={locked} onChange={(patch) => setStep(s.uid, patch)} onMove={(by) => move(i, by)} onRemove={() => onChange({ ...draft, steps: draft.steps.filter((x) => x.uid !== s.uid) })} revealIndex={i} conditionLabels={view.kind === "EXPENSE" ? HR_EXPENSE_CONDITION_LABELS : HR_CONDITION_LABELS} />
          ))}
        </ol>
        <p className="sr-only" aria-live="polite">{announce}</p>
        {!locked && (
          <Button variant="outline" className="min-h-[44px] justify-self-start" disabled={draft.steps.length >= HR_CHAIN_MAX_STEPS} onClick={addStep}>
            <Plus className="mr-1.5 h-4 w-4" aria-hidden="true" />
            Add step
          </Button>
        )}
        {locked ? (
          <p className="text-sm">{`If a step finds nobody: ${draft.fallback?.name ?? "not set"}`}</p>
        ) : (
          <PersonPicker label="If a step finds nobody" required value={draft.fallback} onChange={(fallback) => onChange({ ...draft, fallback })} />
        )}
        {problem && <p role="alert" className="text-sm text-destructive">{problem}</p>}
        {!locked && (
          <div className="flex flex-wrap items-center gap-3">
            <Button className="min-h-[44px]" disabled={save.isPending || (!dirty && view.configured)} onClick={submit}>
              <Save className="mr-2 h-4 w-4" aria-hidden="true" />
              {save.isPending ? "Saving..." : "Save chain"}
            </Button>
            <span role="status" className="text-xs text-muted-foreground">{dirty ? "You have unsaved changes." : ""}</span>
          </div>
        )}
      </section>
      {!locked && <ChainTest kind={view.kind} draft={draft} />}
    </div>
  );
}

function StepRow({ step, index, total, locked, onChange, onMove, onRemove, revealIndex, conditionLabels }: Readonly<{ conditionLabels: typeof HR_CONDITION_LABELS; step: StepDraft; index: number; total: number; locked: boolean; onChange: (patch: Partial<StepDraft>) => void; onMove: (by: -1 | 1) => void; onRemove: () => void; revealIndex: number }>) {
  const id = useId();
  const n = index + 1;
  return (
    <li {...revealProps(revealIndex, "grid min-w-0 gap-3 rounded-lg border border-border p-3")}>
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
        <span className="text-sm font-semibold">{`Step ${n}`}</span>
        {!locked && (
          <div className="flex gap-1">
            <Button variant="ghost" className="min-h-[44px] min-w-[44px] px-0" data-move={`${step.uid}|-1`} aria-label={`Move step ${n} up`} disabled={index === 0} onClick={() => onMove(-1)}>
              <ArrowUp className="h-4 w-4" aria-hidden="true" />
            </Button>
            <Button variant="ghost" className="min-h-[44px] min-w-[44px] px-0" data-move={`${step.uid}|1`} aria-label={`Move step ${n} down`} disabled={index === total - 1} onClick={() => onMove(1)}>
              <ArrowDown className="h-4 w-4" aria-hidden="true" />
            </Button>
            <Button variant="ghost" className="min-h-[44px] min-w-[44px] px-0" aria-label={`Remove step ${n}`} disabled={total === 1} onClick={onRemove}>
              <Trash2 className="h-4 w-4" aria-hidden="true" />
            </Button>
          </div>
        )}
      </div>
      <div className="grid min-w-0 gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_7rem]">
        <div className="grid min-w-0 gap-1.5">
          <Label htmlFor={`${id}-approver`}>Approver</Label>
          <select id={`${id}-approver`} className={HR_SELECT_CLASS} disabled={locked} value={step.approver} onChange={(e) => onChange({ approver: e.target.value as StepDraft["approver"] })}>
            {hrChainApprovers.map((a) => <option key={a} value={a}>{HR_APPROVER_LABELS[a]}</option>)}
          </select>
        </div>
        <div className="grid min-w-0 gap-1.5">
          <Label htmlFor={`${id}-condition`}>When</Label>
          <select id={`${id}-condition`} className={HR_SELECT_CLASS} disabled={locked} value={step.condition} onChange={(e) => onChange({ condition: e.target.value as StepDraft["condition"] })}>
            {hrChainConditions.map((c) => <option key={c} value={c}>{conditionLabels[c]}</option>)}
          </select>
        </div>
        <div className="grid min-w-0 gap-1.5">
          <Label htmlFor={`${id}-days`}>Days to decide</Label>
          <Input id={`${id}-days`} className="min-h-[44px]" inputMode="numeric" maxLength={2} disabled={locked} value={step.days} onChange={(e) => onChange({ days: e.target.value })} />
        </div>
      </div>
      {step.approver === "PERSON" &&
        (locked ? <p className="text-sm">{step.person?.name ?? "No person chosen"}</p> : <PersonPicker label="Person" required value={step.person} onChange={(person) => onChange({ person })} />)}
      <p className="text-xs text-muted-foreground">After these days the step goes to the fallback person.</p>
    </li>
  );
}

function ChainTest({ kind, draft }: Readonly<{ kind: HrApprovalChainKind; draft: ChainDraft }>) {
  const [requester, setRequester] = useState<PickedPerson | null>(null);
  const [inBudget, setInBudget] = useState(true);
  const [problem, setProblem] = useState<string | null>(null);
  const id = useId();
  const test = useMutation({
    mutationFn: (v: { requesterId: string; chain: HrApprovalChainInput }) => hrApprovalChainsApi.test(kind, { requesterId: v.requesterId, inBudget, chain: v.chain }),
    onError: (err: unknown) => setProblem(serverMessage(err, "Could not test. Try again."))
  });
  const run = () => {
    test.reset();
    if (!requester) return setProblem("Choose who raises the request.");
    const parsed = parseChainDraft(draft);
    setProblem(parsed.problem);
    if (parsed.input) test.mutate({ requesterId: requester.id, chain: parsed.input });
  };
  return (
    <section aria-label="Test this chain" className={HR_CARD_CLASS}>
      <h3 className="text-sm font-semibold">Test this chain</h3>
      <p className="text-xs text-muted-foreground">Uses the steps on screen, saved or not. Nothing is sent.</p>
      <PersonPicker label="Raised by" value={requester} onChange={(p) => { setRequester(p); test.reset(); }} />
      <div className="flex min-h-[44px] items-center gap-3">
        <Switch id={`${id}-budget`} checked={inBudget} onCheckedChange={(v) => { setInBudget(v); test.reset(); }} />
        <Label htmlFor={`${id}-budget`}>{kind === "EXPENSE" ? HR_EXPENSE_IN_BUDGET_LABELS.yes : "In budget"}</Label>
      </div>
      <Button variant="outline" className="min-h-[44px] justify-self-start" disabled={test.isPending} onClick={run}>
        <FlaskConical className="mr-1.5 h-4 w-4" aria-hidden="true" />
        {test.isPending ? "Testing..." : "Test"}
      </Button>
      {problem && <p role="alert" className="text-sm text-destructive">{problem}</p>}
      <div aria-live="polite" className="grid min-w-0 gap-2">
        {test.data && (
          <>
            <ol className="grid min-w-0 gap-2">
              {test.data.steps.map((s, i) => (
                <li key={i} {...revealProps(i, "min-w-0 rounded-lg border border-border p-3 text-sm")}>
                  <p className="break-words font-medium">{[`${i + 1}. ${HR_APPROVER_LABELS[s.approver]}`, s.person?.name].filter(Boolean).join(": ")}</p>
                  <p className="text-xs text-muted-foreground">{HR_OUTCOME_LABELS[s.outcome]}</p>
                </li>
              ))}
            </ol>
            {test.data.blocked && <p className="rounded-md border border-warning/40 bg-warning/10 p-3 text-sm">Nobody could decide this request. Choose a different fallback person.</p>}
          </>
        )}
      </div>
    </section>
  );
}
