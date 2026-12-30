/**
 * The attendance a final settlement paid against the locked month. A settlement is due before most months are locked, so the lock, or a
 * change after it, can say something else about a day that is paid. Nothing is corrected here: a difference is shown with its days, and
 * people decide.
 */
import type { HrSalaryAttendanceGap, HrSalaryDayPart } from "@timesheet/shared";
import type { MonthInput } from "../salary-tax/engine/index.js";
import type { PayrollRegister, PayrollReport } from "../payroll-export.service.js";
import { payrollMonthLabel } from "../payroll-month-guard.service.js";
import { attendanceDays } from "./attendance-days.js";
import { dayInWords, type Tx } from "./core.js";
import { openStored } from "./result.js";

type Part = HrSalaryDayPart;
const HALVES: Record<Part, number> = { NONE: 0, HALF: 1, FULL: 2 };
type Days = Pick<MonthInput, "joinedOn" | "lastWorkingDay" | "unpaid">;
/** How much of a day is paid. */
function paidPart(d: Days, day: string): Part {
  if (day < d.joinedOn || (d.lastWorkingDay !== null && day > d.lastWorkingDay)) return "NONE";
  const unpaid = d.unpaid.find((u) => u.day === day);
  if (unpaid === undefined) return "FULL";
  return unpaid.part === "FULL" ? "NONE" : "HALF";
}
const inWords = (days: ReadonlyArray<{ day: string; settled: Part; locked: Part }>) => days.map((d) => `${dayInWords(d.day)}${d.settled === "HALF" || d.locked === "HALF" ? " (half a day)" : ""}`).join(", ");
const WHAT_TO_DO = "Nothing is paid or taken back by itself. Ask a payroll professional what is right: what is still due can be a payment made once, and what was too much a recovery.";

async function lockedMonth(db: Tx, snapshotId: string) {
  const snap = await db.payrollMonthSnapshot.findUnique({ where: { id: snapshotId }, select: { month: true, report: true } });
  return snap && { month: snap.month, ...(JSON.parse(snap.report) as { report: PayrollReport; register: PayrollRegister }) };
}
type Locked = NonNullable<Awaited<ReturnType<typeof lockedMonth>>>;
/** `joinedNow`: of the account, for a month the person is not in. */
function gapOf({ month, report, register }: Locked, userId: string, settled: Days, joinedNow: string | null): HrSalaryAttendanceGap | null {
  const label = payrollMonthLabel(month);
  const row = report.rows.find((r) => r.userId === userId);
  const joinedOn = row ? row.joinDate : joinedNow;
  // Taken on again: the month was locked for the new employment, and says nothing about the one that was settled.
  if (joinedOn !== null && settled.lastWorkingDay !== null && joinedOn > settled.lastWorkingDay) return null;
  if (!row) return { text: `This person is not part of the locked attendance month ${label}, and their final settlement has paid days of it. ${WHAT_TO_DO}`, days: [] };
  const unpaidTypes = new Set(report.leaveTypes.filter((t) => !t.isPaid).map((t) => t.code));
  const verdict = attendanceDays(row, register.rows.find((r) => r.userId === userId)?.codes ?? [], register.days, { unpaidTypes, absentIsUnpaid: report.rules.absentIsUnpaid });
  if (!verdict.ok) return { text: `The locked attendance month ${label} can't be compared with the days their final settlement has paid. ${verdict.reason ?? "It says that they were not employed in this month."}`, days: [] };
  const days = register.days.map((day) => ({ day, settled: paidPart(settled, day), locked: paidPart(verdict.days, day) })).filter((d) => d.settled !== d.locked);
  if (days.length === 0) return null;
  const [over, under] = [days.filter((d) => HALVES[d.settled] > HALVES[d.locked]), days.filter((d) => HALVES[d.settled] < HALVES[d.locked])];
  const said = [...(over.length > 0 ? [`Paid by the settlement, and unpaid in the locked month: ${inWords(over)}.`] : []), ...(under.length > 0 ? [`Not paid by the settlement, and paid in the locked month: ${inWords(under)}.`] : [])];
  return { text: `The final settlement used other attendance than the locked month ${label}. ${said.join(" ")} ${WHAT_TO_DO}`, days };
}

/** By settlement: what differs between it and a locked month. Not there: nothing differs, or its amounts are destroyed. `snapshotId`: that version of the month; of an approved run, the one it used. */
export async function attendanceGaps(db: Tx, settled: ReadonlyArray<{ id: string; userId: string }>, snapshotId: string | null): Promise<Map<string, HrSalaryAttendanceGap>> {
  const out = new Map<string, HrSalaryAttendanceGap>();
  if (settled.length === 0 || snapshotId === null) return out;
  const runs = await db.hrSalaryRun.findMany({ where: { id: { in: settled.map((s) => s.id) } }, select: { id: true, calcId: true, snapshotId: true } });
  const other = runs.filter((r) => r.snapshotId !== snapshotId && r.calcId !== null);
  const locked = other.length === 0 ? null : await lockedMonth(db, snapshotId);
  if (locked === null) return out;
  const results = await db.hrSalaryResult.findMany({ where: { calcId: { in: other.map((r) => r.calcId!) }, state: "OK", erasedAt: null }, omit: { inputEnc: false, resultEnc: false } });
  const joined = new Map((await db.user.findMany({ where: { id: { in: results.map((r) => r.userId) } }, select: { id: true, joinDate: true } })).map((u) => [u.id, u.joinDate?.toISOString().slice(0, 10) ?? null]));
  for (const { id, calcId } of other) {
    const row = results.find((r) => r.calcId === calcId);
    const input = row && openStored(row)?.input;
    const gap = input ? gapOf(locked, row.userId, input, joined.get(row.userId) ?? null) : null;
    if (gap !== null) out.set(id, gap);
  }
  return out;
}
/** Against the month as it is locked now. null: the same, or it isn't locked. */
export async function attendanceOfSettlement(db: Tx, settlement: { id: string; userId: string; month: string }): Promise<HrSalaryAttendanceGap | null> {
  const lock = await db.payrollMonthLock.findUnique({ where: { month: settlement.month }, select: { status: true, snapshotId: true } });
  return (lock?.status === "LOCKED" ? (await attendanceGaps(db, [settlement], lock.snapshotId)).get(settlement.id) : null) ?? null;
}
