/**
 * WHAT: the portfolio roll-up — everything the Portfolio page shows, for one portfolio or all —
 * moved out of portfolio.controller.ts so Ask AI's portfolio_rollup reads the SAME numbers through
 * the SAME scope (assertPlanningEnabled + ticketProjectScope) instead of a second approximation.
 *
 * Runs the SAME solver the timeline uses (`buildPlan`) rather than a second, simpler
 * approximation — a portfolio that reported a different end date from the project's own timeline
 * would be worse than no portfolio view at all.
 *
 * WHO CALLS THIS: controllers/portfolio.controller.ts (GET /portfolios/rollup) and
 * services/ai-chat-plan-tools.ts (portfolio_rollup). The route keeps the reports:view gate.
 */
import { prisma } from "../config/prisma.js";
import { burnTotalsByCurrency, computeProjectBudgets, progressFromPlan } from "./budget.service.js";
import { LOGGED_TIMESHEET_STATUSES } from "./workspace-metrics.js";
import { assertPlanningEnabled } from "./planning.service.js";
import { buildPlan, dayKey, legacyCategory } from "./plan-schedule.service.js";
import { ticketProjectScope } from "./ticket.service.js";

const OWNER_SUMMARY = { id: true, name: true, email: true, avatarUrl: true } as const;

