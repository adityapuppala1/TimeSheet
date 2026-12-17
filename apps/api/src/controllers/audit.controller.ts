/**
 * WHAT: read-only query endpoint over the tenant `AuditLog` table, gated behind the
 * `AUDIT_VIEW` permission — powers the admin Audit Log page.
 * WHY: the log itself is written from dozens of scattered call sites via `services/audit.service.ts`;
 * this is the one place that data is queried back out, filterable by action/entity/actor.
 * WHO calls this: `apps/web/src/pages/AuditLog.tsx`.
 *
 * HR ROWS (HRMS S4): `audit:view` is not enough to read `hr.*` actions. ADMIN holds `audit:view` but no
 * HR data, so unless the caller also holds `hr:view` the query ANDs in `hrAuditWhere` — in the database,
 * so an exact `?action=hr.…` cannot step around it and `take` never counts a hidden row. An `hr:view` holder never reads
 * the rows about themselves (plan 5 D4, plan 6 D5): their exit and retention rows are found by their own exit and case ids,
 * loaded first (hrOwnAuditRefsFor; nothing is read for a caller without `hr:view`).
 *
 * GAP FIX A4 (docs/superpowers/plans/2026-12-16-hrms-gap-fixes.md): the data access log's rows (HR_ACCESS_LOG_ACTIONS) whose
 * subject is the caller (metadata.subjectUserId, or metadata.preJoinerId of one of their converted candidate records) are
 * hidden from the caller here too, as on the access log page; other admins still see them. Here only, NOT in hrAuditWhere:
 * Download my data reads the person's own reveals, opens and exports through that rule and must keep them.
 *
 * Rows go out without `userAgent` (final review fix): the column is read only by the data access log, as a parsed Device label.
 */
import { Prisma } from "@prisma/client";
import { Router } from "express";
import { z } from "zod";
import { permissions } from "@timesheet/shared";
import { prisma } from "../config/prisma.js";
import { requireAuth, requirePermission } from "../middleware/auth.js";
import { validate } from "../middleware/validate.js";
import { hrOwnAuditRefsFor } from "../services/hr-export/subject-audit.js";
import { HR_ACCESS_LOG_ACTIONS, canSeeHrAudit, hrAuditWhere } from "../utils/hr-audit-visibility.js";

export const auditRouter = Router();
auditRouter.use(requireAuth, requirePermission(permissions.AUDIT_VIEW));

/**
 * Bounded, validated query params. `action` and `entity` are constrained to a
 * reasonable character set so an attacker cannot probe Prisma string matching
 * with megabyte-sized payloads.
 */
const querySchema = z.object({
  query: z.object({
    action: z.string().max(80).regex(/^[a-zA-Z0-9._-]*$/).optional().or(z.literal("")),
    entity: z.string().max(80).regex(/^[a-zA-Z0-9._-]*$/).optional().or(z.literal("")),
    actorId: z.string().uuid().optional().or(z.literal("")),
    take: z.coerce.number().int().min(1).max(500).optional()
  })
});

/** "metadata.`key` is not `value`", NULL-safe: a row without the path is kept (a bare NOT(equals) would compare NULL). */
const metadataNot = (key: string, value: string): Prisma.AuditLogWhereInput => ({
  OR: [{ metadata: { path: `$.${key}`, equals: Prisma.DbNull } }, { NOT: { metadata: { path: `$.${key}`, equals: value } } }]
});

/** Gap fix A4: no access log row about the caller's own data (see the header). Null without hr:view: no hr.* row shows anyway. */
async function ownAccessRowsHidden(user: { id: string; permissions?: readonly string[] | null }): Promise<Prisma.AuditLogWhereInput | null> {
  if (!canSeeHrAudit(user.permissions)) return null;
  const candidateIds = (await prisma.hrPreJoiner.findMany({ where: { userId: user.id }, select: { id: true } })).map((p) => p.id);
  return {
    OR: [{ NOT: { action: { in: [...HR_ACCESS_LOG_ACTIONS] } } }, { AND: [metadataNot("subjectUserId", user.id), ...candidateIds.map((id) => metadataNot("preJoinerId", id))] }]
  };
}

auditRouter.get("/", validate(querySchema), async (req, res) => {
  const action = (req.query.action as string | undefined) || undefined;
  const entity = (req.query.entity as string | undefined) || undefined;
  const actor = (req.query.actorId as string | undefined) || undefined;
  const take = Math.min(Number(req.query.take ?? 100) || 100, 500);
  const [own, ownAccess] = await Promise.all([hrOwnAuditRefsFor(req.user!), ownAccessRowsHidden(req.user!)]);
  const rows = await prisma.auditLog.findMany({
    where: { action, entity, actorId: actor, AND: [hrAuditWhere(req.user!.permissions, req.user!.id, own), ...(ownAccess ? [ownAccess] : [])] },
    orderBy: { createdAt: "desc" },
    take,
    // Final review fix: never the raw user agent (the schema says so); the data access log shows its parsed Device label.
    omit: { userAgent: true },
    include: { actor: { select: { id: true, name: true, email: true } } }
  });
  res.json(rows);
});
