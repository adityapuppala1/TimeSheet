/**
 * The log of a request: who did or opened what, and when. ONLY EVER ADDED TO. No route, setting or job changes or removes an entry; it goes with the
 * whole request, years later (upkeep.ts). Nothing else may write to the table: tests/unit/buddy-investigations.test.ts reads the source for it.
 *
 * IT SHOWS GAPS. Entries are numbered within the request, and each has a mark over itself and the mark of the one before it, made with the
 * request's key. How many there are is written in the request, with a mark as well. So an entry that somebody changed or removed in the database
 * is seen, by whoever looks at the log and by the next opening, which is then refused. (Whoever puts back a whole earlier copy of all of these rows
 * is not seen: nothing inside one database can show that.)
 *
 * DAMAGE STAYS. Every new entry first compares the end of the log with what the request says. If the two don't fit, the entry is written all the same, but the
 * request never gets a valid mark again (`DAMAGED`): writing on, stopping or closing can't hide what was there before.
 *
 * IT CAN'T BE BURIED. Everybody who may look can page back to the first entry, and a request takes only so many openings a day (`assertRoom`). The whole log is
 * checked before an opening, in a snapshot of its own (`checkLog`); under the lock only what came after is (`isStillWhole`), so a long log holds up nobody.
 */
import type { Prisma } from "@prisma/client";
import { BUDDY_INVESTIGATION_LIMITS, type BuddyInvestigationEventKind } from "@timesheet/shared";
import { AppError } from "../../../middleware/error.js";
import type { BuddyDb } from "../tx.js";
import { DAY_MS, type InvestigationCipher, type InvestigationRow } from "./scope.js";

const ENTRY = { no: true, what: true, byId: true, position: true, fromSeq: true, toSeq: true, messages: true, fileId: true, at: true, mark: true } as const satisfies Prisma.BuddyInvestigationEventSelect;
type EntryRow = Prisma.BuddyInvestigationEventGetPayload<{ select: typeof ENTRY }>;
type Entry = Omit<EntryRow, "no" | "mark">;
export interface NewEntry {
  what: BuddyInvestigationEventKind;
  byId: string;
  at: Date;
  position?: number;
  fromSeq?: number;
  toSeq?: number;
  messages?: number;
  fileId?: string;
}

const textOf = (no: number, before: string, e: Entry): string => JSON.stringify([1, no, before, e.what, e.byId, e.position, e.fromSeq, e.toSeq, e.messages, e.fileId, e.at.getTime()]);
const countText = (entries: number, last: string): string => JSON.stringify(["count", entries, last]);

/** By the clock of the database. Never the app server's: that one can be wrong, and nobody would see it. */
export async function dbNow(db: BuddyDb): Promise<Date> {
  const [{ at }] = await db.$queryRaw<{ at: string }[]>`SELECT CAST(UTC_TIMESTAMP(3) AS CHAR) AS at`;
  return new Date(`${at.replace(" ", "T")}Z`);
}

/** What stands in the request once its log was found damaged. No mark ever looks like it. */
export const DAMAGED = "damaged";
type Counted = Pick<InvestigationRow, "id" | "entries" | "entriesMark">;
const newest = (db: BuddyDb, id: string) => db.buddyInvestigationEvent.findFirst({ where: { investigationId: id }, orderBy: { no: "desc" }, select: { no: true, mark: true } });
const isEnd = (row: Counted, words: InvestigationCipher, last: { no: number; mark: string } | null): boolean => last !== null && last.no === row.entries && words.mark(countText(row.entries, last.mark)) === row.entriesMark;

/**
 * Adds one entry. The request's row is locked, so its number is free. `whileOpen`: only if access still runs at this very statement, by the clock of
 * the database. false: it does not, and nothing was written.
 * `words` null: its key can't be opened. Then the entry has no mark, and the log is damaged.
 */
export async function addEntry(tx: BuddyDb, row: Counted, words: InvestigationCipher | null, entry: NewEntry, whileOpen = false): Promise<boolean> {
  const last = await newest(tx, row.id);
  const first = entry.what === "ASKED" && last === null && row.entries === 0 && row.entriesMark === "";
  // After both, also when somebody changed one of them: what is found wrong must be written down.
  const no = Math.max(row.entries, last?.no ?? 0) + 1;
  const e: Entry = { what: entry.what, byId: entry.byId, at: entry.at, position: entry.position ?? null, fromSeq: entry.fromSeq ?? null, toSeq: entry.toSeq ?? null, messages: entry.messages ?? null, fileId: entry.fileId ?? null };
  const before = last?.no === no - 1 ? last.mark : "";
  const mark = words === null ? DAMAGED : words.mark(textOf(no, before, e));
  const written = await tx.$executeRaw`
    INSERT INTO \`BuddyInvestigationEvent\` (investigationId, \`no\`, what, byId, position, fromSeq, toSeq, messages, fileId, \`at\`, mark)
    SELECT i.id, ${no}, ${e.what}, ${e.byId}, ${e.position}, ${e.fromSeq}, ${e.toSeq}, ${e.messages}, ${e.fileId}, ${e.at}, ${mark}
    FROM \`BuddyInvestigation\` i WHERE i.id = ${row.id} AND (${whileOpen ? 0 : 1} = 1 OR (i.state = 'APPROVED' AND i.accessEndsAt > UTC_TIMESTAMP(3)))`;
  if (written !== 1) return false;
  const entriesMark = words !== null && (first || isEnd(row, words, last)) ? words.mark(countText(no, mark)) : DAMAGED;
  await tx.buddyInvestigation.update({ where: { id: row.id }, data: { entries: no, entriesMark }, select: { id: true } });
  Object.assign(row, { entries: no, entriesMark });
  return true;
}

