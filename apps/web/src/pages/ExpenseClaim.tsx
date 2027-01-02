/** WHAT: /app/expenses/new and /app/expenses/:id (mock S.exp). The claim form while it may be edited, else the claim as sent. */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Camera, Check, Receipt, Send } from "lucide-react";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Link, Navigate, useNavigate, useParams, useSearchParams } from "react-router";
import {
  HR_EXPENSE_CHECK_LEVELS,
  HR_EXPENSE_STATUS_LABELS,
  hrExpenseClaimSchema,
  hrExpenseReturnSchema,
  type HrExpenseCheck,
  type HrExpenseClaimInput,
  type HrExpenseClaimView,
  type HrExpenseLineInput,
  type HrExpenseLineView,
  type HrExpenseOptions,
  type HrReceiptFill
} from "@timesheet/shared";
import { HrApprovalPanel } from "../components/people/HrApprovalPanel";
import { HrConfirmDialog, HrField, HrLoadError, HR_SELECT_CLASS } from "../components/people/hr-org-ui";
import { HrPageHeader, revealProps } from "../components/people/ui";
import { PhoneFoot } from "../components/phone/kit";
import { OnDesk, OnPhone } from "../components/phone/me/when";
import { HrExpenseLineSheet } from "../components/support/HrExpenseLineSheet";
import { ScanInto } from "../components/support/ScanInto";
import { ReceiptFill, SupportAiCard, SupportCard, SupportProblem } from "../components/support/support-ui";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { Checkbox } from "../components/ui/checkbox";
import { Input } from "../components/ui/input";
import { Label } from "../components/ui/label";
import { Skeleton } from "../components/ui/skeleton";
import { Textarea } from "../components/ui/textarea";
import { toast } from "../components/ui/toaster";
import { DocumentViewer, type ViewableDocument } from "../components/ui/document-viewer";
import { HR_APPROVER_LABELS } from "../lib/hr-chains";
import { fieldErrors } from "../lib/hr-organisation";
import { EXPENSE_TONES, checkTag, errorCode, errorStatus, lineLabel, money, reasonQuestion, shortDate, todayKey, toLineInput } from "../lib/hr-support";
import { serverMessage } from "../lib/payroll";
import { runInBackground } from "../lib/run-in-background";
import { useExpenseAccess } from "../lib/use-support";
import { HR_EXPENSES_KEY, hrExpensesApi, refreshExpenses } from "../services/hr-expenses-api";
import { buzz } from "../lib/phone-motion";

export function ExpenseClaimPage() {
  const { id } = useParams();
  const [loaded, setLoaded] = useState(0);
  const claim = useQuery({ queryKey: [...HR_EXPENSES_KEY, "claim", id], queryFn: () => hrExpensesApi.claim(id!), enabled: Boolean(id), retry: false });
  const options = useQuery({ queryKey: [...HR_EXPENSES_KEY, "options"], queryFn: hrExpensesApi.options, retry: false });
  const access = useExpenseAccess();
  const [params] = useSearchParams();
  if ((id && claim.isLoading) || options.isLoading) return <Skeleton className="h-64 w-full" />;
  // With the module off a new claim could only be refused after it was typed in.
  if (!id && access.data && !access.data.expenses) return <Navigate to="/app/expenses" replace />;
  if (id && errorStatus(claim.error) === 404) return <p role="alert" className="text-sm">This claim was not found.</p>;
  if (id && (claim.isError || !claim.data)) return <HrLoadError error={claim.error} fallback="The claim could not be loaded." onRetry={() => claim.refetch()} />;
  const reload = async () => {
    await claim.refetch();
    setLoaded((n) => n + 1);
  };
  const view = id ? claim.data! : null;
  if (view && !view.can.edit) return <Sent view={view} reload={reload} />;
  if (options.isError || !options.data) return <HrLoadError error={options.error} fallback="The expense categories could not be loaded." onRetry={() => options.refetch()} />;
  // "Scan a receipt" with a draft open: say first where it goes.
  if (!view && params.get("scan") === "1") return <ScanInto />;
  return <Editor key={`${view?.id ?? "new"}-${loaded}`} view={view} options={options.data} reload={reload} />;
}

