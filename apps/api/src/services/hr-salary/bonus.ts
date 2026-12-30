/**
 * The statutory bonus of an accounting year.
 *
 *   NEW -> READY -> SENT -> APPROVED, or DISCARDED from NEW and READY. "Send back" returns SENT to READY.
 *
 * Whoever prepares salary enters the decisions and has it worked out (bonus-facts.ts); another person, who had no hand in it and gets nothing
 * from it, approves the figures on their screen. The approval works everything out again under its lock and compares. Then each amount
 * becomes a payment made once, which the usual salary run pays, taxes and lists. Nothing is paid from here.
 */
import { randomUUID } from "node:crypto";
import type { HrSalaryBonusYear, Prisma } from "@prisma/client";
import {
  HR_SALARY_BONUS_PART,
  HR_SALARY_PAGE,
  HR_SALARY_TRIAL_TEXT,
  hrSalaryBonusCreateSchema,
  hrSalaryBonusDecideSchema,
  hrSalaryBonusPeopleQuerySchema,
  hrSalaryBonusSendBackSchema,
  hrSalarySeenSchema,
  type HrSalaryBonusDays,
  type HrSalaryBonusDecisions,
  type HrSalaryBonusLineState,
  type HrSalaryBonusPerson,
  type HrSalaryBonusRow,
  type HrSalaryBonusState,
  type HrSalaryBonusView,
  type HrSalaryPage
} from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { errorCodeOf } from "../../utils/error-code.js";
import { runInBackground } from "../../utils/run-in-background.js";
import { recordHrRecordView } from "../hr-access-report/record-views.js";
import { sameUserId } from "../hr-change/eligibility.js";
import { sendHrNotice } from "../hr-notice.js";
import { hrOrgPersonOf, loadHrOrgPeople } from "../hr-organisation/org-shared.js";
import { openHrText, sealHrText } from "../hr-support/seal.js";
import { payrollMonthLabel } from "../payroll-month-guard.service.js";
import { isSalaryApprovedByProfessional, legalRulesById } from "../salary-tax/platform.js";
import { hasRight, peopleWithRight, requireReader, requireRight } from "./access.js";
import { markOfUntracked } from "./bonus-days.js";
import { BONUS, bonusDaysProblem, bonusPercentProblem, bonusYearInWords, gatherBonus, lastMonthOf, openBonusData, openBonusDecisions, openReplaced, sealBonusData, sealBonusDecisions, sealReplaced, type BonusData, type BonusFigures } from "./bonus-facts.js";
import { among, amountText, idList, LONG, monthShift, pack, pageOf, salaryAudit, salaryChanged, salaryInvalid, salaryNotFound, salaryOwn, salaryState, salaryTransaction, uniqueIds, type SalaryActor, type Tx } from "./core.js";
import { MonthStop } from "./gather.js";
import { sealItem } from "./items.js";
import { standingOf } from "./run-views.js";

type Row = HrSalaryBonusYear & { decisionsEnc: string | null; replacedEnc: string | null; sentBackReasonEnc: string | null };
const FULL = { omit: { decisionsEnc: false, replacedEnc: false, sentBackReasonEnc: false } } as const;
const WITH_DATA = { omit: { dataEnc: false } } as const;
const YEARS = 100;
const OUT_OF_DATE = "Something this bonus was worked out with has changed. Work it out again.";

async function loadBonus(db: Tx, id: string): Promise<Row> {
  const row = await db.hrSalaryBonusYear.findUnique({ where: { id }, ...FULL });
  if (row?.id !== id) throw salaryNotFound();
  return row;
}
/** Locked for the rest of the transaction. */
async function lockBonus(tx: Tx, id: string): Promise<Row> {
  await tx.$queryRaw`SELECT id FROM \`HrSalaryBonusYear\` WHERE id = ${id} FOR UPDATE`;
  return loadBonus(tx, id);
}
const is = (row: Row, ...states: HrSalaryBonusState[]) => (states as string[]).includes(row.state);
function assertSeen(row: Row, seen: number): void {
  if (row.version !== seen) throw salaryChanged();
}
const withHand = (row: Row, actor: SalaryActor) => uniqueIds([...idList(row.touchedIds), actor.id]);
const write = (tx: Tx, row: Row, data: Prisma.HrSalaryBonusYearUpdateInput) => tx.hrSalaryBonusYear.update({ where: { id: row.id }, data: { ...data, version: { increment: 1 } }, select: { id: true } });
const note = (tx: Tx, actor: SalaryActor, action: string, row: Pick<Row, "id" | "firstMonth">, meta: Record<string, unknown> = {}) => salaryAudit(tx, actor, `bonus_${action}`, BONUS, row.id, { month: row.firstMonth, ...meta });

