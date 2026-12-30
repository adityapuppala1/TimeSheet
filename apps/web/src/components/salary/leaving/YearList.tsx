/** The "Year figures" tab of Salary runs: what a year's salary certificate needs, everybody a page at a time, every difference shown. */
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { FileSpreadsheet } from "lucide-react";
import { useState } from "react";
import { Link, useSearchParams } from "react-router";
import { HR_SALARY_PAGE, HR_SALARY_YEAR_RULES_CHANGED_TEXT, HR_SALARY_YEAR_STATE_LABELS, hrSalaryTaxYearSchema, hrSalaryYearStates, type HrSalaryYearPerson, type HrSalaryYearState } from "@timesheet/shared";
import { useDebouncedValue } from "../../../hooks/use-debounced-value";
import { inr, people } from "../../../lib/hr-salary";
import { taxYearName } from "../../../lib/hr-salary-tax";
import { Pager } from "../../../pages/ExitWork";
import { hrSalaryLeavingApi, YEAR_KEY } from "../../../services/hr-salary-leaving-api";
import { SALARY_QUERY } from "../../../services/hr-salary-api";
import { NoteBox, Tag } from "../../exit-work/exit-ui";
import { PayNotFound } from "../../pay/pay-ui";
import { HrLoadError, HR_CARD_CLASS, HR_SELECT_CLASS } from "../../people/hr-org-ui";
import { HrEmptyState } from "../../people/ui";
import { Button } from "../../ui/button";
import { Input } from "../../ui/input";
import { Label } from "../../ui/label";
import { Skeleton } from "../../ui/skeleton";
import { ApprovalEnded, Facts, TrialNote } from "../salary-ui";
import { isHidden } from "./shared";
import { differenceText, taxYears, yearPath } from "./words";

export function YearList() {
  const [params, setParams] = useSearchParams();
  const years = taxYears();
  const asked = params.get("year") ?? "";
  const year = hrSalaryTaxYearSchema.safeParse(asked).success ? asked : years[0];
  const [search, setSearch] = useState("");
  const [state, setState] = useState<HrSalaryYearState | "">("");
  const [page, setPage] = useState(1);
  const q = useDebouncedValue(search.trim(), 250);
  // Every answer is recorded as an opening, so nothing is asked twice by itself.
  const list = useQuery({ queryKey: [...YEAR_KEY, year, state, q, page], queryFn: () => hrSalaryLeavingApi.year({ year, page, ...(q ? { q } : {}), ...(state ? { state } : {}) }), placeholderData: keepPreviousData, ...SALARY_QUERY, staleTime: Infinity, refetchOnReconnect: false });
  if (isHidden(list.error)) return <PayNotFound />;
  const data = list.data;
  return (
    <div className="grid min-w-0 gap-4">
      <div className={HR_CARD_CLASS}>
        <div className="flex min-w-0 flex-wrap items-end gap-2">
          <div className="grid min-w-0 gap-1">
            <Label htmlFor="year-year">Tax year</Label>
            <select id="year-year" className={HR_SELECT_CLASS} value={year} onChange={(e) => { setParams({ tab: "year", year: e.target.value }, { replace: true }); setPage(1); }}>
              {(years.includes(year) ? years : [year, ...years]).map((y) => <option key={y} value={y}>{taxYearName(y)}</option>)}
            </select>
          </div>
          <div className="grid min-w-0 gap-1">
            <Label htmlFor="year-search">Search by name or employee ID</Label>
            <Input id="year-search" type="search" autoComplete="off" className="min-h-[44px]" value={search} onChange={(e) => { setSearch(e.target.value); setPage(1); }} />
          </div>
          <div className="grid min-w-0 gap-1">
            <Label htmlFor="year-state">Show</Label>
            <select id="year-state" className={HR_SELECT_CLASS} value={state} onChange={(e) => { setState(e.target.value as HrSalaryYearState | ""); setPage(1); }}>
              <option value="">Everybody</option>
              {hrSalaryYearStates.map((s) => <option key={s} value={s}>{HR_SALARY_YEAR_STATE_LABELS[s]}</option>)}
            </select>
          </div>
        </div>
      </div>
      {list.isLoading && <Skeleton className="h-40 w-full" aria-busy="true" aria-label="Loading the year's figures" />}
      {!list.isLoading && !data && <HrLoadError error={list.error} fallback="The year's figures could not be loaded." onRetry={() => list.refetch()} />}
      {data && (
        <>
          <NoteBox>{data.text}</NoteBox>
          <TrialNote text={data.notChecked} />
          <ApprovalEnded text={data.approvalEnded} />
          <section aria-label="The year in short" className={HR_CARD_CLASS}>
            <h2 className="text-base font-semibold">{`The year ${taxYearName(data.year)} in short`}</h2>
            <Facts label="People by result" rows={[...hrSalaryYearStates.map((s) => ({ name: HR_SALARY_YEAR_STATE_LABELS[s], value: people(data.counts[s]) })), { name: "Year not final yet", value: people(data.counts.open) }]} />
          </section>
          {data.total === 0 && <HrEmptyState icon={FileSpreadsheet} title="Nobody here" description="People show here once a salary run of this tax year is approved. Change the year, the search or the filter." />}
          <ul aria-label="The year by person" className="grid min-w-0 gap-3">
            {data.items.map((p) => <Person key={p.userId} person={p} year={data.year} />)}
          </ul>
          {data.total > HR_SALARY_PAGE && <Pager page={page} total={data.total} size={HR_SALARY_PAGE} onPage={setPage} />}
        </>
      )}
    </div>
  );
}

/** A difference is never a success: only "no difference" is left unmarked. */
export function Difference({ state, difference }: Readonly<{ state: HrSalaryYearState; difference: string | null }>) {
  if (state === "EVEN") return <p className="text-sm font-medium">{differenceText(difference)}</p>;
  return <NoteBox tone="warn"><span className="font-semibold">{state === "NOT_KNOWN" ? `${HR_SALARY_YEAR_STATE_LABELS[state]}.` : `${differenceText(difference)}.`}</span></NoteBox>;
}

function Person({ person: p, year }: Readonly<{ person: HrSalaryYearPerson; year: string }>) {
  return (
    <li className={HR_CARD_CLASS}>
      <div className="flex min-w-0 flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h2 className="break-words text-base font-semibold">{p.name}</h2>
          {p.employeeCode && <p className="text-xs text-muted-foreground">{p.employeeCode}</p>}
        </div>
        {p.open.length > 0 && <Tag tone="warning">Not final</Tag>}
      </div>
      {p.own || p.state === null ? (
        <p className="text-sm text-muted-foreground">Your own figures are not shown here.</p>
      ) : (
        <>
          <Facts label={`Figures of ${p.name}`} rows={[{ name: "Taxable salary", value: inr(p.salary) }, { name: "Tax taken", value: inr(p.taxTaken) }, { name: "Tax due", value: p.taxDue === null ? "Not known" : inr(p.taxDue) }]} />
          <Difference state={p.state} difference={p.difference} />
          {p.rulesChanged && <NoteBox tone="warn">{HR_SALARY_YEAR_RULES_CHANGED_TEXT}</NoteBox>}
          {p.open.length > 0 && <ul aria-label={`Why the year of ${p.name} is not final`} className="list-disc pl-5 text-sm">{p.open.map((o) => <li key={o} className="break-words">{o}</li>)}</ul>}
          <Button asChild variant="outline" className="min-h-[44px] justify-self-start">
            <Link to={yearPath(p.userId, year)} aria-label={`Open the year of ${p.name}`}>Open</Link>
          </Button>
        </>
      )}
    </li>
  );
}
