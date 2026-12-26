/**
 * What the hourly exit worker does for clearance and settlements (programme phase 8 D7, D9, D10): missing rows and dates, asking the areas,
 * and the alerts, once a day for each exit. Every claim is a conditional UPDATE, so two replicas send one mail. With offboarding switched
 * off nobody is asked or alerted, but nothing is forgotten either: the claims are made once it is on again.
 */
import type { Prisma } from "@prisma/client";
import { requireTenantContext } from "../../config/tenant-context.js";
import { prisma } from "../../config/prisma.js";
import { errorCodeOf } from "../../utils/error-code.js";
import { forEachInOrder } from "../../utils/in-order.js";
import { sameUserId } from "../hr-change/eligibility.js";
import { hrToday } from "../hr-positions/position-shared.js";
import { activeHrPeople } from "../hr-support/people.js";
import { loadHrDigestRecipients } from "../hr-recipients.js";
import { hrDaysAfter } from "../hr-working-days.js";
import { isHrmsModuleOn } from "../hrms-settings.service.js";
import { areasAsked, HR_EXIT_WORK_STATUSES, loadLeavers, namedPeopleOf, ownersOfAreas } from "./access.js";
import { repairExitClearance } from "./clearance.js";
import { clearanceNotice, sendHrWorkNotice, settlementNotice } from "./notices.js";
import { getHrExitSettings, readClearanceRules } from "./settings.js";
import { setMissingDueDates } from "./settlement.js";

const DAY_MS = 86_400_000;
const daysBetween = (from: Date, to: Date) => Math.round((to.getTime() - from.getTime()) / DAY_MS);
/** Exits whose alerts still run. Older ones are on the page; the worker does not remind for years. */
const ALERT_DAYS = 366;

/** Pure: from the warning day on, daily until three days after the due date, then weekly. */
export function hrSettlementAlertDue(s: { dueOn: Date; warnDays: number; remindedOn: Date | null }, today: Date): boolean {
  if (today < hrDaysAfter(s.dueOn, -s.warnDays)) return false;
  if (s.remindedOn === null) return true;
  const since = daysBetween(s.remindedOn, today);
  return daysBetween(s.dueOn, today) <= 3 ? since >= 1 : since >= 7;
}
/** Pure: an area is asked again on the last day, and weekly after it was last told. */
export function hrAreaReminderDue(a: { lastDay: Date; toldOn: Date | null }, today: Date): boolean {
  if (a.toldOn === null) return true;
  const since = daysBetween(a.toldOn, today);
  if (since < 1) return false;
  return since >= 7 || (a.toldOn < a.lastDay && today >= a.lastDay);
}

const EXIT = { id: true, userId: true, lastWorkingDate: true, clearanceRules: true, clearanceAskedOn: true, fnfDueOn: true, fnfRemindedOn: true } as const satisfies Prisma.HrExitSelect;
type Row = Prisma.HrExitGetPayload<{ select: typeof EXIT }>;

/** Who signs each area of these exits now. */
async function ownersFor(exits: readonly Row[]) {
  const leavers = await loadLeavers(prisma, exits.map((e) => e.userId));
  const active = await activeHrPeople(prisma, exits.flatMap((e) => namedPeopleOf(readClearanceRules(e.clearanceRules))));
  return (exit: Row) => {
    const leaver = leavers.get(exit.userId);
    return leaver ? ownersOfAreas(readClearanceRules(exit.clearanceRules), leaver, active) : new Map<string, string[]>();
  };
}

