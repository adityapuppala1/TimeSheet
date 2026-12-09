/**
 * Ask AI's planning reads (round C): sprint status, the portfolio roll-up, the workload board and a
 * goal's check-in trend.
 *
 * READS ONLY, like every tool in ai-chat-tools.ts. EACH ONE REUSES ITS SCREEN'S OWN GATE AND SCOPE,
 * so the chat can never out-see the page:
 *   - sprint_status    → assertSprintsEnabled + ticketProjectScope (sprint.controller.ts), and the
 *                        Sprint page's burndown through sprintBurndownFor; access tickets:view;
 *   - portfolio_rollup → buildPortfolioRollup (GET /portfolios/rollup); access reports:view. Money
 *                        only at the aggregate the Portfolio page shows (budget, burn, burn %,
 *                        forecast) — never a rate, a salary or a per-entry amount;
 *   - workload         → assertResourcesEnabled + loadWorkload (GET /resources/workload); access
 *                        resources:manage. Names and hours only — never an email;
 *   - goal_trend       → assertGoalsEnabled (goal.controller.ts) and the goal's progress overrides
 *                        — the only history a goal keeps. The override note is never repeated.
 * Module off (or a role the page refuses) answers as DATA, never a throw.
 */
import { permissions } from "@timesheet/shared";
import { prisma } from "../config/prisma.js";
import { clip } from "./ai-chat-clip.js";
import { gated, isRefused } from "./ai-chat-people-tools.js";
import type { AiChatTool, AiChatToolContext } from "./ai-chat-tools.js";
import { assertGoalsEnabled, assertResourcesEnabled, assertSprintsEnabled } from "./planning.service.js";
import { dayKey, toDay } from "./plan-schedule.service.js";
import { buildPortfolioRollup } from "./portfolio-rollup.service.js";
import { sprintBurndownFor } from "./sprint-burndown.service.js";
import { ticketProjectScope } from "./ticket.service.js";
import { loadWorkload } from "./workload.service.js";
import { platformToday } from "../utils/date-window.js";

const NL = "\n";
const ISO = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 86_400_000;
const DONE = new Set(["RESOLVED", "CLOSED"]);
const MAX_WORKLOAD_DAYS = 93;

const series = (labels: string[], values: number[]) => `labels=${JSON.stringify(labels)} values=${JSON.stringify(values)}`;
const one = (n: number) => Math.round(n * 10) / 10;
const text = (v: unknown) => (typeof v === "string" ? v.trim() : "");

/** Pure: workload's window. Default: the current calendar week, Monday to Sunday. */
export function workloadRange(args: Record<string, unknown>, today: Date): { from: string; to: string } | string {
  const monday = new Date(today.getTime() - ((today.getUTCDay() + 6) % 7) * DAY_MS);
  const valid = (v: string) => ISO.test(v) && !Number.isNaN(Date.parse(v));
  const from = text(args.from) || dayKey(monday);
  if (!valid(from)) return "Invalid dates — use YYYY-MM-DD.";
  const to = text(args.to) || dayKey(new Date(Date.parse(`${from}T00:00:00Z`) + 6 * DAY_MS));
  if (!valid(to)) return "Invalid dates — use YYYY-MM-DD.";
  if (from > to) return "The from date is after the to date — swap them and ask again.";
  if ((Date.parse(to) - Date.parse(from)) / DAY_MS + 1 > MAX_WORKLOAD_DAYS) return `Ask for at most ${MAX_WORKLOAD_DAYS} days at a time.`;
  return { from, to };
}

type SprintRow = { id: string; name: string; goal: string | null; status: string; startDate: Date; endDate: Date; project: { code: string } };

/** The sprints sprint_status reports: a named one, else every ACTIVE one in scope, else the last completed. */
async function pickSprints(name: string, projectWhere: object): Promise<{ rows: SprintRow[]; note: string }> {
  const select = { id: true, name: true, goal: true, status: true, startDate: true, endDate: true, project: { select: { code: true } } } as const;
  if (name) {
    const rows = await prisma.sprint.findMany({ where: { ...projectWhere, name: { contains: name } }, select, orderBy: [{ startDate: "desc" }, { id: "asc" }], take: 3 });
    return { rows, note: rows.length ? "" : `No sprint named like "${name}" in the projects you can see.` };
  }
  const active = await prisma.sprint.findMany({ where: { ...projectWhere, status: "ACTIVE" }, select, orderBy: [{ startDate: "desc" }, { id: "asc" }], take: 3 });
  if (active.length) return { rows: active, note: "" };
  const last = await prisma.sprint.findMany({ where: { ...projectWhere, status: "COMPLETED" }, select, orderBy: [{ endDate: "desc" }, { id: "asc" }], take: 1 });
  return { rows: last, note: last.length ? "No sprint is active right now; the most recently completed one:" : "No active or completed sprints in the projects you can see." };
}

