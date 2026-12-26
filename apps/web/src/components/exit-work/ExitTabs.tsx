/** The phase 8 parts of People > Exits: the four figures of now, the clearance and settlement lists. */
import { useQuery } from "@tanstack/react-query";
import { AlarmClock, CircleCheck, DoorOpen, ListChecks, Wallet } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router";
import { HR_EXIT_WORK_PAGE_SIZE, canChangeHrSettings, type HrExitWorkFilter } from "@timesheet/shared";
import { hrSettingsHref } from "../../lib/hr-settings-section";
import { useHrmsStatus } from "../../lib/use-hrms";
import { useAuthStore } from "../../store/auth";
import { LeaverRows, Pager } from "../../pages/ExitWork";
import { HR_EXIT_SETTINGS_KEY, HR_EXIT_WORK_KEY, hrExitWorkApi } from "../../services/hr-exit-work-api";
import { HrLoadError } from "../people/hr-org-ui";
import { HrEmptyState, HrStatTile } from "../people/ui";
import { Skeleton } from "../ui/skeleton";
import { numbersKey } from "./ExitNumbers";
import { NoteBox } from "./exit-ui";

export function ExitKpis({ configure }: Readonly<{ configure: boolean }>) {
  const entitled = useHrmsStatus()?.entitled.offboarding === true;
  const maySet = useAuthStore((s) => canChangeHrSettings(s.user));
  const numbers = useQuery({ queryKey: numbersKey(null), queryFn: () => hrExitWorkApi.numbers(null), enabled: entitled, retry: false });
  const settings = useQuery({ queryKey: HR_EXIT_SETTINGS_KEY, queryFn: hrExitWorkApi.settings, enabled: entitled && configure, retry: false });
  const now = numbers.data?.now;
  return (
    <>
      {now && (
        <div className="grid min-w-0 grid-cols-2 gap-3 lg:grid-cols-4">
          <HrStatTile label="Open exits" value={now.open} icon={<DoorOpen className="h-4 w-4" />} />
          <HrStatTile label="Due within 7 days" value={now.settlementDueIn7Days} icon={<Wallet className="h-4 w-4" />} />
          <HrStatTile label="Overdue settlements" value={now.settlementOverdue} icon={<AlarmClock className="h-4 w-4" />} />
          <HrStatTile label="Late clearances" value={now.clearanceLate} icon={<ListChecks className="h-4 w-4" />} />
        </div>
      )}
      {settings.data && !settings.data.clearanceOn && (
        <NoteBox>
          Clearance is off: departments are not asked to clear a leaver.{" "}
          {maySet && (
            <Link to={hrSettingsHref("exits")} className="focus-ring inline-flex min-h-[44px] items-center rounded font-medium text-primary hover:underline">
              Exit settings
            </Link>
          )}
        </NoteBox>
      )}
    </>
  );
}

export function ExitWorkTab({ filter }: Readonly<{ filter: HrExitWorkFilter }>) {
  const [page, setPage] = useState(1);
  const q = useQuery({ queryKey: [...HR_EXIT_WORK_KEY, "list", filter, page], queryFn: () => hrExitWorkApi.list(filter, page), retry: false });
  if (q.isLoading) return <Skeleton className="h-40 w-full" aria-busy="true" aria-label="Loading" />;
  if (!q.data) return <HrLoadError error={q.error} fallback="The list could not be loaded." onRetry={() => q.refetch()} />;
  return (
    <div className="grid min-w-0 gap-3">
      {q.data.items.length === 0 && <HrEmptyState icon={CircleCheck} title="Nothing here" description={filter === "SETTLEMENT" ? "No settlement waits to be paid." : "No exit has anything open."} />}
      <LeaverRows items={q.data.items} hr />
      {q.data.total > HR_EXIT_WORK_PAGE_SIZE && <Pager page={page} total={q.data.total} size={HR_EXIT_WORK_PAGE_SIZE} onPage={setPage} />}
    </div>
  );
}
