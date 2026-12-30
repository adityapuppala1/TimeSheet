/** A run as its readers see it: state, totals, who is refused or left out, what is unusual, and what is in the way. */
import type { HrSalaryRun } from "@prisma/client";
import {
  HR_SALARY_APPROVAL_ENDED,
  HR_SALARY_OLD_TRIAL_TEXT,
  HR_SALARY_PAGE,
  HR_SALARY_TRIAL_TEXT,
  hrSalaryPeopleQuerySchema,
  type HrSalaryClosed,
  type HrSalaryFlag,
  type HrSalaryResultState,
  type HrSalaryResultView,
  type HrSalaryRunPerson,
  type HrSalaryRunRow,
  type HrSalaryRunState,
  type HrSalaryRunView,
  type HrSalaryTotals,
  type HrSalaryUnusual
} from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { recordHrRecordView } from "../hr-access-report/record-views.js";
import { sameUserId } from "../hr-change/eligibility.js";
import { hrOrgPersonOf, loadHrOrgPeople } from "../hr-organisation/org-shared.js";
import { openHrText } from "../hr-support/seal.js";
import { payrollMonthLabel } from "../payroll-month-guard.service.js";
import { leavingStop, legalStop } from "../salary-tax/legal-gaps.js";
import { isSalaryApprovedByProfessional, legalRulesById, loadLegalRules, notCheckedText } from "../salary-tax/platform.js";
import { getSalarySettings, hasRight, requireReader } from "./access.js";
import { isCalculating } from "./calculate.js";
import { amountText, among, idList, pageOf, salaryAudit, salaryNotFound, uniqueIds, unpack, type SalaryActor, type Tx } from "./core.js";
import { closingsOfRun, openClosings, undecidedCorrections } from "./corrections-shared.js";
import { eachResult, openExpenseBatches, openSums, type PersonFacts, type ResultSums } from "./gather.js";
import { figuresOf, hasPayslip, openRefusal, openStored } from "./result.js";
import { settledIn } from "./settled.js";
import { attendanceGaps } from "./settled-attendance.js";
import { loadPayMonths } from "./setup.js";
import { settlementOf } from "./settlement-facts.js";
import { datesInWords, lineLabel, shareOf } from "./words.js";

type People = Awaited<ReturnType<typeof loadHrOrgPeople>>;
const SHOWN = 200;

/** A calculation whose server stopped leaves the run as it was before. */
export function runStateOf(run: Pick<HrSalaryRun, "state" | "heartbeatAt" | "calcId">): HrSalaryRunState {
  if (run.state !== "CALCULATING" || isCalculating(run)) return run.state as HrSalaryRunState;
  return run.calcId === null ? "NEW" : "READY";
}
const isClosed = (run: Pick<HrSalaryRun, "state">) => run.state === "APPROVED" || run.state === "PAID";
/**
 * What a run says about the check by a professional. A run that is approved keeps what it was when it was approved: a trial can't be
 * approved, so taking the approval back later makes none of it. Before that it is what holds now.
 */
export function standingOf(run: Pick<HrSalaryRun, "state" | "trial">, approvedNow: boolean): { notChecked: string | null; approvalEnded: string | null } {
  if (!isClosed(run)) return { notChecked: notCheckedText(approvedNow && !run.trial), approvalEnded: null };
  return { notChecked: notCheckedText(!run.trial), approvalEnded: run.trial || approvedNow ? null : HR_SALARY_APPROVAL_ENDED };
}
/** Of several approved months together. Without one it is what holds now. */
export function standingOfRuns(runs: ReadonlyArray<Pick<HrSalaryRun, "state" | "trial">>, approvedNow: boolean): { notChecked: string | null; approvalEnded: string | null } {
  if (runs.length === 0) return { notChecked: notCheckedText(approvedNow), approvalEnded: null };
  const each = runs.map((r) => standingOf(r, approvedNow));
  return { notChecked: each.find((s) => s.notChecked)?.notChecked ?? null, approvalEnded: each.find((s) => s.approvalEnded)?.approvalEnded ?? null };
}
function rowOf(run: HrSalaryRun, people: People, approvedNow: boolean): HrSalaryRunRow {
  return {
    id: run.id,
    kind: run.kind as HrSalaryRunRow["kind"],
    month: run.month,
    state: runStateOf(run),
    trial: run.trial,
    ...standingOf(run, approvedNow),
    seen: run.version,
    done: run.done,
    total: run.total,
    startedBy: hrOrgPersonOf(people, run.startedById),
    sentBy: hrOrgPersonOf(people, run.sentById),
    approvedBy: hrOrgPersonOf(people, run.approvedById),
    approvedAt: run.approvedAt?.toISOString() ?? null,
    paidOn: run.paidOn,
    payBy: run.payBy as unknown as HrSalaryRunRow["payBy"]
  };
}
/** Months only. The settlements have a list of their own. */
export async function listSalaryRuns(actor: SalaryActor): Promise<{ items: HrSalaryRunRow[] }> {
  await requireReader(actor);
  const runs = await prisma.hrSalaryRun.findMany({ where: { kind: "MONTH", state: { not: "DISCARDED" } }, orderBy: { month: "desc" }, take: SHOWN });
  const [people, approved] = await Promise.all([loadHrOrgPeople(prisma, runs.flatMap((r) => [r.startedById, r.sentById, r.approvedById])), isSalaryApprovedByProfessional()]);
  return { items: runs.map((r) => rowOf(r as HrSalaryRun, people, approved)) };
}

