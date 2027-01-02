/** WHAT: /app/expenses (my claims; every claim for hr:view) and /app/expenses/pay (payers: batches). */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Download, Plus, Receipt, ScanLine, Wallet } from "lucide-react";
import { useId, useState } from "react";
import { Link, Navigate } from "react-router";
import {
  HR_EXPENSE_BATCH_STATUS_LABELS,
  HR_EXPENSE_PAGE_SIZE,
  HR_EXPENSE_STATUS_LABELS,
  hrExpenseBatchCreateSchema,
  hrExpenseBatchPaidSchema,
  hrExpenseStatuses,
  type HrExpenseRow,
  type HrExpenseStatus
} from "@timesheet/shared";
import { PhoneFoot } from "../components/phone/kit";
import { PhoneExpenses } from "../components/phone/me/PhoneExpenses";
import { HrPager } from "../components/hiring/HrPager";
import { HrConfirmDialog, HrField, HrLoadError, HR_SELECT_CLASS } from "../components/people/hr-org-ui";
import { HrEmptyState, HrPageHeader, HrSheet, revealProps } from "../components/people/ui";
import { SupportCard } from "../components/support/support-ui";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { Checkbox } from "../components/ui/checkbox";
import { Input } from "../components/ui/input";
import { Skeleton } from "../components/ui/skeleton";
import { toast } from "../components/ui/toaster";
import { useDebouncedValue } from "../hooks/use-debounced-value";
import { saveBlob } from "../lib/download";
import { monthName, thisMonth } from "../lib/hr-salary";
import { EXPENSE_TONES, money, shortDate, todayKey, totalsByCurrency } from "../lib/hr-support";
import { serverMessage } from "../lib/payroll";
import { runInBackground } from "../lib/run-in-background";
import { usePhoneFrame } from "../lib/phone-look";
import { useSalaryModule } from "../lib/use-hr-salary";
import { useExpenseAccess } from "../lib/use-support";
import { HR_EXPENSES_KEY, hrExpensesApi, refreshExpenses } from "../services/hr-expenses-api";

const BATCH_TONES = { OPEN: "warning", PAID: "success", CANCELLED: "muted" } as const;

export function ExpensesPage() {
  const access = useExpenseAccess();
  const [scope, setScope] = useState<"mine" | "all">("mine");
  const [status, setStatus] = useState<HrExpenseStatus | "">("");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const q = useDebouncedValue(search.trim(), 250);
  const filters = { scope, status: status || undefined, q: q || undefined, page };
  const list = useQuery({ queryKey: [...HR_EXPENSES_KEY, "list", filters], queryFn: () => hrExpensesApi.list(filters), retry: false });
  const phone = usePhoneFrame();
  const a = access.data;
  if (phone) {
    const accessError = access.isError ? { error: access.error, retry: () => access.refetch() } : null;
    const numbers = scope === "all" && a?.seesAll && <Numbers />;
    return <PhoneExpenses {...{ access: a, accessError, scope, setScope, status, setStatus, search, setSearch, page, setPage, list, numbers }} />;
  }
  const actions = (
    <div className="flex min-w-0 flex-wrap gap-2">
      {a?.pays && (
        <Button asChild variant="outline" className="min-h-[44px]">
          <Link to="/app/expenses/pay">
            <Wallet className="mr-1.5 h-4 w-4" aria-hidden="true" />
            Pay expenses
          </Link>
        </Button>
      )}
      {a?.expenses && (
        <Button asChild variant="outline" className="min-h-[44px]">
          <Link to="/app/expenses/new?scan=1">
            <ScanLine className="mr-1.5 h-4 w-4" aria-hidden="true" />
            Scan a receipt
          </Link>
        </Button>
      )}
      {a?.expenses && (
        <Button asChild className="min-h-[44px]">
          <Link to="/app/expenses/new">
            <Plus className="mr-1.5 h-4 w-4" aria-hidden="true" />
            New claim
          </Link>
        </Button>
      )}
    </div>
  );
  return (
    <div className="grid min-w-0 gap-5">
      <HrPageHeader title="My expenses" icon={Receipt} description="Your claims, and where each one stands." actions={actions} />
      {access.isError && <HrLoadError error={access.error} fallback="Expenses could not be loaded." onRetry={() => access.refetch()} />}
      {a && !a.expenses && <p className="rounded-lg border border-border bg-muted/30 px-3 py-2 text-sm text-muted-foreground">New claims are switched off. Claims already made stay here.</p>}
      <div {...revealProps(0, "flex min-w-0 flex-wrap gap-2")}>
        {a?.seesAll && (
          <select aria-label="Whose claims" className={`${HR_SELECT_CLASS} sm:w-44`} value={scope} onChange={(e) => { setScope(e.target.value as "mine" | "all"); setPage(1); }}>
            <option value="mine">My claims</option>
            <option value="all">All claims</option>
          </select>
        )}
        <Input type="search" aria-label="Search claims" placeholder="Search by code or title" className="min-h-[44px] min-w-0 flex-1 basis-48" value={search} onChange={(e) => { setSearch(e.target.value); setPage(1); }} />
        <select aria-label="Status" className={`${HR_SELECT_CLASS} sm:w-52`} value={status} onChange={(e) => { setStatus(e.target.value as HrExpenseStatus | ""); setPage(1); }}>
          <option value="">All statuses</option>
          {hrExpenseStatuses.map((s) => <option key={s} value={s}>{HR_EXPENSE_STATUS_LABELS[s]}</option>)}
        </select>
      </div>
      {scope === "all" && a?.seesAll && <Numbers />}
      {list.isLoading && <Skeleton className="h-40 w-full" />}
      {list.isError && <HrLoadError error={list.error} fallback="The claims could not be loaded." onRetry={() => list.refetch()} />}
      {list.data?.items.length === 0 && <HrEmptyState icon={Receipt} title="No claims here" description="A claim holds your receipts and goes for approval together." />}
      {list.data && list.data.items.length > 0 && (
        <ul className="grid min-w-0 grid-cols-1 gap-2">
          {list.data.items.map((c, i) => (
            <li key={c.id} {...revealProps(i, "min-w-0")}>
              <ClaimLink c={c} showPerson={scope === "all"} />
            </li>
          ))}
        </ul>
      )}
      <HrPager page={page} total={list.data?.total ?? 0} size={HR_EXPENSE_PAGE_SIZE} onPage={setPage} />
    </div>
  );
}

