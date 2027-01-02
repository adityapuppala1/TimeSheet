/** "Expenses" in the phone design: how many claims wait, are approved and are paid, the claims as rows, and "New claim" at the foot. */
import { useQuery } from "@tanstack/react-query";
import { Plus, Receipt, ScanLine, Wallet } from "lucide-react";
import type { ReactNode } from "react";
import { Link } from "react-router";
import {
  HR_EXPENSE_PAGE_SIZE,
  HR_EXPENSE_STATUS_LABELS,
  hrExpenseStatuses,
  type HrExpenseAccess,
  type HrExpenseList,
  type HrExpenseRow,
  type HrExpenseStatus
} from "@timesheet/shared";
import { EXPENSE_TONES, money, shortDate } from "../../../lib/hr-support";
import { HR_EXPENSES_KEY, hrExpensesApi } from "../../../services/hr-expenses-api";
import { HrPager } from "../../hiring/HrPager";
import { HrLoadError, HR_SELECT_CLASS } from "../../people/hr-org-ui";
import { HrEmptyState } from "../../people/ui";
import { Badge } from "../../ui/badge";
import { Button } from "../../ui/button";
import { Input } from "../../ui/input";
import { Skeleton } from "../../ui/skeleton";
import { PhoneFoot, PhoneHead, PhoneItem, PhoneList } from "../kit";
import "./me.css";

export interface ExpensesView {
  access: HrExpenseAccess | undefined;
  accessError: { error: unknown; retry: () => Promise<unknown> } | null;
  scope: "mine" | "all";
  setScope: (scope: "mine" | "all") => void;
  status: HrExpenseStatus | "";
  setStatus: (status: HrExpenseStatus | "") => void;
  search: string;
  setSearch: (search: string) => void;
  page: number;
  setPage: (page: number) => void;
  list: { data: HrExpenseList | undefined; isLoading: boolean; isError: boolean; error: unknown; refetch: () => Promise<unknown> };
  numbers: ReactNode;
}

const FIGURES = [
  { status: "PENDING", label: "Waiting" },
  { status: "APPROVED", label: "Approved" },
  { status: "PAID", label: "Paid" }
] as const;

/** A count is the total the list itself answers with; no amount is added up here. */
function Figure({ scope, status, label, pressed, onPress }: Readonly<{ scope: "mine" | "all"; status: HrExpenseStatus; label: string; pressed: boolean; onPress: () => void }>) {
  const filters = { scope, status, q: undefined, page: 1 };
  const q = useQuery({ queryKey: [...HR_EXPENSES_KEY, "list", filters], queryFn: () => hrExpensesApi.list(filters), retry: false });
  return (
    <button type="button" className="focus-ring" aria-pressed={pressed} onClick={onPress}>
      <strong>{q.data?.total ?? "–"}</strong>
      <span>{label}</span>
    </button>
  );
}

function rowText(c: HrExpenseRow, showPerson: boolean): string {
  const waiting = c.waitingFor ? `waiting for ${c.waitingFor.name}` : "";
  return [c.code, showPerson ? c.person?.name : "", c.project?.name, shortDate(c.submittedAt ?? c.createdAt), waiting].filter(Boolean).join(" · ");
}

function Claims({ items, showPerson }: Readonly<{ items: HrExpenseRow[]; showPerson: boolean }>) {
  return (
    <PhoneList label="Claims">
      {items.map((c) => (
        <PhoneItem
          key={c.id}
          to={`/app/expenses/${encodeURIComponent(c.id)}`}
          icon={Receipt}
          title={c.title}
          text={
            <>
              {rowText(c, showPerson)}
              <span className="pm-state"><Badge variant={EXPENSE_TONES[c.status]}>{HR_EXPENSE_STATUS_LABELS[c.status]}</Badge></span>
            </>
          }
          end={<span className="pm-amount">{c.total === null ? "Rate needed" : money(c.total, c.currency)}</span>}
        />
      ))}
    </PhoneList>
  );
}

function Filters(v: Readonly<ExpensesView>) {
  return (
    <div className="grid min-w-0 gap-2">
      {v.access?.seesAll && (
        <select aria-label="Whose claims" className={HR_SELECT_CLASS} value={v.scope} onChange={(e) => { v.setScope(e.target.value as "mine" | "all"); v.setPage(1); }}>
          <option value="mine">My claims</option>
          <option value="all">All claims</option>
        </select>
      )}
      <Input type="search" aria-label="Search claims" placeholder="Search by code or title" className="min-h-[44px]" value={v.search} onChange={(e) => { v.setSearch(e.target.value); v.setPage(1); }} />
      <select aria-label="Status" className={HR_SELECT_CLASS} value={v.status} onChange={(e) => { v.setStatus(e.target.value as HrExpenseStatus | ""); v.setPage(1); }}>
        <option value="">All statuses</option>
        {hrExpenseStatuses.map((s) => <option key={s} value={s}>{HR_EXPENSE_STATUS_LABELS[s]}</option>)}
      </select>
    </div>
  );
}

function Results({ list, scope }: Readonly<Pick<ExpensesView, "list" | "scope">>) {
  if (list.isLoading) return <Skeleton className="h-40 w-full" aria-busy="true" aria-label="Loading the claims" />;
  if (list.isError) return <HrLoadError error={list.error} fallback="The claims could not be loaded." onRetry={list.refetch} />;
  if (!list.data) return null;
  if (list.data.items.length === 0) return <HrEmptyState icon={Receipt} title="No claims here" description="A claim holds your receipts and goes for approval together." />;
  return <Claims items={list.data.items} showPerson={scope === "all"} />;
}

export function PhoneExpenses(v: Readonly<ExpensesView>) {
  const a = v.access;
  const failed = v.accessError;
  return (
    <div className="pm-page">
      <PhoneHead title="Expenses" text="Your claims, and where each one stands." />
      {failed && <HrLoadError error={failed.error} fallback="Expenses could not be loaded." onRetry={failed.retry} />}
      {a && !a.expenses && <p className="phone-card text-sm text-muted-foreground">New claims are switched off. Claims already made stay here.</p>}
      <div className="pm-figures" role="group" aria-label="Show claims that are">
        {FIGURES.map((f) => (
          <Figure key={f.status} scope={v.scope} status={f.status} label={f.label} pressed={v.status === f.status} onPress={() => { v.setStatus(v.status === f.status ? "" : f.status); v.setPage(1); }} />
        ))}
      </div>
      <Filters {...v} />
      {v.numbers}
      <Results list={v.list} scope={v.scope} />
      <HrPager page={v.page} total={v.list.data?.total ?? 0} size={HR_EXPENSE_PAGE_SIZE} onPage={v.setPage} />
      {a?.pays && (
        <PhoneList>
          <PhoneItem to="/app/expenses/pay" icon={Wallet} title="Pay expenses" text="Batches of approved claims" />
        </PhoneList>
      )}
      {a?.expenses && (
        <PhoneFoot>
          <div className="grid grid-flow-col auto-cols-fr gap-2">
            <Button asChild variant="outline">
              <Link to="/app/expenses/new?scan=1"><ScanLine className="mr-1.5 h-4 w-4" aria-hidden="true" />Scan a receipt</Link>
            </Button>
            <Button asChild>
              <Link to="/app/expenses/new"><Plus className="mr-1.5 h-4 w-4" aria-hidden="true" />New claim</Link>
            </Button>
          </div>
        </PhoneFoot>
      )}
    </div>
  );
}
