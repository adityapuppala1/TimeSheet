/**
 * An approved month is never edited. When something in it was wrong (the attendance month was opened again, a late pay rise, a wrong date),
 * the month is worked out AGAIN with its own rules and the facts as they are now, and the difference is proposed. Accepted, it goes into the
 * next run. A second correction is measured against the first, so nothing is paid twice, and against what was really contributed, so nothing
 * is taken or contributed twice either.
 */
import { randomUUID } from "node:crypto";
import type { HrSalaryCorrection, HrSalaryRun } from "@prisma/client";
import { HR_SALARY_PAGE, hrSalaryCorrectionCheckSchema, hrSalaryCorrectionDecideSchema, hrSalaryCorrectionReopenSchema, hrSalaryCorrectionReturnedSchema, type HrSalaryCorrectionCheck, type HrSalaryCorrectionState, type HrSalaryCorrectionView, type HrSalaryPage } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { recordHrRecordView } from "../hr-access-report/record-views.js";
import { sameUserId } from "../hr-change/eligibility.js";
import { assertHrUserNotErased } from "../hr-erased.js";
import { hrOrgPersonOf, loadHrOrgPeople } from "../hr-organisation/org-shared.js";
import { payApprovedLate } from "../hr-pay/records.js";
import { openHrText, sealHrText } from "../hr-support/seal.js";
import { payrollMonthLabel } from "../payroll-month-guard.service.js";
import { calculateMonth, lastDay, PayrollStop, rupees, stillTooHigh, type MonthInput, type MonthResult, type Paise } from "../salary-tax/engine/index.js";
import { requireReader, requireRight } from "./access.js";
import { shownLine } from "./words.js";
import { openSalt } from "./calculate.js";
import { amountText, markOf, pack, pageOf, salaryAudit, salaryChanged, salaryInvalid, salaryNotFound, salaryOwn, salaryState, salaryTransaction, uniqueIds, type SalaryActor, type Tx } from "./core.js";
import { afterReturn, monthOf, nextCorrection, rejectionsCountSince } from "./correction-chain.js";
import { netForPerson, openCorrection, type CorrectionDetails } from "./corrections-shared.js";
import { owedBy, recordGiveUps, takeBackGiveUps } from "./give-ups.js";
import { eachResult, gatherAgain, MonthStop, type Refusal } from "./gather.js";
import { sealItem, type ItemDetails } from "./items.js";
import { openStored } from "./result.js";

const ENTITY = "HrSalaryCorrection";
const APPROVED = { in: ["APPROVED", "PAID"] };
const GROUP = 100;
const openKeyOf = (userId: string, month: string) => `${month}:${userId}`;

interface Found {
  userId: string;
  details: CorrectionDetails;
  mac: string;
}
/** The difference for one person, or why there is none to tell. */
function differenceOf(userId: string, last: CorrectionDetails | null, first: Stored, input: MonthInput | Refusal, book: Parameters<typeof calculateMonth>[0], salt: string): Found | Refusal | null {
  if ("code" in input) return input;
  try {
    const next = nextCorrection(last, first.result, calculateMonth(book, input));
    if (next === null) return null;
    const states: NonNullable<CorrectionDetails["states"]> = [last ? (last.states?.[1] ?? null) : first.input.state.state, input.state.state];
    // Another state is another proposal wherever it decides who gets the tax.
    const matters = states[0] !== states[1] || next.diff.deductions.some((l) => l.code.startsWith("PROFESSIONAL_TAX"));
    return { userId, details: { ...next, states }, mac: markOf(salt, [userId, next.diff, ...(matters ? [states] : [])]) };
  } catch (error) {
    if (error instanceof PayrollStop) return { code: error.code, text: error.message };
    throw error;
  }
}

