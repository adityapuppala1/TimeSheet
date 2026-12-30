/**
 * Choosing a plan or declining one, and what the desk does with a choice.
 *
 * ONE CHOICE: every write takes the person's row lock first, and the unique openKey stands behind it, so a choice sent many times at once
 * is there once. A yes waits for the desk; a no does not.
 *
 * NOTHING THAT HAS RUN IS REWRITTEN: an approval that comes after another cover of the slot has begun is refused, and so is one that would
 * move a last day HR has set. A no takes effect at the end of a month.
 *
 * CHECKED TWICE: the rules of the plan and the people on it, against the first day of cover, when it is sent and when it is approved.
 */
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { Prisma, type HrBenefitEnrolment } from "@prisma/client";
import {
  HR_BENEFIT_ONE_PLAN_KINDS,
  HR_BENEFIT_PAGE_SIZE,
  hrBenefitCardSchema,
  hrBenefitChoiceSchema,
  hrBenefitChoicesQuerySchema,
  hrBenefitCostOn,
  hrBenefitCoverProblem,
  hrBenefitDecisionSchema,
  hrBenefitEndSchema,
  hrBenefitMemberDecisionSchema,
  hrBenefitNomineesSaveSchema,
  hrVersionSchema,
  type HrBenefitChoiceInput,
  type HrBenefitDeskDetail,
  type HrBenefitDeskList,
  type HrBenefitLevel,
  type HrBenefitNomineeInput,
  type HrMyBenefits
} from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { runInBackground } from "../../utils/run-in-background.js";
import { sameUserId } from "../hr-change/eligibility.js";
import { hrOrgTransaction } from "../hr-organisation/org-shared.js";
import { assertHrKeysReady, sealHrText } from "../hr-support/seal.js";
import { addDays, addMonths, assertBenefitDesk, assertNotOwnBenefit, auditBenefit, benefitChanged, benefitInvalid, benefitNotFound, benefitState, benefitToday, dateOf, dayOf, lockChoice, openDetails, openMember, sealDetails, sealMember, type HrBenefitActor, type Tx } from "./core.js";
import { lockMyself, touchWaitingChoices } from "./family.js";
import { canUndoEnd, undoLeavingEnd } from "./leaving.js";
import { getMyBenefits } from "./mine.js";
import { findOccasion, occasionId, openOccasions } from "./occasions.js";
import { lockedMonthsFrom } from "./payroll.js";
import { costView } from "./plans.js";
import { coverEnd, loadBenefitPeople, planOf, ruleProblem, type PlanRow } from "./rules.js";
import { tellBenefitPerson } from "./notice.js";
import { choiceDetails, choiceRow, rowFacts } from "./views.js";

export const HR_BENEFIT_ENROLMENT = "HrBenefitEnrolment";
const ADULT_MONTHS = 18 * 12;
type Enrol = Extract<HrBenefitChoiceInput, { choice: "ENROL" }>;

/* ---------- The person's side ---------- */

function assertNominees(plan: PlanRow, nominees: readonly HrBenefitNomineeInput[], today: string): void {
  if (!plan.needsNominees && nominees.length > 0) throw benefitInvalid("This plan takes no nominees.");
  if (plan.needsNominees && nominees.length === 0) throw benefitInvalid("Name at least one nominee.");
  for (const n of nominees) {
    if (n.bornOn > today || n.bornOn < "1880-01-01") throw benefitInvalid("Check the birth date of a nominee.");
    if (addMonths(n.bornOn, ADULT_MONTHS) > today && n.guardian === "") throw benefitInvalid("Name a guardian for a nominee under 18.");
  }
}
async function writeNominees(tx: Tx, enrolmentId: string, userId: string, nominees: readonly HrBenefitNomineeInput[]): Promise<void> {
  await tx.hrBenefitNominee.deleteMany({ where: { enrolmentId } });
  const rows = nominees.map((n, position) => {
    const id = randomUUID();
    return { id, enrolmentId, userId, position, detailsEnc: sealDetails("HrBenefitNominee", id, n) };
  });
  if (rows.length > 0) await tx.hrBenefitNominee.createMany({ data: rows });
}
const nomineesOf = async (tx: Tx, enrolmentId: string): Promise<HrBenefitNomineeInput[]> =>
  (await tx.hrBenefitNominee.findMany({ where: { enrolmentId }, select: { id: true, detailsEnc: true }, orderBy: { position: "asc" } })).map((n) => openDetails("HrBenefitNominee", n.id, n.detailsEnc));

