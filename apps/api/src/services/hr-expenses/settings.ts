/**
 * Expense settings (programme phase 7 D22 to D27): one versioned row, the contract's defaults in the workspace's own currency while it
 * does not exist. Every write that stores a category id reads the row in share mode first, before it locks a claim.
 */
import { isDeepStrictEqual } from "node:util";
import type { Prisma } from "@prisma/client";
import { canChangeHrSettings, HR_DEFAULT_EXPENSE_SETTINGS, hrExpenseSettingsInputSchema, permissions, SUPER_ADMIN_ONLY_SETTINGS, type HrExpenseCategory, type HrExpenseSettingsInput, type HrExpenseSettingsView, type HrNamed } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { AppError } from "../../middleware/error.js";
import { hrKeyRingConfigured } from "../../utils/hr-crypto.js";
import { auditTx } from "../audit.service.js";
import type { HrHiringActor } from "../hr-approval-requests/approval-requests.service.js";
import { may } from "../hr-approval-requests/views.js";
import { assertHrOrgPeople, hrOrgTransaction, ipOf, loadHrOrgPeople } from "../hr-organisation/org-shared.js";
import { assertHrmsModuleEnabled } from "../hrms-settings.service.js";
import { withoutReservedSettings } from "../super-admin-settings.js";

type Tx = Prisma.TransactionClient;

export const HR_EXPENSE_SETTINGS_ID = "default";
const settingsChanged = () => new AppError(409, "Somebody else changed these settings. Load the latest, then make your change again.", { code: "HR_EXPENSE_SETTINGS_CHANGED" });
const inUse = () => new AppError(409, "A category in use cannot be removed. Archive it instead.", { code: "HR_EXPENSE_SETTINGS_IN_USE" });

async function workspaceCurrency(db: Tx): Promise<string> {
  const row = await db.globalTicketSettings.findUnique({ where: { id: "global" }, select: { defaultCurrency: true } });
  const code = row?.defaultCurrency?.toUpperCase() ?? "";
  return /^[A-Z]{3}$/.test(code) ? code : HR_DEFAULT_EXPENSE_SETTINGS.currency;
}

/** As stored: only saveHrExpenseSettings writes the row, through the shared schema. */
export async function getHrExpenseSettings(db: Tx = prisma): Promise<HrExpenseSettingsInput> {
  const row = await db.hrExpenseSettings.findUnique({ where: { id: HR_EXPENSE_SETTINGS_ID } });
  if (!row) return { ...HR_DEFAULT_EXPENSE_SETTINGS, currency: await workspaceCurrency(db) };
  const { version, currency, receiptAbove, windowDays } = row;
  return {
    version,
    currency,
    categories: row.categories as HrExpenseSettingsInput["categories"],
    receiptAbove,
    windowDays,
    lateRule: row.lateRule === "REFUSE" ? "REFUSE" : "WARN",
    fixedRates: row.fixedRates as HrExpenseSettingsInput["fixedRates"],
    payerIds: row.payerIds as string[]
  };
}

export async function shareHrExpenseSettingsTx(tx: Tx): Promise<HrExpenseSettingsInput> {
  await tx.$queryRaw`SELECT id FROM \`HrExpenseSettings\` WHERE id = ${HR_EXPENSE_SETTINGS_ID} LOCK IN SHARE MODE`;
  return getHrExpenseSettings(tx);
}

export const hrExpenseCategoryOf = (settings: Pick<HrExpenseSettingsInput, "categories">, id: string): HrExpenseCategory | undefined => settings.categories.find((c) => c.id === id);
export const hrExpenseCategoryNamed = (settings: Pick<HrExpenseSettingsInput, "categories">, id: string): HrNamed => ({ id, name: hrExpenseCategoryOf(settings, id)?.name ?? "Removed category" });

/** D27: the people named, else hr:config. */
export const isHrExpensePayer = (actor: HrHiringActor, settings: Pick<HrExpenseSettingsInput, "payerIds">): boolean => (settings.payerIds.length > 0 ? settings.payerIds.includes(actor.id) : may(actor, permissions.HR_CONFIG));

const usedIds = async (db: Tx) => (await db.hrExpenseLine.groupBy({ by: ["categoryId"], _count: { _all: true } })).map((c) => c.categoryId);

export async function getHrExpenseSettingsView(actor: HrHiringActor): Promise<HrExpenseSettingsView> {
  const [settings, used, chain] = await Promise.all([getHrExpenseSettings(), usedIds(prisma), prisma.hrApprovalChain.count({ where: { kind: "EXPENSE" } })]);
  const people = await loadHrOrgPeople(prisma, settings.payerIds);
  return { ...settings, people: [...people.values()], used, keysReady: hrKeyRingConfigured(), chainConfigured: chain > 0, canEdit: canChangeHrSettings(actor) };
}

const SETTING_KEYS = ["currency", "categories", "receiptAbove", "windowDays", "lateRule", "fixedRates", "payerIds"] as const;

export async function saveHrExpenseSettings(actor: HrHiringActor, body: unknown): Promise<HrExpenseSettingsView> {
  const sent = hrExpenseSettingsInputSchema.parse(body);
  await assertHrmsModuleEnabled("expenses");
  await hrOrgTransaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM \`HrExpenseSettings\` WHERE id = ${HR_EXPENSE_SETTINGS_ID} FOR UPDATE`;
    const current = await getHrExpenseSettings(tx);
    if (current.version !== sent.version) throw settingsChanged();
    // Who pays claims is a super admin's to name: from an HR Admin a changed list is refused, and the stored one kept.
    const input = { ...current, ...withoutReservedSettings(actor, sent, current, SUPER_ADMIN_ONLY_SETTINGS.expenses) };
    // By value: MySQL 8 gives a JSON column back with its keys in another order.
    const changed = SETTING_KEYS.filter((k) => !isDeepStrictEqual(input[k], current[k]));
    if (changed.length === 0) return;
    if ((await usedIds(tx)).some((id) => !input.categories.some((c) => c.id === id))) throw inUse();
    // Only newly named people: somebody who has left stays shown until HR replaces them, and does not block other changes.
    await assertHrOrgPeople(tx, input.payerIds.filter((id) => !current.payerIds.includes(id)));
    const data = { ...input, version: current.version + 1, updatedById: actor.id };
    if (current.version === 0) await tx.hrExpenseSettings.create({ data: { id: HR_EXPENSE_SETTINGS_ID, ...data }, select: { id: true } });
    else await tx.hrExpenseSettings.update({ where: { id: HR_EXPENSE_SETTINGS_ID }, data, select: { id: true } });
    await auditTx(tx, actor.id, "hr.expense_settings_updated", "HrExpenseSettings", HR_EXPENSE_SETTINGS_ID, { version: data.version, changed }, ipOf(actor));
  }, settingsChanged);
  return getHrExpenseSettingsView(actor);
}
