/**
 * A salary run: one month, or the final settlement of one person (settlements.ts), prepared by one person and approved by another.
 *
 *   NEW -> CALCULATING -> READY -> SENT -> APPROVED -> PAID, or DISCARDED from NEW and READY. "Send back" returns SENT to READY.
 *
 * Whoever had a hand in a run (`touchedIds`: started, worked out, sent, left somebody out, wrote a note, entered an item or decided a
 * correction it uses, accepted a tax claim it uses, or closed, put off or lowered a loan or recovery or rejected what somebody owed since the last approved run) can't approve it, nor can anybody with
 * something of their own in it but their usual pay, whatever rights or roles they hold later. The approver sends the fingerprint of the figures on
 * the screen; the figures are checked against their marks, and everything they were worked out from is read again under locks. No code
 * path changes a run after APPROVED but the two facts of its payment.
 */
import { randomUUID } from "node:crypto";
import type { HrSalaryRun, Prisma } from "@prisma/client";
import { HR_SALARY_TRIAL_TEXT, hrSalaryLeaveOutSchema, hrSalaryNoteSchema, hrSalaryRunCreateSchema, hrSalaryRunDecideSchema, hrSalaryRunPaidSchema, hrSalaryRunSendBackSchema, hrSalarySeenSchema, type HrSalaryRunState, type HrSalaryRunView } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { errorCodeOf } from "../../utils/error-code.js";
import { dateKeyToUtc } from "../../utils/recipient-time.js";
import { runInBackground } from "../../utils/run-in-background.js";
import { sameUserId } from "../hr-change/eligibility.js";
import { hrToday } from "../hr-positions/position-shared.js";
import { sendHrNotice } from "../hr-notice.js";
import { tellHrExpense } from "../hr-support/notices.js";
import { openHrText, sealHrText } from "../hr-support/seal.js";
import { payrollMonthLabel } from "../payroll-month-guard.service.js";
import { rupees, yearOfMonth, type AnyRuleEntry } from "../salary-tax/engine/index.js";
import { leavingStop, legalStop, taxYearNamed } from "../salary-tax/legal-gaps.js";
import { isSalaryApprovedByProfessional, loadLegalRules } from "../salary-tax/platform.js";
import { peopleWithRight, requireRight, salaryRunning } from "./access.js";
import { applyApproval, checkStoredResults, claimsOfBatches } from "./approval.js";
import { calculateRun, factsIfTrue, isCalculating, newSalt, openSalt } from "./calculate.js";
import { LONG, amountText, among, dayInWords, idList, markOf, salaryAudit, salaryChanged, salaryInvalid, salaryNotFound, salaryOwn, salaryState, salaryTransaction, taxYearStart, uniqueIds, type SalaryActor, type Tx } from "./core.js";
import { loadLockedMonth, MonthStop, openSums, type MonthFacts } from "./gather.js";
import { tellPayslipsReady } from "./payslips.js";
import { earlierLeftOut, HAD_A_HAND, LEFT_OUT_BEFORE, LEFT_OUT_HERE, ownConcern, runBlockers, runView, takenBackText } from "./run-views.js";
import { loadPayMonths, loadSetup } from "./setup.js";
import { settlementOf } from "./settlement-facts.js";

const RUN = "HrSalaryRun";
/** `about`: of a settlement, whose it is. null: a month. */
export type RunRow = HrSalaryRun & { about: string | null };
const FULL = { omit: { saltEnc: false, totalsEnc: false, sentBackReasonEnc: false } } as const;

