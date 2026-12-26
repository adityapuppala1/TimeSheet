/** The caller's hiring access (menu, forms, waiting count). Asked only where the plan includes HRMS. */
import { useQuery } from "@tanstack/react-query";
import { HR_HIRING_ACCESS_KEY, hrRequisitionsApi } from "../services/hr-positions-api";
import { useAuthStore } from "../store/auth";
import { useModuleAllowed } from "./module-access";
import { useHrmsStatus } from "./use-hrms";

export function useHiringAccess() {
  const signedIn = useAuthStore((s) => Boolean(s.user));
  const entitled = Boolean(useHrmsStatus()?.entitled.core);
  return useQuery({ queryKey: HR_HIRING_ACCESS_KEY, queryFn: hrRequisitionsApi.access, enabled: signedIn && entitled, staleTime: 60_000, retry: false });
}

/** Positions are switched on, in the plan and not taken from the role: the Positions tab, position chart and headcount plan. */
export function usePositionsOn(): boolean {
  const s = useHrmsStatus();
  const mine = useModuleAllowed("organisation.positions");
  return mine && Boolean(s?.entitled.core && s.enabled.core && s.entitled.positions && s.enabled.positions);
}
