/** Role test 2027-01, finding 1: an external account with the plain Employee role does not read what is only for the company's own people. */
import { ACCESS_CATALOGUE, isPageOpen, type RoleModuleDenies } from "@timesheet/shared";
import { beforeEach, expect, it, vi } from "vitest";
import { tenantRoleGrants } from "../../prisma/seed.js";

const stored: { value: RoleModuleDenies | null; plan: string[] } = { value: null, plan: [] };
let orgId = 0;
const m = vi.hoisted(() => ({ user: vi.fn() }));
vi.mock("../../src/config/prisma.js", () => ({
  prisma: { globalNotificationSettings: { findUnique: async () => ({ roleModuleDenies: stored.value }) }, user: { findUnique: m.user } }
}));
vi.mock("../../src/config/tenant-context.js", () => ({ requireTenantContext: () => ({ orgId: `external-${orgId}` }) }));
vi.mock("../../src/services/plan-limits.service.js", () => ({ getSubModuleDenies: async () => stored.plan }));

const access = await import("../../src/services/module-access.service.js");
const { EXTERNAL_CLOSED_MODULES } = await import("../../src/services/external-access.js");
const { loadRequestUser } = await import("../../src/services/principal.service.js");
const { isToolModuleOpen } = await import("../../src/services/module-access-tools.js");
const grants = tenantRoleGrants();

const ask = (url: string, accountType = "EXTERNAL", role = "EMPLOYEE", method = "GET") =>
  access.checkModuleAccess({ method, originalUrl: `/api${url}` }, role, [...grants[role as keyof typeof grants]], accountType).then(() => "open", (e: { statusCode: number; code: string; message: string }) => `${e.statusCode} ${e.code}`);

beforeEach(() => {
  Object.assign(stored, { value: null, plan: [] });
  orgId += 1;
});

const CLOSED = [
  "/team/org-chart", "/TEAM/Org-Chart", "/team/people-search?q=an",
  "/reports/leaderboard", "/reports/cost-insights", "/reports/ticket-insights", "/reports/ticket-summary", "/reports/security-insights", "/reports/sbom-inventory",
  "/agents", "/agents/ledger", "/agents/ledger/history", "/agents/catalogue", "/agents/office-activity", "/agent-runs", "/flows", "/flows/f1", "/flows/f1/simulate", "/flows/runs", "/flows/catalogue",
  "/blueprints", "/blueprints/b1",
  "/attendance/celebrations", "/attendance/celebrations/month", "/leave/delegations/candidates"
];
const OPEN = [
  // Only their own, or the people who report to them.
  "/team/reports", "/team/reports/u1/hours-trend", "/team/sla-summary", "/team/escalations", "/team/timesheet-anomalies", "/reports/employee-summary", "/leave/delegations", "/flows/waiting",
  // Limited to their projects by the routes (external-projects.test.ts).
  "/goals", "/goals/g1", "/requirements-docs", "/requirements-docs/d1/export.md",
  "/tickets", "/tickets/t1", "/timesheets", "/timesheets/team-roster", "/reports/daily-status", "/projects", "/projects/p1/assignments", "/plan/my-work", "/plan/timeline", "/changes", "/dashboards", "/inbox", "/search?q=a", "/ai-chat/history", "/auth/me", "/attendance/celebrations/my-day"];

it.each(CLOSED)("%s is closed for an external account, and for nobody else", async (url) => {
  expect(await ask(url)).toBe("403 CLOSED_FOR_EXTERNAL");
  expect(await ask(url, "EMPLOYEE")).toBe("open");
});

it.each(OPEN)("%s stays open", async (url) => expect(await ask(url)).toBe("open"));

it("only the two writes that are their own are open beside them", async () => {
  const post = (url: string) => ask(url, "EXTERNAL", "EMPLOYEE", "POST");
  expect(await post("/flows/runs/r1/decision")).toBe("open");
  expect(await post("/leave/delegations/d1/revoke")).toBe("open");
  for (const url of ["/flows", "/flows/f1/run", "/leave/delegations", "/team/reports"]) expect(await post(url), url).toBe("403 CLOSED_FOR_EXTERNAL");
});

it("whoever was given a higher role on purpose keeps what it gives", async () => {
  for (const role of ["TEAM_LEAD", "MANAGER", "RECRUITER", "ADMIN", "SUPER_ADMIN"]) expect(await ask("/team/org-chart", "EXTERNAL", role)).toBe("open");
});

it("says it in a plain sentence, and still says plan or role when that is the reason", async () => {
  await expect(access.checkModuleAccess({ method: "GET", originalUrl: "/api/team/org-chart" }, "EMPLOYEE", [], "EXTERNAL")).rejects.toThrow("This is only for the company's own people, and yours is an external account. Ask a super admin if you need it.");
  stored.value = { "tickets.items": ["EMPLOYEE"] };
  access.clearModuleRules();
  expect(await ask("/tickets")).toBe("403 MODULE_OFF_FOR_ROLE");
  Object.assign(stored, { value: null, plan: ["planning.goals"] });
  access.clearModuleRules();
  expect(await ask("/goals")).toBe("403 MODULE_NOT_IN_PLAN");
});

it("the sign-in answer, the web's pages, Ask AI and MCP follow the same list", async () => {
  m.user.mockResolvedValue({ id: "u", name: "Client", email: "c@example.com", status: "ACTIVE", deletedAt: null, isAgent: false, accountType: "EXTERNAL", role: { name: "EMPLOYEE", permissions: [] } });
  const user = (await loadRequestUser("u"))!;
  expect(user.deniedModules).toEqual(EXTERNAL_CLOSED_MODULES);
  const denied = new Map(user.deniedModules!.map((key) => [key, null]));
  for (const page of ["/app/team", "/app/insights", "/app/security-insights", "/app/agents", "/app/studio", "/app/celebrations", "/app/blueprints"]) expect(isPageOpen(page, denied, "EMPLOYEE"), page).toBe(false);
  for (const page of ["/app/tickets", "/app/timesheet", "/app/my-work", "/app/timeline", "/app/ask-ai", "/app/goals", "/app/requirements", "/app/workflow-approvals"]) expect(isPageOpen(page, denied, "EMPLOYEE"), page).toBe(true);
  for (const tool of ["list_agents", "list_workflows", "my_team"]) expect(isToolModuleOpen(tool, user), tool).toBe(false);
  for (const tool of ["search_tickets", "goals_overview"]) expect(isToolModuleOpen(tool, user), tool).toBe(true);
});

it("every entry is a real sub-module, and nothing left open needs a closed one", () => {
  const known = new Set(ACCESS_CATALOGUE.map((e) => e.key));
  expect(EXTERNAL_CLOSED_MODULES.filter((key) => !known.has(key))).toEqual([]);
  expect(ACCESS_CATALOGUE.filter((e) => !EXTERNAL_CLOSED_MODULES.includes(e.key) && e.needs.some((need) => EXTERNAL_CLOSED_MODULES.includes(need))).map((e) => e.key)).toEqual([]);
});
