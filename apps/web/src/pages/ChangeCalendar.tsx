/**
 * WHAT: the change calendar (spec §31) — what is scheduled, when, and what it collides with.
 *
 * WHY A TIMELINE AND NOT A MONTH GRID: a change occupies a WINDOW, usually a few hours inside one
 * night. A month grid renders that as a dot in a box and throws away the only thing anybody opens
 * the calendar to see — whether two windows overlap. Each day here is a 24-hour track with real bars,
 * so an overlap is visible as an overlap rather than as two dots on the same square.
 *
 * BLACKOUT PERIODS ARE DRAWN UNDER THE BARS, not filtered out of them: a change scheduled inside a
 * freeze is exactly what somebody needs to see, and hiding either one would hide the conflict.
 */
import { useQuery } from "@tanstack/react-query";
import { PageHeader } from "../components/PageHeader";
import { EmptyState } from "../components/ui/empty-state";
import { AlertTriangle, ArrowLeft, CalendarDays, ChevronLeft, ChevronRight, Plus } from "lucide-react";
import { useMemo, useState } from "react";
import { useNavigate } from "react-router";
import { CHANGE_RISK_TONE, CHANGE_STATE_TONE, humanizeChange } from "../lib/change-visuals";
import { TONE_ACCENT_CLASS, type Tone } from "../lib/ticket-visuals";
import { cn } from "../lib/utils";
import { permissions } from "@timesheet/shared";
import { changeApi } from "../services/api";
import { runInBackground } from "../lib/run-in-background";
import { PhoneChangeCalendar } from "../components/phone/change/PhoneChangeCalendar";
import { usePhoneFrame } from "../lib/phone-look";
import { useAuthStore } from "../store/auth";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { Card, CardContent } from "../components/ui/card";
import { Skeleton } from "../components/ui/skeleton";
import { Tooltip, TooltipContent, TooltipTrigger } from "../components/ui/tooltip";

const DAY_MS = 24 * 60 * 60 * 1000;

/** UTC midnight of the day `offset` days from today. UTC everywhere, matching the windows themselves
 *  — a local-time grid would put a 23:00 UTC change on the wrong row for half the world. */
function utcDay(offset: number): Date {
  const now = new Date();
  const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  d.setUTCDate(d.getUTCDate() + offset);
  return d;
}

const dayLabel = (d: Date) =>
  d.toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });

/** Where a window sits on a 24-hour track, clipped to the day. Returns null when it misses entirely. */
function barGeometry(start: Date, end: Date, day: Date): { left: number; width: number } | null {
  const dayStart = day.getTime();
  const dayEnd = dayStart + DAY_MS;
  const from = Math.max(start.getTime(), dayStart);
  const to = Math.min(end.getTime(), dayEnd);
  if (to <= from) return null;
  // Floored at 1.5% so a fifteen-minute change is still clickable rather than a hairline.
  return { left: ((from - dayStart) / DAY_MS) * 100, width: Math.max(1.5, ((to - from) / DAY_MS) * 100) };
}

