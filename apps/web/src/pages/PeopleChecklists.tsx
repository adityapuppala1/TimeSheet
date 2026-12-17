/**
 * WHAT: People > Checklists (in progress, unassigned, finished) and one run's page. Reads stay available with
 * onboarding off (no RequireHrms); write controls hide and a read-only banner shows. Routes live in App.tsx.
 */
import { useQuery } from "@tanstack/react-query";
import { ListChecks } from "lucide-react";
import { Link, useParams, useSearchParams } from "react-router";
import { HrChecklistFinished, HrChecklistInProgress, HrChecklistUnassigned } from "../components/people/HrChecklistRuns";
import { HrChecklistRunView } from "../components/people/HrChecklistRunView";
import { HrPageHeader, HrTabsList } from "../components/people/ui";
import { Button } from "../components/ui/button";
import { Skeleton } from "../components/ui/skeleton";
import { Tabs, TabsContent, TabsTrigger } from "../components/ui/tabs";
import { HR_CHECKLISTS_OFF_BANNER, HR_OFFBOARDING_CHECKLISTS_OFF_BANNER, checklistServerMessage } from "../lib/hr-checklists";
import { runInBackground } from "../lib/run-in-background";
import { useHrmsStatus } from "../lib/use-hrms";
import { hrChecklistRunKey, hrChecklistsApi } from "../services/hr-api";

const VIEWS = ["open", "unassigned", "finished"] as const;
type View = (typeof VIEWS)[number];
const VIEW_PARAM: Record<string, View> = { unassigned: "unassigned", finished: "finished" };

export function PeopleChecklistsPage() {
  const [params, setParams] = useSearchParams();
  const status = useHrmsStatus();
  const view: View = VIEW_PARAM[params.get("view") ?? ""] ?? "open";
  const setView = (v: string) => {
    const next = new URLSearchParams(params);
    if (v === "unassigned" || v === "finished") next.set("view", v);
    else next.delete("view");
    setParams(next, { replace: true });
  };
  return (
    <div className="grid min-w-0 gap-5">
      <HrPageHeader title="Checklists" icon={ListChecks} description="Joining checklists in progress, and tasks that need an owner." />
      {status && !status.enabled.onboarding && <p className="rounded-lg border border-border p-3 text-sm text-muted-foreground">{HR_CHECKLISTS_OFF_BANNER}</p>}
      {status && status.entitled.offboarding && !status.enabled.offboarding && <p className="rounded-lg border border-border p-3 text-sm text-muted-foreground">{HR_OFFBOARDING_CHECKLISTS_OFF_BANNER}</p>}
      <Tabs value={view} onValueChange={setView}>
        <HrTabsList className="h-auto w-full flex-wrap justify-start sm:w-fit">
          <TabsTrigger value="open" className="min-h-[44px]">
            In progress
          </TabsTrigger>
          <TabsTrigger value="unassigned" className="min-h-[44px]">
            Unassigned
          </TabsTrigger>
          <TabsTrigger value="finished" className="min-h-[44px]">
            Finished
          </TabsTrigger>
        </HrTabsList>
        <TabsContent value="open">
          <HrChecklistInProgress />
        </TabsContent>
        <TabsContent value="unassigned">
          <HrChecklistUnassigned />
        </TabsContent>
        <TabsContent value="finished">
          <HrChecklistFinished />
        </TabsContent>
      </Tabs>
    </div>
  );
}

export function PeopleChecklistRunPage() {
  const { runId = "" } = useParams();
  const q = useQuery({ queryKey: hrChecklistRunKey(runId), queryFn: () => hrChecklistsApi.run(runId), retry: false, enabled: runId !== "" });
  return (
    <div className="grid min-w-0 gap-5">
      <HrPageHeader title="Joining checklist" icon={ListChecks} />
      <div>
        <Button asChild variant="outline" className="min-h-[44px]">
          <Link to="/app/people/checklists">Back to checklists</Link>
        </Button>
      </div>
      {q.isLoading && (
        <div className="grid gap-3" aria-busy="true" aria-label="Loading the checklist">
          <Skeleton className="h-24 w-full" />
          <Skeleton className="h-16 w-full" />
        </div>
      )}
      {q.isError && (
        <div role="alert" className="grid min-w-0 gap-3 rounded-lg border border-destructive/40 p-4">
          <p className="text-sm text-destructive">{checklistServerMessage(q.error, "Could not load this checklist.")}</p>
          <div>
            <Button variant="outline" className="min-h-[44px]" onClick={() => runInBackground(q.refetch())}>
              Try again
            </Button>
          </div>
        </div>
      )}
      {q.data && <HrChecklistRunView run={q.data} />}
    </div>
  );
}
