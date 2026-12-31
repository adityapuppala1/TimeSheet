/** The changes of the phone design: figures, what is mine, the list, and "New change" at the bottom. */
import { CalendarDays, ChartColumn, ClipboardList, ListFilter, Plus } from "lucide-react";
import { useState, type ReactNode } from "react";
import { humanizeChange, RISK_NOT_ASSESSED, riskAssessed } from "../../../lib/change-visuals";
import type { ChangeMetrics, ChangeRow } from "../../../services/api";
import { Button } from "../../ui/button";
import { EmptyState } from "../../ui/empty-state";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "../../ui/sheet";
import { Skeleton } from "../../ui/skeleton";
import { Chips, Figures, PhoneFoot, PhoneHead, Pill } from "../kit";
import { riskTone, stateTone, windowText } from "./model";
import "./change.css";

interface Props {
  rows: ChangeRow[];
  loading: boolean;
  failed: boolean;
  onRetry: () => void;
  metrics: ChangeMetrics | undefined;
  mine: boolean;
  onMine: (mine: boolean) => void;
  filtersAtRest: boolean;
  onClear: () => void;
  /** The three lists to narrow by. */
  filters: ReactNode;
  /** Charts and the download. */
  numbers: ReactNode;
  onOpen: (id: string) => void;
  onCalendar: () => void;
  onNew?: () => void;
}

function figures(m: ChangeMetrics) {
  return [
    { value: m.inFlight, label: "In flight" },
    { value: m.awaitingMyDecision, label: "Waiting on you" },
    { value: m.byState.AWAITING_APPROVAL ?? 0, label: "Awaiting approval" },
    { value: m.byRisk.HIGH ?? 0, label: "High risk" },
    { value: m.byState.CLOSED ?? 0, label: "Closed" }
  ];
}

function List({ props }: Readonly<{ props: Props }>) {
  const { rows } = props;
  if (props.loading) return <Skeleton className="mt-3 h-64 w-full" />;
  if (props.failed) return <EmptyState compact icon={ClipboardList} title="The changes could not be loaded" action={<Button variant="outline" className="h-[44px]" onClick={props.onRetry}>Retry</Button>} />;
  if (rows.length === 0) {
    return (
      <EmptyState
        className="mt-3"
        compact
        icon={ClipboardList}
        title={props.filtersAtRest ? "No changes yet" : "No changes match these filters"}
        description={props.filtersAtRest ? "Raise the first change with the button below." : "Widen a filter, or clear them all."}
        action={props.filtersAtRest ? undefined : <Button variant="outline" className="h-[44px]" onClick={props.onClear}>Clear filters</Button>}
      />
    );
  }
  return (
    <ul className="phone-list mt-3">
      {rows.map((row) => (
        <li key={row.id}>
          <button type="button" className="change-row focus-ring" onClick={() => props.onOpen(row.id)}>
            <span className="phone-item-title">{row.ticket.title}</span>
            <span className="phone-item-text">
              {row.changeKey} · {row.ticket.project.name} · {row.ticket.assignee?.name ?? "Unassigned"}
            </span>
            <span className="phone-item-text">{windowText(row.plannedStart, row.plannedEnd)}</span>
            <span className="change-pills">
              <Pill tone={stateTone(row.state)}>{humanizeChange(row.state)}</Pill>
              {riskAssessed(row) ? <Pill tone={riskTone(row.riskLevel)}>{humanizeChange(row.riskLevel)} risk</Pill> : <Pill>{RISK_NOT_ASSESSED}</Pill>}
              <Pill>{humanizeChange(row.changeKind)}</Pill>
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}

export function PhoneChanges(props: Readonly<Props>) {
  const [sheet, setSheet] = useState<"filters" | "numbers" | null>(null);
  return (
    <div className="change-phone">
      <PhoneHead title="Changes" text="Approve and review before they ship" />
      {props.metrics && <Figures of={figures(props.metrics)} />}
      <div className="change-tools">
        <Button variant="outline" onClick={props.onCalendar}>
          <CalendarDays aria-hidden="true" className="size-4" /> Calendar
        </Button>
        <Button variant="outline" onClick={() => setSheet("filters")}>
          <ListFilter aria-hidden="true" className="size-4" /> Filter
        </Button>
        <Button variant="outline" onClick={() => setSheet("numbers")}>
          <ChartColumn aria-hidden="true" className="size-4" /> Numbers
        </Button>
      </div>
      <Chips label="Whose" value={props.mine ? "mine" : "all"} onChange={(v) => props.onMine(v === "mine")} options={[{ value: "all", label: "All" }, { value: "mine", label: "Mine" }]} />
      <List props={props} />
      {props.onNew && (
        <PhoneFoot>
          <Button onClick={props.onNew}>
            <Plus aria-hidden="true" className="size-5" /> New change
          </Button>
        </PhoneFoot>
      )}
      <Sheet open={sheet !== null} onOpenChange={(open) => !open && setSheet(null)}>
        <SheetContent className="change-sheet overflow-y-auto">
          <SheetHeader>
            <SheetTitle>{sheet === "filters" ? "Filter" : "Numbers and download"}</SheetTitle>
          </SheetHeader>
          <div className="mt-3 grid min-w-0 gap-3">{sheet === "filters" ? props.filters : props.numbers}</div>
          {sheet === "filters" && <Button className="mt-4 h-[50px] w-full" onClick={() => setSheet(null)}>Show {props.rows.length} changes</Button>}
        </SheetContent>
      </Sheet>
    </div>
  );
}
