/**
 * Workload on a phone: one week at a time, a bar per person against capacity. A person opens their weeks and bookings in a
 * sheet, where booking and changing replace the wide grid's cells. The grid itself is one tap away, scrolling in its own box.
 */
import { AlertTriangle, Grid3x3, Pencil, Plus, SlidersHorizontal, Trash2 } from "lucide-react";
import { useState, type ReactNode } from "react";
import { PersonAvatar } from "../../attendance/attendance-ui";
import type { ResourceBookingRow, WorkloadBoard, WorkloadCellRow, WorkloadRowData } from "../../../services/api";
import { allocationText, cellFigure, type WorkloadMeasure } from "../../../lib/workload-cell";
import { formatDayMonth } from "../../../lib/format";
import { workloadLeftOut } from "../../../utils/inactive-people";
import { Button } from "../../ui/button";
import { EmptyState } from "../../ui/empty-state";
import { Label } from "../../ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../../ui/select";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "../../ui/sheet";
import { Skeleton } from "../../ui/skeleton";
import { Chips, Figures, Note, PhoneFoot, PhoneHead, PhoneItem, PhoneList, PhoneSection } from "../kit";
import "./team.css";

interface Props {
  board: WorkloadBoard | undefined;
  loading: boolean;
  failed: boolean;
  onRetry: () => void;
  bookings: ResourceBookingRow[];
  projects: { id: string; code: string; name: string }[];
  projectId: string;
  onProject: (v: string) => void;
  weeks: number;
  onWeeks: (v: number) => void;
  groupBy: "person" | "project";
  onGroupBy: (v: "person" | "project") => void;
  measure: WorkloadMeasure;
  onMeasure: (v: WorkloadMeasure) => void;
  onBook: (userId?: string) => void;
  onEdit: (booking: ResourceBookingRow) => void;
  onRemove: (id: string) => void;
  removing: boolean;
  /** The page's own cards: double bookings, the grid with its key, and the AI teammates. */
  conflicts: ReactNode;
  grid: ReactNode;
  agents: ReactNode;
}

const hours = (n: number) => `${Math.round(n * 10) / 10}h`;

/** Widths of the planned part, the part over capacity and the capacity mark, in percent of the longest of the two. */
export function loadBar(booked: number, capacity: number): { planned: number; over: number; mark: number } {
  const most = Math.max(booked, capacity, 1);
  return { planned: (Math.min(booked, capacity) / most) * 100, over: (Math.max(0, booked - capacity) / most) * 100, mark: (capacity / most) * 100 };
}

function Bar({ cell }: Readonly<{ cell: WorkloadCellRow }>) {
  const bar = loadBar(cell.bookedHours, cell.capacityHours);
  return (
    <span className="tm-track" aria-hidden="true">
      <i style={{ width: `${bar.planned}%` }} />
      {bar.over > 0 && <i data-over="" style={{ left: `${bar.planned}%`, width: `${bar.over}%` }} />}
      <s style={{ left: `${bar.mark}%` }} />
    </span>
  );
}

function figureOf(cell: WorkloadCellRow, measure: WorkloadMeasure): string {
  if (measure === "hours") return `${hours(cell.bookedHours)} of ${hours(cell.capacityHours)}`;
  const unit = measure === "tickets" ? "tickets" : "points";
  return `${cellFigure(cell, measure)} ${unit}`;
}

export function overLine(names: readonly string[], when: string): string {
  const who = names.length === 1 ? `${names[0]} is` : `${names.length} people are`;
  return `${who} over capacity ${when}.`;
}

export function PhoneWorkload(p: Readonly<Props>) {
  const [week, setWeek] = useState("");
  const [open, setOpen] = useState<string | null>(null);
  const [grid, setGrid] = useState(false);
  const buckets = p.board?.buckets ?? [];
  const index = Math.max(0, buckets.findIndex((b) => b.start === week));
  const rows = p.board?.rows ?? [];
  const person = rows.find((r) => r.person.id === open) ?? null;
  const over = rows.filter((r) => r.cells[index]?.isOverAllocated);

  return (
    <div className="tm-page">
      <PhoneHead title="Workload" text={buckets[index] ? `Week of ${formatDayMonth(buckets[index].start)}` : "Planned against capacity"} />
      <Choices {...p} />
      {buckets.length > 0 && <Chips label="Week" value={buckets[index].start} onChange={setWeek} options={buckets.map((b) => ({ value: b.start, label: formatDayMonth(b.start) }))} />}
      {over.length > 0 && (
        <div aria-live="polite">
          <Note tone="warn" icon={AlertTriangle}>{overLine(over.map((r) => r.person.name), index === 0 ? "this week" : `in the week of ${formatDayMonth(buckets[index].start)}`)}</Note>
        </div>
      )}
      {p.conflicts}
      <People {...p} index={index} onOpen={setOpen} />
      <OtherBookings {...p} />
      <Summary board={p.board} />
      {p.agents}
      <PhoneList>
        <PhoneItem icon={Grid3x3} title={grid ? "Hide the whole grid" : "Show the whole grid"} text="All weeks side by side" onClick={() => setGrid(!grid)} />
      </PhoneList>
      {grid && p.grid}
      <PhoneFoot>
        <Button onClick={() => p.onBook()}>
          <Plus aria-hidden="true" />
          Book time
        </Button>
      </PhoneFoot>
      <PersonLoad {...p} row={person} onClose={() => setOpen(null)} />
    </div>
  );
}

