/**
 * One day on a phone, as a sheet that is nearly a page: the day as a bar, what happened from top to bottom, the other facts,
 * and what can be done about it. The facts and the actions are handed in by MyAttendanceView.
 */
import type { ComponentProps, ReactNode } from "react";
import { punchOutLine } from "../../../lib/auto-punch-out";
import { durationText, localMinuteOf } from "../../../lib/attendance-status";
import { ownClock, ownDate } from "../../../lib/own-clock";
import { relativeDay } from "../../../lib/leave-ui";
import { AttendanceStatusBadge } from "../../attendance/AttendanceStatusBadge";
import { AutoClosedBadge } from "../../attendance/AutoClosedBadge";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "../../ui/sheet";
import { DayBar, Steps } from "../kit";
import { longDay, workedMinutes } from "./model";
import type { CellData } from "./MyMonth";
import "./time.css";

interface Props {
  data: CellData | null;
  today: string;
  /** The day of a punch still open. */
  running: string | null;
  onClose: () => void;
  shift: { startMinute: number; endMinute: number; crossesMidnight: boolean } | null;
  facts: { label: string; value: string }[];
  actions: ReactNode;
}

export function DayDetail({ data, today, running, onClose, shift, facts, actions }: Readonly<Props>) {
  return (
    <Sheet open={Boolean(data)} onOpenChange={(open) => !open && onClose()}>
      <SheetContent side="bottom" className="overflow-y-auto">
        {data && <Body data={data} today={today} running={running} shift={shift} facts={facts} actions={actions} />}
      </SheetContent>
    </Sheet>
  );
}

/** From when to when somebody was at work, in minutes of that day; up to now while it is `open`. */
function workSpan({ punchInAt, punchOutAt }: Pick<CellData["day"], "punchInAt" | "punchOutAt">, open: boolean): { from: number; to: number } | null {
  if (!punchInAt || (!punchOutAt && !open)) return null;
  const from = localMinuteOf(ownDate(punchInAt).toISOString());
  const now = ownDate(new Date());
  const to = punchOutAt ? localMinuteOf(ownDate(punchOutAt).toISOString()) : now.getHours() * 60 + now.getMinutes();
  return { from, to: to <= from ? to + 1440 : to };
}

function punchSteps(day: CellData["day"], punchInAt: string, open: boolean): ComponentProps<typeof Steps>["of"] {
  const inAt = { state: "done" as const, title: `${ownClock(punchInAt)}, punched in`, text: [day.siteLabel, day.sourceLabel, day.late && "Late"].filter(Boolean).join(", ") || undefined };
  if (!day.punchOutAt) return [inAt, open ? { state: "next", title: "Not punched out yet" } : { state: "now", title: "No punch-out" }];
  const text = punchOutLine(day.punchOutAt, false, { clock: ownClock, duration: durationText }, punchInAt);
  const title = `${ownClock(day.punchOutAt)}, punched out`;
  return [inAt, day.autoClosed ? { state: "now", title: `${title} (estimated)`, text } : { state: "done", title, text }];
}

function Body({ data, today, running, shift, facts, actions }: Readonly<Omit<Props, "data" | "onClose"> & { data: CellData }>) {
  const { day, meta } = data;
  const worked = workedMinutes(day);
  const relative = day.date === today ? "Today" : relativeDay(day.date, today);
  // Still being worked: today, or last night's shift that runs past midnight.
  const open = day.date === today || day.date === running;
  const span = workSpan(day, open);
  const frame = shift && !shift.crossesMidnight ? { from: shift.startMinute, to: shift.endMinute } : null;
  return (
    <>
      <SheetHeader className="text-left">
        <SheetTitle>{longDay(day.date)}</SheetTitle>
        <SheetDescription>{worked != null ? `${relative}, ${durationText(worked)} at work` : relative}</SheetDescription>
      </SheetHeader>
      <div className="mt-4 grid gap-4">
        <AttendanceStatusBadge statusKey={meta.key} className="justify-self-start" />
        {span && (
          <div className="pt-daybar">
            <DayBar shift={frame} parts={[{ ...span, kind: "work" }]} now={span.to} label={["At work from", ownClock(day.punchInAt), ...(day.punchOutAt ? ["to", ownClock(day.punchOutAt)] : [])].join(" ")} />
          </div>
        )}
        {day.punchInAt ? (
          <Steps of={punchSteps(day, day.punchInAt, open)} />
        ) : (
          <p className="text-sm text-muted-foreground">No punch on this day.</p>
        )}
        {day.punchInAt && day.autoClosed && (
          <div className="grid gap-1 text-sm text-muted-foreground">
            <AutoClosedBadge className="justify-self-start" />
            <p>You did not punch out, so the punch-out was set to your shift end. Ask to change this day if the time is wrong.</p>
          </div>
        )}
        {facts.length > 0 && (
          <dl className="pt-facts">
            {facts.map((f) => (
              <div key={f.label}>
                <dt>{f.label}</dt>
                <dd>{f.value}</dd>
              </div>
            ))}
          </dl>
        )}
        {actions}
      </div>
    </>
  );
}
