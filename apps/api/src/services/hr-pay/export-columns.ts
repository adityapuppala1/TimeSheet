/**
 * Pay in the payroll export (programme phase 8 D24): the columns, worked out while the file is built and kept nowhere. Three locks, as for
 * bank details: the setting, the module, and that the exporter may see pay. The pay is the one in force on the last day of the month, or on the
 * last working day of somebody who left in it; a change inside the month shows by its date, and the provider works out the share.
 */
import { HR_PAYROLL_PAY_LABELS, type HrPaySettingsInput } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { AppError } from "../../middleware/error.js";
import { isHrmsModuleOn } from "../hrms-settings.service.js";
import { seesPay, type HrPayActor } from "./access.js";
import { sameUserId } from "../hr-change/eligibility.js";
import { hrToday } from "../hr-positions/position-shared.js";
import { dayKey, loadPayRecords, payInForce, type PayRecord } from "./records.js";
import { getHrPaySettings } from "./settings.js";

/** Why this person may not export pay, or null. */
export async function payExportBlock(actor: HrPayActor, settings: HrPaySettingsInput): Promise<string | null> {
  if (!(await isHrmsModuleOn("pay"))) return "Pay records are switched off.";
  if (!settings.includeInPayrollExport) return "Pay in the payroll export is switched off in the pay settings.";
  return seesPay(actor, settings) ? null : "You need access to pay records to export pay.";
}
export async function assertPayExportAllowed(actor: HrPayActor): Promise<void> {
  const why = await payExportBlock(actor, await getHrPaySettings());
  if (why !== null) throw new AppError(403, why, { code: "HR_PAYROLL_PAY_FORBIDDEN" });
}

export const lastDayOfMonth = (month: string) => dayKey(new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)));

/** The day that decides for each person of a month. The exporter's own is never after today: their next pay is not theirs to read yet. */
export async function payDaysOf(month: string, userIds: readonly string[], viewerId: string): Promise<(userId: string) => string> {
  const last = lastDayOfMonth(month);
  const leavers = await prisma.user.findMany({ where: { id: { in: [...userIds] }, lastWorkingDate: { not: null } }, select: { id: true, lastWorkingDate: true } });
  const dayOf = new Map(leavers.map((l) => [l.id, dayKey(l.lastWorkingDate!)]));
  const today = dayKey(hrToday());
  return (userId) => {
    const days = [last, dayOf.get(userId) ?? last, ...(sameUserId(userId, viewerId) ? [today] : [])];
    return days.sort((a, b) => a.localeCompare(b))[0];
  };
}

const nameKey = (text: string) => text.trim().toLowerCase();

/** Pure: total, currency, first day, one cell for each part of the settings, and the rest, so the parts always add up. */
export function payCells(record: Pick<PayRecord, "pay" | "total" | "effectiveFrom"> | null, components: HrPaySettingsInput["components"]): string[] {
  if (record === null) return ["", "", "", ...components.map(() => ""), ""];
  const amountOf = new Map(record.pay.lines.map((l) => [nameKey(l.label), l.amount]));
  const parts = components.map((c) => amountOf.get(nameKey(c.label)) ?? 0);
  const other = record.total - parts.reduce((sum, n) => sum + n, 0);
  return [String(record.total), record.pay.currency, record.effectiveFrom, ...parts.map(String), String(other)];
}

export interface PayColumns {
  heads: string[];
  cellsOf: (userId: string) => string[];
}
export async function payColumnsFor(month: string, userIds: readonly string[], viewerId: string): Promise<PayColumns> {
  const [{ components }, records, dayOf] = await Promise.all([getHrPaySettings(), loadPayRecords(prisma, userIds, { liveKey: { not: null } }), payDaysOf(month, userIds, viewerId)]);
  const byPerson = new Map<string, PayRecord[]>();
  for (const r of records) byPerson.set(r.userId, [...(byPerson.get(r.userId) ?? []), r]);
  const { payTotal, payCurrency, payFrom, payOther } = HR_PAYROLL_PAY_LABELS;
  return {
    heads: [payTotal, payCurrency, payFrom, ...components.map((c) => c.label), payOther],
    cellsOf: (userId) => payCells(payInForce(byPerson.get(userId) ?? [], dayOf(userId)), components)
  };
}
