/** A line in My approvals while something of an exit waits for this person. */
import { useQuery } from "@tanstack/react-query";
import { ArrowUpRight, DoorOpen } from "lucide-react";
import { Link } from "react-router";
import { useHrmsStatus } from "../../lib/use-hrms";
import { HR_EXIT_MINE_KEY, hrExitWorkApi } from "../../services/hr-exit-work-api";
import { Button } from "../ui/button";

export function LeaversLine() {
  const offboarding = useHrmsStatus()?.entitled.offboarding === true;
  const mine = useQuery({ queryKey: HR_EXIT_MINE_KEY, queryFn: () => hrExitWorkApi.list("MINE", 1), enabled: offboarding, staleTime: 60_000, retry: false }).data?.mine ?? 0;
  if (mine === 0) return null;
  return (
    <div className="flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-card p-3 shadow-xs">
      <p className="flex min-w-0 items-center gap-2 text-sm">
        <DoorOpen className="h-4 w-4 shrink-0" aria-hidden="true" />
        {`${mine} ${mine === 1 ? "leaver waits" : "leavers wait"} for you.`}
      </p>
      <Button asChild variant="outline" className="min-h-[44px]">
        <Link to="/app/exit-work">
          Open Leavers
          <ArrowUpRight className="h-4 w-4" aria-hidden="true" />
        </Link>
      </Button>
    </div>
  );
}