/** Worked out again for everybody the run paid, a group at a time. */
export async function checkSalaryMonth(actor: SalaryActor, body: unknown): Promise<HrSalaryCorrectionCheck> {
  await requireRight(actor, "prepare");
  const { month } = hrSalaryCorrectionCheckSchema.parse(body);
  const run = await prisma.hrSalaryRun.findFirst({ where: { kind: "MONTH", month, state: APPROVED }, omit: { saltEnc: false } });
  if (!run?.calcId) throw salaryState("Only an approved month can be corrected.");
  const out: HrSalaryCorrectionCheck = { month, checked: 0, proposed: 0, refused: [] };
  const refused: Array<{ userId: string; reason: string }> = [];
  await eachResult(
    prisma,
    run.calcId,
    { inputEnc: false, resultEnc: false },
    async (rows) => {
      const stored = new Map(rows.flatMap((r) => {
        const s = r.state === "OK" && !sameUserId(r.userId, actor.id) ? openStored(r) : null;
        // A result after leaving has no month of its own to work out again.
        return s && !s.input.afterLeaving ? [[r.userId, s] as const] : [];
      }));
      if (stored.size === 0) return;
      out.checked += stored.size;
      refused.push(...(await checkGroup(actor, run, stored, out)));
    },
    GROUP
  );
  const people = await loadHrOrgPeople(prisma, refused.map((r) => r.userId));
  return { ...out, refused: refused.map((r) => ({ ...r, name: hrOrgPersonOf(people, r.userId)!.name })) };
}

type Stored = { input: MonthInput; result: MonthResult };
type CorrectedRun = Pick<HrSalaryRun, "id" | "month"> & { saltEnc: string | null };
/** For each person the difference as it is now, measured against the last version that was paid. */
async function differencesOf(run: CorrectedRun, stored: ReadonlyMap<string, Stored>) {
  const salt = openSalt(run);
  let now: Awaited<ReturnType<typeof gatherAgain>>;
  try {
    now = await gatherAgain(prisma, run.month, new Map([...stored].map(([id, s]) => [id, s.input])));
  } catch (error) {
    if (error instanceof MonthStop || error instanceof PayrollStop) throw salaryState(error.message);
    throw error;
  }
  const rows = await prisma.hrSalaryCorrection.findMany({ where: { forMonth: run.month, userId: { in: [...stored.keys()] } }, omit: { detailsEnc: false }, orderBy: { createdAt: "asc" } });
  const paidAt = new Map((await prisma.hrSalaryRun.findMany({ where: { id: { in: rows.flatMap((r) => (r.inRunId === null ? [] : [r.inRunId])) } }, select: { id: true, approvedAt: true } })).map((r) => [r.id, r.approvedAt?.getTime() ?? 0]));
  return [...stored].map(([userId, s]) => {
    const mine = rows.filter((r) => r.userId === userId);
    const at = (r: HrSalaryCorrection) => paidAt.get(r.inRunId ?? "") ?? 0;
    // By the run that paid it: an old correction that was opened again keeps the day it was made.
    const last = mine.filter((r) => r.state === "PAID").sort((a, b) => at(a) - at(b)).at(-1);
    // With earlier corrections in it.
    const details = last ? openCorrection(last)! : null;
    return { userId, mine, last, since: rejectionsCountSince(last ? at(last) : 0, details), found: () => differenceOf(userId, details, s, now.inputs.get(userId)!, now.book, salt) };
  });
}

async function checkGroup(actor: SalaryActor, run: CorrectedRun, stored: ReadonlyMap<string, Stored>, out: HrSalaryCorrectionCheck): Promise<Array<{ userId: string; reason: string }>> {
  const refused: Array<{ userId: string; reason: string }> = [];
  for (const { userId, mine, last, since, found } of await differencesOf(run, stored)) {
    if (mine.some((r) => r.state === "ACCEPTED")) {
      refused.push({ userId, reason: "An accepted correction for this month waits for the next run." });
      continue;
    }
    const difference = found();
    if (difference !== null && "code" in difference) refused.push({ userId, reason: difference.text });
    else if (await propose(actor, run.month, userId, difference, mine, last, since)) out.proposed += 1;
  }
  return refused;
}

