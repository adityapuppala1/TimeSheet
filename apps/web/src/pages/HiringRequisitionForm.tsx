/**
 * WHAT: /app/hiring/requisitions/new and /:id/edit. Role, who you need, job description, with "Who will approve"
 * beside them. No hr:* key: the server decides who may raise one.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { FilePlus2 } from "lucide-react";
import { useMemo, useRef, useState, type ReactNode } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router";
import { hrPayCurrencies, hrPayRangeSchema, type HrPayCurrency, type HrRequisitionOptions, type HrRequisitionView } from "@timesheet/shared";
import { HrApprovalPathCard } from "../components/hiring/HrApprovalPathCard";
import { HrJobDescription } from "../components/hiring/HrJobDescription";
import { HrSkillsInput } from "../components/hiring/HrSkillsInput";
import { HrConfirmDialog, HrField, HrLoadError, HrReadOnlyNote, HR_CARD_CLASS, HR_SELECT_CLASS } from "../components/people/hr-org-ui";
import { HrSearchPicker } from "../components/people/HrSearchPicker";
import { HrPageHeader } from "../components/people/ui";
import { Button } from "../components/ui/button";
import { Input } from "../components/ui/input";
import { Skeleton } from "../components/ui/skeleton";
import { Textarea } from "../components/ui/textarea";
import { toast } from "../components/ui/toaster";
import { useDebouncedValue } from "../hooks/use-debounced-value";
import { useUnsavedGuard } from "../hooks/use-unsaved-guard";
import { EMPLOYMENT_TYPE_OPTIONS } from "../lib/employment-type";
import { daysWord } from "../lib/hr-positions";
import { emptyRequisitionDraft, jobDraftInput, parseRequisitionDraft, pathInput, toRequisitionDraft, withPosition, type RequisitionDraft } from "../lib/hr-requisitions";
import { wholeAmount } from "../lib/hr-offers";
import { refusalCode } from "../lib/hr-interviews";
import { serverMessage } from "../lib/payroll";
import { HR_REQUISITIONS_KEY, hrRequisitionsApi, refreshHiring } from "../services/hr-positions-api";
import { useAuthStore } from "../store/auth";
import { ActionBar } from "../components/phone/hire/HireActs";

const LIST = "/app/hiring/requisitions";
const search = async (q: string) => (await hrRequisitionsApi.people(q)).map((p) => ({ id: p.id, name: p.name }));

/** The saved request, or a blank one with the asked-for position filled in. */
function startingDraft(me: { id: string; name: string } | null, options: HrRequisitionOptions, existing: HrRequisitionView | undefined, positionId: string): RequisitionDraft {
  if (existing) return toRequisitionDraft(existing);
  const blank = emptyRequisitionDraft(me);
  return options.positions.some((p) => p.id === positionId) ? withPosition(blank, options.positions, positionId) : blank;
}

export function HiringRequisitionFormPage() {
  const { id } = useParams();
  const [params] = useSearchParams();
  const user = useAuthStore((s) => s.user);
  const options = useQuery({ queryKey: [...HR_REQUISITIONS_KEY, "options"], queryFn: hrRequisitionsApi.options, retry: false, refetchOnWindowFocus: false });
  const existing = useQuery({ queryKey: [...HR_REQUISITIONS_KEY, "view", id], queryFn: () => hrRequisitionsApi.get(id!), enabled: Boolean(id), retry: false, refetchOnWindowFocus: false, refetchOnMount: "always" });
  // Never start from a cached copy: saving would put old values back over a newer edit.
  const loading = options.isLoading || (Boolean(id) && !existing.isFetchedAfterMount);
  const failed = options.isError ? options : null;
  const failedView = id && existing.isError ? existing : null;
  const broken = failed ?? failedView;
  const title = id ? "Edit hiring request" : "New hiring request";
  const me = user ? { id: user.id, name: user.name } : null;
  const ready = options.data && (!id || (existing.data && existing.isFetchedAfterMount));
  const start = ready ? startingDraft(me, options.data!, existing.data, params.get("positionId") ?? "") : null;
  return (
    <div className="grid min-w-0 gap-5">
      <HrPageHeader title={title} icon={FilePlus2} description="Ask for approval to hire." />
      {loading && <Skeleton className="h-96 w-full" />}
      {broken && <HrLoadError error={broken.error} fallback="The form could not be loaded." onRetry={() => broken.refetch()} />}
      {existing.data && !existing.data.can.edit && <HrReadOnlyNote>This request cannot be edited now.</HrReadOnlyNote>}
      {start && options.data && (!existing.data || existing.data.can.edit) && <RequisitionForm key={id ?? "new"} id={id ?? null} start={start} options={options.data} existingPosition={existing.data?.position ?? null} existingRecruiter={existing.data?.recruiter ?? null} existingBudget={existing.data?.budget ?? null} budgetHidden={existing.data?.budgetHidden ?? false} />}
    </div>
  );
}

