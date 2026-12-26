/** What the first day of a record does (programme phase 8 D22, D26): the person is told, once, and a promotion sets their designation. */
import { prisma } from "../../config/prisma.js";
import { errorCodeOf } from "../../utils/error-code.js";
import { forEachInOrder } from "../../utils/in-order.js";
import { auditTx } from "../audit.service.js";
import { sendHrWorkNotice } from "../hr-exit-work/notices.js";
import { hrOrgBusy } from "../hr-organisation/org-shared.js";
import { hrToday } from "../hr-positions/position-shared.js";
import { hrSubjectTransaction, lockProfileSubject } from "../hr-profile/profile.service.js";
import { hrDaysAfter } from "../hr-working-days.js";
import { getHrPaySettings } from "./settings.js";
import { ACTIVE_EMPLOYEE_WHERE } from "../people-visibility.service.js";

const AT_ONCE = 500;
/** A notice about pay that started long ago says nothing new. */
const TELL_DAYS = 400;

/** Conditional UPDATE, so two replicas tell once. Nobody is told while employees do not see their pay. */
export async function tellStartedPay(): Promise<number> {
  const { employeesSeePay } = await getHrPaySettings();
  if (!employeesSeePay) return 0;
  const today = hrToday();
  const due = await prisma.hrPayRecord.findMany({
    where: { toldOn: null, liveKey: { not: null }, erasedAt: null, effectiveFrom: { lte: today, gte: hrDaysAfter(today, -TELL_DAYS) } },
    select: { id: true, userId: true },
    orderBy: { effectiveFrom: "asc" },
    take: AT_ONCE
  });
  let told = 0;
  await forEachInOrder(due, async ({ id, userId }) => {
    const { count } = await prisma.hrPayRecord.updateMany({ where: { id, toldOn: null, liveKey: { not: null } }, data: { toldOn: today } });
    if (count === 0) return;
    told += 1;
    await sendHrWorkNotice([userId], { category: "hr.pay_record", title: "Your pay record was updated", body: "Your pay record was updated. Open My pay to see it.", link: "/app/my-pay" });
  });
  return told;
}

/** The designation text of the chosen designation, whose name the organisation owns. Position and grade stay: HR checks them on the page. */
async function promote(line: { id: string; userId: string; roundId: string; designationId: string | null }, approvedById: string): Promise<boolean> {
  return hrSubjectTransaction(async (tx) => {
    await lockProfileSubject(tx, line.userId, approvedById);
    const [record, designation, person] = await Promise.all([
      tx.hrPayRecord.findUnique({ where: { roundId_userId: { roundId: line.roundId, userId: line.userId } }, select: { endedAs: true, erasedAt: true } }),
      line.designationId === null ? null : tx.hrDesignation.findUnique({ where: { id: line.designationId }, select: { id: true, name: true } }),
      tx.user.count({ where: { id: line.userId, ...ACTIVE_EMPLOYEE_WHERE } })
    ]);
    const { count } = await tx.hrPayRoundLine.updateMany({ where: { id: line.id, promotedAt: null }, data: { promotedAt: new Date() } });
    // Taken out before it began, or the person has left: the line is finished without a promotion.
    if (count === 0 || record === null || record.endedAs === "REMOVED" || record.erasedAt !== null || !designation || person === 0) return false;
    await tx.user.update({ where: { id: line.userId }, data: { designation: designation.name }, select: { id: true } });
    await auditTx(tx, approvedById, "hr.promotion_applied", "User", line.userId, { subjectUserId: line.userId, designationId: designation.id, roundId: line.roundId });
    return true;
  }, hrOrgBusy);
}

export async function applyDuePromotions(): Promise<number> {
  const today = hrToday();
  const rounds = await prisma.hrPayRound.findMany({ where: { kind: "REVIEW", effectiveFrom: { lte: today, gte: hrDaysAfter(today, -TELL_DAYS) }, approvedById: { not: null } }, select: { id: true, approvedById: true } });
  const approver = new Map(rounds.map((r) => [r.id, r.approvedById!]));
  const lines = await prisma.hrPayRoundLine.findMany({
    where: { roundId: { in: [...approver.keys()] }, decision: "PROMOTION", applied: true, promotedAt: null, erasedAt: null },
    select: { id: true, userId: true, roundId: true, designationId: true }
  });
  let done = 0;
  await forEachInOrder(lines, async (line) => {
    try {
      if (await promote(line, approver.get(line.roundId)!)) done += 1;
    } catch (error) {
      // Tried again in an hour; the others go on.
      console.error(`[hr-pay] a promotion was not applied: ${errorCodeOf(error)}`);
    }
  });
  return done;
}
