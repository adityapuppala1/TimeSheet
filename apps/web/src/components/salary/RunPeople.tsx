/** Who is in a run: a page at a time, searched by name. The reader's own line has no amounts and can't be opened. */
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Users } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router";
import { HR_SALARY_FLAG_LABELS, HR_SALARY_PAGE, type HrSalaryResultState, type HrSalaryRunPerson } from "@timesheet/shared";
import { useDebouncedValue } from "../../hooks/use-debounced-value";
import { inr } from "../../lib/hr-salary";
import { Pager } from "../../pages/ExitWork";
import { HR_SALARY_KEY, SALARY_QUERY, hrSalaryApi } from "../../services/hr-salary-api";
import { Tag } from "../exit-work/exit-ui";
import { RTable, type Column } from "../pay/pay-ui";
import { HrLoadError, HR_CARD_CLASS, HR_SELECT_CLASS } from "../people/hr-org-ui";
import { HrEmptyState } from "../people/ui";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Skeleton } from "../ui/skeleton";

const STATE_LABELS: Record<HrSalaryResultState, string> = { OK: "Worked out", REFUSED: "Could not be worked out", LEFT_OUT: "Left out" };

const columnsOf = (runId: string, waits: ReadonlyMap<string, string>): Column<HrSalaryRunPerson>[] => [
  {
    head: "Person",
    cell: (r) => (
      <>
        <span className="font-medium">{r.name}</span>
        {r.employeeCode && <span className="block text-xs text-muted-foreground">{r.employeeCode}</span>}
        {r.state !== "OK" && <span className="block"><Tag tone="warning">{STATE_LABELS[r.state]}</Tag></span>}
        {waits.has(r.userId) && <span className="mt-1 block"><Tag tone="warning">{waits.get(r.userId)}</Tag></span>}
        {r.flags.length > 0 && <span className="block text-xs text-muted-foreground">{r.flags.map((f) => HR_SALARY_FLAG_LABELS[f]).join("; ")}</span>}
      </>
    )
  },
  { head: "Gross", right: true, cell: (r) => <span className="tabular-nums">{r.own ? "Hidden" : inr(r.gross)}</span> },
  { head: "Deductions", right: true, cell: (r) => <span className="tabular-nums">{r.own ? "Hidden" : inr(r.deductions)}</span> },
  { head: "Net pay", right: true, lead: true, cell: (r) => <span className="font-medium tabular-nums">{r.own ? "Hidden" : inr(r.netPay)}</span> },
  {
    head: "",
    right: true,
    cell: (r) =>
      r.own ? (
        <span className="text-xs text-muted-foreground">Your own line: somebody else checks it.</span>
      ) : (
        <Button asChild variant="outline" className="min-h-[44px]">
          <Link to={`/app/people/salary/runs/${encodeURIComponent(runId)}/people/${encodeURIComponent(r.userId)}`} aria-label={`Open the result of ${r.name}`}>Open</Link>
        </Button>
      )
  }
];

/** `version`: of the run, so the list is asked again after every change. `waits`: what the figures don't know yet, by person. */
export function RunPeople({ runId, version, waits }: Readonly<{ runId: string; version: number; waits: ReadonlyMap<string, string> }>) {
  const [search, setSearch] = useState("");
  const [state, setState] = useState<HrSalaryResultState | "">("");
  const [page, setPage] = useState(1);
  const q = useDebouncedValue(search.trim(), 250);
  const list = useQuery({
    queryKey: [...HR_SALARY_KEY, "people", runId, version, state, q, page],
    queryFn: () => hrSalaryApi.people(runId, { page, ...(q ? { q } : {}), ...(state ? { state } : {}) }),
    placeholderData: keepPreviousData,
    ...SALARY_QUERY
  });
  return (
    <section aria-label="People in the run" className={HR_CARD_CLASS}>
      <h2 className="text-base font-semibold">People</h2>
      <div className="flex min-w-0 flex-wrap items-end gap-2">
        <div className="grid min-w-0 gap-1">
          <Label htmlFor="salary-search">Search by name or employee ID</Label>
          <Input id="salary-search" type="search" autoComplete="off" className="min-h-[44px]" value={search} onChange={(e) => { setSearch(e.target.value); setPage(1); }} />
        </div>
        <div className="grid min-w-0 gap-1">
          <Label htmlFor="salary-state">Show</Label>
          <select id="salary-state" className={HR_SELECT_CLASS} value={state} onChange={(e) => { setState(e.target.value as HrSalaryResultState | ""); setPage(1); }}>
            <option value="">Everybody</option>
            {(Object.keys(STATE_LABELS) as HrSalaryResultState[]).map((s) => <option key={s} value={s}>{STATE_LABELS[s]}</option>)}
          </select>
        </div>
      </div>
      {list.isLoading && <Skeleton className="h-40 w-full" aria-busy="true" aria-label="Loading people" />}
      {!list.isLoading && !list.data && <HrLoadError error={list.error} fallback="The people could not be loaded." onRetry={() => list.refetch()} />}
      {list.data?.items.length === 0 && <HrEmptyState icon={Users} title="Nobody here" description="Change the search or the filter." />}
      {list.data && list.data.items.length > 0 && <RTable label="Results by person" columns={columnsOf(runId, waits)} rows={list.data.items} keyOf={(r) => r.userId} />}
      {list.data && list.data.total > HR_SALARY_PAGE && <Pager page={page} total={list.data.total} size={HR_SALARY_PAGE} onPage={setPage} />}
    </section>
  );
}
