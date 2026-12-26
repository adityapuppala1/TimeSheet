/**
 * "Create positions for people who have none" (programme phase 2 D8): one OPEN, filled position each, from the live department and
 * designation that own the text on their record. Rerunnable: someone who holds a position is never picked again.
 */
import type { Prisma } from "@prisma/client";
import { HR_POSITION_BACKFILL_MAX, hrOrgTextKey, type HrPositionBackfillPreview, type HrPositionBackfillResult } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { auditTx } from "../audit.service.js";
import type { HrOrgActor } from "../hr-organisation/org-shared.js";
import { hrOrgTransaction, ipOf } from "../hr-organisation/org-shared.js";
import { assertHrmsModuleEnabled } from "../hrms-settings.service.js";
import { nextHrCodes } from "./position-shared.js";
import { HR_POSITION_ENTITY } from "./positions.service.js";
import { ACTIVE_EMPLOYEE_WHERE } from "../people-visibility.service.js";

type Tx = Prisma.TransactionClient;
const LIVE = { where: { archivedAt: null }, select: { id: true, name: true } } as const;

async function candidates(db: Tx) {
  const [people, held, texts, departments, designations] = await Promise.all([
    db.user.findMany({ where: ACTIVE_EMPLOYEE_WHERE, orderBy: { id: "asc" }, select: { id: true, department: true, designation: true, siteId: true, employmentType: true } }),
    db.hrPosition.findMany({ where: { holderId: { not: null } }, select: { holderId: true } }),
    db.hrOrgText.findMany({ select: { kind: true, textKey: true, targetId: true } }),
    db.hrDepartment.findMany(LIVE),
    db.hrDesignation.findMany(LIVE)
  ]);
  const holders = new Set(held.map((h) => h.holderId));
  const owner = new Map(texts.map((t) => [`${t.kind}:${t.textKey}`, t.targetId]));
  const liveDepartments = new Set(departments.map((d) => d.id));
  const titles = new Map(designations.map((d) => [d.id, d.name]));
  const without = people.filter((p) => !holders.has(p.id));
  const ready = without.flatMap((p) => {
    const departmentId = owner.get(`DEPARTMENT:${hrOrgTextKey(p.department)}`) ?? "";
    const designationId = owner.get(`DESIGNATION:${hrOrgTextKey(p.designation)}`) ?? "";
    const title = titles.get(designationId);
    return title !== undefined && liveDepartments.has(departmentId) ? [{ person: p, departmentId, designationId, title }] : [];
  });
  return { ready, unmatched: without.length - ready.length };
}

export async function previewHrPositionBackfill(): Promise<HrPositionBackfillPreview> {
  const { ready, unmatched } = await candidates(prisma);
  return { ready: ready.length, unmatched };
}

export async function runHrPositionBackfill(actor: HrOrgActor): Promise<HrPositionBackfillResult> {
  await assertHrmsModuleEnabled("positions");
  return hrOrgTransaction(async (tx) => {
    // Two runs at once: the second waits here, then sees the positions the first created.
    await tx.$queryRaw`SELECT scope FROM \`HrCodeCounter\` WHERE scope = 'POSITION' FOR UPDATE`;
    const { ready } = await candidates(tx);
    const batch = ready.slice(0, HR_POSITION_BACKFILL_MAX);
    if (batch.length === 0) return { created: 0, remaining: 0 };
    const sites = new Set((await tx.attendanceSite.findMany({ where: { enabled: true }, select: { id: true } })).map((s) => s.id));
    const codes = await nextHrCodes(tx, "POSITION", batch.length);
    await tx.hrPosition.createMany({
      data: batch.map(({ person, departmentId, designationId, title }, i) => ({
        code: codes[i],
        title,
        departmentId,
        designationId,
        siteId: person.siteId !== null && sites.has(person.siteId) ? person.siteId : null,
        employmentType: person.employmentType ?? "FULL_TIME",
        budgeted: true,
        status: "OPEN",
        reason: "Existing position",
        holderId: person.id,
        createdById: actor.id
      }))
    });
    await auditTx(tx, actor.id, "hr.positions_backfilled", HR_POSITION_ENTITY, undefined, { counts: { created: batch.length } }, ipOf(actor));
    return { created: batch.length, remaining: ready.length - batch.length };
  });
}
