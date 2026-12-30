/** The "Statutory bonus" tab of Salary runs: the accounting years, and starting one. */
import { useQuery } from "@tanstack/react-query";
import { Gift } from "lucide-react";
import { useState } from "react";
import { Link, useNavigate } from "react-router";
import { HR_SALARY_BONUS_STATE_LABELS } from "@timesheet/shared";
import { BONUSES_KEY, hrSalaryLeavingApi } from "../../../services/hr-salary-leaving-api";
import { SALARY_QUERY } from "../../../services/hr-salary-api";
import { Tag } from "../../exit-work/exit-ui";
import { useHrWrite } from "../../joining/use-hr-write";
import { PayNotFound } from "../../pay/pay-ui";
import { HrLoadError, HR_CARD_CLASS } from "../../people/hr-org-ui";
import { HrEmptyState } from "../../people/ui";
import { Button } from "../../ui/button";
import { Input } from "../../ui/input";
import { Skeleton } from "../../ui/skeleton";
import { isHidden, Refusal } from "./shared";
import { accountingYear, BONUS_TONE, bonusPath } from "./words";

export function BonusList({ mayPrepare }: Readonly<{ mayPrepare: boolean }>) {
  const list = useQuery({ queryKey: BONUSES_KEY, queryFn: hrSalaryLeavingApi.bonuses, ...SALARY_QUERY });
  if (isHidden(list.error)) return <PayNotFound />;
  return (
    <div className="grid min-w-0 gap-4">
      <p className="text-sm text-muted-foreground">One accounting year at a time. People decide the percent and who gets none, another person approves it, and a usual salary run pays it.</p>
      {mayPrepare && <Start />}
      {list.isLoading && <Skeleton className="h-40 w-full" aria-busy="true" aria-label="Loading the years" />}
      {!list.isLoading && !list.data && <HrLoadError error={list.error} fallback="The years could not be loaded." onRetry={() => list.refetch()} />}
      {list.data?.items.length === 0 && <HrEmptyState icon={Gift} title="No bonus year yet" description="A year can be worked out once all twelve of its months are approved here." />}
      <ul aria-label="Bonus years" className="grid min-w-0 gap-3">
        {list.data?.items.map((b) => (
          <li key={b.id} className={HR_CARD_CLASS}>
            <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
              <h2 className="min-w-0 break-words text-base font-semibold">{accountingYear(b.firstMonth)}</h2>
              <span className="flex flex-wrap gap-2"><Tag tone={BONUS_TONE[b.state]}>{HR_SALARY_BONUS_STATE_LABELS[b.state]}</Tag>{b.trial && <Tag tone="warning">Trial</Tag>}</span>
            </div>
            <Button asChild variant="outline" className="min-h-[44px] justify-self-start">
              <Link to={bonusPath(b.id)} aria-label={`Open the bonus of ${accountingYear(b.firstMonth)}`}>Open</Link>
            </Button>
          </li>
        ))}
      </ul>
    </div>
  );
}

function Start() {
  const navigate = useNavigate();
  const [first, setFirst] = useState("");
  const write = useHrWrite<{ id: string }>("The year could not be started.");
  return (
    <form
      className={HR_CARD_CLASS}
      onSubmit={(e) => {
        e.preventDefault();
        write.run(() => hrSalaryLeavingApi.startBonus(first), (view) => navigate(bonusPath(view.id)));
      }}
    >
      <div className="flex min-w-0 flex-wrap items-end gap-2">
        <div className="grid min-w-0 gap-1">
          <label htmlFor="bonus-first-month" className="text-sm font-medium">First month of the accounting year</label>
          <Input id="bonus-first-month" type="month" required className="min-h-[44px]" value={first} onChange={(e) => setFirst(e.target.value)} />
        </div>
        <Button type="submit" className="min-h-[44px]" disabled={!first} aria-disabled={write.pending || undefined}>{write.pending ? "Starting…" : "Start year"}</Button>
      </div>
      <Refusal text={write.problem} />
    </form>
  );
}
