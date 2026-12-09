/**
 * WHAT: portfolios — one grouping level above `Project` — and the roll-up that makes them worth
 * having: schedule, progress, budget burn and delivery health for a set of projects at once.
 *
 * WHY THE PORTFOLIO STORES ALMOST NOTHING: it holds a name, a code, an owner and a colour. Every
 * number on the portfolio page is DERIVED from its projects on read. The alternative — storing a
 * portfolio-level budget and schedule that someone maintains alongside the project-level ones —
 * is how portfolio tools end up disagreeing with themselves, and the disagreement always surfaces
 * in the meeting where it matters most.
 *
 * WHY BURN IS NOT A STORED NUMBER EITHER: it is summed live from `Timesheet.billedAmount`, the
 * rate snapshot captured at approval time. That is the same source a Verified Work Attestation
 * reads, so the figure on an executive dashboard and the figure on a document sent to a client
 * cannot drift apart.
 *
 * WHO MOUNTS THIS: `app.ts`, after the blanket `resolveTenant`.
 */
import { Router } from "express";
import { z } from "zod";
import { permissions } from "@timesheet/shared";
import { prisma } from "../config/prisma.js";
import { requireTenantContext } from "../config/tenant-context.js";
import { requireAuth, requirePermission } from "../middleware/auth.js";
import { AppError } from "../middleware/error.js";
import { validate } from "../middleware/validate.js";
import { audit } from "../services/audit.service.js";
import { getPlanningQuota } from "../services/plan-limits.service.js";
import { assertPlanningEnabled } from "../services/planning.service.js";
import { buildPortfolioRollup } from "../services/portfolio-rollup.service.js";

export const portfolioRouter = Router();
portfolioRouter.use(requireAuth);

const OWNER_SUMMARY = { id: true, name: true, email: true, avatarUrl: true } as const;

portfolioRouter.get("/", requirePermission(permissions.REPORTS_VIEW), async (_req, res) => {
  await assertPlanningEnabled();
  const portfolios = await prisma.portfolio.findMany({
    where: { deletedAt: null },
    include: {
      owner: { select: OWNER_SUMMARY },
      _count: { select: { projects: true } }
    },
    orderBy: { name: "asc" }
  });
  res.json(portfolios);
});

const bodySchema = z.object({
  name: z.string().min(1).max(160),
  code: z.string().min(1).max(20).regex(/^[A-Za-z0-9_-]+$/, "Use letters, digits, hyphen or underscore."),
  description: z.string().max(4000).nullish(),
  ownerId: z.string().uuid().nullish(),
  color: z.string().max(20).nullish(),
  status: z.enum(["ACTIVE", "ON_HOLD", "ARCHIVED"]).optional()
});

portfolioRouter.post(
  "/",
  requirePermission(permissions.PORTFOLIOS_MANAGE),
  validate(z.object({ body: bodySchema })),
  async (req, res) => {
    await assertPlanningEnabled();

    // Quota counts LIVE portfolios only, so archiving one you no longer run frees the slot —
    // otherwise an org hits its ceiling permanently through normal use.
    const quota = await getPlanningQuota(requireTenantContext().orgId, "maxPortfolios");
    const used = await prisma.portfolio.count({ where: { deletedAt: null } });
    if (used >= quota) {
      throw new AppError(
        403,
        quota === 0
          ? "Portfolios are not included in this plan."
          : `This plan allows ${quota} portfolio(s) and ${used} exist. Archive one or upgrade.`
      );
    }

    const created = await prisma.portfolio.create({
      data: {
        name: req.body.name,
        code: req.body.code.toUpperCase(),
        description: req.body.description ?? null,
        ownerId: req.body.ownerId ?? null,
        color: req.body.color ?? null,
        status: req.body.status ?? "ACTIVE"
      },
      include: { owner: { select: OWNER_SUMMARY } }
    });
    await audit(req.user!.id, "portfolio.created", "Portfolio", created.id, { code: created.code });
    res.status(201).json(created);
  }
);

portfolioRouter.put(
  "/:id",
  requirePermission(permissions.PORTFOLIOS_MANAGE),
  validate(z.object({ params: z.object({ id: z.string().uuid() }), body: bodySchema })),
  async (req, res) => {
    await assertPlanningEnabled();
    const updated = await prisma.portfolio.update({
      where: { id: String(req.params.id) },
      data: {
        name: req.body.name,
        code: req.body.code.toUpperCase(),
        description: req.body.description ?? null,
        ownerId: req.body.ownerId ?? null,
        color: req.body.color ?? null,
        status: req.body.status ?? "ACTIVE"
      },
      include: { owner: { select: OWNER_SUMMARY } }
    });
    await audit(req.user!.id, "portfolio.updated", "Portfolio", updated.id);
    res.json(updated);
  }
);

/** Soft delete. The projects inside are NOT touched — `Project.portfolioId` is `SetNull`, so
 *  removing a grouping ungroups its projects rather than taking them with it. */
portfolioRouter.delete(
  "/:id",
  requirePermission(permissions.PORTFOLIOS_MANAGE),
  validate(z.object({ params: z.object({ id: z.string().uuid() }) })),
  async (req, res) => {
    await assertPlanningEnabled();
    const id = String(req.params.id);
    await prisma.$transaction([
      prisma.project.updateMany({ where: { portfolioId: id }, data: { portfolioId: null } }),
      prisma.portfolio.update({ where: { id }, data: { deletedAt: new Date() } })
    ]);
    await audit(req.user!.id, "portfolio.deleted", "Portfolio", id);
    res.status(204).end();
  }
);

portfolioRouter.post(
  "/:id/projects",
  requirePermission(permissions.PORTFOLIOS_MANAGE),
  validate(
    z.object({
      params: z.object({ id: z.string().uuid() }),
      body: z.object({ projectIds: z.array(z.string().uuid()).max(500) }).strict()
    })
  ),
  async (req, res) => {
    await assertPlanningEnabled();
    const id = String(req.params.id);
    await prisma.portfolio.findUniqueOrThrow({ where: { id } });

    // Set membership wholesale: projects listed join, projects previously in this portfolio and
    // now absent leave. A add-only endpoint would make "remove a project" need its own route and
    // its own race condition.
    await prisma.$transaction([
      prisma.project.updateMany({ where: { portfolioId: id, id: { notIn: req.body.projectIds } }, data: { portfolioId: null } }),
      prisma.project.updateMany({ where: { id: { in: req.body.projectIds } }, data: { portfolioId: id } })
    ]);
    await audit(req.user!.id, "portfolio.projects_set", "Portfolio", id, { count: req.body.projectIds.length });
    res.json({ count: req.body.projectIds.length });
  }
);

/* ---------- The roll-up ---------- */

/**
 * Everything the portfolio page shows, for one portfolio or for all of them. The computation lives in
 * services/portfolio-rollup.service.ts so Ask AI's portfolio_rollup reads the same numbers.
 */
portfolioRouter.get("/rollup", requirePermission(permissions.REPORTS_VIEW), async (req, res) => {
  const portfolioId = typeof req.query.portfolioId === "string" ? req.query.portfolioId : undefined;
  res.json(await buildPortfolioRollup({ user: req.user! }, portfolioId));
});
