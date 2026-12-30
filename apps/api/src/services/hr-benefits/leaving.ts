/**
 * Cover of people who left. It ends with the last working day on the account, and moves with it. WITHOUT a last working day it never ends by
 * itself, whatever the state of the account: HR sees the person on a list and decides.
 *
 * A day that is long past was entered late, or came while the module was off. Cover counts to that day as always, but it is HR who writes
 * the end down, after a look at the list. A choice that waits stays until then too: the day may be a slip.
 */
import type { HrBenefitEnrolment } from "@prisma/client";
import { HR_BENEFIT_ATTENTION_MAX, hrBenefitLeaverSchema, hrVersionSchema, type HrBenefitAttention, type HrBenefitAttentionReason } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { runInBackground } from "../../utils/run-in-background.js";
import { hrOrgTransaction } from "../hr-organisation/org-shared.js";
import { addDays, assertBenefitDesk, assertNotOwnBenefit, auditBenefit, benefitChanged, benefitNotFound, benefitState, benefitToday, dateOf, dayOf, dayOrNull, lockBenefitPerson, lockChoice, type HrBenefitActor, type Tx } from "./core.js";
import { tellBenefitPerson } from "./notice.js";
import { coverEnd, runningCover } from "./rules.js";
import { choiceRow, rowFacts } from "./views.js";

const LATE_DAYS = 7;

/* ---------- What to write ---------- */

type Account = { status: string; deletedAt: Date | null; lastWorkingDate: Date | null };
type Cover = Pick<HrBenefitEnrolment, "id" | "userId" | "status" | "choice" | "endsOn" | "leftOn" | "leftFinal">;
const ACCOUNT = { id: true, status: true, deletedAt: true, lastWorkingDate: true } as const;
const COVER = { id: true, userId: true, status: true, choice: true, endsOn: true, leftOn: true, leftFinal: true } as const;

const isClosed = (a: Account): boolean => a.status === "INACTIVE" || a.deletedAt !== null;
/** Entered late: HR writes it down (confirmLeaver). */
const isLate = (last: string, today: string): boolean => last < addDays(today, -LATE_DAYS);

interface Step {
  end: string[];
  extend: string[];
  keep: string[];
  withdraw: string[];
}
/** Pure: what the account says now against what is written on the choices. */
export function leavingStep(account: Account, rows: readonly Cover[], today: string, confirmed = false): Step {
  const last = dayOrNull(account.lastWorkingDate);
  const written = rows.filter((r) => r.status === "APPROVED" && r.choice === "ENROL" && !r.leftFinal);
  const ids = (some: readonly Cover[]) => some.map((r) => r.id);
  const step: Step = { end: [], extend: [], keep: [], withdraw: [] };
  if (last === null) return isClosed(account) ? step : { ...step, keep: ids(written.filter((r) => r.leftOn !== null)) };
  if (last >= today) return { ...step, extend: ids(written.filter((r) => r.leftOn !== null)) };
  const ends = written.filter((r) => (r.endsOn === null || dayOf(r.endsOn) > last) && dayOrNull(r.leftOn) !== last);
  const sure = confirmed || !isLate(last, today);
  return { ...step, end: ids(ends.filter((r) => r.leftOn !== null || sure)), withdraw: ids(rows.filter((r) => sure && r.status === "SUBMITTED")) };
}

