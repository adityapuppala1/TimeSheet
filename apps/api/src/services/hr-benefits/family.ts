/** A person's own family list and life events. Nobody else writes them; the desk reads them only on a choice (choices.ts). */
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { HrBenefitFamilyMember } from "@prisma/client";
import { HR_BENEFIT_FAMILY_MAX, hrBenefitEventSchema, hrBenefitMemberSaveSchema, hrBenefitMemberSchema, hrVersionSchema, type HrBenefitMemberInput, type HrBenefitMemberView, type HrMyBenefits } from "@timesheet/shared";
import { hrOrgTransaction } from "../hr-organisation/org-shared.js";
import { getHrModuleSettings } from "../hr-module-settings.js";
import { assertHrKeysReady } from "../hr-support/seal.js";
import { addDays, auditBenefit, benefitChanged, benefitInvalid, benefitNotFound, benefitState, benefitToday, lockBenefitPerson, openDetails, openMember, sealDetails, sealMember, type HrBenefitActor, type Tx } from "./core.js";
import { getMyBenefits } from "./mine.js";
import { loadBenefitPeople, runningCover } from "./rules.js";

const MEMBER = "HrBenefitFamilyMember";
const EVENT = "HrBenefitEvent";

/** Their lock, and that they are an employee who works here now. */
export async function lockMyself(tx: Tx, actor: HrBenefitActor) {
  await lockBenefitPerson(tx, actor.id);
  const found = await loadBenefitPeople(tx, actor.id);
  const [person] = found.people;
  if (!person) throw benefitState("Benefits are for employees who work here now.", "HR_BENEFIT_NOT_EMPLOYEE");
  return { person, under: found.under };
}

/* ---------- Family ---------- */

/** Members on a choice that waits, runs or will start, or whose cover has not ended yet. */
export async function coveredMembers(db: Tx, userId: string, today: string): Promise<Set<string>> {
  const rows = await db.hrBenefitEnrolment.findMany({ where: { userId, OR: [{ status: "SUBMITTED" }, runningCover(today)] }, select: { id: true } });
  const covered = await db.hrBenefitCovered.findMany({ where: { enrolmentId: { in: rows.map((r) => r.id) } }, select: { memberId: true } });
  return new Set(covered.map((c) => c.memberId));
}
export async function familyOf(db: Tx, userId: string, today: string): Promise<HrBenefitMemberView[]> {
  const [rows, covered] = await Promise.all([db.hrBenefitFamilyMember.findMany({ where: { userId, removedAt: null }, select: { id: true, version: true, detailsEnc: true, pendingEnc: true }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] }), coveredMembers(db, userId, today)]);
  return rows.map((r) => ({ ...openDetails(MEMBER, r.id, r.detailsEnc), id: r.id, version: r.version, covered: covered.has(r.id), waiting: openMember(r.id, "pending", r.pendingEnc) }));
}
const assertBorn = (bornOn: string) => {
  if (bornOn > benefitToday() || bornOn < "1880-01-01") throw benefitInvalid("Check the birth date.");
};

/** The same person sent twice is there once. */
export async function addFamilyMember(actor: HrBenefitActor, body: unknown): Promise<HrMyBenefits> {
  const input = hrBenefitMemberSchema.parse(body);
  assertBorn(input.bornOn);
  assertHrKeysReady();
  await hrOrgTransaction(async (tx) => {
    await lockMyself(tx, actor);
    const family = await familyOf(tx, actor.id, benefitToday());
    if (family.some((m) => m.name === input.name && m.relation === input.relation && m.bornOn === input.bornOn)) return;
    if (family.length >= HR_BENEFIT_FAMILY_MAX) throw benefitState(`You can list ${HR_BENEFIT_FAMILY_MAX} people. Remove somebody first.`);
    const id = randomUUID();
    await tx.hrBenefitFamilyMember.create({ data: { id, userId: actor.id, detailsEnc: sealDetails(MEMBER, id, input) }, select: { id: true } });
    await auditBenefit(tx, actor, "member_added", MEMBER, id, { subjectUserId: actor.id });
  });
  return getMyBenefits(actor);
}
async function lockMember(tx: Tx, actor: HrBenefitActor, id: string, seen: number): Promise<Pick<HrBenefitFamilyMember, "version" | "detailsEnc" | "agreedEnc" | "pendingEnc">> {
  await lockMyself(tx, actor);
  const row = await tx.hrBenefitFamilyMember.findFirst({ where: { id, userId: actor.id, removedAt: null }, select: { version: true, detailsEnc: true, agreedEnc: true, pendingEnc: true } });
  if (!row) throw benefitNotFound();
  if (row.version !== seen) throw benefitChanged();
  return row;
}
/** The choices of a member, by state. A choice that waits gets a new version, so nobody approves people they have not seen. */
async function choicesWith(tx: Tx, memberId: string, where: object): Promise<string[]> {
  const on = await tx.hrBenefitCovered.findMany({ where: { memberId }, select: { enrolmentId: true } });
  return (await tx.hrBenefitEnrolment.findMany({ where: { id: { in: on.map((c) => c.enrolmentId) }, ...where }, select: { id: true } })).map((r) => r.id);
}
export async function touchWaitingChoices(tx: Tx, memberId: string): Promise<void> {
  await tx.hrBenefitEnrolment.updateMany({ where: { id: { in: await choicesWith(tx, memberId, { status: "SUBMITTED" }) } }, data: { version: { increment: 1 } } });
}
/**
 * On an approved cover, a new name with a new birth date is another person: HR has to agree first. Held against what HR agreed to, so that
 * it makes no difference to change one today and the other tomorrow.
 */
export const isSomebodyElse = (agreed: HrBenefitMemberInput, now: HrBenefitMemberInput): boolean => agreed.name !== now.name && agreed.bornOn !== now.bornOn;

