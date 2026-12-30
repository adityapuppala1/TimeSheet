/** Who is in a bonus year, a page at a time. The reader's own line has no figures. */
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Users } from "lucide-react";
import { useState } from "react";
import { HR_SALARY_PAGE, type HrSalaryBonusLineState, type HrSalaryBonusPerson } from "@timesheet/shared";
import { useDebouncedValue } from "../../../hooks/use-debounced-value";
import { inr, monthName } from "../../../lib/hr-salary";
import { Pager } from "../../../pages/ExitWork";
import { BONUS_PEOPLE_KEY, hrSalaryLeavingApi } from "../../../services/hr-salary-leaving-api";
import { SALARY_QUERY } from "../../../services/hr-salary-api";
import { Tag } from "../../exit-work/exit-ui";
import { HrLoadError, HR_CARD_CLASS, HR_SELECT_CLASS } from "../../people/hr-org-ui";
import { HrEmptyState } from "../../people/ui";
import { Button } from "../../ui/button";
import { Input } from "../../ui/input";
import { Label } from "../../ui/label";
import { Skeleton } from "../../ui/skeleton";
import { Facts } from "../salary-ui";

export const BONUS_LINE_LABELS: Record<HrSalaryBonusLineState, string> = { DUE: "A bonus is due", NONE: "Nothing by the rule", LEFT_OUT: "Left out", DAYS_UNKNOWN: "Days worked not known", REFUSED: "Could not be worked out" };

/** `version`: of the year, so the list is asked again after every change. */
export function BonusPeople({ id, version, mayTreat, onTreat }: Readonly<{ id: string; version: number; mayTreat: boolean; onTreat: (person: HrSalaryBonusPerson) => void }>) {
  const [search, setSearch] = useState("");
  const [state, setState] = useState<HrSalaryBonusLineState | "">("");
  const [page, setPage] = useState(1);
  const q = useDebouncedValue(search.trim(), 250);
  const list = useQuery({
    queryKey: [...BONUS_PEOPLE_KEY, id, version, state, q, page],
    queryFn: () => hrSalaryLeavingApi.bonusPeople(id, { page, ...(q ? { q } : {}), ...(state ? { state } : {}) }),
    placeholderData: keepPreviousData,
    ...SALARY_QUERY
  });
  const items = list.data?.items;
  return (
    <section aria-label="People of this year" className={HR_CARD_CLASS}>
      <h2 className="text-base font-semibold">People</h2>
      <div className="flex min-w-0 flex-wrap items-end gap-2">
        <div className="grid min-w-0 gap-1">
          <Label htmlFor="bonus-search">Search by name or employee ID</Label>
          <Input id="bonus-search" type="search" autoComplete="off" className="min-h-[44px]" value={search} onChange={(e) => { setSearch(e.target.value); setPage(1); }} />
        </div>
        <div className="grid min-w-0 gap-1">
          <Label htmlFor="bonus-state">Show</Label>
          <select id="bonus-state" className={HR_SELECT_CLASS} value={state} onChange={(e) => { setState(e.target.value as HrSalaryBonusLineState | ""); setPage(1); }}>
            <option value="">Everybody</option>
            {(Object.keys(BONUS_LINE_LABELS) as HrSalaryBonusLineState[]).map((s) => <option key={s} value={s}>{BONUS_LINE_LABELS[s]}</option>)}
          </select>
        </div>
      </div>
      {list.isLoading && <Skeleton className="h-40 w-full" aria-busy="true" aria-label="Loading people" />}
      {!list.isLoading && !list.data && <HrLoadError error={list.error} fallback="The people could not be loaded." onRetry={() => list.refetch()} />}
      {items?.length === 0 && <HrEmptyState icon={Users} title="Nobody here" description="Change the search or the filter." />}
      {items && items.length > 0 && <ul aria-label="Bonus by person" className="grid min-w-0 divide-y divide-border">{items.map((p) => <Person key={p.userId} person={p} mayTreat={mayTreat} onTreat={onTreat} />)}</ul>}
      {list.data && list.data.total > HR_SALARY_PAGE && <Pager page={page} total={list.data.total} size={HR_SALARY_PAGE} onPage={setPage} />}
    </section>
  );
}

