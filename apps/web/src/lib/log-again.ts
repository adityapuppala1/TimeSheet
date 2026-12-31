/** A returned timesheet entry is a record and stays one. "Log again" opens a new entry with everything it said filled in. */
import type { TimesheetEntryDetail } from "../services/api";

export function againValues(entry: TimesheetEntryDetail) {
  return {
    projectId: entry.projectId,
    moduleId: entry.moduleId,
    submoduleId: entry.submoduleId ?? "",
    ticketId: entry.ticketId ?? entry.ticket?.id ?? "",
    activityType: entry.activityType,
    taskDescription: entry.taskDescription,
    notes: entry.notes ?? "",
    workDate: String(entry.workDate).slice(0, 10),
    startTime: entry.startTime,
    endTime: entry.endTime
  };
}

/** What the History sheet and the phone timesheet hand over to the timesheet page. */
export const againEntry = (state: unknown): TimesheetEntryDetail | undefined => (state as { again?: TimesheetEntryDetail } | null)?.again;
