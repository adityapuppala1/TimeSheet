/**
 * Helpdesk settings (programme phase 7 D7): one versioned row, the contract's defaults while it does not exist. A write that stores a
 * category id reads the row in share mode, so the category cannot be removed between the check and the write.
 */
import { isDeepStrictEqual } from "node:util";
import type { Prisma } from "@prisma/client";
import { canChangeHrReachSettings, canChangeHrSettings, HR_DEFAULT_HELPDESK_SETTINGS, hrHelpdeskSettingsInputSchema, type HrCaseCategory, type HrHelpdeskSettingsInput, type HrHelpdeskSettingsView, type HrNamed } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { AppError } from "../../middleware/error.js";
import { hrKeyRingConfigured } from "../../utils/hr-crypto.js";
import { auditTx } from "../audit.service.js";
import type { HrHiringActor } from "../hr-approval-requests/approval-requests.service.js";
import { assertHrOrgPeople, hrOrgTransaction, ipOf, loadHrOrgPeople } from "../hr-organisation/org-shared.js";
import { assertHrmsModuleEnabled } from "../hrms-settings.service.js";
import { superAdminOnly } from "../super-admin-settings.js";

type Tx = Prisma.TransactionClient;

export const HR_HELPDESK_SETTINGS_ID = "default";
const settingsChanged = () => new AppError(409, "Somebody else changed these settings. Load the latest, then make your change again.", { code: "HR_HELP_SETTINGS_CHANGED" });
const inUse = () => new AppError(409, "A category in use cannot be removed. Archive it instead.", { code: "HR_HELP_SETTINGS_IN_USE" });

/** As stored: only saveHrHelpdeskSettings writes the row, through the shared schema. */
export async function getHrHelpdeskSettings(db: Tx = prisma): Promise<HrHelpdeskSettingsInput> {
  const row = await db.hrHelpdeskSettings.findUnique({ where: { id: HR_HELPDESK_SETTINGS_ID } });
  if (!row) return HR_DEFAULT_HELPDESK_SETTINGS;
  const { version, waitingDays, closeAfterDays, reopenDays } = row;
  return { version, categories: row.categories as HrHelpdeskSettingsInput["categories"], waitingDays, closeAfterDays, reopenDays };
}

export async function shareHrHelpdeskSettingsTx(tx: Tx): Promise<HrHelpdeskSettingsInput> {
  await tx.$queryRaw`SELECT id FROM \`HrHelpdeskSettings\` WHERE id = ${HR_HELPDESK_SETTINGS_ID} LOCK IN SHARE MODE`;
  return getHrHelpdeskSettings(tx);
}

export const hrCaseCategoryOf = (settings: HrHelpdeskSettingsInput, id: string): HrCaseCategory | undefined => settings.categories.find((c) => c.id === id);
export const hrCaseCategoryNamed = (settings: HrHelpdeskSettingsInput, id: string): HrNamed => ({ id, name: hrCaseCategoryOf(settings, id)?.name ?? "Removed category" });

const usedIds = async (db: Tx) => (await db.hrCase.groupBy({ by: ["categoryId"], _count: { _all: true } })).map((c) => c.categoryId);
const peopleIn = (categories: readonly HrCaseCategory[]) => categories.flatMap((c) => [c.ownerId, c.escalateToId, ...c.handlerIds]).filter((id): id is string => id !== null);

export async function getHrHelpdeskSettingsView(actor: HrHiringActor): Promise<HrHelpdeskSettingsView> {
  const [settings, used] = await Promise.all([getHrHelpdeskSettings(), usedIds(prisma)]);
  const people = await loadHrOrgPeople(prisma, peopleIn(settings.categories));
  return { ...settings, people: [...people.values()], used, keysReady: hrKeyRingConfigured(), canEdit: canChangeHrSettings(actor) };
}

/** Whether AI may read a category's requests is a super admin's switch. A category an HR Admin adds starts with it off. */
function assertAiUnchanged(actor: HrHiringActor, input: HrHelpdeskSettingsInput, current: HrHelpdeskSettingsInput): void {
  if (canChangeHrReachSettings(actor)) return;
  const was = (id: string) => hrCaseCategoryOf(current, id)?.aiAllowed ?? false;
  if (input.categories.some((c) => c.aiAllowed !== was(c.id))) throw superAdminOnly(["aiAllowed"]);
}

const SETTING_KEYS = ["categories", "waitingDays", "closeAfterDays", "reopenDays"] as const;

export async function saveHrHelpdeskSettings(actor: HrHiringActor, body: unknown): Promise<HrHelpdeskSettingsView> {
  const input = hrHelpdeskSettingsInputSchema.parse(body);
  await assertHrmsModuleEnabled("helpdesk");
  await hrOrgTransaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM \`HrHelpdeskSettings\` WHERE id = ${HR_HELPDESK_SETTINGS_ID} FOR UPDATE`;
    const current = await getHrHelpdeskSettings(tx);
    if (current.version !== input.version) throw settingsChanged();
    assertAiUnchanged(actor, input, current);
    // By value: MySQL 8 gives a JSON column back with its keys in another order.
    const changed = SETTING_KEYS.filter((k) => !isDeepStrictEqual(input[k], current[k]));
    if (changed.length === 0) return;
    if ((await usedIds(tx)).some((id) => !input.categories.some((c) => c.id === id))) throw inUse();
    // Only newly named people: somebody who has left stays shown until HR replaces them, and does not block other changes.
    const known = new Set(peopleIn(current.categories));
    await assertHrOrgPeople(tx, peopleIn(input.categories).filter((id) => !known.has(id)));
    const data = { ...input, version: current.version + 1, updatedById: actor.id };
    if (current.version === 0) await tx.hrHelpdeskSettings.create({ data: { id: HR_HELPDESK_SETTINGS_ID, ...data }, select: { id: true } });
    else await tx.hrHelpdeskSettings.update({ where: { id: HR_HELPDESK_SETTINGS_ID }, data, select: { id: true } });
    await auditTx(tx, actor.id, "hr.case_settings_updated", "HrHelpdeskSettings", HR_HELPDESK_SETTINGS_ID, { version: data.version, changed }, ipOf(actor));
  }, settingsChanged);
  return getHrHelpdeskSettingsView(actor);
}
