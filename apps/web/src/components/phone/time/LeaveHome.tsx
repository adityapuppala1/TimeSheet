/**
 * Leave on a phone: what is left of each kind, Request leave, the requests still ahead, the holidays coming,
 * and the way to the other leave screens. The same reads as the desktop's leave screens and balance card.
 */
import { useQuery } from "@tanstack/react-query";
import { CalendarDays, CalendarPlus, Flag, Home, List, Plane, Users } from "lucide-react";
import { Link } from "react-router";
import { GoodNews } from "../objects/GoodNews";
import { addDayKeys } from "../../../lib/attendance-calendar";
import { TEAM_VIEW_ROLES } from "../../../lib/attendance-team";
import { relativeDay, REQUEST_STATUS_META } from "../../../lib/leave-ui";
import { pageAllowed } from "../../../lib/module-access";
import { runInBackground } from "../../../lib/run-in-background";
import { leaveApi } from "../../../services/leave-api";
import { useAuthStore } from "../../../store/auth";
import { CardError, todayKey } from "../../attendance/attendance-ui";
import { MyCompOffCard } from "../../attendance/CompOff";
import { MyLapseForecastLine } from "../../attendance/LeaveLiability";
import { NextYearLeave } from "../../attendance/NextYearLeave";
import { BalanceHistory } from "../../attendance/MyAttendanceView";
import { leaveColour, useLeaveBalances, useMyHolidays } from "../../attendance/use-leave";
import { useWfhEnabled } from "../../attendance/WorkFromHome";
import { Button } from "../../ui/button";
import { EmptyState } from "../../ui/empty-state";
import { Skeleton } from "../../ui/skeleton";
import { PhoneItem, PhoneList, PhoneSection, Pill, SectionLink } from "../kit";
import { PILL, requestText, requestTitle } from "./LeaveRequests";
import { balanceBar, longDay, mine } from "./model";
import "./time.css";

/** "Public holidays" stays as it is; a calendar named "India" reads "Holidays, India". */
const holidayHeading = (name: string | undefined) => {
  if (!name) return "Holidays";
  return /holiday/i.test(name) ? name : `Holidays, ${name}`;
};

export function LeaveHome() {
  const user = useAuthStore((s) => s.user);
  const today = todayKey();
  const balances = useLeaveBalances(true);
  const requests = useQuery({ queryKey: ["leave", "requests"], queryFn: () => leaveApi.requests() });
  const holidays = useMyHolidays(today, addDayKeys(today, 365));
  const wfhOn = useWfhEnabled();
  const upcoming = mine(requests.data ?? [], "UPCOMING", today).slice(0, 3);
  const next = (holidays.data?.holidays ?? []).slice(0, 3);
  const may = (to: string) => pageAllowed(user, to);
  const more = [
    { to: "/app/attendance/leave/requests", icon: List, title: "All my requests", text: "Upcoming, past and declined", show: may("/app/attendance/leave/requests") },
    { to: "/app/attendance/leave/holidays", icon: CalendarDays, title: "Holiday calendar", text: "The year, and optional holidays", show: may("/app/attendance/leave/holidays") },
    { to: "/app/attendance/leave/wfh", icon: Home, title: "Work from home", text: "Ask for days at home", show: wfhOn && may("/app/attendance/leave/wfh") },
    { to: "/app/attendance/team?view=calendar", icon: Users, title: "Who is away", text: "Your team's calendar", show: TEAM_VIEW_ROLES.has(user?.role ?? "") && may("/app/attendance/team") }
  ].filter((m) => m.show);

  return (
    <div className="pt-page">
      {requests.data && <GoodNews kind="leave" items={requests.data.map((r) => ({ id: r.id, done: r.status === "APPROVED" }))} />}
      {balances.isLoading && <Skeleton className="h-44 w-full" aria-busy="true" />}
      {balances.isError && <CardError message="Balances could not be loaded." onRetry={() => runInBackground(balances.refetch())} />}
      {balances.data && balances.data.balances.length === 0 && <EmptyState compact icon={Plane} title="No leave types yet" description="Your admin has not enabled one." />}
      {balances.data && balances.data.balances.length > 0 && (
        <ul className="phone-list" aria-label="Leave balances">
          {balances.data.balances.map((b) => {
            const bar = balanceBar(b);
            return (
              <li key={b.leaveType.id} className="pt-balance">
                <p className="pt-balance-line">
                  <span>{b.leaveType.name}</span>
                  <span>
                    <strong>{bar.left}</strong> of {bar.total} days
                  </span>
                </p>
                <div className="pt-bar" aria-hidden="true">
                  <i style={{ width: `${bar.share * 100}%`, background: leaveColour(b.leaveType.colour) }} />
                </div>
                <p>{bar.note}</p>
              </li>
            );
          })}
        </ul>
      )}
      <NextYearLeave className="pt-gap" />
      <div className="pt-gap">
        <Button asChild className="pt-wide">
          <Link to="/app/attendance/leave?new=1">
            <CalendarPlus aria-hidden="true" />
            Request leave
          </Link>
        </Button>
      </div>
      {balances.data && balances.data.balances.length > 0 && (
        <div className="pt-gap">
          <MyLapseForecastLine />
          <BalanceHistory />
        </div>
      )}

      <PhoneSection title="My requests" end={may("/app/attendance/leave/requests") ? <SectionLink to="/app/attendance/leave/requests">All</SectionLink> : undefined}>
        {requests.isLoading && <Skeleton className="h-24 w-full" />}
        {requests.isError && <CardError message="Your requests could not be loaded." onRetry={() => runInBackground(requests.refetch())} />}
        {requests.data && upcoming.length === 0 && <p className="text-sm text-muted-foreground">Nothing coming up. Request leave when you need time off.</p>}
        {upcoming.length > 0 && (
          <PhoneList>
            {upcoming.map((r) => (
              <PhoneItem
                key={r.id}
                icon={Plane}
                tone={PILL[REQUEST_STATUS_META[r.status].tone]}
                to="/app/attendance/leave/requests"
                title={requestTitle(r)}
                text={requestText(r)}
                end={<Pill tone={PILL[REQUEST_STATUS_META[r.status].tone]}>{REQUEST_STATUS_META[r.status].label}</Pill>}
              />
            ))}
          </PhoneList>
        )}
      </PhoneSection>

      <PhoneSection title={holidayHeading(holidays.data?.calendar?.name)}>
        {holidays.isLoading && <Skeleton className="h-24 w-full" />}
        {holidays.isError && <CardError message="Holidays could not be loaded." onRetry={() => runInBackground(holidays.refetch())} />}
        {holidays.data && next.length === 0 && <p className="text-sm text-muted-foreground">No upcoming holidays on your calendar.</p>}
        {next.length > 0 && (
          <PhoneList>
            {next.map((h) => (
              <PhoneItem key={h.id} icon={Flag} tone="plain" title={h.name} text={`${longDay(h.date)}${h.isOptional ? ", optional" : ""}`} end={h.date === today ? "Today" : relativeDay(h.date, today).replace(/^in /, "")} />
            ))}
          </PhoneList>
        )}
      </PhoneSection>

      {more.length > 0 && (
        <PhoneSection title="Go to">
          <PhoneList>
            {more.map((m) => (
              <PhoneItem key={m.to} icon={m.icon} to={m.to} title={m.title} text={m.text} />
            ))}
          </PhoneList>
        </PhoneSection>
      )}
      <div className="pt-cards">
        <MyCompOffCard />
      </div>
    </div>
  );
}
