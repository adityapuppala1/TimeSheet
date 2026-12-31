/**
 * WHAT: /app/hiring/offers/new?application= and /:id/edit. Terms, pay and the letter, with the checks and the preview
 * beside them as they are typed. Pay starts empty: nothing is taken from the expected pay or the budget.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CircleCheck, FilePlus2, Plus, Sparkles, Trash2, TriangleAlert } from "lucide-react";
import { useId, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router";
import {
  fillHrLetter,
  formatHrPay,
  HR_LETTER_CHANGE_LABELS,
  HR_LETTER_MAX,
  HR_LETTER_PLACEHOLDER_LABELS,
  hrLetterChanges,
  hrLetterPlaceholders,
  hrPayCurrencies,
  type HrLetterChange,
  type HrLetterValues,
  type HrOfferOptions,
  type HrPayCurrency
} from "@timesheet/shared";
import { payText } from "../lib/hr-pay-text";
import { HrProblem } from "../components/hiring/HrConflict";
import { HrCard } from "../components/hiring/HrCandidateCards";
import { HrLetterSheet } from "../components/hiring/HrLetter";
import { HrConfirmDialog, HrField, HrLoadError, HrReadOnlyNote, HR_CARD_CLASS, HR_SELECT_CLASS } from "../components/people/hr-org-ui";
import { HrSearchPicker } from "../components/people/HrSearchPicker";
import { HrPageHeader } from "../components/people/ui";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { Checkbox } from "../components/ui/checkbox";
import { Enter } from "../components/ui/enter";
import { Input } from "../components/ui/input";
import { Label } from "../components/ui/label";
import { Skeleton } from "../components/ui/skeleton";
import { Textarea } from "../components/ui/textarea";
import { toast } from "../components/ui/toaster";
import { useUnsavedGuard } from "../hooks/use-unsaved-guard";
import { EMPLOYMENT_TYPE_OPTIONS } from "../lib/employment-type";
import { refusalCode } from "../lib/hr-interviews";
import { draftTotal, letterTextRefusal, liveChecks, parseOffer, payOf, type OfferDraft, type PayLineDraft } from "../lib/hr-offers";
import { serverMessage } from "../lib/payroll";
import { HR_HIRING_KEY, hrHiringApi, refreshRecruiting } from "../services/hr-hiring-api";
import { HR_OFFERS_KEY, hrOffersApi } from "../services/hr-offers-api";
import { useAuthStore } from "../store/auth";
import { offerKey } from "./HiringOffer";
import { ActionBar } from "../components/phone/hire/HireActs";

const PLACEHOLDERS = hrLetterPlaceholders.map((x) => `{{${x}}}`).join(" ");
const PLACEHOLDER_HELP = `Placeholders: ${PLACEHOLDERS}`;

const searchPeople = async (q: string) => (await hrOffersApi.people(q)).map((p) => ({ id: p.id, name: p.name }));

interface Start {
  draft: OfferDraft;
  applicationId: string;
  offerId: string | null;
  seen: number;
  code: string;
}

const emptyLines = (): PayLineDraft[] => [{ label: "Basic", amount: "", basic: true }];

function newStart(options: HrOfferOptions, applicationId: string): Start {
  const s = options.suggested;
  const gradeId = options.designations.find((d) => d.name === s.designation)?.gradeId ?? "";
  const draft: OfferDraft = {
    letterName: s.letterName,
    designation: s.designation,
    gradeId,
    joiningDate: "",
    siteId: s.siteId ?? "",
    manager: s.manager,
    employmentType: s.employmentType,
    contractEndsOn: "",
    expiresOn: s.expiresOn,
    currency: options.currency,
    lines: emptyLines(),
    letter: options.templates[0]?.body ?? ""
  };
  return { draft, applicationId, offerId: null, seen: 0, code: "" };
}

export function HiringOfferFormPage() {
  const { id } = useParams();
  const [params] = useSearchParams();
  const fromQuery = params.get("application") ?? "";
  const fresh = { retry: false, refetchOnWindowFocus: false, refetchOnMount: "always" } as const;
  const offer = useQuery({ queryKey: offerKey(id ?? ""), queryFn: () => hrOffersApi.offer(id!), enabled: Boolean(id), ...fresh });
  const editable = Boolean(offer.data?.can.edit);
  const pay = useQuery({ queryKey: [...offerKey(id ?? ""), "pay", "edit"], queryFn: () => hrOffersApi.pay(id!), enabled: editable, ...fresh });
  const letter = useQuery({ queryKey: [...offerKey(id ?? ""), "letter", "edit"], queryFn: () => hrOffersApi.letter(id!), enabled: editable, ...fresh });
  const applicationId = id ? (offer.data?.applicationId ?? "") : fromQuery;
  const options = useQuery({ queryKey: [...HR_OFFERS_KEY, "options", applicationId], queryFn: () => hrOffersApi.offerOptions(applicationId), enabled: applicationId !== "", ...fresh });
  // For the heading only. Someone who may not read the application still gets the form.
  const application = useQuery({ queryKey: [...HR_HIRING_KEY, "application", applicationId], queryFn: () => hrHiringApi.application(applicationId), enabled: applicationId !== "", retry: false });

  const broken = [offer, pay, letter, options].find((q) => q.isError);
  const ready = options.isFetchedAfterMount && options.data && (!id || (offer.isFetchedAfterMount && pay.isFetchedAfterMount && letter.isFetchedAfterMount && pay.data && letter.data && offer.data));
  const start = ready ? makeStart() : null;

  function makeStart(): Start {
    if (!id) return newStart(options.data!, applicationId);
    const o = offer.data!;
    const p = pay.data!;
    return {
      applicationId,
      offerId: o.id,
      seen: o.seen,
      code: o.code,
      draft: {
        letterName: o.letterName,
        designation: o.designation,
        gradeId: o.grade?.id ?? "",
        joiningDate: o.joiningDate,
        siteId: o.site?.id ?? "",
        manager: o.manager ? { id: o.manager.id, name: o.manager.name } : null,
        employmentType: o.employmentType,
        contractEndsOn: o.contractEndsOn ?? "",
        expiresOn: o.expiresOn,
        currency: p.pay.currency,
        lines: p.pay.lines.map((l) => ({ label: l.label, amount: String(l.amount), basic: l.basic })),
        letter: letter.data!.body ?? ""
      }
    };
  }

  const who = application.data?.name ?? offer.data?.candidateName;
  const title = who ? `Offer for ${who}` : "New offer";
  const description = [application.data?.job.title, offer.data?.code].filter(Boolean).join(" · ");
  return (
    <div className="grid min-w-0 gap-5">
      <HrPageHeader title={title} icon={FilePlus2} description={description || undefined} crumbLabel={offer.data?.code ?? "New offer"} />
      {!id && !fromQuery && <HrReadOnlyNote>Open a candidate and choose "Prepare offer".</HrReadOnlyNote>}
      {broken && <HrLoadError error={broken.error} fallback="The form could not be loaded." onRetry={() => broken.refetch()} />}
      {offer.data && !offer.data.can.edit && <HrReadOnlyNote>This offer cannot be edited now.</HrReadOnlyNote>}
      {!broken && !start && applicationId !== "" && (!offer.data || offer.data.can.edit) && <Skeleton className="h-96 w-full" />}
      {!broken && start && options.data && (
        <OfferForm
          key={`${start.offerId ?? "new"}-${start.seen}`}
          start={start}
          options={options.data}
          department={offer.data?.department.name ?? options.data.suggested.department.name}
          reload={async () => {
            await Promise.all([offer.refetch(), pay.refetch(), letter.refetch()]);
          }}
        />
      )}
    </div>
  );
}

function CheckNote({ ok, text }: Readonly<{ ok: boolean; text: string }>) {
  const Icon = ok ? CircleCheck : TriangleAlert;
  return (
    <p className={`flex min-w-0 items-start gap-2 rounded-lg border px-3 py-2 text-sm ${ok ? "border-success/40 bg-success/10" : "border-warning/40 bg-warning/10"}`}>
      <Icon className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
      <span className="min-w-0 break-words">
        <span className="sr-only">{ok ? "Met: " : "Warning: "}</span>
        {text}
      </span>
    </p>
  );
}

function letterValues(d: OfferDraft, options: HrOfferOptions, extra: { company: string; code: string; department?: string; sender: string }): HrLetterValues {
  // Written the way the server writes them in the letter (hrLetterDay): "11 January 2027".
  const day = (value: string) => (value ? new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", day: "numeric", month: "long", year: "numeric" }).format(new Date(`${value}T12:00:00Z`)) : "");
  const total = draftTotal(d);
  return {
    candidateName: d.letterName,
    // A workspace without a display name has none here; the server puts the organisation's name in.
    companyName: extra.company || "[Company name]",
    offerCode: extra.code,
    letterDate: day(new Intl.DateTimeFormat("en-CA").format(new Date())),
    designation: d.designation,
    department: extra.department ?? "",
    grade: options.grades.find((g) => g.id === d.gradeId)?.name ?? "",
    site: options.sites.find((s) => s.id === d.siteId)?.name ?? "",
    managerName: d.manager?.name ?? "",
    employmentType: EMPLOYMENT_TYPE_OPTIONS.find(([v]) => v === d.employmentType)?.[1] ?? "",
    joiningDate: day(d.joiningDate),
    contractEndDate: day(d.contractEndsOn),
    totalPay: total > 0 ? formatHrPay(total, d.currency) : "",
    offerExpiryDate: day(d.expiresOn),
    senderName: extra.sender
  };
}

function OfferForm({ start, options, department, reload }: Readonly<{ start: Start; options: HrOfferOptions; department: string; reload: () => Promise<unknown> }>) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const listId = useId();
  const sender = useAuthStore((s) => s.user?.name ?? "");
  const company = options.companyName;
  const [d, setD] = useState(start.draft);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [problem, setProblem] = useState<string | null>(null);
  const [stale, setStale] = useState(false);
  const formRef = useRef<HTMLFormElement>(null);
  const initial = useMemo(() => JSON.stringify(start.draft), [start]);
  const dirty = JSON.stringify(d) !== initial;
  const dirtyRef = useRef(false);
  const saved = useRef(false);
  dirtyRef.current = dirty && !saved.current;
  const blocker = useUnsavedGuard(dirtyRef, dirty);
  const set = (patch: Partial<OfferDraft>) => setD((now) => ({ ...now, ...patch }));
  const setLine = (index: number, patch: Partial<PayLineDraft>) => setD((now) => ({ ...now, lines: now.lines.map((l, i) => (i === index ? { ...l, ...patch } : l)) }));
  const fixedTerm = d.employmentType === "CONTRACT" || d.employmentType === "INTERN";

  const save = useMutation({
    mutationFn: () => {
      const input = parseOffer(d).input!;
      return start.offerId ? hrOffersApi.updateOffer(start.offerId, { ...input, seen: start.seen }) : hrOffersApi.createOffer(start.applicationId, input);
    },
    onSuccess: async (next) => {
      toast.success("Draft saved");
      saved.current = true;
      dirtyRef.current = false;
      qc.setQueryData(offerKey(next.id), next);
      refreshRecruiting(qc);
      await navigate(`/app/hiring/offers/${encodeURIComponent(next.id)}`);
    },
    onError: (err: unknown) => {
      setStale(refusalCode(err) === "HR_OFFER_CHANGED");
      const message = serverMessage(err, "Could not save the offer. Try again.");
      if (refusalCode(err) === "HR_OFFER_LETTER_TEXT") showLetterText(message);
      else setProblem(message);
    }
  });
  function showLetterText(message: string) {
    const { field, text } = letterTextRefusal(message);
    if (!field) {
      setProblem(text);
      return;
    }
    setErrors({ [field]: text });
    setProblem("Check the fields marked below.");
    setTimeout(() => formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus(), 0);
  }
  const submit = () => {
    setProblem(null);
    setStale(false);
    const parsed = parseOffer(d);
    const next = { ...parsed.errors };
    if (next.managerId) next.managerId = "Choose the manager.";
    if (options.sites.length > 0 && !d.siteId) next.siteId = "Choose the site.";
    setErrors(next);
    if (parsed.input && Object.keys(next).length === 0) {
      save.mutate();
      return;
    }
    setProblem("Check the fields marked below.");
    setTimeout(() => formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus(), 0);
  };

  const preview = fillHrLetter(d.letter, letterValues(d, options, { company, code: start.code, department, sender }));
  const checks = liveChecks(d, options.minBasicPercent, options.budget);
  const total = draftTotal(d);
  const chooseDesignation = (name: string) => {
    const known = options.designations.find((x) => x.name === name);
    set(known?.gradeId && !d.gradeId ? { designation: name, gradeId: known.gradeId } : { designation: name });
  };

  return (
    <form ref={formRef} noValidate aria-label="Offer" className="grid min-w-0 gap-4" onSubmit={(e) => { e.preventDefault(); submit(); }}>
      <Enter className="grid min-w-0 grid-cols-1 items-start gap-4 lg:grid-cols-2">
        <div className="grid min-w-0 gap-4">
          <HrCard title="Terms">
            <div className="grid min-w-0 gap-3 sm:grid-cols-2">
              <HrField label="Designation" required error={errors.designation}>
                {(p) => <Input {...p} className="min-h-[44px]" list={listId} maxLength={120} value={d.designation} onChange={(e) => chooseDesignation(e.target.value)} />}
              </HrField>
              <datalist id={listId}>{options.designations.map((x) => <option key={x.name} value={x.name} />)}</datalist>
              <HrField label="Grade" error={errors.gradeId}>
                {(p) => (
                  <select {...p} className={HR_SELECT_CLASS} value={d.gradeId} onChange={(e) => set({ gradeId: e.target.value })}>
                    <option value="">No grade</option>
                    {options.grades.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
                  </select>
                )}
              </HrField>
              <HrField label="Joining date" required error={errors.joiningDate}>{(p) => <Input {...p} className="min-h-[44px]" type="date" value={d.joiningDate} onChange={(e) => set({ joiningDate: e.target.value })} />}</HrField>
              <HrField label="Site" required={options.sites.length > 0} error={errors.siteId}>
                {(p) => (
                  <select {...p} className={HR_SELECT_CLASS} value={d.siteId} onChange={(e) => set({ siteId: e.target.value })}>
                    <option value="">{options.sites.length > 0 ? "Choose a site" : "No site"}</option>
                    {options.sites.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                  </select>
                )}
              </HrField>
              <HrSearchPicker label="Manager" required searchKey="offer-people" search={searchPeople} value={d.manager} onChange={(manager) => set({ manager })} error={errors.managerId} />
              <HrField label="Employment type" required error={errors.employmentType}>
                {(p) => (
                  <select {...p} className={HR_SELECT_CLASS} value={d.employmentType} onChange={(e) => set({ employmentType: e.target.value })}>
                    {EMPLOYMENT_TYPE_OPTIONS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                  </select>
                )}
              </HrField>
              {fixedTerm && <HrField label="Contract end date" error={errors.contractEndsOn} help="Optional.">{(p) => <Input {...p} className="min-h-[44px]" type="date" value={d.contractEndsOn} onChange={(e) => set({ contractEndsOn: e.target.value })} />}</HrField>}
              <HrField label="Last day to accept" required error={errors.expiresOn}>{(p) => <Input {...p} className="min-h-[44px]" type="date" value={d.expiresOn} onChange={(e) => set({ expiresOn: e.target.value })} />}</HrField>
              <HrField label="Name in the letter" required error={errors.letterName} help="Latin letters only.">{(p) => <Input {...p} className="min-h-[44px]" maxLength={120} value={d.letterName} onChange={(e) => set({ letterName: e.target.value })} />}</HrField>
            </div>
          </HrCard>
          <HrCard title="Annual pay" action={<Badge variant="info">Restricted</Badge>}>
            <HrField label="Currency" required error={errors["pay.currency"]}>
              {(p) => (
                <select {...p} className={`${HR_SELECT_CLASS} sm:w-40`} value={d.currency} onChange={(e) => set({ currency: e.target.value as HrPayCurrency })}>
                  {hrPayCurrencies.map((c) => <option key={c} value={c}>{c}</option>)}
                </select>
              )}
            </HrField>
            <ul aria-label="Pay lines" className="grid min-w-0 gap-3">
              {d.lines.map((line, i) => (
                <li key={i} className="grid min-w-0 gap-2 border-b border-border pb-3 sm:grid-cols-[minmax(0,1fr)_10rem_auto] sm:items-start">
                  <HrField label="Component" required error={errors[`pay.lines.${i}.label`]}>{(p) => <Input {...p} className="min-h-[44px]" maxLength={60} value={line.label} onChange={(e) => setLine(i, { label: e.target.value })} />}</HrField>
                  <HrField label="Amount a year" required error={errors[`pay.lines.${i}.amount`]}>{(p) => <Input {...p} className="min-h-[44px] tabular-nums" inputMode="numeric" autoComplete="off" value={line.amount} onChange={(e) => setLine(i, { amount: e.target.value })} />}</HrField>
                  <Button type="button" variant="ghost" className="h-11 w-11 self-end p-0" aria-label={`Remove pay line ${i + 1}`} disabled={d.lines.length === 1} onClick={() => set({ lines: d.lines.filter((_, at) => at !== i) })}>
                    <Trash2 className="h-4 w-4" aria-hidden="true" />
                  </Button>
                  <div className="flex min-h-[44px] items-center gap-3 sm:col-span-3">
                    <Checkbox id={`pay-basic-${i}`} checked={line.basic} onCheckedChange={(v) => setLine(i, { basic: v === true })} />
                    <Label htmlFor={`pay-basic-${i}`}>Counts as basic pay or DA</Label>
                  </div>
                </li>
              ))}
            </ul>
            {errors["pay.lines"] && <p role="alert" className="text-sm text-destructive">{errors["pay.lines"]}</p>}
            <Button type="button" variant="outline" className="min-h-[44px] justify-self-start" disabled={d.lines.length >= 20} onClick={() => set({ lines: [...d.lines, { label: "", amount: "", basic: false }] })}>
              <Plus className="mr-1.5 h-4 w-4" aria-hidden="true" />
              Add a line
            </Button>
            <p className="flex justify-between gap-2 text-sm font-semibold">
              <span>Total</span>
              <span className="tabular-nums">{payText(total, payOf(d).currency)}</span>
            </p>
          </HrCard>
          <section aria-label="Offer check" className={HR_CARD_CLASS}>
            <h2 className="text-sm font-semibold">Offer check</h2>
            {preview.missing.length > 0 && <CheckNote ok={false} text={`The letter uses values that are still empty: ${preview.missing.map((m) => HR_LETTER_PLACEHOLDER_LABELS[m]).join(", ")}.`} />}
            {preview.missing.length === 0 && <CheckNote ok text="All required letter fields are filled." />}
            {checks.map((c) => <CheckNote key={c.kind} ok={c.ok} text={c.text} />)}
            <p className="text-xs text-muted-foreground">Compares the offer with your templates and settings. A warning does not stop you.</p>
          </section>
        </div>
        <div className="grid min-w-0 gap-4">
          <HrCard title="Letter preview">
            <HrField label="Change template" help="Choosing one replaces the letter text below.">
              {(p) => (
                <select {...p} className={HR_SELECT_CLASS} value="" onChange={(e) => {
                  const template = options.templates.find((t) => t.id === e.target.value);
                  if (template) set({ letter: template.body });
                }}>
                  <option value="">Choose a template</option>
                  {options.templates.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
                </select>
              )}
            </HrField>
            <HrLetterSheet company={company} parts={preview.parts} pay={{ currency: d.currency, lines: payOf(d).lines.map((l) => ({ ...l, amount: Math.max(0, l.amount) })) }} />
            <p className="text-xs text-muted-foreground">Highlighted text is filled in from the offer.</p>
            <HrField label="Letter text" required error={errors.letter} help={PLACEHOLDER_HELP}>
              {(p) => <Textarea {...p} rows={12} maxLength={HR_LETTER_MAX} value={d.letter} onChange={(e) => set({ letter: e.target.value })} />}
            </HrField>
          </HrCard>
          {options.aiWording && <Wording body={d.letter} onUse={(letter) => set({ letter })} />}
        </div>
      </Enter>
      <HrProblem text={problem} onReload={stale ? () => { saved.current = true; void reload(); } : undefined} />
      <ActionBar className="flex min-w-0 flex-wrap justify-end gap-2">
        <Button asChild variant="ghost" className="min-h-[44px]">
          <Link to={start.offerId ? `/app/hiring/offers/${encodeURIComponent(start.offerId)}` : `/app/hiring/candidates/${encodeURIComponent(start.applicationId)}`}>Cancel</Link>
        </Button>
        <Button type="submit" className="min-h-[44px]" disabled={save.isPending}>{save.isPending ? "Saving..." : "Save draft"}</Button>
      </ActionBar>
      <HrConfirmDialog open={blocker.state === "blocked"} title="Leave without saving?" body="What you changed here will be lost." action="Leave" onClose={() => blocker.reset?.()} onConfirm={() => blocker.proceed?.()} />
    </form>
  );
}

/** A suggested wording of the letter with its placeholders. A person reads it and chooses to use it. */
export function Wording({ body, onUse }: Readonly<{ body: string; onUse: (next: string) => void }>) {
  const [change, setChange] = useState<HrLetterChange>("CLEARER");
  const suggest = useMutation({ mutationFn: () => hrOffersApi.wording({ body, change }) });
  return (
    <section aria-label="Letter wording" className="grid min-w-0 gap-3 rounded-xl border border-primary/30 bg-primary/5 p-3 sm:p-4">
      <h2 className="flex flex-wrap items-center gap-2 text-sm font-semibold">
        <Sparkles className="h-4 w-4 text-primary" aria-hidden="true" />
        Letter wording
        <Badge variant="info">AI draft</Badge>
      </h2>
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <select aria-label="What to improve" className={`${HR_SELECT_CLASS} sm:w-40`} value={change} onChange={(e) => setChange(e.target.value as HrLetterChange)}>
          {hrLetterChanges.map((c) => <option key={c} value={c}>{HR_LETTER_CHANGE_LABELS[c]}</option>)}
        </select>
        <Button type="button" variant="outline" className="min-h-[44px]" disabled={suggest.isPending || !body.trim()} onClick={() => suggest.mutate()}>
          {suggest.isPending && "Thinking..."}
          {!suggest.isPending && (suggest.data ? "Try again" : "Suggest wording")}
        </Button>
      </div>
      {suggest.data && (
        <>
          <p tabIndex={0} className="focus-ring max-h-64 overflow-y-auto whitespace-pre-wrap break-words rounded-md border border-border bg-background p-3 text-sm">{suggest.data.body}</p>
          <Button type="button" variant="outline" className="min-h-[44px] justify-self-start" onClick={() => { onUse(suggest.data.body); suggest.reset(); }}>Use this wording</Button>
        </>
      )}
      <p className="text-xs text-muted-foreground">Works on the text with its placeholders. It never sees a name or an amount. Read it before you use it.</p>
      {suggest.isError && <p role="alert" className="text-sm text-destructive">{serverMessage(suggest.error, "Could not suggest wording. Try again.")}</p>}
    </section>
  );
}
