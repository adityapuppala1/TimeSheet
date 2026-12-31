/**
 * WHAT: a slim banner under the password banner while the signed-in person has HR policies or the HR privacy
 * notice still to accept. The count is the server's `pendingCount`, never counted here. Hidden at 0, on error,
 * while loading and when People (HR) is off. WHO renders this: layouts/AppLayout.tsx.
 */
import { useQuery } from "@tanstack/react-query";
import { ScrollText } from "lucide-react";
import { Link } from "react-router";
import { policyBannerText } from "../lib/hr-policies";
import { useHrmsStatus } from "../lib/use-hrms";
import { hrMyPoliciesKey, hrPoliciesApi } from "../services/hr-api";
import { Button } from "./ui/button";

const FIVE_MINUTES = 5 * 60_000;

export function HrPolicyBanner() {
  const on = useHrmsStatus()?.enabled.core === true;
  const mine = useQuery({ queryKey: hrMyPoliciesKey, queryFn: hrPoliciesApi.mine, enabled: on, staleTime: FIVE_MINUTES, retry: false });
  const text = on && !mine.isError ? policyBannerText(mine.data?.pendingCount ?? 0) : null;
  if (!text) return null;

  return (
    <div role="status" className="phone-remind flex flex-wrap items-center justify-between gap-2 border-b border-warning/40 bg-warning/10 px-4 py-2 text-sm">
      <p className="flex min-w-0 items-center gap-2">
        <span aria-hidden="true" className="grid h-7 w-7 shrink-0 place-items-center rounded-lg bg-warning/15 text-warning"><ScrollText className="h-4 w-4" /></span>
        <span className="min-w-0">{text}</span>
      </p>
      <Button asChild size="sm" variant="outline" className="min-h-[44px] md:min-h-0">
        <Link to="/app/profile/hr?tab=policies">Open</Link>
      </Button>
    </div>
  );
}
