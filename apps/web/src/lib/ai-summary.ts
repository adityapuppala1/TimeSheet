/**
 * Pure helpers for the weekly team summary card (components/attendance/insights/WeeklySummaryCard.tsx).
 * The server already validates every link against its allowlist; the card checks again so that only
 * an in-app path is ever rendered as a link.
 */

/** The in-app screens a summary action may open. Mirrors the API's ACTION_ROUTES. */
export const SUMMARY_ROUTES: readonly string[] = ["/app/attendance/team?view=insights", "/app/attendance/team?view=approvals", "/app/attendance/team?view=calendar", "/app/approvals"];

/** The href when it is one of the allowed screens, else null (never rendered as a link). Pure. */
export function safeSummaryHref(href: unknown): string | null {
  return typeof href === "string" && SUMMARY_ROUTES.includes(href) ? href : null;
}

export type TeamView = "board" | "approvals" | "calendar" | "insights";

/**
 * The Team tab a `?view=` link asks for (summary actions, the unexplained-days digest). The calendar
 * needs leave; anything unknown is the board. Pure.
 */
export function teamViewFromSearch(search: string, leaveOn: boolean): TeamView {
  const view = new URLSearchParams(search).get("view");
  if (view === "insights" || view === "approvals") return view;
  if (view === "calendar" && leaveOn) return "calendar";
  return "board";
}

/** Whether the weekly summary card is shown: the feature is on and the caller has direct reports
 *  (nobody to summarise = no card, never a "Write it now" that can only fail). Pure. */
export function showsWeeklySummary(data: { enabled: boolean; hasReports?: boolean } | null | undefined): boolean {
  return Boolean(data?.enabled) && data?.hasReports !== false;
}

/** The "How this was made" lead line. Only an AI-written summary sent anything to an AI; a template
 *  one never left the server, so it must not say otherwise. Pure. */
export function howMadeText(source: "AI" | "TEMPLATE"): string {
  return source === "AI"
    ? "AI wrote this from these figures for your direct reports. People were sent as P1, P2, never by name."
    : "Made from these figures for your direct reports by a fixed template. Nothing was sent to an AI.";
}

/** "Written by AI" or "Made from your team's figures". Pure. */
export function sourceText(source: "AI" | "TEMPLATE"): string {
  return source === "AI" ? "Written by AI" : "Made from your team's figures";
}

/** When the manager may regenerate again, in words; null when they may now. Pure. */
export function regenerateHint(canRegenerate: boolean, nextRegenerateAt: string | null, now: Date = new Date()): string | null {
  if (canRegenerate) return null;
  if (!nextRegenerateAt) return "The summary is being written. Try again in a minute.";
  const at = new Date(nextRegenerateAt);
  if (Number.isNaN(at.getTime()) || at <= now) return null;
  const hours = Math.ceil((at.getTime() - now.getTime()) / 3_600_000);
  return hours <= 1 ? "You can regenerate it again within the hour." : `You can regenerate it again in about ${hours} hours.`;
}

/** "Generated 8 Dec, 08:05" in the viewer's locale; empty when unknown. Pure apart from the locale. */
export function generatedText(iso: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return `Generated ${d.toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}`;
}
