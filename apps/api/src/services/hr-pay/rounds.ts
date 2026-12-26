/** Making, changing, asking, sending and cancelling a pay review (programme phase 8 D18, D20). */
import { randomUUID } from "node:crypto";
import {
  HR_PAY_ROUND_PEOPLE_MAX,
  hrPayRoundCreateSchema,
  hrPayRoundSaveSchema,
  hrPayRoundSeenSchema,
  hrPayRoundSubmitSchema,
  type HrPayRoundCreateInput,
  type HrPayRoundSaveInput,
  type HrPayRoundView,
  type HrPaySettingsInput
} from "@timesheet/shared";
import type { Prisma } from "@prisma/client";
import { prisma } from "../../config/prisma.js";
import { getHrKeyRing } from "../../utils/hr-crypto.js";
import { dateKeyToUtc } from "../../utils/recipient-time.js";
import { auditTx } from "../audit.service.js";
import { sameUserId } from "../hr-change/eligibility.js";
import { createHrChangeRequest } from "../hr-change/hr-change.service.js";
import { HR_WORKSPACE_SUBJECT_ID } from "../hr-change/workspace-subject.js";
import { hrChecklistToday } from "../hr-checklists/run-views.js";
import { tellHrWork } from "../hr-exit-work/notices.js";
import { HR_EXIT_OPEN_STATUSES } from "../hr-offboarding/exit-request-rules.js";
import { ipOf } from "../hr-organisation/org-shared.js";
import { PERSON, placesOf } from "../hr-performance/people.js";
import { hrToday } from "../hr-positions/position-shared.js";
import { sealHrText } from "../hr-support/seal.js";
import { assertHrmsModuleEnabled } from "../hrms-settings.service.js";
import { payStaff, type HrPayActor } from "./access.js";
import { payApproverIds } from "./approvers.js";
import { payAsked, payChanged, payDate, payInvalid, payLinesOpen, payNotFound, payOverBudget, payRoundEmpty, payState } from "./errors.js";
import { payDateProblem } from "./person.js";
import { dayKey, loadPayRecords, payInForce } from "./records.js";
import { assertNoOwnLine, payRoundStaff, type PayRoundSight } from "./round-access.js";
import { changesOf, excludedFromRound, hashOf, loadPayLines, loadPayRound, type PayLine } from "./round-data.js";
import { payRoundMoney } from "./round-rules.js";
import { viewPayRound } from "./round-view.js";
import { raiseVersion, writePayRound } from "./round-write.js";
import { ACTIVE_EMPLOYEE_WHERE } from "../people-visibility.service.js";

type Tx = Prisma.TransactionClient;

/** The page as it is after a write. */
const answer = async (actor: HrPayActor, id: string): Promise<HrPayRoundView> => viewPayRound(actor, await payRoundStaff(actor, id));
const staffOnly = (sight: PayRoundSight) => {
  if (!sight.staff) throw payNotFound();
};

type Frame = Pick<HrPayRoundSaveInput, "effectiveFrom" | "managersPropose" | "proposeBy">;
function assertFrame(frame: Frame, settings: HrPaySettingsInput, before: Partial<Frame> = {}): void {
  const problem = frame.effectiveFrom === before.effectiveFrom ? null : payDateProblem(frame.effectiveFrom, { today: hrToday(), joinDate: null });
  if (problem !== null) throw payDate(problem);
  if (frame.managersPropose && !settings.managersSeePay) throw payInvalid("Managers cannot propose while they do not see their team's pay. Change that in the pay settings first.");
  if (frame.proposeBy !== null && frame.proposeBy !== before.proposeBy && frame.proposeBy < dayKey(hrToday())) throw payDate("The last day for proposals is in the past.");
}

/** Active people of these departments who are not leaving, never the maker: a colleague adds that one on the person's page. */
async function audienceOf(tx: Tx, actor: HrPayActor, departmentIds: readonly string[]): Promise<string[]> {
  const rows = await tx.user.findMany({ where: ACTIVE_EMPLOYEE_WHERE, select: PERSON, orderBy: { id: "asc" } });
  const { places, under } = await placesOf(tx, rows);
  const wanted = departmentIds.length === 0 ? null : under(departmentIds);
  const leaving = new Set((await tx.hrExit.findMany({ where: { status: { in: [...HR_EXIT_OPEN_STATUSES] } }, select: { userId: true } })).map((e) => e.userId));
  return rows.filter((p) => !leaving.has(p.id) && !sameUserId(p.id, actor.id) && (wanted === null || wanted.has(places.get(p.id)?.departmentId ?? ""))).map((p) => p.id);
}