type OfMonth = Pick<HrSalaryCorrection, "userId" | "forMonth">;
/** What a difference was measured against is still as it was read: nobody has recorded a return since. Held until the end. */
async function holdLast(tx: Tx, last: HrSalaryCorrection | undefined): Promise<void> {
  if (!last) return;
  const [now] = await tx.$queryRaw<Array<{ version: number }>>`SELECT version FROM \`HrSalaryCorrection\` WHERE id = ${last.id} FOR UPDATE`;
  if (now?.version !== last.version) throw salaryChanged();
}
/** Asked when the place of the open one is taken: a run approved meanwhile can have paid another, and then that one is the last. */
async function assertLast(tx: Tx, of: OfMonth, last: HrSalaryCorrection | undefined): Promise<void> {
  if ([...(await lastPaid(tx, [of]))][0] !== last?.id) throw salaryChanged();
}
/** A proposal nobody decided makes room. One that was rejected before and is listed on an approved run stays, as rejected: that run names it. */
async function replaceOpen(tx: Tx, open: HrSalaryCorrection): Promise<void> {
  const where = { id: open.id, state: "PROPOSED", version: open.version };
  const listed = (await tx.hrSalaryGiveUp.count({ where: { correctionId: open.id } })) > 0;
  const { count } = listed ? await tx.hrSalaryCorrection.updateMany({ where, data: { state: "REJECTED", openKey: null, version: { increment: 1 } } }) : await tx.hrSalaryCorrection.deleteMany({ where });
  if (count !== 1) throw salaryChanged();
}

/** One open proposal for a person and month. A new one takes the place of the old. What somebody has rejected since the last paid one, and since the last return, isn't proposed by itself again: a person can open it. */
async function propose(actor: SalaryActor, month: string, userId: string, found: Found | null, mine: readonly HrSalaryCorrection[], last: HrSalaryCorrection | undefined, since: number): Promise<boolean> {
  const open = mine.find((r) => r.state === "PROPOSED");
  if (found !== null && open?.mac === found.mac) return false;
  const wanted = found !== null && !mine.some((r) => r.state === "REJECTED" && r.mac === found.mac && r.decidedAt !== null && r.decidedAt.getTime() >= since);
  if (!open && !wanted) return false;
  await salaryTransaction(async (tx) => {
    await holdLast(tx, last);
    if (open) await replaceOpen(tx, open);
    if (!wanted) return;
    const id = randomUUID();
    await tx.hrSalaryCorrection.create({ data: { id, userId, forMonth: month, state: "PROPOSED", openKey: openKeyOf(userId, month), mac: found.mac, detailsEnc: sealHrText(ENTITY, id, "details", pack(found.details)) }, select: { id: true } });
    await assertLast(tx, { userId, forMonth: month }, last);
    await salaryAudit(tx, actor, "correction_proposed", ENTITY, id, { subjectUserId: userId, forMonth: month });
  });
  return wanted;
}

/* ---------- List and decide ---------- */

/** Approved months whose attendance was locked again, or whose pay got a new record, since. A hint to work them out again. */
async function monthsToCheck(): Promise<string[]> {
  const runs = await prisma.hrSalaryRun.findMany({ where: { kind: "MONTH", state: APPROVED }, orderBy: { month: "desc" }, take: 24, select: { month: true, snapshotId: true, approvedAt: true, factsAt: true } });
  const locks = new Map((await prisma.payrollMonthLock.findMany({ where: { month: { in: runs.map((r) => r.month) }, status: "LOCKED" }, select: { month: true, snapshotId: true } })).map((l) => [l.month, l.snapshotId]));
  const out: string[] = [];
  for (const r of runs) {
    const newer = locks.has(r.month) && locks.get(r.month) !== r.snapshotId;
    // From the moment the run read its facts, not the end of its approval: what came between is in neither.
    const readAt = r.factsAt ?? r.approvedAt;
    const late = !newer && readAt !== null && (await payApprovedLate(prisma, readAt, lastDay(r.month)));
    if (newer || late) out.push(r.month);
  }
  return out;
}

/** Of each person and month the paid correction that the next one is measured against. */
async function lastPaid(db: Tx, rows: readonly OfMonth[]): Promise<Set<string>> {
  const paid = await db.hrSalaryCorrection.findMany({ where: { state: "PAID", userId: { in: uniqueIds(rows.map((r) => r.userId)) }, forMonth: { in: uniqueIds(rows.map((r) => r.forMonth)) } }, select: { id: true, userId: true, forMonth: true, inRunId: true }, orderBy: { createdAt: "asc" } });
  const at = new Map((await db.hrSalaryRun.findMany({ where: { id: { in: uniqueIds(paid.flatMap((p) => p.inRunId ?? [])) } }, select: { id: true, approvedAt: true } })).map((r) => [r.id, r.approvedAt?.getTime() ?? 0]));
  const when = (p: (typeof paid)[number]) => at.get(p.inRunId ?? "") ?? 0;
  return new Set(new Map(paid.sort((a, b) => when(a) - when(b)).map((p) => [openKeyOf(p.userId, p.forMonth), p.id])).values());
}
const linesOf = (all: ReadonlyArray<{ code: string; label: string; amount: bigint }>) => all.map(shownLine);

