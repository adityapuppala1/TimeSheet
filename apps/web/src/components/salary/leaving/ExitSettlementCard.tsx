/** Next to the exit record: the way into the final settlement under Salary and tax. Only for who prepares, approves or views salary. */
import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "react-router";
import { readsRuns } from "../../../lib/hr-salary";
import { useSalaryAccess, useSalaryModule } from "../../../lib/use-hr-salary";
import { useAuthStore } from "../../../store/auth";
import { hrSalaryLeavingApi, SETTLEMENTS_KEY } from "../../../services/hr-salary-leaving-api";
import { SALARY_QUERY } from "../../../services/hr-salary-api";
import { WorkCard } from "../../exit-work/exit-ui";
import { useHrWrite } from "../../joining/use-hr-write";
import { HrLoadError } from "../../people/hr-org-ui";
import { Button } from "../../ui/button";
import { Skeleton } from "../../ui/skeleton";
import { RunStateTag } from "../salary-ui";
import { isHidden, Refusal } from "./shared";
import { settlementPath } from "./words";

export function ExitSettlementCard({ exitId, personId, accepted }: Readonly<{ exitId: string; personId: string; accepted: boolean }>) {
  const { enabled } = useSalaryModule();
  const access = useSalaryAccess().data;
  const self = useAuthStore((s) => s.user?.id);
  // One's own settlement is never shown to oneself.
  if (!enabled || !readsRuns(access) || !accepted || self === personId) return null;
  return <Card exitId={exitId} />;
}

function Card({ exitId }: Readonly<{ exitId: string }>) {
  const navigate = useNavigate();
  const list = useQuery({ queryKey: SETTLEMENTS_KEY, queryFn: hrSalaryLeavingApi.settlements, ...SALARY_QUERY });
  const write = useHrWrite<{ run: { id: string } }>("The settlement could not be started.");
  if (isHidden(list.error)) return null;
  const waits = list.data?.waiting.some((w) => w.exitId === exitId);
  // One that was thrown away is no settlement while the exit waits for another.
  const own = list.data?.items.filter((r) => r.exitId === exitId) ?? [];
  const row = own.find((r) => r.state !== "DISCARDED") ?? (waits ? undefined : own[0]);
  return (
    <WorkCard title="Final settlement under Salary and tax" badge={row && <RunStateTag state={row.state} />}>
      {list.isLoading && <Skeleton className="h-12 w-full" aria-busy="true" aria-label="Loading the final settlement" />}
      {!list.isLoading && !list.data && <HrLoadError error={list.error} fallback="The final settlement could not be loaded." onRetry={() => list.refetch()} />}
      {row && (
        <Button asChild variant="outline" className="min-h-[44px] justify-self-start">
          <Link to={settlementPath(row.id)}>Open the final settlement</Link>
        </Button>
      )}
      {!row && waits && (
        <Button className="min-h-[44px] justify-self-start" aria-disabled={write.pending || undefined} onClick={() => write.run(() => hrSalaryLeavingApi.startSettlement(exitId), (view) => navigate(settlementPath(view.run.id)))}>Start the final settlement</Button>
      )}
      {list.data && !row && !waits && <p className="text-sm text-muted-foreground">No settlement has been started. It can begin on the last working day of an accepted exit, by somebody who prepares salary.</p>}
      <Refusal text={write.problem} />
    </WorkCard>
  );
}