async function addReviewLines(tx: Tx, actor: HrPayActor, roundId: string, input: HrPayRoundCreateInput): Promise<number> {
  const userIds = await audienceOf(tx, actor, input.departmentIds);
  if (userIds.length === 0) throw payRoundEmpty("Nobody belongs to this pay review. Choose other departments.");
  if (userIds.length > HR_PAY_ROUND_PEOPLE_MAX) throw payInvalid(`A pay review holds up to ${HR_PAY_ROUND_PEOPLE_MAX} people. Make one for each group of departments.`);
  const records = await loadPayRecords(tx, userIds, { liveKey: { not: null } });
  const baseOf = (userId: string) => payInForce(records.filter((r) => r.userId === userId), input.effectiveFrom)?.id ?? null;
  await tx.hrPayRoundLine.createMany({ data: userIds.map((userId) => ({ roundId, userId, baseRecordId: baseOf(userId), writerIds: [] })) });
  return userIds.length;
}

async function assertChoices(input: HrPayRoundCreateInput): Promise<void> {
  const [cycles, departments] = await Promise.all([
    input.cycleId === null ? 1 : prisma.hrPerfCycle.count({ where: { id: input.cycleId, status: { in: ["OPEN", "CLOSED"] } } }),
    prisma.hrDepartment.count({ where: { id: { in: input.departmentIds }, archivedAt: null } })
  ]);
  if (cycles === 0) throw payInvalid("This review cycle is not open or closed. Choose another.");
  if (departments !== input.departmentIds.length) throw payInvalid("A department is no longer in use. Choose again.");
}

const sealBudget = (id: string, budget: number | null) => (budget === null ? null : sealHrText("HrPayRound", id, "budget", String(budget)));

export async function createPayRound(actor: HrPayActor, body: unknown): Promise<HrPayRoundView> {
  await assertHrmsModuleEnabled("pay");
  const settings = await payStaff(actor);
  const input = hrPayRoundCreateSchema.parse(body);
  assertFrame(input, settings);
  await assertChoices(input);
  // Without keys nothing can be written into it later: 503 now.
  getHrKeyRing();
  const id = randomUUID();
  await prisma.$transaction(async (tx) => {
    const { name, kind, effectiveFrom, currency, cycleId, departmentIds, managersPropose, proposeBy, budget } = input;
    await tx.hrPayRound.create({
      data: { id, name, kind, status: "DRAFT", effectiveFrom: dateKeyToUtc(effectiveFrom), currency, cycleId, departmentIds, managersPropose, proposeBy: proposeBy === null ? null : dateKeyToUtc(proposeBy), budgetEnc: sealBudget(id, budget), createdById: actor.id },
      select: { id: true }
    });
    const people = kind === "REVIEW" ? await addReviewLines(tx, actor, id, input) : 0;
    await auditTx(tx, actor.id, "hr.pay_review_created", "HrPayRound", id, { kind, effectiveFrom, people }, ipOf(actor));
  });
  return answer(actor, id);
}

export async function savePayRound(actor: HrPayActor, id: string, body: unknown): Promise<HrPayRoundView> {
  await assertHrmsModuleEnabled("pay");
  const early = await payRoundStaff(actor, id);
  // First of all: with a budget of their choice, somebody in the review could find out what the raises cost, and so their own.
  assertNoOwnLine(early);
  const { settings, round: before } = early;
  const { seen, ...input } = hrPayRoundSaveSchema.parse(body);
  if (before.kind === "LOAD" && (input.managersPropose || input.budget !== null)) throw payInvalid("Loading today's pay has no budget and no proposals.");
  assertFrame(input, settings, before);
  await writePayRound(actor, id, seen, async (tx, sight) => {
    staffOnly(sight);
    assertNoOwnLine(sight);
    const { round } = sight;
    const changed = (["name", "effectiveFrom", "budget", "managersPropose", "proposeBy"] as const).filter((k) => input[k] !== round[k]);
    if (changed.length === 0) return;
    const { name, effectiveFrom, managersPropose, proposeBy, budget } = input;
    await raiseVersion(tx, id, { name, effectiveFrom: dateKeyToUtc(effectiveFrom), managersPropose, proposeBy: proposeBy === null ? null : dateKeyToUtc(proposeBy), budgetEnc: sealBudget(id, budget) });
    // Whoever changes the frame may not approve it: excludedFromRound reads this row. That the budget changed, never what it is.
    await auditTx(tx, actor.id, "hr.pay_review_updated", "HrPayRound", id, { changed }, ipOf(actor));
  });
  return answer(actor, id);
}

