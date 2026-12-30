/**
 * WHAT: the People (HR) module's entitled/enabled booleans, for the sidebar and role pickers.
 * WHY: any signed-in user may read /api/hr/status (it carries no HR data), so this is safe to call
 * from every page; a failure just reads as "not available" (retry off, 60s cache).
 */
import { useQuery } from "@tanstack/react-query";
import type { HrmsStatusView } from "@timesheet/shared";
import { HR_STATUS_KEY, hrApi } from "../services/hr-api";
import { useAuthStore } from "../store/auth";

export function useHrmsStatusQuery() {
  const signedIn = useAuthStore((s) => Boolean(s.user));
  return useQuery({ queryKey: HR_STATUS_KEY, queryFn: hrApi.status, enabled: signedIn, staleTime: 60_000, retry: false });
}
export const useHrmsStatus = (): HrmsStatusView | undefined => useHrmsStatusQuery().data;
