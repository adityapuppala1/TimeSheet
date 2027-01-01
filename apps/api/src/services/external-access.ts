/**
 * WHAT: what an EXTERNAL account (a client, an auditor, a contractor) with the plain EMPLOYEE role may not open.
 *
 * WHY: for the company's own people these pages are open on purpose: who works here, how the work goes, what it costs, what
 * runs by itself. An outsider has the Employee role only because every account needs one, so that openness was never meant for them.
 * Their own tickets, hours and the projects they are a member of stay. Somebody given a higher role was given it on purpose.
 *
 * What a route already limits to the person, their reports or their projects stays too: OPEN_ADDRESSES here, documents and goals in
 * project-only.ts.
 *
 * HOW: as modules the account does not have, so the guard of every request, the web's menus and pages (`deniedModules`), Ask AI
 * and MCP all follow this one list. Called by module-access.service.ts only.
 */
import { accessSegments } from "@timesheet/shared";

export const EXTERNAL_CLOSED_MODULES: readonly string[] = [
  "organisation.org_chart",
  "celebrations",
  "leave.delegation",
  "reports.insights",
  "reports.security",
  "planning.blueprints",
  "ai.agents",
  "ai.workflows"
];

/** Addresses of the same kind that no module of the list owns: everything under each of them. */
const CLOSED_ADDRESSES = ["/team", "/reports/cost-insights"].map(accessSegments);

/** Parts of closed modules whose queries give only what is the person's own ("*": any one part of the path).
 *  /agents/office-activity is not here: it also names every agent and what those without a project did. */
const OPEN_ADDRESSES = [
  "GET /team/reports",
  "GET /team/reports/*/hours-trend",
  "GET /team/sla-summary",
  "GET /team/escalations",
  "GET /team/timesheet-anomalies",
  "GET /reports/employee-summary",
  "GET /leave/delegations",
  "POST /leave/delegations/*/revoke",
  // The step of a workflow that names them as approver; the routes ask for exactly that.
  "GET /flows/waiting",
  "POST /flows/runs/*/decision"
].map((rule) => ({ method: rule.split(" ")[0], segments: accessSegments(rule.split(" ")[1]) }));

export const isOutsider = (role: string, accountType: string | undefined): boolean => accountType === "EXTERNAL" && role === "EMPLOYEE";

function segmentsOf(path: string): string[] {
  const all = accessSegments(path);
  return all[0] === "api" ? all.slice(1) : all;
}

export function isOpenAddress(method: string, path: string): boolean {
  const segments = segmentsOf(path);
  return OPEN_ADDRESSES.some((open) => open.method === method && open.segments.length === segments.length && open.segments.every((part, i) => part === "*" || part === segments[i]));
}

export function isClosedAddress(path: string): boolean {
  const segments = segmentsOf(path);
  return CLOSED_ADDRESSES.some((closed) => closed.every((part, i) => part === segments[i]));
}
