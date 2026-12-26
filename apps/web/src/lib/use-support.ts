/** The caller's HR help and expense access (menus, buttons). Asked only where the plan includes HRMS. */
import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { HR_EXPENSE_ACCESS_KEY, hrExpensesApi } from "../services/hr-expenses-api";
import { HR_HELP_ACCESS_KEY, hrHelpApi } from "../services/hr-help-api";
import { useAuthStore } from "../store/auth";
import { supportMenus } from "./hr-support";
import { useHrmsStatus } from "./use-hrms";

function useAsk(): boolean {
  const signedIn = useAuthStore((s) => Boolean(s.user));
  const entitled = Boolean(useHrmsStatus()?.entitled.core);
  return signedIn && entitled;
}

export function useHelpAccess() {
  return useQuery({ queryKey: HR_HELP_ACCESS_KEY, queryFn: hrHelpApi.access, enabled: useAsk(), staleTime: 60_000, retry: false });
}

export function useExpenseAccess() {
  return useQuery({ queryKey: HR_EXPENSE_ACCESS_KEY, queryFn: hrExpensesApi.access, enabled: useAsk(), staleTime: 60_000, retry: false });
}

export function useSupportMenus() {
  const status = useHrmsStatus();
  const help = useHelpAccess().data;
  const expense = useExpenseAccess().data;
  const inPlan = Boolean(status?.entitled.expenses);
  return useMemo(() => supportMenus(help, expense, inPlan), [help, expense, inPlan]);
}
