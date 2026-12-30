/**
 * What a final settlement has paid, and who still waits for one. Nobody gets the same days, or the same service, a second time, and nobody's
 * settlement becomes impossible without a word. Every way to pay somebody who leaves asks here.
 */
import { payrollMonthLabel } from "../payroll-month-guard.service.js";
import { dayInWords, type Tx } from "./core.js";

const APPROVED = { in: ["APPROVED", "PAID"] };
const dayOf = (d: Date) => d.toISOString().slice(0, 10);

/** Whose approved final settlement holds this month. */
export async function settledIn(db: Tx, month: string): Promise<Array<{ id: string; userId: string; lastDay: string }>> {
  const runs = await db.hrSalaryRun.findMany({ where: { kind: "SETTLEMENT", month, state: APPROVED }, select: { id: true } });
  return runs.length === 0 ? [] : db.hrSalarySettlement.findMany({ where: { id: { in: runs.map((r) => r.id) } }, select: { id: true, userId: true, lastDay: true }, orderBy: { id: "asc" } });
}

/** Of the month of leaving or a later one: such a run has paid the person, or something of theirs, already. */
export async function paidByMonth(db: Tx, userId: string, month: string): Promise<string | null> {
  const results = await db.hrSalaryResult.findMany({ where: { userId, state: "OK" }, select: { calcId: true } });
  const run = results.length === 0 ? null : await db.hrSalaryRun.findFirst({ where: { kind: "MONTH", month: { gte: month }, calcId: { in: results.map((r) => r.calcId) }, state: APPROVED }, orderBy: { month: "asc" }, select: { month: true } });
  return run && `The approved salary run of ${payrollMonthLabel(run.month)} has paid this person already, so there is no settlement for the same days. What is still open is a correction, a payment made once or a recovery of a later month.`;
}

/** The approved settlements of one person, from the first. */
export async function approvedSettlementsOf(db: Tx, userId: string): Promise<Array<{ id: string; exitId: string; lastDay: string }>> {
  const rows = await db.hrSalarySettlement.findMany({ where: { userId }, select: { id: true, exitId: true, lastDay: true }, orderBy: [{ lastDay: "asc" }, { id: "asc" }] });
  const approved = new Set((await db.hrSalaryRun.findMany({ where: { id: { in: rows.map((r) => r.id) }, state: APPROVED }, select: { id: true } })).map((r) => r.id));
  return rows.filter((r) => approved.has(r.id));
}
/** The last day the approved settlements before `day` have paid, by person. */
export async function settledUntil(db: Tx, day: string): Promise<Map<string, string>> {
  const rows = await db.hrSalarySettlement.findMany({ where: { lastDay: { lt: day } }, select: { id: true, userId: true, lastDay: true }, orderBy: { lastDay: "asc" } });
  const approved = new Set((await db.hrSalaryRun.findMany({ where: { kind: "SETTLEMENT", state: APPROVED }, select: { id: true } })).map((r) => r.id));
  return new Map(rows.filter((r) => approved.has(r.id)).map((r) => [r.userId, r.lastDay]));
}
const OTHERWISE = "If they were taken on again, enter the day they came back as their joining day. If not, a payroll professional has to work out by hand what is still open.";
/**
 * Why a settlement from `joinedOn` to `lastDay` would pay time that a settlement has paid before, in this program or by hand. A settlement
 * pays all service since the joining day, so every earlier one has to end before it. null: it pays nothing twice.
 */
