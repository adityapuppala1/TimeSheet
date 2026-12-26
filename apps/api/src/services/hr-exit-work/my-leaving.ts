/** "Before you leave" (programme phase 8): the leaver's own page. Names of areas and dates; no notes, no names of who signs. */
import { hrClearanceAreas, type HrMyLeaving } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { getMyHrAssets } from "../hr-assets/views.js";
import { sameUserId } from "../hr-change/eligibility.js";
import { hrToday } from "../hr-positions/position-shared.js";
import { dayOf, dayOrNull } from "./access.js";
import { hrHandoverLeft } from "./handover-left.js";
import type { HrExitActor } from "./settings.js";

/** null: this person is not leaving. That is an answer, not an error: every profile asks. */
export async function getMyLeaving(viewer: HrExitActor): Promise<HrMyLeaving | null> {
  const exit = await prisma.hrExit.findFirst({ where: { userId: viewer.id, status: "ACCEPTED" }, orderBy: { acceptedAt: "desc" }, select: { id: true, userId: true, lastWorkingDate: true, clearanceRules: true, fnfDueOn: true, fnfPaidOn: true } });
  if (!exit?.lastWorkingDate || !sameUserId(exit.userId, viewer.id)) return null;
  const rows = exit.clearanceRules === null ? [] : await prisma.hrExitClearance.findMany({ where: { exitId: exit.id }, select: { area: true, state: true } });
  const claims = await prisma.hrExpenseClaim.groupBy({ by: ["status"], where: { personId: viewer.id, erasedAt: null, status: { in: ["DRAFT", "PENDING", "APPROVED"] } }, _count: { _all: true } });
  const claimCount = (status: string) => claims.find((c) => c.status === status)?._count._all ?? 0;
  const left = await hrHandoverLeft(prisma, [{ exitId: exit.id, userId: exit.userId }]);
  return {
    exitId: exit.id,
    lastWorkingDate: dayOf(exit.lastWorkingDate),
    today: dayOf(hrToday()),
    toReturn: (await getMyHrAssets(viewer)).items.map(({ code, type, model }) => ({ code, type, model })),
    expenses: { drafts: claimCount("DRAFT"), waiting: claimCount("PENDING"), toBePaid: claimCount("APPROVED") },
    areas: hrClearanceAreas.flatMap((area) => rows.filter((r) => r.area === area).map((r) => ({ area, done: r.state !== "OPEN" }))),
    settlement: { dueOn: dayOrNull(exit.fnfDueOn), paidOn: dayOrNull(exit.fnfPaidOn) },
    handover: (left.get(exit.userId) ?? 0) > 0
  };
}
