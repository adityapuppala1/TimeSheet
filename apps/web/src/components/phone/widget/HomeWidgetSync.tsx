/**
 * WHAT: keeps the widget on the phone's home screen in step with the day, for somebody who switched it on. Draws nothing.
 * WHO renders this: layouts/AppLayout.tsx. Outside the Android app, and while there is no widget, nothing is asked for and nothing handed over.
 */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { hasHomeWidget, homeWidget, useWantsHomeWidget, widgetDay } from "../../../lib/home-widget";
import { useModuleOpen } from "../../../lib/module-access";
import { runInBackground } from "../../../lib/run-in-background";
import { MY_TODAY_QUERY_KEY } from "../../../services/attendance-api";
import { LEAVE_STATUS_KEY, leaveApi } from "../../../services/leave-api";
import { useAuthStore } from "../../../store/auth";
import { useLeaveBalances } from "../../attendance/use-leave";
import { useMyToday } from "../../PunchIn";

export const HOME_WIDGET_KEY = ["phone-app", "home-widget"] as const;
/** What the app says about the widget. Asked again each time the app comes back to the front: the home screen is where it is added and removed. */
export const useHomeWidgetState = () => useQuery({ queryKey: HOME_WIDGET_KEY, queryFn: homeWidget.state, enabled: hasHomeWidget(), retry: false });

export function HomeWidgetSync() {
  const user = useAuthStore((s) => s.user);
  return user && hasHomeWidget() ? <Sync userId={user.id} zone={user.timezone} /> : null;
}

function Sync({ userId, zone }: Readonly<{ userId: string; zone: string | null | undefined }>) {
  const queryClient = useQueryClient();
  const on = useWantsHomeWidget(userId);
  const { data: state, dataUpdatedAt } = useHomeWidgetState();
  const wanted = on && Boolean(state?.placed);

  useEffect(() => {
    const back = () => {
      if (document.visibilityState !== "visible") return;
      runInBackground(queryClient.invalidateQueries({ queryKey: HOME_WIDGET_KEY }));
      // The day may be another one by now, or the punch was made at a device.
      if (wanted) runInBackground(queryClient.refetchQueries({ queryKey: MY_TODAY_QUERY_KEY, type: "active", stale: true }));
    };
    document.addEventListener("visibilitychange", back);
    return () => document.removeEventListener("visibilitychange", back);
  }, [queryClient, wanted]);

  // Also for the next person on this phone, who may not want it.
  useEffect(() => {
    if (!on) runInBackground(homeWidget.clear());
  }, [on, userId]);

  return wanted ? <HandOver zone={zone} asked={dataUpdatedAt} /> : null;
}

function HandOver({ zone, asked }: Readonly<{ zone: string | null | undefined; asked: number }>) {
  const today = useMyToday();
  const open = useModuleOpen("leave.requests");
  const status = useQuery({ queryKey: LEAVE_STATUS_KEY, queryFn: leaveApi.status, enabled: open, staleTime: 60_000, retry: false });
  const leave = open && Boolean(status.data?.enabled);
  const balances = useLeaveBalances(leave);
  // Not while something is missing: half a day would look like the whole one.
  const settled = !today.isLoading && !today.isError && !status.isLoading && !status.isError && !balances.isLoading && !balances.isError;
  const day = settled ? widgetDay(today.data, (leave && balances.data?.balances) || [], zone) : undefined;
  const text = day && JSON.stringify(day);

  useEffect(() => {
    if (day) runInBackground(homeWidget.show(day));
    else if (day === null) runInBackground(homeWidget.clear());
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `text` is `day`; `asked`: the app came back to the front and may have deleted it at midnight
  }, [text, day === null, asked]);
  return null;
}
