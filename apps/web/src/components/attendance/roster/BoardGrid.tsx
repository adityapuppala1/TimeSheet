/**
 * The week of a team: a table of people by days from tablet width, one day at a time on a phone. Every cell is a button
 * (44px) that opens the shifts, Day off and Usual; arrow keys move between cells. A day that cannot change still takes
 * focus and says so.
 */
import { TriangleAlert } from "lucide-react";
import { useRef, useState, type KeyboardEvent } from "react";
import { rosterWeekDays, type RosterBoard, type RosterBoardPerson, type RosterWarning } from "@timesheet/shared";
import { useMediaQuery } from "../../../lib/use-media-query";
import { cn } from "../../../lib/utils";
import { HR_CARD_CLASS } from "../../people/hr-org-ui";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "../../ui/dropdown-menu";
import { PersonAvatar, Segmented } from "../attendance-ui";
import { AWAY_TEXT, cellFace, cellKey, dayText, isWeekend, plannedOn, timesText, weekdayShort, type CellEdit } from "./logic";

export interface BoardGridProps {
  board: RosterBoard;
  warnings: RosterWarning[];
  onEdit: (edits: CellEdit[]) => void;
}

const STEPS: Record<string, [number, number]> = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] };
export const cellDomId = (personId: string, date: string) => `roster-cell-${personId}-${date}`;

const TONE = { shift: "border-border bg-card", off: "border-border bg-muted", usual: "border-border bg-card text-muted-foreground" } as const;