/** Locked for the rest of the transaction. One's own settlement isn't there for anybody. */
export async function lockRun(tx: Tx, id: string, actor: SalaryActor): Promise<RunRow> {
  await tx.$queryRaw`SELECT id FROM \`HrSalaryRun\` WHERE id = ${id} FOR UPDATE`;
  const run = await tx.hrSalaryRun.findUnique({ where: { id }, ...FULL });
  if (run?.id !== id) throw salaryNotFound();
  const about = run.kind === "SETTLEMENT" ? (await settlementOf(tx, id)).userId : null;
  if (about !== null && sameUserId(about, actor.id)) throw salaryNotFound();
  return { ...run, about };
}
export const is = (run: RunRow, ...states: HrSalaryRunState[]) => (states as string[]).includes(run.state);
export function assertSeen(run: RunRow, seen: number): void {
  if (run.version !== seen) throw salaryChanged();
}
export const withHand = (run: RunRow, actor: SalaryActor) => uniqueIds([...idList(run.touchedIds), actor.id]);
export const write = (tx: Tx, run: RunRow, data: Prisma.HrSalaryRunUpdateInput) => tx.hrSalaryRun.update({ where: { id: run.id }, data: { ...data, version: { increment: 1 } }, select: { id: true } });
/** Every line of a settlement names its person, so that they don't read about themselves. */
export const note = (tx: Tx, actor: SalaryActor, action: string, run: Pick<RunRow, "id" | "month" | "about">, meta: Record<string, unknown> = {}) =>
  salaryAudit(tx, actor, action, run.about === null ? RUN : "HrSalarySettlement", run.id, { month: run.month, ...meta, subjectUserId: run.about });
/** Before the facts are read again for an approval, of a month as of a settlement: of the two, one waits and then sees the other. Every run needs these entries. */
const lockPayers = (tx: Tx) => tx.$queryRaw`SELECT id FROM \`HrSalaryEntry\` WHERE kind = 'POLICY' AND subject = 'WORKED_OUT_BY' ORDER BY id FOR UPDATE`;

const CLOSED: HrSalaryRunState[] = ["APPROVED", "PAID"];

/* ---------- Start and work out ---------- */

export async function startSalaryRun(actor: SalaryActor, body: unknown): Promise<HrSalaryRunView> {
  await requireRight(actor, "prepare");
  const { month } = hrSalaryRunCreateSchema.parse(body);
  const there = await prisma.hrSalaryRun.findUnique({ where: { liveKey: month } });
  // The same request again.
  if (there?.state === "NEW" && sameUserId(there.startedById, actor.id)) return runView(actor, there.id);
  if (there) throw salaryState("There is a salary run for this month already.");
  try {
    await loadLockedMonth(prisma, month);
  } catch (error) {
    if (error instanceof MonthStop) throw salaryState(error.message);
    throw error;
  }
  const setup = await loadSetup(prisma, month);
  if (setup.waiting("POLICY", "WORKED_OUT_BY") || setup.policy("WORKED_OUT_BY")?.by !== "OWN") throw salaryState("The set-up doesn't say, approved, that this month is worked out here.");
  const legal = legalStop(await loadLegalRules(), month, await loadPayMonths(prisma));
  if (legal !== null) throw salaryState(legal);
  const trial = !(await isSalaryApprovedByProfessional());
  const id = randomUUID();
  await salaryTransaction(async (tx) => {
    if ((await tx.hrSalaryRun.count({ where: { kind: "MONTH", month: { gte: month }, state: { in: CLOSED } } })) > 0) throw salaryState("This month or a later one is approved already. A change of an old month is a correction.");
    if ((await earlierLeftOut(tx, month)).some((e) => among(e.leftOut.map((l) => l.userId), actor.id))) throw salaryOwn("An earlier run of this month left you out, so another person has to begin it again.");
    await tx.hrSalaryRun.create({ data: { id, month, liveKey: month, state: "NEW", trial, saltEnc: newSalt(id), touchedIds: [actor.id], payBy: [], ruleIds: [], startedById: actor.id }, select: { id: true } });
    await note(tx, actor, "run_started", { id, month, about: null }, { trial });
  }, salaryState("There is a salary run for this month already."));
  return runView(actor, id);
}