function Section({ title, children }: Readonly<{ title: string; children: ReactNode }>) {
  return (
    <fieldset className="grid min-w-0 gap-3 sm:grid-cols-2">
      <legend className="mb-2 text-sm font-semibold">{title}</legend>
      {children}
    </fieldset>
  );
}

function RequisitionForm({ id, start, options, existingPosition, existingRecruiter, existingBudget, budgetHidden }: Readonly<{ id: string | null; start: RequisitionDraft; options: HrRequisitionOptions; existingPosition: { id: string; code: string; title: string } | null; existingRecruiter: { id: string; name: string } | null; existingBudget: HrRequisitionView["budget"]; budgetHidden: boolean }>) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [d, setD] = useState(start);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [problem, setProblem] = useState<string | null>(null);
  const [savedId, setSavedId] = useState(id);
  const [budgetStart] = useState(() => ({ currency: existingBudget?.currency ?? options.currency, min: existingBudget ? String(existingBudget.min) : "", max: existingBudget ? String(existingBudget.max) : "" }));
  const [budget, setBudget] = useState(budgetStart);
  const [savedBudget, setSavedBudget] = useState(() => JSON.stringify(budgetStart));
  const budgetBlank = budget.min.trim() === "" && budget.max.trim() === "";
  const budgetDirty = JSON.stringify(budget) !== savedBudget;
  /** undefined keeps what is stored; null clears it. */
  const budgetValue = () => {
    if (budgetHidden || !options.payReady || !budgetDirty) return undefined;
    if (budgetBlank) return null;
    return { currency: budget.currency, min: wholeAmount(budget.min), max: wholeAmount(budget.max) };
  };
  const formRef = useRef<HTMLFormElement>(null);
  const dirtyRef = useRef(false);
  const initial = useMemo(() => JSON.stringify(start), [start]);
  const [baseline, setBaseline] = useState(initial);
  const dirty = JSON.stringify(d) !== baseline || budgetDirty;
  dirtyRef.current = dirty;
  const blocker = useUnsavedGuard(dirtyRef, dirty);

  const set = (patch: Partial<RequisitionDraft>) => setD((now) => ({ ...now, ...patch }));
  const wanted = pathInput(d, savedId);
  const wantedText = useDebouncedValue(wanted ? JSON.stringify(wanted) : "", 400);
  const path = useQuery({ queryKey: [...HR_REQUISITIONS_KEY, "path", wantedText], queryFn: () => hrRequisitionsApi.path(JSON.parse(wantedText)), enabled: wantedText !== "", retry: false });
  const blocked = wanted !== null && path.data?.blocked === true;

  const position = options.positions.find((p) => p.id === d.positionId);
  const keptRecruiter = existingRecruiter && !options.recruiters.some((p) => p.id === existingRecruiter.id) ? existingRecruiter : null;
  const keep = existingPosition && !options.positions.some((p) => p.id === existingPosition.id) ? existingPosition : null;

  const send = useMutation({
    mutationFn: async (submit: boolean) => {
      const range = budgetValue();
      const input = { ...parseRequisitionDraft(d).input!, ...(range === undefined ? {} : { budget: range }) };
      const saved = savedId ? await hrRequisitionsApi.update(savedId, input) : await hrRequisitionsApi.create(input);
      // Kept even if the submit is refused, so a second press does not create another.
      setSavedId(saved.id);
      setBaseline(JSON.stringify(d));
      setSavedBudget(JSON.stringify(budget));
      dirtyRef.current = false;
      if (submit) await hrRequisitionsApi.submit(saved.id);
      return saved.id;
    },
    onSuccess: async (saved, submit) => {
      toast.success(submit ? "Sent for approval" : "Draft saved");
      refreshHiring(qc);
      dirtyRef.current = false;
      await navigate(`${LIST}/${encodeURIComponent(saved)}`);
    },
    onError: (err: unknown) => {
      const message = serverMessage(err, "Could not save. Try again.");
      // Said beside the budget, which is what was refused.
      if (refusalCode(err) === "HR_REQUISITION_BUDGET_HIDDEN") setErrors({ budget: message });
      else setProblem(message);
      refreshHiring(qc);
    }
  });

  const go = (submit: boolean) => {
    const parsed = parseRequisitionDraft(d);
    const next = { ...parsed.errors };
    if (options.positionRequired && !d.positionId) next.positionId = "Choose a position.";
    const range = budgetValue();
    if (range) {
      const checked = hrPayRangeSchema.safeParse(range);
      for (const issue of checked.success ? [] : checked.error.issues) next[`budget.${String(issue.path[0])}`] ??= issue.message;
    }
    setErrors(next);
    setProblem(null);
    if (parsed.input && Object.keys(next).length === 0) {
      send.mutate(submit);
      return;
    }
    setTimeout(() => formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus(), 0);
  };
  const positionHelp = position?.vacantDays === null || !position ? undefined : `Vacant for ${daysWord(position.vacantDays)}`;

  return (
    <div className="grid min-w-0 items-start gap-4 lg:grid-cols-[minmax(0,1fr)_18rem]">
      <form
        ref={formRef}
        noValidate
        className={`${HR_CARD_CLASS} gap-6`}
        onSubmit={(e) => {
          e.preventDefault();
          go(true);
        }}
      >
        <Section title="Role">
          <HrField label="Position" required={options.positionRequired} error={errors.positionId} help={positionHelp}>
            {(p) => (
              <select {...p} className={HR_SELECT_CLASS} value={d.positionId} onChange={(e) => setD((now) => withPosition(now, options.positions, e.target.value))}>
                <option value="">{options.positionRequired ? "Choose a position" : "No position, enter a title"}</option>
                {keep && <option value={keep.id}>{`${keep.code}, ${keep.title}`}</option>}
                {options.positions.map((x) => <option key={x.id} value={x.id}>{`${x.code}, ${x.title}`}</option>)}
              </select>
            )}
          </HrField>
          <HrField label="Title" required error={errors.title}>{(p) => <Input {...p} className="min-h-[44px]" maxLength={120} value={d.title} onChange={(e) => set({ title: e.target.value })} />}</HrField>
          <HrField label="Department" required error={errors.departmentId}>
            {(p) => (
              <select {...p} className={HR_SELECT_CLASS} value={d.departmentId} onChange={(e) => set({ departmentId: e.target.value })}>
                <option value="">Choose a department</option>
                {options.departments.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
              </select>
            )}
          </HrField>
          <HrField label="Site" error={errors.siteId}>
            {(p) => (
              <select {...p} className={HR_SELECT_CLASS} value={d.siteId} onChange={(e) => set({ siteId: e.target.value })}>
                <option value="">No site</option>
                {options.sites.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
              </select>
            )}
          </HrField>
          <HrField label="Openings" required error={errors.openings} help={d.positionId ? "A position has one opening." : undefined}>
            {(p) => <Input {...p} className="min-h-[44px]" type="number" inputMode="numeric" min={1} max={50} disabled={d.positionId !== ""} value={d.openings} onChange={(e) => set({ openings: e.target.value })} />}
          </HrField>
          <HrField label="Employment type" required error={errors.employmentType}>
            {(p) => (
              <select {...p} className={HR_SELECT_CLASS} value={d.employmentType} onChange={(e) => set({ employmentType: e.target.value })}>
                {EMPLOYMENT_TYPE_OPTIONS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              </select>
            )}
          </HrField>
          <HrField label="Hire by" required error={errors.hireBy}>{(p) => <Input {...p} className="min-h-[44px]" type="date" value={d.hireBy} onChange={(e) => set({ hireBy: e.target.value })} />}</HrField>
          <HrField label="Reason" required error={errors.reason}>
            {(p) => (
              <select {...p} className={HR_SELECT_CLASS} value={d.reason} onChange={(e) => set({ reason: e.target.value as RequisitionDraft["reason"] })}>
                <option value="NEW">New role</option>
                <option value="REPLACEMENT">Replacement</option>
              </select>
            )}
          </HrField>
          {d.reason === "REPLACEMENT" && <HrSearchPicker label="Replacing" required searchKey="requisition-people" search={search} value={d.replaces} onChange={(v) => set({ replaces: v })} error={errors.replacesId} />}
        </Section>
        <Section title="Who you need">
          <HrField label="Experience from (years)" required error={errors.experienceMin}>{(p) => <Input {...p} className="min-h-[44px]" type="number" inputMode="numeric" min={0} max={50} value={d.experienceMin} onChange={(e) => set({ experienceMin: e.target.value })} />}</HrField>
          <HrField label="Experience to (years)" error={errors.experienceMax}>{(p) => <Input {...p} className="min-h-[44px]" type="number" inputMode="numeric" min={0} max={50} value={d.experienceMax} onChange={(e) => set({ experienceMax: e.target.value })} />}</HrField>
          <HrSearchPicker label="Hiring manager" required searchKey="requisition-people" search={search} value={d.hiringManager} onChange={(v) => set({ hiringManager: v })} error={errors.hiringManagerId} />
          <HrField label="Recruiter" error={errors.recruiterId} help="Who will run the job. Leave it open to decide later.">
            {(p) => (
              <select {...p} className={HR_SELECT_CLASS} value={d.recruiterId} onChange={(e) => set({ recruiterId: e.target.value })}>
                <option value="">Decide when the job is opened</option>
                {keptRecruiter && <option value={keptRecruiter.id}>{keptRecruiter.name}</option>}
                {options.recruiters.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
              </select>
            )}
          </HrField>
          <div className="min-w-0 sm:col-span-2">
            <HrSkillsInput value={d.skills} onChange={(skills) => set({ skills })} error={errors.skills} />
          </div>
          <div className="min-w-0 sm:col-span-2">
            <HrField label="Why this role is needed" required error={errors.justification}>{(p) => <Textarea {...p} rows={3} maxLength={2000} value={d.justification} onChange={(e) => set({ justification: e.target.value })} />}</HrField>
          </div>
        </Section>
        {budgetHidden && <p className="text-sm text-muted-foreground">A pay range is set for this request. You cannot see it, and saving keeps it.</p>}
        {errors.budget && <p role="alert" className="text-sm text-destructive">{errors.budget}</p>}
        {!budgetHidden && options.payReady && (
          <Section title="Budget for one person, a year (optional)">
            <HrField label="Currency" error={errors["budget.currency"]}>
              {(p) => (
                <select {...p} className={HR_SELECT_CLASS} value={budget.currency} onChange={(e) => setBudget({ ...budget, currency: e.target.value as HrPayCurrency })}>
                  {hrPayCurrencies.map((c) => <option key={c} value={c}>{c}</option>)}
                </select>
              )}
            </HrField>
            <span aria-hidden="true" className="hidden sm:block" />
            <HrField label="Lowest" error={errors["budget.min"]}>{(p) => <Input {...p} className="min-h-[44px]" inputMode="numeric" autoComplete="off" value={budget.min} onChange={(e) => setBudget({ ...budget, min: e.target.value })} />}</HrField>
            <HrField label="Highest" error={errors["budget.max"]}>{(p) => <Input {...p} className="min-h-[44px]" inputMode="numeric" autoComplete="off" value={budget.max} onChange={(e) => setBudget({ ...budget, max: e.target.value })} />}</HrField>
          </Section>
        )}
        <HrJobDescription value={d.description} onChange={(description) => set({ description })} aiDraft={options.aiDraft} draftInput={jobDraftInput(d)} error={errors.description} />
        {problem && <p role="alert" className="text-sm text-destructive">{problem}</p>}
        <ActionBar className="flex min-w-0 flex-wrap justify-end gap-2 border-t border-border pt-3">
          <Button asChild variant="ghost" className="min-h-[44px]">
            <Link to={LIST}>Cancel</Link>
          </Button>
          <Button type="button" variant="outline" className="min-h-[44px]" disabled={send.isPending} onClick={() => go(false)}>Save draft</Button>
          <Button type="submit" className="min-h-[44px]" disabled={send.isPending || blocked}>{send.isPending ? "Saving..." : "Submit for approval"}</Button>
        </ActionBar>
      </form>
      <HrApprovalPathCard ready={wanted !== null} path={path} />
      <HrConfirmDialog
        open={blocker.state === "blocked"}
        title="Leave without saving?"
        body="What you changed here will be lost."
        action="Leave"
        onClose={() => blocker.reset?.()}
        onConfirm={() => blocker.proceed?.()}
      />
    </div>
  );
}
