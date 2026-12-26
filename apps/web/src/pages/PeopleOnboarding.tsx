/**
 * WHAT: People > Onboarding (Upcoming, Joined, Withdrawn) and the pre-joiner's own page (Task 9 fills it).
 * Reads stay available with onboarding off (no RequireHrms); write controls hide and a read-only banner shows.
 */
import { useQuery } from "@tanstack/react-query";
import { Plus, UserPlus } from "lucide-react";
import { useState } from "react";
import { useParams, useSearchParams } from "react-router";
import { permissions, type HrPreJoinerListStatus } from "@timesheet/shared";
import { JoinerPageTabs } from "../components/joining/JoinerPageTabs";
import { JoiningNumbersSection } from "../components/joining/JoiningNumbers";
import { HrPreJoinerDetail } from "../components/people/HrPreJoinerDetail";
import { HrPreJoinerDialog } from "../components/people/HrPreJoinerDialog";
import { HrPreJoinerList } from "../components/people/HrPreJoinerList";
import { HrSeatHeadroomBanner } from "../components/people/HrSeatHeadroomBanner";
import { HrPageHeader, HrTabsList } from "../components/people/ui";
import { Button } from "../components/ui/button";
import { Skeleton } from "../components/ui/skeleton";
import { Tabs, TabsContent, TabsTrigger } from "../components/ui/tabs";
import { HR_PRE_JOINERS_OFF_BANNER, HR_PRE_JOINERS_PAGE_DESCRIPTION, preJoinerServerMessage } from "../lib/hr-pre-joiners";
import { runInBackground } from "../lib/run-in-background";
import { useHrmsStatus } from "../lib/use-hrms";
import { hrPreJoinerKey, hrPreJoinersApi } from "../services/hr-api";
import { useAuthStore } from "../store/auth";

const NO_PERMISSIONS: string[] = [];
const VIEW_PARAM: Record<string, HrPreJoinerListStatus> = { joined: "joined", withdrawn: "withdrawn" };

export function PeopleOnboardingPage() {
  const [params, setParams] = useSearchParams();
  const status = useHrmsStatus();
  const held = useAuthStore((s) => s.user?.permissions) ?? NO_PERMISSIONS;
  const [adding, setAdding] = useState(false);
  const view: HrPreJoinerListStatus = VIEW_PARAM[params.get("view") ?? ""] ?? "upcoming";
  const on = status?.enabled.onboarding === true;
  const canWrite = on && held.includes(permissions.HR_MANAGE);
  const setView = (v: string) => {
    const next = new URLSearchParams(params);
    if (v === "joined" || v === "withdrawn") next.set("view", v);
    else next.delete("view");
    setParams(next, { replace: true });
  };
  return (
    <div className="grid min-w-0 gap-5">
      <HrPageHeader
        title="Onboarding"
        icon={UserPlus}
        description={HR_PRE_JOINERS_PAGE_DESCRIPTION}
        actions={
          canWrite ? (
            <Button className="min-h-[44px]" onClick={() => setAdding(true)}>
              <Plus className="h-4 w-4" aria-hidden="true" />
              Add joiner
            </Button>
          ) : undefined
        }
      />
      {status && !on && <p className="rounded-lg border border-border p-3 text-sm text-muted-foreground">{HR_PRE_JOINERS_OFF_BANNER}</p>}
      <HrSeatHeadroomBanner />
      <JoiningNumbersSection />
      <Tabs value={view} onValueChange={setView}>
        <HrTabsList className="h-auto w-full flex-wrap justify-start sm:w-fit">
          <TabsTrigger value="upcoming" className="min-h-[44px]">
            Upcoming
          </TabsTrigger>
          <TabsTrigger value="joined" className="min-h-[44px]">
            Joined
          </TabsTrigger>
          <TabsTrigger value="withdrawn" className="min-h-[44px]">
            Withdrawn
          </TabsTrigger>
        </HrTabsList>
        <TabsContent value={view}>
          <HrPreJoinerList status={view} />
        </TabsContent>
      </Tabs>
      {canWrite && <HrPreJoinerDialog open={adding} preJoiner={null} onClose={() => setAdding(false)} />}
    </div>
  );
}

/** One joiner: facts, contact (HR only), documents, joining checklist, and edit / accept / withdraw / convert (HrPreJoinerDetail). */
export function PeopleOnboardingPersonPage() {
  const { preJoinerId = "" } = useParams();
  const q = useQuery({ queryKey: hrPreJoinerKey(preJoinerId), queryFn: () => hrPreJoinersApi.get(preJoinerId), retry: false, enabled: preJoinerId !== "" });
  return (
    <div className="grid min-w-0 gap-5">
      <HrPageHeader title={q.data?.name ?? "Joiner"} icon={UserPlus} />
      {q.isLoading && <Skeleton className="h-24 w-full" aria-busy="true" aria-label="Loading the joiner" />}
      {q.isError && (
        <div role="alert" className="grid min-w-0 gap-3 rounded-lg border border-destructive/40 p-4">
          <p className="text-sm text-destructive">{preJoinerServerMessage(q.error, "Could not load this joiner.")}</p>
          <div>
            <Button variant="outline" className="min-h-[44px]" onClick={() => runInBackground(q.refetch())}>
              Try again
            </Button>
          </div>
        </div>
      )}
      {q.data && <JoinerPageTabs joiner={q.data} overview={<HrPreJoinerDetail preJoiner={q.data} />} />}
    </div>
  );
}
