/** The choices people sent. The list has no family data and no amounts; opening one is on record. */
import { Filters } from "../phone/money/parts";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { HR_BENEFIT_END_LABELS, HR_BENEFIT_LEVEL_LABELS, HR_BENEFIT_OCCASION_LABELS, HR_BENEFIT_PAGE_SIZE, HR_BENEFIT_STATUS_LABELS, hrBenefitStatuses, type HrBenefitDeskRow, type HrBenefitPlanRow, type HrBenefitStatus } from "@timesheet/shared";
import { useDebouncedValue } from "../../hooks/use-debounced-value";
import { choiceTitle } from "../../lib/hr-benefits";
import { longDay } from "../../lib/hr-requisitions";
import { HR_BENEFITS_KEY, hrBenefitsApi } from "../../services/hr-benefits-api";
import { HrPager } from "../hiring/HrPager";
import { Load } from "../joining/joining-ui";
import { HrField, HR_SELECT_CLASS, HrReadOnlyNote } from "../people/hr-org-ui";
import { HrEmptyState } from "../people/ui";
import { PersonLine } from "../support/support-ui";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { BenefitStatusBadge } from "./BenefitParts";
import { ChoiceSheet } from "./ChoiceSheet";

const ROW = "grid min-w-0 grid-cols-1 items-center gap-x-4 gap-y-1.5 p-3 lg:grid-cols-[minmax(0,2fr)_minmax(0,2fr)_minmax(0,2fr)_12rem_5rem]";
export const OPEN_NOTE = "Opening a choice shows family and nominee details. Each opening is recorded.";

const statusWord = (s: HrBenefitStatus) => (s === "SUBMITTED" ? "To decide" : HR_BENEFIT_STATUS_LABELS[s]);

/** Which filters are on, for the line that folds them. */
export function filterWords(filters: { status: HrBenefitStatus | ""; planId: string; q: string }, plans: ReadonlyArray<{ id: string; name: string }>): string {
  const on = [filters.status && statusWord(filters.status), plans.find((plan) => plan.id === filters.planId)?.name, filters.q.trim()].filter(Boolean);
  return on.length === 0 ? "Filters" : `Filters: ${on.join(", ")}`;
}

export function ChoicesTab({ plans }: Readonly<{ plans: HrBenefitPlanRow[] }>) {
  const [filters, setFilters] = useState({ status: "SUBMITTED" as HrBenefitStatus | "", planId: "", q: "" });
  const [page, setPage] = useState(1);
  const [open, setOpen] = useState<string | null>(null);
  const q = useDebouncedValue(filters.q.trim(), 300);
  const query = { status: filters.status || undefined, planId: filters.planId || undefined, q: q || undefined, page: String(page) };
  const list = useQuery({ queryKey: [...HR_BENEFITS_KEY, "choices", query], queryFn: () => hrBenefitsApi.choices(query), placeholderData: keepPreviousData, retry: false });
  const set = (patch: Partial<typeof filters>) => {
    setFilters((now) => ({ ...now, ...patch }));
    setPage(1);
  };
  return (
    <div className="grid min-w-0 gap-4">
      <Filters summary={filterWords(filters, plans)}>
      <div className="grid min-w-0 grid-cols-1 items-end gap-3 sm:grid-cols-3">
        <HrField label="Status">
          {(p) => (
            <select {...p} className={HR_SELECT_CLASS} value={filters.status} onChange={(e) => set({ status: e.target.value as HrBenefitStatus | "" })}>
              <option value="">Every status</option>
              {hrBenefitStatuses.map((s) => <option key={s} value={s}>{statusWord(s)}</option>)}
            </select>
          )}
        </HrField>
        <HrField label="Plan">
          {(p) => (
            <select {...p} className={HR_SELECT_CLASS} value={filters.planId} onChange={(e) => set({ planId: e.target.value })}>
              <option value="">All plans</option>
              {plans.map((plan) => <option key={plan.id} value={plan.id}>{plan.name}</option>)}
            </select>
          )}
        </HrField>
        <HrField label="Name">{(p) => <Input {...p} type="search" maxLength={100} value={filters.q} onChange={(e) => set({ q: e.target.value })} />}</HrField>
      </div>
      </Filters>
      <HrReadOnlyNote><span id="benefit-open-note">{OPEN_NOTE}</span></HrReadOnlyNote>
      <Load q={list} fallback="The choices could not be loaded.">
        {(found) => (
          <>
            <p className="text-sm text-muted-foreground">{found.waiting === 1 ? "1 choice waits for a decision." : `${found.waiting} choices wait for a decision.`}</p>
            {found.total === 0 ? <HrEmptyState title="Nothing here" description="Nothing matches these filters." /> : <Rows items={found.rows} onOpen={setOpen} />}
            <HrPager page={found.page} total={found.total} size={HR_BENEFIT_PAGE_SIZE} onPage={setPage} />
          </>
        )}
      </Load>
      {open !== null && <ChoiceSheet key={open} id={open} onClose={() => setOpen(null)} />}
    </div>
  );
}

function daysOf(r: HrBenefitDeskRow): string {
  const from = `${r.choice === "ENROL" ? "Cover from" : "From"} ${longDay(r.startsOn)}`;
  const to = r.endsOn ? ` to ${longDay(r.endsOn)}` : "";
  const why = r.endReason ? ` (${HR_BENEFIT_END_LABELS[r.endReason].toLowerCase()})` : "";
  return from + to + why;
}

function Rows({ items, onOpen }: Readonly<{ items: HrBenefitDeskRow[]; onOpen: (id: string) => void }>) {
  return (
    <ul className="grid min-w-0 grid-cols-1 divide-y divide-border rounded-xl border border-border bg-card shadow-xs">
      {items.map((r) => (
        <li key={r.id} className={ROW}>
          <PersonLine name={r.person.name} sub={r.windowCancelled ? "Yearly window, cancelled since" : HR_BENEFIT_OCCASION_LABELS[r.occasion]} />
          <p className="min-w-0 break-words text-sm font-medium">{[choiceTitle(r), r.level && HR_BENEFIT_LEVEL_LABELS[r.level]].filter(Boolean).join(" · ")}</p>
          <p className="min-w-0 text-sm text-muted-foreground">{daysOf(r)}</p>
          <div><BenefitStatusBadge status={r.status} /></div>
          <Button variant="outline" className="min-h-[44px]" aria-describedby="benefit-open-note" aria-label={`Open the choice of ${r.person.name}: ${choiceTitle(r)}`} onClick={() => onOpen(r.id)}>Open</Button>
        </li>
      ))}
    </ul>
  );
}
