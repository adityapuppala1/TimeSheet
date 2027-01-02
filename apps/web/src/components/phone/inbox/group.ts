/** Notifications by day, and the mark of each kind. Pure; tests: tests/unit/phone-inbox.test.ts. */
import { BellRing, Bell, CalendarDays, CircleCheck, Clock, Megaphone, PartyPopper, ShieldAlert, SquareKanban, type LucideIcon } from "lucide-react";
import { localDateKey } from "../../../lib/local-date";
import type { Tone } from "../kit";

export type DayGroup = "Today" | "Yesterday" | "Earlier";

/** Keeps the order it is given (newest first). */
export function byDay<T extends { createdAt: string }>(items: readonly T[], now: Date = new Date()): { label: DayGroup; items: T[] }[] {
  const today = localDateKey(now);
  const before = new Date(now);
  before.setDate(before.getDate() - 1);
  const yesterday = localDateKey(before);
  const groups = new Map<DayGroup, T[]>();
  for (const item of items) {
    const day = localDateKey(new Date(item.createdAt));
    let label: DayGroup = "Earlier";
    if (day >= today) label = "Today";
    else if (day === yesterday) label = "Yesterday";
    groups.set(label, [...(groups.get(label) ?? []), item]);
  }
  return (["Today", "Yesterday", "Earlier"] as const).flatMap((label) => (groups.has(label) ? [{ label, items: groups.get(label)! }] : []));
}

const KINDS: Array<[string, LucideIcon, Tone]> = [
  ["timesheet.", Clock, "warn"],
  ["ticket.", SquareKanban, "main"],
  ["sla.", ShieldAlert, "bad"],
  ["escalation", ShieldAlert, "bad"],
  ["reminder.", BellRing, "warn"],
  ["approval.", CircleCheck, "good"],
  ["leave.", CalendarDays, "good"],
  ["face.", ShieldAlert, "bad"],
  ["security.", ShieldAlert, "bad"],
  ["celebration.", PartyPopper, "info"],
  ["team.", PartyPopper, "info"],
  ["holiday.", CalendarDays, "good"],
  ["release.", Megaphone, "info"],
  ["announcement", Megaphone, "info"]
];

export function markOf(category?: string | null): { icon: LucideIcon; tone: Tone } {
  const kind = KINDS.find(([prefix]) => category?.startsWith(prefix));
  return kind ? { icon: kind[1], tone: kind[2] } : { icon: Bell, tone: "info" };
}