/** So many entries within a day are not somebody who reads. By the entry that far back, so it costs the same for every log. */
export async function assertRoom(tx: BuddyDb, id: string, now: Date): Promise<void> {
  const last = await newest(tx, id);
  const back = await tx.buddyInvestigationEvent.findFirst({ where: { investigationId: id, no: { lte: (last?.no ?? 0) - BUDDY_INVESTIGATION_LIMITS.opensPerDay + 1 } }, orderBy: { no: "desc" }, select: { at: true } });
  if (back && back.at.getTime() > now.getTime() - DAY_MS) throw new AppError(429, "This request was opened too often today. Try again tomorrow.", { code: "BUDDY_TOO_MANY" });
}

/** An entry can be judged only with the mark of the one before it. */
const isChanged = (e: EntryRow, before: string, words: InvestigationCipher): boolean => words.mark(textOf(e.no, before, e)) !== e.mark;
/** More missing numbers than these are not listed. The number in the request can be anything once somebody changed it. */
const MISSING_SHOWN = 500;

export interface InvestigationLog {
  /** In their order. */
  entries: (EntryRow & { changed: boolean })[];
  missing: number[];
  /** Something is missing or changed. */
  damaged: boolean;
}
/** `row` and the entries have to be from the same moment: `db` is a snapshot that `row` was read in (tx.ts), or holds the lock of the row. */
export async function readLog(db: BuddyDb, row: Counted, words: InvestigationCipher): Promise<InvestigationLog> {
  const rows = await db.buddyInvestigationEvent.findMany({ where: { investigationId: row.id }, orderBy: { no: "asc" }, select: ENTRY });
  const marks = new Map(rows.map((e) => [e.no, e.mark]));
  const entries = rows.map((e) => {
    const before = e.no === 1 ? "" : marks.get(e.no - 1);
    // Without the one before it nothing can be said about this one. That one is among the missing.
    return { ...e, changed: before !== undefined && isChanged(e, before, words) };
  });
  const last = rows.at(-1);
  const missing: number[] = [];
  let next = 1;
  for (const no of [...rows.map((e) => e.no), Math.max(row.entries, last?.no ?? 0) + 1]) {
    for (; next < no && missing.length < MISSING_SHOWN; next += 1) missing.push(next);
    next = no + 1;
  }
  return { entries, missing, damaged: missing.length > 0 || entries.some((e) => e.changed) || !isEnd(row, words, last ?? null) };
}
/** Older than `before`, the newest first. `more`: there are still older ones. */
export async function readLogPage(db: BuddyDb, id: string, words: InvestigationCipher, before: number, take: number): Promise<{ entries: InvestigationLog["entries"]; more: boolean }> {
  const rows = await db.buddyInvestigationEvent.findMany({ where: { investigationId: id, no: { lt: before } }, orderBy: { no: "desc" }, take: take + 1, select: ENTRY });
  const entries = rows.slice(0, take).map((e, n) => {
    const older = rows.at(n + 1);
    if (e.no === 1) return { ...e, changed: isChanged(e, "", words) };
    return { ...e, changed: older?.no === e.no - 1 && isChanged(e, older.mark, words) };
  });
  return { entries, more: rows.length > take };
}

/** After one of these nothing opens any more, whatever the request itself says. */
const ENDS: ReadonlySet<string> = new Set(["REFUSED", "STOPPED", "SCOPE_WRONG"]);
export interface CheckedLog {
  whole: boolean;
  no: number;
  mark: string;
}
/** The whole log. `db` as for `readLog`. */
export async function checkLog(db: BuddyDb, row: Counted, words: InvestigationCipher): Promise<CheckedLog> {
  const { entries, damaged } = await readLog(db, row, words);
  const last = entries.at(-1);
  return { whole: !damaged && !entries.some((e) => ENDS.has(e.what)), no: last?.no ?? 0, mark: last?.mark ?? "" };
}
/** Under the lock: everything `checkLog` saw is still there, and what was added since then follows from it. */
export async function isStillWhole(tx: BuddyDb, row: Counted, words: InvestigationCipher, checked: CheckedLog): Promise<boolean> {
  if (!checked.whole) return false;
  const where = { investigationId: row.id };
  const [count, tail] = await Promise.all([tx.buddyInvestigationEvent.count({ where: { ...where, no: { lte: checked.no } } }), tx.buddyInvestigationEvent.findMany({ where: { ...where, no: { gte: checked.no } }, orderBy: { no: "asc" }, select: ENTRY })]);
  if (count !== checked.no || tail[0]?.no !== checked.no || tail[0].mark !== checked.mark) return false;
  const follows = tail.slice(1).every((e, n) => e.no === tail[n].no + 1 && !isChanged(e, tail[n].mark, words) && !ENDS.has(e.what));
  return follows && isEnd(row, words, tail.at(-1)!);
}