function People({ board, loading, failed, onRetry, measure, projectId, index, onOpen }: Readonly<Props & { index: number; onOpen: (id: string) => void }>) {
  if (loading) return <div className="grid gap-2" aria-busy="true" aria-label="Loading the workload"><Skeleton className="h-16" /><Skeleton className="h-16" /><Skeleton className="h-16" /></div>;
  if (failed) return <EmptyState title="The workload could not be loaded" action={<Button variant="outline" onClick={onRetry}>Retry</Button>} />;
  if (!board || board.rows.length === 0) return <EmptyState title="Nobody to show" description={projectId === "__all__" ? "Active people appear here automatically." : "No one is assigned to this project yet."} />;
  return (
    <>
      <ul className="tm-rows" aria-label="People">
        {board.rows.map((row) => {
          const cell = row.cells[index];
          if (!cell) return null;
          return (
            <li key={row.person.id}>
              <button type="button" className="tm-load focus-ring" aria-label={`${row.person.name}, ${figureOf(cell, measure)}, ${allocationText(cell)}`} onClick={() => onOpen(row.person.id)}>
                <span className="tm-load-head">
                  <PersonAvatar name={row.person.name} avatarUrl={row.person.avatarUrl} className="h-8 w-8" />
                  <span className="phone-item-title">{row.person.name}</span>
                  <span className="tm-load-figure" data-over={cell.isOverAllocated ? "" : undefined}>{figureOf(cell, measure)}</span>
                </span>
                <Bar cell={cell} />
              </button>
            </li>
          );
        })}
      </ul>
      <p className="tm-key">
        <span>Planned</span>
        <span>Over</span>
        <span>Capacity</span>
      </p>
    </>
  );
}

function Summary({ board }: Readonly<{ board: WorkloadBoard | undefined }>) {
  if (!board) return null;
  const s = board.summary;
  const left = workloadLeftOut(s.notEmployees);
  return (
    <PhoneSection title="All weeks shown">
      <Figures
        of={[
          { value: s.people, label: "people" },
          { value: s.overAllocated, label: "over capacity" },
          { value: `${s.totalBookedHours.toFixed(0)}h`, label: `booked of ${s.totalCapacityHours.toFixed(0)}h` },
          { value: `${s.totalLoggedHours.toFixed(0)}h`, label: "logged" }
        ]}
      />
      {left && <p className="mt-2 text-sm text-muted-foreground">{left}</p>}
    </PhoneSection>
  );
}

function Pick({ id, label, value, onChange, options }: Readonly<{ id: string; label: string; value: string; onChange: (v: string) => void; options: [string, string][] }>) {
  return (
    <div className="grid min-w-0 gap-1">
      <Label htmlFor={id}>{label}</Label>
      <Select value={value} onValueChange={onChange}>
        <SelectTrigger id={id} className="min-h-[44px]"><SelectValue /></SelectTrigger>
        <SelectContent>
          {options.map(([v, text]) => <SelectItem key={v} value={v}>{text}</SelectItem>)}
        </SelectContent>
      </Select>
    </div>
  );
}

function Choices(p: Readonly<Props>) {
  const [open, setOpen] = useState(false);
  const projects: [string, string][] = [["__all__", "Everyone"], ...p.projects.map((x): [string, string] => [x.id, `${x.code} — ${x.name}`])];
  const shown = p.projects.find((x) => x.id === p.projectId)?.code ?? "Everyone";
  return (
    <>
      <Button variant="outline" className="min-h-[44px] justify-self-start" aria-haspopup="dialog" onClick={() => setOpen(true)}>
        <SlidersHorizontal aria-hidden="true" />
        {`${shown}, ${p.weeks} weeks`}
      </Button>
      <Sheet open={open} onOpenChange={setOpen}>
        <SheetContent side="bottom" className="tm-sheet" aria-describedby={undefined}>
          <SheetHeader>
            <SheetTitle>What to show</SheetTitle>
          </SheetHeader>
          <div className="grid gap-3">
      <Pick id="tm-wl-project" label="Project" value={p.projectId} onChange={p.onProject} options={projects} />
      <Pick id="tm-wl-weeks" label="Ahead" value={String(p.weeks)} onChange={(v) => p.onWeeks(Number(v))} options={[["4", "4 weeks"], ["8", "8 weeks"], ["12", "12 weeks"], ["26", "26 weeks"]]} />
      <Pick id="tm-wl-group" label="Grid grouped" value={p.groupBy} onChange={(v) => p.onGroupBy(v as "person" | "project")} options={[["person", "By person"], ["project", "By project"]]} />
      <Pick id="tm-wl-measure" label="Measure" value={p.measure} onChange={(v) => p.onMeasure(v as WorkloadMeasure)} options={[["hours", "Hours booked"], ["tickets", "Tickets"], ["points", "Story points"]]} />
            <Button className="min-h-[48px]" onClick={() => setOpen(false)}>Show the workload</Button>
          </div>
        </SheetContent>
      </Sheet>
    </>
  );
}

