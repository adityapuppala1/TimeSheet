/** The timeline of the phone design: a dated list with bars that fit the width, and the wide chart one tap away in its own box. */
import { CalendarRange, Plus } from "lucide-react";
import { useState, type ReactNode } from "react";
import { scheduledItemIds } from "../../PlanTimeline";
import type { PlanItemRow, PlanTimeline as TimelineData } from "../../../services/api";
import { Button } from "../../ui/button";
import { EmptyState } from "../../ui/empty-state";
import { Skeleton } from "../../ui/skeleton";
import { Chips, PhoneFoot, PhoneHead, PhoneSection, Pill } from "../kit";
import { barAt, byProject } from "./timeline-list";
import "./plan.css";

const shortDay = (iso: string) => new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short", timeZone: "UTC" });
const datesOf = (i: PlanItemRow) => (i.resolvedStart === i.resolvedEnd ? shortDay(i.resolvedStart) : `${shortDay(i.resolvedStart)} – ${shortDay(i.resolvedEnd)}`);

function Row({ item, span, onOpen }: Readonly<{ item: PlanItemRow; span: { start: string; end: string }; onOpen: (id: string) => void }>) {
  const bar = barAt(item, span.start, span.end);
  const guessed = !item.startDate && !item.endDate;
  return (
    <li>
      <button type="button" className="plan-item focus-ring" onClick={() => onOpen(item.id)}>
        <span className="phone-item-title">{item.title}</span>
        <span className="phone-item-text">
          {item.key} · {datesOf(item)}
          {guessed ? " (not scheduled)" : ""} · {item.effectiveProgressPct}% done
          {item.assignee ? ` · ${item.assignee.name}` : ""}
        </span>
        <span className="plan-bar" data-kind={item.isCritical ? "critical" : undefined} data-guess={guessed ? "" : undefined} aria-hidden="true">
          <b style={{ left: `${bar.left}%`, width: `${bar.width}%` }} />
        </span>
        {(item.isCritical || item.violations.length > 0 || (item.slipDays ?? 0) > 0) && (
          <span className="plan-pills">
            {item.isCritical && <Pill tone="bad">Critical path</Pill>}
            {item.violations.length > 0 && <Pill tone="warn">Conflict</Pill>}
            {(item.slipDays ?? 0) > 0 && <Pill tone="warn">{item.slipDays} days late</Pill>}
          </span>
        )}
      </button>
    </li>
  );
}

interface Props {
  data: TimelineData | undefined;
  loading: boolean;
  failed: boolean;
  onRetry: () => void;
  text: string;
  /** Project, closed items, breaking work down, fixing conflicts. */
  tools: ReactNode;
  /** The wide chart with its own controls. */
  chart: ReactNode;
  showUnscheduled: boolean;
  onToggleUnscheduled: () => void;
  onOpen: (id: string) => void;
  onAdd?: () => void;
}

function List({ data, showUnscheduled, onToggleUnscheduled, onOpen }: Readonly<Pick<Props, "showUnscheduled" | "onToggleUnscheduled" | "onOpen"> & { data: TimelineData }>) {
  const scheduled = scheduledItemIds(data.items);
  const hidden = data.items.length - scheduled.size;
  const shown = showUnscheduled ? data.items : data.items.filter((i) => scheduled.has(i.id));
  const span = { start: data.start ?? shown[0]?.resolvedStart ?? "", end: data.end ?? shown[0]?.resolvedEnd ?? "" };
  return (
    <>
      {shown.length === 0 && <EmptyState compact icon={CalendarRange} title="Nothing is scheduled yet" description="Open a work item, go to its Plan tab, and give it start and end dates." />}
      {byProject(shown).map((g) => (
        <PhoneSection key={g.id} title={g.name}>
          <ul className="phone-list">
            {g.items.map((item) => <Row key={item.id} item={item} span={span} onOpen={onOpen} />)}
          </ul>
        </PhoneSection>
      ))}
      {hidden > 0 && (
        <Button variant="outline" className="mt-3 h-[44px] w-full" aria-expanded={showUnscheduled} onClick={onToggleUnscheduled}>
          {showUnscheduled ? "Hide" : "Show"} {hidden} unscheduled
        </Button>
      )}
    </>
  );
}

export function PhoneTimeline(props: Readonly<Props>) {
  const [view, setView] = useState<"list" | "chart">("list");
  const { data } = props;
  const range = data?.start && data.end ? `${shortDay(data.start)} – ${shortDay(data.end)} · ` : "";
  return (
    <div className="plan-phone">
      <PhoneHead title="Timeline" text={props.text} />
      <div className="plan-tools">{props.tools}</div>
      <Chips label="View" value={view} onChange={setView} options={[{ value: "list", label: "List" }, { value: "chart", label: "Wide chart" }]} />
      {data && <p className="plan-goal">{range}{data.items.length} work items · {data.criticalPath.length} on the critical path</p>}
      {props.loading && <Skeleton className="mt-3 h-64 w-full" />}
      {props.failed && (
        <EmptyState compact icon={CalendarRange} title="The timeline could not be loaded" action={<Button variant="outline" className="h-[44px]" onClick={props.onRetry}>Retry</Button>} />
      )}
      {data && view === "list" && <List data={data} showUnscheduled={props.showUnscheduled} onToggleUnscheduled={props.onToggleUnscheduled} onOpen={props.onOpen} />}
      {data && view === "chart" && <div className="plan-wide" data-no-pull>{props.chart}</div>}
      {props.onAdd && (
        <PhoneFoot>
          <Button onClick={props.onAdd}>
            <Plus aria-hidden="true" className="size-5" /> Add work item
          </Button>
        </PhoneFoot>
      )}
    </div>
  );
}
