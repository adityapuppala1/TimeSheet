/**
 * Pay records settings (programme phase 8 D17, D23): one versioned row, the contract's defaults while it does not exist. The least share of
 * basic pay is one stored value for offers and pay: it lives in HrInterviewOfferSettings, and saving it here raises that row's version.
 */
import { isDeepStrictEqual } from "node:util";
import type { Prisma } from "@prisma/client";
import { HR_DEFAULT_PAY_SETTINGS, hrPaySettingsInputSchema, permissions, SUPER_ADMIN_ONLY_SETTINGS, type HrPayCurrency, type HrPaySettingsInput, type HrPaySettingsView } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { hrKeyRingConfigured } from "../../utils/hr-crypto.js";
import { auditTx } from "../audit.service.js";
import type { HrHiringActor } from "../hr-approval-requests/approval-requests.service.js";
import { may } from "../hr-approval-requests/views.js";
import { sameUserId } from "../hr-change/eligibility.js";
import { getHrInterviewOfferSettings, HR_INTERVIEW_OFFER_SETTINGS_ID } from "../hr-interviews/settings.js";
import { hrOrgTransaction, ipOf, loadHrOrgPeople } from "../hr-organisation/org-shared.js";
import { hrToday } from "../hr-positions/position-shared.js";
import { activeHrPeople } from "../hr-support/people.js";
import { assertHrmsModuleEnabled } from "../hrms-settings.service.js";
import { withoutReservedSettings } from "../super-admin-settings.js";
import { payApproverIds } from "./approvers.js";
import { payPerson, paySelf, paySettingsChanged } from "./errors.js";
import { ACTIVE_EMPLOYEE_WHERE } from "../people-visibility.service.js";

type Tx = Prisma.TransactionClient;
export const HR_PAY_SETTINGS_ID = "default";

/** As stored: only saveHrPaySettings writes the row, through the shared schema. */
export async function getHrPaySettings(db: Tx = prisma): Promise<HrPaySettingsInput> {
  const [row, offers] = await Promise.all([db.hrPaySettings.findUnique({ where: { id: HR_PAY_SETTINGS_ID } }), getHrInterviewOfferSettings(db)]);
  const { minBasicPercent } = offers;
  if (!row) return { ...HR_DEFAULT_PAY_SETTINGS, minBasicPercent };
  return {
    version: row.version,
    components: row.components as HrPaySettingsInput["components"],
    currency: row.currency as HrPayCurrency,
    minBasicPercent,
    staffIds: row.staffIds as string[],
    managersSeePay: row.managersSeePay,
    employeesSeePay: row.employeesSeePay,
    includeInPayrollExport: row.includeInPayrollExport
  };
}

export async function getHrPaySettingsView(): Promise<HrPaySettingsView> {
  const settings = await getHrPaySettings();
  const [people, approvers] = await Promise.all([loadHrOrgPeople(prisma, settings.staffIds), payApproverIds([])]);
  return { ...settings, staff: [...people.values()], encryptionKeysConfigured: hrKeyRingConfigured(), approvers: approvers.length };
}

const KEYS = ["components", "currency", "staffIds", "managersSeePay", "employeesSeePay", "includeInPayrollExport"] as const;

/** Nobody lets themselves in: neither by naming themselves, nor by switching on that managers see the pay of their team, which is theirs. */
async function assertNotLettingOneselfIn(tx: Tx, actor: HrHiringActor, input: HrPaySettingsInput, current: HrPaySettingsInput): Promise<void> {
  const added = input.staffIds.filter((id) => !current.staffIds.includes(id));
  if (added.some((id) => sameUserId(id, actor.id))) throw paySelf("You cannot name yourself. Ask a colleague who may change these settings.");
  if (!input.managersSeePay || current.managersSeePay || may(actor, permissions.HR_PAY)) return;
  if ((await tx.user.count({ where: { managerId: actor.id, ...ACTIVE_EMPLOYEE_WHERE } })) > 0) {
    throw paySelf("This would show you the pay of your own team. Ask a colleague who may see pay to switch it on.");
  }
}