async function writeStep(tx: Tx, actor: HrBenefitActor | null, userId: string, last: string | null, step: Step): Promise<boolean> {
  if (Object.values(step).every((ids: string[]) => ids.length === 0)) return false;
  const version = { increment: 1 };
  const set = (ids: string[], data: object) => tx.hrBenefitEnrolment.updateMany({ where: { id: { in: ids } }, data: { ...data, version } });
  await tx.hrBenefitCovered.deleteMany({ where: { enrolmentId: { in: step.withdraw } } });
  await tx.hrBenefitNominee.deleteMany({ where: { enrolmentId: { in: step.withdraw } } });
  await set(step.withdraw, { status: "WITHDRAWN", openKey: null });
  if (last !== null) await set(step.end, { leftOn: dateOf(last) });
  await set(step.extend, { leftOn: null });
  await set(step.keep, { leftFinal: true });
  if (step.end.length + step.withdraw.length > 0) {
    await tx.hrBenefitEvent.updateMany({ where: { userId }, data: { openKey: null } });
    await auditBenefit(tx, actor, "cover_ended_leaving", "User", userId, { subjectUserId: userId, endsOn: last, ended: step.end.length, withdrawn: step.withdraw.length });
  }
  if (step.extend.length > 0) await auditBenefit(tx, actor, "cover_extended", "User", userId, { subjectUserId: userId, lastWorkingDay: last, covers: step.extend.length });
  if (step.keep.length > 0) await auditBenefit(tx, actor, "cover_end_kept", "User", userId, { subjectUserId: userId, covers: step.keep.length });
  return true;
}
/** After the commit: they may still work here, and the day may be a slip. */
const tellWithdrawn = (userId: string, step: Step): void => {
  if (step.withdraw.length > 0) runInBackground(tellBenefitPerson(userId, "Benefits choice taken back", "A benefits choice of yours that was waiting for approval was taken back, because your last working day is over. If that day is wrong, tell HR."), "hr-benefits");
};
const rowsOf = (db: Tx, userId: string) => db.hrBenefitEnrolment.findMany({ where: { userId, status: { in: ["SUBMITTED", "APPROVED"] } }, select: COVER });

/** By the worker, while the module is on. The number of people something was written for. */
export async function endCoverOfLeavers(now: Date = new Date()): Promise<number> {
  const today = benefitToday(now);
  const rows = await prisma.hrBenefitEnrolment.findMany({ where: { OR: [{ status: "SUBMITTED" }, { status: "APPROVED", choice: "ENROL", leftFinal: false }] }, select: COVER });
  const accounts = await prisma.user.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.userId))] } }, select: ACCOUNT });
  const byUser = new Map<string, Cover[]>();
  for (const r of rows) byUser.set(r.userId, [...(byUser.get(r.userId) ?? []), r]);
  const asks = (a: Account & { id: string }) => Object.values(leavingStep(a, byUser.get(a.id) ?? [], today)).some((ids: string[]) => ids.length > 0);
  let done = 0;
  for (const { id } of accounts.filter(asks)) {
    const step = await hrOrgTransaction(async (tx) => {
      await lockBenefitPerson(tx, id);
      // Read again under the lock: somebody may have come back.
      const account = await tx.user.findUnique({ where: { id }, select: ACCOUNT });
      if (account === null) return null;
      const now = leavingStep(account, await rowsOf(tx, id), today);
      return (await writeStep(tx, null, id, dayOrNull(account.lastWorkingDate), now)) ? now : null;
    });
    if (step === null) continue;
    tellWithdrawn(id, step);
    done += 1;
  }
  return done;
}

/* ---------- The list ---------- */

type AttentionCover = Omit<HrBenefitEnrolment, "memberNumberEnc">;
interface Attention {
  person: { id: string; name: string };
  reason: HrBenefitAttentionReason;
  lastWorkingDate: Date | null;
  covers: AttentionCover[];
}
/** Everybody whose running cover HR has to look at, and for a last working day long past also a choice that waits. By name. */
export async function attentionOf(today: string): Promise<Attention[]> {
  const pending = await prisma.hrBenefitFamilyMember.findMany({ where: { removedAt: null, pendingEnc: { not: null } }, select: { id: true } });
  const waiting = new Set((await prisma.hrBenefitCovered.findMany({ where: { memberId: { in: pending.map((m) => m.id) } }, select: { enrolmentId: true } })).map((c) => c.enrolmentId));
  const covers = await prisma.hrBenefitEnrolment.findMany({ where: { OR: [runningCover(today), { status: "SUBMITTED" }] }, orderBy: [{ slot: "asc" }, { startsOn: "asc" }, { id: "asc" }] });
  const people = await prisma.user.findMany({
    where: {
      id: { in: [...new Set(covers.map((c) => c.userId))] },
      OR: [{ id: { in: covers.filter((c) => waiting.has(c.id)).map((c) => c.userId) } }, { lastWorkingDate: null, OR: [{ status: "INACTIVE" }, { deletedAt: { not: null } }] }, { lastWorkingDate: { lt: dateOf(addDays(today, -LATE_DAYS)) } }]
    },
    orderBy: [{ name: "asc" }, { id: "asc" }],
    select: { ...ACCOUNT, name: true }
  });
  return people.flatMap(({ id, name, ...account }): Attention[] => {
    const mine = covers.filter((c) => c.userId === id);
    const running = mine.filter((c) => c.status === "APPROVED");
    const changed = running.filter((c) => waiting.has(c.id));
    const row = (reason: HrBenefitAttentionReason, some: AttentionCover[]): Attention[] => (some.length === 0 ? [] : [{ person: { id, name }, reason, lastWorkingDate: account.lastWorkingDate, covers: some }]);
    if (account.lastWorkingDate === null) return [...(isClosed(account) ? row("NO_LAST_DAY", running) : []), ...row("FAMILY_CHANGE", changed)];
    if (isLate(dayOf(account.lastWorkingDate), today)) return row("LEFT_EARLIER", mine);
    return row("FAMILY_CHANGE", changed);
  });
}
export async function getBenefitAttention(actor: HrBenefitActor): Promise<HrBenefitAttention> {
  assertBenefitDesk(actor);
  const all = await attentionOf(benefitToday());
  const shown = all.slice(0, HR_BENEFIT_ATTENTION_MAX);
  const facts = await rowFacts(shown.flatMap((r) => r.covers));
  return { rows: shown.map((r) => ({ person: r.person, reason: r.reason, lastWorkingDay: dayOrNull(r.lastWorkingDate), covers: r.covers.map((c) => choiceRow(c, facts, r.lastWorkingDate)) })), total: all.length };
}