/** Desktop lists every booking; a person's own stand in their sheet, so these are the ones no row of the board leads to. */
export function bookingsWithoutRow(bookings: readonly ResourceBookingRow[], board: WorkloadBoard | undefined): ResourceBookingRow[] {
  const there = new Set(board?.rows.map((r) => r.person.id));
  return bookings.filter((b) => !there.has(b.userId));
}

function OtherBookings({ bookings, board, loading, removing, onEdit, onRemove }: Readonly<Props>) {
  const others = loading ? [] : bookingsWithoutRow(bookings, board);
  if (others.length === 0) return null;
  return (
    <PhoneSection title={board ? "Bookings of people not listed above" : "Bookings"}>
      <BookingLines of={others} named removing={removing} onEdit={onEdit} onRemove={onRemove} />
    </PhoneSection>
  );
}

function BookingLines({ of, named = false, removing, onEdit, onRemove }: Readonly<{ of: ResourceBookingRow[]; named?: boolean; removing: boolean; onEdit: (b: ResourceBookingRow) => void; onRemove: (id: string) => void }>) {
  return (
    <ul className="tm-lines">
      {of.map((b) => (
        <li key={b.id} className="grid gap-2">
          {named && <b>{b.user.name}</b>}
          <span>{`${b.isTimeOff ? "Time off" : (b.project?.code ?? "unassigned")}, ${b.startDate} to ${b.endDate}, ${b.hoursPerDay}h a day`}{b.note ? ` · ${b.note}` : ""}</span>
          <span className="tm-acts">
            <Button variant="outline" aria-label={`Edit the booking of ${b.user.name} from ${b.startDate}`} onClick={() => onEdit(b)}>
              <Pencil aria-hidden="true" />
              Edit
            </Button>
            <Button variant="outline" disabled={removing} aria-label={`Remove the booking of ${b.user.name} from ${b.startDate}`} onClick={() => onRemove(b.id)}>
              <Trash2 aria-hidden="true" />
              Remove
            </Button>
          </span>
        </li>
      ))}
    </ul>
  );
}

function PersonLoad({ row, onClose, board, bookings, measure, onBook, onEdit, onRemove, removing }: Readonly<Props & { row: WorkloadRowData | null; onClose: () => void }>) {
  const own = bookings.filter((b) => b.userId === row?.person.id);
  const then = (act: () => void) => () => {
    onClose();
    act();
  };
  return (
    <Sheet open={Boolean(row)} onOpenChange={(o) => !o && onClose()}>
      <SheetContent side="bottom" className="tm-sheet">
        {row && (
          <>
            <SheetHeader>
              <SheetTitle className="pr-10">{row.person.name}</SheetTitle>
              <SheetDescription>{`${row.totals.allocationPct ?? "-"}% of capacity, ${hours(row.totals.bookedHours)} booked, ${hours(row.totals.loggedHours)} logged`}</SheetDescription>
            </SheetHeader>
            <ul aria-label="Weeks">
              {row.cells.map((cell, i) => (
                <li key={cell.bucketStart} className="py-1.5">
                  <span className="tm-load-head text-sm">
                    <span>{formatDayMonth(board?.buckets[i]?.start)}</span>
                    <span className="tm-load-figure" data-over={cell.isOverAllocated ? "" : undefined}>{figureOf(cell, measure)}</span>
                  </span>
                  <Bar cell={cell} />
                  <span className="text-xs text-muted-foreground">{[`Logged ${hours(cell.loggedHours)}`, `${cell.ticketCount} open tickets`, cell.timeOffHours > 0 ? `${hours(cell.timeOffHours)} time off` : ""].filter(Boolean).join(" · ")}</span>
                </li>
              ))}
            </ul>
            <PhoneSection title="Bookings">
              {own.length === 0 && <p className="text-sm text-muted-foreground">No bookings yet.</p>}
              <BookingLines of={own} removing={removing} onEdit={(b) => then(() => onEdit(b))()} onRemove={onRemove} />
            </PhoneSection>
            <div className="tm-acts">
              <Button onClick={then(() => onBook(row.person.id))}>
                <Plus aria-hidden="true" />
                Book time
              </Button>
            </div>
          </>
        )}
      </SheetContent>
    </Sheet>
  );
}
