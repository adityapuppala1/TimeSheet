/** What the benefits services share: the refusals, days, sealed values, who runs benefits, and the locks. */
import type { HrBenefitEnrolment, Prisma } from "@prisma/client";
import { hrTrainingAddMonths, permissions, type HrBenefitAmounts, type HrBenefitEventInput, type HrBenefitMemberInput, type HrBenefitNomineeInput } from "@timesheet/shared";
import { AppError } from "../../middleware/error.js";
import { auditTx } from "../audit.service.js";
import type { HrNewsActor, Tx } from "../hr-announcements/core.js";
import { sameUserId } from "../hr-change/eligibility.js";
import { hrChecklistToday } from "../hr-checklists/run-views.js";
import { moneyText } from "../hr-expenses/money.js";
import { ipOf } from "../hr-organisation/org-shared.js";
import { openHrText, sealHrText } from "../hr-support/seal.js";

export type { Tx };
export type HrBenefitActor = HrNewsActor;

export const benefitNotFound = () => new AppError(404, "This was not found.", { code: "HR_BENEFIT_NOT_FOUND" });
export const benefitChanged = () => new AppError(409, "This changed in the meantime. Reload it, then try again.", { code: "HR_BENEFIT_CHANGED" });
export const benefitState = (message: string, code = "HR_BENEFIT_STATE") => new AppError(409, message, { code });
export const benefitInvalid = (message: string) => new AppError(422, message, { code: "HR_BENEFIT_INVALID" });

/** hr:benefits and nothing else: not hr:view, not being somebody's manager. */
export const runsBenefits = (actor: HrBenefitActor): boolean => actor.permissions.includes(permissions.HR_BENEFITS);
export function assertBenefitDesk(actor: HrBenefitActor): void {
  if (!runsBenefits(actor)) throw new AppError(403, "You need access to benefits for this.", { code: "HR_FORBIDDEN" });
}
/** Nobody decides, ends or changes their own cover from the desk. */
export function assertNotOwnBenefit(actor: HrBenefitActor, userId: string): void {
  if (sameUserId(actor.id, userId)) throw new AppError(403, "Somebody else who runs benefits has to do this for you.", { code: "HR_BENEFIT_OWN" });
}

/* ---------- Days ("YYYY-MM-DD", in the zone of the server, as everywhere in HR) ---------- */

export const benefitToday = hrChecklistToday;
export const dateOf = (day: string): Date => new Date(`${day}T00:00:00.000Z`);
export const dayOf = (at: Date): string => at.toISOString().slice(0, 10);
export const dayOrNull = (at: Date | null): string | null => (at === null ? null : dayOf(at));
export const addDays = (day: string, days: number): string => new Date(dateOf(day).getTime() + days * 86_400_000).toISOString().slice(0, 10);
/** The same day `months` later, or the last day of a shorter month. */
export const addMonths = hrTrainingAddMonths;
export const lastDayOf = (month: string): string => new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).toISOString().slice(0, 10);
export const earlier = (a: string | null, b: string | null): string | null => (a === null || (b !== null && b < a) ? b : a);

/* ---------- Sealed values ---------- */

interface Sealed {
  HrBenefitEvent: HrBenefitEventInput;
  HrBenefitFamilyMember: HrBenefitMemberInput;
  HrBenefitNominee: HrBenefitNomineeInput;
  /** The cells of the line, in the order of HR_BENEFIT_INSURER_HEADS. */
  HrBenefitInsurerLine: string[];
}
export const sealDetails = <E extends keyof Sealed>(entity: E, id: string, value: Sealed[E]): string => sealHrText(entity, id, "details", JSON.stringify(value));
/** The other two sealed values of a family member: what HR agreed to, and a change that waits for HR. */
export const sealMember = (id: string, field: "agreed" | "pending", value: HrBenefitMemberInput): string => sealHrText("HrBenefitFamilyMember", id, field, JSON.stringify(value));
export const openMember = (id: string, field: "agreed" | "pending", sealed: string | null): HrBenefitMemberInput | null => (sealed === null ? null : (JSON.parse(openHrText("HrBenefitFamilyMember", id, field, sealed)!) as HrBenefitMemberInput));
export const openDetails = <E extends keyof Sealed>(entity: E, id: string, sealed: string): Sealed[E] => JSON.parse(openHrText(entity, id, "details", sealed)!) as Sealed[E];

/* ---------- Rows ---------- */

/** Every write about one person takes this lock first, so two of them never pass each other. False: there is no such account. */
export async function lockBenefitPerson(tx: Tx, userId: string): Promise<boolean> {
  return (await tx.$queryRaw<unknown[]>`SELECT id FROM \`User\` WHERE id = ${userId} FOR UPDATE`).length > 0;
}
export async function lockBenefitPlan(tx: Tx, id: string, seen?: number) {
  await tx.$queryRaw`SELECT id FROM \`HrBenefitPlan\` WHERE id = ${id} FOR UPDATE`;
  const row = await tx.hrBenefitPlan.findUnique({ where: { id } });
  if (!row) throw benefitNotFound();
  if (seen !== undefined && row.version !== seen) throw benefitChanged();
  return row;
}
/** The choice, read after the lock of its person. */
export async function lockChoice(tx: Tx, id: string, seen: number): Promise<HrBenefitEnrolment> {
  const found = await tx.hrBenefitEnrolment.findUnique({ where: { id }, select: { userId: true } });
  if (!found || !(await lockBenefitPerson(tx, found.userId))) throw benefitNotFound();
  const row = await tx.hrBenefitEnrolment.findUnique({ where: { id } });
  if (!row) throw benefitNotFound();
  if (row.version !== seen) throw benefitChanged();
  // memberNumberEnc is left out of reads that do not name it; nobody who locks needs it.
  return row as HrBenefitEnrolment;
}

type Money = Pick<HrBenefitEnrolment, "currency" | "employeeAmount" | "employerAmount" | "allowanceAmount">;
export function amountsOf({ currency, employeeAmount, employerAmount, allowanceAmount }: Money): HrBenefitAmounts | null {
  if (currency === null || employeeAmount === null || employerAmount === null || allowanceAmount === null) return null;
  return { currency, employee: moneyText(employeeAmount, currency), employer: moneyText(employerAmount, currency), allowance: moneyText(allowanceAmount, currency) };
}

/** Ids, days, counts and field names only: never a relation, an event, an amount or a level. `actor` null: the worker. */
export const auditBenefit = (tx: Prisma.TransactionClient, actor: HrBenefitActor | null, what: string, entity: string, id: string, metadata: object = {}) =>
  auditTx(tx, actor?.id, `hr.benefits_${what}`, entity, id, metadata, actor ? ipOf(actor) : undefined);
