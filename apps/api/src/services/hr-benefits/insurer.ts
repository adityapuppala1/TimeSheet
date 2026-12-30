/**
 * The monthly file for an insurer: who was added, changed and removed since the last closed month of that plan. It is worked out by
 * comparing every cover that has begun with what the closed files said about it, so whatever was wrong or late in one month, a last day
 * that moved included, appears in the next.
 *
 * A CLOSED MONTH NEVER CHANGES: its lines are stored sealed, cell by cell, and the CSV is written from them in their stored order. The
 * hash of the first CSV is checked at every download. Only an erasure empties lines.
 *
 * NOTHING IS SENT. The file leaves the system when somebody who runs benefits downloads it, and that is on record first.
 */
import { createHash, randomUUID } from "node:crypto";
import { HR_BENEFIT_CHANGE_LABELS, HR_BENEFIT_INSURER_HEADS, HR_BENEFIT_LEVEL_LABELS, HR_BENEFIT_RELATION_LABELS, hrBenefitMonthSchema, type HrBenefitInsurerFileView, type HrBenefitInsurerPreview, type HrBenefitLevel, type HrBenefitLineChange } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { AppError } from "../../middleware/error.js";
import { CSV_EOL, csvCell, UTF8_BOM } from "../../utils/csv.js";
import { hrOrgTransaction } from "../hr-organisation/org-shared.js";
import { openHrText } from "../hr-support/seal.js";
import { addDays, assertBenefitDesk, auditBenefit, benefitNotFound, benefitState, benefitToday, dateOf, dayOf, lastDayOf, lockBenefitPlan, openDetails, sealDetails, type HrBenefitActor, type Tx } from "./core.js";
import { coverEnd } from "./rules.js";

const FILE = "HrBenefitInsurerFile";
export const SELF_KEY = "SELF";
const CLOSE_LIMITS = { timeout: 60_000 };

/* ---------- Comparing (pure) ---------- */

/** One person on one cover. `cells`: HR_BENEFIT_INSURER_HEADS without the first and the last. */
export interface InsurerCover {
  userId: string;
  enrolmentId: string;
  memberKey: string;
  startsOn: string;
  endsOn: string | null;
  cells: string[];
}
/** What a closed file said, oldest first. cells null: erased. */
export interface InsurerBook {
  userId: string;
  enrolmentId: string;
  memberKey: string;
  change: HrBenefitLineChange;
  cells: string[] | null;
}
export interface InsurerLine {
  userId: string;
  enrolmentId: string;
  memberKey: string;
  change: HrBenefitLineChange;
  /** Every cell of the line, in the order of the heads. */
  cells: string[];
}
const keyOf = (x: { userId: string; memberKey: string }) => `${x.userId}|${x.memberKey}`;
const group = <T extends { userId: string; memberKey: string }>(rows: readonly T[]): Map<string, T[]> => {
  const out = new Map<string, T[]>();
  for (const r of rows) out.set(keyOf(r), [...(out.get(keyOf(r)) ?? []), r]);
  return out;
};
const lineOf = (who: Pick<InsurerLine, "userId" | "enrolmentId" | "memberKey">, change: HrBenefitLineChange, cells: readonly string[], to: string): InsurerLine => ({ userId: who.userId, enrolmentId: who.enrolmentId, memberKey: who.memberKey, change, cells: [HR_BENEFIT_CHANGE_LABELS[change], ...cells, to] });
/** The cells between the change and the last day; the last of them is the first day of cover. */
const factsOf = (cells: readonly string[]) => cells.slice(1, -1);

/** What the insurer was last told about one cover. to null: it runs. */
interface Told {
  who: InsurerBook;
  facts: string[];
  from: string;
  to: string | null;
}
function toldBy(books: readonly InsurerBook[]): Map<string, Told> {
  const out = new Map<string, Told>();
  for (const who of books) {
    if (who.cells === null) continue;
    const facts = factsOf(who.cells);
    const from = facts.at(-1)!;
    // A cover that takes the place of another one says that the other ended the day before.
    if (who.change === "CHANGED") for (const [id, t] of out) if (id !== who.enrolmentId && t.to === null) out.set(id, { ...t, to: addDays(from, -1) });
    out.set(who.enrolmentId, { who, facts, from, to: who.change === "REMOVED" ? who.cells.at(-1)! : null });
  }
  return out;
}