/* ---------- What the results say ---------- */

type Waits = "OUT" | "BACK" | null;
interface Digest {
  counts: Record<HrSalaryResultState, number>;
  refused: Array<{ userId: string; code: string; reason: string }>;
  leftOut: Array<{ userId: string; waits: Waits }>;
  unusual: Array<{ userId: string; flag: HrSalaryFlag; reasons: string[]; detail?: string; exitId?: string | null; mac: string }>;
}
type DigestRow = Parameters<typeof openSums>[0] & Parameters<typeof openRefusal>[0] & { userId: string; state: string; refusalCode: string | null; mac: string };
/** Null: left out in the figures already. Undefined: not left out at all. */
function waitsOf(state: string, noted: boolean, closed: boolean): Waits | undefined {
  // Nothing waits in an approved month, and erasing a person takes the note but not the result.
  if (closed) return state === "LEFT_OUT" ? null : undefined;
  if (state !== "LEFT_OUT") return noted ? "OUT" : undefined;
  return noted ? null : "BACK";
}
function digestRow(out: Digest, r: DigestRow, noted: boolean, closed: boolean): void {
  const waits = waitsOf(r.state, noted, closed);
  if (waits !== undefined) {
    if (waits !== "BACK") out.counts.LEFT_OUT += 1;
    out.leftOut.push({ userId: r.userId, waits });
    return;
  }
  out.counts[r.state as HrSalaryResultState] += 1;
  if (r.state === "REFUSED") out.refused.push({ userId: r.userId, code: r.refusalCode ?? "", reason: openRefusal(r) });
  else for (const f of openSums(r)?.flags ?? []) out.unusual.push({ userId: r.userId, flag: f.flag as HrSalaryFlag, reasons: f.reasons, ...(f.detail === undefined ? {} : { detail: f.detail }), ...(f.exitId === undefined ? {} : { exitId: f.exitId }), mac: r.mac });
}
/** With the notes: whoever was left out or put back since the figures were worked out counts as they will, so that a step shows its effect at once. */
async function digestOf(db: Tx, { calcId, state }: Pick<HrSalaryRun, "calcId" | "state">, notes: Notes): Promise<Digest> {
  const closed = state === "APPROVED" || state === "PAID";
  const out: Digest = { counts: { OK: 0, REFUSED: 0, LEFT_OUT: 0 }, refused: [], leftOut: [], unusual: [] };
  if (calcId === null) return out;
  await eachResult(db, calcId, { sumsEnc: false, refusalEnc: false }, (rows) => {
    for (const r of rows) digestRow(out, r, notes.get(r.userId, "LEAVE_OUT") !== undefined, closed);
  });
  return out;
}
interface Notes {
  /** By person and code: the text, and the result it was written for. */
  get(userId: string, code: string): { text: string; mac: string } | undefined;
  /** Is this person left out, or were they before somebody took it back? */
  concerns(userId: string): boolean;
}
/** The code of a reason for leaving somebody out that was changed or taken back. An id follows, so that each one stays. */
export const LEFT_OUT_BEFORE = "LEFT_OUT_BEFORE:";
interface TakenBack {
  reason: string;
  replacedById: string;
  replacedAt: string;
}
/** What `noteEnc` of such a note holds. */
export const takenBackText = (t: TakenBack): string => JSON.stringify(t);
async function notesOf(db: Tx, runId: string): Promise<Notes> {
  const rows = await db.hrSalaryNote.findMany({ where: { runId }, omit: { noteEnc: false } });
  const all = new Map(rows.map((n) => [`${n.userId}|${n.code}`, { text: openHrText("HrSalaryNote", n.id, "note", n.noteEnc) ?? "", mac: n.mac }]));
  const named = rows.filter((n) => n.code === "LEAVE_OUT" || n.code.startsWith(LEFT_OUT_BEFORE)).map((n) => n.userId);
  return { get: (userId, code) => all.get(`${userId}|${code}`), concerns: (userId) => among(named, userId) };
}
/** A note counts for the very figures it was written for. */
const noteFor = (notes: Notes, u: { userId: string; flag: string; mac: string }): string | null => {
  const n = notes.get(u.userId, u.flag);
  return n?.mac === u.mac ? n.text : null;
};