/** Taken back or refused: whom it named is not needed any more. */
async function closeChoice(tx: Tx, row: Pick<HrBenefitEnrolment, "id" | "version">, data: Prisma.HrBenefitEnrolmentUpdateInput): Promise<void> {
  await tx.hrBenefitCovered.deleteMany({ where: { enrolmentId: row.id } });
  await tx.hrBenefitNominee.deleteMany({ where: { enrolmentId: row.id } });
  await tx.hrBenefitEnrolment.update({ where: { id: row.id }, data: { ...data, openKey: null, version: row.version + 1 }, select: { id: true } });
}

/** What was approved before gives way: from `cancelFrom` on it never starts, and what runs ends the day before `startsOn`. A last day HR has set stays. */
async function giveWay(tx: Tx, { id, userId, slot }: Pick<HrBenefitEnrolment, "id" | "userId" | "slot">, startsOn: string, cancelFrom = startsOn): Promise<void> {
  const from = dateOf(startsOn);
  const mine = { userId, slot, status: "APPROVED", id: { not: id } };
  await tx.hrBenefitEnrolment.updateMany({ where: { ...mine, startsOn: { gte: dateOf(cancelFrom) } }, data: { status: "REPLACED", version: { increment: 1 } } });
  await tx.hrBenefitEnrolment.updateMany({ where: { ...mine, startsOn: { lt: from }, OR: [{ endsOn: null }, { endsOn: { gte: from }, endReason: { not: "ENDED" } }] }, data: { endsOn: dateOf(addDays(startsOn, -1)), endReason: "CHANGED", version: { increment: 1 } } });
}

/** The same content for the same occasion: a second click, a retry, another tab. */
async function isSame(tx: Tx, row: HrBenefitEnrolment, input: HrBenefitChoiceInput): Promise<boolean> {
  if (row.choice !== input.choice || row.occasionKind !== input.occasion.kind || row.occasionId !== occasionId(input.occasion)) return false;
  if (input.choice === "DECLINE") return true;
  if (row.planId !== input.planId || row.level !== input.level || row.costId !== input.costId) return false;
  const covered = (await tx.hrBenefitCovered.findMany({ where: { enrolmentId: row.id }, select: { memberId: true } })).map((c) => c.memberId);
  return isDeepStrictEqual(new Set(covered), new Set(input.memberIds)) && isDeepStrictEqual(await nomineesOf(tx, row.id), input.nominees);
}

/** The people chosen are the person's own, still listed, and fit the plan and the level. */
async function assertCovered(tx: Tx, plan: PlanRow, userId: string, level: HrBenefitLevel, memberIds: readonly string[], refuse: (message: string) => Error): Promise<void> {
  const rows = await tx.hrBenefitFamilyMember.findMany({ where: { id: { in: [...memberIds] }, userId, removedAt: null }, select: { id: true, detailsEnc: true } });
  if (rows.length !== memberIds.length) throw refuse("Choose family members from the list.");
  const problem = hrBenefitCoverProblem(plan, level, rows.map((r) => openDetails("HrBenefitFamilyMember", r.id, r.detailsEnc).relation));
  if (problem !== null) throw refuse(problem);
}