/** Without a day in between, a new cover takes the place of the open one in one line. */
function changeOf(open: Told | null, endOf: ReadonlyMap<string, string | null>, c: InsurerCover, known: Told | undefined): "CHANGED" | "ADDED" {
  if (!open || known) return "ADDED";
  const end = endOf.get(open.who.enrolmentId);
  return !end || addDays(end, 1) === c.startsOn ? "CHANGED" : "ADDED";
}
/** A cover that was cancelled leaves no last day of its own: then its first day is the last. */
const closingLines = (open: Told | null, endOf: ReadonlyMap<string, string | null>): InsurerLine[] => (open ? [lineOf(open.who, "REMOVED", open.facts, endOf.get(open.who.enrolmentId) ?? open.from)] : []);
/** Told as begun and ended, and it never counted: the insurer hears that it ended on its first day. */
const undoneLines = (told: ReadonlyMap<string, Told>, begun: ReadonlyMap<string, unknown>): InsurerLine[] =>
  [...told].flatMap(([id, t]) => (!begun.has(id) && t.to !== null && t.to > t.from ? [lineOf(t.who, "REMOVED", t.facts, t.from)] : []));
/** The lines of a cover that is over. `known`: what was told, and that it had ended. */
function endedLines(c: InsurerCover, known: Told | undefined): InsurerLine[] {
  if (known?.to === c.endsOn) return [];
  const gone = lineOf(c, "REMOVED", c.cells, c.endsOn!);
  return known ? [gone] : [lineOf(c, "ADDED", c.cells, ""), gone];
}
const changedLines = (c: InsurerCover, known: Told): InsurerLine[] => (known.facts.some((cell, i) => cell !== c.cells[i]) ? [lineOf(c, "CHANGED", c.cells, "")] : []);
/**
 * One person of one plan. Every cover that has begun is held against what was told about that cover, oldest first, so that none is left
 * out, however short it was, and an end that moved is told again with the right day.
 */
function linesOfOne(covers: readonly InsurerCover[], books: readonly InsurerBook[], last: string): InsurerLine[] {
  const begun = covers.filter((c) => c.startsOn <= last).sort((a, b) => a.startsOn.localeCompare(b.startsOn));
  const endOf = new Map(begun.map((c) => [c.enrolmentId, c.endsOn]));
  const told = toldBy(books);
  const out = undoneLines(told, endOf);
  // The cover the insurer takes for running.
  let open = [...told.values()].find((t) => t.to === null) ?? null;
  const close = () => {
    out.push(...closingLines(open, endOf));
    open = null;
  };
  for (const c of begun) {
    const known = told.get(c.enrolmentId);
    const runs = c.endsOn === null || c.endsOn >= last;
    if (known?.to === null) {
      if (!runs) continue;
      out.push(...changedLines(c, known));
      open = null;
    } else if (runs) {
      const change = changeOf(open, endOf, c, known);
      if (change === "CHANGED") open = null;
      close();
      out.push(lineOf(c, change, c.cells, ""));
    } else {
      if (!known && open && open.from <= c.startsOn) close();
      out.push(...endedLines(c, known));
    }
  }
  close();
  return out;
}
/** Everything that is new since `books`, as of `last`, the last day of the month. By employee, the employee first; of one person in the order it happened. */
export function insurerLines(covers: readonly InsurerCover[], books: readonly InsurerBook[], last: string): InsurerLine[] {
  const [byCover, byBook] = [group(covers), group(books)];
  const all = [...new Set([...byCover.keys(), ...byBook.keys()])].map((key) => linesOfOne(byCover.get(key) ?? [], byBook.get(key) ?? [], last)).filter((lines) => lines.length > 0);
  // The name as it is now, so that a family stays together whatever older lines say.
  const employee = new Map([...all.map(([l]) => [l!.userId, l!.cells[1]!] as const), ...covers.map((c) => [c.userId, c.cells[0]!] as const)]);
  const rank = (lines: readonly InsurerLine[]) => {
    const l = lines.at(-1)!;
    return [employee.get(l.userId)!, l.userId, l.memberKey === SELF_KEY ? "0" : "1", l.cells[2]!, l.memberKey];
  };
  return all
    .sort((a, b) => {
      const [x, y] = [rank(a), rank(b)];
      return x.reduce((order, part, i) => order || part.localeCompare(y[i]!, "en"), 0);
    })
    .flat();
}
/** Every cell neutralised, so that no name can run as a formula. */
export const insurerCsv = (lines: readonly (readonly string[])[]): string => UTF8_BOM + [HR_BENEFIT_INSURER_HEADS, ...lines].map((cells) => cells.map(csvCell).join(",")).join(CSV_EOL) + CSV_EOL;
const hashOf = (csv: string) => createHash("sha256").update(csv, "utf8").digest("hex");

/* ---------- Reading ---------- */