/** People with a claim in a batch this salary should pay who are not paid by the run. */
async function strandedExpenses(db: Tx, run: HrSalaryRun): Promise<string[]> {
  const batches = await openExpenseBatches(db, run.month);
  if (batches.length === 0) return [];
  const links = await db.hrExpenseBatchClaim.findMany({ where: { batchId: { in: batches.map((b) => b.id) }, liveKey: { not: null } }, select: { claimId: true } });
  const owners = uniqueIds((await db.hrExpenseClaim.findMany({ where: { id: { in: links.map((l) => l.claimId) } }, select: { personId: true } })).map((c) => c.personId));
  const paid = new Set((await db.hrSalaryResult.findMany({ where: { calcId: run.calcId ?? "", state: "OK", userId: { in: owners } }, select: { userId: true } })).map((r) => r.userId));
  return owners.filter((id) => !paid.has(id));
}

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
async function namesOf(db: Tx, ids: Iterable<string>): Promise<Map<string, string>> {
  return new Map((await db.user.findMany({ where: { id: { in: [...new Set(ids)] } }, select: { id: true, name: true } })).map((u) => [u.id, u.name]));
}
const NAMED = 5;
/** ": Asha Rao, Ben Paul and 3 more". The reader is counted and never named: what is odd about their own pay is for somebody else. */
function named(ids: readonly string[], names: ReadonlyMap<string, string>, readerId: string): string {
  const all = uniqueIds(ids);
  const shown = all.filter((id) => !sameUserId(id, readerId)).map((id) => names.get(id) ?? "Former user").sort((a, b) => a.localeCompare(b)).slice(0, NAMED);
  if (shown.length === 0) return "";
  const more = all.length > shown.length ? ` and ${all.length - shown.length} more` : "";
  return `: ${shown.join(", ")}${more}`;
}
/** People whose settlement would hold a day this run pays, and that nobody has finished: approved first, it leaves them out. */
async function unsettledPeople(db: Tx, month: string): Promise<string[]> {
  const rows = await db.hrSalarySettlement.findMany({ where: { liveKey: { not: null }, lastDay: { lte: `${month}-31` } }, select: { id: true, userId: true } });
  const open = new Set((await db.hrSalaryRun.findMany({ where: { id: { in: rows.map((r) => r.id) }, state: { notIn: ["APPROVED", "PAID", "DISCARDED"] } }, select: { id: true } })).map((r) => r.id));
  return rows.filter((r) => open.has(r.id)).map((r) => r.userId);
}
/** What only a month has to wait for. */
async function blockersOfMonth(db: Tx, run: HrSalaryRun, readerId: string): Promise<string[]> {
  const [stranded, unsettled, earlier] = await Promise.all([strandedExpenses(db, run), unsettledPeople(db, run.month), db.hrSalaryRun.findFirst({ where: { kind: "MONTH", month: { lt: run.month }, liveKey: { not: null }, state: { notIn: ["APPROVED", "PAID"] } }, orderBy: { month: "asc" }, select: { month: true } })]);
  const names = await namesOf(db, [...stranded, ...unsettled]);
  return [
    ...(stranded.length > 0 ? [`${count(stranded.length, "person", "people")} with expenses in a batch for this month ${stranded.length === 1 ? "is" : "are"} not paid by this run${named(stranded, names, readerId)}. Cancel the batch and make another without them.`] : []),
    ...(unsettled.length > 0 ? [`${count(unsettled.length, "final settlement is", "final settlements are")} not finished${named(unsettled, names, readerId)}. Approve each or throw it away first, so that nobody is paid twice.`] : []),
    ...(earlier ? [`The run of ${payrollMonthLabel(earlier.month)} is still open. Approve it or throw it away first.`] : [])
  ];
}
/** The people nothing could be worked out for, and nobody at all. */
function blockersOfCounts(run: HrSalaryRun, { counts }: Digest, who: string): string[] {
  if (run.kind === "SETTLEMENT") return counts.OK === 0 ? ["The settlement could not be worked out. Solve what is named, then work it out again."] : [];
  return [
    ...(counts.REFUSED > 0 ? [`${count(counts.REFUSED, "person", "people")} could not be worked out${who}. Solve each, or leave them out with a reason.`] : []),
    ...(counts.OK === 0 ? ["Nobody would be paid by this run."] : [])
  ];
}
/** Flags without a reason that say in a blocker of their own what to do. */
const OWN_SENTENCE: ReadonlySet<HrSalaryFlag> = new Set(["LEAVER_REST", "NOT_SETTLED", "SETTLED_BY_HAND", "PAID_AFTER_SETTLEMENT", "EARLIER_NOT_SETTLED"]);
/** Why it can't be sent or approved, the most important first. It names people, never an amount. */
async function blockersOf(db: Tx, run: HrSalaryRun, d: Digest, notes: Notes, readerId: string, approvedNow: boolean): Promise<string[]> {
  const unexplained = d.unusual.filter((u) => u.reasons.length === 0 && noteFor(notes, u) === null);
  const rest = unexplained.filter((u) => u.flag === "LEAVER_REST").map((u) => u.userId);
  const [unsettled, noExit] = [false, true].map((without) => unexplained.filter((u) => u.flag === "NOT_SETTLED" && (u.detail !== undefined) === without).map((u) => u.userId));
  const [byHand, back, earlier] = (["SETTLED_BY_HAND", "PAID_AFTER_SETTLEMENT", "EARLIER_NOT_SETTLED"] as const).map((flag) => unexplained.filter((u) => u.flag === flag));
  const open = unexplained.filter((u) => !OWN_SENTENCE.has(u.flag)).map((u) => u.userId);
  const names = await namesOf(db, [...d.refused.map((r) => r.userId), ...unsettled, ...noExit, ...[...byHand, ...back, ...earlier].map((u) => u.userId), ...rest, ...open]);
  const withDays = (list: Digest["unusual"]) => named(list.map((u) => u.userId), new Map(list.map((u) => [u.userId, `${names.get(u.userId) ?? "Former user"} (${u.detail!.charAt(0).toLowerCase()}${u.detail!.slice(1)})`])), readerId);
  const who = (ids: readonly string[]) => named(ids, names, readerId);
  return [
    ...(run.trial ? [approvedNow ? HR_SALARY_OLD_TRIAL_TEXT : HR_SALARY_TRIAL_TEXT] : []),
    ...(run.outOfDate ? ["Something has changed since it was worked out. Work it out again."] : []),
    ...blockersOfCounts(run, d, who(d.refused.map((r) => r.userId))),
    ...(unsettled.length > 0 ? [`${count(unsettled.length, "person leaves", "people leave")} without a final settlement${who(unsettled)}. This run would pay their last days as usual pay, and once it is approved there can be no final settlement: gratuity, unused leave and notice would have to be worked out and paid by hand. Begin the settlement, or leave them out of this run until then. If there is to be none, write a note for each that says why.`] : []),
    ...(noExit.length > 0 ? [`${count(noExit.length, "person leaves", "people leave")} without a final settlement, and there is no accepted exit of theirs${who(noExit)}. This run would pay their last days as usual pay, and once it is approved there can be no final settlement: gratuity, unused leave and notice would have to be worked out and paid by hand. Record the exit and have it accepted, then begin the settlement, or leave them out of this run until then. If there is to be none, write a note for each that says why.`] : []),
    ...(back.length > 0 ? [`${count(back.length, "person is", "people are")} paid again after a final settlement, without a new joining day${withDays(back)}. If they came back, enter that day as their joining day, then open the month and lock it again: without it the next settlement would count their old service a second time. Pay for days nobody has paid is worked out by hand, with a payroll professional, and entered as a payment made once. If everything is right as it is, write a note for each that says why.`] : []),
    ...(earlier.length > 0 ? [`${count(earlier.length, "person has", "people have")} an earlier employment in this tax year that is not settled${withDays(earlier)}. What was or will be paid at its end is not in this run, so the tax can come out too low. Once it is paid, enter the day of payment on the page of the exit, then what the company paid them in this tax year in the set-up of this person, with figures up to and including the month they left. If nothing was due, or it isn't paid yet, write a note for each that says so.`] : []),
    ...(byHand.length > 0 ? [`The final settlement of ${count(byHand.length, "person", "people")} is recorded as paid by hand${withDays(byHand)}. This run would pay their last days as usual pay, a second time if the settlement held them. Leave them out with a reason. If the settlement is not paid, take the day of payment out on the page of the exit. If this pay is right, write a note for each that says why.`] : []),
    ...(rest.length > 0 ? [`Something stays open of ${count(rest.length, "person who has left", "people who have left")}${who(rest)}. Settle it or close it, or write a note for each.`] : []),
    ...(open.length > 0 ? [`${count(open.length, "unusual change has", "unusual changes have")} no reason${who(open)}. Write a note for each.`] : []),
    ...(run.kind === "MONTH" ? await blockersOfMonth(db, run, readerId) : [])
  ];
}
export async function runBlockers(db: Tx, run: HrSalaryRun, readerId: string): Promise<string[]> {
  const notes = await notesOf(db, run.id);
  return blockersOf(db, run, await digestOf(db, run, notes), notes, readerId, await isSalaryApprovedByProfessional());
}