export async function saveFamilyMember(actor: HrBenefitActor, id: string, body: unknown): Promise<HrMyBenefits> {
  const { version, member } = hrBenefitMemberSaveSchema.parse(body);
  assertBorn(member.bornOn);
  assertHrKeysReady();
  await hrOrgTransaction(async (tx) => {
    const row = await lockMember(tx, actor, id, version);
    const before = openDetails(MEMBER, id, row.detailsEnc);
    if (isDeepStrictEqual(openMember(id, "pending", row.pendingEnc) ?? before, member)) return;
    // The relation decides whether the plan covers them at all.
    if (before.relation !== member.relation && (await coveredMembers(tx, actor.id, benefitToday())).has(id)) throw benefitState("The relation can't change while they are covered.");
    const approved = await choicesWith(tx, id, runningCover(benefitToday()));
    if (approved.length > 0 && isSomebodyElse(openMember(id, "agreed", row.agreedEnc) ?? before, member)) {
      await tx.hrBenefitFamilyMember.update({ where: { id }, data: { pendingEnc: sealMember(id, "pending", member), version: version + 1 }, select: { id: true } });
      // On the list of HR as something new.
      await tx.hrBenefitEnrolment.updateMany({ where: { id: { in: approved } }, data: { deskToldAt: null } });
      await auditBenefit(tx, actor, "member_change_sent", MEMBER, id, { subjectUserId: actor.id });
      return;
    }
    await tx.hrBenefitFamilyMember.update({ where: { id }, data: { detailsEnc: sealDetails(MEMBER, id, member), pendingEnc: null, version: version + 1 }, select: { id: true } });
    await touchWaitingChoices(tx, id);
    await auditBenefit(tx, actor, "member_updated", MEMBER, id, { subjectUserId: actor.id });
  });
  return getMyBenefits(actor);
}
/** Somebody who was never on an approved cover is deleted. Of the others the insurer may still have to hear that their cover ended. */
export async function removeFamilyMember(actor: HrBenefitActor, id: string, body: unknown): Promise<HrMyBenefits> {
  const { version } = hrVersionSchema.parse(body);
  await hrOrgTransaction(async (tx) => {
    await lockMember(tx, actor, id, version);
    if ((await coveredMembers(tx, actor.id, benefitToday())).has(id)) throw benefitState("They are covered by a plan. Choose a plan without them first.");
    if ((await tx.hrBenefitCovered.count({ where: { memberId: id } })) === 0) await tx.hrBenefitFamilyMember.delete({ where: { id }, select: { id: true } });
    else await tx.hrBenefitFamilyMember.update({ where: { id }, data: { removedAt: new Date(), version: version + 1 }, select: { id: true } });
    await auditBenefit(tx, actor, "member_removed", MEMBER, id, { subjectUserId: actor.id });
  });
  return getMyBenefits(actor);
}

/* ---------- Life events ---------- */

/** One at a time. The same one sent twice is there once; one whose days are over makes room. */
export async function reportLifeEvent(actor: HrBenefitActor, body: unknown): Promise<HrMyBenefits> {
  const input = hrBenefitEventSchema.parse(body);
  assertHrKeysReady();
  await hrOrgTransaction(async (tx) => {
    await lockMyself(tx, actor);
    const today = benefitToday();
    const { lifeEventDays } = await getHrModuleSettings("benefits", tx);
    if (input.happenedOn > today) throw benefitInvalid("Report it once it has happened.");
    if (addDays(input.happenedOn, lifeEventDays) < today) throw benefitState(`You can choose for ${lifeEventDays} days after a life event. Those days are over.`, "HR_BENEFIT_CLOSED");
    const open = await tx.hrBenefitEvent.findUnique({ where: { openKey: actor.id }, select: { id: true, detailsEnc: true } });
    if (open) {
      const details = openDetails(EVENT, open.id, open.detailsEnc);
      if (isDeepStrictEqual(details, input)) return;
      if (addDays(details.happenedOn, lifeEventDays) >= today && (await tx.hrBenefitEnrolment.count({ where: { occasionId: open.id, status: { in: ["SUBMITTED", "APPROVED"] } } })) === 0) throw benefitState("Another life event is open. Take it back first.");
      await tx.hrBenefitEvent.update({ where: { id: open.id }, data: { openKey: null }, select: { id: true } });
    }
    const id = randomUUID();
    await tx.hrBenefitEvent.create({ data: { id, userId: actor.id, openKey: actor.id, detailsEnc: sealDetails(EVENT, id, input) }, select: { id: true } });
    await auditBenefit(tx, actor, "event_reported", EVENT, id, { subjectUserId: actor.id });
  });
  return getMyBenefits(actor);
}
export async function withdrawLifeEvent(actor: HrBenefitActor, id: string): Promise<HrMyBenefits> {
  await hrOrgTransaction(async (tx) => {
    await lockMyself(tx, actor);
    if ((await tx.hrBenefitEvent.count({ where: { id, openKey: actor.id } })) === 0) throw benefitNotFound();
    if ((await tx.hrBenefitEnrolment.count({ where: { occasionId: id, status: { in: ["SUBMITTED", "APPROVED"] } } })) > 0) throw benefitState("You chose a plan because of this event. It can't be taken back.");
    // Nothing points at it, so nothing of it is kept.
    await tx.hrBenefitEnrolment.updateMany({ where: { occasionId: id }, data: { occasionId: null } });
    await tx.hrBenefitEvent.delete({ where: { id }, select: { id: true } });
    await auditBenefit(tx, actor, "event_withdrawn", EVENT, id, { subjectUserId: actor.id });
  });
  return getMyBenefits(actor);
}
