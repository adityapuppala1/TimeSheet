/**
 * The workspace's working days for HR dates: the first week of a joiner and the due date of a final settlement. Working days come from the
 * planning settings, holidays from the default calendar, optional ones left out. Days are UTC midnights, as a DATE column holds them.
 */
import type { Prisma } from "@prisma/client";
import { getPlanningSettings } from "./planning.service.js";

const DAY_MS = 86_400_000;
const dayKey = (d: Date) => d.toISOString().slice(0, 10);
export const hrDaysAfter = (from: Date, days: number) => new Date(from.getTime() + days * DAY_MS);

/** The next `count` working days after `from`, looking `within` calendar days ahead. Fewer when there are not that many. */
export async function hrNextWorkingDays(db: Prisma.TransactionClient, from: Date, count: number, within: number): Promise<string[]> {
  if (count <= 0) return [];
  const until = hrDaysAfter(from, within);
  const [{ workingDays }, holidays] = await Promise.all([
    getPlanningSettings(db),
    db.holiday.findMany({ where: { isOptional: false, date: { gt: from, lte: until }, calendar: { isDefault: true } }, select: { date: true } })
  ]);
  const off = new Set(holidays.map((h) => dayKey(h.date)));
  const works = new Set(workingDays as readonly number[]);
  const dates: string[] = [];
  for (let day = hrDaysAfter(from, 1); dates.length < count && day <= until; day = hrDaysAfter(day, 1)) if (works.has(day.getUTCDay()) && !off.has(dayKey(day))) dates.push(dayKey(day));
  return dates;
}
