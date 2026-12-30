/**
 * WHAT: "Usage and health" at the top of Workspace settings > Buddy Chat, for super admins: does it work, what to do when not, and
 * totals over 7, 30 or 90 days next to the period before. Contract: packages/shared/src/buddy-dashboard.ts.
 */
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { AlertTriangle, ArrowDown } from "lucide-react";
import { useRef, useState } from "react";
import { BUDDY_DASHBOARD_DAYS, type BuddyDashboardDays } from "@timesheet/shared";
import { nothingCounted } from "../../../lib/buddy-dashboard";
import { runInBackground } from "../../../lib/run-in-background";
import { cn } from "../../../lib/utils";
import { BUDDY_DASHBOARD_KEY, buddyApi } from "../../../services/buddy-api";
import { Alert, AlertDescription, AlertTitle } from "../../ui/alert";
import { Button } from "../../ui/button";
import { Skeleton } from "../../ui/skeleton";
import { ByDay } from "./ByDay";
import { Figures } from "./Figures";
import { FilesFigures } from "./FilesHealth";
import { Status } from "./Status";

/** The server looks for problems every minute. */
const REFRESH_MS = 60_000;

/** `active`: this is the open tab (it stays mounted when it is not). */
export function UsageAndHealth({ active = true }: Readonly<{ active?: boolean }>) {
  const [days, setDays] = useState<BuddyDashboardDays>(30);
  const end = useRef<HTMLDivElement>(null);
  const answer = useQuery({ queryKey: [...BUDDY_DASHBOARD_KEY, days], queryFn: () => buddyApi.dashboard(days), enabled: active, refetchInterval: REFRESH_MS, placeholderData: keepPreviousData, retry: false });
  const { data } = answer;
  const waiting = answer.isPlaceholderData;

  return (
    <section aria-labelledby="buddy-health" className="grid min-w-0 gap-4" aria-busy={answer.isPending || waiting}>
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <h3 id="buddy-health" className="min-w-0 flex-1 basis-44 text-lg font-bold tracking-tight">Usage and health</h3>
        <div role="group" aria-label="Period" className="flex rounded-lg border border-border bg-muted p-0.5">
          {BUDDY_DASHBOARD_DAYS.map((n) => (
            <button key={n} type="button" aria-pressed={n === days} onClick={() => setDays(n)} className={cn("focus-ring min-h-[44px] rounded-md px-3 text-sm font-semibold", n === days ? "bg-card text-foreground shadow-xs" : "text-muted-foreground hover:text-foreground")}>
              {n} days
            </button>
          ))}
        </div>
        <Button variant="ghost" className="h-[44px]" onClick={() => end.current?.scrollIntoView({ block: "start" })}>
          <ArrowDown aria-hidden="true" /> Settings
        </Button>
      </div>

      {answer.isPending && (
        <div className="grid gap-3" role="status" aria-label="Loading usage and health">
          <Skeleton className="h-16 w-full" />
          <Skeleton className="h-40 w-full" />
        </div>
      )}
      {answer.isError && (
        <Alert variant={data ? "warning" : "destructive"}>
          <AlertTriangle />
          <AlertTitle>{data ? "These figures could not be refreshed" : "Usage and health could not be loaded"}</AlertTitle>
          <AlertDescription>
            <p>{data ? "What is shown was loaded earlier." : "Buddy Chat and its settings are not affected."} Check your connection, then try again.</p>
            <Button variant="outline" className="mt-2 min-h-[44px]" onClick={() => runInBackground(answer.refetch())}>Try again</Button>
          </AlertDescription>
        </Alert>
      )}
      {data && <Status data={data} />}
      {data?.files && <FilesFigures files={data.files} />}
      {data && nothingCounted(data) && (
        <p className="rounded-lg border border-dashed border-border p-6 text-center text-sm text-muted-foreground">
          {data.off ? "Nothing was counted before." : "Nothing has been counted yet. The first figures come about 10 minutes after Buddy Chat is switched on."}
        </p>
      )}
      {data && !nothingCounted(data) && (
        <div className={cn("grid min-w-0 gap-4", waiting && "opacity-60")}>
          <Figures data={data} />
          <ByDay series={data.series} />
          <p className="text-xs text-muted-foreground">Totals only: no names and no message content. A figure that stands for fewer than 5 people is not shown. Somebody is active who wrote a message, or read one that was sent in that time.</p>
        </div>
      )}
      <div ref={end} className="scroll-mt-20" />
    </section>
  );
}