function ClaimLink({ c, showPerson }: Readonly<{ c: HrExpenseRow; showPerson: boolean }>) {
  return (
    <Link to={`/app/expenses/${encodeURIComponent(c.id)}`} className="focus-ring grid min-h-[44px] min-w-0 gap-2 rounded-xl border border-border bg-card p-3 shadow-xs transition-colors hover:border-primary/35 md:grid-cols-[minmax(0,2fr)_minmax(0,1fr)_minmax(0,1.3fr)] md:items-center">
      <span className="min-w-0">
        <span className="block break-words text-sm font-semibold">{c.title}</span>
        <span className="block break-words text-xs tabular-nums text-muted-foreground">{[c.code, showPerson ? c.person?.name : "", c.project?.name, shortDate(c.submittedAt ?? c.createdAt)].filter(Boolean).join(" · ")}</span>
      </span>
      <span className="text-sm font-medium tabular-nums">{c.total === null ? "Rate needed" : money(c.total, c.currency)}</span>
      <span className="flex min-w-0 flex-wrap items-center gap-2 md:justify-end">
        {c.waitingFor && <span className="break-words text-xs text-muted-foreground">{`Waiting for ${c.waitingFor.name}`}</span>}
        <Badge variant={EXPENSE_TONES[c.status]}>{HR_EXPENSE_STATUS_LABELS[c.status]}</Badge>
      </span>
    </Link>
  );
}

function Numbers() {
  const numbers = useQuery({ queryKey: [...HR_EXPENSES_KEY, "numbers", 90], queryFn: () => hrExpensesApi.numbers(90), retry: false });
  if (numbers.isError) return <HrLoadError error={numbers.error} fallback="The numbers could not be loaded." onRetry={() => numbers.refetch()} />;
  const n = numbers.data;
  if (!n) return null;
  const groups = [
    { title: "Approved, not paid", rows: n.approvedNotPaid.map((x) => ({ label: `${x.claims} ${x.claims === 1 ? "claim" : "claims"}`, currency: x.currency, amount: x.amount })) },
    { title: "By category, 90 days", rows: n.byCategory.map((x) => ({ label: x.category.name, currency: x.currency, amount: x.amount })) },
    { title: "By project", rows: n.byProject.map((x) => ({ label: x.project?.name ?? "No project", currency: x.currency, amount: x.amount })) },
    { title: "By department", rows: n.byDepartment.map((x) => ({ label: x.department ?? "No department", currency: x.currency, amount: x.amount })) }
  ];
  return (
    <div className="grid min-w-0 grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-4">
      {groups.map((g, i) => (
        <SupportCard key={g.title} title={g.title} order={i}>
          {g.rows.length === 0 && <p className="text-sm text-muted-foreground">Nothing yet.</p>}
          <ul className="grid gap-1 text-sm">
            {g.rows.slice(0, 8).map((r) => (
              <li key={`${r.label}-${r.currency}`} className="flex min-w-0 justify-between gap-2">
                <span className="min-w-0 break-words">{r.label}</span>
                <span className="shrink-0 tabular-nums">{money(r.amount, r.currency)}</span>
              </li>
            ))}
          </ul>
        </SupportCard>
      ))}
    </div>
  );
}

