/** The final settlement of an exit (programme phase 8 D9): when it is due and when the money went out. No amount is stored or worked out. */
import type { Prisma } from "@prisma/client";
import { hrSettlementPaidSchema, hrSettlementState, permissions, type HrExitSettlement, type HrExitSettingsInput, type HrSettlementDayKind } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { dateKeyToUtc } from "../../utils/recipient-time.js";
import { auditTx } from "../audit.service.js";
import { may } from "../hr-approval-requests/views.js";
import { HR_TX_OPTIONS } from "../hr-change/hr-change.service.js";
import { HR_EXIT_ENTITY } from "../hr-offboarding/exit-access.js";
import { hrOrgPersonOf, ipOf, loadHrOrgPeople } from "../hr-organisation/org-shared.js";
import { hrToday } from "../hr-positions/position-shared.js";
import { paidFromSalary } from "../hr-salary/settlements.js";
import { hrDaysAfter } from "../hr-working-days.js";
import { assertSettlementSeen, dayOf, dayOrNull, exitWorkTransaction, loadExitSight, momentDay, type ExitSight, type ExitWorkRow } from "./access.js";
import { newSettlementColumns } from "./due-date.js";
import { exitForbidden, exitInvalid, settlementState } from "./errors.js";
import type { HrExitActor } from "./settings.js";

type Tx = Prisma.TransactionClient;
type SettlementRow = Pick<ExitWorkRow, "fnfStatus" | "fnfDays" | "fnfDayKind" | "fnfDueOn" | "fnfPaidOn">;

export const settlementStateOf = (row: Pick<SettlementRow, "fnfDueOn" | "fnfPaidOn">, warnDays: number, today = dayOf(hrToday())) =>
  hrSettlementState({ dueOn: dayOrNull(row.fnfDueOn), paidOn: dayOrNull(row.fnfPaidOn), warnFrom: row.fnfDueOn === null ? null : dayOf(hrDaysAfter(row.fnfDueOn, -warnDays)) }, today);

const mayPay = (viewer: HrExitActor) => may(viewer, permissions.HR_PAYROLL) && may(viewer, permissions.HR_VIEW);
/** HR, and the people named for Finance. */
export const seesSettlement = (sight: Pick<ExitSight, "hr" | "mine">) => sight.hr || sight.mine.includes("FINANCE");

export async function settlementViewOf(db: Tx, viewer: HrExitActor, sight: ExitSight, settings: Pick<HrExitSettingsInput, "settlementWarnDays">): Promise<HrExitSettlement | null> {
  if (!seesSettlement(sight)) return null;
  const { exit } = sight;
  const people = await loadHrOrgPeople(db, [exit.fnfSignedOffById, exit.fnfPaidById]);
  return {
    status: exit.fnfStatus,
    state: settlementStateOf(exit, settings.settlementWarnDays),
    dueOn: dayOrNull(exit.fnfDueOn),
    days: exit.fnfDays,
    dayKind: exit.fnfDayKind as HrSettlementDayKind | null,
    paidOn: dayOrNull(exit.fnfPaidOn),
    signedOffBy: hrOrgPersonOf(people, exit.fnfSignedOffById),
    signedOffAt: exit.fnfSignedOffAt ? momentDay(exit.fnfSignedOffAt) : null,
    paidBy: exit.fnfPaidOn === null ? null : hrOrgPersonOf(people, exit.fnfPaidById),
    can: { setPaid: mayPay(viewer) && exit.fnfStatus === "SIGNED_OFF" && exit.erasedAt === null }
  };
}

/** "Paid" is a day, not a figure: the figures are agreed with the two-person sign-off before. */
export async function setExitSettlementPaid(actor: HrExitActor, exitId: string, body: unknown): Promise<void> {
  const { seen, paidOn } = hrSettlementPaidSchema.parse(body);
  const early = await loadExitSight(actor, exitId);
  if (!mayPay(actor)) throw exitForbidden();
  await exitWorkTransaction(actor, early, async (tx, sight) => {
    assertSettlementSeen(sight, seen);
    if (await paidFromSalary(tx, exitId)) throw settlementState("This settlement is paid under Salary and tax. Record the payment there: the day comes from it.");
    if (sight.exit.fnfStatus !== "SIGNED_OFF") throw settlementState("The settlement has to be signed off first.");
    if (paidOn !== null && paidOn > dayOf(hrToday())) throw exitInvalid("Choose today or an earlier day.");
    await tx.hrExit.update({
      where: { id: exitId },
      data: { fnfPaidOn: paidOn === null ? null : dateKeyToUtc(paidOn), fnfPaidById: paidOn === null ? null : actor.id, settlementVersion: { increment: 1 } },
      select: { id: true }
    });
    await auditTx(tx, actor.id, "hr.exit_settlement_paid", HR_EXIT_ENTITY, exitId, { exitId, subjectUserId: sight.exit.userId, from: dayOrNull(sight.exit.fnfPaidOn), to: paidOn }, ipOf(actor));
  });
}

/** The worker's: accepted exits from before this feature whose last working day has not passed. The others stay without a date. */
export async function setMissingDueDates(): Promise<number> {
  const today = hrToday();
  const where = { status: "ACCEPTED", fnfDueOn: null, lastWorkingDate: { gte: today } } satisfies Prisma.HrExitWhereInput;
  const rows = await prisma.hrExit.findMany({ where, select: { id: true }, orderBy: { id: "asc" }, take: 500 });
  let set = 0;
  for (const { id } of rows) {
    set += await prisma.$transaction(async (tx: Tx) => {
      await tx.$queryRaw`SELECT id FROM \`HrExit\` WHERE id = ${id} FOR UPDATE`;
      const exit = await tx.hrExit.findFirst({ where: { id, ...where }, select: { lastWorkingDate: true } });
      if (!exit?.lastWorkingDate) return 0;
      await tx.hrExit.update({ where: { id }, data: { ...(await newSettlementColumns(tx, exit.lastWorkingDate)), settlementVersion: { increment: 1 } }, select: { id: true } });
      return 1;
    }, HR_TX_OPTIONS);
  }
  return set;
}
