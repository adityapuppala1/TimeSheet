import type { MyWork } from "../../../services/api";

/** The line under "My work": what is late, what is due today, and how much is open. */
export function heroLine(data: MyWork | undefined): string {
  if (!data) return "";
  if (data.counts.total === 0) return "Nothing open";
  const late = data.overdue.length ? `${data.overdue.length} overdue, ` : "";
  return `${late}${data.today.length} due today, ${data.counts.total} open`;
}

/** "Fri, 2 Jan" from the date the queue sends. */
export function dayOf(value: string): string {
  return new Date(value.length === 10 ? `${value}T00:00:00` : value).toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" });
}
