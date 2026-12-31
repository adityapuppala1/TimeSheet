import type { TicketPriority, TicketStatus } from "@timesheet/shared";
import { STATUS_VARIANT } from "../../../lib/ticket-visuals";
import type { Tone } from "../kit";

export const STATUS_WORD: Record<TicketStatus, string> = { OPEN: "Open", IN_PROGRESS: "In progress", IN_REVIEW: "In review", RESOLVED: "Resolved", CLOSED: "Closed", REOPENED: "Reopened" };
export const PRIORITY_WORD: Record<TicketPriority, string> = { LOW: "Low", MEDIUM: "Medium", HIGH: "High", CRITICAL: "Critical" };
export const PRIORITY_TONE: Record<TicketPriority, Tone> = { LOW: "plain", MEDIUM: "warn", HIGH: "bad", CRITICAL: "bad" };

const BY_VARIANT: Record<string, Tone> = { info: "info", warning: "warn", success: "good", destructive: "bad" };
/** The seeded types are stored in capitals. */
export const typeWord = (name: string) => (name === name.toUpperCase() ? name.charAt(0) + name.slice(1).toLowerCase() : name);

export const statusTone = (status: TicketStatus): Tone => BY_VARIANT[STATUS_VARIANT[status] ?? ""] ?? "plain";

const finished = (status: TicketStatus) => status === "RESOLVED" || status === "CLOSED";

/** Unfinished and past its date. The breach mark is written by a sweep, so the date itself is read too. */
export function isOverdue(row: { status: TicketStatus; dueAt: string | null; slaBreachAt: string | null }): boolean {
  if (finished(row.status)) return false;
  return Boolean(row.slaBreachAt) || Boolean(row.dueAt && new Date(row.dueAt).getTime() < Date.now());
}

/** What the date of an unfinished ticket says now, or nothing when it says nothing urgent. */
export function dueWord(row: { status: TicketStatus; dueAt: string | null; slaBreachAt: string | null }): { tone: Tone; text: string } | null {
  if (finished(row.status)) return null;
  if (isOverdue(row)) return { tone: "bad", text: "Overdue" };
  if (row.dueAt && new Date(row.dueAt).toDateString() === new Date().toDateString()) return { tone: "warn", text: "Due today" };
  return null;
}
