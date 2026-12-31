/**
 * WHAT: the Tickets page on a phone: search, quick chips, the other filters and saved views in a sheet, rows, and the views of the desktop.
 * The data, the filters and what a view shows come from pages/Tickets.tsx.
 */
import type { UseQueryResult } from "@tanstack/react-query";
import { Mail, Plus, Search, SlidersHorizontal } from "lucide-react";
import { useState, type ReactNode } from "react";
import { buildTicketCardItems, formatDate, TICKET_GROUPINGS } from "../../../pages/Tickets";
import type { TicketRow } from "../../../services/api";
import { windowCardItems } from "../../../lib/card-window";
import type { TicketFilters } from "../../SavedViewsBar";
import { StatusPill } from "../../StatusPill";
import { ViewsBar, type ViewTab } from "../../ViewsBar";
import { QueryError } from "../../QueryState";
import { Button } from "../../ui/button";
import { Input } from "../../ui/input";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "../../ui/sheet";
import { Skeleton } from "../../ui/skeleton";
import { Chips, PhoneHead, Pill } from "../kit";
import { Face } from "../ticket/Face";
import { dueWord, PRIORITY_TONE, PRIORITY_WORD, typeWord } from "../ticket/words";
import { PhoneBoard } from "./PhoneBoard";
import { activeFilters, matching, quickChip, quickFilters, type Quick } from "./list";
import "./work.css";

type Mode = "list" | "board" | "timeline" | "calendar";

interface Props {
  tickets: UseQueryResult<TicketRow[]>;
  userId: string | undefined;
  views: ReadonlyArray<ViewTab<Mode>>;
  viewMode: Mode;
  onViewMode: (mode: Mode) => void;
  filters: TicketFilters;
  setFilters: (change: (f: TicketFilters) => TicketFilters) => void;
  onClear: () => void;
  filterFields: ReactNode;
  savedViews: ReactNode;
  metrics: ReactNode;
  planning: ReactNode;
  grouping: (typeof TICKET_GROUPINGS)[number] | undefined;
  groupLabel: (key: string) => ReactNode;
  emptyCopy: { title: string; description?: ReactNode };
  onOpen: (id: string) => void;
  onNew: () => void;
  onAddToGroup: (value: unknown) => void;
}

const PAGE = 25;

function Labels({ row }: Readonly<{ row: TicketRow }>) {
  if (!row.labels.length) return null;
  return (
    <span className="pw-meta pw-labels">
      {row.labels.map((tl) => (
        <span key={tl.id}>
          <span aria-hidden="true" className="pw-dot" style={{ backgroundColor: tl.label.color ?? "#94A3B8" }} />
          {tl.label.name}
        </span>
      ))}
    </span>
  );
}

function Row({ row, onOpen }: Readonly<{ row: TicketRow; onOpen: (id: string) => void }>) {
  const due = dueWord(row);
  return (
    <li className="pw-row pw-row-link" data-ticket-card>
      <div className="flex items-center justify-between gap-2">
        <span className="pw-key">{row.key}</span>
        <Pill tone={PRIORITY_TONE[row.priority]}>{PRIORITY_WORD[row.priority]}</Pill>
      </div>
      <button type="button" className="pw-open focus-ring" onClick={() => onOpen(row.id)}>{row.title}</button>
      <span className="pw-meta">
        {row.source === "EMAIL" && <Mail role="img" aria-label="From email" className="mr-1 inline size-3.5 align-[-2px]" />}
        {typeWord(row.type)} · {row.project.name}
        {row.needsReview ? " · Needs review" : ""}
      </span>
      <Labels row={row} />
      <div className="flex flex-wrap items-center justify-between gap-2">
        <StatusPill ticketId={row.id} status={row.status} onOpenTicket={onOpen} />
        <span className="flex min-w-0 items-center gap-2">
          {due && <Pill tone={due.tone}>{due.text}</Pill>}
          {!due && row.dueAt && <span className="pw-meta">Due {formatDate(row.dueAt)}</span>}
          {row.assignee ? <Face name={row.assignee.name} url={row.assignee.avatarUrl} /> : <span className="pw-meta">Unassigned</span>}
        </span>
      </div>
    </li>
  );
}

interface Narrowing {
  /** The search box or "Overdue" is what hid the rows. */
  on: boolean;
  clear: () => void;
}

function Nothing({ props, own }: Readonly<{ props: Props; own: Narrowing }>) {
  const copy = own.on ? { title: "No tickets match", description: "Try other words, or clear the search and filters." } : props.emptyCopy;
  return (
    <div className="phone-card grid gap-2 text-center">
      <p className="font-semibold">{copy.title}</p>
      <p className="text-muted-foreground">{copy.description}</p>
      {(own.on || activeFilters(props.filters) > 0) && <Button variant="outline" className="h-11" onClick={own.clear}>Clear filters</Button>}
    </div>
  );
}

