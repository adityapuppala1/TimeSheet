/**
 * A hiring page opened by address by somebody the menu would not offer it to goes home, as the app's other guarded
 * routes do. The server still decides what anyone reads.
 */
import type { ReactNode } from "react";
import { Navigate } from "react-router";
import { hiringMenus, type HiringMenus } from "../../lib/hr-hiring";
import { useHiringAccess } from "../../lib/use-hiring";
import { useHrmsStatus } from "../../lib/use-hrms";
import { Skeleton } from "../ui/skeleton";

export function HrHiringGate({ need, children }: Readonly<{ need: keyof HiringMenus; children: ReactNode }>) {
  const access = useHiringAccess();
  const outsidePlan = useHrmsStatus()?.entitled.core === false;
  if (access.isLoading) return <Skeleton className="h-64 w-full" />;
  if (outsidePlan || (access.data && !hiringMenus(access.data)[need])) return <Navigate to="/app" replace />;
  return children;
}