/** Answers at once; the work goes on in the background. */
export async function calculateSalaryRun(actor: SalaryActor, id: string, body: unknown): Promise<HrSalaryRunView> {
  await requireRight(actor, "prepare");
  const { seen } = hrSalarySeenSchema.parse(body);
  const calcId = randomUUID();
  const [rules, paid] = [await loadLegalRules(), await loadPayMonths(prisma)];
  const started = await salaryTransaction(async (tx) => {
    const run = await lockRun(tx, id, actor);
    // The same request again, or two people at once: one calculation.
    if (isCalculating(run)) return null;
    if (!is(run, "NEW", "READY", "CALCULATING")) throw salaryState(is(run, "SENT") ? "This run waits for approval. Send it back first." : "This run can't be worked out any more.");
    assertSeen(run, seen);
    const legal = run.about === null ? legalStop(rules, run.month, paid) : leavingStop(rules, (await settlementOf(tx, id)).lastDay);
    if (legal !== null) throw salaryState(legal);
    await write(tx, run, { state: "CALCULATING", pendingCalcId: calcId, heartbeatAt: new Date(), done: 0, total: 0, stopped: null, touchedIds: withHand(run, actor) });
    await note(tx, actor, "run_calculated", run);
    return run;
  });
  if (started) runInBackground(calculateRun(started, calcId), "hr-salary calculate");
  return runView(actor, id);
}

/* ---------- Send, approve, send back ---------- */

/** `what`: "waits for your approval". A settlement is not named: whose it is stands on its page. */
const tell = async (people: ReadonlyArray<{ id: string; name: string }>, run: Pick<RunRow, "id" | "month" | "about">, what: string, body: string) => {
  const [name, page] = run.about === null ? ["A salary run", "runs"] : ["A final settlement", "settlements"];
  for (const p of people) {
    await sendHrNotice("hr.salary", p, { title: `${name} ${what}: ${payrollMonthLabel(run.month)}`, body, link: `/app/people/salary/${page}/${run.id}`, email: true }).catch((e: unknown) => console.error(`[hr-salary] a notice failed: ${errorCodeOf(e)}`));
  }
};
const personNamed = async (id: string | null) => (id === null ? [] : prisma.user.findMany({ where: { id, status: "ACTIVE", deletedAt: null }, select: { id: true, name: true } }));

export async function sendSalaryRun(actor: SalaryActor, id: string, body: unknown): Promise<HrSalaryRunView> {
  await requireRight(actor, "prepare");
  const { seen, fingerprint } = hrSalaryRunDecideSchema.parse(body);
  const outcome = await salaryTransaction(async (tx) => {
    const run = await lockRun(tx, id, actor);
    if (is(run, "SENT") && run.sentById !== null && sameUserId(run.sentById, actor.id) && run.fingerprint === fingerprint) return null;
    if (!is(run, "READY")) throw salaryState("Only a run that is worked out can be sent.");
    assertSeen(run, seen);
    if (run.fingerprint !== fingerprint) throw salaryChanged();
    if (run.trial) throw salaryState(HR_SALARY_TRIAL_TEXT);
    if ((await factsIfTrue(tx, run)) === null) {
      await write(tx, run, { outOfDate: true });
      return "OUT_OF_DATE" as const;
    }
    const blockers = await runBlockers(tx, run, actor.id);
    if (blockers.length > 0) throw salaryState(blockers[0]);
    await write(tx, run, { state: "SENT", sentById: actor.id, sentAt: new Date(), sentBackReasonEnc: null, touchedIds: withHand(run, actor) });
    await note(tx, actor, "run_sent", run, { people: run.total });
    return run;
  }, undefined, LONG);
  if (outcome === "OUT_OF_DATE") throw outOfDate();
  if (outcome) {
    const run = outcome;
    runInBackground(
      peopleWithRight("approve").then((all) => tell(all.filter((p) => !among([...idList(run.touchedIds), actor.id], p.id)), run, "waits for your approval", "Open it, check the list of unusual changes, then approve it or send it back.")),
      "hr-salary notice"
    );
  }
  return runView(actor, id);
}
const outOfDate = () => salaryState("Something this run was worked out with has changed. Work it out again.");