/* ---------- Reading ---------- */

const rowOf = (row: Pick<Row, "id" | "firstMonth" | "state" | "trial">): HrSalaryBonusRow => ({ id: row.id, firstMonth: row.firstMonth, lastMonth: lastMonthOf(row.firstMonth), state: row.state as HrSalaryBonusState, trial: row.trial });
/** Years and states, no amount. */
export async function listSalaryBonuses(actor: SalaryActor): Promise<{ items: HrSalaryBonusRow[] }> {
  await requireReader(actor);
  return { items: (await prisma.hrSalaryBonusYear.findMany({ where: { state: { not: "DISCARDED" } }, orderBy: { firstMonth: "desc" }, take: YEARS })).map(rowOf) };
}

interface Digest {
  counts: Record<HrSalaryBonusLineState, number>;
  sums: Record<"bonus" | "paidDuringYear" | "toPay", bigint>;
  /** Whose days worked attendance can't tell, or a person has decided. */
  days: Array<HrSalaryBonusDays & { userId: string }>;
  /** Whom the decision for everybody would settle if nothing were decided about them. `waits`: it is not known yet. */
  untracked: Array<{ userId: string; recorded: number; worked: number; waits: boolean; covered: boolean }>;
  /** Whose days nobody has decided. */
  unknownIds: string[];
  ruleIds: string[];
  /** Amounts were destroyed after the time to keep them. */
  destroyed: boolean;
}
/** Whom the decision for everybody would settle, or does. */
const untrackedOf = (userId: string, state: string, { untracked, days }: BonusData): Digest["untracked"] => (untracked ? [{ userId, ...untracked, waits: state === "DAYS_UNKNOWN", covered: days?.counted !== undefined }] : []);
async function digestOf(db: Tx, bonusId: string): Promise<Digest> {
  const out: Digest = { counts: { DUE: 0, NONE: 0, LEFT_OUT: 0, DAYS_UNKNOWN: 0, REFUSED: 0 }, sums: { bonus: 0n, paidDuringYear: 0n, toPay: 0n }, days: [], untracked: [], unknownIds: [], ruleIds: [], destroyed: false };
  const rules = new Set<string>();
  for (const line of await db.hrSalaryBonusLine.findMany({ where: { bonusId }, ...WITH_DATA })) {
    out.counts[line.state as HrSalaryBonusLineState] += 1;
    if (line.state === "DAYS_UNKNOWN") out.unknownIds.push(line.userId);
    const data = openBonusData(line);
    out.destroyed ||= data === null;
    if (data === null) continue;
    if (data.days) out.days.push({ userId: line.userId, ...data.days });
    out.untracked.push(...untrackedOf(line.userId, line.state, data));
    for (const key of ["bonus", "paidDuringYear", "toPay"] as const) out.sums[key] += data[key];
    for (const step of data.steps) for (const id of step.ruleIds) rules.add(id);
  }
  return { ...out, ruleIds: uniqueIds(rules) };
}
interface EarlierBonus {
  id: string;
  discardedById: string | null;
  discardedAt: Date | null;
  replacedById: string | null;
  replacedAt: string | null;
  decidedById: string | null;
  decisions: HrSalaryBonusDecisions;
}
const replacedOf = (row: Pick<Row, "id" | "replacedEnc">): EarlierBonus[] => openReplaced(row).map((r, i) => ({ ...r, id: `${row.id}:${i + 1}`, discardedById: null, discardedAt: null }));
/**
 * What had been decided in the bonuses of the same twelve months, or of some of them, that were thrown away, and in this one before somebody
 * changed it. Neither beginning again nor another decision must hide it.
 */
