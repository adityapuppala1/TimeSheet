/**
 * Whose org chart a person sees: the WHOLE company, for everyone signed in (HRMS round 3 user decision), with the same
 * public fields people search exposes and only active humans (ACTIVE_AUDIENCE_WHERE).
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { buildOrgChart, orgChartRoots } from "../../src/controllers/team.controller.js";

const u = (id: string, managerId: string | null) => ({ id, managerId, name: id, email: `${id}@example.test`, avatarUrl: null, designation: null, role: { name: "EMPLOYEE" } });
const ceo = u("ceo", null);
const manager = u("mgr", "ceo");
const me = u("me", "mgr");
const peer = u("peer", "mgr");
const myReport = u("mine", "me");
const stranger = u("other", "ceo");
const ALL = [ceo, manager, me, peer, myReport, stranger];

const ids = (nodes: ReturnType<typeof buildOrgChart>): string[] => nodes.flatMap((n) => [n.id, ...ids(n.reports)]);

describe("orgChartRoots", () => {
  it("roots everyone at the top of the company, so a non-admin sees the whole tree, not just their branch", () => {
    expect(orgChartRoots(ALL)).toEqual([ceo]);
    expect(ids(buildOrgChart(ALL, orgChartRoots(ALL))).sort()).toEqual(ALL.map((x) => x.id).sort());
  });

  it("keeps two top-level people as two roots", () => {
    const withSecondRoot = [...ALL, u("founder2", null)];
    expect(orgChartRoots(withSecondRoot).map((x) => x.id)).toEqual(["ceo", "founder2"]);
  });

  it("roots a person whose manager was filtered out (inactive), so they and their reports do not vanish", () => {
    const withoutManager = ALL.filter((x) => x.id !== "mgr");
    expect(orgChartRoots(withoutManager).map((x) => x.id)).toEqual(["ceo", "me", "peer"]);
    expect(ids(buildOrgChart(withoutManager, orgChartRoots(withoutManager)))).toContain("mine");
  });

  it("sends only the public fields (no personal or HR field)", () => {
    const [root] = buildOrgChart(ALL, orgChartRoots(ALL));
    expect(Object.keys(root).sort()).toEqual(["avatarUrl", "designation", "email", "id", "name", "reports", "role"]);
  });
});

describe("GET /team/org-chart source contract", () => {
  const src = readFileSync(resolve(__dirname, "../../src/controllers/team.controller.ts"), "utf8");
  const handler = src.slice(src.indexOf('teamRouter.get("/org-chart"'), src.indexOf("GET /api/team/timesheet-anomalies"));

  it("reads active humans only (no inactive, deleted, agent or system accounts), bounded", () => {
    expect(handler).toContain("where: ACTIVE_AUDIENCE_WHERE");
    expect(handler).toContain("take: ORG_CHART_MAX");
    expect(handler).toContain("SYSTEM_ACCOUNT_EMAILS");
  });

  it("selects only public fields and no longer branches on the caller's role", () => {
    expect(handler).not.toMatch(/personalEmail|phone|salary|dateOfBirth|address/);
    expect(handler).not.toContain("privileged");
    // Tenant isolation: the read goes through the request-scoped prisma (tenant database), with no tenant override.
    expect(handler).toContain("prisma.user.findMany");
    expect(handler).not.toMatch(/tenantId|forTenant/);
  });
});