/** Called when everything the run uses is locked. Something in the way refuses with its reason; other facts answer null. */
async function stillRight(tx: Tx, run: RunRow, actor: SalaryActor): Promise<MonthFacts | null> {
  const facts = await factsIfTrue(tx, run);
  if (facts === null) return null;
  const blockers = await runBlockers(tx, run, actor.id);
  if (blockers.length > 0) throw salaryState(blockers[0]);
  return facts;
}

/** Approves exactly the figures the approver has on the screen. */
export async function approveSalaryRun(actor: SalaryActor, id: string, body: unknown): Promise<HrSalaryRunView> {
  await requireRight(actor, "approve");
  const { seen, fingerprint } = hrSalaryRunDecideSchema.parse(body);
  const outcome = await salaryTransaction(async (tx) => {
    const run = await lockRun(tx, id, actor);
    if (is(run, "APPROVED") && run.approvedById !== null && sameUserId(run.approvedById, actor.id) && run.fingerprint === fingerprint) return null;
    if (!is(run, "SENT")) throw salaryState("This run doesn't wait for approval.");
    if (among(uniqueIds([...idList(run.touchedIds), run.startedById, ...(run.sentById === null ? [] : [run.sentById])]), actor.id)) throw salaryOwn(HAD_A_HAND);
    const own = await ownConcern(tx, run, actor.id);
    if (own !== null) throw salaryOwn(own);
    assertSeen(run, seen);
    if (run.fingerprint !== fingerprint) throw salaryChanged();
    if (run.trial || !(await isSalaryApprovedByProfessional())) throw salaryState(HR_SALARY_TRIAL_TEXT);
    await lockPayers(tx);
    const settlement = run.about === null ? null : await settlementOf(tx, id);
    if (settlement) await tx.$queryRaw`SELECT id FROM \`HrExit\` WHERE id = ${settlement.exitId} FOR UPDATE`;
    const uses = await checkStoredResults(tx, run, openSalt(run));
    // Items, corrections and claims are locked by applyApproval's first step; only then is everything read again.
    const factsAt = uses && (await applyApproval(tx, run, uses, () => stillRight(tx, run, actor)));
    if (factsAt === null) {
      await write(tx, run, { state: "READY", outOfDate: true });
      await note(tx, actor, "run_refused", run, { reason: uses === null ? "MARK" : "OUT_OF_DATE" });
      return "OUT_OF_DATE" as const;
    }
    await write(tx, run, { state: "APPROVED", approvedById: actor.id, approvedAt: new Date(), factsAt });
    // The exit reminds of the day by law from now on, instead of the one its own settings gave.
    if (settlement) await tx.hrExit.update({ where: { id: settlement.exitId }, data: { fnfDueOn: dateKeyToUtc(settlement.wagesDueOn!), fnfRemindedOn: null, settlementVersion: { increment: 1 } }, select: { id: true } });
    await note(tx, actor, "run_approved", run, { people: run.total, sentById: run.sentById, snapshotVersion: run.snapshotVersion });
    return run;
  }, undefined, LONG);
  if (outcome === "OUT_OF_DATE") throw outOfDate();
  if (outcome) runInBackground(personNamed(outcome.sentById).then((p) => tell(p, outcome, "is approved", "It can be paid now. Record the day and the reference after paying.")), "hr-salary notice");
  if (outcome) runInBackground(tellPayslipsReady(outcome), "hr-salary payslips");
  return runView(actor, id);
}