export const HAD_A_HAND = "You had a hand in this run, so another person has to approve it.";
/** `about`: of a settlement, whose. It lists what was given up for them and leaves the rest to the run of the month. */
const closingsFor = async (db: Tx, run: HrSalaryRun, about: string | null) => (await (isClosed(run) ? closingsOfRun(db, run.id) : openClosings(db))).filter((c) => about === null || c.userId === about);
/** Flags the program always gives a reason for, and that still are somebody's advantage. */
const OWN_FLAGS: ReadonlySet<string> = new Set(["OWED", "PAY_CHANGED", "CLAIMS_UNCHECKED"]);
/**
 * Why somebody can't approve a run because of their own pay in it. The usual pay of a month is nobody's favour; a payment made once, a loan,
 * a recovery, a correction (also one nobody has decided), another agreed pay, an amount owed, tax claims nobody has checked, something
 * unexplained or something given up is, and nobody else would look at it.
 */
export async function ownConcern(db: Tx, run: HrSalaryRun, userId: string): Promise<string | null> {
  // It is about one person, and nobody opens their own.
  if (run.kind === "SETTLEMENT") return null;
  if ((await earlierLeftOut(db, run.month)).some((e) => among(e.leftOut.map((l) => l.userId), userId))) return "An earlier run of this month that was thrown away, or an earlier decision in this one, left you out, and somebody else must look at that. Another approver is needed.";
  const row = await db.hrSalaryResult.findFirst({ where: { calcId: run.calcId ?? "", userId }, omit: { inputEnc: false, sumsEnc: false } });
  const input = row && openHrText("HrSalaryResult", row.id, "input", row.inputEnc);
  const uses = input ? unpack<{ uses: PersonFacts["uses"] }>(input).uses : null;
  const special = (uses?.items.length ?? 0) + (uses?.corrections.length ?? 0) > 0 || (row !== null && (openSums(row)?.flags ?? []).some((f) => f.reasons.length === 0 || OWN_FLAGS.has(f.flag)));
  if (!special && !(await closingsFor(db, run, null)).some((c) => sameUserId(c.userId, userId)) && (await undecidedCorrections(db, run.month, userId)).length === 0) return null;
  return "This run has something about your own pay that somebody else must look at: a payment made once, a loan, a recovery, a correction, tax claims nobody has checked or an unusual change. Another approver is needed.";
}