function Person({ person: p, mayTreat, onTreat }: Readonly<{ person: HrSalaryBonusPerson; mayTreat: boolean; onTreat: (person: HrSalaryBonusPerson) => void }>) {
  return (
    <li className="grid min-w-0 gap-2 py-3">
      <div className="flex min-w-0 flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="break-words text-sm font-medium">{p.name}</p>
          {p.employeeCode && <p className="text-xs text-muted-foreground">{p.employeeCode}</p>}
        </div>
        <Tag tone={p.state === "REFUSED" || p.state === "DAYS_UNKNOWN" ? "warning" : "muted"}>{BONUS_LINE_LABELS[p.state]}</Tag>
      </div>
      {p.own && <p className="text-sm text-muted-foreground">Your own line: somebody else checks it.</p>}
      {p.reason && <p className="break-words text-sm">{p.reason}</p>}
      {p.days?.counted !== undefined && <p className="break-words text-sm">{`Days worked, by the decision for everybody: ${p.days.counted}. Days in attendance: ${p.days.recorded}.`}</p>}
      {p.days?.notUsed && <p className="break-words text-sm">{`Attendance settles the days worked: ${p.days.recorded}. The decision about them (${p.days.decided}) is not used.`}</p>}
      {p.days && p.days.decided !== null && !p.days.notUsed && <p className="break-words text-sm">{`Days worked, decided by a person: ${p.days.decided}. Days in attendance: ${p.days.recorded}. Paid without a record: ${p.days.withoutRecord}.`}</p>}
      {p.toPay !== null && p.state === "DUE" && <Facts label={`Bonus of ${p.name}`} rows={[{ name: "Bonus", value: inr(p.bonus) }, { name: "Paid during the year and taken off", value: inr(p.paidDuringYear) }, { name: "To pay", value: inr(p.toPay), strong: true }]} />}
      {!p.own && (p.steps.length > 0 || p.months.length > 0) && (
        <details className="min-w-0">
          <summary className="focus-ring flex min-h-[44px] cursor-pointer items-center rounded text-sm font-medium underline-offset-4 hover:underline">{`How was this worked out for ${p.name}?`}</summary>
          <div className="grid min-w-0 gap-3 pb-2">
            {p.daysWorked !== null && <p className="text-sm">{`Days worked: ${p.daysWorked}`}</p>}
            <ul aria-label={`Months of ${p.name}`} className="grid min-w-0 divide-y divide-border text-sm">
              {p.months.map((m) => <li key={m.month} className="flex min-w-0 flex-wrap justify-between gap-x-3 py-1"><span>{monthName(m.month)}</span><span className="tabular-nums">{`Wages ${inr(m.wages)}, earned ${inr(m.earned)}`}</span></li>)}
            </ul>
            <ul aria-label={`Steps of ${p.name}`} className="grid min-w-0 divide-y divide-border text-sm">
              {p.steps.map((s, i) => (
                <li key={`${s.label}-${i}`} className="grid min-w-0 py-2">
                  <span className="flex justify-between gap-3"><span className="min-w-0 break-words font-medium">{s.label}</span><span className="shrink-0 tabular-nums">{inr(s.amount)}</span></span>
                  <span className="break-words text-xs text-muted-foreground">{s.how}</span>
                </li>
              ))}
            </ul>
          </div>
        </details>
      )}
      {mayTreat && !p.own && <Button variant="outline" className="min-h-[44px] justify-self-start" aria-label={`Treat differently: ${p.name}`} onClick={() => onTreat(p)}>Treat differently</Button>}
    </li>
  );
}