/** By an approver, or by somebody who prepares: then it is taken back. */
export async function sendBackSalaryRun(actor: SalaryActor, id: string, body: unknown): Promise<HrSalaryRunView> {
  await requireRight(actor, "approve", "prepare");
  const { seen, reason } = hrSalaryRunSendBackSchema.parse(body);
  const run = await salaryTransaction(async (tx) => {
    const now = await lockRun(tx, id, actor);
    if (!is(now, "SENT")) throw salaryState("This run doesn't wait for approval.");
    assertSeen(now, seen);
    await write(tx, now, { state: "READY", sentBackReasonEnc: sealHrText(RUN, now.id, "sentBackReason", reason) });
    await note(tx, actor, "run_sent_back", now);
    return now;
  });
  if (run.sentById !== null && !sameUserId(run.sentById, actor.id)) runInBackground(personNamed(run.sentById).then((p) => tell(p, run, "was sent back", "Open it to read why.")), "hr-salary notice");
  return runView(actor, id);
}

/* ---------- Paid, thrown away ---------- */

/**
 * A run was worked out for a payment in one month. A payment in another tax year can move the tax of the whole run into that year, so it is
 * not recorded with these figures. `planned`: the month it was worked out for, and of a settlement the month this part of it is due, which the
 * approver has seen. `null`: the year stays the same.
 */
export async function otherTaxYear(tx: Tx, run: RunRow, planned: string, paidOn: string, legal: readonly AnyRuleEntry[]): Promise<string | null> {
  const paid = paidOn.slice(0, 7);
  if (yearOfMonth(paid) === yearOfMonth(planned)) return null;
  const one = await tx.hrSalaryResult.findFirst({ where: { calcId: run.calcId ?? "", state: "OK", erasedAt: null }, orderBy: { id: "asc" }, omit: { sumsEnc: false } });
  const counted = (one && openSums(one)?.taxYear) ?? taxYearStart(run.month);
  const now = taxYearNamed(legal, run.month, paid);
  if (now === counted) return null;
  const unsaid = now === null ? " No approved legal rule says which tax year its tax belongs to then." : "";
  return `This salary was worked out for a payment in ${payrollMonthLabel(planned)}, and ${dayInWords(paidOn)} lies in another tax year.${unsaid} Check the day. If the money really went out then, don't record it here: a payroll professional has to say how the tax of the two years is put right.`;
}
async function plannedMonth(tx: Tx, run: RunRow): Promise<string> {
  const [day] = run.payBy as unknown as Array<{ day: string }>;
  return day?.day.slice(0, 7) ?? (await loadPayMonths(tx))(run.month);
}
/** The payment was made outside the program. Its expense batches are paid with it. */
export async function markSalaryRunPaid(actor: SalaryActor, id: string, body: unknown): Promise<HrSalaryRunView> {
  await requireRight(actor, "prepare", "approve");
  const { seen, paidOn, reference } = hrSalaryRunPaidSchema.parse(body);
  if (paidOn > hrToday().toISOString().slice(0, 10)) throw salaryInvalid("The day it was paid can't be in the future.");
  const legal = await loadLegalRules();
  const claims = await salaryTransaction(async (tx) => {
    const batches = await tx.hrExpenseBatch.findMany({ where: { salaryRunId: id }, select: { id: true } });
    const paid = await claimsOfBatches(tx, batches.map((b) => b.id));
    const run = await lockRun(tx, id, actor);
    if (run.about !== null) throw salaryState("A final settlement has two payments. Record each of them on its page.");
    if (is(run, "PAID") && run.paidOn === paidOn && run.reference === reference) return [];
    if (!is(run, "APPROVED")) throw salaryState("Only an approved run can be paid.");
    assertSeen(run, seen);
    if (paidOn < run.month) throw salaryInvalid("The day it was paid lies before the month.");
    const otherYear = await otherTaxYear(tx, run, await plannedMonth(tx, run), paidOn, legal);
    if (otherYear !== null) throw salaryState(otherYear);
    await write(tx, run, { state: "PAID", paidOn, reference, paidById: actor.id });
    await tx.hrExpenseClaim.updateMany({ where: { id: { in: paid.map((c) => c.id) } }, data: { status: "PAID", paidAt: new Date(), version: { increment: 1 } } });
    await tx.hrExpenseBatch.updateMany({ where: { salaryRunId: id, status: "OPEN" }, data: { status: "PAID", paidOn: new Date(`${paidOn}T00:00:00.000Z`), reference, paidById: actor.id } });
    await note(tx, actor, "run_paid", run, { paidOn });
    return paid;
  }, undefined, LONG);
  for (const c of claims) tellHrExpense(c.personId, c, "PAID");
  return runView(actor, id);
}