async function earlierOf(db: Tx, bonus: Pick<Row, "firstMonth" | "id" | "replacedEnc">): Promise<EarlierBonus[]> {
  const { firstMonth } = bonus;
  const rows = await db.hrSalaryBonusYear.findMany({ where: { state: "DISCARDED", firstMonth: { gte: monthShift(firstMonth, -11), lte: monthShift(firstMonth, 11) }, OR: [{ decisionsEnc: { not: null } }, { replacedEnc: { not: null } }] }, orderBy: [{ discardedAt: "asc" }, { id: "asc" }], ...FULL });
  const gone = rows.filter((r) => r.id !== bonus.id).flatMap((r) => {
    const decisions = openBonusDecisions(r);
    return [...replacedOf(r), ...(decisions === null ? [] : [{ id: r.id, discardedById: r.discardedById, discardedAt: r.discardedAt, replacedById: null, replacedAt: null, decidedById: r.decidedById, decisions }])];
  });
  return [...gone, ...replacedOf(bonus)];
}
const isNamed = (decisions: HrSalaryBonusDecisions | null, userId: string): boolean => among((decisions?.people ?? []).map((p) => p.userId), userId);
const ABOUT_YOU = "Something is or was decided about you in this bonus, or in one of the same time that was thrown away. Another person who prepares salary has to begin it, change its decisions or throw it away.";
/** Nobody undoes what another person has decided about them, also not by beginning again. */
async function decideBar(db: Tx, row: Pick<Row, "id" | "firstMonth" | "decisionsEnc" | "replacedEnc">, userId: string): Promise<string | null> {
  return isNamed(openBonusDecisions(row), userId) || (await earlierOf(db, row)).some((e) => isNamed(e.decisions, userId)) ? ABOUT_YOU : null;
}
const withoutReader = (decisions: HrSalaryBonusDecisions, readerId: string): HrSalaryBonusDecisions => ({ ...decisions, people: decisions.people.filter((p) => !sameUserId(p.userId, readerId)) });

/** The decisions hold ids only, and the lines with the names go with every change of them. */
async function namesIn(all: ReadonlyArray<HrSalaryBonusDecisions | null>, readerId: string): Promise<NonNullable<HrSalaryBonusView["named"]>> {
  const ids = uniqueIds(all.flatMap((d) => (d?.people ?? []).map((p) => p.userId)).filter((id) => !sameUserId(id, readerId)));
  const names = await loadHrOrgPeople(prisma, ids);
  return ids.map((userId) => ({ userId, name: hrOrgPersonOf(names, userId)!.name }));
}

const NAMED_EARLIER = "An earlier decision of this bonus, which was changed or thrown away, was about you. Another approver is needed.";
const HAD_A_HAND = "You had a hand in this bonus, so another person has to approve it.";
const GETS_ONE = "You get this bonus yourself, so another person has to approve it.";
async function approveBar(db: Tx, row: Row, userId: string): Promise<string | null> {
  if (among([...idList(row.touchedIds), row.startedById], userId)) return HAD_A_HAND;
  if ((await earlierOf(db, row)).some((e) => isNamed(e.decisions, userId))) return NAMED_EARLIER;
  return (await db.hrSalaryBonusLine.count({ where: { bonusId: row.id, userId, state: "DUE" } })) > 0 ? GETS_ONE : null;
}
/** Counts and a mark, no names. */
function everybodyOf({ untracked }: Digest, readerId: string): NonNullable<HrSalaryBonusView["everybody"]> | null {
  const [waiting, covered] = [untracked.filter((u) => u.waits), untracked.filter((u) => u.covered)];
  if (waiting.length + covered.length === 0) return null;
  return { mark: markOfUntracked(untracked), waiting: waiting.length, covers: covered.length, you: [...waiting, ...covered].some((u) => sameUserId(u.userId, readerId)) };
}
const THIRD_NEEDED = "A third person who prepares salary is needed. Everybody who prepares it now waits for a decision about their own days, or something was decided about them, and nobody decides about themselves. One more person has to be named under Salary and tax as somebody who prepares salary, and that person decides the days that are open.";
/**
 * Two who prepare and both wait: once one has decided about the other, that other can't decide any more, and the first one can't decide about
 * themselves. What the decision for everybody settles is no trouble: it names nobody.
 */
