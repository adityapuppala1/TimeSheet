/**
 * WHAT: My attendance on a phone: the month in the dark head, a day that asks for a fix, today, the month as a calendar, its figures,
 * what still needs time logged, and the way to everything else.
 * The data and the cards come from MyAttendanceView; nothing is read or decided here that the desktop page does not.
 */
import { CalendarDays, CalendarPlus, ChevronLeft, ChevronRight, Clock, Plane, Timer } from "lucide-react";
import { useMemo, type ReactNode } from "react";
import { buildMonthGrid, monthLabel, shiftMonth, WEEKDAY_HEADERS } from "../../../lib/attendance-calendar";
import { dayAriaLabel, durationText, legendFor, shortDay, type StatusMeta } from "../../../lib/attendance-status";
import { ownClock } from "../../../lib/own-clock";
import { pageAllowed } from "../../../lib/module-access";
import { cn } from "../../../lib/utils";
import type { MyHistoryDay } from "../../../services/attendance-api";
import { useAuthStore } from "../../../store/auth";
import { CardError } from "../../attendance/attendance-ui";
import { Skeleton } from "../../ui/skeleton";
import { Figures, Note, PhoneHero, PhoneItem, PhoneList, PhoneSection } from "../kit";
import { dayToFix, isNotLogged, longDay, monthFigures } from "./model";
import "./time.css";

export interface CellData {
  day: MyHistoryDay;
  meta: StatusMeta;
  future: boolean;
}

interface Props {
  today: string;
  /** The day of a punch still open, so a night shift in progress asks for no fix. */
  running: string | null;
  month: string;
  setMonth: (month: string) => void;
  canNext: boolean;
  days: Map<string, MyHistoryDay>;
  loading: boolean;
  error: boolean;
  onRetry: () => void;
  cellOf: (date: string) => CellData | null;
  onOpen: (cell: CellData) => void;
  latenessOn: boolean;
  leaveOn: boolean;
  canCorrect: (date: string) => boolean;
  tabs: ReactNode;
  todayCard: ReactNode;
  guards: ReactNode;
  /** This week, work hours, comp-off, overtime, late marks, absence: the cards of the desktop page, as they are. */
  cards: ReactNode;
  holidays: ReactNode;
}

export function MyMonth(props: Readonly<Props>) {
  const { today, running, month, setMonth, canNext, days, loading, error, onRetry, cellOf, onOpen, latenessOn, leaveOn, canCorrect, tabs, todayCard, guards, cards, holidays } = props;
  const user = useAuthStore((s) => s.user);
  const all = useMemo(() => [...days.values()], [days]);
  const figures = useMemo(() => monthFigures(all, month, today), [all, month, today]);
  const fix = dayToFix(all, today, running);
  const fixCell = fix ? cellOf(fix.date) : null;
  const missing = all.filter((d) => isNotLogged(d, today)).sort((a, b) => b.date.localeCompare(a.date)).slice(0, 5);
  const links = [
    { to: "/app/timesheet", page: "/app/timesheet", icon: Timer, title: "Timesheet", text: "Log time and submit your week" },
    ...(leaveOn
      ? [
          { to: "/app/attendance/leave", page: "/app/attendance/leave", icon: Plane, title: "Leave", text: "Balances and your requests" },
          { to: "/app/attendance/leave?new=1", page: "/app/attendance/leave", icon: CalendarPlus, title: "Request leave", text: "Choose your days" },
          { to: "/app/attendance/leave/holidays", page: "/app/attendance/leave/holidays", icon: CalendarDays, title: "Holidays", text: "Your holiday calendar" }
        ]
      : [])
  ].filter((l) => pageAllowed(user, l.page));
  const [name, year] = monthLabel(month).split(" ");
  const worked = `${figures.days} ${figures.days === 1 ? "day" : "days"}`;
  let summary = "No completed days yet";
  if (loading) summary = "Loading your month";
  else if (figures.days) summary = `${durationText(figures.minutes)} at work in ${worked}`;

  return (
    <div className="pt-page">
      <PhoneHero title={year === today.slice(0, 4) ? name : `${name} ${year}`} text={<span aria-live="polite">{summary}</span>}>
        <div className="pt-hero-nav">
          <button type="button" className="focus-ring" aria-label="Previous month" onClick={() => setMonth(shiftMonth(month, -1))}>
            <ChevronLeft aria-hidden="true" />
          </button>
          <button type="button" className="focus-ring" aria-label="Next month" disabled={!canNext} onClick={() => setMonth(shiftMonth(month, 1))}>
            <ChevronRight aria-hidden="true" />
          </button>
        </div>
      </PhoneHero>
      {tabs}
      {fix && fixCell && (
        <div className="pt-gap">
          <Note
            tone="warn"
            icon={Clock}
            action={
              <button type="button" className="focus-ring" onClick={() => onOpen(fixCell)}>
                {canCorrect(fix.date) ? "Fix" : "See"}
                <span className="sr-only"> {shortDay(fix.date)}</span>
              </button>
            }
          >
            <strong>{longDay(fix.date)}</strong> {fix.punchOutAt ? "had its punch-out filled in for you." : "has no punch-out."}
          </Note>
        </div>
      )}
      <div className="pt-gap">{todayCard}</div>
      {guards}
      <PhoneSection title={<span className="sr-only">{monthLabel(month)}</span>} className="pt-month-section">
        {error && <CardError message="Your days could not be loaded." onRetry={onRetry} />}
        {!error && loading && <Skeleton className="h-80 w-full" />}
        {!error && !loading && <Calendar today={today} month={month} cellOf={cellOf} onOpen={onOpen} latenessOn={latenessOn} leaveOn={leaveOn} />}
      </PhoneSection>
      {!error && !loading && (
        <div className="pt-gap">
          <Figures
            of={[
              ...(latenessOn && figures.onTime != null ? [{ value: `${figures.onTime}%`, label: "on time" }] : []),
              { value: figures.days ? durationText(figures.average) : "0h", label: "average day" },
              { value: figures.notLogged, label: figures.notLogged === 1 ? "day not logged" : "days not logged" }
            ]}
          />
        </div>
      )}
      {missing.length > 0 && (
        <PhoneSection title="Time not logged">
          <PhoneList>
            {missing.map((d) => (
              <PhoneItem key={d.date} icon={Timer} tone="warn" to="/app/timesheet" title={longDay(d.date)} text={d.status === "PRESENT" ? "Punched in, no time logged" : "No punch, no time logged"} />
            ))}
          </PhoneList>
        </PhoneSection>
      )}
      {links.length > 0 && (
        <PhoneSection title="Go to">
          <PhoneList>
            {links.map((l) => (
              <PhoneItem key={l.to} icon={l.icon} to={l.to} title={l.title} text={l.text} />
            ))}
          </PhoneList>
        </PhoneSection>
      )}
      <div className="pt-cards">{cards}</div>
      {holidays && <div className="pt-gap">{holidays}</div>}
    </div>
  );
}

