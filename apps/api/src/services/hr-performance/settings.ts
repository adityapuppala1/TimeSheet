/** Performance settings (programme phase 6 D5): one versioned row, the contract's defaults while it does not exist. */
import { isDeepStrictEqual } from "node:util";
import { HR_PERF_DEFAULT_SETTINGS, hrPerfSettingsInputSchema, type HrPerfSettingsInput, type HrPerfSettingsView } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { requireTenantContext } from "../../config/tenant-context.js";
import { auditTx } from "../audit.service.js";
import { ipOf } from "../hr-organisation/org-shared.js";
import { assertHrmsModuleEnabled } from "../hrms-settings.service.js";
import { getPlanningEntitlements } from "../plan-limits.service.js";
import { perfInvalid, perfNotInPlan, perfSettingsChanged, perfTransaction, type HrPerfActor, type Tx } from "./core.js";

const ID = "default";

export async function getHrPerfSettings(db: Tx = prisma): Promise<HrPerfSettingsInput> {
  const row = await db.hrPerfSettings.findUnique({ where: { id: ID }, select: { version: true, data: true } });
  if (!row) return structuredClone(HR_PERF_DEFAULT_SETTINGS);
  return { ...(row.data as unknown as Omit<HrPerfSettingsInput, "version">), version: row.version };
}

/** The plan includes peer feedback, calibration and improvement plans. Reads the control plane: never while rows are locked. */
export async function hasPerfAdvanced(): Promise<boolean> {
  return (await getPlanningEntitlements(requireTenantContext().orgId)).hrmsPerformanceAdvancedEnabled;
}
export async function assertPerfAdvanced(): Promise<void> {
  if (!(await hasPerfAdvanced())) throw perfNotInPlan();
}

export const hrGrades = () => prisma.hrGrade.findMany({ where: { archivedAt: null }, select: { id: true, name: true }, orderBy: [{ rank: "asc" }, { name: "asc" }] });

export async function getHrPerfSettingsView(): Promise<HrPerfSettingsView> {
  const [settings, grades, advanced] = await Promise.all([getHrPerfSettings(), hrGrades(), hasPerfAdvanced()]);
  return { ...settings, grades, advanced };
}

const KEYS = ["scales", "competencies", "goalCategories", "defaultGoalsWeight", "reminders", "hrReadsPublished"] as const;

export async function saveHrPerfSettings(actor: HrPerfActor, body: unknown): Promise<HrPerfSettingsView> {
  const { version, ...input } = hrPerfSettingsInputSchema.parse(body);
  await assertHrmsModuleEnabled("performance");
  const known = new Set((await prisma.hrGrade.findMany({ select: { id: true } })).map((g) => g.id));
  await perfTransaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM \`HrPerfSettings\` WHERE id = ${ID} FOR UPDATE`;
    const current = await getHrPerfSettings(tx);
    if (current.version !== version) throw perfSettingsChanged();
    // By value: MySQL 8 gives a JSON column back with its keys in another order.
    const changed = KEYS.filter((k) => !isDeepStrictEqual(input[k], current[k]));
    if (changed.length === 0) return;
    const had = new Set(current.competencies.flatMap((c) => c.gradeIds));
    if (input.competencies.some((c) => c.gradeIds.some((g) => !known.has(g) && !had.has(g)))) throw perfInvalid("A chosen grade no longer exists. Reload the page.");
    const data = { version: version + 1, data: input, updatedById: actor.id };
    // The first save of two at once wins the primary key; the other is told that the settings changed.
    if (version === 0) {
      const made = await tx.hrPerfSettings.createMany({ data: [{ id: ID, ...data }], skipDuplicates: true });
      if (made.count === 0) throw perfSettingsChanged();
    } else {
      await tx.hrPerfSettings.update({ where: { id: ID }, data, select: { id: true } });
    }
    await auditTx(tx, actor.id, "hr.performance_settings_updated", "HrPerfSettings", ID, { version: data.version, changed }, ipOf(actor));
  });
  return getHrPerfSettingsView();
}
