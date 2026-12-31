/**
 * "Log time" on a phone: the week as day buttons, the day's entries or the week per project, and the form in a sheet.
 * The form, its checks and its saving live in pages/Timesheet.tsx; this only draws them.
 */
import { useQuery } from "@tanstack/react-query";
import { CalendarClock, ChevronLeft, ChevronRight, CircleAlert, Eraser, History, Plus, Save, Send } from "lucide-react";
import { useState, type ReactNode } from "react";
import { Link } from "react-router";
import { GoodNews } from "../objects/GoodNews";
import { weekSent } from "../objects/news";
import { useTimesheetDecision } from "../../useTimesheetDecision";
import { Button } from "../../ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "../../ui/dialog";
import { Skeleton } from "../../ui/skeleton";
import { WeekDraftPanel } from "../../WeekDraftPanel";
import { addDayKeys, weekDays } from "../../../lib/attendance-calendar";
import { attendanceApi } from "../../../services/attendance-api";
import { timesheetApi } from "../../../services/api";
import { Chips, Figures, Note, PhoneFoot, PhoneHead, PhoneItem, PhoneList, PhoneSection, Pill, Steps } from "../kit";
import { dayKeyOf, dayTarget, dayWords, hoursText, projectSums, shortDays, standingHours, stripDays, weekWords, type KnownDay, type TimeRow } from "./week";
import { SendWeek } from "./SendWeek";
import { STATUS } from "./status";
import "./timesheet.css";

export interface PhoneTimesheetProps {
  userId: string;
  today: string;
  earliest?: string;
  day: string;
  view: "day" | "week";
  onDay: (day: string) => void;
  onView: (view: "day" | "week") => void;
  onAdd: (day: string) => void;
  onOpenEntry: (id: string) => void;
  /** Typed and not saved, and the sheet is not open (the screen was turned). */
  unsaved: boolean;
  onContinue: () => void;
  sheet: { open: boolean; onClose: () => void; form: ReactNode; actions: { onClear: () => void; onDraft: () => void; busy: boolean; blocked: boolean } };
}

/** Why nothing is expected on a day. */
const OFF: Record<string, string> = { HOLIDAY: "Holiday", LEAVE: "On leave", WEEKEND: "Weekend" };
const CHART = ["var(--chart-1)", "var(--chart-2)", "var(--chart-3)", "var(--chart-4)", "var(--chart-5)", "var(--chart-6)", "var(--chart-7)", "var(--chart-8)"];

