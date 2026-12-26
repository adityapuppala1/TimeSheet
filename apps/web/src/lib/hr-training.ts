/** Small words of the training pages. */
import type { HrTrainingRecordView, HrTrainingSessionView, HrTrainingState } from "@timesheet/shared";
import { longDay } from "./hr-requisitions";
import { longDateTime } from "./local-moment";

export const TRAINING_TONES = { TO_DO: "info", OVERDUE: "destructive", CHECK: "warning", DONE: "success", EXPIRING: "warning", EXPIRED: "destructive", CANCELLED: "muted" } as const satisfies Record<HrTrainingState, string>;
/** Today in the reader's own time zone, for a date field. */
export function localToday(): string {
  const now = new Date();
  return new Date(now.getTime() - now.getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
}
/** One line under a course: what matters now. */
export function trainingLine(r: Pick<HrTrainingRecordView, "completedOn" | "expiresOn" | "dueOn">): string {
  if (r.completedOn && r.expiresOn) return `Done on ${longDay(r.completedOn)}, valid until ${longDay(r.expiresOn)}`;
  if (r.completedOn) return `Done on ${longDay(r.completedOn)}`;
  return r.dueOn ? `Due ${longDay(r.dueOn)}` : "No due date";
}
export const seatsLeft = (s: HrTrainingSessionView) => (s.seats === null ? null : Math.max(0, s.seats - s.taken));
function seatsText(s: HrTrainingSessionView): string | null {
  const left = seatsLeft(s);
  if (left === null) return null;
  return left === 0 ? "full" : `${left} of ${s.seats} seats free`;
}
export const sessionText = (s: HrTrainingSessionView) => [longDateTime(s.startsAt), s.place, seatsText(s)].filter(Boolean).join(" · ");