function Calendar({ today, month, cellOf, onOpen, latenessOn, leaveOn }: Readonly<Pick<Props, "today" | "month" | "cellOf" | "onOpen" | "latenessOn" | "leaveOn">>) {
  const grid = buildMonthGrid<CellData>(month, today, cellOf);
  const marks = legendFor({ latenessEnabled: latenessOn, leaveEnabled: leaveOn }).filter((m) => m.key !== "WEEKEND" && m.key !== "PENDING");
  return (
    <div className="pt-cal">
      <div role="grid" aria-label={`${monthLabel(month)} attendance`}>
        <div role="row" className="pt-cal-row pt-cal-head">
          {WEEKDAY_HEADERS.map((w) => (
            <span key={w} role="columnheader" aria-label={w}>
              {w.slice(0, 2)}
            </span>
          ))}
        </div>
        {grid.map((row) => (
          <div key={row[0].date} role="row" className="pt-cal-row">
            {row.map((cell) => {
              if (!cell.inMonth) return <span key={cell.date} role="gridcell" aria-hidden="true" />;
              const data = cell.data;
              if (!data) return <span key={cell.date} role="gridcell" className="pt-day pt-day-off">{cell.day}</span>;
              const blank = data.future && data.day.status === "PENDING";
              const mark = !blank && data.meta.key !== "WEEKEND" && data.meta.key !== "PENDING";
              return (
                <span key={cell.date} role="gridcell">
                  <button
                    type="button"
                    className={cn("pt-day focus-ring", (blank || data.meta.key === "WEEKEND") && "pt-day-off")}
                    aria-current={cell.isToday ? "date" : undefined}
                    aria-label={blank ? `${shortDay(data.day.date)}, upcoming` : dayAriaLabel({ ...data.day, leaveName: data.day.leave?.type }, data.meta, ownClock)}
                    onClick={() => onOpen(data)}
                  >
                    {cell.day}
                    {mark && <data.meta.icon aria-hidden="true" className={cn("pt-mark status-ink", data.meta.className)} />}
                  </button>
                </span>
              );
            })}
          </div>
        ))}
      </div>
      <ul className="pt-legend" aria-label="Legend">
        {marks.map((m) => (
          <li key={m.key}>
            <m.icon aria-hidden="true" className={cn("status-ink", m.className)} />
            {m.label}
          </li>
        ))}
      </ul>
    </div>
  );
}