/** Before it was sent. Its figures are deleted; the month can be started again. Who was left out and why stays for the approver of the next one, so nobody they concern can do it. */
export async function discardSalaryRun(actor: SalaryActor, id: string, body: unknown): Promise<HrSalaryRunView> {
  await requireRight(actor, "prepare");
  const { seen } = hrSalarySeenSchema.parse(body);
  await salaryTransaction(async (tx) => {
    const run = await lockRun(tx, id, actor);
    if (is(run, "DISCARDED")) return;
    if (isCalculating(run)) throw salaryRunning();
    if (!is(run, "NEW", "READY", "CALCULATING")) throw salaryState("Only a run that was not sent can be thrown away.");
    assertSeen(run, seen);
    if ((await tx.hrSalaryNote.count({ where: { runId: id, userId: actor.id, OR: [{ code: "LEAVE_OUT" }, { code: { startsWith: LEFT_OUT_BEFORE } }] } })) > 0) throw salaryOwn(LEFT_OUT_HERE);
    await write(tx, run, { state: "DISCARDED", discardedById: actor.id, discardedAt: new Date(), liveKey: null, pendingCalcId: null, heartbeatAt: null, calcId: null, fingerprint: null, totalsEnc: null, sentBackReasonEnc: null });
    // The exit is free for another settlement, and the reasons go with the figures.
    if (run.about !== null) await tx.hrSalarySettlement.update({ where: { id }, data: { liveKey: null, decisionsEnc: null, wagesDueOn: null, gratuityDueOn: null }, select: { id: true } });
    await tx.hrSalaryResult.deleteMany({ where: { runId: id } });
    await tx.hrSalaryNote.deleteMany({ where: { runId: id, NOT: [{ code: "LEAVE_OUT" }, { code: { startsWith: LEFT_OUT_BEFORE } }] } });
    await note(tx, actor, "run_discarded", run);
  }, undefined, LONG);
  return runView(actor, id);
}

/* ---------- Notes ---------- */

/** The run, locked, for a note: worked out, not sent, and as it was seen. */
async function runForNote(tx: Tx, actor: SalaryActor, id: string, seen: number, code: string): Promise<RunRow> {
  const run = await lockRun(tx, id, actor);
  if (run.about !== null && code === "LEAVE_OUT") throw salaryState("Nobody can be left out of their own settlement. Throw it away instead.");
  if (isCalculating(run)) throw salaryRunning();
  if (!is(run, "READY")) throw salaryState("Notes belong to a run that is worked out and not sent.");
  assertSeen(run, seen);
  return run;
}
const NOT_ONES_OWN = "Nobody writes about their own pay. Another person has to do it.";
/** The provider's amount is not stored: only a mark that nobody can read, over it and the result it was compared with. */
export const comparedMark = (salt: string, mac: string, provider: string): string => markOf(salt, ["COMPARED", mac, amountText(rupees(provider))]);
/** A reason for leaving somebody out that is changed or taken back: the approver still reads it, with who did that and when. `next`: the new one. */
async function keepLeftOut(tx: Tx, actor: SalaryActor, runId: string, userId: string, next: string): Promise<void> {
  const old = await tx.hrSalaryNote.findUnique({ where: { runId_userId_code: { runId, userId, code: "LEAVE_OUT" } }, omit: { noteEnc: false } });
  const reason = old && openHrText("HrSalaryNote", old.id, "note", old.noteEnc);
  if (old === null || reason === null || reason === next) return;
  const id = randomUUID();
  const text = takenBackText({ reason, replacedById: actor.id, replacedAt: new Date().toISOString() });
  await tx.hrSalaryNote.create({ data: { id, runId, userId: old.userId, code: `${LEFT_OUT_BEFORE}${id.slice(0, 13)}`, noteEnc: sealHrText("HrSalaryNote", id, "note", text), createdById: old.createdById, createdAt: old.updatedAt }, select: { id: true } });
}
async function putNote(tx: Tx, actor: SalaryActor, runId: string, result: { userId: string; mac: string }, code: string, text: string): Promise<void> {
  const where = { runId_userId_code: { runId, userId: result.userId, code } };
  const noteId = (await tx.hrSalaryNote.findUnique({ where, select: { id: true } }))?.id ?? randomUUID();
  const data = { mac: result.mac, noteEnc: sealHrText("HrSalaryNote", noteId, "note", text), createdById: actor.id };
  await tx.hrSalaryNote.upsert({ where, create: { id: noteId, runId, userId: result.userId, code, ...data }, update: data, select: { id: true } });
}

