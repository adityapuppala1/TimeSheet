/**
 * WHAT: People > Exits (Open, Left, Withdrawn) and one exit's page. Reads stay available with offboarding off (no
 * RequireHrms); write controls hide and a read-only banner shows. Routes live in App.tsx, before people/:userId.
 */
import { useQuery } from "@tanstack/react-query";
import { LogOut, Plus } from "lucide-react";
import { useState } from "react";
import { Link, useParams, useSearchParams } from "react-router";
import { permissions, type HrExitListView } from "@timesheet/shared";
import { HrExitDetail } from "../components/people/HrExitDetail";
import { HrExitList } from "../components/people/HrExitList";
import { HrExitRecordDialog } from "../components/people/HrExitRecordDialog";
import { HrPageHeader, HrTabsList } from "../components/people/ui";
import { Button } from "../components/ui/button";
import { Skeleton } from "../components/ui/skeleton";
import { Tabs, TabsContent, TabsTrigger } from "../components/ui/tabs";
import { HR_EXITS_OFF_BANNER, HR_EXITS_PAGE_DESCRIPTION, offboardingServerMessage } from "../lib/hr-offboarding";
import { runInBackground } from "../lib/run-in-background";
import { useHrmsStatus } from "../lib/use-hrms";
import { hrExitKey, hrExitsApi } from "../services/hr-api";
import { useAuthStore } from "../store/auth";

const NO_PERMISSIONS: string[] = [];
const VIEW_PARAM: Record<string, HrExitListView> = { left: "left", withdrawn: "withdrawn" };

export function PeopleExitsPage() {
  const [params, setParams] = useSearchParams();
  const status = useHrmsStatus();
  const held = useAuthStore((s) => s.user?.permissions) ?? NO_PERMISSIONS;
  const [recording, setRecording] = useState(false);
  const view: HrExitListView = VIEW_PARAM[params.get("view") ?? ""] ?? "open";
  const on = status?.enabled.offboarding === true;
  const canWrite = on && held.includes(permissions.HR_MANAGE);
  const setView = (v: string) => {
    const next = new URLSearchParams(params);
    if (v === "left" || v === "withdrawn") next.set("view", v);
    else next.delete("view");
    setParams(next, { replace: true });
  };
  return (
    <div className="grid min-w-0 gap-5">
      <HrPageHeader
        title="Exits"
        icon={LogOut}
        description={HR_EXITS_PAGE_DESCRIPTION}
        actions={
          canWrite ? (
            <Button className="min-h-[44px]" onClick={() => setRecording(true)}>
              <Plus className="h-4 w-4" aria-hidden="true" />
              Record an exit
            </Button>
          ) : undefined
        }
      />
      {status && !on && <p className="rounded-lg border border-border p-3 text-sm text-muted-foreground">{HR_EXITS_OFF_BANNER}</p>}
      <Tabs value={view} onValueChange={setView}>
        <HrTabsList className="h-auto w-full flex-wrap justify-start sm:w-fit">
          <TabsTrigger value="open" className="min-h-[44px]">
            Open
          </TabsTrigger>
          <TabsTrigger value="left" className="min-h-[44px]">
            Left
          </TabsTrigger>
          <TabsTrigger value="withdrawn" className="min-h-[44px]">
            Withdrawn
          </TabsTrigger>
        </HrTabsList>
        <TabsContent value={view}>
          <HrExitList view={view} />
        </TabsContent>
      </Tabs>
      {canWrite && <HrExitRecordDialog open={recording} onClose={() => setRecording(false)} />}
    </div>
  );
}

/** One exit: facts, actions, timeline, F&F, the exit checklist and the confidential section (HrExitDetail). */
export function PeopleExitPage() {
  const { exitId = "" } = useParams();
  const q = useQuery({ queryKey: hrExitKey(exitId), queryFn: () => hrExitsApi.get(exitId), retry: false, enabled: exitId !== "" });
  return (
    <div className="grid min-w-0 gap-5">
      <HrPageHeader title={q.data ? `${q.data.subject.name}'s exit` : "Exit"} icon={LogOut} crumbLabel="Exit" />
      <div>
        <Button asChild variant="outline" className="min-h-[44px]">
          <Link to="/app/people/exits">Back to Exits</Link>
        </Button>
      </div>
      {q.isLoading && <Skeleton className="h-40 w-full" aria-busy="true" aria-label="Loading the exit" />}
      {q.isError && (
        <div role="alert" className="grid min-w-0 gap-3 rounded-lg border border-destructive/40 p-4">
          <p className="text-sm text-destructive">{offboardingServerMessage(q.error)}</p>
          <div>
            <Button variant="outline" className="min-h-[44px]" onClick={() => runInBackground(q.refetch())}>
              Try again
            </Button>
          </div>
        </div>
      )}
      {q.data && <HrExitDetail exit={q.data} />}
    </div>
  );
}
