/**
 * WHAT: the tools the Ask AI page's answer loop may consult — tickets, changes, timesheets, metrics,
 * the agent roster and the workflow list.
 *
 * EVERY TOOL IS A READ, AND THAT IS THE DESIGN, NOT THE FIRST DRAFT. The chat answers questions; it
 * does not act. An action taken from a chat transcript has no review step, no proposal row and no
 * undo, which is everything this product's AI layer is built to avoid — so the loop can LOOK at
 * anything the asking person could open in the app, and change nothing. Where an answer naturally
 * leads to an action ("raise a change for this"), the model is told to point at the page where a
 * person does it. The guard test greps this file for prisma write verbs, so a write added here
 * fails a test rather than shipping quietly.
 *
 * EVERY TOOL RUNS AS THE ASKING USER. Ticket and change reads go through the same
 * `ticketProjectScope` the pages use; the timesheet report tool checks the same permission the
 * Reports page requires and says "not permitted" as DATA rather than throwing — the model should
 * tell the person that, not crash the answer.
 *
 * EVERY TOOL CARRIES A `group` AND AN OPTIONAL `access`. The group is what the "what can I ask"
 * panel sorts by; the access is what `ai-chat-guardrails.ts` filters on, twice — once when building
 * the prompt, once before running. The tools in THIS file are scoped by project and need no gate
 * beyond the route's own; the operational ones live in `ai-chat-admin-tools.ts`, where every entry
 * names a permission. The exported registry is the two concatenated, so callers see one list.
 *
 * WHO CALLS THIS: `ai.service.ts#askWorkspaceChat`, one tool per loop step.
 */
import { isRealDay, permissions, searchHelpArticles, type RoleName } from "@timesheet/shared";
import { prisma } from "../config/prisma.js";
import { PERSON_WHERE } from "./people-visibility.service.js";
import { ticketProjectScope } from "./ticket.service.js";
import { assertGoalsEnabled } from "./planning.service.js";
import { goalWhere } from "./project-only.js";
import { clip } from "./ai-chat-clip.js";
import { AI_CHAT_ADMIN_TOOLS } from "./ai-chat-admin-tools.js";
import { AI_CHAT_ENTITY_TOOLS } from "./ai-chat-entity-tools.js";
import { AI_CHAT_DOC_TOOLS } from "./ai-chat-doc-tools.js";
import { AI_CHAT_LEAVE_TOOLS } from "./ai-chat-leave-tools.js";
import { AI_CHAT_PEOPLE_TOOLS } from "./ai-chat-people-tools.js";
import { AI_CHAT_PLAN_TOOLS } from "./ai-chat-plan-tools.js";
import { AI_CHAT_SELF_TOOLS } from "./ai-chat-self-tools.js";
import { buildTimesheetReport, type GroupByKey } from "./timesheet-report.service.js";
import { LOGGED_HOURS_WHERE } from "./workspace-metrics.js";
import type { ToolAccess } from "./ai-chat-guardrails.js";
import { helpModulesFor } from "./help-modules.js";

/** What the model sees per tool: the name it must use, and when to use it. */
export interface AiChatToolSpec {
  readonly name: string;
  readonly description: string;
  /** Argument hints, shown to the model verbatim. Loose on purpose — the executor validates. */
  readonly args: string;
  /** The area this belongs to — what the capabilities panel groups by. */
  readonly group: string;
  /** Absent means "anyone who can reach the page", which the route already gates. */
  readonly access?: ToolAccess;
  /** True only in the actions registry. Surfaced in the panel so "reads" and "does" stay visibly apart. */
  readonly acts?: boolean;
  /** True for an action whose result is immediately visible to OTHER PEOPLE — a ticket on a board, a
   *  comment that notifies watchers. The panel must not describe these as drafts: `Ticket` and
   *  `TicketComment` have no unpublished state, and a label promising a review step that does not
   *  exist is worse than no label. False/absent means the action stops at a draft the person
   *  submits themselves. */
  readonly publishes?: boolean;
  /** See AccessibleTool.typedIds. */
  readonly typedIds?: ReadonlyArray<"ticket" | "timesheet" | "leave">;
}

export interface AiChatSourceReference {
  /** "help" references come from search_documents and link to /app/help#<id>. */
  kind: "ticket" | "help";
  id: string;
  key: string;
  title: string;
}

export interface AiChatToolResult {
  content: string;
  references: AiChatSourceReference[];
}

