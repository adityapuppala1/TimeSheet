/** The change calendar on a phone: the same fortnight as a list of days, with what is booked on each, in the reader's time zone. */
import { ArrowLeft, ChevronLeft, ChevronRight, Plus } from "lucide-react";
import { humanizeChange } from "../../../lib/change-visuals";
import type { changeApi } from "../../../services/api";
import { Button } from "../../ui/button";
import { EmptyState } from "../../ui/empty-state";
import { Skeleton } from "../../ui/skeleton";
import { PhoneFoot, PhoneHead, PhoneItem, Pill } from "../kit";
import { onDay, timeSpan, zoneName } from "./calendar";
import { riskTone } from "./model";
import "./change.css";

type Calendar = Awaited<ReturnType<typeof changeApi.calendar>>;

interface Props {
  days: Date[];
  changes: Calendar["changes"];
  blackouts: Calendar["blackouts"];
  loading: boolean;
  failed: boolean;
  onRetry: () => void;
  atToday: boolean;
  onStep: (step: -1 | 0 | 1) => void;
  onOpen: (id: string) => void;
  onBack: () => void;
  onRaise?: (day: Date | null) => void;
}

const label = (d: Date) => d.toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" });

function Day({ day, props }: Readonly<{ day: Date; props: Props }>) {
  const booked = props.changes.filter((c) => c.plannedStart && c.plannedEnd && onDay(c.plannedStart, c.plannedEnd, day));
  const frozen = props.blackouts.filter((b) => onDay(b.startsAt, b.endsAt, day));
  return (
    <section className="change-day">
      <div className="change-day-head">
        <h2>{label(day)}</h2>
        {props.onRaise && (
          <Button variant="ghost" size="icon" className="size-[44px]" aria-label={`Raise a change scheduled for ${label(day)}`} onClick={() => props.onRaise?.(day)}>
            <Plus aria-hidden="true" className="size-5" />
          </Button>
        )}
      </div>
      {(booked.length > 0 || frozen.length > 0) && (
        <ul className="phone-list">
          {frozen.map((b) => <PhoneItem key={b.id} title={`Freeze: ${b.name}`} text={`${timeSpan(b.startsAt, b.endsAt)} · ${b.environment ?? "all environments"}`} end={<Pill tone="bad">Freeze</Pill>} />)}
          {booked.map((c) => (
            <PhoneItem
              key={c.id}
              title={c.ticket.title}
              text={`${timeSpan(c.plannedStart!, c.plannedEnd!)} · ${c.changeKey} · ${humanizeChange(c.state)} · ${c.environment}`}
              end={<Pill tone={riskTone(c.riskLevel)}>{humanizeChange(c.riskLevel)}</Pill>}
              onClick={() => props.onOpen(c.id)}
            />
          ))}
        </ul>
      )}
    </section>
  );
}

export function PhoneChangeCalendar(props: Readonly<Props>) {
  return (
    <div className="change-phone">
      <PhoneHead
        title="Change calendar"
        text={`Approved and scheduled work. Times are in your time zone, ${zoneName()}.`}
        end={
          <Button variant="outline" size="icon" className="size-[44px]" aria-label="Back to changes" onClick={props.onBack}>
            <ArrowLeft aria-hidden="true" className="size-5" />
          </Button>
        }
      />
      <div className="change-tools">
        <Button variant="outline" aria-label="Previous fortnight" onClick={() => props.onStep(-1)}>
          <ChevronLeft aria-hidden="true" className="size-5" />
        </Button>
        <Button variant="outline" disabled={props.atToday} onClick={() => props.onStep(0)}>Today</Button>
        <Button variant="outline" aria-label="Next fortnight" onClick={() => props.onStep(1)}>
          <ChevronRight aria-hidden="true" className="size-5" />
        </Button>
      </div>
      <p className="change-words mt-3" aria-live="polite">{label(props.days[0]!)} to {label(props.days.at(-1)!)}</p>
      {props.loading && <Skeleton className="mt-3 h-64 w-full" />}
      {props.failed && <EmptyState compact title="The calendar could not be loaded" action={<Button variant="outline" className="h-[44px]" onClick={props.onRetry}>Retry</Button>} />}
      {!props.loading && !props.failed && (
        <>
          {props.changes.length === 0 && <EmptyState compact title="Nothing is scheduled in this window" description="Changes appear here once they have a planned start." />}
          {props.days.map((day) => <Day key={day.toISOString()} day={day} props={props} />)}
        </>
      )}
      {props.onRaise && (
        <PhoneFoot>
          <Button onClick={() => props.onRaise?.(null)}>
            <Plus aria-hidden="true" className="size-5" /> New change
          </Button>
        </PhoneFoot>
      )}
    </div>
  );
}
