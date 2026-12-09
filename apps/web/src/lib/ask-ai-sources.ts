/**
 * Ask AI answer furniture that costs no model call: the "Based on" sources line and the follow-up
 * chips. Both derive from the tool names the server already recorded on the exchange.
 *
 * Every route below exists in App.tsx; a tool with no screen of its own is simply left out rather
 * than linked somewhere approximate.
 */

interface Source {
  label: string;
  to: string;
}

const TICKETS: Source = { label: "Tickets", to: "/app/tickets" };
const CHANGES: Source = { label: "Changes", to: "/app/changes" };
const TIMESHEET: Source = { label: "Timesheet", to: "/app/timesheet" };
const REPORTS: Source = { label: "Reports", to: "/app/reports" };
const LEAVE: Source = { label: "Leave", to: "/app/attendance/leave" };

export const TOOL_SOURCES: Record<string, Source> = {
  search_tickets: TICKETS,
  get_ticket: TICKETS,
  ticket_metrics: TICKETS,
  ticket_trend: TICKETS,
  list_changes: CHANGES,
  change_metrics: CHANGES,
  change_trend: CHANGES,
  my_timesheets: TIMESHEET,
  timesheet_stats: TIMESHEET,
  my_hours_trend: TIMESHEET,
  timesheet_report: REPORTS,
  timesheet_breakdown: REPORTS,
  my_attendance: { label: "Attendance", to: "/app/attendance" },
  team_attendance: { label: "Team attendance", to: "/app/attendance/team" },
  my_leave_balance: LEAVE,
  my_leave_requests: LEAVE,
  who_is_off: LEAVE,
  my_holidays: { label: "Holidays", to: "/app/attendance/leave/holidays" },
  my_approvals: { label: "Approvals", to: "/app/approvals" },
  my_team: { label: "Team", to: "/app/team" },
  find_people: { label: "Team", to: "/app/team" },
  my_notifications: { label: "Inbox", to: "/app/inbox" },
  sprint_status: { label: "Sprints", to: "/app/sprints" },
  portfolio_rollup: { label: "Portfolio", to: "/app/portfolio" },
  workload: { label: "Workload", to: "/app/workload" },
  goal_trend: { label: "Goals", to: "/app/goals" },
  goals_overview: { label: "Goals", to: "/app/goals" },
  list_projects: { label: "Projects", to: "/app/projects" },
  list_agents: { label: "Agents", to: "/app/agents" },
  help_articles: { label: "Help", to: "/app/help" },
  audit_log: { label: "Audit log", to: "/app/audit" },
  ai_spend: { label: "AI overview", to: "/app/ai" },
  ai_quality: { label: "AI overview", to: "/app/ai" }
};

interface SourceReference {
  kind: string;
  id: string;
  key: string;
  title: string;
}

/** search_documents cites individual records, so its sources are the ticket or article itself. */
const MAX_DOC_SOURCES = 5;
function referenceSource(ref: SourceReference): Source | null {
  if (ref.kind === "ticket") return { label: ref.key, to: `/app/tickets?open=${encodeURIComponent(ref.id)}` };
  if (ref.kind === "help") return { label: ref.title, to: `/app/help#${encodeURIComponent(ref.id)}` };
  return null;
}

/** The distinct screens (or, for search_documents, records) an answer drew on, in the order the
 *  tools ran. Empty when none applies. */
export function sourcesFor(calls: ReadonlyArray<{ tool: string; references?: ReadonlyArray<SourceReference> }>): Source[] {
  const seen = new Set<string>();
  const out: Source[] = [];
  const push = (source: Source | null | undefined) => {
    if (!source || seen.has(source.to)) return;
    seen.add(source.to);
    out.push(source);
  };
  for (const call of calls) {
    if (call.tool === "search_documents") {
      for (const ref of (call.references ?? []).slice(0, MAX_DOC_SOURCES)) push(referenceSource(ref));
      continue;
    }
    push(TOOL_SOURCES[call.tool]);
  }
  return out;
}

interface FollowUp {
  text: string;
  /** A different tool the follow-up needs, when the question is not answered by the one just used. */
  needs?: string;
}