/** Once a day at most. Each manager of somebody whose line is open. */
export async function askManagers(actor: HrPayActor, id: string, body: unknown): Promise<HrPayRoundView> {
  await assertHrmsModuleEnabled("pay");
  await payRoundStaff(actor, id);
  const { seen } = hrPayRoundSeenSchema.parse(body);
  const managers = await writePayRound(actor, id, seen, async (tx, sight) => {
    staffOnly(sight);
    const { round, settings } = sight;
    const today = dayKey(hrToday());
    if (!round.managersPropose || round.proposeBy === null || !settings.managersSeePay) throw payState("Managers do not propose in this pay review.");
    if (round.proposeBy < today) throw payState("The last day for proposals has passed. Choose a later one first.");
    if (round.askedAt !== null && hrChecklistToday(round.askedAt) === today) throw payAsked();
    const lines = await loadPayLines(tx, round, { decision: "OPEN" });
    const ids = [...new Set(lines.map((l) => l.managerId).filter((m): m is string => m !== null))];
    if (ids.length === 0) throw payState("No open line has a manager. Nobody can be asked.");
    await tx.hrPayRound.update({ where: { id }, data: { askedAt: new Date() }, select: { id: true } });
    await auditTx(tx, actor.id, "hr.pay_review_asked", "HrPayRound", id, { managers: ids.length }, ipOf(actor));
    return ids;
  });
  tellHrWork(managers, { category: "hr.pay_round", title: "Your proposals are needed", body: "A pay review is waiting for the proposals for your team. Open it to add them.", link: `/app/people/pay/reviews/${id}` });
  return answer(actor, id);
}

export async function cancelPayRound(actor: HrPayActor, id: string, body: unknown): Promise<HrPayRoundView> {
  await assertHrmsModuleEnabled("pay");
  await payRoundStaff(actor, id);
  const { seen } = hrPayRoundSeenSchema.parse(body);
  await writePayRound(actor, id, seen, async (tx, sight) => {
    staffOnly(sight);
    await raiseVersion(tx, id, { status: "CANCELLED", finishedAt: new Date() });
    await auditTx(tx, actor.id, "hr.pay_review_cancelled", "HrPayRound", id, undefined, ipOf(actor));
  });
  return answer(actor, id);
}

/* ---------- Sending it for approval ---------- */

function assertReady(lines: readonly PayLine[]): void {
  if (lines.some((l) => l.decision === "OPEN")) throw payLinesOpen("Some people are not decided yet. Decide every line first.");
  if (lines.some((l) => l.problem !== null)) throw payLinesOpen("Some lines have a problem. Refresh or change them first.");
  if (changesOf(lines).length === 0) throw payRoundEmpty("Nobody's pay changes here. There is nothing to approve.");
}

/**
 * Checked and frozen in two steps: the note about the budget is stored under the review's lock; then the request is made, whose first read
 * (the handler's readBefore) takes the same lock and refuses any other version. The request itself is what makes the review wait.
 * Whatever was saved between the two steps was not checked by the first: it is refused, never sent along.
 */
export async function submitPayRound(actor: HrPayActor, id: string, body: unknown): Promise<HrPayRoundView> {
  await assertHrmsModuleEnabled("pay");
  // Before the lines and the budget are looked at: neither refusal may tell somebody in the review about the totals.
  assertNoOwnLine(await payRoundStaff(actor, id));
  const { seen, overBudgetNote } = hrPayRoundSubmitSchema.parse(body);
  await writePayRound(actor, id, seen, async (tx, sight) => {
    staffOnly(sight);
    assertNoOwnLine(sight);
    const lines = await loadPayLines(tx, sight.round);
    assertReady(lines);
    const { over } = payRoundMoney(lines, sight.round.budget);
    if (over && overBudgetNote === "") throw payOverBudget();
    await tx.hrPayRound.update({ where: { id }, data: { overBudgetNoteEnc: over ? sealHrText("HrPayRound", id, "overBudgetNote", overBudgetNote) : null, submittedById: actor.id }, select: { id: true } });
  });
  const round = await loadPayRound(prisma, id);
  if (!round) throw payNotFound();
  if (round.version !== seen) throw payChanged();
  const lines = await loadPayLines(prisma, round);
  const excluded = await excludedFromRound(prisma, round, lines);
  // Nobody left: the engine refuses with HR_NO_ELIGIBLE_CHECKER, because the handler turns away everybody who is not listed.
  const approverIds = await payApproverIds([...excluded, actor.id]);
  await createHrChangeRequest({ ...actor, role: "" }, { kind: "PAY_ROUND", subjectUserId: HR_WORKSPACE_SUBJECT_ID, payload: { roundId: id, version: round.version, hash: hashOf(round, lines), approverIds }, reason: "Pay review" });
  return answer(actor, id);
}