async function thirdNeeded(row: Row, { unknownIds, untracked }: Digest, earlier: readonly EarlierBonus[]): Promise<string | null> {
  if (unknownIds.length === 0) return null;
  const byAll = untracked.filter((u) => u.waits).map((u) => u.userId);
  const alone = unknownIds.filter((id) => !among(byAll, id));
  const named = [openBonusDecisions(row), ...earlier.map((e) => e.decisions)];
  return (await peopleWithRight("prepare")).some((p) => !among(alone, p.id) && !named.some((d) => isNamed(d, p.id))) ? null : THIRD_NEEDED;
}
const people = (n: number) => `${n} ${n === 1 ? "person" : "people"}`;
function blockersOf(row: Row, { counts }: Digest, approvedNow: boolean): string[] {
  if (row.state !== "READY" && row.state !== "SENT") return [];
  return [
    ...(row.trial || !approvedNow ? [HR_SALARY_TRIAL_TEXT] : []),
    ...(counts.DAYS_UNKNOWN > 0 ? [`The days worked of ${people(counts.DAYS_UNKNOWN)} are not known: they were paid, and attendance records too few days for the bonus. Somebody has to decide them.`] : []),
    ...(counts.REFUSED > 0 ? [`The bonus of ${people(counts.REFUSED)} could not be worked out. Solve each, or leave them out with a reason.`] : []),
    ...(counts.DUE === 0 ? ["Nobody would be paid this bonus."] : [])
  ];
}
const NOBODY: ReadonlySet<HrSalaryBonusState> = new Set(["NEW", "DISCARDED"]);
async function bonusView(actor: SalaryActor, id: string): Promise<HrSalaryBonusView> {
  const settings = await requireReader(actor);
  const row = await loadBonus(prisma, id);
  const state = row.state as HrSalaryBonusState;
  const earlier = state === "DISCARDED" ? [] : await earlierOf(prisma, row);
  const [named, digest, approvedNow] = await Promise.all([loadHrOrgPeople(prisma, [row.startedById, row.sentById, row.approvedById, row.decidedById, ...earlier.flatMap((e) => [e.discardedById, e.replacedById, e.decidedById])]), digestOf(prisma, id), isSalaryApprovedByProfessional()]);
  const rules = await legalRulesById(digest.ruleIds);
  const unclear = digest.days.filter((d) => !sameUserId(d.userId, actor.id));
  const names = await loadHrOrgPeople(prisma, unclear.map((d) => d.userId));
  const [prepare, approve] = [hasRight(actor, settings, "prepare"), hasRight(actor, settings, "approve")];
  const decisions = openBonusDecisions(row);
  const blockers = blockersOf(row, digest, approvedNow);
  const open = prepare && (state === "NEW" || state === "READY");
  const decideBarred = open ? await decideBar(prisma, row, actor.id) : null;
  const third = open ? await thirdNeeded(row, digest, earlier) : null;
  const mayApprove = approve && state === "SENT";
  const approveBarred = mayApprove ? await approveBar(prisma, row, actor.id) : null;
  const text = (of: keyof Digest["sums"]) => amountText(digest.sums[of]);
  return {
    ...rowOf(row),
    seen: row.version,
    decisions: decisions && withoutReader(decisions, actor.id),
    earlier: earlier.map((e) => ({ ...e, decisions: withoutReader(e.decisions, actor.id) })).filter((e, i) => e.decisions.people.length > 0 || (e.replacedAt === null && earlier[i].decisions.people.length === 0)).map((e) => ({ id: e.id, discardedBy: hrOrgPersonOf(named, e.discardedById), discardedAt: e.discardedAt?.toISOString() ?? null, ...(e.replacedAt === null ? {} : { replacedBy: hrOrgPersonOf(named, e.replacedById), replacedAt: e.replacedAt }), decidedBy: hrOrgPersonOf(named, e.decidedById), decisions: e.decisions })),
    decidedBy: hrOrgPersonOf(named, row.decidedById),
    named: await namesIn([decisions, ...earlier.map((e) => e.decisions)], actor.id),
    startedBy: hrOrgPersonOf(named, row.startedById),
    sentBy: hrOrgPersonOf(named, row.sentById),
    approvedBy: hrOrgPersonOf(named, row.approvedById),
    approvedAt: row.approvedAt?.toISOString() ?? null,
    counts: digest.counts,
    days: unclear.map((d) => ({ ...d, name: hrOrgPersonOf(names, d.userId)?.name ?? "Former user" })).sort((a, b) => a.name.localeCompare(b.name) || a.userId.localeCompare(b.userId)),
    everybody: everybodyOf(digest, actor.id),
    thirdNeeded: third,
    totals: NOBODY.has(state) || digest.destroyed ? null : { bonus: text("bonus"), paidDuringYear: text("paidDuringYear"), toPay: text("toPay") },
    stopped: row.stopped,
    sentBackReason: openHrText(BONUS, id, "sentBackReason", row.sentBackReasonEnc) ?? "",
    blockers,
    approveBarred,
    decideBarred,
    // An approved one keeps what it was, as a run does, and says when the professional's approval has ended since.
    ...standingOf(row, approvedNow),
    rules: [...rules.values()].map((r) => ({ id: r.id, title: r.sourceTitle, reference: r.sourceReference, address: r.sourceAddress })),
    can: {
      decide: open && decideBarred === null,
      calculate: open && decisions !== null,
      send: open && state === "READY" && blockers.length === 0,
      approve: mayApprove && approveBarred === null && blockers.length === 0,
      sendBack: (prepare || approve) && state === "SENT",
      discard: open && decideBarred === null
    }
  };
}
/** Its sums are on record like a list with pay in it. */
export async function getSalaryBonus(actor: SalaryActor, id: string): Promise<HrSalaryBonusView> {
  const view = await bonusView(actor, id);
  await recordHrRecordView(actor, { area: "salary_list", list: "BONUS", month: view.firstMonth, subjectUserId: null });
  return view;
}