function Cell({
  board,
  person,
  dayIndex,
  warned,
  tabbable,
  onKeyDown,
  onFocus,
  onEdit
}: Readonly<{ board: RosterBoard; person: RosterBoardPerson; dayIndex: number; warned: boolean; tabbable: boolean; onKeyDown: (e: KeyboardEvent) => void; onFocus: () => void; onEdit: BoardGridProps["onEdit"] }>) {
  const day = person.days[dayIndex]!;
  const face = cellFace(day, board.shifts);
  const away = day.away ? AWAY_TEXT[day.away] : "";
  const fixed = day.locked || !board.can.edit;
  const label = [
    `${person.name}, ${dayText(day.date)}: ${face.name}`,
    face.times,
    day.draft ? "draft" : "",
    away,
    day.holiday ? "holiday" : "",
    warned ? "check the warnings" : "",
    fixed ? "cannot be changed" : ""
  ]
    .filter(Boolean)
    .join(", ");
  const body = (
    <>
      <span className="block text-xs font-semibold">{face.name}</span>
      {face.times && <span className="block text-[11px] tabular-nums text-muted-foreground">{face.times}</span>}
      {away && <span className="block text-[11px] font-semibold text-warning">{away}</span>}
      {warned && !away && (
        <span className="flex items-center justify-center gap-1 text-[11px] font-semibold text-warning">
          <TriangleAlert className="h-3 w-3" aria-hidden="true" />
          Check
        </span>
      )}
      {day.draft && <span className="block text-[10px] font-bold uppercase tracking-wide">Draft</span>}
    </>
  );
  const common = {
    id: cellDomId(person.id, day.date),
    type: "button" as const,
    "aria-label": label,
    tabIndex: tabbable ? 0 : -1,
    onFocus,
    className: cn(
      "focus-ring block min-h-[52px] w-full min-w-[5.5rem] rounded-lg border px-2 py-1 text-center",
      TONE[face.tone],
      day.draft && "border-2 [border-style:dashed] border-primary",
      warned && "border-l-4 border-l-warning"
    )
  };
  if (fixed) {
    return (
      <button {...common} aria-disabled="true" onKeyDown={onKeyDown}>
        {body}
      </button>
    );
  }
  const set = (kind: CellEdit["kind"], shiftId: string | null) => onEdit([{ personId: person.id, date: day.date, kind, shiftId }]);
  const fillRow = () => {
    const current = day.draft ?? (day.published ? { kind: day.published.kind, shiftId: day.published.kind === "SHIFT" ? day.published.shift.id : null } : { kind: "USUAL" as const, shiftId: null });
    onEdit(person.days.filter((d) => !d.locked).map((d) => ({ personId: person.id, date: d.date, kind: current.kind, shiftId: current.shiftId })));
  };
  return (
    <DropdownMenu>
      {/* The key handler sits on the trigger so that arrows move on the board instead of opening the menu. */}
      <DropdownMenuTrigger asChild onKeyDown={onKeyDown}>
        <button {...common}>{body}</button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start">
        {board.shifts.map((s) => (
          <DropdownMenuItem key={s.id} className="min-h-[44px]" onSelect={() => set("SHIFT", s.id)}>
            {`${s.name}, ${timesText(s)}`}
          </DropdownMenuItem>
        ))}
        <DropdownMenuItem className="min-h-[44px]" onSelect={() => set("OFF", null)}>Day off</DropdownMenuItem>
        <DropdownMenuItem className="min-h-[44px]" onSelect={() => set("USUAL", null)}>Usual</DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem className="min-h-[44px]" onSelect={fillRow}>Fill the row</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** "Morn. 2 of 2" for every shift that has a number that weekday. */
function Cover({ board, date }: Readonly<{ board: RosterBoard; date: string }>) {
  const weekday = new Date(`${date}T00:00:00Z`).getUTCDay();
  const needs = board.needs.filter((n) => n.weekday === weekday);
  if (needs.length === 0) return <p className="text-xs text-muted-foreground">No need set</p>;
  return (
    <>
      {needs.map((n) => {
        const name = board.shifts.find((s) => s.id === n.shiftId)?.name ?? "Shift";
        const have = plannedOn(board, n.shiftId, date);
        const short = name.length > 5 ? `${name.slice(0, 4)}.` : name;
        return (
          <p key={n.shiftId} className={cn("text-xs tabular-nums", have < n.people && "font-semibold text-warning")}>
            {`${short} ${have} of ${n.people}${have < n.people ? " !" : ""}`}
          </p>
        );
      })}
    </>
  );
}

const JobTitle = ({ of }: Readonly<{ of: { jobTitle?: string | null } }>) => (of.jobTitle ? <span className="block text-xs font-normal text-muted-foreground">{of.jobTitle}</span> : null);

export function BoardGrid({ board, warnings, onEdit }: Readonly<BoardGridProps>) {
  const wide = useMediaQuery("(min-width: 768px)");
  const dates = rosterWeekDays(board.weekStart);
  const [day, setDay] = useState(0);
  const [at, setAt] = useState<[number, number]>([0, 0]);
  const root = useRef<HTMLDivElement>(null);
  const warnedCells = new Set(warnings.filter((w) => w.personId).map((w) => cellKey(w.personId!, w.date)));
  const row = Math.min(at[0], board.people.length - 1);
  const columns = wide ? [0, 1, 2, 3, 4, 5, 6] : [day];
  const column = wide ? at[1] : day;

  const move = (r: number, c: number) => (e: KeyboardEvent) => {
    const step = STEPS[e.key];
    if (!step) return;
    e.preventDefault();
    const nextRow = Math.max(0, Math.min(board.people.length - 1, r + step[0]));
    const nextColumn = Math.max(0, Math.min(6, c + step[1]));
    if (!wide && nextColumn !== c) return;
    setAt([nextRow, nextColumn]);
    const person = board.people[nextRow]!;
    root.current?.querySelector<HTMLElement>(`#${escapeId(cellDomId(person.id, dates[nextColumn]!))}`)?.focus();
  };
  const cell = (person: RosterBoardPerson, r: number, c: number) => (
    <Cell
      board={board}
      person={person}
      dayIndex={c}
      warned={warnedCells.has(cellKey(person.id, dates[c]!))}
      tabbable={r === row && c === column}
      onKeyDown={move(r, c)}
      onFocus={() => setAt([r, c])}
      onEdit={onEdit}
    />
  );

  return (
    <div ref={root} className={HR_CARD_CLASS}>
      {wide ? (
        <div className="max-w-full overflow-x-auto">
          <table className="w-full border-separate border-spacing-1 text-sm">
            <caption className="sr-only">{`Roster of ${board.team.name}'s team`}</caption>
            <thead>
              <tr>
                <th scope="col" className="p-1 text-left text-xs font-semibold text-muted-foreground">Person</th>
                {dates.map((d, i) => {
                  const holiday = board.people.some((p) => p.days[i]?.holiday);
                  let note = isWeekend(d) ? "Weekend" : "";
                  if (holiday) note = "Holiday";
                  return (
                    <th key={d} scope="col" className="p-1 text-xs font-semibold text-muted-foreground">
                      {dayText(d)}
                      <span className="block text-[11px] font-normal">{note}</span>
                    </th>
                  );
                })}
              </tr>
            </thead>
            <tbody>
              {board.people.map((p, r) => (
                <tr key={p.id}>
                  <th scope="row" className="p-1 text-left font-medium">
                    <span className="flex min-w-0 items-center gap-2">
                      <PersonAvatar name={p.name} avatarUrl={p.avatarUrl} />
                      <span className="min-w-0 break-words">
                        {p.name}
                        <JobTitle of={p} />
                      </span>
                    </span>
                  </th>
                  {columns.map((c) => (
                    <td key={dates[c]} className="p-0 align-top">{cell(p, r, c)}</td>
                  ))}
                </tr>
              ))}
              <tr>
                <th scope="row" className="p-1 text-left text-xs font-semibold">People needed</th>
                {dates.map((d) => (
                  <td key={d} className="p-1 text-center">
                    <Cover board={board} date={d} />
                  </td>
                ))}
              </tr>
            </tbody>
          </table>
        </div>
      ) : (
        <div className="grid min-w-0 gap-2">
          <Segmented label="Day" value={String(day)} onChange={(v) => setDay(Number(v))} options={dates.map((d, i) => ({ value: String(i), label: weekdayShort(d) }))} className="w-full [&>button]:px-1" />
          <p className="text-sm font-semibold">{dayText(dates[day]!)}</p>
          <Cover board={board} date={dates[day]!} />
          <ul className="grid min-w-0">
            {board.people.map((p, r) => (
              <li key={p.id} className="flex min-w-0 items-center justify-between gap-3 border-b border-border py-2 last:border-0">
                <span className="min-w-0 break-words text-sm font-medium">
                  {p.name}
                  <JobTitle of={p} />
                </span>
                <span className="w-36 shrink-0">{cell(p, r, day)}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

/** Ids come from the server, so they are escaped before they go into a selector. */
function escapeId(value: string): string {
  return value.replace(/[^a-zA-Z0-9_-]/g, (ch) => `\\${ch}`);
}
