/** What the phone's list of tickets adds to the filters of the page: search over what is loaded, and the quick chips. */
import type { TicketRow } from "../../../services/api";
import type { TicketFilters } from "../../SavedViewsBar";
import { isOverdue } from "../ticket/words";

export type Quick = "all" | "mine" | "open" | "progress" | "overdue" | "other";

export function matching<T extends Pick<TicketRow, "key" | "title" | "status" | "dueAt" | "slaBreachAt"> & { project: { name: string }; assignee: { name: string } | null }>(rows: T[], search: string, overdue: boolean): T[] {
  const wanted = search.trim().toLowerCase();
  return rows.filter((r) => (!overdue || isOverdue(r)) && (!wanted || [r.key, r.title, r.project.name, r.assignee?.name ?? ""].some((v) => v.toLowerCase().includes(wanted))));
}

export function quickFilters(quick: Quick): Pick<TicketFilters, "onlyMine" | "status"> {
  const status: Partial<Record<Quick, string>> = { open: "OPEN", progress: "IN_PROGRESS" };
  return { onlyMine: quick === "mine", status: status[quick] ?? "all" };
}

/** The chip that says what is chosen now; "other" presses none of them. */
export function quickChip(filters: Pick<TicketFilters, "onlyMine" | "status">, overdue: boolean): Quick {
  if (overdue) return "overdue";
  if (filters.onlyMine) return filters.status === "all" ? "mine" : "other";
  if (filters.status === "OPEN") return "open";
  if (filters.status === "IN_PROGRESS") return "progress";
  return filters.status === "all" ? "all" : "other";
}

const AXES = ["projectId", "moduleId", "sprintId", "status", "priority", "type", "reporterId"] as const;

/** How many filters are on, for the number on the button. */
export function activeFilters(filters: TicketFilters): number {
  return AXES.filter((a) => filters[a] !== "all").length + (filters.onlyMine ? 1 : 0) + (filters.groupBy === "none" ? 0 : 1);
}