async function sprintBlock(s: SprintRow, ctx: AiChatToolContext, scopeWhere: object): Promise<string> {
  const tickets = await prisma.ticket.findMany({ where: { sprintId: s.id, deletedAt: null, ...scopeWhere }, select: { status: true, storyPoints: true } });
  const pts = (t: { storyPoints: unknown }) => (t.storyPoints === null ? 0 : Number(t.storyPoints));
  const done = tickets.filter((t) => DONE.has(t.status));
  const open = tickets.length - done.length;
  const committedPts = one(tickets.reduce((sum, t) => sum + pts(t), 0));
  const donePts = one(done.reduce((sum, t) => sum + pts(t), 0));
  const bd = await sprintBurndownFor({ user: ctx.req.user }, s);
  // Only days that have happened: the burndown carries null for the future, and does not forecast.
  const past = bd.points.filter((p) => p.remainingPoints !== null);
  const byPoints = committedPts > 0;
  const values = past.map((p) => (byPoints ? p.remainingPoints : p.remainingCount) ?? 0);
  const carry =
    s.status === "COMPLETED"
      ? `Unfinished at close (carry-over): ${open} ticket(s)`
      : `Still open (would carry over if the sprint ended now): ${open} ticket(s)`;
  return [
    `${s.project.code} · ${s.name} (${s.status}) ${dayKey(s.startDate)} to ${dayKey(s.endDate)}`,
    `Goal: ${s.goal?.trim() || "none set"}`,
    `Committed: ${tickets.length} ticket(s), ${committedPts} point(s) · Done: ${done.length} ticket(s), ${donePts} point(s)`,
    carry,
    `Burndown (remaining ${byPoints ? "points" : "tickets"} per day, ideal from ${one(bd.points[0]?.idealPoints ?? 0)} points) — ${series(past.map((p) => p.date), values)}`
  ].join(NL);
}

type RollupProject = Awaited<ReturnType<typeof buildPortfolioRollup>>["projects"][number];

/** 2 = over budget, 1 = at risk of going over, 0 = neither (or no budget). */
function overness(p: RollupProject): 0 | 1 | 2 {
  if (p.budget !== null && p.burn > p.budget) return 2;
  return p.overBudgetRisk ? 1 : 0;
}
const FLAGS = ["", " · AT RISK of going over", " · OVER BUDGET"] as const;

function moneyText(p: RollupProject): string {
  if (p.budget === null) return "no budget set";
  const pct = p.burnPct === null ? "" : ` (${p.burnPct}%)`;
  const forecast = p.forecastAtCompletion === null ? "" : ` · forecast at completion ${p.forecastAtCompletion} ${p.currency}`;
  const flag = FLAGS[overness(p)];
  return `budget ${p.budget} ${p.currency} · burn ${p.burn} ${p.currency}${pct}${forecast}${flag}`;
}