export const FOLLOW_UPS: Record<string, FollowUp[]> = {
  ticket_trend: [{ text: "Break this down by project" }, { text: "Show only unresolved" }],
  ticket_metrics: [{ text: "Chart this by month", needs: "ticket_trend" }, { text: "Which of these are critical?" }],
  search_tickets: [{ text: "Which of these are overdue?" }, { text: "Break these down by priority", needs: "ticket_metrics" }],
  get_ticket: [{ text: "Who else is working on related tickets?" }],
  my_attendance: [{ text: "How does this compare with last month?" }, { text: "Which days was I late?" }],
  team_attendance: [{ text: "Who has been late most this month?" }, { text: "Who is on leave this week?", needs: "who_is_off" }],
  my_leave_balance: [{ text: "Show my pending leave requests", needs: "my_leave_requests" }, { text: "When is the next holiday?", needs: "my_holidays" }],
  my_leave_requests: [{ text: "What is my leave balance?", needs: "my_leave_balance" }],
  who_is_off: [{ text: "Who is off next week?" }, { text: "When is the next holiday?", needs: "my_holidays" }],
  my_holidays: [{ text: "Who is off around then?", needs: "who_is_off" }],
  my_approvals: [{ text: "Which of these are the oldest?" }, { text: "Who is waiting longest?" }],
  my_team: [{ text: "Who is overloaded next week?", needs: "workload" }, { text: "Show my team's attendance today", needs: "team_attendance" }],
  my_notifications: [{ text: "What is waiting for me to approve?", needs: "my_approvals" }],
  my_timesheets: [{ text: "Chart my logged hours month by month", needs: "my_hours_trend" }, { text: "Which entries are still pending?" }],
  my_hours_trend: [{ text: "Break my hours down by project", needs: "timesheet_breakdown" }],
  timesheet_breakdown: [{ text: "Compare this with last month" }, { text: "Show only billable hours" }],
  timesheet_report: [{ text: "Compare this with last month" }, { text: "Which projects are over budget?", needs: "portfolio_rollup" }],
  list_changes: [{ text: "Which of these are high risk?" }, { text: "Chart changes raised vs closed", needs: "change_trend" }],
  change_trend: [{ text: "Which changes are in flight right now?", needs: "list_changes" }],
  sprint_status: [{ text: "Who is overloaded next week?", needs: "workload" }, { text: "Which tickets are at risk?" }],
  portfolio_rollup: [{ text: "Which project has the highest burn?" }, { text: "Who is overloaded next week?", needs: "workload" }],
  workload: [{ text: "Who has spare capacity?" }, { text: "Show only overloaded people" }],
  goal_trend: [{ text: "Which goals are behind?" }]
};

/** The choices of a clarify reply ("Which Ravi?"), recorded by the server as a pseudo tool call
 *  named "clarify" whose detail is a JSON array of strings. Empty when the answer asked nothing. */
export function clarifyChoices(calls: ReadonlyArray<{ tool: string; detail?: string }>): string[] {
  const call = calls.find((c) => c.tool === "clarify");
  if (!call?.detail) return [];
  try {
    const parsed: unknown = JSON.parse(call.detail);
    return Array.isArray(parsed) ? parsed.filter((c): c is string => typeof c === "string" && c.trim().length > 0).slice(0, 5) : [];
  } catch {
    return [];
  }
}

/** Up to three one-tap follow-ups for the tools an answer used, restricted to tools this person can use.
 *  A clarify reply's choices win outright: the answer IS a question, and its choices are the only
 *  sensible next messages. */
export function followUpsFor(calls: ReadonlyArray<{ tool: string; detail?: string }>, allowed: ReadonlySet<string>, max = 3): string[] {
  const choices = clarifyChoices(calls);
  if (choices.length > 0) return choices;
  const out: string[] = [];
  for (const call of calls) {
    for (const item of FOLLOW_UPS[call.tool] ?? []) {
      if (item.needs && !allowed.has(item.needs)) continue;
      if (out.includes(item.text)) continue;
      out.push(item.text);
    }
  }
  return out.slice(0, max);
}