type SentBack = Pick<NonNullable<HrExpenseClaimView["returned"]>, "by" | "note">;

/** Who sent the claim back and why: a payer's note, else the approver's who rejected it. */
export function sentBackBy(view: Pick<HrExpenseClaimView, "status" | "returned" | "approval">): SentBack | null {
  if (view.returned) return view.returned;
  const step = view.status === "REJECTED" ? view.approval?.steps.find((s) => s.status === "REJECTED") : undefined;
  return step?.note ? { by: step.person, note: step.note } : null;
}

function returnedLine(r: SentBack): string {
  const who = r.by ? ` by ${r.by.name}` : "";
  return `Sent back${who}: ${r.note}`;
}

function paymentLine(p: NonNullable<HrExpenseClaimView["payment"]>): string {
  if (!p.paidOn) return `Being paid in batch ${p.code}`;
  return [`Paid ${shortDate(p.paidOn)}`, p.reference ? `reference ${p.reference}` : ""].filter(Boolean).join(", ");
}

const receiptCount = (lines: readonly HrExpenseLineView[]) => lines.reduce((n, l) => n + l.receipts.length, 0);

/** Opening a receipt in the viewer, which also downloads it. */
function useReceipt(claimId: string | undefined) {
  const [viewing, setViewing] = useState<ViewableDocument | null>(null);
  return {
    openReceipt: (receiptId: string, name: string) => {
      if (claimId) setViewing({ name, load: () => hrExpensesApi.receipt(claimId, receiptId) });
    },
    receiptViewer: <DocumentViewer document={viewing} onClose={() => setViewing(null)} />
  };
}

interface Draft {
  title: string;
  projectId: string;
  reasons: Record<string, string>;
  billable: Record<string, boolean>;
  rates: Record<string, string>;
}