/* ---------- Runs of the month that were thrown away ---------- */

export const LEFT_OUT_HERE = "You are left out of this run, or were before somebody took it back, so another person who prepares salary has to throw it away.";
interface EarlierRun {
  id: string;
  discardedById: string | null;
  discardedAt: Date | null;
  /** Of a reason that was changed or taken back. */
  replacedById: string | null;
  replacedAt: string | null;
  leftOut: Array<{ userId: string; reason: string; byId: string }>;
}
/**
 * Who was left out of the runs of this month that were thrown away, and why, and whose reason was changed or taken back in any of them.
 * Neither beginning again nor a new reason must hide that from the approver.
 */
export async function earlierLeftOut(db: Tx, month: string): Promise<EarlierRun[]> {
  const runs = await db.hrSalaryRun.findMany({ where: { kind: "MONTH", month }, orderBy: [{ createdAt: "asc" }, { id: "asc" }], select: { id: true, state: true, discardedById: true, discardedAt: true } });
  if (runs.length === 0) return [];
  const notes = await db.hrSalaryNote.findMany({ where: { runId: { in: runs.map((r) => r.id) }, OR: [{ code: "LEAVE_OUT" }, { code: { startsWith: LEFT_OUT_BEFORE } }] }, orderBy: { id: "asc" }, omit: { noteEnc: false } });
  const textOf = (n: (typeof notes)[number]) => openHrText("HrSalaryNote", n.id, "note", n.noteEnc);
  const takenBack = (runId: string) =>
    notes
      .filter((n) => n.runId === runId && n.code !== "LEAVE_OUT")
      .map((n): EarlierRun => {
        const { reason, replacedById, replacedAt } = JSON.parse(textOf(n)!) as TakenBack;
        return { id: n.id, discardedById: null, discardedAt: null, replacedById, replacedAt, leftOut: [{ userId: n.userId, reason, byId: n.createdById }] };
      })
      .sort((a, b) => a.replacedAt!.localeCompare(b.replacedAt!) || a.id.localeCompare(b.id));
  return runs
    .flatMap(({ state, ...r }): EarlierRun[] => [
      ...takenBack(r.id),
      ...(state === "DISCARDED" ? [{ ...r, replacedById: null, replacedAt: null, leftOut: notes.filter((n) => n.runId === r.id && n.code === "LEAVE_OUT").map((n) => ({ userId: n.userId, reason: textOf(n) ?? "", byId: n.createdById })) }] : [])
    ])
    .filter((r) => r.leftOut.length > 0);
}

