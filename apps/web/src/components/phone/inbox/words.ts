/** What the desktop inbox and the phone inbox say the same way: the words for a time, a category, a snooze and an empty list. */
import type { InboxFilterValue } from "../../../services/api";

/** Snooze offsets, phrased as intentions rather than durations — "tomorrow morning" is a decision,
 *  "+18h" is arithmetic the reader has to do. */
export const SNOOZES: Array<{ label: string; at: () => Date }> = [
  {
    label: "Later today",
    at: () => new Date(Date.now() + 4 * 3600_000)
  },
  {
    label: "Tomorrow 9am",
    at: () => {
      const d = new Date();
      d.setDate(d.getDate() + 1);
      d.setHours(9, 0, 0, 0);
      return d;
    }
  },
  {
    label: "Next week",
    at: () => {
      const d = new Date();
      d.setDate(d.getDate() + 7);
      d.setHours(9, 0, 0, 0);
      return d;
    }
  }
];

export const relative = (iso: string) => {
  const diff = Date.now() - new Date(iso).getTime();
  const mins = Math.round(diff / 60_000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.round(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.round(hours / 24);
  return days < 30 ? `${days}d ago` : new Date(iso).toLocaleDateString();
};

export const when = (iso: string) => new Date(iso).toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

/**
 * Category → a readable group name.
 *
 * The map is keyed on the categories producers ACTUALLY write (read off the live table rather than
 * guessed: `face.verification_flagged`, `ticket.escalation`, `reminder.daily`, …), and the prefix
 * fallback covers the rest of a family so a newly added `ticket.something` reads as "Ticket"
 * instead of as a raw key. A completely unknown prefix still falls through to the key itself —
 * pooling it into "Other" would hide that a new producer has appeared.
 */
const CATEGORY_LABELS: Record<string, string> = {
  escalation: "Escalation"
};

const CATEGORY_PREFIXES: Array<[string, string]> = [
  ["timesheet.", "Timesheet"],
  ["ticket.", "Ticket"],
  ["face.", "Identity"],
  ["reminder.", "Reminder"],
  ["approval.", "Approval"],
  ["digest.", "Digest"],
  ["goal.", "Goal"],
  ["security.", "Security"],
  ["join.", "Join request"],
  ["sso.", "Single sign-on"],
  ["celebration.", "Celebration"],
  ["team.", "Your team"],
  ["holiday.", "Holiday"],
  // Leave, work from home and corrections of a punch all come under this one.
  ["leave.", "Leave and attendance"],
  ["attendance.", "Attendance"],
  ["hr.", "HR"],
  ["change.", "Change"],
  ["workflow.", "Workflow"],
  ["buddy.", "Buddy Chat"],
  ["sla.", "SLA"],
  ["deadline.", "Deadline"],
  ["release.", "Release"],
  ["maintenance.", "Maintenance"],
  ["storage.", "Storage"],
  ["ai.", "AI"],
  ["admin.", "Admin notice"]
];

export const categoryLabel = (category?: string | null) => {
  if (!category) return "Notification";
  if (CATEGORY_LABELS[category]) return CATEGORY_LABELS[category];
  const prefix = CATEGORY_PREFIXES.find(([p]) => category.startsWith(p));
  return prefix ? prefix[1] : category;
};

export const EMPTY_COPY: Record<InboxFilterValue, { title: string; body: string }> = {
  unhandled: { title: "Inbox zero", body: "Nothing is waiting on you. Snoozed items will come back on their own." },
  snoozed: { title: "Nothing snoozed", body: "Anything you defer shows up here until its time comes round." },
  handled: { title: "Nothing marked done yet", body: "Items you finish with stay here — they are kept, never deleted." },
  all: { title: "No notifications yet", body: "This fills up as the workspace has something to tell you." }
};