async function viewsOf(rows: readonly HrSalaryCorrection[]): Promise<HrSalaryCorrectionView[]> {
  const details = new Map(rows.map((r) => [r.id, openCorrection(r)]));
  const latest = await lastPaid(prisma, rows.filter((r) => r.state === "PAID"));
  const [people, runs, open] = await Promise.all([loadHrOrgPeople(prisma, rows.flatMap((r) => [r.userId, r.decidedById, ...(details.get(r.id)?.returned ?? []).map((x) => x.byId)])), prisma.hrSalaryRun.findMany({ where: { id: { in: rows.flatMap((r) => (r.inRunId === null ? [] : [r.inRunId])) } }, select: { id: true, month: true } }), prisma.hrSalaryCorrection.findMany({ where: { openKey: { in: rows.map((r) => openKeyOf(r.userId, r.forMonth)) } }, select: { openKey: true } })]);
  const taken = new Set(open.map((o) => o.openKey));
  return rows.flatMap((r) => {
    const mine = details.get(r.id);
    if (!mine) return [];
    const { diff } = mine;
    const tooHighNow = latest.has(r.id) ? stillTooHigh(monthOf(mine)) : [];
    const all = [...diff.deductions, ...diff.employerCosts];
    return [{
      id: r.id,
      person: hrOrgPersonOf(people, r.userId),
      forMonth: r.forMonth,
      state: r.state as HrSalaryCorrectionState,
      version: r.version,
      net: amountText(netForPerson(diff)),
      earnings: amountText(diff.earnings),
      lines: linesOf(all.filter((l) => l.amount > 0n)),
      tooHigh: linesOf(all.filter((l) => l.amount < 0n).map((l) => ({ ...l, amount: -l.amount }))),
      usedUp: linesOf(diff.usedUp ?? []),
      stillTooHigh: linesOf(tooHighNow),
      returned: (mine.returned ?? []).map((x) => ({ lines: linesOf(x.lines), note: x.note, by: hrOrgPersonOf(people, x.byId)?.name ?? "Former user", at: x.at })),
      canRecordReturn: tooHighNow.length > 0 && !taken.has(openKeyOf(r.userId, r.forMonth)),
      note: openHrText(ENTITY, r.id, "note", r.noteEnc) ?? "",
      decidedBy: hrOrgPersonOf(people, r.decidedById),
      canReopen: r.state === "REJECTED" && !taken.has(openKeyOf(r.userId, r.forMonth)),
      paidIn: runs.find((x) => x.id === r.inRunId)?.month ?? null
    }];
  });
}
/** The newest first, a page at a time. Never the reader's own. `toCheck` comes with the first page only: it reads many months. */
export async function listSalaryCorrections(actor: SalaryActor, query: { page?: string } = {}): Promise<HrSalaryPage<HrSalaryCorrectionView> & { toCheck?: string[] }> {
  await requireReader(actor);
  await recordHrRecordView(actor, { area: "salary_list", list: "CORRECTIONS", month: null, subjectUserId: null });
  const page = pageOf(query.page);
  // An erased one has nothing left to show, so it isn't counted either.
  const where = { userId: { not: actor.id }, detailsEnc: { not: null } };
  const [total, rows] = await Promise.all([
    prisma.hrSalaryCorrection.count({ where }),
    prisma.hrSalaryCorrection.findMany({ where, omit: { detailsEnc: false, noteEnc: false }, orderBy: [{ createdAt: "desc" }, { id: "asc" }], skip: (page - 1) * HR_SALARY_PAGE, take: HR_SALARY_PAGE })
  ]);
  return { items: await viewsOf(rows), total, page, ...(page === 1 ? { toCheck: await monthsToCheck() } : {}) };
}

