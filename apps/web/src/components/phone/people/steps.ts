import type { HrChecklistTaskView } from "@timesheet/shared";
import { dueLabel, ownerLabel, taskStatusLabel } from "../../../lib/hr-checklists";

const closed = (t: HrChecklistTaskView) => t.status === "DONE" || t.status === "SKIPPED";

/** What is still to do, the soonest first; what is finished after it. */
export function openFirst(tasks: readonly HrChecklistTaskView[]): HrChecklistTaskView[] {
  const open = tasks.filter((t) => !closed(t)).sort((a, b) => (a.dueDate ?? "9999").localeCompare(b.dueDate ?? "9999"));
  return [...open, ...tasks.filter(closed)];
}

/** "To do" goes without saying; any other state is said first. A closed step has no due day to name. */
export function openLine(t: HrChecklistTaskView): string {
  const owner = ownerLabel(t);
  const who = t.dueState === "done" ? owner : `${owner}. ${dueLabel(t).text}`;
  return t.status === "TODO" ? who : `${taskStatusLabel(t.status)}. ${who}`;
}

export function stepState(t: HrChecklistTaskView, index: number): "done" | "late" | "now" | "next" {
  if (closed(t)) return "done";
  if (dueLabel(t).tone === "danger") return "late";
  return index === 0 ? "now" : "next";
}
