/** The headcount plan (programme phase 2 D9): approved headcount per department and calendar quarter. No row = not planned. */
import { Prisma } from "@prisma/client";
import { hrHeadcountPlanInputSchema, hrOrgTextKey, hrStrictObject, permissions, type HrHeadcountPlanView } from "@timesheet/shared";
import { z } from "zod";
import { prisma } from "../../config/prisma.js";
import { auditTx } from "../audit.service.js";
import type { HrHiringActor } from "../hr-approval-requests/approval-requests.service.js";
import { may, type HrViewer } from "../hr-approval-requests/views.js";
import { countHrOrgPeople } from "../hr-organisation/organisation.service.js";
import { hrOrgTransaction, ipOf } from "../hr-organisation/org-shared.js";
import { assertHrmsModuleEnabled, isHrmsModuleOn } from "../hrms-settings.service.js";
import { hrToday, positionInvalid } from "./position-shared.js";
import { ACTIVE_EMPLOYEE_WHERE } from "../people-visibility.service.js";

type Tx = Prisma.TransactionClient;

const yearQuerySchema = hrStrictObject({ year: z.string().regex(/^20[2-9]\d$|^2100$/, "Choose a year from 2020 to 2100.").optional() });
const QUARTERS = [1, 2, 3, 4];
const COUNTED = ["PENDING", "APPROVED"];

/** Active people per department, by the text each department owns. */
export async function hrPeopleByDepartment(db: Tx): Promise<Map<string, number>> {
  const [{ byKey }, texts] = await Promise.all([countHrOrgPeople("DEPARTMENT", db), db.hrOrgText.findMany({ where: { kind: "DEPARTMENT" }, select: { textKey: true, targetId: true } })]);
  const out = new Map<string, number>();
  for (const t of texts) out.set(t.targetId, (out.get(t.targetId) ?? 0) + (byKey.get(hrOrgTextKey(t.textKey))?.people ?? 0));
  return out;
}

/** Openings on pending and approved requisitions per department, without the requisition being checked. One whose position has
 *  been filled is left out: that person is already counted among the department's people. */
export async function hrOpeningsByDepartment(db: Tx, exceptId: string | null = null): Promise<Map<string, number>> {
  const rows = await db.hrRequisition.findMany({ where: { status: { in: COUNTED } }, select: { id: true, departmentId: true, openings: true, positionId: true } });
  const held = await db.hrPosition.findMany({ where: { id: { in: rows.flatMap((r) => r.positionId ?? []) }, holderId: { not: null } }, select: { id: true, holderId: true } });
  const active = await db.user.findMany({ where: { id: { in: held.flatMap((p) => p.holderId ?? []) }, ...ACTIVE_EMPLOYEE_WHERE }, select: { id: true } });
  const activeIds = new Set(active.map((p) => p.id));
  const filled = new Set(held.filter((p) => activeIds.has(p.holderId ?? "")).map((p) => p.id));
  const out = new Map<string, number>();
  for (const r of rows) if (r.id !== exceptId && !filled.has(r.positionId ?? "")) out.set(r.departmentId, (out.get(r.departmentId) ?? 0) + r.openings);
  return out;
}

async function planView(year: number, canEdit: boolean): Promise<HrHeadcountPlanView> {
  const [departments, plan, people, openings] = await Promise.all([
    prisma.hrDepartment.findMany({ where: { archivedAt: null }, orderBy: [{ name: "asc" }, { id: "asc" }], select: { id: true, name: true, parentId: true } }),
    prisma.hrHeadcountPlan.findMany({ where: { year }, select: { departmentId: true, quarter: true, approved: true } }),
    hrPeopleByDepartment(prisma),
    hrOpeningsByDepartment(prisma)
  ]);
  const cell = (departmentId: string, quarter: number) => plan.find((p) => p.departmentId === departmentId && p.quarter === quarter)?.approved ?? null;
  return {
    year,
    rows: departments.map((d) => ({
      departmentId: d.id,
      name: d.name,
      parentId: d.parentId,
      approved: QUARTERS.map((q) => cell(d.id, q)),
      people: people.get(d.id) ?? 0,
      openings: openings.get(d.id) ?? 0
    })),
    canEdit
  };
}

const canEdit = async (viewer: HrViewer) => may(viewer, permissions.HR_CONFIG) && (await isHrmsModuleOn("positions"));

export async function getHrHeadcountPlan(viewer: HrViewer, query: unknown): Promise<HrHeadcountPlanView> {
  const { year } = yearQuerySchema.parse(query);
  return planView(year === undefined ? hrToday().getUTCFullYear() : Number(year), await canEdit(viewer));
}

/** Saves the cells sent and leaves the others. The route requires hr:config. */
export async function saveHrHeadcountPlan(actor: HrHiringActor, body: unknown): Promise<HrHeadcountPlanView> {
  const { year, cells } = hrHeadcountPlanInputSchema.parse(body);
  if (new Set(cells.map((c) => `${c.departmentId}:${c.quarter}`)).size !== cells.length) throw positionInvalid("Each department and quarter can be sent once.");
  await assertHrmsModuleEnabled("positions");
  await hrOrgTransaction(async (tx) => {
    const wanted = [...new Set(cells.map((c) => c.departmentId))];
    // The department rows in id order: two saves of the same cells follow each other, and a submission counting them waits.
    await tx.$queryRaw`SELECT id FROM \`HrDepartment\` WHERE id IN (${Prisma.join(wanted)}) ORDER BY id FOR UPDATE`;
    const live = new Set((await tx.hrDepartment.findMany({ where: { id: { in: wanted }, archivedAt: null }, select: { id: true } })).map((d) => d.id));
    if (!wanted.every((id) => live.has(id))) throw positionInvalid("Choose departments from the list.");
    const current = await tx.hrHeadcountPlan.findMany({ where: { year, departmentId: { in: wanted } }, select: { id: true, departmentId: true, quarter: true, approved: true } });
    const rowOf = (c: { departmentId: string; quarter: number }) => current.find((r) => r.departmentId === c.departmentId && r.quarter === c.quarter);
    const changed = cells.filter((c) => (rowOf(c)?.approved ?? null) !== c.approved);
    if (changed.length === 0) return;
    await tx.hrHeadcountPlan.deleteMany({ where: { id: { in: changed.flatMap((c) => rowOf(c)?.id ?? []) } } });
    const rows = changed.flatMap((c) => (c.approved === null ? [] : [{ year, departmentId: c.departmentId, quarter: c.quarter, approved: c.approved, updatedById: actor.id }]));
    if (rows.length > 0) await tx.hrHeadcountPlan.createMany({ data: rows });
    await auditTx(tx, actor.id, "hr.headcount_plan_updated", "HrHeadcountPlan", String(year), { counts: { cells: changed.length } }, ipOf(actor));
  });
  return planView(year, await canEdit(actor));
}