function List({ rows, props, own }: Readonly<{ rows: TicketRow[]; props: Props; own: Narrowing }>) {
  const { grouping } = props;
  const [shown, setShown] = useState(PAGE);
  const window = windowCardItems(buildTicketCardItems(rows, grouping), shown);
  if (rows.length === 0) return <Nothing props={props} own={own} />;
  return (
    <>
      <ul className="phone-list" aria-label="Tickets">
        {window.shown.map((item) => {
          if (item.kind === "header") return <li key={`h-${item.key}`} className="pw-group">{props.groupLabel(item.key)} <span>{item.count}</span></li>;
          if (item.kind === "footer") {
            return (
              <li key={`f-${item.key}`}>
                <button type="button" className="pw-add focus-ring" onClick={() => props.onAddToGroup(item.value)}><Plus aria-hidden="true" />Add ticket</button>
              </li>
            );
          }
          return <Row key={item.row.id} row={item.row} onOpen={props.onOpen} />;
        })}
      </ul>
      {window.hidden > 0 && (
        <Button variant="outline" className="h-11 w-full" onClick={() => setShown((n) => n + PAGE)}>
          Show {Math.min(window.hidden, PAGE)} more <span className="text-muted-foreground">· {window.hidden} left</span>
        </Button>
      )}
    </>
  );
}

function FilterSheet({ props, count, own }: Readonly<{ props: Props; count: number; own: Narrowing }>) {
  const [open, setOpen] = useState(false);
  const on = activeFilters(props.filters);
  return (
    <>
      <Button variant="outline" className="h-11 shrink-0" aria-haspopup="dialog" aria-label={on ? `Filters and views, ${on} on` : "Filters and views"} onClick={() => setOpen(true)}>
        <SlidersHorizontal aria-hidden="true" />
        {on > 0 && <span className="pw-count">{on}</span>}
      </Button>
      <Sheet open={open} onOpenChange={setOpen}>
        <SheetContent side="bottom" className="pw-filters overflow-y-auto">
          <SheetHeader className="text-left">
            <SheetTitle>Filters and views</SheetTitle>
            <SheetDescription className="sr-only">Narrow the list, or use a saved view.</SheetDescription>
          </SheetHeader>
          <div className="pw-saved">{props.savedViews}</div>
          <div className="pw-fields">{props.filterFields}</div>
          {props.metrics}
          <div className="pw-filter-foot">
            <Button variant="outline" className="h-12" disabled={on === 0 && !own.on} onClick={own.clear}>Clear</Button>
            <Button className="h-12" onClick={() => setOpen(false)}>Show {count} {count === 1 ? "ticket" : "tickets"}</Button>
          </div>
        </SheetContent>
      </Sheet>
    </>
  );
}

export function PhoneTickets(props: Readonly<Props>) {
  const { tickets, filters, viewMode } = props;
  const [search, setSearch] = useState("");
  const [overdue, setOverdue] = useState(false);
  const rows = matching(tickets.data ?? [], search, overdue);
  const listed = viewMode === "list" || viewMode === "board";
  const quick = quickChip(filters, overdue);
  const own: Narrowing = {
    on: overdue || search.trim() !== "",
    clear: () => {
      setSearch("");
      setOverdue(false);
      props.onClear();
    }
  };
  const choose = (value: Quick) => {
    setOverdue(value === "overdue");
    props.setFilters((f) => ({ ...f, ...quickFilters(value) }));
  };
  return (
    <div className="pw-tickets grid gap-3">
      <PhoneHead
        title="Tickets"
        end={
          <Button className="h-11" onClick={props.onNew}>
            <Plus aria-hidden="true" />New
          </Button>
        }
      />
      <ViewsBar views={props.views} active={viewMode} onChange={props.onViewMode} />
      <div className="flex items-center gap-2">
        {listed ? (
          <div className="relative min-w-0 flex-1">
            <Search aria-hidden="true" className="pointer-events-none absolute left-3 top-3.5 size-4 text-muted-foreground" />
            <Input type="search" aria-label="Search these tickets" placeholder="Search" className="h-11 pl-9" value={search} onChange={(e) => setSearch(e.target.value)} />
          </div>
        ) : (
          <span className="flex-1" />
        )}
        <FilterSheet props={props} count={rows.length} own={own} />
      </div>
      {listed && (
        <Chips
          label="Quick filters"
          value={quick}
          onChange={choose}
          options={[
            { value: "all", label: "All" },
            { value: "mine", label: "Mine" },
            { value: "open", label: "Open" },
            { value: "progress", label: "In progress" },
            { value: "overdue", label: "Overdue" }
          ]}
        />
      )}
      {listed && tickets.isLoading && [0, 1, 2].map((i) => <Skeleton key={i} className="h-36 w-full" />)}
      {listed && tickets.isError && !tickets.data && <QueryError what="the tickets" onRetry={() => tickets.refetch()} />}
      <p className="sr-only" aria-live="polite">{listed && tickets.data ? `${rows.length} tickets shown` : ""}</p>
      {viewMode === "list" && tickets.data && <List key={JSON.stringify([filters, search, overdue])} rows={rows} props={props} own={own} />}
      {viewMode === "board" && tickets.data && <PhoneBoard tickets={rows} onOpen={props.onOpen} />}
      {!listed && <div className="pw-planning">{props.planning}</div>}
    </div>
  );
}

