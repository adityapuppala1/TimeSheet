/** My requests on a phone: upcoming, past and declined, each with what was written and, where it still can be, Cancel. */
import { CalendarCheck, CalendarPlus, Plane } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router";
import { GoodNews } from "../objects/GoodNews";
import { dateRangeText, formatDays, halfText, REQUEST_STATUS_META } from "../../../lib/leave-ui";
import type { LeaveRequestRow } from "../../../services/leave-api";
import { CardError } from "../../attendance/attendance-ui";
import { Button } from "../../ui/button";
import { EmptyState } from "../../ui/empty-state";
import { Skeleton } from "../../ui/skeleton";
import { Chips, PhoneFoot, Pill, type Tone } from "../kit";
import { mine, type MineFilter } from "./model";
import "./time.css";

export const PILL: Record<string, Tone> = { warning: "warn", success: "good", destructive: "bad", muted: "plain" };

/** "18–22 Jan" and "Annual, 5 days". */
export function requestTitle(r: LeaveRequestRow): string {
  return dateRangeText(r.startDate, r.endDate);
}
export function requestText(r: LeaveRequestRow): string {
  const half = r.startDate === r.endDate && r.startHalf !== "FULL" ? `, ${halfText(r.startHalf)}` : "";
  return `${r.leaveType.name}, ${formatDays(r.days)}${half}`;
}

interface Props {
  items: LeaveRequestRow[];
  loading: boolean;
  error: boolean;
  onRetry: () => void;
  today: string;
  cancellable: (r: LeaveRequestRow) => boolean;
  cancelledBy: (r: LeaveRequestRow) => string;
  onCancel: (r: LeaveRequestRow) => void;
}

export function LeaveRequests({ items, loading, error, onRetry, today, cancellable, cancelledBy, onCancel }: Readonly<Props>) {
  const [filter, setFilter] = useState<MineFilter>("UPCOMING");
  const shown = mine(items, filter, today);
  return (
    <div className="pt-page">
      {!loading && !error && <GoodNews kind="leave" items={items.map((r) => ({ id: r.id, done: r.status === "APPROVED" }))} />}
      <Chips
        label="Filter requests"
        value={filter}
        onChange={setFilter}
        options={[
          { value: "UPCOMING", label: "Upcoming", count: mine(items, "UPCOMING", today).length },
          { value: "PAST", label: "Past", count: mine(items, "PAST", today).length },
          { value: "DECLINED", label: "Declined", count: mine(items, "DECLINED", today).length }
        ]}
      />
      <div className="pt-gap">
        {loading && <Skeleton className="h-40 w-full" aria-busy="true" />}
        {error && <CardError message="Your requests could not be loaded." onRetry={onRetry} />}
        {!loading && !error && shown.length === 0 && (
          <EmptyState compact icon={Plane} title={items.length === 0 ? "No leave requests yet" : "Nothing in this view"} description={items.length === 0 ? "When you ask for time off it appears here with its status." : "Try another filter."} />
        )}
        {shown.length > 0 && (
          <ul className="phone-list" aria-label="Your requests">
            {shown.map((r) => {
              const meta = REQUEST_STATUS_META[r.status];
              return (
                <li key={r.id} className="pt-request">
                  <div className="pt-request-top">
                    <span className="phone-tile" data-tone={PILL[meta.tone]}>
                      <CalendarCheck aria-hidden="true" />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="phone-item-title">{requestTitle(r)}</span>
                      <span className="phone-item-text">{requestText(r)}</span>
                    </span>
                    <Pill tone={PILL[meta.tone]}>{meta.label}</Pill>
                  </div>
                  {r.purpose && <p className="phone-item-text">Purpose: {r.purpose}</p>}
                  {r.status === "REJECTED" && r.decisionNote && <p className="pt-request-note">Your approver wrote: {r.decisionNote}</p>}
                  {r.status === "CANCELLED" && r.cancelReason && (
                    <p className="pt-request-note" data-testid="leave-cancel-reason">
                      {cancelledBy(r)}: {r.cancelReason}
                    </p>
                  )}
                  {cancellable(r) && (
                    <Button variant="outline" className="min-h-[44px] justify-self-start" onClick={() => onCancel(r)}>
                      Cancel request
                    </Button>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>
      <PhoneFoot>
        <Button asChild>
          <Link to="/app/attendance/leave?new=1">
            <CalendarPlus aria-hidden="true" />
            Request leave
          </Link>
        </Button>
      </PhoneFoot>
    </div>
  );
}
