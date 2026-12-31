/** Choose the first and last day of a leave by tapping them. Public holidays of the person's calendar carry a mark. */
import { ChevronLeft, ChevronRight } from "lucide-react";
import { useState } from "react";
import { addDayKeys, buildMonthGrid, monthBounds, monthLabel, monthOf, shiftMonth, WEEKDAY_HEADERS } from "../../../lib/attendance-calendar";
import { cn } from "../../../lib/utils";
import { useMyHolidays } from "../../attendance/use-leave";
import { longDay, pickRange } from "./model";
import "./time.css";

export function RangeCalendar({ today, start, end, min, onPick }: Readonly<{ today: string; start: string; end: string; min: string; onPick: (start: string, end: string) => void }>) {
  const [month, setMonth] = useState(monthOf(start || today));
  const bounds = monthBounds(month);
  const holidayQ = useMyHolidays(bounds.from, bounds.to);
  const holidays = new Map((holidayQ.data?.holidays ?? []).map((h) => [h.date, h.name]));
  const grid = buildMonthGrid(month, today, () => null);
  return (
    <div className="pt-cal">
      <div className="pt-cal-title">
        <span aria-live="polite">{monthLabel(month)}</span>
        <span>
          <button type="button" className="focus-ring" aria-label="Previous month" disabled={addDayKeys(bounds.from, -1) < min} onClick={() => setMonth(shiftMonth(month, -1))}>
            <ChevronLeft aria-hidden="true" />
          </button>
          <button type="button" className="focus-ring" aria-label="Next month" onClick={() => setMonth(shiftMonth(month, 1))}>
            <ChevronRight aria-hidden="true" />
          </button>
        </span>
      </div>
      <div role="group" aria-label="Choose the first and last day">
        <div className="pt-cal-row pt-cal-head" aria-hidden="true">
          {WEEKDAY_HEADERS.map((w) => (
            <span key={w}>{w.slice(0, 2)}</span>
          ))}
        </div>
        {grid.map((row) => (
          <div key={row[0].date} className="pt-cal-row">
            {row.map((cell) => {
              if (!cell.inMonth) return <span key={cell.date} />;
              const edge = cell.date === start || cell.date === end;
              const inside = Boolean(start) && cell.date > start && cell.date < end;
              const holiday = holidays.get(cell.date);
              const weekend = [0, 6].includes(new Date(`${cell.date}T12:00:00Z`).getUTCDay());
              return (
                <button
                  key={cell.date}
                  type="button"
                  className={cn("pt-day focus-ring", weekend && !edge && "pt-day-off")}
                  aria-pressed={edge || inside}
                  data-inside={inside ? "" : undefined}
                  aria-current={cell.isToday ? "date" : undefined}
                  aria-label={holiday ? `${longDay(cell.date)}, holiday: ${holiday}` : longDay(cell.date)}
                  disabled={cell.date < min}
                  onClick={() => {
                    const next = pickRange(start, end, cell.date);
                    onPick(next.start, next.end);
                  }}
                >
                  {cell.day}
                  <span aria-hidden="true" className={holiday ? "pt-dot" : "pt-dot-none"} />
                </button>
              );
            })}
          </div>
        ))}
      </div>
      <ul className="pt-legend" aria-label="Legend">
        <li>
          <span aria-hidden="true" className="pt-dot" />
          Public holiday
        </li>
      </ul>
    </div>
  );
}
