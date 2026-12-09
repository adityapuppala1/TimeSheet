/**
 * Ask AI routing eval set: saved questions -> the tool that should answer each.
 *
 * Deterministic and offline. A live model's choice cannot be asserted in a unit test, so this pins
 * the parts that decide whether the right tool is even reachable: the question is judged
 * data-bearing (so a tool-less reply is pushed back instead of accepted), the expected tool exists
 * in the registry, and it is gated so that someone lacking its permission is never offered it (the
 * prompt and the execution gate share one predicate). Replaying the same questions against a live
 * model belongs in the AI eval harness; keep this list as the source of truth for those cases.
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("../../src/config/prisma.js", () => ({ prisma: {} }));
vi.mock("../../src/services/planning.service.js", () => ({ assertGoalsEnabled: async () => undefined }));

const ai = await import("../../src/services/ai.service.js");
const { AI_CHAT_TOOLS } = await import("../../src/services/ai-chat-tools.js");
const { canUseTool, visibleTools } = await import("../../src/services/ai-chat-guardrails.js");

const ROUTING_CASES: Array<{ question: string; tool: string }> = [
  { question: "who is overloaded next week?", tool: "workload" },
  { question: "my attendance this month", tool: "my_attendance" },
  { question: "ticket trend last 6 months", tool: "ticket_trend" },
  { question: "How is the current sprint going? Show the burndown", tool: "sprint_status" },
  { question: "Which projects are over budget?", tool: "portfolio_rollup" },
  { question: "When is the next holiday?", tool: "my_holidays" },
  { question: "What is waiting for me to approve?", tool: "my_approvals" },
  { question: "Who is absent today?", tool: "team_attendance" },
  { question: "Any unread notifications?", tool: "my_notifications" },
  { question: "How is my team doing this week?", tool: "my_team" },
  { question: "Chart my logged hours month by month", tool: "my_hours_trend" },
  { question: "Chart change requests raised vs closed", tool: "change_trend" },
  { question: "Hours by project this month as a chart", tool: "timesheet_breakdown" },
  { question: "How many leave days do I have left?", tool: "my_leave_balance" },
  { question: "Goal trend over the last quarter", tool: "goal_trend" },
  { question: "How many tickets are open by status?", tool: "ticket_metrics" },
  { question: "Chart approved hours by project for this month", tool: "timesheet_report" },
  { question: "Chart AI spend this month, by feature", tool: "ai_spend" },
  { question: "Which API endpoints have the slowest p95 trend?", tool: "api_performance" },
  { question: "Show the audit log trend for approvals", tool: "audit_log" }
];

const employee = { id: "u1", role: "EMPLOYEE", permissions: [] as string[] };

describe("Ask AI routing eval set", () => {
  it("has about twenty distinct questions", () => {
    expect(ROUTING_CASES.length).toBeGreaterThanOrEqual(20);
    expect(new Set(ROUTING_CASES.map((c) => c.question)).size).toBe(ROUTING_CASES.length);
  });

  for (const { question, tool: name } of ROUTING_CASES) {
    describe(`"${question}" -> ${name}`, () => {
      const tool = AI_CHAT_TOOLS.find((t) => t.name === name);

      it("is judged data-bearing, so a tool-less answer is pushed back", () => {
        expect(ai.looksDataBearing(question)).toBe(true);
      });

      it("targets a tool that exists in the registry", () => {
        expect(tool, `${name} is not registered`).toBeDefined();
      });

      it("is offered only to people who pass the tool's gate", () => {
        const access = tool!.access;
        const offered = (actor: typeof employee) => visibleTools(AI_CHAT_TOOLS, actor).some((t) => t.name === name);
        if (!access) {
          expect(offered(employee)).toBe(true);
          return;
        }
        expect(offered(employee)).toBe(false);
        expect(canUseTool(tool!, employee)).toBe(false);
        if (access.permission) expect(offered({ ...employee, permissions: [access.permission] })).toBe(true);
        else expect(offered({ ...employee, role: "SUPER_ADMIN" })).toBe(true);
      });
    });
  }
});