/** Asked once, `askDaysBefore` days before the last day; then reminded. Returns how many areas were told. */
export async function askClearanceAreas(): Promise<number> {
  const today = hrToday();
  const open = await prisma.hrExitClearance.findMany({ where: { state: "OPEN" }, select: { id: true, exitId: true, area: true, remindedOn: true } });
  const exits = await prisma.hrExit.findMany({ where: { id: { in: [...new Set(open.map((o) => o.exitId))] }, status: { in: [...HR_EXIT_WORK_STATUSES] }, erasedAt: null, lastWorkingDate: { gte: hrDaysAfter(today, -ALERT_DAYS) } }, select: EXIT });
  const ownersOf = await ownersFor(exits);
  let told = 0;
  await forEachInOrder(exits, async (exit) => {
    const rules = readClearanceRules(exit.clearanceRules);
    if (!exit.lastWorkingDate || rules === null || today < hrDaysAfter(exit.lastWorkingDate, -rules.askDaysBefore)) return;
    const lastDay = exit.lastWorkingDate;
    const owners = ownersOf(exit);
    const people = new Set<string>();
    for (const row of open.filter((o) => o.exitId === exit.id && (owners.get(o.area as never) ?? []).length > 0)) {
      if (!hrAreaReminderDue({ lastDay, toldOn: row.remindedOn }, today)) continue;
      const { count } = await prisma.hrExitClearance.updateMany({ where: { id: row.id, state: "OPEN", remindedOn: row.remindedOn }, data: { remindedOn: today } });
      if (count === 0) continue;
      told += 1;
      for (const id of owners.get(row.area as never) ?? []) people.add(id);
    }
    const first = exit.clearanceAskedOn === null;
    if (first && people.size > 0) await prisma.hrExit.updateMany({ where: { id: exit.id, clearanceAskedOn: null }, data: { clearanceAskedOn: today } });
    await sendHrWorkNotice(people, clearanceNotice(exit.id, first ? "ASKED" : "REMINDED"));
  });
  return told;
}

/** To HR and the people named for Finance, never to the leaver. */
export async function alertSettlements(): Promise<number> {
  const today = hrToday();
  const { settlementWarnDays } = await getHrExitSettings();
  const due = await prisma.hrExit.findMany({
    where: { status: { in: [...HR_EXIT_WORK_STATUSES] }, erasedAt: null, fnfPaidOn: null, fnfDueOn: { gte: hrDaysAfter(today, -ALERT_DAYS), lte: hrDaysAfter(today, settlementWarnDays) } },
    select: EXIT,
    orderBy: { fnfDueOn: "asc" }
  });
  const exits = due.filter((e) => hrSettlementAlertDue({ dueOn: e.fnfDueOn!, warnDays: settlementWarnDays, remindedOn: e.fnfRemindedOn }, today));
  if (exits.length === 0) return 0;
  const ownersOf = await ownersFor(exits);
  const hr = (await loadHrDigestRecipients()).map((r) => r.id);
  let sent = 0;
  await forEachInOrder(exits, async (exit) => {
    const { count } = await prisma.hrExit.updateMany({ where: { id: exit.id, fnfPaidOn: null, fnfRemindedOn: exit.fnfRemindedOn }, data: { fnfRemindedOn: today } });
    if (count === 0) return;
    sent += 1;
    const asked = exit.lastWorkingDate !== null && areasAsked({ ...exit, lastWorkingDate: exit.lastWorkingDate }, readClearanceRules(exit.clearanceRules));
    const people = [...hr, ...((asked && ownersOf(exit).get("FINANCE" as never)) || [])].filter((id) => !sameUserId(id, exit.userId));
    await sendHrWorkNotice(people, settlementNotice(exit.id, exit.fnfDueOn! < today));
  });
  return sent;
}

async function part(what: string, work: () => Promise<number>): Promise<void> {
  const org = requireTenantContext().orgSlug;
  try {
    const done = await work();
    if (done > 0) console.info(`[hr-exit-work] ${org}: ${what}: ${done}`);
  } catch (error) {
    console.error(`[hr-exit-work] ${org}: ${what} failed: ${errorCodeOf(error)}`);
  }
}

/** Hourly, for one workspace. Never throws. */
export async function runHrExitWorkHourly(): Promise<void> {
  await part("due dates set", setMissingDueDates);
  await part("clearances started", repairExitClearance);
  if (!(await isHrmsModuleOn("offboarding").catch(() => false))) return;
  await part("areas told", askClearanceAreas);
  await part("settlement alerts", alertSettlements);
}
