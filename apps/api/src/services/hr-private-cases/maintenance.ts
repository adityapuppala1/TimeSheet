/**
 * What the worker does to private reports (programme phase 7 D14, D19, D21): reminds the committee of dates, tells the person who raised
 * a report that nobody can read it any more, starts the keeping time of an open report that nobody can open, and erases reports whose
 * keeping time is over. Runs whether the module is on or not.
 * Safe to run twice and on two replicas: each report is locked, and what was done is on it. Logs counts and codes, never an id.
 */
import { prisma } from "../../config/prisma.js";
import { AppError } from "../../middleware/error.js";
import { errorCodeOf } from "../../utils/error-code.js";
import { hrKeyRingConfigured } from "../../utils/hr-crypto.js";
import { forEachInOrder } from "../../utils/in-order.js";
import { hrChecklistToday } from "../hr-checklists/run-views.js";
import { hrOrgTransaction } from "../hr-organisation/org-shared.js";
import { removeShreddedHrSupportFiles } from "../hr-support/files.js";
import { tellHrHelpUpdate } from "../hr-support/notices.js";
import { activeHrPeople } from "../hr-support/people.js";
import { getPrivateSettings, loadCommittee, shareCommitteeTx } from "./committee.js";
import { dueReminders, keptUntil, shutOutOf } from "./private-rules.js";
import { lockReport, readReaders, writeReport, type PrivateReport, type Tx } from "./records.js";
import { tellWhoRaisedUnread } from "./reports.service.js";

const LOG = "[hr-private-cases]";
const codeOf = (error: unknown) => (error instanceof AppError ? error.code : errorCodeOf(error));

/** Marks the reminder sent, then says who gets it. null: nothing is due. */
async function remindOne(id: string, today: string): Promise<string[] | null> {
  return hrOrgTransaction(async (tx) => {
    const report = await lockReport(tx, id);
    const { dates } = report.body;
    if (report.status === "CLOSED" || dates === null) return null;
    const due = dueReminders(dates, hrChecklistToday(report.createdAt), today);
    if (due.length === 0) return null;
    const now = new Date();
    await writeReport(tx, id, { readerNewsAt: now }, { ...report.body, dates: { ...dates, reminded: [...dates.reminded, ...due] } });
    const active = new Set((await loadCommittee(tx)).filter((m) => m.active && !m.locked).map((m) => m.personId));
    return (await readReaders(tx, id)).map((r) => r.personId).filter((p) => active.has(p));
  });
}

/**
 * Whether anyone can open this report, now or by a step they can still take. A live reader counts while they are an active member, also
 * with a locked sign-in, which can be unlocked: they can let a newer member in. Whoever raised it counts while their account is
 * active: they can hand it to the present committee. With none of them left, a new member would never get it either.
 */
async function someoneCanOpen(tx: Tx, report: PrivateReport): Promise<boolean> {
  if ((await activeHrPeople(tx, [report.raisedById])).size > 0) return true;
  const shutOut = shutOutOf(report);
  const members = new Set((await loadCommittee(tx)).filter((m) => m.active && !shutOut.includes(m.personId)).map((m) => m.personId));
  return (await readReaders(tx, report.id)).some((r) => members.has(r.personId));
}

/** An open report nobody can open is kept as long as a closed one, from the day that is seen. When somebody can again, that ends. */
async function markUnreachable(id: string, today: string): Promise<void> {
  await hrOrgTransaction(async (tx) => {
    await shareCommitteeTx(tx);
    const report = await lockReport(tx, id);
    if (report.status === "CLOSED") return;
    const reachable = await someoneCanOpen(tx, report);
    if (reachable !== (report.keepUntil !== null)) return;
    await writeReport(tx, id, { keepUntil: reachable ? null : keptUntil(today, (await getPrivateSettings(tx)).keepYears) });
  });
}

/** Open reports: dates, reports nobody reads, and reports nobody can open. */
export async function tendPrivateReports(now: Date = new Date()): Promise<{ reminded: number; unread: number; failed: number }> {
  const result = { reminded: 0, unread: 0, failed: 0 };
  if (!hrKeyRingConfigured()) return result;
  const rows = await prisma.hrPrivateCase.findMany({ where: { status: { not: "CLOSED" }, erasedAt: null }, select: { id: true } });
  await forEachInOrder(rows, async ({ id }) => {
    try {
      const told = await remindOne(id, hrChecklistToday(now));
      if (told !== null) {
        result.reminded += 1;
        tellHrHelpUpdate(told);
      }
      if (await tellWhoRaisedUnread(id)) result.unread += 1;
      await markUnreachable(id, hrChecklistToday(now));
    } catch (error) {
      result.failed += 1;
      console.error(`${LOG} a report could not be tended: ${codeOf(error)}`);
    }
  });
  return result;
}

async function eraseOne(id: string, today: Date, now: Date): Promise<boolean> {
  return hrOrgTransaction(async (tx) => {
    await shareCommitteeTx(tx);
    await tx.$queryRaw`SELECT id FROM \`HrPrivateCase\` WHERE id = ${id} FOR UPDATE`;
    // Asked again under the lock: somebody may have reopened it, or be able to open it again.
    const open = await tx.hrPrivateCase.count({ where: { id, status: { not: "CLOSED" }, erasedAt: null } });
    if (open > 0 && (await someoneCanOpen(tx, await lockReport(tx, id)))) {
      await writeReport(tx, id, { keepUntil: null });
      return false;
    }
    const { count } = await tx.hrPrivateCase.updateMany({
      where: { id, keepUntil: { lt: today }, erasedAt: null },
      data: { erasedAt: now, raisedByEnc: null, raisedByIdx: null, bodyEnc: null, raiserNewsAt: null, raiserSeenAt: null, readerNewsAt: null }
    });
    if (count === 0) return false;
    await tx.hrPrivateCaseEvent.deleteMany({ where: { caseId: id } });
    await tx.hrPrivateCaseReader.deleteMany({ where: { caseId: id } });
    await tx.hrPrivateCaseAccess.deleteMany({ where: { caseId: id } });
    // Unreadable with this commit: the key goes. The bytes follow.
    await tx.hrPrivateCaseFile.updateMany({ where: { caseId: id, shreddedAt: null }, data: { metaEnc: null, dataKeyEnc: null, shreddedAt: now } });
    return true;
  });
}

/** After the last day a report is kept, closed or with nobody left who can open it: people, text and files go, an empty row with its dates stays (D21). */
export async function erasePrivateReports(now: Date = new Date()): Promise<{ erased: number; failed: number }> {
  const today = new Date(`${hrChecklistToday(now)}T00:00:00.000Z`);
  const rows = await prisma.hrPrivateCase.findMany({ where: { keepUntil: { lt: today }, erasedAt: null }, select: { id: true } });
  const result = { erased: 0, failed: 0 };
  await forEachInOrder(rows, async ({ id }) => {
    try {
      if (await eraseOne(id, today, now)) result.erased += 1;
    } catch (error) {
      result.failed += 1;
      console.error(`${LOG} a report could not be erased: ${codeOf(error)}`);
    }
  });
  return result;
}

export const sweepShreddedPrivateFiles = () =>
  removeShreddedHrSupportFiles(
    (afterId, take) => prisma.hrPrivateCaseFile.findMany({ where: { id: { gt: afterId }, shreddedAt: { not: null }, storageKey: { not: null } }, orderBy: { id: "asc" }, take, select: { id: true, storageKey: true } }),
    (id) => prisma.hrPrivateCaseFile.updateMany({ where: { id, shreddedAt: { not: null } }, data: { storageKey: null } })
  );
