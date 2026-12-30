/**
 * The settings of the small HR modules (announcements, surveys, training): one versioned row each in HrModuleSettings, the contract's
 * defaults while it does not exist. A super admin or an HR Admin changes them (the routes check it).
 */
import type { Prisma } from "@prisma/client";
import {
  HR_DEFAULT_ANNOUNCEMENT_SETTINGS,
  HR_DEFAULT_BENEFIT_SETTINGS,
  HR_DEFAULT_SURVEY_SETTINGS,
  HR_DEFAULT_TRAINING_SETTINGS,
  HR_DEFAULT_LEARNING_SETTINGS,
  hrAnnouncementSettingsSchema,
  hrBenefitSettingsSchema,
  hrSurveySettingsSchema,
  hrTrainingSettingsSchema,
  hrLearningSettingsSchema,
  type HrAnnouncementSettings,
  type HrBenefitSettings,
  type HrSurveySettings,
  type HrTrainingSettings,
  type HrLearningSettings
} from "@timesheet/shared";
import { prisma } from "../config/prisma.js";
import { AppError } from "../middleware/error.js";
import { auditTx } from "./audit.service.js";
import { hrOrgTransaction, ipOf, type HrOrgActor } from "./hr-organisation/org-shared.js";

interface SettingsOf {
  announcements: HrAnnouncementSettings;
  surveys: HrSurveySettings;
  training: HrTrainingSettings;
  benefits: HrBenefitSettings;
  learning: HrLearningSettings;
}
export type HrSmallModule = keyof SettingsOf;
const DEFAULTS: SettingsOf = { announcements: HR_DEFAULT_ANNOUNCEMENT_SETTINGS, surveys: HR_DEFAULT_SURVEY_SETTINGS, training: HR_DEFAULT_TRAINING_SETTINGS, benefits: HR_DEFAULT_BENEFIT_SETTINGS, learning: HR_DEFAULT_LEARNING_SETTINGS };
const SCHEMAS = { announcements: hrAnnouncementSettingsSchema, surveys: hrSurveySettingsSchema, training: hrTrainingSettingsSchema, benefits: hrBenefitSettingsSchema, learning: hrLearningSettingsSchema };

const changedMeanwhile = () => new AppError(409, "Somebody else changed these settings. Load the latest, then make your change again.", { code: "HR_SETTINGS_CHANGED" });

/** A key added later has its default until the next save. */
export async function getHrModuleSettings<M extends HrSmallModule>(module: M, db: Prisma.TransactionClient = prisma): Promise<SettingsOf[M]> {
  const row = await db.hrModuleSettings.findUnique({ where: { id: module } });
  return { ...DEFAULTS[module], ...((row?.value ?? {}) as Partial<SettingsOf[M]>), version: row?.version ?? 0 };
}

export async function saveHrModuleSettings<M extends HrSmallModule>(actor: HrOrgActor, module: M, body: unknown): Promise<SettingsOf[M]> {
  const { version, ...value } = SCHEMAS[module].parse(body);
  await hrOrgTransaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM \`HrModuleSettings\` WHERE id = ${module} FOR UPDATE`;
    const { version: seen, ...current } = await getHrModuleSettings(module, tx);
    if (seen !== version) throw changedMeanwhile();
    const before = current as Record<string, unknown>;
    const changed = Object.entries(value).filter(([key, v]) => before[key] !== v).map(([key]) => key);
    if (changed.length === 0) return;
    const data = { version: seen + 1, value: value as Prisma.InputJsonObject, updatedById: actor.id };
    // The first save of two at once wins the primary key; the other is told that the settings changed.
    if (seen === 0) await tx.hrModuleSettings.create({ data: { id: module, ...data }, select: { id: true } });
    else await tx.hrModuleSettings.update({ where: { id: module }, data, select: { id: true } });
    await auditTx(tx, actor.id, `hr.${module}_settings_updated`, "HrModuleSettings", module, { version: data.version, changed }, ipOf(actor));
  }, changedMeanwhile);
  return getHrModuleSettings(module);
}
