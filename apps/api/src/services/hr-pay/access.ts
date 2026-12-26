/**
 * Who sees pay (programme phase 8 D17). Permission keys and relations, never a role name:
 *
 *   hr:pay                          every record, prepares changes
 *   named in the settings, hr:view  the same; never approves
 *   the direct manager              reads their team's records, only with `managersSeePay`
 *   the person                      GET /pay/me only, from the first day of a record
 *
 * Everybody else gets the 404 of an unknown person. Nobody opens their own record here, whatever keys they hold.
 */
import type { Prisma } from "@prisma/client";
import { canChangeHrSettings, permissions, type HrPayAccess, type HrPaySettingsInput } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import type { HrHiringActor } from "../hr-approval-requests/approval-requests.service.js";
import { may } from "../hr-approval-requests/views.js";
import { sameUserId } from "../hr-change/eligibility.js";
import { hrToday } from "../hr-positions/position-shared.js";
import { SYSTEM_ACCOUNT_DOMAIN } from "../workspace-metrics.js";
import { isHrmsModuleOn } from "../hrms-settings.service.js";
import { hasModule } from "../module-access.service.js";
import { payNotFound, paySelf } from "./errors.js";
import { getHrPaySettings } from "./settings.js";
import { ACTIVE_EMPLOYEE_WHERE } from "../people-visibility.service.js";

type Tx = Prisma.TransactionClient;
export type HrPayActor = HrHiringActor;

export const seesPay = (actor: HrPayActor, settings: Pick<HrPaySettingsInput, "staffIds">): boolean =>
  may(actor, permissions.HR_PAY) || (may(actor, permissions.HR_VIEW) && settings.staffIds.some((id) => sameUserId(id, actor.id)));

/** The three doors to other people's pay, each with its own switch in "Roles & access". */
export const seesRecords = (actor: HrPayActor, settings: Pick<HrPaySettingsInput, "staffIds">): boolean => hasModule(actor, "pay.records") && seesPay(actor, settings);
export const seesRounds = (actor: HrPayActor, settings: Pick<HrPaySettingsInput, "staffIds">): boolean => hasModule(actor, "pay.reviews") && seesPay(actor, settings);
export const seesTeamPay = (actor: HrPayActor, settings: Pick<HrPaySettingsInput, "managersSeePay">): boolean => hasModule(actor, "pay.team") && settings.managersSeePay;

/** hr:pay or a named person, or the 404 of a page that is not there. */
export async function payStaff(actor: HrPayActor, db: Tx = prisma): Promise<HrPaySettingsInput> {
  const settings = await getHrPaySettings(db);
  if (!seesPay(actor, settings)) throw payNotFound();
  return settings;
}

const PERSON = { id: true, name: true, avatarUrl: true, status: true, designation: true, department: true, managerId: true, employeeCode: true, joinDate: true, accountType: true } as const satisfies Prisma.UserSelect;
export type PayPerson = Prisma.UserGetPayload<{ select: typeof PERSON }>;
/** People, also those who have left: a last correction may come after the last day. Never a deleted, agent or system account. */
export const loadPayPerson = (db: Tx, userId: string): Promise<PayPerson | null> =>
  db.user.findFirst({ where: { id: userId, deletedAt: null, isAgent: false, NOT: { email: { endsWith: SYSTEM_ACCOUNT_DOMAIN } } }, select: PERSON });

export interface PaySight {
  person: PayPerson;
  settings: HrPaySettingsInput;
  /** false: the direct manager, who only reads. */
  staff: boolean;
}

export async function payPersonSight(actor: HrPayActor, userId: string): Promise<PaySight> {
  const [person, settings] = await Promise.all([loadPayPerson(prisma, userId), getHrPaySettings()]);
  const staff = seesRecords(actor, settings);
  if (person?.id !== userId) throw payNotFound();
  if (sameUserId(userId, actor.id)) throw staff ? paySelf("This is your own pay. You find it under My pay.") : payNotFound();
  const manager = seesTeamPay(actor, settings) && person.managerId !== null && sameUserId(person.managerId, actor.id);
  if (!staff && !manager) throw payNotFound();
  return { person, settings, staff };
}
/** For a change: the direct manager reads, and gets the 404 of a page that is not there. */
export async function payPreparerSight(actor: HrPayActor, userId: string): Promise<PaySight> {
  const sight = await payPersonSight(actor, userId);
  if (!sight.staff) throw payNotFound();
  return sight;
}

export const hasTeam = async (userId: string, db: Tx = prisma) => (await db.user.count({ where: { managerId: userId, ...ACTIVE_EMPLOYEE_WHERE } })) > 0;

const NO_ACCESS: HrPayAccess = { people: false, team: false, own: false, configure: false };
/** For the menu. With the module off nobody has a pay page. */
export async function getHrPayAccess(actor: HrPayActor): Promise<HrPayAccess> {
  if (!(await isHrmsModuleOn("pay").catch(() => false))) return NO_ACCESS;
  const settings = await getHrPaySettings();
  const [team, started] = await Promise.all([
    seesTeamPay(actor, settings) ? hasTeam(actor.id) : false,
    settings.employeesSeePay ? prisma.hrPayRecord.count({ where: { userId: actor.id, liveKey: { not: null }, erasedAt: null, effectiveFrom: { lte: hrToday() } } }) : 0
  ]);
  return { people: seesRecords(actor, settings), team, own: started > 0, configure: canChangeHrSettings(actor) };
}