const HIDDEN = { reason: null, days: null, daysWorked: null, months: [], bonus: null, paidDuringYear: null, toPay: null, steps: [] };
function shownLine(data: BonusData | null): Omit<HrSalaryBonusPerson, "userId" | "name" | "employeeCode" | "own" | "state"> {
  if (data === null) return HIDDEN;
  return {
    reason: data.reason,
    days: data.days ?? null,
    daysWorked: String(data.daysWorked),
    months: data.months.map((m) => ({ month: m.month, wages: amountText(m.monthlyWages), earned: amountText(m.earnedWages) })),
    bonus: amountText(data.bonus),
    paidDuringYear: amountText(data.paidDuringYear),
    toPay: amountText(data.toPay),
    steps: data.steps.map((s) => ({ label: s.label, how: s.how, amount: amountText(s.amount) }))
  };
}
/** By name, a page at a time. The reader's own line has nothing but the name. */
export async function listSalaryBonusPeople(actor: SalaryActor, id: string, query: unknown): Promise<HrSalaryPage<HrSalaryBonusPerson>> {
  await requireReader(actor);
  const { q, state, page: pageText } = hrSalaryBonusPeopleQuerySchema.parse(query);
  const row = await loadBonus(prisma, id);
  await recordHrRecordView(actor, { area: "salary_list", list: "BONUS", month: row.firstMonth, subjectUserId: null });
  const page = pageOf(pageText);
  const lines = await prisma.hrSalaryBonusLine.findMany({ where: { bonusId: id, ...(state ? { state } : {}) }, select: { id: true, userId: true } });
  const users = new Map((await prisma.user.findMany({ where: { id: { in: lines.map((l) => l.userId) } }, select: { id: true, name: true, employeeCode: true } })).map((u) => [u.id, u]));
  const wanted = q?.toLowerCase() ?? "";
  const listed = lines
    .map((l) => ({ id: l.id, userId: l.userId, name: users.get(l.userId)?.name ?? "Former user", employeeCode: users.get(l.userId)?.employeeCode ?? null }))
    .filter((l) => wanted === "" || l.name.toLowerCase().includes(wanted) || (l.employeeCode ?? "").toLowerCase().includes(wanted))
    .sort((a, b) => a.name.localeCompare(b.name) || a.userId.localeCompare(b.userId));
  const shown = listed.slice((page - 1) * HR_SALARY_PAGE, page * HR_SALARY_PAGE);
  const rows = new Map((await prisma.hrSalaryBonusLine.findMany({ where: { id: { in: shown.map((l) => l.id) } }, ...WITH_DATA })).map((l) => [l.id, l]));
  const items = shown.flatMap(({ id: lineId, ...person }): HrSalaryBonusPerson[] => {
    const line = rows.get(lineId);
    if (!line) return [];
    const own = sameUserId(person.userId, actor.id);
    return [{ ...person, own, state: line.state as HrSalaryBonusLineState, ...(own ? HIDDEN : shownLine(openBonusData(line))) }];
  });
  return { items, total: listed.length, page };
}

/* ---------- Start, decide, work out ---------- */

const ONE = salaryState("There is a bonus for this year already.");
export async function startSalaryBonus(actor: SalaryActor, body: unknown): Promise<HrSalaryBonusView> {
  await requireRight(actor, "prepare");
  const { firstMonth } = hrSalaryBonusCreateSchema.parse(body);
  const there = await prisma.hrSalaryBonusYear.findUnique({ where: { liveKey: firstMonth }, select: { id: true, state: true, startedById: true } });
  // The same request again.
  if (there?.state === "NEW" && sameUserId(there.startedById, actor.id)) return bonusView(actor, there.id);
  if (there) throw ONE;
  const trial = !(await isSalaryApprovedByProfessional());
  const id = randomUUID();
  await salaryTransaction(async (tx) => {
    // Two people who begin years that overlap: one waits here and then sees the other.
    await tx.$queryRaw`SELECT id FROM \`HrSalaryEntry\` WHERE kind = 'POLICY' AND subject = 'WORKED_OUT_BY' ORDER BY id FOR UPDATE`;
    const near = await tx.hrSalaryBonusYear.findFirst({ where: { liveKey: { gte: monthShift(firstMonth, -11), lte: monthShift(firstMonth, 11) } }, select: { firstMonth: true } });
    if (near) throw near.firstMonth === firstMonth ? ONE : salaryState(`There is a bonus for ${bonusYearInWords(near.firstMonth)}. A month counts in one accounting year only.`);
    const barred = await decideBar(tx, { id, firstMonth, decisionsEnc: null, replacedEnc: null }, actor.id);
    if (barred !== null) throw salaryOwn(barred);
    await tx.hrSalaryBonusYear.create({ data: { id, firstMonth, liveKey: firstMonth, state: "NEW", trial, touchedIds: [actor.id], startedById: actor.id }, select: { id: true } });
    await note(tx, actor, "started", { id, firstMonth }, { trial });
  }, ONE);
  return bonusView(actor, id);
}

