/**
 * Work facts of one person for a period (programme phase 6 D12): counts beside a review. They are never an input of the score:
 * hrPerfScore takes ratings and weights only, and nothing here is handed to it (pinned by hr-performance-score.test.ts).
 */
import type { HrPerfWorkFacts } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { onTimeShare } from "../on-time-share.js";

export async function perfWorkFacts(userId: string, periodStart: string, periodEnd: string): Promise<HrPerfWorkFacts> {
  const from = new Date(`${periodStart}T00:00:00.000Z`);
  const after = new Date(Date.parse(`${periodEnd}T00:00:00.000Z`) + 86_400_000);
  const [closed, hours] = await Promise.all([
    prisma.ticket.findMany({ where: { assigneeId: userId, closedAt: { gte: from, lt: after } }, select: { closedAt: true, endDate: true, dueAt: true } }),
    prisma.timesheet.aggregate({ _sum: { totalHours: true }, where: { userId, status: "APPROVED", workDate: { gte: from, lt: after } } })
  ]);
  return { ticketsClosed: closed.length, onTimeRate: onTimeShare(closed), approvedHours: Math.round(Number(hours._sum.totalHours ?? 0) * 100) / 100 };
}
