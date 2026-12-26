/**
 * What the clock does to HR cases (programme phase 7 D10): a late one is escalated once; one that waits for the employee is brought to
 * mind once, then resolved; a resolved one is closed. The first two only while the helpdesk is on; the others always, so that nothing
 * stays open because of a switch. Safe on two replicas: each step is a conditional update, and only its winner writes and tells.
 */
import type { Prisma } from "@prisma/client";
import type { HrHelpdeskSettingsInput } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { errorCodeOf } from "../../utils/error-code.js";
import { forEachInOrder } from "../../utils/in-order.js";
import { hrOrgTransaction } from "../hr-organisation/org-shared.js";
import { removeShreddedHrSupportFiles } from "../hr-support/files.js";
import { tellHrCaseWork, tellHrHelpUpdate } from "../hr-support/notices.js";
import { isHrmsModuleOn } from "../hrms-settings.service.js";
import { escalationAudience } from "./access.js";
import { addCaseEvent } from "./case-records.js";
import { getHrHelpdeskSettings, hrCaseCategoryNamed, hrCaseCategoryOf } from "./settings.js";

type Tx = Prisma.TransactionClient;
const LOG = "[hr-helpdesk]";
const DAY = 86_400_000;
const daysAgo = (now: Date, days: number) => new Date(now.getTime() - days * DAY);
const MOVED = { version: { increment: 1 } } as const;

export interface HrCaseTick {
  escalated: number;
  reminded: number;
  resolved: number;
  closed: number;
  failed: number;
}

const FACTS = { id: true, code: true, personId: true, assigneeId: true, categoryId: true } as const;
type Facts = Prisma.HrCaseGetPayload<{ select: typeof FACTS }>;

/** `where` is asked again by the update itself, so a case somebody just answered is left alone. */
async function step(where: Prisma.HrCaseWhereInput, data: Prisma.HrCaseUncheckedUpdateManyInput, onWon: (tx: Tx, c: Facts) => Promise<unknown>, tell: (c: Facts) => Promise<unknown> | void, result: HrCaseTick): Promise<number> {
  const rows = await prisma.hrCase.findMany({ where, select: FACTS });
  let won = 0;
  await forEachInOrder(rows, async (c) => {
    try {
      const isMine = await hrOrgTransaction(async (tx) => {
        const { count } = await tx.hrCase.updateMany({ where: { AND: [{ id: c.id }, where] }, data });
        if (count === 0) return false;
        await onWon(tx, c);
        return true;
      });
      if (!isMine) return;
      won += 1;
      await tell(c);
    } catch (error) {
      result.failed += 1;
      console.error(`${LOG} a case could not be moved on: ${errorCodeOf(error)}`);
    }
  });
  return won;
}

async function escalate(settings: HrHelpdeskSettingsInput, now: Date, result: HrCaseTick): Promise<number> {
  return step(
    { status: { in: ["NEW", "ASSIGNED"] }, dueAt: { lt: now }, escalatedAt: null, erasedAt: null },
    { escalatedAt: now, deskNewsAt: now },
    (tx, c) => addCaseEvent(tx, c.id, { kind: "ESCALATED", byId: null }, now),
    async (c) => {
      const told = await escalationAudience(prisma, hrCaseCategoryOf(settings, c.categoryId), c.personId);
      tellHrCaseWork([...told, c.assigneeId], { id: c.id, code: c.code, category: hrCaseCategoryNamed(settings, c.categoryId).name }, "is past its time");
    },
    result
  );
}

export async function runHrCaseTick(now: Date = new Date()): Promise<HrCaseTick> {
  const [settings, moduleOn] = await Promise.all([getHrHelpdeskSettings(), isHrmsModuleOn("helpdesk")]);
  const result: HrCaseTick = { escalated: 0, reminded: 0, resolved: 0, closed: 0, failed: 0 };
  const tellPerson = (c: Facts) => tellHrHelpUpdate([c.personId]);
  if (moduleOn) {
    result.escalated = await escalate(settings, now, result);
    result.reminded = await step(
      { status: "WAITING", waitingSince: { lte: daysAgo(now, settings.waitingDays / 2), gt: daysAgo(now, settings.waitingDays) }, remindedAt: null, erasedAt: null },
      { remindedAt: now, personNewsAt: now },
      async () => undefined,
      tellPerson,
      result
    );
  }
  // minutesLeft stays as it was when the case began to wait.
  result.resolved = await step(
    { status: "WAITING", waitingSince: { lte: daysAgo(now, settings.waitingDays) }, erasedAt: null },
    { ...MOVED, status: "RESOLVED", resolvedAt: now, waitingSince: null, remindedAt: null, personNewsAt: now, deskNewsAt: now },
    (tx, c) => addCaseEvent(tx, c.id, { kind: "RESOLVED", byId: null }, now),
    tellPerson,
    result
  );
  result.closed = await step(
    { status: "RESOLVED", resolvedAt: { lte: daysAgo(now, settings.closeAfterDays) }, erasedAt: null },
    { ...MOVED, status: "CLOSED", closedAt: now, personNewsAt: now, deskNewsAt: now },
    (tx, c) => addCaseEvent(tx, c.id, { kind: "CLOSED", byId: null }, now),
    tellPerson,
    result
  );
  return result;
}

export const sweepShreddedCaseFiles = () =>
  removeShreddedHrSupportFiles(
    (afterId, take) => prisma.hrCaseFile.findMany({ where: { id: { gt: afterId }, shreddedAt: { not: null }, storageKey: { not: null } }, orderBy: { id: "asc" }, take, select: { id: true, storageKey: true } }),
    (id) => prisma.hrCaseFile.updateMany({ where: { id, shreddedAt: { not: null } }, data: { storageKey: null } })
  );