const noOffer = () => benefitState("This plan can't be chosen now.", "HR_BENEFIT_NOT_OFFERED");
async function planToChoose(tx: Tx, id: string): Promise<PlanRow> {
  const row = await tx.hrBenefitPlan.findUnique({ where: { id } });
  if (!row || row.archivedAt !== null) throw noOffer();
  return planOf(row);
}
async function slotToDecline(tx: Tx, slot: string): Promise<void> {
  if ((HR_BENEFIT_ONE_PLAN_KINDS as readonly string[]).includes(slot)) return;
  const row = slot.startsWith("plan:") ? await tx.hrBenefitPlan.findUnique({ where: { id: slot.slice(5) } }) : null;
  if (!row || planOf(row).slot !== slot) throw benefitInvalid("Choose what you decline from the list.");
}

/** What a yes needs, checked; what is written is what is returned. */
async function enrolColumns(tx: Tx, input: Enrol, plan: PlanRow, startsOn: string, me: Awaited<ReturnType<typeof lockMyself>>, today: string) {
  const problem = ruleProblem(plan.rules, me.person, me.under, startsOn);
  if (problem !== null) throw benefitState(problem, "HR_BENEFIT_NOT_ELIGIBLE");
  await assertCovered(tx, plan, me.person.id, input.level, input.memberIds, (m) => benefitInvalid(m));
  assertNominees(plan, input.nominees, today);
  const costs = await tx.hrBenefitCost.findMany({ where: { planId: plan.id } });
  const cost = hrBenefitCostOn(costs.map((c) => costView(c, today)), input.level, startsOn);
  if (cost === null) throw noOffer();
  if (cost.id !== input.costId) throw benefitState("The cost of this plan has changed. Reload the page and look at it again.", "HR_BENEFIT_COST_CHANGED");
  const { currency, employeeAmount, employerAmount, allowanceAmount } = costs.find((c) => c.id === cost.id)!;
  return { planId: plan.id, level: input.level, costId: cost.id, currency, employeeAmount, employerAmount, allowanceAmount };
}

/** The plan of a yes, and the slot either answer is about. */
async function wantedBy(tx: Tx, input: HrBenefitChoiceInput): Promise<{ plan: PlanRow | null; slot: string }> {
  if (input.choice === "DECLINE") {
    await slotToDecline(tx, input.slot);
    return { plan: null, slot: input.slot };
  }
  const plan = await planToChoose(tx, input.planId);
  return { plan, slot: plan.slot };
}
/** A waiting choice is replaced only by somebody who has seen it as it is. */
function assertReplaces(waiting: Pick<HrBenefitEnrolment, "id" | "version"> | null, replaces: HrBenefitChoiceInput["replaces"]): void {
  if (waiting && replaces === null) throw benefitState("You have a choice that waits for approval already. Change that one.", "HR_BENEFIT_WAITING");
  if (replaces !== null && (waiting?.id !== replaces.id || waiting.version !== replaces.version)) throw benefitChanged();
}
async function isSentAlready(tx: Tx, userId: string, slot: string, waiting: HrBenefitEnrolment | null, input: HrBenefitChoiceInput): Promise<boolean> {
  const latest = waiting ?? ((await tx.hrBenefitEnrolment.findFirst({ where: { userId, slot, status: "APPROVED" }, orderBy: [{ createdAt: "desc" }, { id: "desc" }] })) as HrBenefitEnrolment | null);
  // A cover that ended can be chosen again.
  return latest !== null && latest.endsOn === null && latest.leftOn === null && isSame(tx, latest, input);
}