export async function decideSalaryCorrection(actor: SalaryActor, id: string, body: unknown): Promise<HrSalaryCorrectionView> {
  await requireRight(actor, "prepare");
  const { version, decision, note } = hrSalaryCorrectionDecideSchema.parse(body);
  await salaryTransaction(async (tx: Tx) => {
    await tx.$queryRaw`SELECT id FROM \`HrSalaryCorrection\` WHERE id = ${id} FOR UPDATE`;
    const row = await tx.hrSalaryCorrection.findUnique({ where: { id }, omit: { detailsEnc: false } });
    if (row?.id !== id) throw salaryNotFound();
    if (sameUserId(row.userId, actor.id)) throw salaryOwn("Nobody decides about their own pay.");
    const target = decision === "ACCEPT" ? "ACCEPTED" : "REJECTED";
    if (row.state === target && row.decidedById !== null && sameUserId(row.decidedById, actor.id)) return;
    // An accepted one can still be taken back while no approved run has paid it.
    if (row.state !== "PROPOSED" && !(row.state === "ACCEPTED" && target === "REJECTED")) throw salaryState("This was decided already.");
    if (row.version !== version) throw salaryChanged();
    // Nobody will ask for it any more: the next run lists it, and who rejected it can't approve that run.
    const details = target === "REJECTED" ? openCorrection(row) : null;
    if (details && owedBy(details.diff)) await recordGiveUps(tx, actor, { correctionId: id }, ["REJECTED"]);
    await tx.hrSalaryCorrection.update({ where: { id }, data: { state: target, version: { increment: 1 }, decidedById: actor.id, decidedAt: new Date(), noteEnc: sealHrText(ENTITY, id, "note", note), ...(target === "REJECTED" ? { openKey: null } : {}) }, select: { id: true } });
    await salaryAudit(tx, actor, target === "ACCEPTED" ? "correction_accepted" : "correction_rejected", ENTITY, id, { subjectUserId: row.userId, forMonth: row.forMonth });
  });
  return correctionView(id);
}
async function correctionView(id: string): Promise<HrSalaryCorrectionView> {
  const row = await prisma.hrSalaryCorrection.findUniqueOrThrow({ where: { id }, omit: { detailsEnc: false, noteEnc: false } });
  return (await viewsOf([row]))[0];
}

/** A rejected difference that is still there: a person puts it back on the list, where it is decided anew. What is stored with it is worked out anew too: the same difference can now follow another last one. */
export async function reopenSalaryCorrection(actor: SalaryActor, id: string, body: unknown): Promise<HrSalaryCorrectionView> {
  await requireRight(actor, "prepare");
  const { version } = hrSalaryCorrectionReopenSchema.parse(body);
  const row = await prisma.hrSalaryCorrection.findUnique({ where: { id } });
  if (row?.id !== id) throw salaryNotFound();
  if (sameUserId(row.userId, actor.id)) throw salaryOwn("Nobody decides about their own pay.");
  if (row.state !== "REJECTED") throw salaryState("Only a rejected correction can be opened again.");
  if (row.version !== version) throw salaryChanged();
  const now = await differenceNow(row);
  if (now?.found.mac !== row.mac) throw salaryState("Working the month out again gives another result now. Check the month again: it proposes what is right today.");
  await salaryTransaction(async (tx) => {
    await holdLast(tx, now.last);
    const { count } = await tx.hrSalaryCorrection.updateMany({ where: { id, state: "REJECTED", version }, data: { state: "PROPOSED", detailsEnc: sealHrText(ENTITY, id, "details", pack(now.found.details)), openKey: openKeyOf(row.userId, row.forMonth), decidedById: null, decidedAt: null, version: { increment: 1 } } });
    if (count !== 1) throw salaryChanged();
    await assertLast(tx, row, now.last);
    await takeBackGiveUps(tx, id);
    await salaryAudit(tx, actor, "correction_reopened", ENTITY, id, { subjectUserId: row.userId, forMonth: row.forMonth });
  }, salaryState("Another correction for this person and month is open already."));
  return correctionView(id);
}
/**
 * An authority has given back what was too high. Without this a later correction upwards counts the money as contributed. It is recorded on
 * the paid correction the next one is measured against, and only while none is open: that one would be measured against the old amount.
 * The part that was taken from the person belongs to them. It becomes an entry of its own that the next approved run pays, once; the entry
 * has whoever recorded it as its writer, so they can't approve that run.
 */