/* ---------- The desk ---------- */

/** HR has looked at a last working day that was entered late: the covers end with it. */
export async function confirmLeaver(actor: HrBenefitActor, userId: string, body: unknown): Promise<HrBenefitAttention> {
  assertBenefitDesk(actor);
  const { lastWorkingDay } = hrBenefitLeaverSchema.parse(body);
  const step = await hrOrgTransaction(async (tx) => {
    if (!(await lockBenefitPerson(tx, userId))) throw benefitNotFound();
    assertNotOwnBenefit(actor, userId);
    const account = await tx.user.findUniqueOrThrow({ where: { id: userId }, select: ACCOUNT });
    const today = benefitToday();
    if (dayOrNull(account.lastWorkingDate) !== lastWorkingDay) throw benefitChanged();
    if (lastWorkingDay >= today) throw benefitState("The last working day is not over yet. Cover ends with it by itself.");
    const now = leavingStep(account, await rowsOf(tx, userId), today, true);
    await writeStep(tx, actor, userId, lastWorkingDay, now);
    return now;
  });
  tellWithdrawn(userId, step);
  return getBenefitAttention(actor);
}

/** Undone while nobody has a last working day that is over: with one, that day decides, and it is corrected on the account. */
export const canUndoEnd = (row: Pick<HrBenefitEnrolment, "status" | "leftOn">, lastWorkingDate: Date | null, today: string): boolean => row.status === "APPROVED" && row.leftOn !== null && (lastWorkingDate === null || dayOf(lastWorkingDate) >= today);
export async function undoLeavingEnd(actor: HrBenefitActor, id: string, body: unknown): Promise<void> {
  assertBenefitDesk(actor);
  const { version } = hrVersionSchema.parse(body);
  await hrOrgTransaction(async (tx) => {
    const row = await lockChoice(tx, id, version);
    assertNotOwnBenefit(actor, row.userId);
    if (row.leftOn === null) throw benefitState("This cover did not end because somebody left.");
    const { lastWorkingDate } = await tx.user.findUniqueOrThrow({ where: { id: row.userId }, select: { lastWorkingDate: true } });
    if (!canUndoEnd(row, lastWorkingDate, benefitToday())) throw benefitState("The last working day of this person is over. Correct it on their account first.");
    const until = coverEnd({ ...row, leftOn: null, leftFinal: false }, lastWorkingDate);
    const next = await tx.hrBenefitEnrolment.count({ where: { userId: row.userId, slot: row.slot, status: "APPROVED", choice: "ENROL", id: { not: id }, startsOn: { gt: row.leftOn, ...(until === null ? {} : { lte: dateOf(until) }) } } });
    if (next > 0) throw benefitState("This person has another cover of this kind since then.");
    await tx.hrBenefitEnrolment.update({ where: { id }, data: { leftOn: null, leftFinal: false, version: row.version + 1 }, select: { id: true } });
    await auditBenefit(tx, actor, "cover_end_undone", "HrBenefitEnrolment", id, { subjectUserId: row.userId, endedOn: dayOf(row.leftOn), endsOn: until });
  });
}