const earlierShown = (runs: readonly EarlierRun[], isOwn: (userId: string) => boolean, nameOf: (userId: string) => string): NonNullable<HrSalaryRunView["earlier"]> =>
  runs
    .map((r) => ({ id: r.id, discardedBy: r.discardedById === null ? null : nameOf(r.discardedById), discardedAt: r.discardedAt?.toISOString() ?? null, ...(r.replacedById === null ? {} : { replacedBy: nameOf(r.replacedById), replacedAt: r.replacedAt }), leftOut: r.leftOut.filter((l) => !isOwn(l.userId)).map(({ byId, ...l }) => ({ ...l, name: nameOf(l.userId), by: nameOf(byId) })) }))
    .filter((r) => r.leftOut.length > 0);

/* ---------- The run ---------- */

async function loadRun(id: string): Promise<HrSalaryRun> {
  const run = await prisma.hrSalaryRun.findUnique({ where: { id }, omit: { totalsEnc: false, sentBackReasonEnc: false, saltEnc: true } });
  if (run?.id !== id) throw salaryNotFound();
  return run as HrSalaryRun;
}

const shownTotals = (t: HrSalaryTotals): HrSalaryTotals => ({ ...t, byCode: t.byCode.map((l) => ({ ...l, label: lineLabel(l.code, l.label), ...(shareOf(l.code) ? { share: shareOf(l.code) } : {}) })) });
const rulesShown = (run: HrSalaryRun, rules: Awaited<ReturnType<typeof legalRulesById>>): HrSalaryRunView["rules"] =>
  idList(run.ruleIds).flatMap((ruleId) => {
    const r = rules.get(ruleId);
    return r ? [{ id: r.id, title: r.sourceTitle, scope: r.scope, from: r.fromDay, withdrawn: r.state === "WITHDRAWN" }] : [];
  });
/** Why the reader, who has the right, still can't approve this run. */
const approveBar = async (run: HrSalaryRun, userId: string): Promise<string | null> => (among([...idList(run.touchedIds), run.startedById], userId) ? HAD_A_HAND : ownConcern(prisma, run, userId));
const OWN_REASON = "This is about you. Ask another person who prepares salary.";
const isWithPreparer = (state: HrSalaryRunView["state"]): boolean => state === "NEW" || state === "READY";
function preparerCan(state: HrSalaryRunView["state"], prepare: boolean, legal: string | null, blockers: readonly string[], isLeftOut: boolean) {
  const open = prepare && isWithPreparer(state);
  const calculate = open && legal === null;
  return { calculate, send: calculate && state === "READY" && blockers.length === 0, discard: open && !isLeftOut };
}
// The reader sees that they are on a list, and never why.
const refusedShown = (d: Digest, isOwn: (userId: string) => boolean, nameOf: (userId: string) => string): HrSalaryRunView["refused"] =>
  d.refused.map((r) => ({ ...(isOwn(r.userId) ? { userId: r.userId, code: "OWN", reason: OWN_REASON } : r), name: nameOf(r.userId) }));
const leftOutShown = (d: Digest, notes: Notes, isOwn: (userId: string) => boolean, nameOf: (userId: string) => string): HrSalaryRunView["leftOut"] =>
  d.leftOut.map(({ userId, waits }) => ({ userId, name: nameOf(userId), reason: isOwn(userId) ? OWN_REASON : (notes.get(userId, "LEAVE_OUT")?.text ?? ""), waits }));
