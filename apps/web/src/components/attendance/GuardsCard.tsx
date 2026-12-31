/**
 * Punch/leave guards on My attendance: the next-day nudge ("No punch on Wed 9 Dec and no leave")
 * and the short-day hint ("You worked 3h 40m on Thu 10 Dec. Apply half-day leave?"). Both offer
 * pre-filled actions and nothing more: no leave is created, nothing is cancelled. Dismissals are
 * stored on the server per person and day (POST /attendance/me/guards/dismiss).
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CalendarPlus, CalendarSearch, Hourglass, X } from "lucide-react";
import { Link } from "react-router";
import { applyLeaveLink, guardDay, shortDayMessage, unexplainedMessage } from "../../lib/punch-leave-guards";
import { runInBackground } from "../../lib/run-in-background";
import { attendanceApi } from "../../services/attendance-api";
import { Button } from "../ui/button";
import { toast } from "../ui/toaster";
import { SectionCard } from "./attendance-ui";
import { RegularizationDayAction, useRegularization } from "./Regularization";

export const MY_GUARDS_KEY = ["attendance", "me", "guards"] as const;

/** At most this many of each kind; the rest are on the calendar. */
const SHOWN = 3;

export function useMyGuards(enabled = true) {
  return useQuery({ queryKey: MY_GUARDS_KEY, queryFn: attendanceApi.myGuards, enabled, staleTime: 60_000, retry: false });
}

export function GuardsCard({ leaveOn, focusDate }: Readonly<{ leaveOn: boolean; focusDate?: string | null }>) {
  const queryClient = useQueryClient();
  const q = useMyGuards();
  const correctionsOn = Boolean(useRegularization());
  const dismiss = useMutation({
    mutationFn: (v: { kind: "short-day" | "unexplained-day"; date: string }) => attendanceApi.dismissGuard(v.kind, v.date),
    onSuccess: () => runInBackground(queryClient.invalidateQueries({ queryKey: MY_GUARDS_KEY })),
    onError: () => toast.error("Could not hide that", { description: "Try again." })
  });
  const data = q.data;
  if (!data) return null;
  // A day opened from elsewhere (?correct=) leads, even when it is older than the first three.
  const focus = focusDate && /^\d{4}-\d{2}-\d{2}$/.test(focusDate) ? focusDate : null;
  const unexplained = focus && data.unexplained.includes(focus) ? [focus, ...data.unexplained.filter((d) => d !== focus)] : data.unexplained;
  // A day sent here that is not "unexplained" (it may have a punch already) still gets its correction form.
  const extraFocus = correctionsOn && focus && !data.unexplained.includes(focus) ? focus : null;
  const shortDays = leaveOn ? data.shortDays : [];
  if (unexplained.length === 0 && shortDays.length === 0 && !extraFocus) return null;

  return (
    <SectionCard title="Needs a quick look" description="Days that do not add up yet. Nothing changes unless you act." headingId="att-guards">
      <ul className="grid gap-2" data-testid="attendance-guards">
        {extraFocus && (
          <li className="grid min-w-0 gap-2 rounded-lg border border-border p-3 text-sm">
            <p>Correct your punch for {guardDay(extraFocus)}:</p>
            <RegularizationDayAction place="guard" date={extraFocus} punchInAt={null} punchOutAt={null} />
          </li>
        )}
        {unexplained.slice(0, SHOWN).map((date) => (
          <li key={`u-${date}`} className="grid min-w-0 gap-2 rounded-lg border border-warning/40 bg-warning/5 p-3 text-sm">
            <div className="flex min-w-0 items-start justify-between gap-2">
              <p className="flex min-w-0 items-start gap-2">
                <CalendarSearch className="mt-0.5 h-4 w-4 shrink-0 text-warning-ink" aria-hidden="true" />
                <span className="min-w-0">{unexplainedMessage(date)}</span>
              </p>
              <Button size="icon" variant="ghost" className="h-9 w-9 shrink-0" aria-label={`Hide the note for ${date}`} disabled={dismiss.isPending} onClick={() => dismiss.mutate({ kind: "unexplained-day", date })}>
                <X className="h-4 w-4" aria-hidden="true" />
              </Button>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {leaveOn && (
                <Button asChild variant="outline" className="min-h-[44px]">
                  <Link to={applyLeaveLink(date)}>
                    <CalendarPlus className="mr-2 h-4 w-4" aria-hidden="true" />
                    Apply for leave
                  </Link>
                </Button>
              )}
              <RegularizationDayAction place="guard" date={date} punchInAt={null} punchOutAt={null} />
            </div>
          </li>
        ))}
        {shortDays.slice(0, SHOWN).map((s) => (
          <li key={`s-${s.date}`} className="flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-lg border border-border p-3 text-sm">
            <p className="flex min-w-0 items-start gap-2">
              <Hourglass className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
              <span className="min-w-0">{shortDayMessage(s)}</span>
            </p>
            <div className="flex flex-wrap items-center gap-1">
              <Button asChild variant="outline" className="min-h-[44px] sm:min-h-9">
                <Link to={applyLeaveLink(s.date, "SECOND_HALF")}>Apply half day</Link>
              </Button>
              <Button variant="ghost" className="min-h-[44px] sm:min-h-9" disabled={dismiss.isPending} onClick={() => dismiss.mutate({ kind: "short-day", date: s.date })}>
                Not needed
              </Button>
            </div>
          </li>
        ))}
      </ul>
    </SectionCard>
  );
}