export function ChangeCalendarPage() {
  const navigate = useNavigate();
  const phone = usePhoneFrame();
  const [offset, setOffset] = useState(0);
  const [days] = useState(14);

  const from = useMemo(() => utcDay(offset), [offset]);
  const to = useMemo(() => utcDay(offset + days), [offset, days]);

  const calendar = useQuery({
    queryKey: ["changes", "calendar", from.toISOString(), to.toISOString()],
    queryFn: () => changeApi.calendar(from.toISOString(), to.toISOString())
  });

  const user = useAuthStore((state) => state.user);
  const canWrite = Boolean(user?.permissions.includes(permissions.CHANGES_WRITE));

  /**
   * Raising a change from the calendar.
   *
   * The create form lives on the changes LIST page — it needs the project picker, the category
   * list and the risk bands, and duplicating it here would be a second copy of a form whose
   * validation rules are the point of the module. So the calendar navigates there and hands over
   * the date through router state; `pages/Changes.tsx` opens the dialog and pre-fills the planned
   * window from it.
   *
   * `null` means "no particular day" — the New change button in the header. A day row passes its
   * own date, which is the whole point of being able to click one.
   */
  const raiseFor = (day: Date | null) =>
    navigate("/app/changes", {
      state: { createChange: true, plannedDate: day ? day.toISOString().slice(0, 10) : null }
    });

  const rows = useMemo(() => Array.from({ length: days }, (_, i) => utcDay(offset + i)), [offset, days]);
  const changes = calendar.data?.changes ?? [];
  const blackouts = calendar.data?.blackouts ?? [];

  if (phone) {
    return (
      <PhoneChangeCalendar
        days={rows}
        changes={changes}
        blackouts={blackouts}
        loading={calendar.isLoading}
        failed={calendar.isError}
        onRetry={() => runInBackground(calendar.refetch())}
        atToday={offset === 0}
        onStep={(step) => setOffset((o) => (step === 0 ? 0 : o + step * days))}
        onOpen={(id) => navigate(`/app/changes/${id}`)}
        onBack={() => navigate("/app/changes")}
        onRaise={canWrite ? raiseFor : undefined}
      />
    );
  }

  return (
    <div className="grid gap-4">
      <PageHeader
        title="Change calendar"
        icon={CalendarDays}
        description="Scheduled windows and the freeze periods they have to dodge. All times UTC."
        actions={
          <>
        <div className="flex flex-wrap items-center gap-2">
          {/* The way out. The calendar is reached from the changes list but had no route back to
              it, so the only exit was the browser's own back button or the sidebar — which is not
              an exit a page should rely on. */}
          <Button variant="outline" size="sm" onClick={() => navigate("/app/changes")}>
            <ArrowLeft className="h-3.5 w-3.5" />
            Back to changes
          </Button>
          <div className="flex items-center gap-1">
            <Button variant="outline" size="sm" onClick={() => setOffset((o) => o - days)} aria-label="Previous fortnight">
              <ChevronLeft className="h-3.5 w-3.5" />
            </Button>
            <Button variant="outline" size="sm" onClick={() => setOffset(0)} disabled={offset === 0}>
              Today
            </Button>
            <Button variant="outline" size="sm" onClick={() => setOffset((o) => o + days)} aria-label="Next fortnight">
              <ChevronRight className="h-3.5 w-3.5" />
            </Button>
          </div>
          {canWrite && (
            <Button size="sm" onClick={() => raiseFor(null)}>
              <Plus className="h-3.5 w-3.5" />
              New change
            </Button>
          )}
        </div>
          </>
        }
      />

      <Card>
        <CardContent className="p-3 sm:p-4">
          {calendar.isLoading ? (
            <Skeleton className="h-72 w-full" />
          ) : (
            <div className="grid gap-1">
              {/* Hour ruler. Six labels rather than twenty-four: more would be unreadable at this
                  width and none of them would be read. */}
              <div className="hidden grid-cols-[128px_1fr] gap-2 sm:grid">
                <span />
                <div className="relative h-4 text-[10px] text-muted-foreground">
                  {[0, 4, 8, 12, 16, 20].map((h) => (
                    <span key={h} className="absolute -translate-x-1/2" style={{ left: `${(h / 24) * 100}%` }}>
                      {String(h).padStart(2, "0")}:00
                    </span>
                  ))}
                </div>
              </div>

              {rows.map((day) => {
                const isToday = day.getTime() === utcDay(0).getTime();
                const dayChanges = changes.filter((c) => c.plannedStart && c.plannedEnd && barGeometry(new Date(c.plannedStart), new Date(c.plannedEnd), day));
                const dayBlackouts = blackouts.filter((b) => barGeometry(new Date(b.startsAt), new Date(b.endsAt), day));
                return (
                  <div key={day.toISOString()} className="grid grid-cols-1 items-center gap-2 sm:grid-cols-[128px_1fr]">
                    <span className={cn("text-xs", isToday ? "font-semibold text-primary" : "text-muted-foreground")}>
                      {dayLabel(day)}
                    </span>
                    {/* The lane is a button when you may raise a change, and a plain div when you
                        may not — rather than a button that reports "no permission" after the click.
                        The bars inside it stop their own clicks, so opening an existing change
                        still wins over scheduling a new one on the same day. */}
                    <div
                      role={canWrite ? "button" : undefined}
                      tabIndex={canWrite ? 0 : undefined}
                      aria-label={canWrite ? `Raise a change scheduled for ${dayLabel(day)}` : undefined}
                      onClick={canWrite ? () => raiseFor(day) : undefined}
                      onKeyDown={
                        canWrite
                          ? (e) => {
                              if (e.key === "Enter" || e.key === " ") {
                                e.preventDefault();
                                void raiseFor(day);
                              }
                            }
                          : undefined
                      }
                      className={cn(
                        "relative h-9 rounded-md border border-border bg-muted/30",
                        isToday && "ring-1 ring-primary/40",
                        canWrite &&
                          "cursor-pointer transition-colors hover:border-primary/50 hover:bg-primary/5 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-primary"
                      )}
                    >
                      {dayBlackouts.map((b) => {
                        const g = barGeometry(new Date(b.startsAt), new Date(b.endsAt), day)!;
                        return (
                          <Tooltip key={`${b.id}-${day.toISOString()}`}>
                            <TooltipTrigger asChild>
                              <div
                                className="absolute inset-y-0 bg-destructive/10 bg-[repeating-linear-gradient(45deg,transparent,transparent_4px,hsl(var(--destructive)/0.18)_4px,hsl(var(--destructive)/0.18)_8px)]"
                                style={{ left: `${g.left}%`, width: `${g.width}%` }}
                              />
                            </TooltipTrigger>
                            <TooltipContent>Freeze: {b.name}</TooltipContent>
                          </Tooltip>
                        );
                      })}

                      {dayChanges.map((c) => {
                        const g = barGeometry(new Date(c.plannedStart!), new Date(c.plannedEnd!), day)!;
                        const tone = (CHANGE_RISK_TONE[c.riskLevel] ?? "muted") as Tone;
                        return (
                          <Tooltip key={`${c.id}-${day.toISOString()}`}>
                            <TooltipTrigger asChild>
                              <button
                                type="button"
                                // stopPropagation is load-bearing: the day lane behind this bar is
                                // itself a button that raises a NEW change for the day (see raiseFor).
                                // Without this, clicking an existing change fired BOTH handlers and
                                // the lane's "new change" won the race — so an existing record could
                                // never be opened from the calendar. Opening the record must win.
                                onClick={(e) => {
                                  e.stopPropagation();
                                  void navigate(`/app/changes/${c.id}`);
                                }}
                                className={cn(
                                  "absolute inset-y-1 overflow-hidden rounded px-1.5 text-left text-[10px] font-medium text-white transition hover:brightness-110",
                                  TONE_ACCENT_CLASS[tone]
                                )}
                                style={{ left: `${g.left}%`, width: `${g.width}%` }}
                              >
                                <span className="block truncate">{c.changeKey}</span>
                              </button>
                            </TooltipTrigger>
                            <TooltipContent className="max-w-xs">
                              <span className="block font-semibold">{c.ticket.title}</span>
                              <span className="block text-xs">
                                {c.changeKey} · {humanizeChange(c.state)} · {humanizeChange(c.riskLevel)} risk · {c.environment}
                              </span>
                            </TooltipContent>
                          </Tooltip>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {!calendar.isLoading && changes.length === 0 && (
            <EmptyState title="Nothing is scheduled in this window" description="Changes appear here once they have a planned start." />
          )}
        </CardContent>
      </Card>

      {blackouts.length > 0 && (
        <Card>
          <CardContent className="grid gap-2 p-3 sm:p-4">
            <p className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
              <AlertTriangle className="h-3.5 w-3.5" />
              Freeze periods in this window
            </p>
            {blackouts.map((b) => (
              <div key={b.id} className="flex flex-wrap items-center justify-between gap-2 text-sm">
                <span className="font-medium">{b.name}</span>
                <span className="text-xs text-muted-foreground">
                  {new Date(b.startsAt).toISOString().slice(0, 16).replace("T", " ")} →{" "}
                  {new Date(b.endsAt).toISOString().slice(0, 16).replace("T", " ")} UTC
                  {b.environment ? ` · ${b.environment}` : " · all environments"}
                </span>
              </div>
            ))}
          </CardContent>
        </Card>
      )}

      <div className="flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
        <span className="inline-flex items-center gap-1.5">
          <span className={cn("h-2.5 w-4 rounded", TONE_ACCENT_CLASS.destructive)} /> High risk
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className={cn("h-2.5 w-4 rounded", TONE_ACCENT_CLASS.warning)} /> Medium
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className={cn("h-2.5 w-4 rounded", TONE_ACCENT_CLASS.muted)} /> Low
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="h-2.5 w-4 rounded bg-destructive/20" /> Freeze period
        </span>
        <Badge variant={CHANGE_STATE_TONE.SCHEDULED}>Only approved and scheduled work appears here</Badge>
      </div>
    </div>
  );
}
