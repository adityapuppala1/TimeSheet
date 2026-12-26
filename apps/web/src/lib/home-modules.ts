import { moduleAllowed, type AccessViewer } from "./module-access";

type HomeViewer = AccessViewer & { id?: string; permissions?: readonly string[] };

/**
 * Which parts of Home a role may use. A card whose module is switched off is neither drawn nor
 * asked for. With nothing switched off every module answer is true.
 */
export function homeModules(user: HomeViewer | null | undefined) {
  const may = (key: string) => moduleAllowed(user, key);
  const isAdmin = Boolean(user?.permissions?.includes("reports:view"));
  const log = may("timesheets.log");
  const timesheetReports = may("reports.timesheets");
  /** Hours are shown to whoever logs them, approves them or reports on them. A role that never could do the last two has not "kept" them. */
  const hours = log || (may("timesheets.approvals") && Boolean(user?.permissions?.includes("timesheets:approve"))) || (timesheetReports && isAdmin);
  const tickets = may("tickets.items");
  const security = may("reports.security");
  return {
    log,
    hours,
    tickets,
    security,
    focus: hours && tickets,
    dailyStatus: log && timesheetReports,
    approveButton: isAdmin && may("timesheets.approvals"),
    summary: isAdmin && timesheetReports,
    securityFigures: isAdmin && security,
    mine: Boolean(user?.id) && hours,
    changes: Boolean(user?.id) && may("changes.requests"),
    dayGrid: may("attendance.team")
  };
}