export const AI_CHAT_PLAN_TOOLS: ReadonlyArray<AiChatTool> = [
  {
    name: "sprint_status",
    group: "Planning",
    access: { permission: permissions.TICKETS_VIEW },
    description:
      "The current (active) sprint, or one named sprint, in the projects the asker can see: goal, dates, committed vs done tickets and points, what is still open / carried over, and the burndown series (labels=dates values=remaining). The tool for 'how is the current sprint going', 'sprint progress', 'burndown'.",
    args: '{ "sprint"?: string }',
    run: async (args, ctx) => {
      const on = await gated(assertSprintsEnabled);
      if (isRefused(on)) return `Sprints are not available: ${on.refused}`;
      const scope = await ticketProjectScope(ctx.req);
      const scopeWhere = scope.unrestricted ? {} : { projectId: { in: scope.projectIds } };
      const { rows, note } = await pickSprints(text(args.sprint), scopeWhere);
      if (rows.length === 0) return note;
      const blocks: string[] = [];
      for (const s of rows) blocks.push(await sprintBlock(s, ctx, scopeWhere));
      return clip((note ? note + NL : "") + blocks.join(NL + NL));
    }
  },
  {
    name: "portfolio_rollup",
    group: "Planning",
    access: { permission: permissions.REPORTS_VIEW },
    description:
      "Per project (the Portfolio page's roll-up, in the asker's project scope): progress %, planned (estimated) vs logged hours, and — where a budget is set — budget, burn, burn % and forecast at completion, flagged OVER BUDGET or AT RISK. Aggregate money only, never rates. The tool for 'which projects are over budget', 'portfolio status', 'budget burn'.",
    args: '{ "project"?: string }',
    run: async (args, ctx) => {
      const rollup = await gated(() => buildPortfolioRollup({ user: ctx.req.user }));
      if (isRefused(rollup)) return `The portfolio is not available: ${rollup.refused}`;
      const q = text(args.project).toLowerCase();
      const rows = rollup.projects
        .filter((p) => !q || p.code.toLowerCase().includes(q) || p.name.toLowerCase().includes(q))
        .sort((a, b) => overness(b) - overness(a) || (b.burnPct ?? -1) - (a.burnPct ?? -1) || a.code.localeCompare(b.code))
        .slice(0, 30);
      if (rows.length === 0) return q ? `No project matching "${args.project}" in your scope.` : "No projects in your scope.";
      const over = rows.filter((p) => overness(p) === 2).length;
      const risk = rows.filter((p) => overness(p) === 1).length;
      return clip(
        `${rows.length} project(s): ${over} over budget, ${risk} at risk.${NL}` +
          rows
            .map((p) => `${p.code} ${p.name} (${p.status}): ${p.progressPct}% done · planned ${p.plannedHours}h vs logged ${p.loggedHours}h · ${moneyText(p)}`)
            .join(NL) +
          `${NL}Logged hours — ${series(rows.map((p) => p.code), rows.map((p) => p.loggedHours))}`
      );
    }
  },
  {
    name: "workload",
    group: "Planning",
    access: { permission: permissions.RESOURCES_MANAGE },
    description:
      "The workload board: per person, capacity vs booked hours and allocation % over a window, flagged OVERLOADED when any week is over capacity. Default: the current calendar week (Monday to Sunday); for 'next week' pass next Monday to Sunday. The tool for 'who is overloaded', 'team capacity', 'who has room'.",
    args: '{ "from"?: "YYYY-MM-DD", "to"?: "YYYY-MM-DD" }',
    run: async (args) => {
      const range = workloadRange(args, platformToday());
      if (typeof range === "string") return range;
      const on = await gated(assertResourcesEnabled);
      if (isRefused(on)) return `Resource management is not available: ${on.refused}`;
      const { rows } = await loadWorkload({ from: toDay(range.from), to: toDay(range.to), granularity: "week" });
      if (rows.length === 0) return `No people on the workload board for ${range.from} to ${range.to}.`;
      const sorted = [...rows].sort((a, b) => (b.totals.allocationPct ?? -1) - (a.totals.allocationPct ?? -1) || a.person.name.localeCompare(b.person.name));
      const over = sorted.filter((r) => r.totals.overAllocatedBuckets > 0);
      const top = sorted.slice(0, 40);
      return clip(
        `Workload ${range.from} to ${range.to}: ${rows.length} people, ${over.length} overloaded.${NL}` +
          top
            .map((r) => {
              const pct = r.totals.allocationPct === null ? "n/a" : r.totals.allocationPct + "%";
              const flag = r.totals.overAllocatedBuckets > 0 ? ` · OVERLOADED in ${r.totals.overAllocatedBuckets} week(s)` : "";
              return `${r.person.name}: booked ${one(r.totals.bookedHours)}h of ${one(r.totals.capacityHours)}h capacity (${pct}) · logged ${one(r.totals.loggedHours)}h${flag}`;
            })
            .join(NL) +
          `${NL}Allocation % — ${series(top.map((r) => r.person.name), top.map((r) => r.totals.allocationPct ?? 0))}`
      );
    }
  },
  {
    name: "goal_trend",
    group: "Goals",
    description:
      "One goal's progress over time from its recorded check-ins (each stated progress % with the measured % at that moment), as labels=dates values=progress. Without a goal name: the goals that have check-in history. The tool for 'how has goal X progressed', 'goal trend'.",
    args: '{ "goal"?: string }',
    run: async (args) => {
      const on = await gated(assertGoalsEnabled);
      if (isRefused(on)) return `Goals are not available: ${on.refused}`;
      const q = text(args.goal);
      const goals = await prisma.goal.findMany({
        where: { deletedAt: null, ...(q ? { title: { contains: q } } : { overrides: { some: {} } }) },
        select: {
          title: true,
          status: true,
          // Never `note`: the check-in's free text is not repeated.
          overrides: { select: { progressPct: true, measuredPct: true, createdAt: true }, orderBy: [{ createdAt: "asc" }, { id: "asc" }], take: 60 }
        },
        orderBy: [{ createdAt: "desc" }, { id: "asc" }],
        take: q ? 1 : 5
      });
      if (goals.length === 0) return q ? `No goal titled like "${q}".` : "No goal has check-in history yet — progress history is recorded only when someone states a goal's progress.";
      return clip(
        goals
          .map((g) => {
            if (g.overrides.length === 0) return `${g.title} (${g.status}): no check-in history recorded — the current progress is on the Goals page.`;
            const lines = g.overrides.map((o) => `${dayKey(o.createdAt)}: stated ${o.progressPct}%` + (o.measuredPct === null ? "" : ` (measured ${o.measuredPct}%)`));
            return `${g.title} (${g.status}), ${g.overrides.length} check-in(s):${NL}${lines.join(NL)}${NL}Progress — ${series(g.overrides.map((o) => dayKey(o.createdAt)), g.overrides.map((o) => o.progressPct))}`;
          })
          .join(NL + NL)
      );
    }
  }
];