export async function recordSalaryReturn(actor: SalaryActor, id: string, body: unknown): Promise<HrSalaryCorrectionView> {
  await requireRight(actor, "prepare");
  const { version, lines, note } = hrSalaryCorrectionReturnedSchema.parse(body);
  await salaryTransaction(async (tx) => {
    const about = await tx.hrSalaryCorrection.findUnique({ where: { id }, select: { userId: true } });
    if (about) await tx.$queryRaw`SELECT id FROM \`User\` WHERE id = ${about.userId} FOR UPDATE`;
    await tx.$queryRaw`SELECT id FROM \`HrSalaryCorrection\` WHERE id = ${id} FOR UPDATE`;
    const row = await tx.hrSalaryCorrection.findUnique({ where: { id }, omit: { detailsEnc: false } });
    if (row?.id !== id) throw salaryNotFound();
    if (sameUserId(row.userId, actor.id)) throw salaryOwn("Nobody decides about their own pay.");
    await assertHrUserNotErased(tx, row.userId);
    if (row.version !== version) throw salaryChanged();
    // The open one first: this waits for a run that is paying it right now, and then that one is the last. By its id, as the run locks it.
    const open = await tx.hrSalaryCorrection.findUnique({ where: { openKey: openKeyOf(row.userId, row.forMonth) }, select: { id: true } });
    const [still] = open ? await tx.$queryRaw<Array<{ openKey: string | null }>>`SELECT openKey FROM \`HrSalaryCorrection\` WHERE id = ${open.id} FOR UPDATE` : [];
    if (still && still.openKey !== null) throw salaryState("Another correction for this person and month is open. Reject it first, record this, then check the month again.");
    const details = openCorrection(row);
    if (details === null || !(await lastPaid(tx, [row])).has(id)) throw salaryState("Record this on the last paid correction of this person and month.");
    const now = stillTooHigh(monthOf(details));
    const back = lines.map((l) => ({ code: l.code, label: now.find((x) => x.code === l.code)?.label ?? "", amount: rupees(l.amount) }));
    if (back.some((l) => l.amount > (now.find((x) => x.code === l.code)?.amount ?? 0n))) throw salaryInvalid("More was given back than lies too high.");
    const { details: next, own } = afterReturn(details, back, { note, byId: actor.id, at: new Date().toISOString() });
    await tx.hrSalaryCorrection.update({ where: { id }, data: { detailsEnc: sealHrText(ENTITY, id, "details", pack(next)), version: { increment: 1 } }, select: { id: true } });
    if (own > 0n) await payReturned(tx, actor, row, own, note);
    await salaryAudit(tx, actor, "correction_returned", ENTITY, id, { subjectUserId: row.userId, forMonth: row.forMonth });
  });
  return correctionView(id);
}

/** For the next run, as neither pay nor a repaid expense. While no approved run has paid it, it stays open: also when a run with it is thrown away. */
async function payReturned(tx: Tx, actor: SalaryActor, { userId, forMonth }: OfMonth, own: Paise, note: string): Promise<void> {
  const itemId = randomUUID();
  const details: ItemDetails = { label: `Contribution returned by the authority, ${payrollMonthLabel(forMonth)}`, amount: amountText(own), agreement: note, instalment: null, yearlyInterestPercent: null, ground: null };
  await tx.hrSalaryItem.create({ data: { id: itemId, kind: "RETURN", userId, month: forMonth, state: "ACTIVE", detailsEnc: sealItem(itemId, details), createdById: actor.id, updatedById: actor.id, writerIds: [actor.id] }, select: { id: true } });
}

/** The difference as it is today, and what it was measured against. null: there is none, or it can't be worked out. */
async function differenceNow({ userId, forMonth }: OfMonth): Promise<{ found: Found; last: HrSalaryCorrection | undefined } | null> {
  const run = await prisma.hrSalaryRun.findFirst({ where: { kind: "MONTH", month: forMonth, state: APPROVED }, omit: { saltEnc: false } });
  const result = run?.calcId ? await prisma.hrSalaryResult.findFirst({ where: { calcId: run.calcId, userId, state: "OK" }, omit: { inputEnc: false, resultEnc: false } }) : null;
  const stored = result && openStored(result);
  if (!run || !stored) return null;
  const [{ found, last }] = await differencesOf(run, new Map([[userId, stored]]));
  const difference = found();
  return difference !== null && "mac" in difference ? { found: difference, last } : null;
}
