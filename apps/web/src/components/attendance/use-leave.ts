/**
 * Shared reads for the attendance and leave screens (V17 UI v2): whether leave is on, the viewer's
 * balances, and their holiday list. One query key each, so the sidebar, the rail and the apply form
 * share a single request.
 */
import { useQuery } from "@tanstack/react-query";
import { useAuthStore } from "../../store/auth";
import { attendanceApi } from "../../services/attendance-api";
import { LEAVE_STATUS_KEY, leaveApi, type LeaveBalance } from "../../services/leave-api";
import { useModuleAllowed } from "../../lib/module-access";

export function useLeaveEnabled(): boolean {
  const user = useAuthStore((s) => s.user);
  const status = useQuery({ queryKey: LEAVE_STATUS_KEY, queryFn: leaveApi.status, enabled: Boolean(user), staleTime: 60_000, retry: false });
  return Boolean(status.data?.enabled);
}

/** 7.0.0: comp-off on (leave on AND the comp-off toggle). Same cached status read. */
export function useCompOffEnabled(): boolean {
  const allowed = useModuleAllowed("leave.comp_off");
  const user = useAuthStore((s) => s.user);
  const status = useQuery({ queryKey: LEAVE_STATUS_KEY, queryFn: leaveApi.status, enabled: Boolean(user), staleTime: 60_000, retry: false });
  return Boolean(status.data?.enabled && status.data?.compOffEnabled) && allowed;
}

/** This leave year's balances, or another year's when `year` is given. */
export function useLeaveBalances(enabled: boolean, year?: number) {
  return useQuery({ queryKey: ["leave", "balances", ...(year ? [year] : [])], queryFn: () => leaveApi.balances(year), enabled, staleTime: 30_000 });
}

/**
 * The next leave year's balances of the kinds that have leave asked for or approved in it; nothing while there is none.
 * Such days come off that year, so this year's figures alone would look as if nothing had happened.
 */
export function useNextLeaveYear(): { year: number; rows: LeaveBalance[] } | null {
  const now = useLeaveBalances(true);
  const requests = useQuery({ queryKey: ["leave", "requests"], queryFn: () => leaveApi.requests(), staleTime: 30_000 });
  const year = now.data ? now.data.leaveYear + 1 : undefined;
  const asked = new Set((requests.data ?? []).filter((r) => r.leaveYear === year && (r.status === "PENDING" || r.status === "APPROVED")).map((r) => r.leaveType.id));
  const next = useLeaveBalances(asked.size > 0, year);
  const rows = asked.size > 0 ? (next.data?.balances ?? []).filter((b) => asked.has(b.leaveType.id)) : [];
  return year && rows.length > 0 ? { year, rows } : null;
}

export function useMyHolidays(from: string, to: string, enabled = true) {
  return useQuery({ queryKey: ["attendance", "me", "holidays", from, to], queryFn: () => attendanceApi.myHolidays(from, to), enabled, staleTime: 5 * 60_000 });
}

/** The CSS colour for a leave type's colour token ("primary", "warning" …), falling back to the brand. */
export function leaveColour(token: string | null | undefined): string {
  return `hsl(var(--${token && /^[a-z][a-z0-9-]*$/.test(token) ? token : "primary"}))`;
}