/** The request-shaped context every executor needs — who is asking, with which permissions. */
export interface AiChatToolContext {
  req: { user: { id: string; role: string; accountType?: string; permissions: string[]; deniedModules?: readonly string[] } };
  /** HR data is in the conversation: what a tool sends to a model must follow hr-ai-provider.ts. */
  hrData?: boolean;
}

const CLOSED_TICKET = new Set(["RESOLVED", "CLOSED"]);

const monthKey = (d: Date) => `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
/** Monday of the ISO week containing a UTC calendar day, as YYYY-MM-DD. */
const weekKey = (d: Date) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - ((d.getUTCDay() + 6) % 7))).toISOString().slice(0, 10);
/** Chart-ready arrays: what an OpenUI BarChart/LineChart copies verbatim. */
const chartArrays = (labels: string[], values: number[]) => `labels=${JSON.stringify(labels)} values=${JSON.stringify(values)}`;
/** timesheet_breakdown's required from/to; a message string when unusable. */
function breakdownRange(args: Record<string, unknown>): { from: string; to: string } | string {
  const from = typeof args.from === "string" ? args.from : "";
  const to = typeof args.to === "string" ? args.to : "";
  if (!isRealDay(from) || !isRealDay(to)) return "Invalid dates — use YYYY-MM-DD for both from and to.";
  if (from > to) return "The from date is after the to date — swap them and ask again.";
  return { from, to };
}
const BREAKDOWN_GROUPS: ReadonlyArray<GroupByKey> = ["user", "project", "activity", "month", "week"];

async function scopeWhere(ctx: AiChatToolContext) {
  const scope = await ticketProjectScope(ctx.req);
  return scope.unrestricted ? {} : { projectId: { in: scope.projectIds } };
}

export type AiChatTool = AiChatToolSpec & { run: (args: Record<string, unknown>, ctx: AiChatToolContext) => Promise<string | AiChatToolResult> };

const EVERYDAY_TOOLS: ReadonlyArray<AiChatTool> = [
  {
    name: "search_tickets",
    group: "Tickets",
    description: "Find tickets by text, status or priority. Use before answering anything about specific tickets. Each row ends with its typed id (ticket:<id>) for an open_ticket button.",
    args: '{ "query"?: string, "status"?: string, "priority"?: string, "limit"?: number }',
    typedIds: ["ticket"],
    run: async (args, ctx) => {
      const where = {
        deletedAt: null,
        ...(await scopeWhere(ctx)),
        ...(typeof args.status === "string" && args.status ? { status: args.status as never } : {}),
        ...(typeof args.priority === "string" && args.priority ? { priority: args.priority as never } : {}),
        ...(typeof args.query === "string" && args.query
          ? { OR: [{ title: { contains: args.query } }, { key: { contains: args.query } }] }
          : {})
      };
      const rows = await prisma.ticket.findMany({
        where,
        select: { id: true, key: true, title: true, status: true, priority: true, assignee: { select: { name: true } }, project: { select: { code: true } } },
        orderBy: { updatedAt: "desc" },
        take: Math.min(Number(args.limit) || 20, 40)
      });
      if (rows.length === 0) return "No tickets matched.";
      return {
        content: clip(rows.map((t) => `[${t.key}] (${t.status}, ${t.priority}, ${t.project.code}) ${t.title}${t.assignee ? ` — ${t.assignee.name}` : ""} · ticket:${t.id}`).join("\n")),
        references: rows.map(({ id, key, title }) => ({ kind: "ticket", id, key, title }))
      };
    }
  },
  {
    name: "get_ticket",
    group: "Tickets",
    description: "One ticket in detail, by its key. Includes its typed id (ticket:<id>) for an open_ticket button.",
    args: '{ "key": string }',
    typedIds: ["ticket"],
    run: async (args, ctx) => {
      const ticket = await prisma.ticket.findFirst({
        where: { key: String(args.key ?? ""), deletedAt: null, ...(await scopeWhere(ctx)) },
        select: {
          id: true, key: true, title: true, status: true, priority: true, type: true, description: true, dueAt: true,
          assignee: { select: { name: true } }, reporter: { select: { name: true } }, project: { select: { name: true } },
          _count: { select: { comments: true, attachments: true } }
        }
      });
      if (!ticket) return "No such ticket in your accessible projects.";
      const text = (ticket.description ?? "").replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim().slice(0, 600);
      return {
        content: clip(
          `[${ticket.key}] ${ticket.title} · ticket:${ticket.id}\nProject: ${ticket.project.name} · ${ticket.type} · ${ticket.status} · ${ticket.priority}` +
          `\nReporter: ${ticket.reporter.name} · Assignee: ${ticket.assignee?.name ?? "unassigned"} · Due: ${ticket.dueAt?.toISOString().slice(0, 10) ?? "none"}` +
          `\nComments: ${ticket._count.comments} · Attachments: ${ticket._count.attachments}` +
          (text ? `\nDescription: ${text}` : "")
        ),
        references: [{ kind: "ticket", id: ticket.id, key: ticket.key, title: ticket.title }]
      };
    }
  },
  {
    name: "ticket_metrics",
    group: "Tickets",
    description: "Ticket counts by status and priority right now, across the person's accessible projects. The tool for 'how many tickets', 'how many are unresolved', 'tickets by priority'.",
    args: "{}",
    run: async (_args, ctx) => {
      const where = { deletedAt: null, ...(await scopeWhere(ctx)) };
      const [byStatus, byPriority] = await Promise.all([
        prisma.ticket.groupBy({ by: ["status"], where, _count: true }),
        prisma.ticket.groupBy({ by: ["priority"], where, _count: true })
      ]);
      const open = byStatus.filter((r) => !CLOSED_TICKET.has(String(r.status))).reduce((sum, r) => sum + r._count, 0);
      return (
        // "Unresolved", not "Open": it includes IN_PROGRESS and IN_REVIEW, and labelled "Open" it
        // was drawn next to the OPEN status bar with a different number.
        `Unresolved (every status except RESOLVED and CLOSED): ${open}\n` +
        `By status: ${byStatus.map((r) => `${r.status}=${r._count}`).join(", ")}\n` +
        `By priority: ${byPriority.map((r) => `${r.priority}=${r._count}`).join(", ")}`
      );
    }
  },
  {
    name: "ticket_trend",
    group: "Tickets",
    description:
      "Tickets created and resolved per calendar month (UTC) over the last N months, across the person's accessible projects. Use for any trend, month-by-month or over-time question about tickets.",
    args: '{ "months"?: number }',
    run: async (args, ctx) => {
      const months = Math.min(Math.max(Math.trunc(Number(args.months)) || 6, 1), 24);
      const now = new Date();
      const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - (months - 1), 1));
      const rows = await prisma.ticket.findMany({
        where: {
          deletedAt: null,
          ...(await scopeWhere(ctx)),
          OR: [{ createdAt: { gte: start } }, { resolvedAt: { gte: start } }, { closedAt: { gte: start } }]
        },
        select: { createdAt: true, resolvedAt: true, closedAt: true }
      });
      const key = (d: Date) => `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
      const buckets = new Map<string, { created: number; resolved: number }>();
      for (let i = 0; i < months; i++) {
        buckets.set(key(new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + i, 1))), { created: 0, resolved: 0 });
      }
      for (const r of rows) {
        const created = buckets.get(key(r.createdAt));
        if (created && r.createdAt >= start) created.created++;
        // A ticket counts as resolved once, in the month it first reached RESOLVED or CLOSED.
        const doneAt = r.resolvedAt ?? r.closedAt;
        const done = doneAt && doneAt >= start ? buckets.get(key(doneAt)) : undefined;
        if (done) done.resolved++;
      }
      return (
        `Tickets per month (UTC), last ${months} months, oldest first:\n` +
        [...buckets].map(([m, b]) => `${m}: created=${b.created} resolved=${b.resolved}`).join("\n")
      );
    }
  },
  {
    name: "list_changes",
    group: "Change management",
    description: "Change requests, optionally by state or risk level. The tool for specific changes — 'which changes are scheduled', 'show high-risk changes'.",
    args: '{ "state"?: string, "riskLevel"?: string, "limit"?: number }',
    run: async (args, ctx) => {
      const scope = await ticketProjectScope(ctx.req);
      const rows = await prisma.changeRequest.findMany({
        where: {
          ...(scope.unrestricted ? {} : { ticket: { projectId: { in: scope.projectIds } } }),
          ...(typeof args.state === "string" && args.state ? { state: args.state as never } : {}),
          ...(typeof args.riskLevel === "string" && args.riskLevel ? { riskLevel: args.riskLevel as never } : {})
        },
        select: {
          changeKey: true, state: true, riskLevel: true, riskScore: true, changeKind: true, environment: true,
          plannedStart: true, outcome: true, ticket: { select: { title: true } }
        },
        orderBy: { createdAt: "desc" },
        take: Math.min(Number(args.limit) || 15, 30)
      });
      if (rows.length === 0) return "No changes matched.";
      return clip(
        rows
          .map(
            (c) =>
              `[${c.changeKey}] (${c.state}, ${c.riskLevel} ${c.riskScore}/100, ${c.changeKind}, ${c.environment}) ${c.ticket.title}` +
              (c.plannedStart ? ` — window ${c.plannedStart.toISOString().slice(0, 16).replace("T", " ")}` : "") +
              (c.outcome ? ` — outcome ${c.outcome}` : "")
          )
          .join("\n")
      );
    }
  },
  {
    name: "change_metrics",
    group: "Change management",
    description: "Change counts by state and risk, plus how many are in flight. The tool for 'how many changes', 'risk spread', 'what is in flight'.",
    args: "{}",
    run: async (_args, ctx) => {
      const scope = await ticketProjectScope(ctx.req);
      const where = scope.unrestricted ? {} : { ticket: { projectId: { in: scope.projectIds } } };
      const [byState, byRisk] = await Promise.all([
        prisma.changeRequest.groupBy({ by: ["state"], where, _count: true }),
        prisma.changeRequest.groupBy({ by: ["riskLevel"], where, _count: true })
      ]);
      const resting = new Set(["DRAFT", "CLOSED", "REJECTED", "CANCELLED"]);
      const inFlight = byState.filter((r) => !resting.has(String(r.state))).reduce((sum, r) => sum + r._count, 0);
      return (
        `In flight: ${inFlight}\n` +
        `By state: ${byState.map((r) => `${r.state}=${r._count}`).join(", ") || "none"}\n` +
        `By risk: ${byRisk.map((r) => `${r.riskLevel}=${r._count}`).join(", ") || "none"}`
      );
    }
  },
  {
    name: "change_trend",
    group: "Change management",
    description:
      "Change requests raised and closed per calendar month (UTC) over the last N months, across the person's accessible projects. Use for any trend, month-by-month or over-time question about changes.",
    args: '{ "months"?: number }',
    run: async (args, ctx) => {
      const months = Math.min(Math.max(Math.trunc(Number(args.months)) || 6, 1), 24);
      const now = new Date();
      const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - (months - 1), 1));
      const scope = await ticketProjectScope(ctx.req);
      const rows = await prisma.changeRequest.findMany({
        where: {
          ...(scope.unrestricted ? {} : { ticket: { projectId: { in: scope.projectIds } } }),
          OR: [{ createdAt: { gte: start } }, { closedAt: { gte: start } }]
        },
        select: { createdAt: true, closedAt: true }
      });
      const buckets = new Map<string, { raised: number; closed: number }>();
      for (let i = 0; i < months; i++) buckets.set(monthKey(new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + i, 1))), { raised: 0, closed: 0 });
      for (const r of rows) {
        const raised = r.createdAt >= start ? buckets.get(monthKey(r.createdAt)) : undefined;
        if (raised) raised.raised++;
        const closed = r.closedAt && r.closedAt >= start ? buckets.get(monthKey(r.closedAt)) : undefined;
        if (closed) closed.closed++;
      }
      const labels = [...buckets.keys()];
      return (
        `Changes per month (UTC), last ${months} months, oldest first:\n` +
        [...buckets].map(([m, b]) => `${m}: raised=${b.raised} closed=${b.closed}`).join("\n") +
        `\nRaised — ${chartArrays(labels, [...buckets.values()].map((b) => b.raised))}` +
        `\nClosed — ${chartArrays(labels, [...buckets.values()].map((b) => b.closed))}`
      );
    }
  },
  {
    name: "my_timesheets",
    group: "Timesheets",
    description: "The asking person's OWN recent timesheet entries (default: the last 14 days). The tool for 'my hours this week', 'where did my time go'. Dates are YYYY-MM-DD.",
    args: '{ "from"?: string, "to"?: string }',
    run: async (args, ctx) => {
      const from = typeof args.from === "string" && args.from ? new Date(args.from) : new Date(Date.now() - 14 * 86_400_000);
      const to = typeof args.to === "string" && args.to ? new Date(args.to) : new Date();
      // A bad date would otherwise reach Prisma as Invalid Date and come back as a stack trace.
      if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime())) {
        return "Invalid dates — use YYYY-MM-DD, for example { \"from\": \"2026-01-01\", \"to\": \"2026-01-14\" }.";
      }
      if (from > to) return "The from date is after the to date — swap them and ask again.";
      const rows = await prisma.timesheet.findMany({
        where: { userId: ctx.req.user.id, deletedAt: null, workDate: { gte: from, lte: to } },
        select: { workDate: true, totalHours: true, status: true, activityType: true, project: { select: { code: true } } },
        orderBy: { workDate: "desc" },
        take: 60
      });
      if (rows.length === 0) return "No entries in that range.";
      const total = rows.reduce((sum, r) => sum + Number(r.totalHours ?? 0), 0);
      return clip(
        `${rows.length} entries, ${total.toFixed(1)}h total (${from.toISOString().slice(0, 10)} to ${to.toISOString().slice(0, 10)}):\n` +
          rows.map((r) => `${r.workDate.toISOString().slice(0, 10)} ${r.project?.code ?? "—"} ${Number(r.totalHours).toFixed(1)}h ${r.activityType} (${r.status})`).join("\n")
      );
    }
  },
  {
    name: "timesheet_stats",
    group: "Timesheets",
    description:
      "Counts and hours BY STATUS — approved, pending, draft, rejected. The asking person's own by default; scope 'workspace' needs the reports permission. This is the tool for 'how many entries are approved', 'hours pending approval', 'my rejected entries'.",
    args: '{ "scope"?: "mine" | "workspace", "from"?: "YYYY-MM-DD", "to"?: "YYYY-MM-DD" }',
    run: async (args, ctx) => {
      const workspace = args.scope === "workspace";
      if (workspace && !ctx.req.user.permissions.includes(permissions.REPORTS_VIEW)) {
        return "Not permitted: workspace-wide figures need the reports permission the asking person does not hold. Their OWN figures are available with scope 'mine'.";
      }
      const from = typeof args.from === "string" && args.from ? new Date(args.from) : null;
      const to = typeof args.to === "string" && args.to ? new Date(args.to) : null;
      if ((from && Number.isNaN(from.getTime())) || (to && Number.isNaN(to.getTime()))) {
        return "Invalid dates — use YYYY-MM-DD.";
      }
      const rows = await prisma.timesheet.groupBy({
        by: ["status"],
        where: {
          deletedAt: null,
          ...(workspace ? {} : { userId: ctx.req.user.id }),
          ...(from || to ? { workDate: { ...(from ? { gte: from } : {}), ...(to ? { lte: to } : {}) } } : {})
        },
        _count: true,
        _sum: { totalHours: true }
      });
      if (rows.length === 0) return "No entries matched.";
      const scopeLabel = workspace ? "workspace-wide" : "the asking person's own entries";
      const range = from || to ? ` (${from ? from.toISOString().slice(0, 10) : "start"} to ${to ? to.toISOString().slice(0, 10) : "now"})` : " (all time)";
      const lines = rows.map((r) => `${r.status}: ${r._count} entries, ${Number(r._sum.totalHours ?? 0).toFixed(1)}h`);
      return `By status, ${scopeLabel}${range}:` + String.fromCharCode(10) + lines.join(String.fromCharCode(10));
    }
  },
  {
    name: "timesheet_report",
    group: "Timesheets",
    access: { permission: permissions.REPORTS_VIEW },
    description: "Workspace-wide approved-hours totals by project over a range. The tool for 'hours by project', 'where is the team's time going'. Needs the reports permission.",
    args: '{ "from": string, "to": string }',
    run: async (args, ctx) => {
      // Answered as data, not thrown: "you cannot see this" is the correct ANSWER for somebody
      // without the permission, and the model should say it rather than the request failing.
      if (!ctx.req.user.permissions.includes(permissions.REPORTS_VIEW)) {
        return "Not permitted: the asking person does not hold the reports permission, so workspace-wide hours are not visible to them.";
      }
      const from = new Date(String(args.from ?? ""));
      const to = new Date(String(args.to ?? ""));
      if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime())) return "Invalid dates — use YYYY-MM-DD.";
      const rows = await prisma.timesheet.groupBy({
        by: ["projectId"],
        where: { deletedAt: null, status: "APPROVED", workDate: { gte: from, lte: to } },
        _sum: { totalHours: true }
      });
      if (rows.length === 0) return "No approved hours in that range.";
      const projects = await prisma.project.findMany({
        where: { id: { in: rows.map((r) => r.projectId).filter((id): id is string => Boolean(id)) } },
        select: { id: true, code: true, name: true }
      });
      const nameOf = new Map(projects.map((p) => [p.id, `${p.code} (${p.name})`]));
      return clip(
        rows
          .sort((a, b) => Number(b._sum.totalHours ?? 0) - Number(a._sum.totalHours ?? 0))
          .map((r) => `${nameOf.get(r.projectId ?? "") ?? "Unknown"}: ${Number(r._sum.totalHours ?? 0).toFixed(1)}h approved`)
          .join("\n")
      );
    }
  },
  {
    name: "timesheet_breakdown",
    group: "Timesheets",
    access: { permission: permissions.REPORTS_VIEW },
    description:
      "Workspace hours over a date range grouped by user, project, activity, month or week — the Reports page's grouped report, all statuses, optionally one project by code. Returns chart-ready labels=[…] values=[…]. The tool for 'hours by project this month as a chart', 'hours per person', 'hours by activity', 'monthly hours'. Needs the reports permission.",
    args: '{ "from": "YYYY-MM-DD", "to": "YYYY-MM-DD", "groupBy"?: "user" | "project" | "activity" | "month" | "week", "projectCode"?: string }',
    run: async (args, ctx) => {
      // Same gate as GET /reports/timesheets, answered as data.
      if (!ctx.req.user.permissions.includes(permissions.REPORTS_VIEW)) {
        return "Not permitted: the asking person does not hold the reports permission, so workspace-wide hours are not visible to them. my_hours_trend covers their own hours.";
      }
      const range = breakdownRange(args);
      if (typeof range === "string") return range;
      const { from, to } = range;
      const groupBy = BREAKDOWN_GROUPS.includes(args.groupBy as GroupByKey) ? (args.groupBy as GroupByKey) : "project";
      let projectId: string | undefined;
      const code = typeof args.projectCode === "string" ? args.projectCode.trim() : "";
      if (code) {
        const project = await prisma.project.findFirst({ where: { code, deletedAt: null }, select: { id: true } });
        if (!project) return `No project with code ${code}.`;
        projectId = project.id;
      }
      const report = await buildTimesheetReport({ from, to, projectId }, groupBy);
      const onProject = code ? ", project " + code : "";
      if (report.totals.entries === 0) return `No timesheet entries from ${from} to ${to}${onProject}.`;
      const top = report.groups.slice(0, 20);
      return clip(
        `Hours by ${groupBy}, ${from} to ${to}${onProject}, all statuses: ${report.totals.hours}h over ${report.totals.entries} entries, ${report.totals.people} people` +
          (report.truncated ? " (row cap reached — totals cover the newest rows only)" : "") +
          "\n" +
          top.map((g) => `${g.label}: ${g.hours}h (${g.entries} entries)`).join("\n") +
          (report.groups.length > top.length ? `\n…and ${report.groups.length - top.length} more groups` : "") +
          `\n${chartArrays(top.map((g) => g.label), top.map((g) => g.hours))}`
      );
    }
  },
  {
    name: "my_hours_trend",
    group: "Timesheets",
    description:
      "The asking person's OWN logged hours (submitted + approved) per week or per month over the last N months, zero-filled. Returns chart-ready labels=[…] values=[…]. The tool for 'my hours trend', 'my hours per month/week as a chart'.",
    args: '{ "months"?: number, "by"?: "week" | "month" }',
    run: async (args, ctx) => {
      const months = Math.min(Math.max(Math.trunc(Number(args.months)) || 6, 1), 12);
      const by = args.by === "week" ? "week" : "month";
      const now = new Date();
      const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - (months - 1), 1));
      const end = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
      const rows = await prisma.timesheet.findMany({
        where: { userId: ctx.req.user.id, deletedAt: null, ...LOGGED_HOURS_WHERE, workDate: { gte: start, lte: end } },
        select: { workDate: true, totalHours: true }
      });
      const key = by === "week" ? weekKey : monthKey;
      const buckets = new Map<string, number>();
      // Zero-filled, oldest first, so a chart has no gaps that read as missing data.
      if (by === "month") for (let i = 0; i < months; i++) buckets.set(monthKey(new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + i, 1))), 0);
      else for (let t = Date.parse(weekKey(start)); t <= end.getTime(); t += 7 * 86_400_000) buckets.set(new Date(t).toISOString().slice(0, 10), 0);
      for (const r of rows) {
        const k = key(r.workDate);
        if (buckets.has(k)) buckets.set(k, (buckets.get(k) ?? 0) + Number(r.totalHours ?? 0));
      }
      const labels = [...buckets.keys()];
      const values = [...buckets.values()].map((h) => Math.round(h * 10) / 10);
      return clip(
        `Your logged hours (submitted + approved) per ${by}${by === "week" ? " (week starting Monday)" : ""}, ${start.toISOString().slice(0, 10)} to ${end.toISOString().slice(0, 10)}, total ${Math.round(values.reduce((s, v) => s + v, 0) * 10) / 10}h:\n` +
          labels.map((l, i) => `${l}: ${values[i]}h`).join("\n") +
          `\n${chartArrays(labels, values)}`
      );
    }
  },
  {
    name: "list_projects",
    group: "Projects",
    description: "Projects with their codes, modules and submodules. The tool for any question about project structure, module counts or submodule counts — and for finding a code before logging time.",
    args: "{}",
    run: async (_args, ctx) => {
      const scope = await ticketProjectScope(ctx.req);
      const rows = await prisma.project.findMany({
        where: { deletedAt: null, ...(scope.unrestricted ? {} : { id: { in: scope.projectIds } }) },
        // Submodules included: "how many submodules does X have" was asked in the field and
        // declined, because the hierarchy stopped one level short of what the schema holds.
        select: { code: true, name: true, modules: { take: 30, select: { name: true, submodules: { take: 20, select: { name: true } } } } },
        orderBy: { code: "asc" },
        take: 40
      });
      if (rows.length === 0) return "No accessible projects.";
      return clip(
        rows
          .map((r) => {
            const modules = r.modules
              .map((m) => (m.submodules.length ? `${m.name} [${m.submodules.map((sub) => sub.name).join("; ")}]` : m.name))
              .join(", ");
            return `${r.code} — ${r.name} (modules: ${modules || "none"})`;
          })
          .join(String.fromCharCode(10))
      );
    }
  },
  {
    name: "find_people",
    group: "People",
    description:
      "The people the asking person can already see: those who can manage users get the whole directory; everyone else gets themselves, their manager, and their direct reports. The tool for 'who is X', 'who reports to whom'. Names, roles, designations.",
    args: '{ "query"?: string }',
    run: async (args, ctx) => {
      const query = typeof args.query === "string" ? args.query.trim() : "";
      // The same line the app draws elsewhere: /api/users needs the manage permission (checked as a
      // PERMISSION, like user.controller.ts — a role name says nothing about a customised role), and
      // the org chart shows everyone else their own subtree. A chat tool must not out-see the pages.
      const privileged = ctx.req.user.permissions.includes(permissions.USERS_MANAGE);
      const where = privileged
        ? { deletedAt: null, ...PERSON_WHERE, ...(query ? { name: { contains: query } } : {}) }
        : {
            deletedAt: null,
            ...PERSON_WHERE,
            OR: [{ id: ctx.req.user.id }, { managerId: ctx.req.user.id }, { reports: { some: { id: ctx.req.user.id } } }],
            ...(query ? { name: { contains: query } } : {})
          };
      const rows = await prisma.user.findMany({
        where,
        select: { name: true, designation: true, role: { select: { name: true } }, manager: { select: { name: true } } },
        orderBy: { name: "asc" },
        take: 30
      });
      if (rows.length === 0) {
        return privileged
          ? "Nobody matched."
          : "Nobody matched within the people visible to the asking person (themselves, their manager, their reports). The full directory needs the manage-users permission.";
      }
      return clip(
        rows
          .map((u) => `${u.name} — ${u.role.name}${u.designation ? `, ${u.designation}` : ""}${u.manager ? ` (manager: ${u.manager.name})` : ""}`)
          .join(String.fromCharCode(10))
      );
    }
  },
  {
    name: "goals_overview",
    description: "Goals and OKRs with their status and progress. The tool for 'how are our goals tracking'.",
    args: "{}",
    group: "Goals",
    run: async (_args, ctx) => {
      // The same gate as the Goals pages (goal.controller.ts): switched off or not in the plan means
      // no goals data, answered as DATA so the model relays it rather than the step failing.
      try {
        await assertGoalsEnabled();
      } catch (error) {
        return `Goals are not available: ${(error as Error).message}`;
      }
      const rows = await prisma.goal.findMany({
        where: { deletedAt: null, ...(await goalWhere(ctx.req.user)) },
        select: { title: true, status: true, targetValue: true, unit: true, manualProgressPct: true, owner: { select: { name: true } }, endDate: true },
        orderBy: { createdAt: "desc" },
        take: 25
      });
      if (rows.length === 0) return "No goals defined.";
      return clip(
        rows
          .map((g) => {
            // Progress is either hand-entered or derived from links; there is no single stored
            // percentage, so a manual figure is reported as one and everything else as its target.
            const progress =
              g.manualProgressPct !== null
                ? ` ${g.manualProgressPct}%`
                : g.targetValue
                  ? ` target ${Number(g.targetValue)}${g.unit ?? ""}`
                  : "";
            return `${g.title} (${g.status}${progress})${g.owner ? ` — ${g.owner.name}` : ""}${g.endDate ? `, due ${g.endDate.toISOString().slice(0, 10)}` : ""}`;
          })
          .join(String.fromCharCode(10))
      );
    }
  },
  {
    name: "list_agents",
    group: "Automation",
    // The Agents page needs tickets:view (agent.controller.ts); the chat must not out-see it.
    access: { permission: permissions.TICKETS_VIEW },
    description: "The AI teammate roster — each agent's name and what it owns.",
    args: "{}",
    run: async () => {
      const rows = await prisma.agentProfile.findMany({
        where: { deletedAt: null },
        select: { name: true, emoji: true, enabled: true, capabilities: true },
        take: 30
      });
      if (rows.length === 0) return "No agents configured.";
      const lines = rows.map(
        (a) => `${a.emoji} ${a.name} (${a.enabled ? "on" : "off"}): ${Array.isArray(a.capabilities) ? (a.capabilities as string[]).join(", ") : "no capabilities"}`
      );
      return clip(lines.join("\n"));
    }
  },
  {
    name: "list_workflows",
    group: "Automation",
    // Workflow Studio's list needs tickets:view (automation-flow.controller.ts).
    access: { permission: permissions.TICKETS_VIEW },
    description: "Workflow Studio flows — name, trigger, and whether each is switched on.",
    args: "{}",
    run: async () => {
      const rows = await prisma.automationFlow.findMany({
        where: { deletedAt: null },
        select: { name: true, emoji: true, trigger: true, triggerConfig: true, enabled: true },
        take: 30
      });
      if (rows.length === 0) return "No workflows built yet.";
      return clip(
        rows
          .map((f) => {
            const config = f.triggerConfig as { event?: string; cron?: string };
            const trigger = f.trigger === "EVENT" ? `on ${config.event ?? "an event"}` : f.trigger === "SCHEDULE" ? `cron ${config.cron ?? ""}` : f.trigger.toLowerCase();
            return `${f.emoji} ${f.name} (${f.enabled ? "on" : "off"}) — ${trigger}`;
          })
          .join("\n")
      );
    }
  },
  {
    name: "help_articles",
    group: "Help",
    description:
      "How to USE this application — SOPs, flows and setup guides. The tool for 'how do I', 'where is', 'how to raise/approve/configure' questions. Returns steps and a link to the in-app manual.",
    args: '{ "query": string, "limit"?: number }',
    run: async (args, ctx) => {
      /*
       * THE SAME ARTICLES THE HELP PAGE RENDERS, through the same role and module filter — @timesheet/shared
       * owns both, which is what makes the page and the assistant incapable of giving different
       * steps. No Prisma here: the manual is data, not workspace rows.
       *
       * Role courtesy, not security: hiding the super-admin SOPs from an employee's answers keeps
       * the assistant from prescribing screens their sidebar does not have. The screens themselves
       * enforce access.
       */
      const role = ctx.req.user.role as RoleName;
      const matches = searchHelpArticles(String(args.query ?? ""), role, await helpModulesFor(ctx.req.user)).slice(0, Math.min(Number(args.limit) || 3, 5));
      if (matches.length === 0) {
        return "No help articles matched for this person's role. Answer from what you know of the product, and say which role the task may need.";
      }
      return clip(
        matches
          .map((a) =>
            [
              `## ${a.title} (${a.category})`,
              `Where: ${a.where}`,
              `When: ${a.when}`,
              `Steps:`,
              ...a.steps.map((step, i) => `${i + 1}. ${step}`),
              a.notes ? `Note: ${a.notes}` : "",
              a.screenshot ? "Screenshot: shown on the manual page." : "",
              `Full article: /app/help#${a.id}`
            ]
              .filter(Boolean)
              .join("\n")
          )
          .join("\n\n")
      );
    }
  }
];

/**
 * The whole read surface: project-scoped tools first, operational ones after.
 *
 * Concatenated rather than merged by hand so the two files stay independently reviewable — the
 * question "which tools reach past the asking person's projects" is answered by which FILE a tool is
 * in, not by reading every entry.
 */
// 7.0.0: the leave reads are self- or team-scoped inside their own run (ai-chat-leave-tools.ts).
// Round B: attendance, approvals and team reads, each through its page's own service.
export const AI_CHAT_TOOLS: ReadonlyArray<AiChatTool> = [...EVERYDAY_TOOLS, ...AI_CHAT_ENTITY_TOOLS, ...AI_CHAT_DOC_TOOLS, ...AI_CHAT_LEAVE_TOOLS, ...AI_CHAT_PEOPLE_TOOLS, ...AI_CHAT_SELF_TOOLS, ...AI_CHAT_PLAN_TOOLS, ...AI_CHAT_ADMIN_TOOLS];

export function findAiChatTool(name: string) {
  return AI_CHAT_TOOLS.find((t) => t.name === name);
}
