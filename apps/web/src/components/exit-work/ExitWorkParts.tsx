/** The phase 8 cards of an exit, in the mockup's two columns. Used by the HR exit page. */
import { useQuery } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { canConfigureHrms, type HrExitReturnedAsset } from "@timesheet/shared";
import { exitMessage } from "../../lib/hr-exit-work";
import { hrExitWorkApi, hrExitWorkKey } from "../../services/hr-exit-work-api";
import { useAuthStore } from "../../store/auth";
import { PersonAssetsCard } from "../assets/PersonAssetsCard";
import { HrLoadError } from "../people/hr-org-ui";
import { Skeleton } from "../ui/skeleton";
import { ClearanceCard } from "./ClearanceCard";
import { LettersCard, PositionCard, SettlementCard } from "./SideCards";

/**
 * Two columns from lg: clearance, letters and then `children` on the left; settlement, position and equipment
 * on the right. On a phone the right column comes before `children`.
 */
export function ExitWorkParts({ exitId, personId, name, children }: Readonly<{ exitId: string; personId: string; name: string; children?: ReactNode }>) {
  const user = useAuthStore((s) => s.user);
  const q = useQuery({ queryKey: hrExitWorkKey(exitId), queryFn: () => hrExitWorkApi.work(exitId), retry: false });
  const assets = (returned?: HrExitReturnedAsset[]) => <PersonAssetsCard subject="people" id={personId} name={name} title="Equipment to return" returned={returned} />;
  if (q.isLoading) return <Skeleton className="h-40 w-full" aria-busy="true" aria-label="Loading clearance and settlement" />;
  // Nothing of this phase for this exit or reader: the equipment card stays where it was.
  const status = (q.error as { response?: { status?: number } } | null)?.response?.status;
  if (status === 404 || status === 403 || (q.data && !Array.isArray(q.data.areas))) {
    return (
      <div className="grid min-w-0 gap-4">
        {assets()}
        {children}
      </div>
    );
  }
  if (!q.data) {
    return (
      <div className="grid min-w-0 gap-4">
        <HrLoadError error={q.error} fallback={exitMessage(q.error, "Clearance and settlement could not be loaded.")} onRetry={() => q.refetch()} />
        {assets()}
        {children}
      </div>
    );
  }
  const work = q.data;
  return (
    <div className="grid min-w-0 items-start gap-4 lg:grid-cols-[minmax(0,1fr)_20rem] lg:grid-rows-[auto_1fr]">
      <div className="grid min-w-0 gap-4">
        <ClearanceCard work={work} canConfigure={canConfigureHrms(user)} />
        <LettersCard work={work} />
      </div>
      <div className="grid min-w-0 gap-4 lg:col-start-2 lg:row-span-2 lg:row-start-1">
        <SettlementCard work={work} />
        <PositionCard work={work} />
        {assets(work.equipmentReturned ?? [])}
      </div>
      <div className="grid min-w-0 gap-4">{children}</div>
    </div>
  );
}