export async function settledBefore(db: Tx, { userId, exitId, lastDay }: { userId: string; exitId: string; lastDay: string }, joinedOn: string | null): Promise<string | null> {
  const here = await approvedSettlementsOf(db, userId);
  const known = new Set(here.map((s) => s.exitId));
  const byHand = await db.hrExit.findMany({ where: { userId, id: { not: exitId }, fnfPaidOn: { not: null }, lastWorkingDate: { not: null } }, select: { id: true, lastWorkingDate: true } });
  const ends = [...here.map((s) => ({ day: s.lastDay, how: "is approved" })), ...byHand.filter((e) => !known.has(e.id)).map((e) => ({ day: dayOf(e.lastWorkingDate!), how: "was paid by hand" }))].sort((a, b) => a.day.localeCompare(b.day));
  const last = ends.at(-1);
  if (last === undefined) return null;
  const until = `Their final settlement up to ${dayInWords(last.day)} ${last.how}`;
  if (joinedOn === null) return `${until}, and there is no joining day, so nobody can say what it has paid. Enter the day they came back as their joining day.`;
  if (joinedOn <= last.day) return `${until}, and their joining day, ${dayInWords(joinedOn)}, is not after it. The same time would be paid twice. ${OTHERWISE}`;
  if (last.day.slice(0, 7) >= lastDay.slice(0, 7)) return `${until}, in the same month as this last working day. Two employments in one month are not supported: a payroll professional has to work this one out by hand.`;
  return null;
}
export interface PaidByHand {
  userId: string;
  lastDay: string;
  paidOn: string;
}
/** An accepted exit. `paidOn`: the day somebody has recorded on its page. `settled`: by an approved settlement of this program. */
export interface ExitFacts {
  id: string;
  userId: string;
  lastDay: string;
  paidOn: string | null;
  settled: boolean;
}
/** With a last working day from `from` to `until`, the first first. */
export async function acceptedExits(db: Tx, from: string, until: string, userIds?: readonly string[]): Promise<ExitFacts[]> {
  const exits = await db.hrExit.findMany({ where: { status: { in: ["ACCEPTED", "COMPLETED"] }, erasedAt: null, lastWorkingDate: { gte: new Date(from), lte: new Date(until) }, ...(userIds === undefined ? {} : { userId: { in: [...userIds] } }) }, orderBy: [{ lastWorkingDate: "asc" }, { id: "asc" }], select: { id: true, userId: true, lastWorkingDate: true, fnfPaidOn: true } });
  if (exits.length === 0) return [];
  const here = await db.hrSalarySettlement.findMany({ where: { exitId: { in: exits.map((e) => e.id) } }, select: { id: true, exitId: true } });
  const approved = new Set((await db.hrSalaryRun.findMany({ where: { id: { in: here.map((s) => s.id) }, state: APPROVED }, select: { id: true } })).map((r) => r.id));
  const settled = new Set(here.filter((s) => approved.has(s.id)).map((s) => s.exitId));
  return exits.map((e) => ({ id: e.id, userId: e.userId, lastDay: dayOf(e.lastWorkingDate!), paidOn: e.fnfPaidOn && dayOf(e.fnfPaidOn), settled: settled.has(e.id) }));
}
export const isPaidByHand = (e: ExitFacts): e is ExitFacts & { paidOn: string } => !e.settled && e.paidOn !== null;
/** Exits with a last working day from `from` to `until` whose settlement somebody has recorded as paid on the page of the exit. Not those this program settled: it writes that day itself. */
export const paidByHand = async (db: Tx, from: string, until: string, userIds?: readonly string[]): Promise<PaidByHand[]> => (await acceptedExits(db, from, until, userIds)).filter(isPaidByHand);
/** Another settlement of this person that is neither approved nor thrown away. Two at once would each be worked out as if there were no other. */
export async function unfinishedSettlement(db: Tx, userId: string): Promise<{ exitId: string; lastDay: string } | null> {
  const rows = await db.hrSalarySettlement.findMany({ where: { userId, liveKey: { not: null } }, select: { id: true, exitId: true, lastDay: true } });
  const open = rows.length === 0 ? null : await db.hrSalaryRun.findFirst({ where: { id: { in: rows.map((r) => r.id) }, state: { notIn: ["APPROVED", "PAID", "DISCARDED"] } }, select: { id: true } });
  return rows.find((r) => r.id === open?.id) ?? null;
}

/**
 * Accepted exits with a last working day up to `until` that no settlement in this program has begun for and that nobody has paid by hand.
 * One that was thrown away doesn't count.
 */
export async function waitingExits(db: Tx, until: Date, { take, userIds }: { take?: number; userIds?: readonly string[] } = {}): Promise<Array<{ id: string; userId: string; lastDay: string }>> {
  const all = await db.hrSalarySettlement.findMany({ select: { id: true, exitId: true } });
  const gone = new Set((await db.hrSalaryRun.findMany({ where: { kind: "SETTLEMENT", state: "DISCARDED" }, select: { id: true } })).map((r) => r.id));
  const begun = all.filter((s) => !gone.has(s.id)).map((s) => s.exitId);
  const exits = await db.hrExit.findMany({ where: { id: { notIn: begun }, status: { in: ["ACCEPTED", "COMPLETED"] }, erasedAt: null, fnfPaidOn: null, lastWorkingDate: { lte: until }, ...(userIds === undefined ? {} : { userId: { in: [...userIds] } }) }, orderBy: [{ lastWorkingDate: "asc" }, { id: "asc" }], ...(take === undefined ? {} : { take }), select: { id: true, userId: true, lastWorkingDate: true } });
  return exits.map((e) => ({ id: e.id, userId: e.userId, lastDay: dayOf(e.lastWorkingDate!) }));
}
/**
 * Whose settlement becomes impossible when this month is approved and pays them: by person, the exit. Somebody a run has paid
 * since they left is not among them, because that has happened already.
 */
export async function lastChanceToSettle(db: Tx, month: string, userIds: readonly string[]): Promise<Map<string, { exitId: string; lastDay: string }>> {
  const [year, number] = month.split("-").map(Number);
  const out = new Map<string, { exitId: string; lastDay: string }>();
  for (const exit of await waitingExits(db, new Date(Date.UTC(year, number, 0)), { userIds })) if ((await paidByMonth(db, exit.userId, exit.lastDay.slice(0, 7))) === null) out.set(exit.userId, { exitId: exit.id, lastDay: exit.lastDay });
  return out;
}