export default function PhoneTimesheet(p: Readonly<PhoneTimesheetProps>) {
  const week = weekDays(p.day);
  const [from, to] = [week[0]!, week[6]!];
  const entries = useQuery({
    queryKey: ["timesheets", "week", p.userId, from],
    queryFn: () => timesheetApi.list({ userId: p.userId, from, to })
  });
  // Leave, holidays and, where hours are measured, the time at work. Nothing with Attendance off.
  const grid = useQuery({
    queryKey: ["attendance", "day-grid", "self", from, to, "punches"],
    queryFn: () => attendanceApi.dayGrid(from, to, true),
    staleTime: 60_000
  });
  const mine = grid.data?.enabled ? grid.data.people.find((person) => person.userId === p.userId) : undefined;
  const known = (day: string): KnownDay | undefined => mine?.days[day];
  const rows = (Array.isArray(entries.data) ? (entries.data as TimeRow[]) : []).filter((r) => (r.userId ?? r.user?.id) === p.userId);
  const short = shortDays(week, rows, known, p.today);
  const decision = useTimesheetDecision();
  const canAdd = p.day <= p.today && (!p.earliest || p.day >= p.earliest);
  const thisWeek = week.includes(p.today);
  const goWeek = (by: -7 | 7) => {
    const next = addDayKeys(p.day, by);
    p.onDay(next > p.today ? p.today : next);
  };
  const dayLong = dayWords(p.day, { weekday: "long", day: "numeric", month: "long" });

  return (
    <div className="pt-page">
      <PhoneHead
        title="Log time"
        text={p.view === "day" ? dayLong : `Week of ${weekWords(from, to)}`}
        end={
          <Link to="/app/history" className="pt-icon focus-ring" aria-label="Earlier weeks">
            <History aria-hidden="true" />
          </Link>
        }
      />
      <Chips label="Show" value={p.view} onChange={p.onView} options={[{ value: "day", label: "Day" }, { value: "week", label: "Week" }]} />
      <div className="pt-switch">
        <button type="button" className="pt-icon focus-ring" aria-label="Week before" onClick={() => goWeek(-7)}>
          <ChevronLeft aria-hidden="true" />
        </button>
        <p aria-live="polite">{thisWeek ? "This week" : weekWords(from, to)}</p>
        <button type="button" className="pt-icon focus-ring" aria-label="Week after" disabled={thisWeek} onClick={() => goWeek(7)}>
          <ChevronRight aria-hidden="true" />
        </button>
      </div>

      {entries.isError && (
        <div className="mt-3">
          <Note tone="bad" icon={CircleAlert} action={<button type="button" onClick={() => entries.refetch()}>Retry</button>}>
            Your entries could not be loaded.
          </Note>
        </div>
      )}
      {p.unsaved && (
        <div className="mt-3">
          <Note tone="warn" icon={CircleAlert} action={<button type="button" onClick={p.onContinue}>Continue</button>}>
            An entry you started is not saved.
          </Note>
        </div>
      )}

      {entries.isLoading ? (
        <div className="pt-sk" aria-busy="true" aria-label="Loading your week">
          <Skeleton className="h-16" />
          <Skeleton className="h-10" />
          <Skeleton className="h-32" />
        </div>
      ) : (
        <>
          {entries.data !== undefined && <GoodNews kind="week" items={[{ id: from, done: weekSent(rows) }]} />}
          {p.view === "day" && <DayView {...p} week={week} rows={rows} known={known} canAdd={canAdd} />}
          {p.view === "week" && <WeekView {...p} week={week} rows={rows} known={known} short={short} decision={decision} />}
        </>
      )}

      <PhoneFoot>
        <Button data-tour="timesheet-form" disabled={!canAdd} onClick={() => p.onAdd(p.day)}>
          <Plus aria-hidden="true" />Add entry
        </Button>
      </PhoneFoot>

      {decision.dialogs}
      <Dialog open={p.sheet.open} onOpenChange={(open) => !open && p.sheet.onClose()}>
        <DialogContent className="pt-sheet">
          <DialogHeader>
            <DialogTitle>Add entry</DialogTitle>
            <DialogDescription>Save it as a draft, or send it for approval.</DialogDescription>
          </DialogHeader>
          {p.sheet.form}
          <span role="status" className="sr-only">{p.sheet.actions.busy ? "Saving" : ""}</span>
          <DialogFooter>
            <div className="pt-actions">
              <Button type="button" variant="ghost" disabled={p.sheet.actions.busy} onClick={p.sheet.actions.onClear}>
                <Eraser aria-hidden="true" />Clear
              </Button>
              <Button type="button" variant="outline" disabled={p.sheet.actions.busy} onClick={p.sheet.actions.onDraft}>
                <Save aria-hidden="true" />Save draft
              </Button>
              <Button type="submit" form="phone-entry-form" disabled={p.sheet.actions.busy || p.sheet.actions.blocked}>
                <Send aria-hidden="true" />{p.sheet.actions.busy ? "Saving…" : "Submit for approval"}
              </Button>
            </div>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

type ViewProps = PhoneTimesheetProps & { week: string[]; rows: TimeRow[]; known: (day: string) => KnownDay | undefined };

interface DayEntry extends TimeRow {
  startTime?: string;
  endTime?: string;
  activityType?: string;
  module?: { name?: string } | null;
  ticket?: { key?: string } | null;
}

function DayView({ day, today, onDay, onOpenEntry, week, rows, known, canAdd, earliest }: Readonly<ViewProps & { canAdd: boolean }>) {
  const dayRows = (rows as DayEntry[]).filter((r) => dayKeyOf(r) === day).sort((a, b) => String(a.startTime).localeCompare(String(b.startTime)));
  const logged = standingHours(dayRows);
  const info = known(day);
  const target = dayTarget(info);
  const open = target ? Math.max(0, Math.round((target.hours - logged) * 100) / 100) : 0;
  const measure = target?.kind === "worked" ? "at work" : "expected";
  const meterText = target ? `${hoursText(logged)} logged of ${hoursText(target.hours)} ${measure}` : `${hoursText(logged)} logged`;
  const off = OFF[info?.status ?? ""] ?? "";
  const openText = open > 0 ? `${hoursText(open)} open` : "Day complete";
  return (
    <>
      <div role="group" aria-label="Day" className="pt-days">
        {stripDays(week, rows, known, day).map((d) => {
          const hours = standingHours(rows.filter((r) => dayKeyOf(r) === d));
          const t = dayTarget(known(d));
          const isShort = d < today && Boolean(t) && hours < t!.hours;
          return (
            <button key={d} type="button" className="focus-ring" aria-pressed={d === day} disabled={d > today} data-short={isShort ? "" : undefined} onClick={() => onDay(d)}
              aria-label={`${dayWords(d, { weekday: "long", day: "numeric", month: "long" })}, ${hoursText(hours)} logged${isShort ? ", short" : ""}`}>
              <span>{dayWords(d, { weekday: "short" })}</span>
              <b>{dayWords(d, { day: "numeric" })}</b>
              <i>{hours ? hoursText(hours) : "–"}</i>
            </button>
          );
        })}
      </div>

      <div className="pt-meter" aria-live="polite">
        <b>{meterText}</b>
        <span>{target ? openText : off}</span>
      </div>
      {target && (
        <div className="ts-bar" role="img" aria-label={meterText}>
          <i style={{ width: `${Math.min(100, (logged / target.hours) * 100)}%`, background: open > 0 ? "hsl(var(--primary))" : "hsl(var(--success-ink))" }} />
        </div>
      )}

      {!canAdd && earliest && day < earliest && (
        <div className="mt-3">
          <Note tone="plain" icon={CalendarClock}>Time can be logged from {dayWords(earliest, { day: "numeric", month: "long" })} on.</Note>
        </div>
      )}

      <PhoneSection title="Entries">
        {dayRows.length === 0 ? (
          <div className="phone-card text-sm text-muted-foreground">Nothing logged on this day. Use “Add entry”, or draft your week below.</div>
        ) : (
          <PhoneList label="Entries of the day">
            {dayRows.map((r) => (
              <PhoneItem
                key={r.id}
                title={r.project?.name ?? "Entry"}
                text={[`${r.startTime} to ${r.endTime}`, r.ticket?.key, r.activityType, r.module?.name].filter(Boolean).join(" · ")}
                end={
                  <span className="pt-end">
                    <span>{hoursText(Number(r.totalHours ?? 0))}</span>
                    <Pill tone={STATUS[r.status]?.tone}>{STATUS[r.status]?.label ?? r.status}</Pill>
                  </span>
                }
                onClick={() => onOpenEntry(r.id)}
              />
            ))}
          </PhoneList>
        )}
      </PhoneSection>

      <PhoneSection>
        <WeekDraftPanel />
      </PhoneSection>
    </>
  );
}

const draftName = (r: DayEntry) => `${dayWords(dayKeyOf(r), { weekday: "short", day: "numeric" })}, ${r.project?.name ?? "entry"}`;

function WeekView({ week, rows, known, short, decision, onView, onDay, onAdd, onOpenEntry, earliest }: Readonly<ViewProps & { short: ReturnType<typeof shortDays>; decision: ReturnType<typeof useTimesheetDecision> }>) {
  const total = standingHours(rows);
  const targets = week.map((d) => dayTarget(known(d))).filter((t) => t !== null);
  const sums = projectSums(rows);
  const shownDays = stripDays(week, rows, known, week[0]!);
  const by = (status: string) => (rows as DayEntry[]).filter((r) => r.status === status);
  const [sendingAll, setSendingAll] = useState(false);
  const drafts = by("DRAFT");
  const sent = by("SUBMITTED").length;
  const approved = by("APPROVED").length;
  const returned = by("REJECTED").length;
  let step = 0;
  if (!drafts.length && sent) step = 1;
  else if (!drafts.length && approved) step = 3;
  const state = (i: number) => {
    if (i < step) return "done";
    return i === step ? "now" : "next";
  };

  return (
    <>
      <div className="mt-3">
        <Figures
          of={[
            { value: hoursText(total), label: "logged" },
            ...(targets.length ? [{ value: hoursText(targets.reduce((sum, t) => sum + t.hours, 0)), label: targets.some((t) => t.kind === "worked") ? "at work or expected" : "expected" }] : []),
            { value: short.length, label: short.length === 1 ? "short day" : "short days" }
          ]}
        />
      </div>

      {returned > 0 && (
        <div className="mt-3">
          <Note tone="bad" icon={CircleAlert} action={<Link to="/app/history">See why</Link>}>
            {returned} {returned === 1 ? "entry was" : "entries were"} returned.
          </Note>
        </div>
      )}

      {short.map((s) => (
        <div className="mt-3" key={s.day}>
          <Note
            tone="warn"
            icon={CalendarClock}
            action={
              !earliest || s.day >= earliest ? (
                <button type="button" onClick={() => { onDay(s.day); onView("day"); onAdd(s.day); }}>Log it</button>
              ) : undefined
            }
          >
            <b>{dayWords(s.day, { weekday: "long" })} {s.short === null ? "has nothing logged." : `is short by ${hoursText(s.short)}.`}</b>
            {s.target && s.short !== null && ` ${s.target.kind === "worked" ? "At work" : "Expected"}: ${hoursText(s.target.hours)}.`}
          </Note>
        </div>
      ))}

      {sums.length === 0 ? (
        <PhoneSection title="By project">
          <div className="phone-card text-sm text-muted-foreground">Nothing logged in this week yet.</div>
        </PhoneSection>
      ) : (
        <>
          <PhoneSection title="By project">
            <ul className="phone-list">
              {sums.map((s) => (
                <li key={s.id} className="pt-project">
                  <p><span className="min-w-0">{s.name}</span><span className="tabular-nums">{hoursText(s.total)}</span></p>
                  <dl className="pt-cells">
                    {shownDays.map((d) => (
                      <div key={d}>
                        <dt>{dayWords(d, { weekday: "short" })}</dt>
                        <dd>{s.byDay[d] ?? <span aria-label="none">–</span>}</dd>
                      </div>
                    ))}
                  </dl>
                </li>
              ))}
            </ul>
          </PhoneSection>
          <PhoneSection title="Where it went">
            <div className="phone-card">
              <div className="ts-bar" aria-hidden="true">
                {sums.map((s, i) => <i key={s.id} style={{ width: `${(s.total / (total || 1)) * 100}%`, background: CHART[i % CHART.length] }} />)}
              </div>
              <ul className="ts-legend">
                {sums.map((s, i) => (
                  <li key={s.id}><i aria-hidden="true" style={{ background: CHART[i % CHART.length] }} />{s.name}, {hoursText(s.total)}</li>
                ))}
              </ul>
            </div>
          </PhoneSection>
        </>
      )}

      {drafts.length > 0 && (
        <PhoneSection title="Drafts to send" end={<Pill tone="warn">{drafts.length}</Pill>}>
          <ul className="phone-list">
            {drafts.map((r) => {
              const name = draftName(r);
              return (
                <li key={r.id} className="pt-send">
                  <button type="button" className="phone-item focus-ring" onClick={() => onOpenEntry(r.id)}>
                    <span className="min-w-0 flex-1">
                      <span className="phone-item-title">{name}</span>
                      <span className="phone-item-text">{r.startTime} to {r.endTime} · {hoursText(Number(r.totalHours ?? 0))}</span>
                    </span>
                  </button>
                  <Button size="sm" disabled={decision.isSubmitting || sendingAll} aria-label={`Submit for approval: ${name}, ${r.startTime}`} onClick={() => decision.requestSubmit(r as never)}>
                    Submit
                  </Button>
                </li>
              );
            })}
          </ul>
          <SendWeek busy={sendingAll} setBusy={setSendingAll} drafts={drafts} name={(id) => draftName(drafts.find((r) => r.id === id)!)} />
        </PhoneSection>
      )}

      <PhoneSection title="What happens next">
        <div className="phone-card">
          <Steps
            of={[
              { title: drafts.length ? `${drafts.length} still in draft` : "Draft", text: "Only you work on a draft until you send it.", state: state(0) },
              { title: sent ? `${sent} waiting for approval` : "Sent for approval", text: "Each entry is sent and decided on its own.", state: state(1) },
              { title: approved ? `${approved} approved` : "Approved", text: "An approved entry can no longer be changed. A returned one comes back with the reason.", state: state(2) }
            ]}
          />
        </div>
      </PhoneSection>
    </>
  );
}