function Editor({ view, options, reload }: Readonly<{ view: HrExpenseClaimView | null; options: HrExpenseOptions; reload: () => Promise<unknown> }>) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const ids = useId();
  const titleRef = useRef<HTMLInputElement>(null);
  const lines = view?.items ?? [];
  const [draft, setDraft] = useState<Draft>(() => ({
    title: view?.title ?? "",
    projectId: view?.project?.id ?? "",
    reasons: {},
    billable: {},
    rates: Object.fromEntries((view?.rates ?? []).filter((r) => !r.fixed && r.rate).map((r) => [r.currency, r.rate!]))
  }));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [problem, setProblem] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);
  const [editing, setEditing] = useState<{ line: HrExpenseLineView | null; initial?: Partial<HrExpenseLineInput>; scan?: boolean } | null>(null);
  const [params, setParams] = useSearchParams();
  const scanAsked = params.has("scan");
  useEffect(() => {
    if (!scanAsked) return;
    setEditing({ line: null, scan: true });
    // A draft needs a title before its first expense can be saved: it can be changed on the page.
    setDraft((now) => (now.title ? now : { ...now, title: `Receipts, ${shortDate(todayKey())}` }));
    setParams({}, { replace: true });
  }, [scanAsked, setParams]);
  const [confirm, setConfirm] = useState<{ kind: "line"; id: string } | { kind: "claim" } | null>(null);
  const [fill, setFill] = useState<{ lineId: string; value: HrReceiptFill } | null>(null);
  const currency = view?.currency ?? options.currency;
  const billableOf = (l: HrExpenseLineView) => Boolean(draft.projectId) && (draft.billable[l.id] ?? l.billable);
  const current = (l: HrExpenseLineView): HrExpenseLineInput => ({ ...toLineInput(l), reason: draft.reasons[l.id] ?? l.reason, billable: billableOf(l) });

  const input = (next: HrExpenseLineInput[]) => ({
    version: view?.version ?? 0,
    title: draft.title,
    projectId: draft.projectId || null,
    lines: next,
    rates: Object.entries(draft.rates).filter(([code, rate]) => rate.trim() && next.some((l) => l.currency === code)).map(([code, rate]) => ({ currency: code, rate: rate.trim() }))
  });
  const parse = (next: HrExpenseLineInput[]): HrExpenseClaimInput | null => {
    setProblem(null);
    setConflict(false);
    const parsed = hrExpenseClaimSchema.safeParse(input(next));
    if (parsed.success) {
      setErrors({});
      return parsed.data;
    }
    const found = fieldErrors(parsed.error.issues);
    setErrors(found);
    setProblem(Object.values(found)[0] ?? "Check the fields.");
    return null;
  };

  const show = async (next: HrExpenseClaimView) => {
    qc.setQueryData([...HR_EXPENSES_KEY, "claim", next.id], next);
    refreshExpenses(qc);
    if (!view) await navigate(`/app/expenses/${encodeURIComponent(next.id)}`, { replace: true });
  };
  const refused = (err: unknown) => {
    setProblem(serverMessage(err, "Could not save. Try again."));
    setConflict(errorCode(err) === "HR_EXPENSE_CHANGED");
  };
  const work = useMutation({
    mutationFn: async ({ data, then }: { data: HrExpenseClaimInput; then?: (saved: HrExpenseClaimView) => Promise<HrExpenseClaimView>; done: string }) => {
      const saved = view ? await hrExpensesApi.save(view.id, data) : await hrExpensesApi.create(data);
      if (!then) return { next: saved };
      try {
        return { next: await then(saved) };
      } catch (error) {
        // The claim itself is saved: show it, and say what did not work.
        return { next: saved, error };
      }
    },
    onSuccess: async ({ next, error }, { done }) => {
      if (error) refused(error);
      else {
        toast.success(done);
        buzz("done");
        // What was typed is saved now: the server's values are the ones shown and sent from here.
        setDraft((now) => ({ ...now, reasons: {}, billable: {} }));
        setEditing(null);
        setFill(null);
      }
      // A new claim that could not take its file opens all the same, so nothing is typed twice.
      if (error && !view) toast.error(serverMessage(error, "The receipt was not attached. Try again."));
      await show(next);
    },
    onError: refused
  });
  const other = useMutation({
    mutationFn: ({ call }: { call: () => Promise<HrExpenseClaimView> }) => call(),
    onMutate: () => setProblem(null),
    onSuccess: show,
    onError: refused
  });
  const busy = work.isPending || other.isPending;

  const saveDraft = () => {
    const data = parse(lines.map(current));
    if (data) work.mutate({ data, done: "Draft saved" });
  };
  const send = () => {
    const data = parse(lines.map(current));
    if (!data) return;
    if (data.lines.length === 0) return setProblem("Add at least one expense first.");
    work.mutate({ data, then: (saved) => hrExpensesApi.submit(saved.id, saved.version), done: "Sent for approval" });
  };
  const saveLine = (line: HrExpenseLineInput, files: File[]) => {
    const at = lines.findIndex((l) => l.id === line.id);
    const next = lines.map(current);
    if (at < 0) next.push(line);
    else next[at] = line;
    const data = parse(next);
    if (!data) return;
    const attach = async (saved: HrExpenseClaimView) => {
      let latest = saved;
      for (const file of files) latest = await hrExpensesApi.addReceipt(saved.id, line.id, file);
      return latest;
    };
    work.mutate({ data, then: files.length ? attach : undefined, done: "Saved" });
  };
  const startAdd = () => {
    if (!draft.title.trim()) {
      setErrors({ title: "Enter a title." });
      titleRef.current?.focus();
      return;
    }
    setProblem(null);
    setEditing({ line: null });
  };
  const removeLine = (lineId: string) => {
    setConfirm(null);
    const data = parse(lines.filter((l) => l.id !== lineId).map(current));
    if (data) work.mutate({ data, done: "Removed" });
  };
  const removeClaim = () => {
    setConfirm(null);
    if (!view) return;
    runInBackground(
      hrExpensesApi.remove(view.id).then(async () => {
        toast.success("Draft deleted");
        refreshExpenses(qc);
        await navigate("/app/expenses", { replace: true });
      }, refused)
    );
  };
  const read = useMutation({
    mutationFn: ({ lineId, receiptId }: { lineId: string; receiptId: string }) => hrExpensesApi.readReceipt(view!.id, lineId, receiptId),
    onMutate: () => setProblem(null),
    onSuccess: (value, { lineId }) => setFill({ lineId, value }),
    onError: (err: unknown) => setProblem(serverMessage(err, "Could not read the receipt. Try again."))
  });
  const { openReceipt, receiptViewer } = useReceipt(view?.id);

  const filled = (): Partial<HrExpenseLineInput> => {
    const v = fill!.value;
    const note = lines.find((l) => l.id === fill!.lineId)?.note || v.merchant;
    return { ...(v.date ? { date: v.date } : {}), ...(v.amount ? { amount: v.amount } : {}), ...(v.currency ? { currency: v.currency } : {}), note };
  };
  const looksRight = () => {
    const target = lines.find((l) => l.id === fill!.lineId);
    if (target) saveLine({ ...current(target), ...filled() }, []);
  };

  const project = options.projects.find((p) => p.id === draft.projectId);
  const projects = view?.project && !options.projects.some((p) => p.id === view.project!.id) ? [view.project, ...options.projects] : options.projects;
  const allBillable = lines.length > 0 && lines.every(billableOf);
  const someBillable = lines.some(billableOf);
  const needReason = lines.filter((l) => view?.checks.some((c) => c.lineId === l.id && HR_EXPENSE_CHECK_LEVELS[c.code] === "REASON"));
  const whole = view?.checks.filter((c) => c.lineId === null) ?? [];
  const rates = view?.rates ?? [];

  const total = <Total total={view?.total ?? null} currency={currency} receipts={receiptCount(lines)} missing={Boolean(view) && view!.total === null} />;
  const problems = <SupportProblem message={problem} conflict={conflict} onReload={reload} />;
  const back = view && sentBackBy(view);
  const sending = (
    <>
      <Button type="button" variant="outline" className="min-h-[44px]" disabled={busy} onClick={saveDraft}>Save draft</Button>
      {(!view || view.can.submit) && (
        <Button type="button" className="min-h-[44px]" disabled={busy} onClick={send}>
          <Send className="mr-1.5 h-4 w-4" aria-hidden="true" />
          Send for approval
        </Button>
      )}
    </>
  );

  return (
    <div className="grid min-w-0 gap-5">
      {receiptViewer}
      <HrPageHeader title={view ? "Expense claim" : "New expense claim"} icon={Receipt} crumbLabel={view?.code} description="Add receipts and send them for approval." />
      {back && <p role="status" className="break-words rounded-md border border-warning/40 bg-warning/10 p-3 text-sm">{returnedLine(back)}</p>}
      {view?.status === "REJECTED" && !back && <p role="status" className="rounded-md border border-warning/40 bg-warning/10 p-3 text-sm">Sent back. Correct it and send it again.</p>}
      <OnPhone>{total}</OnPhone>
      <div className="grid min-w-0 grid-cols-1 items-start gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <section aria-label="Claim" {...revealProps(0, "grid min-w-0 content-start gap-4 rounded-xl border border-border bg-card p-3 shadow-xs sm:p-4")}>
          <div className="grid min-w-0 gap-3 sm:grid-cols-2">
            <HrField label="Claim title" required error={errors.title}>
              {(p) => <Input {...p} ref={titleRef} className="min-h-[44px]" maxLength={120} value={draft.title} onChange={(e) => setDraft({ ...draft, title: e.target.value })} />}
            </HrField>
            <HrField label="Project" error={errors.projectId}>
              {(p) => (
                <select {...p} className={HR_SELECT_CLASS} value={draft.projectId} onChange={(e) => setDraft({ ...draft, projectId: e.target.value })}>
                  <option value="">No project</option>
                  {projects.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
                </select>
              )}
            </HrField>
          </div>
          <div className="grid min-w-0 gap-2 border-t border-border pt-4">
            <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
              <h2 className="text-sm font-semibold">Receipts</h2>
              <Button type="button" variant="outline" className="min-h-[44px]" disabled={busy} onClick={startAdd}>
                <Camera className="mr-1.5 h-4 w-4" aria-hidden="true" />
                Add receipt
              </Button>
            </div>
            {lines.length === 0 && <p className="text-sm text-muted-foreground">No expenses yet. Add the first receipt.</p>}
            <Lines lines={lines} checks={view?.checks ?? []} options={options} currency={currency}>
              {(line) => (
                <>
                  {line.receipts.map((r) => (
                    <Button key={r.id} type="button" variant="ghost" className="h-auto min-h-[44px] max-w-full whitespace-normal break-all" onClick={() => openReceipt(r.id, r.name)}>{r.name}</Button>
                  ))}
                  {options.readReceipt && line.receipts.length > 0 && !options.categories.find((c) => c.id === line.categoryId)?.health && (
                    <Button type="button" variant="ghost" className="min-h-[44px]" disabled={read.isPending} onClick={() => read.mutate({ lineId: line.id, receiptId: line.receipts[0].id })}>Read from receipt</Button>
                  )}
                  <Button type="button" variant="ghost" className="min-h-[44px]" aria-label={`Change ${line.category.name}, ${shortDate(line.date)}`} disabled={busy} onClick={() => { setProblem(null); setEditing({ line }); }}>Change</Button>
                  <Button type="button" variant="ghost" className="min-h-[44px]" aria-label={`Remove ${line.category.name}, ${shortDate(line.date)}`} disabled={busy} onClick={() => setConfirm({ kind: "line", id: line.id })}>Remove</Button>
                </>
              )}
            </Lines>
          </div>
          {needReason.map((l) => (
            <HrField key={l.id} label={reasonQuestion(view!.checks.filter((c) => c.lineId === l.id), l.category.name)} required>
              {(p) => <Textarea {...p} rows={2} maxLength={500} value={draft.reasons[l.id] ?? l.reason} onChange={(e) => setDraft({ ...draft, reasons: { ...draft.reasons, [l.id]: e.target.value } })} />}
            </HrField>
          ))}
          {rates.length > 0 && (
            <div className="grid min-w-0 gap-3 border-t border-border pt-4 sm:grid-cols-2">
              {rates.map((r) =>
                r.fixed ? (
                  <p key={r.currency} className="text-sm">{`Company rate: 1 ${r.currency} = ${r.rate} ${currency}`}</p>
                ) : (
                  <HrField key={r.currency} label={`Rate: 1 ${r.currency} in ${currency}`} required>
                    {(p) => <Input {...p} inputMode="decimal" className="min-h-[44px] tabular-nums" value={draft.rates[r.currency] ?? ""} onChange={(e) => setDraft({ ...draft, rates: { ...draft.rates, [r.currency]: e.target.value } })} />}
                  </HrField>
                )
              )}
            </div>
          )}
          {currency !== options.currency && <p className="text-xs text-muted-foreground">{`This claim is in ${currency}, so the company's fixed rates and limits do not apply to it.`}</p>}
          {draft.projectId && lines.length > 0 && (
            <div className="flex min-w-0 gap-3 border-t border-border pt-4">
              <Checkbox id={`${ids}-bill`} className="mt-0.5" checked={allBillable || (someBillable && "indeterminate")} onCheckedChange={(v) => setDraft({ ...draft, billable: Object.fromEntries(lines.map((l) => [l.id, v === true])) })} />
              <Label htmlFor={`${ids}-bill`} className="min-w-0 cursor-pointer">
                <span className="block font-semibold">Bill to client</span>
                <span className="block text-xs font-normal text-muted-foreground">{view?.billableTotal && someBillable ? `Adds ${money(view.billableTotal, currency)} to the ${project?.name ?? view.project?.name ?? "project"} project budget.` : `Billed expenses are added to the ${project?.name ?? "project"} budget.`}</span>
              </Label>
            </div>
          )}
          {whole.length > 0 && (
            <ul className="grid gap-1 text-sm">
              {whole.map((c) => <li key={c.code} className="break-words">{c.message}</li>)}
            </ul>
          )}
          <OnDesk>{problems}</OnDesk>
          <div className="flex min-w-0 flex-wrap justify-end gap-2 border-t border-border pt-4 empty:hidden">
            {view?.can.remove && <Button type="button" variant="ghost" className="mr-auto min-h-[44px] text-destructive" disabled={busy} onClick={() => setConfirm({ kind: "claim" })}>Delete draft</Button>}
            <OnDesk>{sending}</OnDesk>
          </div>
        </section>
        <div className="grid min-w-0 content-start gap-4">
          <OnDesk>{total}</OnDesk>
          {fill && (
            <SupportAiCard
              title="Read from your receipt"
              order={2}
              source="Check it before you use it."
              actions={
                <>
                  <Button type="button" className="min-h-[44px]" disabled={busy} onClick={looksRight}>
                    <Check className="mr-1.5 h-4 w-4" aria-hidden="true" />
                    Looks right
                  </Button>
                  <Button type="button" variant="outline" className="min-h-[44px]" onClick={() => setEditing({ line: lines.find((l) => l.id === fill.lineId) ?? null, initial: filled() })}>Edit</Button>
                </>
              }
            >
              <ReceiptFill value={fill.value} />
            </SupportAiCard>
          )}
          {view && lines.length > 0 && <Path view={view} />}
        </div>
      </div>
      <OnPhone>
        {/* The message stands inside the foot: above it, it was half covered. */}
        <PhoneFoot>
          <div className="grid min-w-0 gap-2">
            {problems}
            <div className="grid grid-flow-col auto-cols-fr gap-2">{sending}</div>
          </div>
        </PhoneFoot>
      </OnPhone>
      {editing && (
        <HrExpenseLineSheet
          key={editing.line?.id ?? "new"}
          options={options}
          line={editing.line && (lines.find((l) => l.id === editing.line!.id) ?? editing.line)}
          initial={editing.initial}
          scan={editing.scan}
          currency={currency}
          hasProject={Boolean(draft.projectId)}
          saving={busy}
          problem={problem}
          onClose={() => {
            setEditing(null);
            // A scan that is given up before there is a claim leaves nothing behind: back to the list.
            if (editing.scan && !view) runInBackground(Promise.resolve(navigate("/app/expenses", { replace: true })));
          }}
          onSave={saveLine}
          onRemoveReceipt={(receiptId) => other.mutate({ call: () => hrExpensesApi.removeReceipt(view!.id, receiptId) })}
          claimId={view?.id ?? null}
          onOpenReceipt={openReceipt}
        />
      )}
      <HrConfirmDialog
        open={confirm !== null}
        title={confirm?.kind === "claim" ? "Delete this draft?" : "Remove this expense?"}
        body={confirm?.kind === "claim" ? "Its receipts are deleted with it." : "Its receipts are removed with it."}
        action={confirm?.kind === "claim" ? "Delete" : "Remove"}
        onConfirm={() => (confirm?.kind === "line" ? removeLine(confirm.id) : removeClaim())}
        onClose={() => setConfirm(null)}
      />
    </div>
  );
}

