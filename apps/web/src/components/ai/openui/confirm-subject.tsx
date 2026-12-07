/**
 * What an OpenUI confirm dialog shows about the record a write will hit.
 *
 * WHY: the card that offered the button was written by the model, so its text can describe one
 * record while its target names another (prompt injection). The dialog therefore loads the target
 * from the server, through the same endpoints the app's own pages use (and their scope checks),
 * and shows THOSE facts. Confirm stays disabled until they load, and a 403/404/any error closes
 * the door with a plain message instead of falling back to the card's text.
 */
import type { OpenUiPlan } from "../../../lib/openui-actions";
import type { TimesheetEntryDetail } from "../../../services/api";
import type { LeaveRequestRow } from "../../../services/leave-api";

export type OpenUiSubject = Extract<OpenUiPlan, { kind: "mutate" }>["subject"];

export interface SubjectFact {
  label: string;
  value: string;
}

export type SubjectState =
  | { status: "loading" }
  | { status: "ready"; facts: SubjectFact[] }
  | { status: "error"; message: string };

export interface SubjectLoaders {
  timesheet: (id: string) => Promise<TimesheetEntryDetail>;
  leave: (id: string) => Promise<LeaveRequestRow>;
}

const hours = (v: string | number): string => {
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? `${n}h` : String(v);
};
const day = (iso: string): string => (typeof iso === "string" ? iso.slice(0, 10) : "");

export function timesheetFacts(e: TimesheetEntryDetail): SubjectFact[] {
  return [
    { label: "Person", value: e.user?.name ?? e.user?.email ?? "Unknown" },
    { label: "Date", value: day(e.workDate) },
    { label: "Hours", value: hours(e.totalHours) },
    ...(e.project?.name ? [{ label: "Project", value: e.project.name }] : []),
    { label: "Status", value: e.status }
  ];
}

export function leaveFacts(r: LeaveRequestRow): SubjectFact[] {
  const dates = day(r.startDate) === day(r.endDate) ? day(r.startDate) : `${day(r.startDate)} to ${day(r.endDate)}`;
  return [
    { label: "Person", value: r.user?.name ?? r.user?.email ?? "Unknown" },
    { label: "Type", value: r.leaveType?.name ?? "Unknown" },
    { label: "Dates", value: dates },
    { label: "Days", value: String(r.days) },
    { label: "Status", value: r.status }
  ];
}

/** Turns any failure into a fail-closed message. Never echoes model text. */
export function subjectErrorMessage(err: unknown): string {
  const status = (err as { response?: { status?: unknown } })?.response?.status;
  if (status === 403 || status === 404) return "This record was not found, or you cannot act on it. Nothing was changed.";
  return "Could not load this record, so it cannot be confirmed here. Open it from its own page instead.";
}

export async function loadSubject(subject: OpenUiSubject, loaders: SubjectLoaders): Promise<SubjectState> {
  try {
    if (subject.kind === "timesheet") {
      const e = await loaders.timesheet(subject.id);
      if (!e || e.id?.toLowerCase() !== subject.id) throw new Error("mismatch");
      return { status: "ready", facts: timesheetFacts(e) };
    }
    const r = await loaders.leave(subject.id);
    if (!r || r.id?.toLowerCase() !== subject.id) throw new Error("mismatch");
    return { status: "ready", facts: leaveFacts(r) };
  } catch (err) {
    return { status: "error", message: subjectErrorMessage(err) };
  }
}

/** Confirm is enabled only once the server's facts are on screen. */
export const canConfirm = (state: SubjectState | null, busy: boolean): boolean => !busy && state?.status === "ready";

export function SubjectFacts({ state }: { state: SubjectState }) {
  if (state.status === "loading") {
    return <p className="text-sm text-muted-foreground" data-testid="openui-confirm-loading">Loading the record from the server...</p>;
  }
  if (state.status === "error") {
    return (
      <p role="alert" className="text-sm text-destructive" data-testid="openui-confirm-error">
        {state.message}
      </p>
    );
  }
  return (
    <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 rounded-md border p-3 text-sm" data-testid="openui-confirm-facts">
      {state.facts.map((f) => (
        <div key={f.label} className="contents">
          <dt className="text-muted-foreground">{f.label}</dt>
          <dd className="font-medium">{f.value}</dd>
        </div>
      ))}
    </dl>
  );
}
