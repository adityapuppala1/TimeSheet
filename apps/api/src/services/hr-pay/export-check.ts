/** Before an export with pay (programme phase 8 D24): may it be asked for, who has a record, and what was approved after the lock. No amount is opened. */
import { HR_PAYROLL_MONTH_PATTERN, type HrPayExportCheck } from "@timesheet/shared";
import { z } from "zod";
import { prisma } from "../../config/prisma.js";
import { payrollModeOf } from "../hr-payroll/payroll-access.js";
import { payrollComputeOptions } from "../hr-payroll/payroll-options.js";
import { payrollMonthSource } from "../hr-payroll/payroll-render.js";
import type { HrPayActor } from "./access.js";
import { lastDayOfMonth, payDaysOf, payExportBlock } from "./export-columns.js";
import { dayKey } from "./records.js";
import { getHrPaySettings } from "./settings.js";

const querySchema = z.strictObject({ month: z.string().regex(HR_PAYROLL_MONTH_PATTERN, "Pass the month as YYYY-MM.") });

interface Spell {
  id: string;
  userId: string;
  effectiveFrom: Date;
  approvedAt: Date;
  endedAt: Date | null;
}
/** Pure: the record in force on `day`, as it was known at `at` (null: now). `spells`: newest first day first, of one person. */
export function payKnownAt(spells: readonly Spell[], day: string, at: Date | null): string | null {
  const counted = (s: Spell) => (at === null ? s.endedAt === null : s.approvedAt <= at && (s.endedAt === null || s.endedAt > at));
  return spells.find((s) => dayKey(s.effectiveFrom) <= day && counted(s))?.id ?? null;
}

export async function checkPayExport(actor: HrPayActor, query: unknown): Promise<HrPayExportCheck> {
  const { month } = querySchema.parse(query);
  const why = await payExportBlock(actor, await getHrPaySettings());
  if (why !== null) return { month, allowed: false, why, withPay: 0, withoutPay: 0, changedAfterLock: 0 };
  const { report } = await payrollMonthSource(month, { compute: payrollComputeOptions(await payrollModeOf()) });
  const userIds = report.rows.map((r) => r.userId);
  const [rows, lock, dayOf] = await Promise.all([
    prisma.hrPayRecord.findMany({
      where: { userId: { in: userIds }, erasedAt: null, effectiveFrom: { lte: new Date(`${lastDayOfMonth(month)}T00:00:00.000Z`) } },
      select: { id: true, userId: true, effectiveFrom: true, approvedAt: true, endedAt: true },
      orderBy: [{ effectiveFrom: "desc" }, { approvedAt: "desc" }]
    }),
    prisma.payrollMonthLock.findUnique({ where: { month }, select: { status: true, lockedAt: true } }),
    payDaysOf(month, userIds, actor.id)
  ]);
  const lockedAt = lock?.status === "LOCKED" ? lock.lockedAt : null;
  const spellsOf = new Map<string, Spell[]>();
  for (const r of rows) spellsOf.set(r.userId, [...(spellsOf.get(r.userId) ?? []), r]);
  const people = userIds.map((id) => ({ spells: spellsOf.get(id) ?? [], day: dayOf(id) }));
  const withPay = people.filter((p) => payKnownAt(p.spells, p.day, null) !== null).length;
  const changedAfterLock = lockedAt === null ? 0 : people.filter((p) => payKnownAt(p.spells, p.day, null) !== payKnownAt(p.spells, p.day, lockedAt)).length;
  return { month, allowed: true, why: null, withPay, withoutPay: people.length - withPay, changedAfterLock };
}
