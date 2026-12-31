/** A line on My team while somebody is about to join this person, or has just joined. Their own page is /app/my-joiners. */
import { useQuery } from "@tanstack/react-query";
import { ArrowUpRight, UserPlus } from "lucide-react";
import { Link } from "react-router";
import { dayWithWeekday } from "../../lib/hr-joining";
import { todayKey } from "../../lib/hr-support";
import { useHrmsStatus } from "../../lib/use-hrms";
import { HR_JOINING_KEY, hrJoiningApi } from "../../services/hr-joining-api";

export function MyJoinersLine() {
  const onboarding = useHrmsStatus()?.entitled.onboarding === true;
  const q = useQuery({ queryKey: [...HR_JOINING_KEY, "my-joiners"], queryFn: hrJoiningApi.myJoiners, enabled: onboarding, staleTime: 60_000, retry: false });
  const items = q.data?.items ?? [];
  // Somebody still to come goes first; with nobody left to come, the earliest of those who joined lately.
  const today = todayKey();
  const first = items.find((p) => p.joiningDate >= today) ?? items[0];
  if (!first) return null;
  const more = items.length > 1 ? `, and ${items.length - 1} more` : "";
  return (
    <Link to="/app/my-joiners" className="focus-ring flex min-h-[44px] min-w-0 items-center gap-3 rounded-xl border border-border bg-card p-3 text-sm shadow-xs">
      <UserPlus className="h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
      <span className="min-w-0 flex-1 break-words">
        <span className="font-medium">My joiners</span>
        <span className="block text-muted-foreground">{`${first.name} · ${first.joiningDate >= today ? "joins" : "joined"} ${dayWithWeekday(first.joiningDate)}${more}`}</span>
      </span>
      <ArrowUpRight className="h-4 w-4 shrink-0" aria-hidden="true" />
    </Link>
  );
}