/** The offer settings page writes the same value and does not raise this row's version, so an old value here must not undo that. */
async function saveLeastBasic(tx: Tx, actor: HrHiringActor, { minBasicPercent, minBasicPercentSeen: seen }: HrPaySettingsInput): Promise<boolean> {
  await tx.$queryRaw`SELECT id FROM \`HrInterviewOfferSettings\` WHERE id = ${HR_INTERVIEW_OFFER_SETTINGS_ID} FOR UPDATE`;
  const offers = await getHrInterviewOfferSettings(tx);
  if (offers.minBasicPercent === minBasicPercent || minBasicPercent === seen) return false;
  if (offers.minBasicPercent !== seen) throw paySettingsChanged();
  const data = { ...offers, minBasicPercent, version: offers.version + 1, updatedById: actor.id };
  if (offers.version === 0) await tx.hrInterviewOfferSettings.create({ data: { id: HR_INTERVIEW_OFFER_SETTINGS_ID, ...data }, select: { id: true } });
  else await tx.hrInterviewOfferSettings.update({ where: { id: HR_INTERVIEW_OFFER_SETTINGS_ID }, data, select: { id: true } });
  return true;
}

export async function saveHrPaySettings(actor: HrHiringActor, body: unknown): Promise<HrPaySettingsView> {
  const sent = hrPaySettingsInputSchema.parse(body);
  await assertHrmsModuleEnabled("pay");
  await hrOrgTransaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM \`HrPaySettings\` WHERE id = ${HR_PAY_SETTINGS_ID} FOR UPDATE`;
    const current = await getHrPaySettings(tx);
    if (current.version !== sent.version) throw paySettingsChanged();
    // Who sees pay is a super admin's to change: from an HR Admin a changed value is refused, and the stored one kept.
    const input = { ...current, ...withoutReservedSettings(actor, sent, current, SUPER_ADMIN_ONLY_SETTINGS.pay) };
    await assertNotLettingOneselfIn(tx, actor, input, current);
    // Only newly named people: somebody who has left stays shown until HR replaces them.
    const added = input.staffIds.filter((id) => !current.staffIds.includes(id));
    const active = await activeHrPeople(tx, added);
    if (!added.every((id) => active.has(id))) throw payPerson("Choose an active person.");
    const basic = await saveLeastBasic(tx, actor, input);
    const changed = KEYS.filter((k) => !isDeepStrictEqual(input[k], current[k]));
    if (changed.length === 0 && !basic) return;
    const { components, currency, staffIds, managersSeePay, employeesSeePay, includeInPayrollExport } = input;
    const data = { version: current.version + 1, components, currency, staffIds, managersSeePay, employeesSeePay, includeInPayrollExport, updatedById: actor.id };
    if (current.version === 0) await tx.hrPaySettings.create({ data: { id: HR_PAY_SETTINGS_ID, ...data }, select: { id: true } });
    else await tx.hrPaySettings.update({ where: { id: HR_PAY_SETTINGS_ID }, data, select: { id: true } });
    // What began while nobody saw their pay is not news on the day it is switched on: only what begins from now on is told.
    const today = hrToday();
    if (employeesSeePay && !current.employeesSeePay) await tx.hrPayRecord.updateMany({ where: { toldOn: null, liveKey: { not: null }, effectiveFrom: { lte: today } }, data: { toldOn: today } });
    // The names of the settings, and by id who was let in or out: never an amount.
    const removed = current.staffIds.filter((id) => !staffIds.includes(id));
    await auditTx(tx, actor.id, "hr.pay_settings_updated", "HrPaySettings", HR_PAY_SETTINGS_ID, { version: data.version, changed: [...changed, ...(basic ? ["minBasicPercent"] : [])], addedIds: added, removedIds: removed }, ipOf(actor));
  }, paySettingsChanged);
  return getHrPaySettingsView();
}
