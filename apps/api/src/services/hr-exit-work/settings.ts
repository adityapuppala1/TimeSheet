/** Exits and probation (programme phase 8 D7, D9): one versioned row, the contract's defaults while it does not exist. */
import { isDeepStrictEqual } from "node:util";
import type { Prisma } from "@prisma/client";
import { canChangeHrSettings, HR_DEFAULT_EXIT_SETTINGS, hrClearanceAreas, hrExitSettingsInputSchema, type HrClearanceArea, type HrClearanceCheck, type HrExitSettingsInput, type HrExitSettingsView } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { getAttendanceSettings } from "../attendance-settings.service.js";
import { auditTx } from "../audit.service.js";
import type { HrHiringActor } from "../hr-approval-requests/approval-requests.service.js";
import { hrOrgTransaction, ipOf, loadHrOrgPeople } from "../hr-organisation/org-shared.js";
import { activeHrPeople } from "../hr-support/people.js";
import { assertHrmsModuleEnabled } from "../hrms-settings.service.js";
import { exitPersonInvalid, exitSettingsChanged } from "./errors.js";

type Tx = Prisma.TransactionClient;
/** With the active role, for the parts of the app outside HR that go by it. */
export type HrExitActor = HrHiringActor & { role?: string };
export const HR_EXIT_SETTINGS_ID = "default";

/** As stored: only saveHrExitSettings writes the row, through the shared schema. */
export async function getHrExitSettings(db: Tx = prisma): Promise<HrExitSettingsInput> {
  const row = await db.hrExitSettings.findUnique({ where: { id: HR_EXIT_SETTINGS_ID } });
  if (!row) return { ...HR_DEFAULT_EXIT_SETTINGS };
  return {
    version: row.version,
    clearanceOn: row.clearanceOn,
    areas: row.areas as HrExitSettingsInput["areas"],
    askDaysBefore: row.askDaysBefore,
    settlementDays: row.settlementDays,
    settlementDayKind: row.settlementDayKind === "CALENDAR" ? "CALENDAR" : "WORKING",
    settlementWarnDays: row.settlementWarnDays
  };
}

/** When the row was last written. null: never. */
export async function hrExitSettingsSavedAt(db: Tx = prisma): Promise<Date | null> {
  return (await db.hrExitSettings.findUnique({ where: { id: HR_EXIT_SETTINGS_ID }, select: { updatedAt: true } }))?.updatedAt ?? null;
}

const ownersOf = (s: Pick<HrExitSettingsInput, "areas">) => [...new Set(s.areas.flatMap((a) => a.ownerIds))];

/** Whether the caller may change the attendance settings decides a link only: their own routes check it. */
export async function getHrExitSettingsView(actor: HrExitActor): Promise<HrExitSettingsView> {
  const [settings, attendance] = await Promise.all([getHrExitSettings(), getAttendanceSettings()]);
  const people = await loadHrOrgPeople(prisma, ownersOf(settings));
  return {
    ...settings,
    owners: [...people.values()],
    probation: {
      on: attendance.probationEnabled,
      months: attendance.probationMonths,
      reminderDays: attendance.probationReminderDays,
      canEdit: canChangeHrSettings(actor)
    }
  };
}

const KEYS = ["clearanceOn", "areas", "askDaysBefore", "settlementDays", "settlementDayKind", "settlementWarnDays"] as const;

/** In the contract's order, so an unchanged form is an unchanged row. */
const inOrder = (areas: HrExitSettingsInput["areas"]): HrExitSettingsInput["areas"] => hrClearanceAreas.map((area) => areas.find((a) => a.area === area)!);

export async function saveHrExitSettings(actor: HrExitActor, body: unknown): Promise<HrExitSettingsView> {
  const parsed = hrExitSettingsInputSchema.parse(body);
  const input = { ...parsed, areas: inOrder(parsed.areas) };
  await assertHrmsModuleEnabled("offboarding");
  await hrOrgTransaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM \`HrExitSettings\` WHERE id = ${HR_EXIT_SETTINGS_ID} FOR UPDATE`;
    const current = await getHrExitSettings(tx);
    if (current.version !== input.version) throw exitSettingsChanged();
    const changed = KEYS.filter((k) => !isDeepStrictEqual(input[k], current[k]));
    if (changed.length === 0) return;
    // Only newly named people: somebody who has left stays shown until HR replaces them.
    const known = new Set(ownersOf(current));
    const added = ownersOf(input).filter((id) => !known.has(id));
    const active = await activeHrPeople(tx, added);
    if (!added.every((id) => active.has(id))) throw exitPersonInvalid();
    const data = { ...input, version: current.version + 1, updatedById: actor.id };
    if (current.version === 0) await tx.hrExitSettings.create({ data: { id: HR_EXIT_SETTINGS_ID, ...data }, select: { id: true } });
    else await tx.hrExitSettings.update({ where: { id: HR_EXIT_SETTINGS_ID }, data, select: { id: true } });
    await auditTx(tx, actor.id, "hr.exit_settings_updated", "HrExitSettings", HR_EXIT_SETTINGS_ID, { version: data.version, changed }, ipOf(actor));
  }, exitSettingsChanged);
  return getHrExitSettingsView(actor);
}

/** What an exit keeps of the settings from its acceptance on (HrExit.clearanceRules). */
export interface HrClearanceRules {
  areas: Array<{ area: HrClearanceArea; ownerIds: string[]; checks: HrClearanceCheck[] }>;
  askDaysBefore: number;
}
export const clearanceRulesOf = (s: HrExitSettingsInput): HrClearanceRules => ({
  areas: s.areas.filter((a) => a.on).map(({ area, ownerIds, checks }) => ({ area, ownerIds, checks })),
  askDaysBefore: s.askDaysBefore
});
export const readClearanceRules = (json: unknown): HrClearanceRules | null => (json === null || json === undefined ? null : (json as HrClearanceRules));