/** How many decisions are kept beside the last ones, and how long all of them are together, sealed. The column holds twice as much. */
const [MOST_REPLACED, MOST_REPLACED_TEXT] = [100, 8_000_000];
const FULL_OF_CHANGES = "The decisions about people in this bonus have been changed so often that no more changes can be kept, and none may get lost. Throw this bonus away and begin it again: the approver of the next one still sees them all.";
/** What the approver would not see any more: decisions that named somebody, when another one takes their place. */
function keptOf(row: Row, next: HrSalaryBonusDecisions, actor: SalaryActor): { replacedEnc?: string } {
  const before = openBonusDecisions(row);
  if (before === null || before.people.length === 0 || JSON.stringify(before) === JSON.stringify(next)) return {};
  const all = [...openReplaced(row), { decisions: before, decidedById: row.decidedById, replacedById: actor.id, replacedAt: new Date().toISOString() }];
  const replacedEnc = sealReplaced(row.id, all);
  if (all.length > MOST_REPLACED || replacedEnc.length > MOST_REPLACED_TEXT) throw salaryState(FULL_OF_CHANGES);
  return { replacedEnc };
}
/** What stops the whole year is told as it is. */
const asState = <T>(work: Promise<T>): Promise<T> =>
  work.catch((error: unknown) => {
    throw error instanceof MonthStop ? salaryState(error.message) : error;
  });
/** All at once. The figures of before are gone with them. Nobody can enter them once something is decided about themselves. */
export async function decideSalaryBonus(actor: SalaryActor, id: string, body: unknown): Promise<HrSalaryBonusView> {
  await requireRight(actor, "prepare");
  const { seen, decisions } = hrSalaryBonusDecideSchema.parse(body);
  if (decisions.people.some((p) => sameUserId(p.userId, actor.id))) throw salaryOwn("Nobody decides about their own bonus. Another person has to do it.");
  await salaryTransaction(async (tx) => {
    const row = await lockBonus(tx, id);
    if (!is(row, "NEW", "READY")) throw salaryState("The decisions belong to a bonus that is not sent. Send it back first.");
    const barred = await decideBar(tx, row, actor.id);
    if (barred !== null) throw salaryOwn(barred);
    assertSeen(row, seen);
    const problem = await bonusPercentProblem(row.firstMonth, decisions.percent);
    if (problem !== null) throw salaryInvalid(problem);
    const known = new Map((await tx.user.findMany({ where: { id: { in: decisions.people.map((p) => p.userId) } }, select: { id: true, name: true } })).map((u) => [u.id, u.name]));
    if (decisions.people.some((p) => !known.has(p.userId))) throw salaryNotFound();
    const wrong = await asState(bonusDaysProblem(tx, row.firstMonth, openBonusDecisions(row), decisions, (userId) => known.get(userId) ?? ""));
    if (wrong !== null) throw salaryInvalid(wrong);
    await tx.hrSalaryBonusLine.deleteMany({ where: { bonusId: id } });
    await write(tx, row, { state: "NEW", stopped: null, decisionsEnc: sealBonusDecisions(id, decisions), ...keptOf(row, decisions, actor), decidedById: actor.id, touchedIds: withHand(row, actor) });
    await note(tx, actor, "decided", row, { people: decisions.people.length, countUntracked: Boolean(decisions.everybody) });
  }, undefined, LONG);
  return bonusView(actor, id);
}
async function figuresNow(db: Tx, row: Row, decisions: HrSalaryBonusDecisions | null): Promise<BonusFigures[]> {
  if (decisions === null) throw salaryState("Enter the decisions about this bonus first.");
  return asState(gatherBonus(db, row, decisions));
}
export async function calculateSalaryBonus(actor: SalaryActor, id: string, body: unknown): Promise<HrSalaryBonusView> {
  await requireRight(actor, "prepare");
  const { seen } = hrSalarySeenSchema.parse(body);
  const trial = !(await isSalaryApprovedByProfessional());
  await salaryTransaction(async (tx) => {
    const row = await lockBonus(tx, id);
    if (!is(row, "NEW", "READY")) throw salaryState("Only a bonus that is not sent can be worked out.");
    assertSeen(row, seen);
    const figures = await figuresNow(tx, row, openBonusDecisions(row));
    await tx.hrSalaryBonusLine.deleteMany({ where: { bonusId: id } });
    await tx.hrSalaryBonusLine.createMany({
      data: figures.map(({ userId, state, data }) => {
        const lineId = randomUUID();
        return { id: lineId, bonusId: id, userId, state, dataEnc: sealBonusData(lineId, data) };
      })
    });
    await write(tx, row, { state: "READY", stopped: null, trial, touchedIds: withHand(row, actor) });
    await note(tx, actor, "calculated", row, { people: figures.length });
  }, undefined, LONG);
  return bonusView(actor, id);
}