/** Of a settlement, whose it is and their last day. One's own isn't there for anybody. */
async function aboutOf(run: HrSalaryRun, actor: SalaryActor): Promise<{ userId: string; lastDay: string } | null> {
  if (run.kind !== "SETTLEMENT") return null;
  const { userId, lastDay } = await settlementOf(prisma, run.id);
  if (sameUserId(userId, actor.id)) throw salaryNotFound();
  return { userId, lastDay };
}
const totalsOf = (run: HrSalaryRun & { totalsEnc?: string | null }): HrSalaryTotals | null => {
  const text = openHrText("HrSalaryRun", run.id, "totals", run.totalsEnc ?? null);
  return text === null ? null : shownTotals(JSON.parse(text) as HrSalaryTotals);
};
/** Of a month: whom settlements have paid, with other attendance than here, and who was left out of its earlier runs. */
async function besideMonth(run: HrSalaryRun) {
  if (run.kind !== "MONTH" || run.state === "DISCARDED") return { settled: [], gaps: new Map(), before: [] };
  const settled = await settledIn(prisma, run.month);
  return { settled, gaps: await attendanceGaps(prisma, settled, run.snapshotId), before: await earlierLeftOut(prisma, run.month) };
}
export async function runView(actor: SalaryActor, id: string): Promise<HrSalaryRunView> {
  const settings = await getSalarySettings();
  const run = await loadRun(id);
  const about = await aboutOf(run, actor);
  const live = !["APPROVED", "PAID", "DISCARDED"].includes(run.state);
  const notes = await notesOf(prisma, run.id);
  const [people, digest, approvedNow, rules, closings, undecided, legalRules, paid, { settled, gaps, before }] = await Promise.all([
    loadHrOrgPeople(prisma, [run.startedById, run.sentById, run.approvedById]),
    digestOf(prisma, run, notes),
    isSalaryApprovedByProfessional(),
    legalRulesById(idList(run.ruleIds)),
    run.state === "DISCARDED" ? [] : closingsFor(prisma, run, about?.userId ?? null),
    live ? undecidedCorrections(prisma, run.month, about?.userId) : [],
    live ? loadLegalRules() : [],
    loadPayMonths(prisma),
    besideMonth(run)
  ]);
  const blockers = live && run.calcId !== null ? await blockersOf(prisma, run, digest, notes, actor.id, approvedNow) : [];
  const names = await namesOf(prisma, [...before.flatMap((b) => [b.discardedById ?? "", b.replacedById ?? "", ...b.leftOut.flatMap((l) => [l.userId, l.byId])]), ...settled.map((s) => s.userId), ...closings.flatMap((c) => [c.userId, c.byId]), ...undecided.map((u) => u.userId), ...digest.refused.map((r) => r.userId), ...digest.leftOut.map((l) => l.userId), ...digest.unusual.map((u) => u.userId)]);
  const nameOf = (userId: string) => names.get(userId) ?? "Former user";
  const [prepare, approve] = [hasRight(actor, settings, "prepare"), hasRight(actor, settings, "approve")];
  const row = rowOf(run, people, approvedNow);
  const legalNow = () => (about === null ? legalStop(legalRules, run.month, paid) : leavingStop(legalRules, about.lastDay));
  const legal = isWithPreparer(row.state) ? legalNow() : null;
  const mayApprove = approve && run.state === "SENT";
  const approveBarred = mayApprove ? await approveBar(run, actor.id) : null;
  const isOwn = (userId: string) => sameUserId(userId, actor.id);
  // What is unusual about the reader's own pay is for somebody else to look at.
  const others = digest.unusual.filter((u) => !isOwn(u.userId));
  return {
    ...row,
    counts: digest.counts,
    totals: totalsOf(run),
    fingerprint: run.fingerprint,
    attendanceVersion: run.snapshotVersion,
    outOfDate: run.outOfDate,
    refused: refusedShown(digest, isOwn, nameOf),
    leftOut: leftOutShown(digest, notes, isOwn, nameOf),
    unusual: others.map(({ mac, ...u }): HrSalaryUnusual => ({ ...u, name: nameOf(u.userId), note: noteFor(notes, { ...u, mac }) })),
    closed: closings.flatMap(({ kind, ...c }): HrSalaryClosed[] => (isOwn(c.userId) || kind === "BONUS" ? [] : [{ userId: c.userId, name: nameOf(c.userId), kind, how: c.how, label: c.label, by: nameOf(c.byId), at: c.at.toISOString() }])),
    closedBonuses: closings.filter((c) => c.kind === "BONUS" && !isOwn(c.userId)).map((c) => ({ userId: c.userId, name: nameOf(c.userId), how: c.how, label: c.label, reason: c.reason, by: nameOf(c.byId), at: c.at.toISOString() })),
    undecided: undecided.filter((u) => !isOwn(u.userId)).map((u) => ({ ...u, name: nameOf(u.userId) })),
    settled: settled.filter((s) => !isOwn(s.userId)).map((s) => ({ userId: s.userId, name: nameOf(s.userId), attendance: gaps.get(s.id) ?? null })),
    earlier: earlierShown(before, isOwn, nameOf),
    blockers,
    approveBarred,
    stopped: run.stopped === null ? null : datesInWords(run.stopped),
    legal,
    sentBackReason: openHrText("HrSalaryRun", run.id, "sentBackReason", run.sentBackReasonEnc) ?? "",
    reference: run.reference,
    rules: rulesShown(run, rules),
    can: {
      ...preparerCan(row.state, prepare, legal, blockers, notes.concerns(actor.id)),
      approve: mayApprove && approveBarred === null && !run.trial && approvedNow,
      sendBack: (approve || prepare) && run.state === "SENT",
      markPaid: about === null && (prepare || approve) && run.state === "APPROVED"
    }
  };
}
export async function getSalaryRun(actor: SalaryActor, id: string): Promise<HrSalaryRunView> {
  await requireReader(actor);
  const view = await runView(actor, id);
  // Its totals are the amounts of one person.
  if (view.kind === "SETTLEMENT") await salaryAudit(prisma, actor, "result_viewed", "HrSalaryResult", id, { subjectUserId: (await settlementOf(prisma, id)).userId, month: view.month });
  return view;
}