export async function chooseBenefit(actor: HrBenefitActor, body: unknown): Promise<HrMyBenefits> {
  const input = hrBenefitChoiceSchema.parse(body);
  assertHrKeysReady();
  await hrOrgTransaction(async (tx) => {
    const me = await lockMyself(tx, actor);
    const today = benefitToday();
    const occasion = findOccasion((await openOccasions(tx, me.person, today)).occasions, input.occasion);
    if (!occasion) throw benefitState("You can't choose for this occasion now. Its days are over, or it has not started.", "HR_BENEFIT_CLOSED");
    const { plan, slot } = await wantedBy(tx, input);
    const openKey = `${actor.id}:${slot}`;
    const waiting = (await tx.hrBenefitEnrolment.findUnique({ where: { openKey } })) as HrBenefitEnrolment | null;
    if (await isSentAlready(tx, actor.id, slot, waiting, input)) return;
    assertReplaces(waiting, input.replaces);

    const startsOn = plan === null ? occasion.declineFrom : occasion.startsOn(plan);
    if (startsOn === null) throw noOffer();
    const id = randomUUID();
    const row = { id, userId: actor.id, slot, choice: input.choice, occasionKind: input.occasion.kind, occasionId: occasionId(input.occasion), startsOn: dateOf(startsOn) };
    // Everything a yes needs is checked before the waiting one goes.
    const columns = input.choice === "ENROL" ? await enrolColumns(tx, input, plan!, startsOn, me, today) : null;
    if (waiting) await closeChoice(tx, waiting, { status: "WITHDRAWN" });
    if (input.choice === "ENROL") {
      await tx.hrBenefitEnrolment.create({ data: { ...row, ...columns, status: "SUBMITTED", openKey }, select: { id: true } });
      if (input.memberIds.length > 0) await tx.hrBenefitCovered.createMany({ data: input.memberIds.map((memberId) => ({ enrolmentId: id, memberId, userId: actor.id })) });
      await writeNominees(tx, id, actor.id, input.nominees);
    } else {
      await tx.hrBenefitEnrolment.create({ data: { ...row, status: "APPROVED", decidedAt: new Date() }, select: { id: true } });
      await giveWay(tx, row, startsOn, occasion.cancelFrom);
    }
    await auditBenefit(tx, actor, input.choice === "ENROL" ? "choice_sent" : "choice_declined", HR_BENEFIT_ENROLMENT, id, { subjectUserId: actor.id, startsOn });
  }, benefitChanged);
  return getMyBenefits(actor);
}

async function lockMyChoice(tx: Tx, actor: HrBenefitActor, id: string, seen: number): Promise<HrBenefitEnrolment> {
  await lockMyself(tx, actor);
  if ((await tx.hrBenefitEnrolment.count({ where: { id, userId: actor.id } })) === 0) throw benefitNotFound();
  return lockChoice(tx, id, seen);
}
export async function withdrawMyChoice(actor: HrBenefitActor, id: string, body: unknown): Promise<HrMyBenefits> {
  const { version } = hrVersionSchema.parse(body);
  await hrOrgTransaction(async (tx) => {
    const row = await lockMyChoice(tx, actor, id, version);
    if (row.status !== "SUBMITTED") throw benefitState("This choice has been decided already.");
    await closeChoice(tx, row, { status: "WITHDRAWN" });
    await auditBenefit(tx, actor, "choice_withdrawn", HR_BENEFIT_ENROLMENT, id, { subjectUserId: actor.id });
  });
  return getMyBenefits(actor);
}
/** At any time, also outside every window. */
export async function saveMyNominees(actor: HrBenefitActor, id: string, body: unknown): Promise<HrMyBenefits> {
  const { version, nominees } = hrBenefitNomineesSaveSchema.parse(body);
  assertHrKeysReady();
  await hrOrgTransaction(async (tx) => {
    const row = await lockMyChoice(tx, actor, id, version);
    const today = benefitToday();
    const end = coverEnd(row, null);
    const over = end !== null && end < today;
    if (row.planId === null || over || (row.status !== "SUBMITTED" && row.status !== "APPROVED")) throw benefitState("The nominees of this choice can't change any more.");
    assertNominees(planOf(await tx.hrBenefitPlan.findUniqueOrThrow({ where: { id: row.planId } })), nominees, today);
    if (isDeepStrictEqual(await nomineesOf(tx, id), nominees)) return;
    await writeNominees(tx, id, actor.id, nominees);
    await tx.hrBenefitEnrolment.update({ where: { id }, data: { version: row.version + 1 }, select: { id: true } });
    await auditBenefit(tx, actor, "nominees_changed", HR_BENEFIT_ENROLMENT, id, { subjectUserId: actor.id });
  });
  return getMyBenefits(actor);
}

