/** What the phone's sprint page counts from the tickets of a sprint and their dependencies. */
import type { PlanDependencyRow, TicketRow } from "../../../services/api";

const DONE = new Set(["RESOLVED", "CLOSED"]);

export interface Blocked {
  ticket: TicketRow;
  /** Null when the other ticket was not among those read: whether it is finished is not known. */
  by: TicketRow | null;
}

/** Open tickets of the sprint that wait for another one that is open, or not known to be finished. `others` are tickets outside the sprint. */
export function blockedIn(sprintId: string, tickets: readonly TicketRow[], links: readonly PlanDependencyRow[], others: readonly TicketRow[] = []): Blocked[] {
  const known = new Map([...others, ...tickets].map((t) => [t.id, t]));
  const byId = new Map(tickets.map((t) => [t.id, t]));
  const out = new Map<string, Blocked>();
  for (const link of links) {
    if (link.type !== "BLOCKS" && link.type !== "FINISH_TO_START") continue;
    const ticket = byId.get(link.toId);
    if (!ticket || ticket.sprintId !== sprintId || DONE.has(ticket.status)) continue;
    const by = known.get(link.fromId) ?? null;
    if (by && DONE.has(by.status)) continue;
    // A blocker known to be open says more than one that could not be read.
    if (by || !out.has(ticket.id)) out.set(ticket.id, { ticket, by });
  }
  return [...out.values()];
}

export function loadPerPerson(sprintId: string, tickets: readonly TicketRow[]): { name: string; open: number }[] {
  const open = new Map<string, number>();
  for (const t of tickets) {
    if (t.sprintId !== sprintId || DONE.has(t.status)) continue;
    const name = t.assignee?.name ?? "Unassigned";
    open.set(name, (open.get(name) ?? 0) + 1);
  }
  return [...open].map(([name, count]) => ({ name, open: count })).sort((a, b) => b.open - a.open || a.name.localeCompare(b.name));
}

/** Whole days from today to the last day of the sprint; 0 on the last day and after it. */
export function daysLeft(endDate: string, now: Date = new Date()): number {
  const today = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
  return Math.max(0, Math.round((Date.parse(endDate.slice(0, 10)) - today) / 86_400_000));
}
