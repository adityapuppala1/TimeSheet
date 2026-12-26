/** Which phase 8 menu entries this person has: pay (from /hr/pay/access) and Leavers (something of an exit is theirs). */
import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { HR_EXIT_MINE_KEY, hrExitWorkApi } from "../services/hr-exit-work-api";
import { useAuthStore } from "../store/auth";
import { usePayAccess } from "./use-hr-pay";
import { useHrmsStatus } from "./use-hrms";
import { useModuleAllowed } from "./module-access";

export interface ExitPayMenus {
  payPeople: boolean;
  payOwn: boolean;
  payTeam: boolean;
  leavers: boolean;
}

export function useExitPayMenus(): ExitPayMenus {
  const signedIn = useAuthStore((s) => Boolean(s.user));
  const offboarding = useHrmsStatus()?.entitled.offboarding === true;
  const access = usePayAccess().data;
  const work = useModuleAllowed("exits.work");
  const mine = useQuery({ queryKey: HR_EXIT_MINE_KEY, queryFn: () => hrExitWorkApi.list("MINE", 1), enabled: signedIn && offboarding && work, staleTime: 60_000, retry: false }).data;
  const payPeople = access?.people === true;
  const payOwn = access?.own === true;
  const payTeam = access?.team === true;
  const leavers = (mine?.mine ?? 0) > 0;
  // One object per set of answers: the command palette memoises on it.
  return useMemo(() => ({ payPeople, payOwn, payTeam, leavers }), [payPeople, payOwn, payTeam, leavers]);
}