export async function buildPortfolioRollup(req: { user: { id: string; role: string } }, portfolioId?: string) {
  await assertPlanningEnabled();
  const scope = await ticketProjectScope(req);

  const projects = await prisma.project.findMany({
    where: {
      deletedAt: null,
      ...(portfolioId ? { portfolioId } : {}),
      ...(scope.unrestricted ? {} : { id: { in: scope.projectIds } })
    },
    select: {
      id: true, code: true, name: true, color: true, status: true, portfolioId: true,
      budgetAmount: true, budgetCurrency: true, budgetAlertPct: true, billingCurrency: true,
      plannedStartDate: true, plannedEndDate: true,
      portfolio: { select: { id: true, code: true, name: true, color: true } }
    },
    orderBy: { name: "asc" }
  });
  if (projects.length === 0) return { projects: [], portfolios: [], totals: { money: burnTotalsByCurrency([]) } };

  const projectIds = projects.map((p) => p.id);

  // Grouped queries, never per-project loops: a portfolio page over 40 projects would otherwise
  // fire 120 round trips and time out on exactly the workspace that most wants it.
  const [plan, counts] = await Promise.all([
    buildPlan({ projectIds, includeClosed: true }),
    prisma.ticket.groupBy({
      by: ["projectId", "status"],
      where: { projectId: { in: projectIds }, deletedAt: null },
      _count: { _all: true }
    })
  ]);

  // Items by project and effort-weighted progress from ONE id → project map
  // (budget.service.ts#progressFromPlan). This used `plan.raw.find` per item — O(tickets²) over
  // every ticket, closed ones included. Progress comes before the budgets, because the forecast is
  // burn scaled by it.
  const { itemsByProject, progressByProject } = progressFromPlan(plan, projectIds);

  const openByProject = new Map<string, number>();
  const doneByProject = new Map<string, number>();
  for (const row of counts) {
    const target = legacyCategory(row.status) === "DONE" ? doneByProject : openByProject;
    target.set(row.projectId, (target.get(row.projectId) ?? 0) + row._count._all);
  }

  // Money comes from budget.service.ts rather than being summed here, so this page and the
  // project budget panel cannot end up with two different definitions of "burn".
  const budgets = await computeProjectBudgets(projectIds, progressByProject);
  const loggedHoursByProject = new Map(
    (
      await prisma.timesheet.groupBy({
        by: ["projectId"],
        // LOGGED hours — submitted + approved (workspace-metrics.ts), the definition every other page uses.
        where: { projectId: { in: projectIds }, status: { in: LOGGED_TIMESHEET_STATUSES }, deletedAt: null },
        _sum: { totalHours: true }
      })
    ).map((r) => [r.projectId, Number(r._sum.totalHours ?? 0)])
  );

  const projectRows = projects.map((p) => {
    const items = itemsByProject.get(p.id) ?? [];
    const start = items.reduce<Date | null>((min, i) => (!min || i.resolvedStart < min ? i.resolvedStart : min), null);
    const end = items.reduce<Date | null>((max, i) => (!max || i.resolvedEnd > max ? i.resolvedEnd : max), null);

    // Effort-weighted, matching the roll-up inside a single project. A plain mean across items
    // would make a project with many tiny finished tasks look far healthier than it is.
    const progressPct = progressByProject.get(p.id) ?? 0;
    const money = budgets.get(p.id);

    const slipped = items.filter((i) => (i.slipDays ?? 0) > 0);
    const worstSlip = slipped.reduce((max, i) => Math.max(max, i.slipDays ?? 0), 0);

    return {
      id: p.id,
      code: p.code,
      name: p.name,
      status: p.status,
      portfolio: p.portfolio,
      plannedStart: p.plannedStartDate ? dayKey(p.plannedStartDate) : null,
      plannedEnd: p.plannedEndDate ? dayKey(p.plannedEndDate) : null,
      scheduleStart: start ? dayKey(start) : null,
      scheduleEnd: end ? dayKey(end) : null,
      // The signal the risk scorer reads in Phase 5: the plan says one thing, the work says
      // another, and the gap between them is where a project goes wrong quietly.
      overrunsPlannedEnd: Boolean(p.plannedEndDate && end && end > p.plannedEndDate),
      itemCount: items.length,
      // Planned effort: the plan items' own estimates (hours, never money) — what Ask AI compares
      // with loggedHours. Unestimated items add nothing.
      plannedHours: Number(items.reduce((sum, i) => sum + (i.estimatedHours && i.estimatedHours > 0 ? i.estimatedHours : 0), 0).toFixed(2)),
      openCount: openByProject.get(p.id) ?? 0,
      doneCount: doneByProject.get(p.id) ?? 0,
      progressPct,
      criticalCount: items.filter((i) => i.isCritical).length,
      slippedCount: slipped.length,
      worstSlipDays: worstSlip,
      violationCount: items.reduce((sum, i) => sum + i.violations.length, 0),
      budget: money?.budget ?? null,
      currency: money?.currency ?? "USD",
      burn: money?.burn ?? 0,
      // Burn billed in a currency other than the budget's — beside `burn`, never in it, and counted
      // in that currency's own totals below (budget.service.ts#burnTotalsByCurrency).
      otherCurrencyBurn: money?.otherCurrencyBurn ?? [],
      // Billable expense claims, apart in the same way (HRMS programme phase 7 D29).
      expenses: money?.expenses ?? 0,
      otherCurrencyExpenses: money?.otherCurrencyExpenses ?? [],
      burnPct: money?.burnPct ?? null,
      forecastAtCompletion: money?.forecastAtCompletion ?? null,
      overBudgetRisk: money?.overBudgetRisk ?? false,
      budgetAlertPct: money?.budgetAlertPct ?? null,
      loggedHours: Number((loggedHoursByProject.get(p.id) ?? 0).toFixed(2))
    };
  });

  // Portfolio totals are sums/weighted-means of the project rows above — computed from the same
  // objects the client renders, so a total can never disagree with the rows under it.
  const portfolios = await prisma.portfolio.findMany({
    where: { deletedAt: null, ...(portfolioId ? { id: portfolioId } : {}) },
    include: { owner: { select: OWNER_SUMMARY } },
    orderBy: { name: "asc" }
  });

  const portfolioRows = portfolios.map((pf) => {
    const rows = projectRows.filter((p) => p.portfolio?.id === pf.id);
    const totalWeight = rows.reduce((sum, r) => sum + Math.max(1, r.itemCount), 0);
    // Money per currency, burn over budgeted projects only. A single budget/burn figure is given
    // only when there is a single currency to give it in.
    const money = burnTotalsByCurrency(rows);
    const single = money.length === 1 ? money[0] : null;
    return {
      id: pf.id,
      code: pf.code,
      name: pf.name,
      color: pf.color,
      status: pf.status,
      owner: pf.owner,
      projectCount: rows.length,
      itemCount: rows.reduce((s, r) => s + r.itemCount, 0),
      openCount: rows.reduce((s, r) => s + r.openCount, 0),
      progressPct: totalWeight > 0
        ? Math.round(rows.reduce((s, r) => s + r.progressPct * Math.max(1, r.itemCount), 0) / totalWeight)
        : 0,
      money,
      budget: single && single.budgetedProjects > 0 ? single.budget : null,
      burn: single ? single.burn : null,
      slippedCount: rows.reduce((s, r) => s + r.slippedCount, 0),
      atRiskProjects: rows.filter((r) => r.overBudgetRisk || r.overrunsPlannedEnd || r.worstSlipDays > 0).length,
      scheduleEnd: rows.reduce<string | null>((max, r) => (!max || (r.scheduleEnd && r.scheduleEnd > max) ? r.scheduleEnd : max), null)
    };
  });

  // The page's own totals, per currency, from the same rows — never one figure across currencies.
  return { projects: projectRows, portfolios: portfolioRows, totals: { money: burnTotalsByCurrency(projectRows) } };
}