/* ---------- The desk ---------- */

/** The ids of one page and how many there are, by a part of the person's name. The names are in another table and any number may fit, so the database joins them. */
async function searchChoices(q: string, { status, planId }: { status?: string; planId?: string }, skip: number): Promise<{ ids: string[]; total: number }> {
  const name = `%${q.replace(/[\\%_]/g, "\\$&")}%`;
  const byStatus = status === undefined ? Prisma.empty : Prisma.sql`AND e.status = ${status}`;
  const byPlan = planId === undefined ? Prisma.empty : Prisma.sql`AND e.planId = ${planId}`;
  const found = Prisma.sql`FROM \`HrBenefitEnrolment\` e JOIN \`User\` u ON u.id = e.userId WHERE u.name LIKE ${name} ${byStatus} ${byPlan}`;
  const [rows, [all]] = await Promise.all([
    prisma.$queryRaw<Array<{ id: string }>>`SELECT e.id ${found} ORDER BY e.createdAt DESC, e.id DESC LIMIT ${HR_BENEFIT_PAGE_SIZE} OFFSET ${skip}`,
    prisma.$queryRaw<Array<{ total: bigint }>>`SELECT COUNT(*) AS total ${found}`
  ]);
  return { ids: rows.map((r) => r.id), total: Number(all?.total ?? 0) };
}
/** Names, plans, levels and states. No family member, no nominee, no amount. */
export async function listBenefitChoices(actor: HrBenefitActor, query: unknown): Promise<HrBenefitDeskList> {
  assertBenefitDesk(actor);
  const { status, planId, q, page: asked } = hrBenefitChoicesQuerySchema.parse(query);
  const page = Number(asked ?? "1");
  const skip = (page - 1) * HR_BENEFIT_PAGE_SIZE;
  const search = q ? await searchChoices(q, { status, planId }, skip) : null;
  const orderBy = [{ createdAt: "desc" }, { id: "desc" }] satisfies Prisma.HrBenefitEnrolmentOrderByWithRelationInput[];
  const [rows, total, waiting] = await Promise.all([
    search ? prisma.hrBenefitEnrolment.findMany({ where: { id: { in: search.ids } }, orderBy }) : prisma.hrBenefitEnrolment.findMany({ where: { status, planId }, orderBy, skip, take: HR_BENEFIT_PAGE_SIZE }),
    search ? search.total : prisma.hrBenefitEnrolment.count({ where: { status, planId } }),
    prisma.hrBenefitEnrolment.count({ where: { status: "SUBMITTED" } })
  ]);
  const [facts, users] = await Promise.all([rowFacts(rows), prisma.user.findMany({ where: { id: { in: rows.map((r) => r.userId) } }, select: { id: true, name: true, lastWorkingDate: true } })]);
  const byId = new Map(users.map((u) => [u.id, u]));
  return { rows: rows.map((r) => ({ ...choiceRow(r, facts, byId.get(r.userId)?.lastWorkingDate ?? null), person: { id: r.userId, name: byId.get(r.userId)?.name ?? "Former user" }, own: sameUserId(r.userId, actor.id) })), total, page, waiting };
}

