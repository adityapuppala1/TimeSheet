/**
 * Which modules of the shared access catalogue the Ask AI and MCP tools read from. A tool is offered, and runs, while the
 * person still has ONE of its modules. A tool that reads several filters the parts itself (my_approvals, find_entity).
 * tests/unit/module-access-tools.test.ts fails for a tool that is neither mapped nor listed as open with its reason.
 */
import { hasModule } from "./module-access.service.js";

const TICKETS = ["tickets.items"];
const CHANGES = ["changes.requests"];
const OWN_TIME = ["timesheets.log"];
const TIME_REPORTS = ["reports.timesheets"];
const GOALS = ["planning.goals"];
const LEAVE = ["leave.requests"];
const PUNCH = ["attendance.punch"];

export const TOOL_MODULES: Readonly<Record<string, readonly string[]>> = {
  search_tickets: TICKETS,
  get_ticket: TICKETS,
  ticket_metrics: TICKETS,
  ticket_trend: TICKETS,
  sla_and_escalations: TICKETS,
  raise_ticket: TICKETS,
  comment_on_ticket: TICKETS,
  create_ticket: TICKETS,
  add_ticket_comment: TICKETS,
  transition_ticket: TICKETS,
  list_changes: CHANGES,
  change_metrics: CHANGES,
  change_trend: CHANGES,
  draft_change_request: CHANGES,
  my_timesheets: OWN_TIME,
  my_hours_trend: OWN_TIME,
  log_timesheet_draft: OWN_TIME,
  list_my_timesheets: OWN_TIME,
  log_timesheet_entry: OWN_TIME,
  timesheet_stats: ["timesheets.log", "timesheets.approvals", "reports.timesheets"],
  timesheet_report: TIME_REPORTS,
  timesheet_breakdown: TIME_REPORTS,
  get_timesheet_report: TIME_REPORTS,
  get_team_summary: ["timesheets.approvals"],
  goals_overview: GOALS,
  goal_trend: GOALS,
  sprint_status: ["planning.sprints"],
  portfolio_rollup: ["planning.portfolio"],
  project_health: ["planning.portfolio"],
  workload: ["planning.workload"],
  list_agents: ["ai.agents"],
  list_workflows: ["ai.workflows"],
  automation_activity: ["ai.workflows"],
  who_is_off: ["leave.who_is_off"],
  my_leave_balance: LEAVE,
  my_leave_requests: LEAVE,
  apply_leave: LEAVE,
  get_leave_balance: LEAVE,
  list_my_leave: LEAVE,
  my_attendance: PUNCH,
  punch_in: PUNCH,
  get_my_attendance: PUNCH,
  team_attendance: ["attendance.team"],
  my_team: ["organisation.org_chart"],
  my_holidays: ["attendance.punch", "leave.requests"],
  list_holidays: ["attendance.punch", "leave.requests"],
  my_approvals: ["timesheets.approvals", "leave.approvals", "attendance.team", "attendance.overtime"],
  scheduled_reports: ["dashboards"]
};

const SUPER_ADMIN_ONLY = "Offered to super admins only, who keep every module.";

export const OPEN_TOOLS: Readonly<Record<string, string>> = {
  whoami: "The person's own account.",
  my_notifications: "The person's own notifications are always on.",
  help_articles: "The help manual is always on.",
  find_people: "Names of colleagues the person already sees.",
  list_projects: "Names of the person's own projects, as forms need them.",
  find_entity: "Leaves out tickets and sprints when their module is off.",
  search_documents: "Leaves out tickets and their comments when that module is off.",
  ai_spend: SUPER_ADMIN_ONLY,
  ai_quality: SUPER_ADMIN_ONLY,
  api_performance: SUPER_ADMIN_ONLY,
  service_health: SUPER_ADMIN_ONLY,
  security_findings: SUPER_ADMIN_ONLY,
  ci_runs: SUPER_ADMIN_ONLY,
  email_analytics: SUPER_ADMIN_ONLY,
  email_templates: SUPER_ADMIN_ONLY,
  face_verification_stats: SUPER_ADMIN_ONLY,
  sso_and_auth: SUPER_ADMIN_ONLY,
  workspace_configuration: SUPER_ADMIN_ONLY,
  audit_log: "Follows audit:view, which goes with the module.",
  user_stats: "Follows users:manage, which goes with the module."
};

/** An unmapped tool stays closed for somebody with a denied module: the test above keeps the map complete. */
export function isToolModuleOpen(tool: string, actor: { deniedModules?: readonly string[] }): boolean {
  if (!actor.deniedModules?.length || tool in OPEN_TOOLS) return true;
  return (TOOL_MODULES[tool] ?? []).some((key) => hasModule(actor, key));
}
