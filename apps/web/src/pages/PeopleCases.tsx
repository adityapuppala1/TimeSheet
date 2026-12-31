/** WHAT: /app/people/cases, the desk's queue (the mockup's "HR sees the same cases as a queue with target times"). */
import { useQuery } from "@tanstack/react-query";
import { Inbox } from "lucide-react";
import { useState } from "react";
import { Link, Navigate } from "react-router";
import { HR_CASE_PAGE_SIZE, HR_CASE_PRIORITY_LABELS, HR_CASE_STATUS_LABELS_DESK, hrCaseListStates, type HrCaseListState, type HrCaseRow } from "@timesheet/shared";
import { HrPager } from "../components/hiring/HrPager";
import { HrLoadError, HR_SELECT_CLASS } from "../components/people/hr-org-ui";
import { HrEmptyState, HrPageHeader, HrStatTile, revealProps } from "../components/people/ui";
import { Badge } from "../components/ui/badge";
import { Input } from "../components/ui/input";
import { Skeleton } from "../components/ui/skeleton";
import { PhoneCaseFigures, PhoneCaseRows, PhoneCasesTop } from "../components/phone/people/PhoneCases";
import { usePhoneFrame } from "../lib/phone-look";
import { useDebouncedValue } from "../hooks/use-debounced-value";
import { CASE_TONES, replyByLine } from "../lib/hr-support";
import { useHelpAccess } from "../lib/use-support";
import { HR_HELP_KEY, hrHelpApi } from "../services/hr-help-api";

const STATE_LABELS: Record<HrCaseListState, string> = { MINE: "Mine", UNASSIGNED: "Unassigned", OPEN: "Open", OVERDUE: "Overdue", WAITING: "Waiting for employee", RESOLVED: "Resolved", CLOSED: "Closed", ALL: "All" };

export function PeopleCasesPage() {
  const access = useHelpAccess();
  if (access.isLoading) return <Skeleton className="h-64 w-full" />;
  if (access.data && !access.data.desk) return <Navigate to="/app/hr-help" replace />;
  return <Desk />;
}