function Lines({ lines, checks, options, currency, children }: Readonly<{ lines: HrExpenseLineView[]; checks: HrExpenseCheck[]; options?: HrExpenseOptions; currency: string; children: (line: HrExpenseLineView) => ReactNode }>) {
  if (lines.length === 0) return null;
  return (
    <div className="grid min-w-0 gap-1">
      <div aria-hidden="true" className="hidden grid-cols-[minmax(0,2fr)_minmax(0,1fr)_minmax(0,1fr)_minmax(0,1.2fr)] gap-2 px-2 text-xs font-medium text-muted-foreground md:grid">
        <span>Expense</span>
        <span>Date</span>
        <span className="text-right">Amount</span>
        <span>Check</span>
      </div>
      <ul className="grid min-w-0 grid-cols-1 gap-2">
        {lines.map((l, i) => {
          const found = checks.filter((c) => c.lineId === l.id);
          const tag = checkTag(found);
          const unit = options?.categories.find((c) => c.id === l.categoryId)?.unit ?? null;
          return (
            <li key={l.id} {...revealProps(i, "grid min-w-0 gap-1 rounded-lg border border-border p-2")}>
              <div className="grid min-w-0 gap-1 md:grid-cols-[minmax(0,2fr)_minmax(0,1fr)_minmax(0,1fr)_minmax(0,1.2fr)] md:items-center md:gap-2">
                <p className="min-w-0 break-words text-sm font-semibold">
                  {lineLabel(l.category.name, l.units, unit)}
                  {l.note && <span className="block text-xs font-normal text-muted-foreground">{l.note}</span>}
                </p>
                <p className="text-sm">{shortDate(l.date)}</p>
                <p className="text-sm tabular-nums md:text-right">
                  {money(l.amount, l.currency)}
                  {l.currency !== currency && l.converted && <span className="block text-xs text-muted-foreground">{money(l.converted, currency)}</span>}
                </p>
                <p className="min-w-0">
                  <Badge variant={tag.tone}>{tag.label}</Badge>
                </p>
              </div>
              {found.map((c) => (
                <p key={c.code} className="break-words text-xs text-muted-foreground">
                  {c.message}
                  {c.other && (
                    <Link to={`/app/expenses/${encodeURIComponent(c.other.id)}`} className="focus-ring ml-1 inline-flex min-h-[44px] items-center underline">{c.other.code}</Link>
                  )}
                </p>
              ))}
              {l.reason && <p className="break-words text-xs">{`Reason: ${l.reason}`}</p>}
              <div className="flex min-w-0 flex-wrap gap-1">{children(l)}</div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function Total({ total, currency, receipts, missing }: Readonly<{ total: string | null; currency: string; receipts: number; missing: boolean }>) {
  return (
    <SupportCard title="Total" order={1}>
      <p className="break-words text-2xl font-black tabular-nums">{missing ? "Rate needed" : money(total ?? "0", currency)}</p>
      <p className="text-xs text-muted-foreground">{`${receipts} ${receipts === 1 ? "receipt" : "receipts"}`}</p>
    </SupportCard>
  );
}

function Path({ view }: Readonly<{ view: HrExpenseClaimView }>) {
  const path = useQuery({ queryKey: [...HR_EXPENSES_KEY, "path", view.id, view.version], queryFn: () => hrExpensesApi.path(view.id), retry: false });
  const asked = path.data?.steps.filter((s) => s.outcome === "ASK" || s.outcome === "FALLBACK") ?? [];
  return (
    <SupportCard title="Who will approve" order={3}>
      {path.isLoading && <Skeleton className="h-16 w-full" />}
      {path.isError && <HrLoadError error={path.error} fallback="The approvers could not be worked out." onRetry={() => path.refetch()} />}
      {path.data?.blocked && <p className="text-sm">Nobody can approve this yet. Ask HR to check the approval chain.</p>}
      <ol className="grid gap-2">
        {asked.map((s, i) => (
          <li key={`${s.approver}-${i}`} className="border-l-2 border-border pl-3">
            <p className="break-words text-sm font-medium">{s.person?.name ?? HR_APPROVER_LABELS[s.approver]}</p>
            <p className="text-xs text-muted-foreground">{s.approver === "REPORTING_MANAGER" ? "Your manager" : HR_APPROVER_LABELS[s.approver]}</p>
          </li>
        ))}
      </ol>
      {asked.length > 0 && <p className="text-xs text-muted-foreground">Another approver may be added when you send it.</p>}
    </SupportCard>
  );
}

function Sent({ view, reload }: Readonly<{ view: HrExpenseClaimView; reload: () => Promise<unknown> }>) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [problem, setProblem] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);
  const [note, setNote] = useState("");
  const [noteError, setNoteError] = useState<string>();
  const { openReceipt, receiptViewer } = useReceipt(view.id);
  const write = useMutation({
    mutationFn: ({ call }: { call: () => Promise<HrExpenseClaimView>; done: string; leaveTo?: string }) => call(),
    onMutate: () => {
      setProblem(null);
      setConflict(false);
    },
    onSuccess: async (next, { done, leaveTo }) => {
      toast.success(done);
      buzz("done");
      if (leaveTo) {
        // A payer may not open a claim that is no longer approved: leave, and do not ask for it again.
        refreshExpenses(qc, next.id);
        return navigate(leaveTo);
      }
      qc.setQueryData([...HR_EXPENSES_KEY, "claim", next.id], next);
      refreshExpenses(qc);
    },
    onError: (err: unknown) => {
      setProblem(serverMessage(err, "Could not save. Try again."));
      setConflict(errorCode(err) === "HR_EXPENSE_CHANGED");
    }
  });
  const sendBack = () => {
    const parsed = hrExpenseReturnSchema.safeParse({ version: view.version, note });
    if (!parsed.success) return setNoteError(parsed.error.issues[0]?.message);
    setNoteError(undefined);
    write.mutate({ call: () => hrExpensesApi.sendBack(view.id, view.version, parsed.data.note), done: "Sent back", leaveTo: "/app/expenses/pay" });
  };
  return (
    <div className="grid min-w-0 gap-5">
      <HrPageHeader
        title={view.title}
        icon={Receipt}
        crumbLabel={view.code}
        description={[view.code, view.person?.name, view.project?.name, view.submittedAt ? `Sent ${shortDate(view.submittedAt)}` : ""].filter(Boolean).join(" · ")}
        actions={<Badge variant={EXPENSE_TONES[view.status]}>{HR_EXPENSE_STATUS_LABELS[view.status]}</Badge>}
      />
      {receiptViewer}
      <SupportProblem message={problem} conflict={conflict} onReload={reload} />
      <OnPhone><Total total={view.total} currency={view.currency} receipts={receiptCount(view.items)} missing={view.total === null} /></OnPhone>
      <div className="grid min-w-0 grid-cols-1 items-start gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <SupportCard title="Receipts">
          <Lines lines={view.items} checks={view.checks} currency={view.currency}>
            {(line) => line.receipts.map((r) => (
              <Button key={r.id} type="button" variant="outline" className="h-auto min-h-[44px] max-w-full whitespace-normal break-all" onClick={() => openReceipt(r.id, r.name)}>{r.name}</Button>
            ))}
          </Lines>
          {view.checks.filter((c) => c.lineId === null).map((c) => <p key={c.code} className="break-words text-sm">{c.message}</p>)}
        </SupportCard>
        <div className="grid min-w-0 content-start gap-4">
          <OnDesk><Total total={view.total} currency={view.currency} receipts={receiptCount(view.items)} missing={view.total === null} /></OnDesk>
          {view.billableTotal && /[1-9]/.test(view.billableTotal) && <p className="text-sm text-muted-foreground">{`${money(view.billableTotal, view.currency)} is billed to the client.`}</p>}
          {view.returned && <p className="break-words text-sm">{returnedLine(view.returned)}</p>}
          {view.payment && <p className="break-words text-sm">{paymentLine(view.payment)}</p>}
          {view.approval && (
            <SupportCard title="Approval" order={2}>
              <HrApprovalPanel approval={view.approval} onSettled={() => refreshExpenses(qc)} />
            </SupportCard>
          )}
          {view.can.withdraw && <Button variant="outline" className="min-h-[44px]" disabled={write.isPending} onClick={() => write.mutate({ call: () => hrExpensesApi.withdraw(view.id, view.version), done: "Back to draft" })}>Withdraw</Button>}
          {view.can.returnToPerson && (
            <SupportCard title="Send back" order={3}>
              <HrField label="What needs to be corrected?" required error={noteError}>{(p) => <Textarea {...p} rows={2} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />}</HrField>
              <Button variant="outline" className="min-h-[44px] justify-self-start" disabled={write.isPending} onClick={sendBack}>Send back</Button>
            </SupportCard>
          )}
          {view.can.remove && (
            <Button
              variant="ghost"
              className="min-h-[44px] text-destructive"
              onClick={() =>
                runInBackground(
                  hrExpensesApi.remove(view.id).then(async () => {
                    refreshExpenses(qc);
                    await navigate("/app/expenses", { replace: true });
                  }, (e: unknown) => setProblem(serverMessage(e, "Could not delete. Try again.")))
                )
              }
            >
              Delete
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}
