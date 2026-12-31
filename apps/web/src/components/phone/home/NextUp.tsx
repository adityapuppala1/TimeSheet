/** WHAT: "Next up" on the phone Home: the person's own coming times of the week, in one line. Built from reads Home already makes. */
import { Link } from "react-router";
import { hrInsightFactText } from "@timesheet/shared";
import { pageAllowed } from "../../../lib/module-access";
import { useAuthStore } from "../../../store/auth";
import { useMyToday } from "../../PunchIn";
import { PhoneSection } from "../kit";
import { clockOf, hasPunchDay, onClockOf } from "./logic";
import { inTimeOrder, instantOf, type NextItem } from "./next-up";
import { useHolidays, useHrBoard, useMyOpenTickets, useMySurveys } from "./reads";

const sameDay = (a: Date, b: Date) => a.toDateString() === b.toDateString();

/** "Today 16:00", "Tomorrow", "Fri 16". A plain date has no time of its own. */
function whenWords(value: string, at: number, clock: Date): string {
  const day = new Date(at);
  const next = new Date(clock.getFullYear(), clock.getMonth(), clock.getDate() + 1);
  let word = day.toLocaleDateString(undefined, { weekday: "short", day: "numeric" });
  if (sameDay(day, clock)) word = "Today";
  else if (sameDay(day, next)) word = "Tomorrow";
  return value.length === 10 ? word : `${word} ${day.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`;
}

/** The start of the shift before the punch, its end while at work. */
function shiftItem(today: ReturnType<typeof useMyToday>["data"], clock: Date): NextItem[] {
  if (!hasPunchDay(today) || !today.shift || today.record?.punchOutAt) return [];
  const free = today.status === "WEEKEND" || today.status === "HOLIDAY" || today.status === "LEAVE" || today.isWorkingDay === false;
  if (free && !today.record) return [];
  const { startMinute, endMinute } = today.shift;
  let minute = startMinute;
  if (today.record) minute = endMinute <= startMinute ? endMinute + 1440 : endMinute;
  const [y, m, d] = (today.dateKey ?? "").split("-").map(Number);
  const at = new Date(y ?? clock.getFullYear(), (m ?? clock.getMonth() + 1) - 1, d ?? clock.getDate(), 0, minute);
  return [{ key: "shift", at: at.getTime(), title: today.record ? "Your shift ends" : "Your shift starts", text: `${sameDay(at, clock) ? "Today" : "Tomorrow"} ${clockOf(at.toISOString())}`, to: "/app/attendance" }];
}

export function NextUp({ now, tickets, people }: Readonly<{ now: Date; tickets: boolean; people: boolean }>) {
  const user = useAuthStore((s) => s.user);
  const today = useMyToday();
  const clock = onClockOf(now, user?.timezone);
  const rows = useMyOpenTickets(tickets);
  const surveys = useMySurveys();
  const board = useHrBoard(people);
  const { tomorrow } = useHolidays(hasPunchDay(today.data) ? today.data : null, clock);

  const item = (key: string, value: string, title: string, lead: string, to: string): NextItem => {
    const at = value.length === 10 ? instantOf(value) : onClockOf(new Date(value), user?.timezone).getTime();
    return { key, at, title, text: `${lead} ${whenWords(value, at, clock)}`, to };
  };

  const due = tickets ? (rows.data ?? []) : [];
  const facts = people ? (board.query.data?.attention ?? []).filter((f) => pageAllowed(user, f.link)) : [];
  const items = inTimeOrder(
    [
      ...shiftItem(today.data, clock),
      ...due.flatMap((t) => (t.dueAt ? [item(t.id, t.dueAt, t.title, `${t.key}, due`, `/app/tickets?open=${t.id}`)] : [])),
      ...(surveys.data?.items ?? []).flatMap((s) => (s.answered ? [] : [item(s.id, s.closesAt, s.title, "Answer by", `/app/surveys?open=${s.id}`)])),
      ...facts.flatMap((f) => (f.due ? [item(f.code, f.due, hrInsightFactText(f), "By", f.link)] : [])),
      ...(tomorrow ? [item("holiday", tomorrow.date, tomorrow.name, "Holiday,", "/app/attendance/leave/holidays")] : [])
    ],
    clock.getTime()
  );
  if (items.length === 0) return null;
  return (
    <PhoneSection title="Next up">
      <ol className="b-next">
        {items.map((i) => (
          <li key={i.key}>
            <Link to={i.to} className="focus-ring">
              <span className="phone-item-title">{i.title}</span>
              <span className="phone-item-text">{i.text}</span>
            </Link>
          </li>
        ))}
      </ol>
    </PhoneSection>
  );
}
