/**
 * Client for the HR dashboard, reports, scheduled mail and their AI help (programme phase 9, /api/hr/insights).
 * The menu entries and cards of this phase show only once the server has answered GET /reports: until the routes
 * exist, or for somebody outside the plan, there is nothing to see and nothing is asked again.
 */
import { useQuery } from "@tanstack/react-query";
import type { HrDeliveryPeople } from "@timesheet/shared";
import { api } from "../services/api";
import { useAuthStore } from "../store/auth";
import type {
  HrAskAnswer,
  HrAskInput,
  HrBrief,
  HrDashboardPeriod,
  HrDelivery,
  HrDeliveryInput,
  HrInsightDashboard,
  HrMyJobs,
  HrPersonalCards,
  HrReminderDrafts,
  HrReminderInput,
  HrReminderResult,
  HrReportKey,
  HrReportLibrary,
  HrReportOptions,
  HrReportView
} from "@timesheet/shared";
import { useHrmsStatus } from "./use-hrms";
import { useModuleAllowed } from "./module-access";

const BASE = "/hr/insights";
export const HR_INSIGHTS_KEY = ["hr", "insights"] as const;
export const HR_LIBRARY_KEY = [...HR_INSIGHTS_KEY, "library"] as const;
export const HR_DELIVERIES_KEY = [...HR_INSIGHTS_KEY, "deliveries"] as const;

const get = async <T>(url: string, params?: Record<string, string>) => (await api.get<T>(`${BASE}${url}`, params ? { params } : undefined)).data;
const post = async <T>(url: string, body: unknown) => (await api.post<T>(`${BASE}${url}`, body)).data;
const id = encodeURIComponent;

export const hrInsightsApi = {
  dashboard: (period: HrDashboardPeriod) => get<HrInsightDashboard>("/dashboard", { period }),
  dashboardCsv: async (period: HrDashboardPeriod) => (await api.get<Blob>(`${BASE}/dashboard/csv`, { params: { period }, responseType: "blob" })).data,
  me: () => get<HrPersonalCards>("/me"),
  myTeam: () => get<HrPersonalCards>("/my-team"),
  myJobs: () => get<HrMyJobs>("/my-jobs"),
  library: () => get<HrReportLibrary>("/reports"),
  options: (key: HrReportKey) => get<HrReportOptions>(`/reports/${id(key)}/options`),
  report: (key: HrReportKey, params: Record<string, string>) => get<HrReportView>(`/reports/${id(key)}`, params),
  reportCsv: async (key: HrReportKey, params: Record<string, string>) => (await api.get<Blob>(`${BASE}/reports/${id(key)}/csv`, { params, responseType: "blob" })).data,
  deliveries: () => get<{ items: HrDelivery[] }>("/deliveries"),
  deliveryPeople: (report: HrReportKey, search: string) => get<HrDeliveryPeople>("/deliveries/people", { report, search }),
  createDelivery: (body: HrDeliveryInput) => post<HrDelivery>("/deliveries", body),
  setDeliveryActive: (deliveryId: string, active: boolean) => post<HrDelivery>(`/deliveries/${id(deliveryId)}/active`, { active }),
  removeDelivery: async (deliveryId: string) => {
    await api.delete(`${BASE}/deliveries/${id(deliveryId)}`);
  },
  brief: (period: HrDashboardPeriod) => post<HrBrief>("/brief", { period }),
  reminderDrafts: (period: HrDashboardPeriod) => post<HrReminderDrafts>("/brief/reminders", { period }),
  remind: (body: HrReminderInput) => post<HrReminderResult>("/reminders", body),
  ask: (body: HrAskInput) => post<HrAskAnswer>("/ask", body)
};

/** The report library, once per session. An error (no route yet, no plan) reads as "not there" and is not retried. */
export function useInsightsLibrary() {
  const signedIn = useAuthStore((s) => Boolean(s.user));
  const entitled = Boolean(useHrmsStatus()?.entitled.core);
  const reports = useModuleAllowed("hr_insights.reports");
  return useQuery({
    queryKey: HR_LIBRARY_KEY,
    queryFn: hrInsightsApi.library,
    enabled: signedIn && entitled && reports,
    staleTime: 5 * 60_000,
    retry: false,
    retryOnMount: false,
    refetchOnWindowFocus: false
  });
}

/** Whether the server has the insights routes and the plan has People. */
/** With "HR reports" off for the role the library is not asked, so the plan's answer stands in for it. */
export function useInsightsThere(): boolean {
  const reports = useModuleAllowed("hr_insights.reports");
  const entitled = Boolean(useHrmsStatus()?.entitled.core);
  const library = useInsightsLibrary().data;
  return reports ? Boolean(library) : entitled;
}