/** Every approved claim, all pages: a picker that stops at one page would leave claims unpaid. */
async function allApproved(): Promise<HrExpenseRow[]> {
  const all: HrExpenseRow[] = [];
  for (let page = 1; ; page++) {
    const next = await hrExpensesApi.list({ scope: "pay", status: "APPROVED", page });
    all.push(...next.items);
    if (next.items.length === 0 || all.length >= next.total) return all;
  }
}

export function ExpensesPayPage() {
  const access = useExpenseAccess();
  if (access.data && !access.data.pays) return <Navigate to="/app/expenses" replace />;
  if (access.isLoading) return <Skeleton className="h-64 w-full" />;
  if (access.isError) return <HrLoadError error={access.error} fallback="Expenses could not be loaded." onRetry={() => access.refetch()} />;
  return <Pay />;
}

/** As the server decides it. Said before the choice, because a batch paid with the salary can't be marked paid by hand. */
const SALARY_RULES = [
  "Only claims in rupees.",
  "Only a month whose salary TimeSphere works out, and no later than its run is sent for approval.",
  "There is no file for the bank. The batch counts as paid when the salary of that month is recorded as paid.",
  "Cancel the batch to pay the claims by hand after all, as long as that salary is not approved."
];

function Pay() {
  const phone = usePhoneFrame();
  const qc = useQueryClient();
  const ids = useId();
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set());
  const [problem, setProblem] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const salary = useSalaryModule().enabled;
  const [withSalary, setWithSalary] = useState(false);
  const [month, setMonth] = useState(thisMonth());
  const approved = useQuery({ queryKey: [...HR_EXPENSES_KEY, "approved"], queryFn: allApproved, retry: false });
  const batches = useQuery({ queryKey: [...HR_EXPENSES_KEY, "batches"], queryFn: hrExpensesApi.batches, retry: false });
  const create = useMutation({
    mutationFn: hrExpensesApi.createBatch,
    onMutate: () => setProblem(null),
    onSuccess: (batch) => {
      setChosen(new Set());
      refreshExpenses(qc);
      setOpen(batch.id);
    },
    onError: (err: unknown) => {
      setProblem(serverMessage(err, "Could not make the batch. Try again."));
      refreshExpenses(qc);
    }
  });
  const rows = approved.data ?? [];
  const picked = rows.filter((r) => chosen.has(r.id));
  const totals = totalsByCurrency(picked);
  const submit = () => {
    if (totals.length > 1) return setProblem("Choose claims of one currency at a time.");
    const parsed = hrExpenseBatchCreateSchema.safeParse({ claimIds: picked.map((r) => r.id), ...(salary && withSalary ? { salaryMonth: month } : {}) });
    if (!parsed.success) return setProblem(parsed.error.issues[0]?.message ?? "Choose at least one claim.");
    create.mutate(parsed.data);
  };
  const toggle = (id: string, on: boolean) =>
    setChosen((all) => {
      const next = new Set(all);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  const createButton = <Button className={phone ? "min-h-[44px]" : "min-h-[44px] justify-self-start"} disabled={create.isPending || picked.length === 0} onClick={submit}>Create batch</Button>;
  return (
    <div className="grid min-w-0 gap-5">
      <HrPageHeader title="Pay expenses" icon={Wallet} description="Put approved claims into a batch, pay them in your bank, then mark the batch paid." />
      <SupportCard title="Approved, not paid yet">
        {approved.isLoading && <Skeleton className="h-32 w-full" />}
        {approved.isError && <HrLoadError error={approved.error} fallback="The claims could not be loaded." onRetry={() => approved.refetch()} />}
        {approved.data?.length === 0 && <p className="text-sm text-muted-foreground">Nothing is waiting to be paid.</p>}
        <ul className="grid min-w-0 grid-cols-1 gap-2">
          {rows.map((r) => (
            <li key={r.id} className="flex min-w-0 items-center gap-2 rounded-lg border border-border p-2">
              <label htmlFor={`${ids}-${r.id}`} className="grid h-11 w-11 shrink-0 cursor-pointer place-items-center">
                <Checkbox id={`${ids}-${r.id}`} checked={chosen.has(r.id)} onCheckedChange={(v) => toggle(r.id, v === true)} aria-label={`Choose ${r.code}`} />
              </label>
              <Link to={`/app/expenses/${encodeURIComponent(r.id)}`} className="focus-ring grid min-h-[44px] min-w-0 flex-1 content-center rounded-md">
                <span className="break-words text-sm font-medium">{`${r.person?.name ?? "Unknown person"}, ${r.title}`}</span>
                <span className="break-words text-xs tabular-nums text-muted-foreground">{`${r.code} · ${money(r.total, r.currency)}`}</span>
              </Link>
            </li>
          ))}
        </ul>
        {picked.length > 0 && <p className="text-sm">{`${picked.length} chosen: ${totals.map((t) => money(t.total, t.currency)).join(" and ")}`}</p>}
        {salary && rows.length > 0 && (
          <fieldset className="grid min-w-0 gap-2 rounded-lg border border-border p-3">
            <legend className="px-1 text-sm font-semibold">How it is paid</legend>
            {([[false, "By hand, in your bank"], [true, "With the salary of a month"]] as const).map(([value, label]) => (
              <label key={label} className="flex min-h-[44px] cursor-pointer items-center gap-2 text-sm">
                <input type="radio" name={`${ids}-how`} className="focus-ring h-5 w-5 shrink-0 accent-primary" checked={withSalary === value} onChange={() => { setWithSalary(value); setProblem(null); }} />
                {label}
              </label>
            ))}
            {withSalary && (
              <>
                <HrField label="Salary month" required>{(p) => <Input {...p} type="month" className="min-h-[44px] sm:w-56" value={month} onChange={(e) => setMonth(e.target.value)} />}</HrField>
                <ul aria-label="What this means" className="list-disc pl-5 text-xs text-muted-foreground">{SALARY_RULES.map((t) => <li key={t}>{t}</li>)}</ul>
              </>
            )}
          </fieldset>
        )}
        {problem && <p role="alert" className="text-sm text-destructive">{problem}</p>}
        {!phone && createButton}
      </SupportCard>
      <SupportCard title="Batches" order={1}>
        {batches.isError && <HrLoadError error={batches.error} fallback="The batches could not be loaded." onRetry={() => batches.refetch()} />}
        {batches.data?.length === 0 && <p className="text-sm text-muted-foreground">No batches yet.</p>}
        <ul className="grid min-w-0 grid-cols-1 gap-2">
          {batches.data?.map((b) => (
            <li key={b.id}>
              <button type="button" className="focus-ring flex min-h-[44px] w-full min-w-0 flex-wrap items-center justify-between gap-2 rounded-lg border border-border p-3 text-left" onClick={() => setOpen(b.id)}>
                <span className="min-w-0">
                  <span className="block text-sm font-semibold tabular-nums">{`${b.code} · ${money(b.total, b.currency)}`}</span>
                  <span className="block break-words text-xs text-muted-foreground">{`${b.claims} ${b.claims === 1 ? "claim" : "claims"}, made ${shortDate(b.createdAt)}`}{b.salaryMonth && `, with the salary of ${monthName(b.salaryMonth)}`}</span>
                </span>
                <Badge variant={BATCH_TONES[b.status]}>{HR_EXPENSE_BATCH_STATUS_LABELS[b.status]}</Badge>
              </button>
            </li>
          ))}
        </ul>
      </SupportCard>
      {/* In the phone design the main button stands at the foot, always at hand. */}
      {phone && rows.length > 0 && <PhoneFoot>{createButton}</PhoneFoot>}
      {open && <Batch id={open} onClose={() => setOpen(null)} />}
    </div>
  );
}

function Batch({ id, onClose }: Readonly<{ id: string; onClose: () => void }>) {
  const qc = useQueryClient();
  const batch = useQuery({ queryKey: [...HR_EXPENSES_KEY, "batch", id], queryFn: () => hrExpensesApi.batch(id), retry: false });
  const [paidOn, setPaidOn] = useState(() => todayKey());
  const [reference, setReference] = useState("");
  const [error, setError] = useState<string>();
  const [problem, setProblem] = useState<string | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const write = useMutation({
    mutationFn: ({ call }: { call: () => Promise<unknown>; done: string }) => call(),
    onMutate: () => setProblem(null),
    onSuccess: (_r, { done }) => {
      toast.success(done);
      refreshExpenses(qc);
    },
    onError: (err: unknown) => {
      setProblem(serverMessage(err, "Could not save. Try again."));
      refreshExpenses(qc);
    }
  });
  const b = batch.data;
  const markPaid = () => {
    const parsed = hrExpenseBatchPaidSchema.safeParse({ paidOn, reference });
    if (!parsed.success) return setError(parsed.error.issues[0]?.message);
    setError(undefined);
    write.mutate({ call: () => hrExpensesApi.markPaid(id, parsed.data), done: "Marked as paid" });
  };
  const download = () =>
    runInBackground(
      hrExpensesApi.batchCsv(id).then(
        (blob) => saveBlob(blob, `${b?.code ?? "batch"}.csv`),
        (e: unknown) => setProblem(serverMessage(e, "Could not download. Try again."))
      )
    );
  return (
    <HrSheet open onOpenChange={(o) => !o && onClose()} title={b ? `Batch ${b.code}` : "Batch"} description={b ? HR_EXPENSE_BATCH_STATUS_LABELS[b.status] : undefined}>
      <div className="grid min-w-0 gap-3">
        {batch.isLoading && <Skeleton className="h-32 w-full" />}
        {batch.isError && <HrLoadError error={batch.error} fallback="The batch could not be loaded." onRetry={() => batch.refetch()} />}
        {b && (
          <>
            <p className="text-lg font-bold tabular-nums">{money(b.total, b.currency)}</p>
            {b.paidOn && <p className="break-words text-sm">{[`Paid ${shortDate(b.paidOn)}`, b.reference ? `reference ${b.reference}` : ""].filter(Boolean).join(", ")}</p>}
            <ul className="grid min-w-0 gap-1 text-sm">
              {b.items.map((c) => <li key={c.id} className="break-words">{`${c.person?.name ?? "Unknown person"}, ${c.code}, ${money(c.total, c.currency)}`}</li>)}
            </ul>
            {b.can.download && (
              <Button variant="outline" className="min-h-[44px] justify-self-start" onClick={download}>
                <Download className="mr-1.5 h-4 w-4" aria-hidden="true" />
                Download CSV
              </Button>
            )}
            {b.can.markPaid && (
              <div className="grid min-w-0 gap-3 border-t border-border pt-3">
                <HrField label="Paid on" required error={error}>{(p) => <Input {...p} type="date" className="min-h-[44px]" value={paidOn} onChange={(e) => setPaidOn(e.target.value)} />}</HrField>
                <HrField label="Bank reference">{(p) => <Input {...p} maxLength={80} className="min-h-[44px]" value={reference} onChange={(e) => setReference(e.target.value)} />}</HrField>
                <Button className="min-h-[44px] justify-self-start" disabled={write.isPending} onClick={markPaid}>Mark as paid</Button>
              </div>
            )}
            {b.salaryMonth && <p className="break-words text-sm text-muted-foreground">{`Paid with the salary of ${monthName(b.salaryMonth)}, so there is no file for the bank: it would be paid twice.`}</p>}
            {b.status === "OPEN" && !b.can.markPaid && !b.salaryMonth && <p className="break-words text-sm text-muted-foreground">Another person has to mark this paid: it holds a claim that is yours or that you approved.</p>}
            {b.can.cancel && <Button variant="ghost" className="min-h-[44px] justify-self-start text-destructive" disabled={write.isPending} onClick={() => setCancelling(true)}>Cancel batch</Button>}
          </>
        )}
        {problem && <p role="alert" className="text-sm text-destructive">{problem}</p>}
      </div>
      <HrConfirmDialog open={cancelling} title="Cancel this batch?" body="Its claims go back to approved, not paid." action="Cancel batch" onClose={() => setCancelling(false)} onConfirm={() => { setCancelling(false); write.mutate({ call: () => hrExpensesApi.cancelBatch(id), done: "Batch cancelled" }); }} />
    </HrSheet>
  );
}
