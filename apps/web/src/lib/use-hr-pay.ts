/** What the signed-in person may do with pay (menus and pages). Asked only where the plan includes pay records. */
import { useQuery } from "@tanstack/react-query";
import { HR_PAY_ACCESS_KEY, hrPayApi } from "../services/hr-pay-api";
import { useAuthStore } from "../store/auth";
import { useHrmsStatus } from "./use-hrms";

/** `entitled` and `enabled` are maps by module; "pay" is added to them by the server. */
export function usePayModule(): { entitled: boolean; enabled: boolean } {
  const status = useHrmsStatus() as unknown as { entitled?: Record<string, boolean>; enabled?: Record<string, boolean> } | undefined;
  return { entitled: status?.entitled?.pay === true, enabled: status?.enabled?.pay === true };
}

export function usePayAccess() {
  const signedIn = useAuthStore((s) => Boolean(s.user));
  const { entitled } = usePayModule();
  return useQuery({ queryKey: HR_PAY_ACCESS_KEY, queryFn: hrPayApi.access, enabled: signedIn && entitled, staleTime: 60_000, retry: false });
}