function Desk() {
  const [state, setState] = useState<HrCaseListState>("OPEN");
  const [categoryId, setCategoryId] = useState("");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const q = useDebouncedValue(search.trim(), 250);
  const filters = { state, categoryId: categoryId || undefined, q: q || undefined, page };
  const list = useQuery({ queryKey: [...HR_HELP_KEY, "desk", filters], queryFn: () => hrHelpApi.cases(filters), retry: false });
  const options = useQuery({ queryKey: [...HR_HELP_KEY, "options"], queryFn: hrHelpApi.options, retry: false });
  const phone = usePhoneFrame();
  const numbers = useNumbers();
  return (
    <div className="grid min-w-0 gap-5">
      {phone ? (
        <PhoneCasesTop numbers={numbers.data} labels={STATE_LABELS} search={search} onSearch={(v) => { setSearch(v); setPage(1); }} state={state} onState={(v) => { setState(v); setPage(1); }} categoryId={categoryId} onCategory={(v) => { setCategoryId(v); setPage(1); }} categories={options.data?.categories ?? []} />
      ) : (
      <>
      <HrPageHeader title="HR cases" icon={Inbox} description="Requests you may work on, with their target times." />
      <Numbers />
      <div {...revealProps(1, "flex min-w-0 flex-wrap gap-2")}>
        <Input type="search" aria-label="Search cases" placeholder="Search by code or subject" className="min-h-[44px] min-w-0 flex-1 basis-48" value={search} onChange={(e) => { setSearch(e.target.value); setPage(1); }} />
        <select aria-label="Show" className={`${HR_SELECT_CLASS} sm:w-52`} value={state} onChange={(e) => { setState(e.target.value as HrCaseListState); setPage(1); }}>
          {hrCaseListStates.map((s) => <option key={s} value={s}>{STATE_LABELS[s]}</option>)}
        </select>
        <select aria-label="Category" className={`${HR_SELECT_CLASS} sm:w-52`} value={categoryId} onChange={(e) => { setCategoryId(e.target.value); setPage(1); }}>
          <option value="">All categories</option>
          {options.data?.categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
      </div>
      </>
      )}
      {list.isLoading && <Skeleton className="h-40 w-full" />}
      {list.isError && <HrLoadError error={list.error} fallback="The cases could not be loaded." onRetry={() => list.refetch()} />}
      {list.data?.items.length === 0 && <HrEmptyState icon={Inbox} title="No cases here" description="Change the filter, or come back later." />}
      {phone && list.data && list.data.items.length > 0 && <PhoneCaseRows rows={list.data.items} />}
      {!phone && list.data && list.data.items.length > 0 && (
        <ul className="grid min-w-0 grid-cols-1 gap-2">
          {list.data.items.map((row, i) => <Row key={row.id} row={row} index={i} />)}
        </ul>
      )}
      <HrPager page={page} total={list.data?.total ?? 0} size={HR_CASE_PAGE_SIZE} onPage={setPage} />
      {phone && numbers.isError && <HrLoadError error={numbers.error} fallback="The numbers could not be loaded." onRetry={() => numbers.refetch()} />}
      {phone && numbers.data && <PhoneCaseFigures numbers={numbers.data} />}
    </div>
  );
}

const useNumbers = () => useQuery({ queryKey: [...HR_HELP_KEY, "numbers", 30], queryFn: () => hrHelpApi.numbers(30), retry: false });

function Numbers() {
  const numbers = useNumbers();
  const n = numbers.data;
  if (numbers.isError) return <HrLoadError error={numbers.error} fallback="The numbers could not be loaded." onRetry={() => numbers.refetch()} />;
  if (!n) return null;
  return (
    <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
      <HrStatTile label="Open" value={n.open} hint={`${n.unassigned} unassigned`} />
      <HrStatTile label="Overdue" value={n.overdue} hint={`${n.waiting} waiting for the employee`} />
      <HrStatTile label="Resolved in target" value={n.targetMetPercent === null ? "-" : `${n.targetMetPercent}%`} hint={`${n.resolved} resolved in 30 days`} />
      <HrStatTile label="Satisfaction" value={n.satisfaction.average === null ? "-" : `${n.satisfaction.average} of 5`} hint={`${n.satisfaction.answers} answers`} />
    </div>
  );
}

function Row({ row, index }: Readonly<{ row: HrCaseRow; index: number }>) {
  return (
    <li {...revealProps(index, "min-w-0")}>
      <Link to={`/app/people/cases/${encodeURIComponent(row.id)}`} className="focus-ring grid min-w-0 gap-2 rounded-xl border border-border bg-card p-3 shadow-xs transition-colors hover:border-primary/35 md:grid-cols-[minmax(0,2fr)_minmax(0,1.3fr)_minmax(0,1.3fr)] md:items-center">
        <div className="min-w-0">
          <p className="break-words text-sm font-semibold">
            {row.subject}
            {row.unread && <Badge className="ml-2">New</Badge>}
          </p>
          <p className="break-words text-xs tabular-nums text-muted-foreground">{`${row.code} · ${row.category.name}`}</p>
        </div>
        <p className="min-w-0 break-words text-xs text-muted-foreground">{[row.person?.name ?? "Unknown person", row.assignee ? `With ${row.assignee.name}` : "Unassigned"].join(". ")}</p>
        <div className="flex min-w-0 flex-wrap items-center gap-2 md:justify-end">
          {row.priority === "HIGH" && <Badge variant="warning">{HR_CASE_PRIORITY_LABELS.HIGH}</Badge>}
          {row.overdue && <Badge variant="destructive">Overdue</Badge>}
          <Badge variant={CASE_TONES[row.status]}>{HR_CASE_STATUS_LABELS_DESK[row.status]}</Badge>
          {row.dueAt && !row.overdue && <span className="text-xs text-muted-foreground">{`Reply by ${replyByLine(row)}`}</span>}
        </div>
      </Link>
    </li>
  );
}
