/**
 * Attendance > Roster (?tab=roster). Everybody sees their own week; a planner also gets the team board and the swaps
 * that wait. The view, the team and the week live in the address.
 */
import { useQuery } from "@tanstack/react-query";
import { ChevronLeft, ChevronRight, PowerOff, Users2 } from "lucide-react";
import { useState } from "react";
import { Link, useSearchParams } from "react-router";
import { ROSTER_WEEKS_AHEAD, rosterAddDays, rosterWeekday, rosterWeekStart } from "@timesheet/shared";
import { ROSTER_KEY, rosterApi, rosterShown, useRosterStatus } from "../../../lib/roster-api";
import { useAuthStore } from "../../../store/auth";
import { canOpenWorkspaceSettings } from "../../../utils/settings-tabs";
import { HrLoadError, HR_SELECT_CLASS } from "../../people/hr-org-ui";
import { HrEmptyState } from "../../people/ui";
import { Button } from "../../ui/button";
import { Skeleton } from "../../ui/skeleton";
import { Segmented } from "../attendance-ui";
import { weekRange, type Edits } from "./logic";
import { MyRoster } from "./MyRoster";
import { SwapRequests } from "./Swaps";
import { TeamBoard } from "./TeamBoard";

export type RosterView = "team" | "mine" | "swaps";

export const ROSTER_HEADERS: Record<RosterView, { title: string; description: string }> = {
  team: { title: "Team roster", description: "Plan the week, then publish it." },
  mine: { title: "My roster", description: "Your week and your team’s." },
  swaps: { title: "Swap requests", description: "Agreed by both people." }
};

/** Which view the address asks for, as far as the caller may have it. */
export function rosterView(params: URLSearchParams, plans: boolean): RosterView {
  const asked = params.get("view");
  if (!plans) return "mine";
  return asked === "mine" || asked === "swaps" ? asked : "team";
}

const mondayOrNone = (value: string | null) => (value && /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value)) && rosterWeekday(value) === 1 ? value : undefined);

export function RosterTab() {
  const status = useRosterStatus();
  const [params, setParams] = useSearchParams();
  const maySet = useAuthStore((s) => canOpenWorkspaceSettings(s.user));
  const store = useState<Record<string, Edits>>({});
  const plans = Boolean(status?.plans);
  const view = rosterView(params, plans);
  const asked = mondayOrNone(params.get("week"));
  // The server's week and day. Nothing here reads the browser clock.
  const current = useQuery({ queryKey: [...ROSTER_KEY, "my", "now"], queryFn: () => rosterApi.my(), enabled: rosterShown(status) && !status?.today, retry: false });
  const teams = useQuery({ queryKey: [...ROSTER_KEY, "teams"], queryFn: rosterApi.teams, enabled: plans, retry: false });

  if (!status) return <Skeleton className="h-64 w-full" />;
  if (!rosterShown(status)) {
    return (
      <HrEmptyState
        icon={PowerOff}
        title="The roster is switched off"
        description="People follow their usual shifts."
        action={maySet ? <Button asChild variant="outline" className="min-h-[44px]"><Link to="/app/settings?tab=attendance">Roster settings</Link></Button> : undefined}
      />
    );
  }

  const set = (patch: Record<string, string | null>) => {
    const next = new URLSearchParams(params);
    for (const [name, value] of Object.entries(patch)) {
      if (value === null) next.delete(name);
      else next.set(name, value);
    }
    setParams(next, { replace: true });
  };
  const today = status.today ?? current.data?.day;
  const week = asked ?? (today ? rosterWeekStart(today) : undefined);
  const latest = today ? rosterAddDays(rosterWeekStart(today), ROSTER_WEEKS_AHEAD * 7) : undefined;
  const items = teams.data?.items ?? [];
  const managerId = items.find((t) => t.managerId === params.get("team"))?.managerId ?? items[0]?.managerId;
  const waiting = items.reduce((n, t) => n + t.swapsWaiting, 0);
  const views = [
    { value: "team" as const, label: "Team roster" },
    { value: "mine" as const, label: "My roster" },
    { value: "swaps" as const, label: "Swap requests", count: waiting }
  ];

  return (
    <div className="grid min-w-0 gap-4">
      {plans && <Segmented label="Roster view" value={view} onChange={(v) => set({ view: v === "team" ? null : v })} options={views} className="w-full sm:w-fit" />}
      {!status.on && (
        <p className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-muted/30 px-3 py-2 text-sm">
          <span>The roster is switched off. Old rosters can still be read. People follow their usual shifts.</span>
          {maySet && <Link to="/app/settings?tab=attendance" className="focus-ring inline-flex min-h-[44px] items-center font-medium text-primary underline-offset-4 hover:underline">Roster settings</Link>}
        </p>
      )}
      {view !== "swaps" && (
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          {view === "team" && items.length > 0 && (
            <select aria-label="Team" className={`${HR_SELECT_CLASS} sm:w-auto`} value={managerId} onChange={(e) => set({ team: e.target.value })}>
              {items.map((t) => (
                <option key={t.managerId} value={t.managerId}>{`${t.name}'s team (${t.people})`}</option>
              ))}
            </select>
          )}
          {week && (
            <div className="flex min-w-0 items-center gap-2">
              <Button variant="outline" className="min-h-[44px] min-w-[44px]" aria-label="Week before" onClick={() => set({ week: rosterAddDays(week, -7) })}>
                <ChevronLeft className="h-4 w-4" aria-hidden="true" />
              </Button>
              <strong className="min-w-0 text-sm" aria-live="polite">{weekRange(week, rosterAddDays(week, 6))}</strong>
              <Button variant="outline" className="min-h-[44px] min-w-[44px]" aria-label="Week after" disabled={latest !== undefined && week >= latest} onClick={() => set({ week: rosterAddDays(week, 7) })}>
                <ChevronRight className="h-4 w-4" aria-hidden="true" />
              </Button>
            </div>
          )}
        </div>
      )}
      {current.isError && !asked && <HrLoadError error={current.error} fallback="The week could not be loaded." onRetry={() => current.refetch()} />}
      {view === "swaps" && <SwapRequests />}
      {view === "mine" && <MyRoster week={asked} on={status.on} />}
      {view === "team" && teams.isError && <HrLoadError error={teams.error} fallback="Your teams could not be loaded." onRetry={() => teams.refetch()} />}
      {view === "team" && teams.data && items.length === 0 && <HrEmptyState icon={Users2} title="Nobody reports to you" description="A roster is planned by a manager for the people who report to them." />}
      {view === "team" && managerId && week && <TeamBoard key={`${managerId}|${week}`} managerId={managerId} week={week} store={store} />}
    </div>
  );
}