/* ---------- Its people ---------- */

/** Names in alphabetical order, a page at a time. The reader's own line has no amounts. */
export async function listSalaryRunPeople(actor: SalaryActor, id: string, query: unknown): Promise<{ items: HrSalaryRunPerson[]; total: number; page: number }> {
  await requireReader(actor);
  const { q, state, page: pageText } = hrSalaryPeopleQuerySchema.parse(query);
  const run = await loadRun(id);
  await aboutOf(run, actor);
  const page = pageOf(pageText);
  await recordHrRecordView(actor, { area: "salary_list", list: "RUN_PEOPLE", month: run.month, subjectUserId: null });
  const results = await prisma.hrSalaryResult.findMany({ where: { calcId: run.calcId ?? "", ...(state ? { state } : {}) }, select: { id: true, userId: true } });
  const users = new Map((await prisma.user.findMany({ where: { id: { in: results.map((r) => r.userId) } }, select: { id: true, name: true, employeeCode: true } })).map((u) => [u.id, u]));
  const wanted = q?.toLowerCase() ?? "";
  const listed = results
    .map((r) => ({ id: r.id, userId: r.userId, name: users.get(r.userId)?.name ?? "Former user", employeeCode: users.get(r.userId)?.employeeCode ?? null }))
    .filter((r) => wanted === "" || r.name.toLowerCase().includes(wanted) || (r.employeeCode ?? "").toLowerCase().includes(wanted))
    .sort((a, b) => a.name.localeCompare(b.name) || a.userId.localeCompare(b.userId));
  const shown = listed.slice((page - 1) * HR_SALARY_PAGE, page * HR_SALARY_PAGE);
  const rows = new Map((await prisma.hrSalaryResult.findMany({ where: { id: { in: shown.map((r) => r.id) } }, omit: { sumsEnc: false } })).map((r) => [r.id, r]));
  const items = shown.map(({ id: resultId, ...p }): HrSalaryRunPerson => {
    const row = rows.get(resultId)!;
    const own = sameUserId(p.userId, actor.id);
    const sums: ResultSums | null = own ? null : openSums(row);
    const text = (of: "gross" | "deductions" | "net") => (sums === null ? null : amountText(sums[of]));
    return { ...p, state: row.state as HrSalaryResultState, own, gross: text("gross"), deductions: text("deductions"), netPay: text("net"), flags: (sums?.flags ?? []).map((f) => f.flag as HrSalaryFlag) };
  });
  return { items, total: listed.length, page };
}

/* ---------- One result ---------- */

const RESULT = { omit: { inputEnc: false, resultEnc: false, refusalEnc: false } } as const;
/** `forStaff`: says too whether there is a payslip. For the person themself the list of their payslips says it. */
export async function resultView(run: HrSalaryRun, userId: string, forStaff = false): Promise<HrSalaryResultView | null> {
  const row = await prisma.hrSalaryResult.findFirst({ where: { calcId: run.calcId ?? "", userId }, ...RESULT });
  if (row?.userId !== userId) return null;
  const [people, rules, approvedNow] = await Promise.all([loadHrOrgPeople(prisma, [userId]), legalRulesById(idList(row.ruleIds)), isSalaryApprovedByProfessional()]);
  const stored = row.state === "OK" ? openStored(row) : null;
  return {
    month: run.month,
    person: hrOrgPersonOf(people, userId),
    state: row.state as HrSalaryResultState,
    trial: run.trial,
    ...standingOf(run, approvedNow),
    refusal: row.refusalCode === null ? null : { code: row.refusalCode, reason: openRefusal(row) },
    ...(forStaff ? { payslip: stored !== null && hasPayslip(stored) } : {}),
    figures: stored && figuresOf(stored),
    rules: [...rules.values()].map((r) => ({ id: r.id, title: r.sourceTitle, reference: r.sourceReference, address: r.sourceAddress })),
    engineVersion: row.engineVersion
  };
}
/** On record before it is answered. Never the reader's own: that is under "My salary". */
export async function getSalaryRunPerson(actor: SalaryActor, id: string, userId: string): Promise<HrSalaryResultView> {
  await requireReader(actor);
  const run = await loadRun(id);
  if (sameUserId(userId, actor.id)) throw salaryNotFound();
  const view = await resultView(run, userId, true);
  if (view === null) throw salaryNotFound();
  await salaryAudit(prisma, actor, "result_viewed", "HrSalaryResult", run.id, { subjectUserId: userId, month: run.month });
  return view;
}
