/** How a choice is shown: to its person, and to the desk. */
import type { HrBenefitEnrolment, Prisma } from "@prisma/client";
import type { HrBenefitChoiceDetail, HrBenefitChoiceRow, HrBenefitKind, HrBenefitLevel, HrBenefitOccasionKind, HrBenefitRejectReason, HrBenefitStatus } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { openHrText } from "../hr-support/seal.js";
import { amountsOf, dayOf, openDetails, openMember } from "./core.js";
import { cardFiles } from "./files.js";
import { coverEnd, endReasonOf } from "./rules.js";

type Row = Omit<HrBenefitEnrolment, "memberNumberEnc">;
export interface PlanName {
  name: string;
  kind: string;
}
export const planNames = async (rows: readonly { planId: string | null }[]): Promise<Map<string, PlanName>> =>
  new Map((await prisma.hrBenefitPlan.findMany({ where: { id: { in: rows.flatMap((r) => (r.planId === null ? [] : [r.planId])) } }, select: { id: true, name: true, kind: true } })).map((p) => [p.id, p]));

/** What a row shows besides its own columns. */
export interface RowFacts {
  plans: ReadonlyMap<string, PlanName>;
  cancelledWindows: ReadonlySet<string>;
}
export async function rowFacts(rows: readonly Pick<Row, "planId" | "occasionKind" | "occasionId">[]): Promise<RowFacts> {
  const windows = rows.flatMap((r) => (r.occasionKind === "YEARLY" && r.occasionId !== null ? [r.occasionId] : []));
  const [plans, cancelled] = await Promise.all([planNames(rows), prisma.hrBenefitWindow.findMany({ where: { id: { in: [...new Set(windows)] }, cancelledAt: { not: null } }, select: { id: true } })]);
  return { plans, cancelledWindows: new Set(cancelled.map((w) => w.id)) };
}

export function choiceRow(r: Row, { plans, cancelledWindows }: RowFacts, lastWorkingDate: Date | null): HrBenefitChoiceRow {
  const plan = r.planId === null ? undefined : plans.get(r.planId);
  const [startsOn, endsOn] = [dayOf(r.startsOn), coverEnd(r, lastWorkingDate)];
  // They left before its first day.
  const never = r.status === "APPROVED" && r.choice === "ENROL" && endsOn !== null && endsOn < startsOn;
  return {
    id: r.id,
    version: r.version,
    choice: r.choice as HrBenefitChoiceRow["choice"],
    slot: r.slot,
    status: never ? "REPLACED" : (r.status as HrBenefitStatus),
    planId: r.planId,
    plan: plan?.name ?? null,
    kind: (plan?.kind as HrBenefitKind | undefined) ?? null,
    level: r.level as HrBenefitLevel | null,
    occasion: r.occasionKind as HrBenefitOccasionKind,
    startsOn,
    endsOn,
    endReason: endReasonOf(r, lastWorkingDate),
    windowCancelled: r.occasionKind === "YEARLY" && cancelledWindows.has(r.occasionId ?? ""),
    sentAt: r.createdAt.toISOString()
  };
}

/** Opens what is sealed. The caller has checked who asks: the person, or the desk after its audit row. */
export async function choiceDetails(rows: readonly Row[], lastWorkingDate: Date | null, db: Prisma.TransactionClient = prisma): Promise<HrBenefitChoiceDetail[]> {
  const ids = { in: rows.map((r) => r.id) };
  const [facts, cards, covered, nominees, numbers] = await Promise.all([
    rowFacts(rows),
    cardFiles(ids.in),
    db.hrBenefitCovered.findMany({ where: { enrolmentId: ids } }),
    db.hrBenefitNominee.findMany({ where: { enrolmentId: ids }, select: { id: true, enrolmentId: true, detailsEnc: true }, orderBy: { position: "asc" } }),
    db.hrBenefitEnrolment.findMany({ where: { id: ids, memberNumberEnc: { not: null } }, select: { id: true, memberNumberEnc: true } })
  ]);
  const members = await db.hrBenefitFamilyMember.findMany({ where: { id: { in: covered.map((c) => c.memberId) } }, select: { id: true, version: true, detailsEnc: true, pendingEnc: true }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] });
  return rows.map((r) => {
    const on = new Set(covered.filter((c) => c.enrolmentId === r.id).map((c) => c.memberId));
    const number = numbers.find((n) => n.id === r.id);
    return {
      ...choiceRow(r, facts, lastWorkingDate),
      amounts: amountsOf(r),
      covered: members.filter((m) => on.has(m.id)).map((m) => ({ ...openDetails("HrBenefitFamilyMember", m.id, m.detailsEnc), id: m.id, version: m.version, waiting: openMember(m.id, "pending", m.pendingEnc) })),
      nominees: nominees.filter((n) => n.enrolmentId === r.id).map((n) => openDetails("HrBenefitNominee", n.id, n.detailsEnc)),
      memberNumber: number ? openHrText("HrBenefitEnrolment", r.id, "memberNumber", number.memberNumberEnc) : null,
      card: cards.get(r.id) ?? null,
      rejectReason: r.rejectReason as HrBenefitRejectReason | null
    };
  });
}