async function coversOf(db: Tx, planId: string, last: string, userId?: string): Promise<InsurerCover[]> {
  const rows = await db.hrBenefitEnrolment.findMany({ where: { planId, userId, choice: "ENROL", status: "APPROVED", startsOn: { lte: dateOf(last) } }, select: { id: true, userId: true, level: true, startsOn: true, endsOn: true, leftOn: true, leftFinal: true, memberNumberEnc: true } });
  const [users, covered] = [
    new Map((await db.user.findMany({ where: { id: { in: rows.map((r) => r.userId) } }, select: { id: true, name: true, lastWorkingDate: true } })).map((u) => [u.id, u])),
    await db.hrBenefitCovered.findMany({ where: { enrolmentId: { in: rows.map((r) => r.id) } } })
  ];
  const members = new Map((await db.hrBenefitFamilyMember.findMany({ where: { id: { in: covered.map((c) => c.memberId) } }, select: { id: true, detailsEnc: true } })).map((m) => [m.id, openDetails("HrBenefitFamilyMember", m.id, m.detailsEnc)]));
  const byChoice = new Map<string, string[]>();
  for (const c of covered) byChoice.set(c.enrolmentId, [...(byChoice.get(c.enrolmentId) ?? []), c.memberId]);
  return rows.flatMap((r) => {
    const user = users.get(r.userId);
    const [startsOn, endsOn] = [dayOf(r.startsOn), coverEnd(r, user?.lastWorkingDate ?? null)];
    // Approved for somebody who left before the first day.
    if (!user || (endsOn !== null && endsOn < startsOn)) return [];
    const [level, number] = [HR_BENEFIT_LEVEL_LABELS[r.level as HrBenefitLevel], openHrText("HrBenefitEnrolment", r.id, "memberNumber", r.memberNumberEnc) ?? ""];
    const one = (memberKey: string, name: string, relation: string, bornOn: string): InsurerCover => ({ userId: r.userId, enrolmentId: r.id, memberKey, startsOn, endsOn, cells: [user.name, name, relation, bornOn, level, number, startsOn] });
    return [one(SELF_KEY, user.name, "Employee", ""), ...(byChoice.get(r.id) ?? []).flatMap((id) => {
      const m = members.get(id);
      return m ? [one(id, m.name, HR_BENEFIT_RELATION_LABELS[m.relation], m.bornOn)] : [];
    })];
  });
}
async function booksOf(db: Tx, planId: string, userId?: string): Promise<InsurerBook[]> {
  const months = new Map((await db.hrBenefitInsurerFile.findMany({ where: { planId }, select: { id: true, month: true } })).map((f) => [f.id, f.month]));
  const rows = await db.hrBenefitInsurerLine.findMany({ where: { planId, userId }, select: { id: true, fileId: true, position: true, userId: true, enrolmentId: true, memberKey: true, change: true, detailsEnc: true } });
  return rows
    .sort((a, b) => months.get(a.fileId)!.localeCompare(months.get(b.fileId)!) || a.position - b.position)
    .map((r) => ({ userId: r.userId, enrolmentId: r.enrolmentId, memberKey: r.memberKey, change: r.change as HrBenefitLineChange, cells: r.detailsEnc === null ? null : openDetails("HrBenefitInsurerLine", r.id, r.detailsEnc) }));
}

/** Months go in order, and none that has not begun. */
async function assertMonth(db: Tx, planId: string, month: string): Promise<void> {
  if (month > benefitToday().slice(0, 7)) throw benefitState("This month has not begun.");
  const latest = await db.hrBenefitInsurerFile.findFirst({ where: { planId }, orderBy: { month: "desc" }, select: { month: true } });
  if (latest && month <= latest.month) throw benefitState("This month, or a later one, is closed already. A correction appears in the next file.", "HR_BENEFIT_MONTH_CLOSED");
}
const newLines = async (db: Tx, planId: string, month: string): Promise<InsurerLine[]> => insurerLines(await coversOf(db, planId, lastDayOf(month)), await booksOf(db, planId), lastDayOf(month));

/** An insurer takes the person, or somebody of their family, for covered, or has a wrong last day. Asked before an erasure. */
export async function isInsurerUntold(db: Tx, userId: string, today: string): Promise<boolean> {
  const plans = await db.hrBenefitInsurerLine.findMany({ where: { userId, detailsEnc: { not: null } }, select: { planId: true }, distinct: ["planId"] });
  for (const { planId } of plans) {
    // The file of a month that is not over tells of its last days already, so it is compared up to then.
    const latest = await db.hrBenefitInsurerFile.findFirst({ where: { planId }, orderBy: { month: "desc" }, select: { month: true } });
    const last = latest && lastDayOf(latest.month) > today ? lastDayOf(latest.month) : today;
    const [covers, books] = [await coversOf(db, planId, last, userId), await booksOf(db, planId, userId)];
    const runs = [...group(books).values()].some((mine) => [...toldBy(mine).values()].some((t) => t.to === null));
    if (runs || insurerLines(covers, books, last).length > 0) return true;
  }
  return false;
}

