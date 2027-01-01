/**
 * The reads of the phone Home that two of its parts share. They go by the same keys as the pages behind them, so "Next up" asks the server
 * for nothing of its own.
 */
import { useQuery } from "@tanstack/react-query";
import { addDayKeys } from "../../../lib/attendance-calendar";
import { HR_INSIGHTS_KEY, hrInsightsApi, useInsightsThere } from "../../../lib/hr-insights-api";
import { localDateKey } from "../../../lib/local-day";
import { useModuleAllowed } from "../../../lib/module-access";
import { useHrmsStatus } from "../../../lib/use-hrms";
import type { MyToday } from "../../../services/attendance-api";
import { ticketApi } from "../../../services/api";
import { HR_MY_SURVEYS_KEY, hrSurveysApi } from "../../../services/hr-surveys-api";
import { useAuthStore } from "../../../store/auth";
import { useLeaveEnabled, useMyHolidays } from "../../attendance/use-leave";
import { holidayGreeting, type Greeting } from "./sky";

export function useMyOpenTickets(enabled: boolean) {
  const user = useAuthStore((s) => s.user);
  return useQuery({
    queryKey: ["tickets", "for-dashboard", user?.id],
    queryFn: () => ticketApi.list({ assigneeId: user!.id, status: "OPEN,IN_PROGRESS,IN_REVIEW,REOPENED" }),
    enabled: enabled && Boolean(user?.id)
  });
}

export function useMySurveys() {
  const hrms = useHrmsStatus();
  const allowed = useModuleAllowed("surveys.answer");
  return useQuery({ queryKey: HR_MY_SURVEYS_KEY, queryFn: hrSurveysApi.mine, enabled: allowed && hrms?.enabled.surveys === true, staleTime: 5 * 60_000, retry: false });
}

export function useHrBoard(enabled: boolean) {
  const there = useInsightsThere();
  const query = useQuery({ queryKey: [...HR_INSIGHTS_KEY, "dashboard", "THIS_MONTH"], queryFn: () => hrInsightsApi.dashboard("THIS_MONTH"), enabled: enabled && there, retry: false });
  return { there, query };
}

/**
 * The person's own holidays of today and tomorrow. The calendar belongs to Leave: without that right only today's holiday is known, from
 * the punch day.
 */
export function useHolidays(data: MyToday | null, clock: Date): { greeting: Greeting | null; tomorrow: { date: string; name: string } | null } {
  const allowed = useModuleAllowed("leave.requests");
  const leave = useLeaveEnabled();
  // The date where the person is; the punch day can be another one.
  const today = localDateKey(clock);
  const next = addDayKeys(today, 1);
  const calendar = useMyHolidays(today, next, allowed && leave && Boolean(data));
  const list = calendar.data?.holidays ?? [];
  const todayName = data?.status === "HOLIDAY" && data.dateKey === today ? (data.holidayName ?? null) : null;
  const tomorrow = list.find((h) => h.date === next && (!h.isOptional || h.optedIn)) ?? null;
  return { greeting: holidayGreeting(todayName, list, today, next), tomorrow };
}
