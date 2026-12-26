/**
 * WHAT: who may set `User.accountType` (Employee, External, System), to what, and what a change touches.
 *
 * RULES:
 *  - super admins only: the tag decides who is in payroll, attendance, leave, HR and every report;
 *  - EMPLOYEE <-> EXTERNAL only. SYSTEM is set by the app (seed, intake, integrations, AI identities) and is neither chosen nor
 *    changed by hand: a service account made an employee would be back in the payroll export;
 *  - re-sending the stored value is no change (the edit dialog and an exported CSV echo it).
 *
 *  - EXTERNAL -> EMPLOYEE needs the day they are employed from (`joinDate`) in the same save: without one, leave would be credited from
 *    the day the account was made and payroll would count the whole open month.
 *
 * A change deletes and closes nothing. Open rows stay where they are, and the person drops out of (or comes into) every list that
 * asks EMPLOYEE_WHERE (people-visibility.service.ts). A locked payroll month keeps its saved figures, and a month that was locked before
 * keeps the people of its last version when it is counted again (payroll-export.service.ts).
 */
import type { AccountType, AccountTypeImpact } from "@timesheet/shared";
import { prisma } from "../config/prisma.js";
import { serverTimezone } from "../config/env.js";
import { AppError } from "../middleware/error.js";
import { todayKeyFor } from "./attendance-day-status.js";
import { audit } from "./audit.service.js";
import { snapshotUserIds } from "./payroll-export.service.js";

export interface AccountTypeChange {
  from: AccountType;
  to: AccountType;
}

const systemByHand = () => new AppError(409, "System accounts are made by the app. This account type can't be chosen or changed.", { code: "ACCOUNT_TYPE_SYSTEM" });

export function assertMaySetAccountType(actor: { role: string }): void {
  if (actor.role !== "SUPER_ADMIN") throw new AppError(403, "Only a super admin can set the account type.", { code: "ACCOUNT_TYPE_FORBIDDEN" });
}

/** For a new account: undefined (the column's default, EMPLOYEE) or what a super admin chose. */
export function newAccountType(actor: { role: string }, wanted: AccountType | undefined): AccountType | undefined {
  if (wanted === undefined || wanted === "EMPLOYEE") return undefined;
  if (wanted === "SYSTEM") throw systemByHand();
  assertMaySetAccountType(actor);
  return wanted;
}

/** The change a PATCH asks for, or null when it asks for none. */
export function accountTypeChange(actor: { role: string }, row: { accountType: AccountType; isAgent: boolean }, wanted: AccountType | undefined): AccountTypeChange | null {
  if (wanted === undefined || wanted === row.accountType) return null;
  assertMaySetAccountType(actor);
  if (wanted === "SYSTEM" || row.accountType === "SYSTEM" || row.isAgent) throw systemByHand();
  return { from: row.accountType, to: wanted };
}

/** An External person who becomes an employee needs the day they are employed from, in the same save. */
export function assertEmployedFrom(change: AccountTypeChange | null, joinDate: Date | string | null | undefined): void {
  if (change?.to !== "EMPLOYEE" || joinDate) return;
  throw new AppError(422, "Enter the day this person is employed from. Leave, attendance and payroll count from that day.", { code: "EMPLOYED_FROM_REQUIRED" });
}

/** Its own audit row, so "who took this person out of payroll" is one search. Ids, the field and the two values only. */
export async function auditAccountTypeChange(actorId: string, userId: string, change: AccountTypeChange | null): Promise<void> {
  if (change) await audit(actorId, "user.account_type_changed", "User", userId, { userId, field: "accountType", from: change.from, to: change.to });
}

const PAY_KINDS = ["PAY_RECORD", "PAY_ROUND"] as const;
const monthOf = (d: Date) => d.toISOString().slice(0, 7);

/** The months a person has attendance, leave or hours in, up to `last` (YYYY-MM), and `last` itself. */
async function monthsWithRecords(userId: string, last: string): Promise<Set<string>> {
  const [punches, sheets, leaves] = await Promise.all([
    prisma.attendanceRecord.groupBy({ by: ["workDate"], where: { userId } }),
    prisma.timesheet.groupBy({ by: ["workDate"], where: { userId, deletedAt: null } }),
    prisma.leaveRequest.findMany({ where: { userId, status: { in: ["PENDING", "APPROVED"] } }, select: { startDate: true, endDate: true } })
  ]);
  const months = new Set([last, ...punches.map((r) => monthOf(r.workDate)), ...sheets.map((r) => monthOf(r.workDate))]);
  for (const { startDate, endDate } of leaves) for (let m = monthOf(startDate); m <= monthOf(endDate) && m <= last; m = nextMonth(m)) months.add(m);
  return new Set([...months].filter((m) => m <= last));
}
function nextMonth(month: string): string {
  const [y, m] = month.split("-").map(Number);
  return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, "0")}`;
}

/** The open payroll months that count this person now and will not once they are External (oldest first). */
async function payrollMonthsLosing(userId: string, current: string): Promise<string[]> {
  const months = [...(await monthsWithRecords(userId, current))].sort((a, b) => a.localeCompare(b));
  const locks = await prisma.payrollMonthLock.findMany({ where: { month: { in: months }, status: "LOCKED", version: { gt: 0 } }, select: { month: true } });
  const locked = new Set(locks.map((l) => l.month));
  const out: string[] = [];
  for (const month of months) if (!locked.has(month) && !(await snapshotUserIds(month)).has(userId)) out.push(month);
  return out;
}

/** What an account stops counting in when it becomes External. Counts and months only. */
export async function accountTypeImpact(userId: string, now: Date = new Date()): Promise<AccountTypeImpact> {
  const person = await prisma.user.findFirst({ where: { id: userId, deletedAt: null }, select: { id: true, timezone: true } });
  if (!person) throw new AppError(404, "User not found");
  const todayKey = todayKeyFor(now, person.timezone, serverTimezone);
  const today = new Date(`${todayKey}T00:00:00Z`);
  const waiting = { where: { userId: person.id, status: "PENDING" as const } };
  const [openLeave, rosterDays, openChecklists, openExits, corrections, workFromHome, compOff, overtime, payRequests, expenseClaims, equipment, payrollMonths] = await Promise.all([
    prisma.leaveRequest.count({ where: { userId: person.id, OR: [{ status: "PENDING" }, { status: "APPROVED", endDate: { gte: today } }] } }),
    prisma.attendanceRosterDay.count({ where: { userId: person.id, date: { gte: today } } }),
    prisma.hrChecklistRun.count({ where: { subjectUserId: person.id, status: "OPEN" } }),
    prisma.hrExit.count({ where: { userId: person.id, status: { in: ["SUBMITTED", "ACCEPTED"] } } }),
    prisma.attendanceRegularizationRequest.count(waiting),
    prisma.workFromHomeRequest.count(waiting),
    prisma.compOffRequest.count(waiting),
    prisma.overtimeClaim.count(waiting),
    prisma.hrChangeRequest.count({ where: { subjectUserId: person.id, status: "PENDING", kind: { in: [...PAY_KINDS] } } }),
    prisma.hrExpenseClaim.count({ where: { personId: person.id, status: { in: ["DRAFT", "PENDING", "REJECTED", "APPROVED"] } } }),
    prisma.hrAssetIssue.count({ where: { userId: person.id, openKey: { not: null } } }),
    payrollMonthsLosing(person.id, todayKey.slice(0, 7))
  ]);
  return { openLeave, rosterDays, openChecklists, openExits, corrections, workFromHome, compOff, overtime, payRequests, expenseClaims, equipment, payrollMonths };
}
