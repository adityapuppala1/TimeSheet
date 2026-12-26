/** The desk's numbers (programme phase 7), over the cases the caller may work on. */
import { HR_CASE_MIN_RATINGS, hrCaseNumberDays, type HrCaseNumbers } from "@timesheet/shared";
import { z } from "zod";
import { prisma } from "../../config/prisma.js";
import type { HrHiringActor } from "../hr-approval-requests/approval-requests.service.js";
import { addDaysKey } from "../leave-calc.js";
import { hrChecklistToday } from "../hr-checklists/run-views.js";
import { caseForbidden, deskCasesWhere, isOnDesk } from "./access.js";
import { HR_CASE_LIVE, isLive } from "./case-views.js";
import { getHrHelpdeskSettings, hrCaseCategoryNamed } from "./settings.js";

/** The query's `days`: one of the periods the page offers. */
export const hrPeriodOf = (query: unknown): number => {
  const { days } = z.object({ days: z.string().optional() }).parse(query);
  return z.literal([...hrCaseNumberDays]).parse(parseInt(days ?? "30", 10));
};
/** The start of the first of `days` days that end today, in the server's zone. */
export function hrPeriodStart(days: number): Date {
  const [y, m, d] = addDaysKey(hrChecklistToday(), 1 - days).split("-").map((p) => parseInt(p, 10));
  return new Date(y, m - 1, d);
}

const average = (all: readonly number[]) => (all.length === 0 ? null : all.reduce((sum, n) => sum + n, 0) / all.length);
const rounded = (n: number | null, by: number) => (n === null ? null : Math.round(n * by) / by);

/** The cases this person may work on that are open, or were raised or resolved since `from`. Also the cases report (programme phase 9). */
export async function hrDeskCaseRows(actor: HrHiringActor, from: Date) {
  const settings = await getHrHelpdeskSettings();
  if (!(await isOnDesk(actor, settings))) throw caseForbidden();
  const now = new Date();
  const rows = await prisma.hrCase.findMany({
    where: { AND: [deskCasesWhere(actor, settings), { OR: [{ status: { in: [...HR_CASE_LIVE] } }, { createdAt: { gte: from } }, { resolvedAt: { gte: from } }] }] },
    select: { categoryId: true, status: true, assigneeId: true, dueAt: true, createdAt: true, resolvedAt: true, targetMinutes: true, minutesLeft: true, rating: true }
  });
  return { settings, rows, isLate: (c: (typeof rows)[number]) => isLive(c.status) && c.dueAt !== null && c.dueAt < now };
}

export async function getHrCaseNumbers(actor: HrHiringActor, query: unknown): Promise<HrCaseNumbers> {
  const days = hrPeriodOf(query);
  const from = hrPeriodStart(days);
  const { settings, rows, isLate } = await hrDeskCaseRows(actor, from);
  const live = rows.filter((c) => isLive(c.status));
  const resolved = rows.filter((c) => c.resolvedAt !== null && c.resolvedAt >= from);
  const ratings = resolved.map((c) => c.rating).filter((r): r is number => r !== null);
  const met = average(resolved.map((c) => ((c.minutesLeft ?? 0) >= 0 ? 100 : 0)));
  const used = average(resolved.map((c) => (c.targetMinutes - (c.minutesLeft ?? 0)) / 60));
  const categories = [...new Set(rows.map((c) => c.categoryId))].map((id) => {
    const own = rows.filter((c) => c.categoryId === id);
    return { category: hrCaseCategoryNamed(settings, id), raised: own.filter((c) => c.createdAt >= from).length, open: own.filter((c) => isLive(c.status)).length, overdue: own.filter(isLate).length };
  });
  return {
    days,
    open: live.length,
    unassigned: live.filter((c) => c.assigneeId === null).length,
    overdue: live.filter(isLate).length,
    waiting: live.filter((c) => c.status === "WAITING").length,
    resolved: resolved.length,
    targetMetPercent: rounded(met, 1),
    averageHoursToResolve: rounded(used, 1),
    satisfaction: { average: ratings.length < HR_CASE_MIN_RATINGS ? null : rounded(average(ratings), 10), answers: ratings.length },
    categories: categories.sort((a, b) => b.raised - a.raised || a.category.name.localeCompare(b.category.name))
  };
}