/** Several people at once, with one reason. All or nobody. They are out of the figures once the run is worked out again. */
export async function leaveOutSalaryPeople(actor: SalaryActor, id: string, body: unknown): Promise<HrSalaryRunView> {
  await requireRight(actor, "prepare");
  const { seen, userIds, note: reason } = hrSalaryLeaveOutSchema.parse(body);
  if (among(userIds, actor.id)) throw salaryOwn(NOT_ONES_OWN);
  await salaryTransaction(async (tx) => {
    const run = await runForNote(tx, actor, id, seen, "LEAVE_OUT");
    const results = new Map((await tx.hrSalaryResult.findMany({ where: { calcId: run.calcId ?? "", userId: { in: userIds } }, select: { userId: true, mac: true } })).map((r) => [r.userId, r]));
    for (const userId of userIds) {
      const result = results.get(userId);
      if (!result) throw salaryNotFound();
      await keepLeftOut(tx, actor, id, userId, reason);
      await putNote(tx, actor, id, result, "LEAVE_OUT", reason);
    }
    await write(tx, run, { touchedIds: withHand(run, actor), outOfDate: true });
    // Each line names its person. The entity is the run, as for one note.
    for (const userId of userIds) await salaryAudit(tx, actor, "note_saved", "HrSalaryNote", run.id, { month: run.month, subjectUserId: userId, code: "LEAVE_OUT", removed: false });
  }, undefined, LONG);
  return runView(actor, id);
}
/** Leaves a person out with a reason, explains an unusual change, or a difference to the provider's figure. An empty note takes it back. */
export async function noteSalaryPerson(actor: SalaryActor, id: string, userId: string, body: unknown): Promise<HrSalaryRunView> {
  await requireRight(actor, "prepare");
  const input = hrSalaryNoteSchema.parse(body);
  await salaryTransaction(async (tx) => {
    const run = await runForNote(tx, actor, id, input.seen, input.code);
    const result = await tx.hrSalaryResult.findFirst({ where: { calcId: run.calcId ?? "", userId }, select: { id: true, userId: true, mac: true } });
    if (result?.userId !== userId) throw salaryNotFound();
    if (sameUserId(userId, actor.id)) throw salaryOwn(NOT_ONES_OWN);
    const where = { runId: id, userId, code: input.code };
    if (input.code === "LEAVE_OUT") await keepLeftOut(tx, actor, id, userId, input.note);
    if (input.note !== "") await putNote(tx, actor, id, input.provider === undefined ? result : { ...result, mac: comparedMark(openSalt(run), result.mac, input.provider) }, input.code, input.note);
    else await tx.hrSalaryNote.deleteMany({ where });
    await write(tx, run, { touchedIds: withHand(run, actor), ...(input.code === "LEAVE_OUT" ? { outOfDate: true } : {}) });
    await salaryAudit(tx, actor, "note_saved", "HrSalaryNote", run.id, { month: run.month, subjectUserId: userId, code: input.code, removed: input.note === "" });
  });
  return runView(actor, id);
}
