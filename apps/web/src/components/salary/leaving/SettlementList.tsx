/** The "Final settlements" tab of Salary runs: exits that wait for one, and the ones there are. No amounts here. */
import { useQuery } from "@tanstack/react-query";
import { LogOut } from "lucide-react";
import { Link, useNavigate } from "react-router";
import type { HrSalarySettlementRow } from "@timesheet/shared";
import { dayName, monthName } from "../../../lib/hr-salary";
import { hrSalaryLeavingApi, SETTLEMENTS_KEY } from "../../../services/hr-salary-leaving-api";
import { SALARY_QUERY } from "../../../services/hr-salary-api";
import { Tag } from "../../exit-work/exit-ui";
import { useHrWrite } from "../../joining/use-hr-write";
import { PayNotFound } from "../../pay/pay-ui";
import { HrLoadError, HR_CARD_CLASS } from "../../people/hr-org-ui";
import { HrEmptyState } from "../../people/ui";
import { Button } from "../../ui/button";
import { Skeleton } from "../../ui/skeleton";
import { RunStateTag } from "../salary-ui";
import { isHidden, Refusal } from "./shared";
import { settlementPath } from "./words";

export function SettlementList() {
  const navigate = useNavigate();
  const list = useQuery({ queryKey: SETTLEMENTS_KEY, queryFn: hrSalaryLeavingApi.settlements, ...SALARY_QUERY });
  const write = useHrWrite<{ run: { id: string } }>("The settlement could not be started.");
  if (isHidden(list.error)) return <PayNotFound />;
  if (list.isLoading) return <Skeleton className="h-40 w-full" aria-busy="true" aria-label="Loading final settlements" />;
  if (!list.data) return <HrLoadError error={list.error} fallback="The final settlements could not be loaded." onRetry={() => list.refetch()} />;
  const { items, waiting } = list.data;
  const start = (exitId: string) => write.run(() => hrSalaryLeavingApi.startSettlement(exitId), (view) => navigate(settlementPath(view.run.id)));
  return (
    <div className="grid min-w-0 gap-4">
      <p className="text-sm text-muted-foreground">A final settlement begins from an accepted exit, on the last working day or later. Wages and gratuity are two payments with two last days.</p>
      <Refusal text={write.problem} />
      {waiting.length > 0 && (
        <section aria-label="Waiting for a settlement" className={HR_CARD_CLASS}>
          <h2 className="text-base font-semibold">Waiting for a settlement</h2>
          <ul aria-label="Exits without a settlement" className="grid min-w-0 divide-y divide-border">
            {waiting.map((e) => (
              <li key={e.exitId} className="flex min-w-0 flex-wrap items-center justify-between gap-2 py-2">
                <div className="min-w-0">
                  <p className="break-words text-sm font-medium">{e.person?.name ?? "Former user"}</p>
                  <p className="text-xs text-muted-foreground">{`Last working day ${dayName(e.lastDay)}`}</p>
                </div>
                <Button className="min-h-[44px]" aria-label={`Start settlement of ${e.person?.name ?? "this person"}`} aria-disabled={write.pending || undefined} onClick={() => start(e.exitId)}>Start settlement</Button>
              </li>
            ))}
          </ul>
        </section>
      )}
      {items.length === 0 && <HrEmptyState icon={LogOut} title="No final settlement yet" description="One is started here or on the page of an exit." />}
      <ul aria-label="Final settlements" className="grid min-w-0 gap-3">
        {items.map((row) => <Row key={row.id} row={row} />)}
      </ul>
    </div>
  );
}

const payLine = (label: string, due: string | null, paid: string | null): string => {
  if (paid) return `${label}: paid on ${dayName(paid)}`;
  return due ? `${label}: last day ${dayName(due)}, not recorded as paid` : `${label}: not worked out yet`;
};

function Row({ row }: Readonly<{ row: HrSalarySettlementRow }>) {
  const name = row.person?.name ?? "Former user";
  return (
    <li className={HR_CARD_CLASS}>
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
        <h2 className="min-w-0 break-words text-base font-semibold">{name}</h2>
        <span className="flex flex-wrap gap-2"><RunStateTag state={row.state} />{row.trial && <Tag tone="warning">Trial</Tag>}</span>
      </div>
      <p className="break-words text-sm">{`Last working day ${dayName(row.lastDay)}, settlement of ${monthName(row.month)}.`}</p>
      <p className="break-words text-xs text-muted-foreground">{payLine("Wages", row.wagesDueOn, row.wagesPaidOn)}</p>
      <p className="break-words text-xs text-muted-foreground">{payLine("Gratuity", row.gratuityDueOn, row.gratuityPaidOn)}</p>
      <Button asChild variant="outline" className="min-h-[44px] justify-self-start">
        <Link to={settlementPath(row.id)} aria-label={`Open the final settlement of ${name}`}>Open</Link>
      </Button>
    </li>
  );
}