/* ---------- Send, approve ---------- */

const tell = async (all: ReadonlyArray<{ id: string; name: string }>, row: Pick<Row, "id" | "firstMonth">, what: string, body: string) => {
  for (const p of all) await sendHrNotice("hr.salary", p, { title: `The statutory bonus ${what}: ${bonusYearInWords(row.firstMonth)}`, body, link: `/app/people/salary/bonus/${row.id}`, email: true }).catch((e: unknown) => console.error(`[hr-salary] a notice failed: ${errorCodeOf(e)}`));
};
const personNamed = async (id: string | null) => (id === null ? [] : prisma.user.findMany({ where: { id, status: "ACTIVE", deletedAt: null }, select: { id: true, name: true } }));

/** Is it all still so? Compared person by person with what is stored. */
async function stillTrue(tx: Tx, row: Row): Promise<boolean> {
  const stored = new Map((await tx.hrSalaryBonusLine.findMany({ where: { bonusId: row.id }, ...WITH_DATA })).map((l) => [l.userId, pack([l.state, openBonusData(l)])]));
  const now = await figuresNow(tx, row, openBonusDecisions(row));
  return now.length === stored.size && now.every((f) => stored.get(f.userId) === pack([f.state, f.data]));
}
/** Null: something else is true now, and it has to be worked out again. */
async function checked(tx: Tx, actor: SalaryActor, row: Row): Promise<Row | null> {
  const [blocker] = blockersOf(row, await digestOf(tx, row.id), await isSalaryApprovedByProfessional());
  if (blocker !== undefined) throw salaryState(blocker);
  if (await stillTrue(tx, row)) return row;
  await tx.hrSalaryBonusLine.deleteMany({ where: { bonusId: row.id } });
  await write(tx, row, { state: "NEW", stopped: OUT_OF_DATE });
  await note(tx, actor, "refused", row);
  return null;
}
export async function sendSalaryBonus(actor: SalaryActor, id: string, body: unknown): Promise<HrSalaryBonusView> {
  await requireRight(actor, "prepare");
  const { seen } = hrSalarySeenSchema.parse(body);
  const sent = await salaryTransaction(async (tx) => {
    const row = await lockBonus(tx, id);
    if (!is(row, "READY")) throw salaryState("Only a bonus that is worked out can be sent.");
    assertSeen(row, seen);
    if ((await checked(tx, actor, row)) === null) return null;
    await write(tx, row, { state: "SENT", sentById: actor.id, sentBackReasonEnc: null, touchedIds: withHand(row, actor) });
    await note(tx, actor, "sent", row);
    return row;
  }, undefined, LONG);
  if (sent === null) throw salaryState(OUT_OF_DATE);
  runInBackground(peopleWithRight("approve").then((all) => tell(all.filter((p) => !among([...idList(sent.touchedIds), actor.id], p.id)), sent, "waits for your approval", "Open it, check the percent and the people, then approve it or send it back.")), "hr-salary notice");
  return bonusView(actor, id);
}
/** Each amount becomes a payment made once. Nobody wrote it: two people have approved it. */
async function payWithTheRun(tx: Tx, row: Row, payMonth: string): Promise<number> {
  const lines = await tx.hrSalaryBonusLine.findMany({ where: { bonusId: row.id, state: "DUE" }, orderBy: { userId: "asc" }, ...WITH_DATA });
  const agreement = `Statutory bonus for ${bonusYearInWords(row.firstMonth)}.`;
  const items = lines.map((line) => {
    const id = randomUUID();
    const details = { label: HR_SALARY_BONUS_PART, amount: amountText(openBonusData(line)!.toPay), agreement, instalment: null, yearlyInterestPercent: null, ground: null, bonus: true as const };
    return { lineId: line.id, item: { id, kind: "ONE_OFF", userId: line.userId, month: payMonth, state: "ACTIVE", detailsEnc: sealItem(id, details), writerIds: [], createdById: row.startedById, updatedById: row.startedById } };
  });
  await tx.hrSalaryItem.createMany({ data: items.map((i) => i.item) });
  for (const { lineId, item } of items) await tx.hrSalaryBonusLine.update({ where: { id: lineId }, data: { itemId: item.id }, select: { id: true } });
  return items.length;
}
export async function approveSalaryBonus(actor: SalaryActor, id: string, body: unknown): Promise<HrSalaryBonusView> {
  await requireRight(actor, "approve");
  const { seen } = hrSalarySeenSchema.parse(body);
  const done = await salaryTransaction(async (tx) => {
    const row = await lockBonus(tx, id);
    // The same request again.
    if (is(row, "APPROVED") && row.approvedById !== null && sameUserId(row.approvedById, actor.id)) return "AGAIN" as const;
    if (!is(row, "SENT")) throw salaryState("This bonus doesn't wait for approval.");
    const barred = await approveBar(tx, row, actor.id);
    if (barred !== null) throw salaryOwn(barred);
    assertSeen(row, seen);
    // Whoever decides a correction of the year now waits, and is seen or comes after.
    await tx.$queryRaw`SELECT id FROM \`HrSalaryCorrection\` WHERE forMonth >= ${row.firstMonth} AND forMonth <= ${lastMonthOf(row.firstMonth)} ORDER BY id FOR UPDATE`;
    if ((await checked(tx, actor, row)) === null) return null;
    const { payMonth } = openBonusDecisions(row)!;
    const paid = await payWithTheRun(tx, row, payMonth);
    await write(tx, row, { state: "APPROVED", approvedById: actor.id, approvedAt: new Date() });
    await note(tx, actor, "approved", row, { people: paid, sentById: row.sentById, payMonth });
    return { row, payMonth };
  }, undefined, LONG);
  if (done === null) throw salaryState(OUT_OF_DATE);
  if (done !== "AGAIN") runInBackground(personNamed(done.row.sentById).then((p) => tell(p, done.row, "is approved", `The salary run of ${payrollMonthLabel(done.payMonth)} pays it.`)), "hr-salary notice");
  return bonusView(actor, id);
}
/** By an approver, or by somebody who prepares: then it is taken back. */
export async function sendBackSalaryBonus(actor: SalaryActor, id: string, body: unknown): Promise<HrSalaryBonusView> {
  await requireRight(actor, "approve", "prepare");
  const { seen, reason } = hrSalaryBonusSendBackSchema.parse(body);
  const row = await salaryTransaction(async (tx) => {
    const now = await lockBonus(tx, id);
    if (!is(now, "SENT")) throw salaryState("This bonus doesn't wait for approval.");
    assertSeen(now, seen);
    await write(tx, now, { state: "READY", sentBackReasonEnc: sealHrText(BONUS, id, "sentBackReason", reason) });
    await note(tx, actor, "sent_back", now);
    return now;
  });
  if (row.sentById !== null && !sameUserId(row.sentById, actor.id)) runInBackground(personNamed(row.sentById).then((p) => tell(p, row, "was sent back", "Open it to read why.")), "hr-salary notice");
  return bonusView(actor, id);
}
/** Before it was sent. The year can be started again, and what had been decided stays for whoever approves the next one. */
export async function discardSalaryBonus(actor: SalaryActor, id: string, body: unknown): Promise<HrSalaryBonusView> {
  await requireRight(actor, "prepare");
  const { seen } = hrSalarySeenSchema.parse(body);
  await salaryTransaction(async (tx) => {
    const row = await lockBonus(tx, id);
    if (is(row, "DISCARDED")) return;
    if (!is(row, "NEW", "READY")) throw salaryState("Only a bonus that was not sent can be thrown away.");
    const barred = await decideBar(tx, row, actor.id);
    if (barred !== null) throw salaryOwn(barred);
    assertSeen(row, seen);
    await tx.hrSalaryBonusLine.deleteMany({ where: { bonusId: id } });
    await write(tx, row, { state: "DISCARDED", discardedById: actor.id, discardedAt: new Date(), liveKey: null, sentBackReasonEnc: null, stopped: null });
    await note(tx, actor, "discarded", row);
  }, undefined, LONG);
  return bonusView(actor, id);
}
