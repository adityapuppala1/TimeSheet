/**
 * Both regimes on the person's own figures, with the sums. The two sides look the same and come in the server's order: no
 * colour, badge, sorting or word favours one. Asked for on purpose, because every answer is recorded.
 */
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { HR_SALARY_TAX_REGIME_LABELS, type HrSalaryTaxSide } from "@timesheet/shared";
import { inr } from "../../../lib/hr-salary";
import { MY_TAX_KEY, hrSalaryTaxApi } from "../../../services/hr-salary-tax-api";
import { SALARY_QUERY } from "../../../services/hr-salary-api";
import { NoteBox, WorkCard } from "../../exit-work/exit-ui";
import { HrLoadError } from "../../people/hr-org-ui";
import { Button } from "../../ui/button";
import { Skeleton } from "../../ui/skeleton";
import { Facts, TrialNote } from "../salary-ui";

function Side({ side }: Readonly<{ side: HrSalaryTaxSide }>) {
  const name = HR_SALARY_TAX_REGIME_LABELS[side.regime];
  // The last step of the sum is the tax itself: it is said once, as the total.
  const total = side.steps.find((s) => s.code === "TAX_FOR_YEAR");
  return (
    <section aria-label={name} className="grid min-w-0 content-start gap-2 rounded-lg border border-border p-3">
      <h3 className="text-sm font-semibold">{name}</h3>
      {side.problem !== null ? (
        <p className="break-words text-sm">{side.problem}</p>
      ) : (
        <>
          <Facts label={`Sums of the ${name.toLowerCase()}`} rows={side.steps.filter((s) => s !== total).map((s) => ({ name: s.label, note: s.how, value: inr(s.amount) }))} />
          <Facts label={`Tax of the ${name.toLowerCase()}`} rows={[{ name: "Tax for the year", note: total?.how, value: inr(side.tax), strong: true }]} />
        </>
      )}
    </section>
  );
}

/** `version`: of the declaration on the screen, so a change is compared anew. */
export function TaxCompare({ year, version }: Readonly<{ year: string; version: string }>) {
  const [open, setOpen] = useState(false);
  const q = useQuery({ queryKey: [...MY_TAX_KEY, "compare", year, version], queryFn: () => hrSalaryTaxApi.compare(year), enabled: open, ...SALARY_QUERY, staleTime: Infinity, refetchOnReconnect: false });
  return (
    <WorkCard title="Compare the two regimes">
      <p className="text-sm text-muted-foreground">Both on your own figures, with every step of the sum.</p>
      <Button type="button" variant="outline" className="min-h-[44px] justify-self-start" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? "Hide the comparison" : "Show the comparison"}</Button>
      {open && q.isLoading && <Skeleton className="h-48 w-full" aria-busy="true" aria-label="Working out the comparison" />}
      {open && q.isError && <HrLoadError error={q.error} fallback="The comparison could not be worked out." onRetry={() => q.refetch()} />}
      {open && q.data && (
        <div className="grid min-w-0 gap-3" role="status">
          <TrialNote text={q.data.notChecked} />
          <NoteBox>
            <p className="font-semibold">{q.data.noAdvice}</p>
            <ul aria-label="What the sums rest on" className="list-disc pl-5">{q.data.basis.map((b) => <li key={b} className="break-words">{b}</li>)}</ul>
          </NoteBox>
          <div className="grid min-w-0 items-start gap-3 lg:grid-cols-2">
            {q.data.sides.map((side) => <Side key={side.regime} side={side} />)}
          </div>
        </div>
      )}
    </WorkCard>
  );
}