/** Another cover of the slot that counted, or a last day HR has set: an approval would rewrite either, and with it payroll and the insurer file. */
async function overtakenBy(tx: Tx, row: HrBenefitEnrolment): Promise<string | null> {
  const [others, user] = [
    await tx.hrBenefitEnrolment.findMany({ where: { userId: row.userId, slot: row.slot, status: "APPROVED", choice: "ENROL", id: { not: row.id } }, select: { startsOn: true, endsOn: true, endReason: true, leftOn: true, leftFinal: true } }),
    await tx.user.findUnique({ where: { id: row.userId }, select: { lastWorkingDate: true } })
  ];
  const [from, today] = [dayOf(row.startsOn), benefitToday()];
  const real = others.map((o) => ({ startsOn: dayOf(o.startsOn), endsOn: coverEnd(o, user?.lastWorkingDate ?? null), byHr: o.endReason === "ENDED" })).filter((o) => o.endsOn === null || o.endsOn >= o.startsOn);
  // The same first day is a correction while that day lasts. After it, the other cover has run.
  const mayReplace = (day: string) => day < from || day > today || (day === from && from === today);
  if (real.some((o) => !mayReplace(o.startsOn))) return "Another cover of this kind has started since. Reject this choice, so that the person can choose again.";
  if (real.some((o) => o.byHr && o.endsOn !== null && o.endsOn >= from)) return "HR has set the last day of the cover before this one, and this choice starts before that day is over. Reject it, so that the person can choose again.";
  return null;
}
interface Refusal {
  message: string;
  code: string;
}
/** Why it can't be approved as things are now, or null. The first day of cover decides, not today. */
async function approvalProblem(tx: Tx, row: HrBenefitEnrolment): Promise<Refusal | null> {
  const overtaken = await overtakenBy(tx, row);
  if (overtaken !== null) return { message: overtaken, code: "HR_BENEFIT_OVERTAKEN" };
  const problem = await ruleProblemNow(tx, row);
  return problem === null ? null : { message: problem, code: "HR_BENEFIT_NOT_ELIGIBLE" };
}
async function ruleProblemNow(tx: Tx, row: HrBenefitEnrolment): Promise<string | null> {
  const [plan, { people, under }] = [await tx.hrBenefitPlan.findUnique({ where: { id: row.planId! } }), await loadBenefitPeople(tx, row.userId)];
  const [person] = people;
  if (!person) return "This person does not work here any more.";
  if (!plan || plan.archivedAt !== null) return "This plan is archived.";
  const problem = ruleProblem(planOf(plan).rules, person, under, dayOf(row.startsOn));
  if (problem !== null) return problem;
  const members = (await tx.hrBenefitCovered.findMany({ where: { enrolmentId: row.id }, select: { memberId: true } })).map((c) => c.memberId);
  try {
    await assertCovered(tx, planOf(plan), row.userId, row.level as HrBenefitLevel, members, (m) => new Error(m));
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : "The people on it do not fit the plan.";
  }
}

/** Every opening is on record before anything is read. */
export async function getBenefitChoice(actor: HrBenefitActor, id: string): Promise<HrBenefitDeskDetail> {
  assertBenefitDesk(actor);
  const row = (await prisma.hrBenefitEnrolment.findUnique({ where: { id } })) as HrBenefitEnrolment | null;
  if (!row) throw benefitNotFound();
  await auditBenefit(prisma, actor, "viewed", HR_BENEFIT_ENROLMENT, id, { subjectUserId: row.userId });
  const user = await prisma.user.findUnique({ where: { id: row.userId }, select: { id: true, name: true, lastWorkingDate: true } });
  const [waits, others] = [row.status === "SUBMITTED", !sameUserId(row.userId, actor.id)];
  const decided = row.status === "APPROVED" && row.choice === "ENROL";
  const [details, problem, lockedMonths, event] = await Promise.all([
    choiceDetails([row], user?.lastWorkingDate ?? null),
    waits ? approvalProblem(prisma, row) : null,
    waits || decided ? lockedMonthsFrom(prisma, dayOf(row.startsOn), row.decidedAt) : [],
    row.occasionKind === "LIFE_EVENT" && row.occasionId !== null ? prisma.hrBenefitEvent.findUnique({ where: { id: row.occasionId }, select: { id: true, detailsEnc: true } }) : null
  ]);
  return { ...details[0]!, person: { id: row.userId, name: user?.name ?? "Former user" }, event: event && openDetails("HrBenefitEvent", event.id, event.detailsEnc), problem: problem?.message ?? null, lockedMonths, today: benefitToday(), own: !others, can: { decide: waits && others, undoEnd: others && canUndoEnd(row, user?.lastWorkingDate ?? null, benefitToday()) } };
}