/* ---------- The desk ---------- */

export async function getInsurerFiles(actor: HrBenefitActor, planId: string): Promise<{ files: HrBenefitInsurerFileView[] }> {
  assertBenefitDesk(actor);
  const files = await prisma.hrBenefitInsurerFile.findMany({ where: { planId }, orderBy: { month: "desc" } });
  const [counts, erased, people] = await Promise.all([
    prisma.hrBenefitInsurerLine.groupBy({ by: ["fileId", "change"], where: { planId }, _count: true }),
    prisma.hrBenefitInsurerLine.groupBy({ by: ["fileId"], where: { planId, detailsEnc: null }, _count: true }),
    prisma.user.findMany({ where: { id: { in: files.map((f) => f.closedById) } }, select: { id: true, name: true } })
  ]);
  const count = (fileId: string, change: HrBenefitLineChange) => counts.find((c) => c.fileId === fileId && c.change === change)?._count ?? 0;
  return {
    files: files.map((f) => ({
      id: f.id,
      month: f.month,
      added: count(f.id, "ADDED"),
      changed: count(f.id, "CHANGED"),
      removed: count(f.id, "REMOVED"),
      erased: erased.find((e) => e.fileId === f.id)?._count ?? 0,
      closedAt: f.closedAt.toISOString(),
      closedBy: people.find((p) => p.id === f.closedById)?.name ?? "Former user"
    }))
  };
}
export async function previewInsurerFile(actor: HrBenefitActor, planId: string, query: unknown): Promise<HrBenefitInsurerPreview> {
  assertBenefitDesk(actor);
  const { month } = hrBenefitMonthSchema.parse(query);
  if ((await prisma.hrBenefitPlan.count({ where: { id: planId } })) === 0) throw benefitNotFound();
  await assertMonth(prisma, planId, month);
  await auditBenefit(prisma, actor, "insurer_previewed", "HrBenefitPlan", planId, { month });
  return { month, lines: (await newLines(prisma, planId, month)).map((l) => l.cells) };
}
export async function closeInsurerMonth(actor: HrBenefitActor, planId: string, body: unknown): Promise<{ files: HrBenefitInsurerFileView[] }> {
  assertBenefitDesk(actor);
  const { month } = hrBenefitMonthSchema.parse(body);
  const id = randomUUID();
  await hrOrgTransaction(async (tx) => {
    await lockBenefitPlan(tx, planId);
    await assertMonth(tx, planId, month);
    const lines = await newLines(tx, planId, month);
    await tx.hrBenefitInsurerFile.create({ data: { id, planId, month, sha256: hashOf(insurerCsv(lines.map((l) => l.cells))), closedById: actor.id }, select: { id: true } });
    const rows = lines.map(({ cells, ...l }, position) => {
      const lineId = randomUUID();
      return { ...l, id: lineId, fileId: id, planId, position, detailsEnc: sealDetails("HrBenefitInsurerLine", lineId, cells) };
    });
    for (let i = 0; i < rows.length; i += 500) await tx.hrBenefitInsurerLine.createMany({ data: rows.slice(i, i + 500) });
    await auditBenefit(tx, actor, "insurer_closed", FILE, id, { planId, month, rows: rows.length });
  }, () => benefitState("This month is closed already.", "HR_BENEFIT_MONTH_CLOSED"), CLOSE_LIMITS);
  return getInsurerFiles(actor, planId);
}

const erasedCells = (change: string) => [change, "Erased", "Erased", "", "", "", "", "", ""];
export async function downloadInsurerFile(actor: HrBenefitActor, id: string): Promise<{ text: string; name: string }> {
  assertBenefitDesk(actor);
  const file = await prisma.hrBenefitInsurerFile.findUnique({ where: { id }, select: { planId: true, month: true, sha256: true } });
  if (!file) throw benefitNotFound();
  const rows = await prisma.hrBenefitInsurerLine.findMany({ where: { fileId: id }, select: { id: true, change: true, detailsEnc: true }, orderBy: { position: "asc" } });
  await auditBenefit(prisma, actor, "insurer_downloaded", FILE, id, { planId: file.planId, month: file.month, rows: rows.length });
  const text = insurerCsv(rows.map((r) => (r.detailsEnc === null ? erasedCells(HR_BENEFIT_CHANGE_LABELS[r.change as HrBenefitLineChange]) : openDetails("HrBenefitInsurerLine", r.id, r.detailsEnc))));
  // Not what was closed, and nobody was erased: never hand it out as if it were.
  if (rows.every((r) => r.detailsEnc !== null) && hashOf(text) !== file.sha256) throw new AppError(500, "This file can't be read.", { code: "HR_BENEFIT_FILE_UNREADABLE" });
  return { text, name: `insurer-${file.month}.csv` };
}