/** A desk change of somebody else's choice, under their lock. */
async function deskChange(actor: HrBenefitActor, id: string, version: number, work: (tx: Tx, row: HrBenefitEnrolment) => Promise<void>): Promise<string> {
  assertBenefitDesk(actor);
  return hrOrgTransaction(async (tx) => {
    const row = await lockChoice(tx, id, version);
    assertNotOwnBenefit(actor, row.userId);
    await work(tx, row);
    return row.userId;
  });
}
/** What HR has seen of the people on a choice, so that a later change can be held against it. */
async function agreeToMembers(tx: Tx, enrolmentId: string): Promise<void> {
  const on = await tx.hrBenefitCovered.findMany({ where: { enrolmentId }, select: { memberId: true } });
  const members = await tx.hrBenefitFamilyMember.findMany({ where: { id: { in: on.map((c) => c.memberId) } }, select: { id: true, detailsEnc: true } });
  for (const m of members) await tx.hrBenefitFamilyMember.update({ where: { id: m.id }, data: { agreedEnc: sealMember(m.id, "agreed", openDetails("HrBenefitFamilyMember", m.id, m.detailsEnc)) }, select: { id: true } });
}
/** A new name with a new birth date, on an approved cover. */
export async function decideMemberChange(actor: HrBenefitActor, id: string, body: unknown): Promise<HrBenefitDeskDetail> {
  const { memberId, memberVersion, decision } = hrBenefitMemberDecisionSchema.parse(body);
  assertHrKeysReady();
  const found = await prisma.hrBenefitEnrolment.findUnique({ where: { id }, select: { version: true } });
  if (!found) throw benefitNotFound();
  const userId = await deskChange(actor, id, found.version, async (tx, row) => {
    const on = await tx.hrBenefitCovered.count({ where: { enrolmentId: id, memberId } });
    const member = on === 0 ? null : await tx.hrBenefitFamilyMember.findFirst({ where: { id: memberId, userId: row.userId, removedAt: null }, select: { version: true, pendingEnc: true } });
    if (!member) throw benefitNotFound();
    const wanted = openMember(memberId, "pending", member.pendingEnc);
    if (member.version !== memberVersion || wanted === null) throw benefitChanged();
    const agreed = decision === "APPROVE" ? { detailsEnc: sealDetails("HrBenefitFamilyMember", memberId, wanted), agreedEnc: sealMember(memberId, "agreed", wanted) } : {};
    await tx.hrBenefitFamilyMember.update({ where: { id: memberId }, data: { ...agreed, pendingEnc: null, version: memberVersion + 1 }, select: { id: true } });
    if (decision === "APPROVE") await touchWaitingChoices(tx, memberId);
    await auditBenefit(tx, actor, decision === "APPROVE" ? "member_change_approved" : "member_change_rejected", "HrBenefitFamilyMember", memberId, { subjectUserId: row.userId });
  });
  const word = decision === "APPROVE" ? "approved" : "did not approve";
  runInBackground(tellBenefitPerson(userId, "Your family list", `HR ${word} a change of your family list. Open My benefits to see it.`), "hr-benefits");
  return getBenefitChoice(actor, id);
}
export async function decideBenefitChoice(actor: HrBenefitActor, id: string, body: unknown): Promise<HrBenefitDeskDetail> {
  const input = hrBenefitDecisionSchema.parse(body);
  const userId = await deskChange(actor, id, input.version, async (tx, row) => {
    if (row.status !== "SUBMITTED") throw benefitState("This choice has been decided already.");
    const decided = { decidedById: actor.id, decidedAt: new Date() };
    if (input.decision === "REJECT") {
      await closeChoice(tx, row, { ...decided, status: "REJECTED", rejectReason: input.reason });
      await auditBenefit(tx, actor, "choice_rejected", HR_BENEFIT_ENROLMENT, id, { subjectUserId: row.userId });
      return;
    }
    const problem = await approvalProblem(tx, row);
    if (problem !== null) throw benefitState(problem.message, problem.code);
    await agreeToMembers(tx, id);
    await giveWay(tx, row, dayOf(row.startsOn));
    await tx.hrBenefitEnrolment.update({ where: { id }, data: { ...decided, status: "APPROVED", openKey: null, version: row.version + 1 }, select: { id: true } });
    await auditBenefit(tx, actor, "choice_approved", HR_BENEFIT_ENROLMENT, id, { subjectUserId: row.userId, startsOn: dayOf(row.startsOn) });
  });
  const [title, message] = input.decision === "APPROVE" ? ["Benefits choice approved", "HR approved a benefits choice of yours. Open My benefits to see it."] : ["Benefits choice not approved", "HR did not approve a benefits choice of yours. Open My benefits to see why."];
  runInBackground(tellBenefitPerson(userId, title!, message!), "hr-benefits");
  return getBenefitChoice(actor, id);
}
/** From today on, and never later than it ends already. Before its first day: it never starts. */
export async function endBenefitCover(actor: HrBenefitActor, id: string, body: unknown): Promise<HrBenefitDeskDetail> {
  const { version, endsOn } = hrBenefitEndSchema.parse(body);
  await deskChange(actor, id, version, async (tx, row) => {
    if (row.status !== "APPROVED" || row.choice !== "ENROL") throw benefitState("Only an approved cover can be ended.");
    if (endsOn < benefitToday()) throw benefitInvalid("Choose today or a later day.");
    const { lastWorkingDate } = await tx.user.findUniqueOrThrow({ where: { id: row.userId }, select: { lastWorkingDate: true } });
    const until = coverEnd(row, lastWorkingDate);
    if (until !== null && endsOn >= until) throw benefitState("This cover ends on that day or before it already.");
    const data = endsOn < dayOf(row.startsOn) ? { status: "REPLACED" } : { endsOn: dateOf(endsOn), endReason: "ENDED" };
    await tx.hrBenefitEnrolment.update({ where: { id }, data: { ...data, version: row.version + 1 }, select: { id: true } });
    await auditBenefit(tx, actor, "cover_ended", HR_BENEFIT_ENROLMENT, id, { subjectUserId: row.userId, endsOn });
  });
  return getBenefitChoice(actor, id);
}
/** The cover goes on as if the person had not left. */
export async function undoBenefitEnd(actor: HrBenefitActor, id: string, body: unknown): Promise<HrBenefitDeskDetail> {
  await undoLeavingEnd(actor, id, body);
  return getBenefitChoice(actor, id);
}
export async function saveBenefitCard(actor: HrBenefitActor, id: string, body: unknown): Promise<HrBenefitDeskDetail> {
  const { version, memberNumber } = hrBenefitCardSchema.parse(body);
  assertHrKeysReady();
  await deskChange(actor, id, version, async (tx, row) => {
    if (row.status !== "APPROVED" || row.choice !== "ENROL") throw benefitState("A card belongs to an approved cover.");
    await tx.hrBenefitEnrolment.update({ where: { id }, data: { memberNumberEnc: memberNumber === "" ? null : sealHrText("HrBenefitEnrolment", id, "memberNumber", memberNumber), version: row.version + 1 }, select: { id: true } });
    await auditBenefit(tx, actor, "card_number_saved", HR_BENEFIT_ENROLMENT, id, { subjectUserId: row.userId });
  });
  return getBenefitChoice(actor, id);
}
