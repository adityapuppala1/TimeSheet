/** The requests and their log, for whoever may look (people.ts). Never a message. Readable also when the switch or the plan ended. */
import { Prisma } from "@prisma/client";
import { BUDDY_INVESTIGATION_LIMITS, buddyInvestigationLogQuery, buddyInvestigationsQuery, type BuddyInvestigationItem, type BuddyInvestigationList, type BuddyInvestigationLogEntry, type BuddyInvestigationLogPage, type BuddyInvestigationState, type BuddyInvestigationsAccess, type BuddyInvestigationView, type BuddyPersonView } from "@timesheet/shared";
import { prisma } from "../../../config/prisma.js";
import { investigationsAreOn, whyInvestigationsAreOff, type BuddyUser } from "../gate.js";
import { namePeople } from "../people.js";
import { buddySnapshot, type BuddyDb } from "../tx.js";
import { isRunning } from "./decide.js";
import { dbNow, readLog, readLogPage, type InvestigationLog } from "./log.js";
import { separatePeople, type People } from "../../separate-people.js";
import { couldDecide, counted, findRequest, isAsker, joinedLater, joinedOf, mayAsk, NOT_SEPARATE, readStandings, stillSeparate, tiedTo, viewerFrom, viewerOf, visibleTo, whyYouCant, type Viewer } from "./people.js";
import { CLOSING, DETAILS, INVESTIGATION, investigationCipher, namedItem, noteItem, readDetails, readNamed, type InvestigationRow } from "./scope.js";

export async function investigationsAccess(user: BuddyUser): Promise<BuddyInvestigationsAccess> {
  const nothing = { mayAsk: false, mayApprove: false, records: false, waiting: 0 };
  const me = (await readStandings(prisma, user.id)).get(user.id);
  if (!me) return nothing;
  const [on, now, seen] = await Promise.all([investigationsAreOn(user), dbNow(prisma), prisma.$queryRaw<unknown[]>`SELECT i.id FROM \`BuddyInvestigation\` i WHERE ${visibleTo(me)} LIMIT 1`]);
  if (!on) return { ...nothing, records: seen.length > 0 };
  const waiting = me.approver && me.waitsUntil === null
    ? await prisma.$queryRaw<{ askedById: string; askedBehind: string }[]>`
        SELECT i.askedById, i.askedBehind FROM \`BuddyInvestigation\` i
        WHERE i.state = 'WAITING' AND i.lapsesAt > ${now} AND i.askedById <> ${me.id} AND ${visibleTo({ ...me, superAdmin: false })} AND NOT ${joinedLater(me.id)}
          AND NOT EXISTS (SELECT 1 FROM \`BuddyInvestigationApproval\` a WHERE a.investigationId = i.id AND a.approverId = ${me.id})`
    : [];
  const people = await separatePeople(prisma, [me.id, ...waiting.map((r) => r.askedById)]);
  return { mayAsk: mayAsk(me, now), mayApprove: me.waitsUntil === null && counted(me, now), records: seen.length > 0, waiting: waiting.filter((r) => tiedTo(people, me, r) === null).length };
}

/** A request that ran out of time is over, whether or not the job that writes it down has run. */
const stateOf = (row: InvestigationRow, now: Date): BuddyInvestigationState => (row.state === "WAITING" && row.lapsesAt <= now ? "LAPSED" : (row.state as BuddyInvestigationState));
const byId = (people: readonly BuddyPersonView[]) => {
  const all = new Map(people.map((p) => [p.id, p]));
  return (id: string): BuddyPersonView => all.get(id)!;
};

/** Read together with the requests, from one moment (tx.ts). */
interface Marks {
  /** Requests that were found changed. Nothing opens for them any more. */
  wrong: ReadonlySet<string>;
  /** Those with a chat this person is or was in by now. */
  joined: ReadonlySet<string>;
}
async function marksOf(db: BuddyDb, userId: string, ids: readonly string[]): Promise<Marks> {
  const wrong = await db.buddyInvestigationEvent.findMany({ where: { investigationId: { in: [...ids] }, what: "SCOPE_WRONG" }, select: { investigationId: true } });
  return { wrong: new Set(wrong.map((e) => e.investigationId)), joined: await joinedOf(db, ids, userId) };
}
interface Moment extends Marks {
  now: Date;
  /** Why this person can't use investigations now, or null. */
  off: "OFF" | "ROLE" | null;
  /** Asked about this person and whoever asked. */
  people: People;
}
async function momentFor(user: BuddyUser, rows: readonly InvestigationRow[], marks: Marks): Promise<Moment> {
  const [now, off, people] = await Promise.all([dbNow(prisma), whyInvestigationsAreOff(user), separatePeople(prisma, [user.id, ...rows.map((row) => row.askedById)])]);
  return { now, off, people, ...marks };
}

async function viewItems({ standing, ...holder }: Viewer, rows: readonly InvestigationRow[], { now, off, wrong, joined, people }: Moment): Promise<BuddyInvestigationItem[]> {
  const opened = rows.map((row) => {
    const words = investigationCipher(holder, row);
    return { row, details: readDetails(words.open(row.detailsEnc, DETAILS)), named: row.chats.map((c) => readNamed(words.open(c.namedEnc, namedItem(c.position)))) };
  });
  const person = byId(await namePeople(holder.orgId, opened.flatMap(({ row, named }) => [row.askedById, ...named.flatMap((n) => n.personIds)])));
  return opened.map(({ row, details, named }) => {
    const state = stateOf(row, now);
    const mine = isAsker(standing, row);
    const undecided = off === null && state === "WAITING" && !joined.has(row.id) && !row.approvals.some((a) => a.approverId === standing.id);
    const unended = isRunning(row, now) && !wrong.has(row.id);
    // A role that can't use investigations says nothing about somebody else's access.
    const paused = unended && (mine || off === "OFF") ? off : null;
    const running = unended && paused === null;
    const could = undecided && couldDecide(people, standing, row);
    const tie = undecided && !could && row.askedById !== standing.id && counted(standing, row.createdAt) ? tiedTo(people, standing, row) : null;
    return {
      id: row.id,
      title: details.title,
      askedBy: person(row.askedById),
      at: row.createdAt.toISOString(),
      state,
      chats: row.chats.map((c, n) => ({ position: c.position, kind: c.kind as "DIRECT" | "GROUP", name: named[n].name, people: named[n].personIds.map(person), result: row.approvedAt === null ? null : (c.result as "FOUND" | "NONE" | "SEVERAL") })),
      from: row.fromAt.toISOString(),
      to: row.toAt.toISOString(),
      fromDay: details.from,
      toDay: details.to,
      days: row.days,
      approvals: row.approvals.filter((a) => a.decision === "APPROVED").length,
      lapsesAt: state === "WAITING" ? row.lapsesAt.toISOString() : null,
      accessEndsAt: row.accessEndsAt?.toISOString() ?? null,
      open: running && !(mine && (standing.waitsUntil !== null || !stillSeparate(people, row))),
      paused,
      mine,
      mayDecide: could && standing.waitsUntil === null,
      cantDecide: tie && whyYouCant(tie),
      waitsUntil: (mine && running) || could ? (standing.waitsUntil?.toISOString() ?? null) : null
    };
  });
}

const CURSOR = /^(\d{1,15})_([0-9a-f-]{36})$/;
export async function listInvestigations(user: BuddyUser, query: unknown): Promise<BuddyInvestigationList> {
  const { cursor, limit } = buddyInvestigationsQuery.parse(query);
  const me = (await readStandings(prisma, user.id)).get(user.id);
  if (!me) return { requests: [], cursor: null };
  const [, at, last] = CURSOR.exec(cursor ?? "") ?? [];
  const before = at === undefined ? null : new Date(Number(at));
  const older = before === null ? Prisma.empty : Prisma.sql`AND (i.createdAt < ${before} OR (i.createdAt = ${before} AND i.id < ${last}))`;
  const ids = (await prisma.$queryRaw<{ id: string }[]>`SELECT i.id FROM \`BuddyInvestigation\` i WHERE ${visibleTo(me)} ${older} ORDER BY i.createdAt DESC, i.id DESC LIMIT ${limit + 1}`).map((r) => r.id);
  if (ids.length === 0) return { requests: [], cursor: null };
  const page = ids.slice(0, limit);
  const { all, marks } = await buddySnapshot(async (tx) => ({ all: await tx.buddyInvestigation.findMany({ where: { id: { in: page } }, select: INVESTIGATION }), marks: await marksOf(tx, user.id, page) }));
  const found = new Map(all.map((row) => [row.id, row]));
  const rows = page.flatMap((id) => found.get(id) ?? []);
  const end = rows.at(-1);
  return { requests: await viewItems(await viewerFrom(me), rows, await momentFor(user, rows, marks)), cursor: ids.length > limit && end ? `${end.createdAt.getTime()}_${end.id}` : null };
}

const viewEntry = (e: InvestigationLog["entries"][number], person: (id: string) => BuddyPersonView): BuddyInvestigationLogEntry => ({
  no: e.no,
  what: e.what as BuddyInvestigationLogEntry["what"],
  by: person(e.byId),
  at: e.at.toISOString(),
  position: e.position,
  messages: e.messages,
  fromSeq: e.fromSeq,
  toSeq: e.toSeq,
  fileId: e.fileId,
  ...(e.changed ? { changed: true as const } : {})
});
/** Back to the first entry, however many came after it. */
export async function olderEntries(user: BuddyUser, id: string, query: unknown): Promise<BuddyInvestigationLogPage> {
  const viewer = await viewerOf(user.id);
  const row = await findRequest(prisma, viewer.standing, id);
  const { before } = buddyInvestigationLogQuery.parse(query);
  const { entries, more } = await readLogPage(prisma, id, investigationCipher(viewer, row), before, BUDDY_INVESTIGATION_LIMITS.logPage);
  const person = byId(await namePeople(viewer.orgId, entries.map((e) => e.byId)));
  return { log: entries.map((e) => viewEntry(e, person)), before: more ? entries.at(-1)!.no : null };
}

export async function viewInvestigation(user: BuddyUser, id: string): Promise<BuddyInvestigationView> {
  const viewer = await viewerOf(user.id);
  const { row, words, log, marks } = await buddySnapshot(async (tx) => {
    const found = await findRequest(tx, viewer.standing, id);
    const cipher = investigationCipher(viewer, found);
    return { row: found, words: cipher, log: await readLog(tx, found, cipher), marks: await marksOf(tx, user.id, [id]) };
  });
  const moment = await momentFor(user, [row], marks);
  const [item] = await viewItems(viewer, [row], moment);
  const shown = log.entries.slice(-BUDDY_INVESTIGATION_LIMITS.logPage).reverse();
  const mine = item.mayDecide || (item.waitsUntil !== null && !item.mine) ? viewer.standing.approver : null;
  const person = byId(await namePeople(viewer.orgId, [row.endedById, mine?.chosenById, ...row.approvals.flatMap((a) => [a.approverId, a.chosenById]), ...shown.map((e) => e.byId)]));
  return {
    ...item,
    open: item.open && !log.damaged,
    paused: log.damaged ? null : item.paused,
    // For whoever would read, and only where nothing else has ended it.
    closedBecause: item.mine && moment.off === null && isRunning(row, moment.now) && !moment.wrong.has(row.id) && !log.damaged && !stillSeparate(moment.people, row) ? NOT_SEPARATE : null,
    reason: readDetails(words.open(row.detailsEnc, DETAILS)).reason,
    scopeHash: row.scopeHash,
    decisions: row.approvals.map((a) => ({ by: person(a.approverId), decision: a.decision as "APPROVED" | "REFUSED", at: a.at.toISOString(), note: words.open(a.noteEnc, noteItem(a.approverId)), approverSince: a.approverSince.toISOString(), chosenBy: a.chosenById === null ? null : person(a.chosenById) })),
    youAsApprover: mine && { approverSince: mine.since.toISOString(), chosenBy: mine.chosenById === null ? null : person(mine.chosenById) },
    log: shown.map((e) => viewEntry(e, person)),
    logMore: log.entries.length > shown.length,
    logBefore: log.entries.length > shown.length ? shown.at(-1)!.no : null,
    logMissing: log.missing,
    logDamaged: log.damaged,
    endedAt: (item.state === "LAPSED" ? row.lapsesAt : row.endedAt)?.toISOString() ?? null,
    endedBy: row.endedById === null ? null : person(row.endedById),
    closing: words.open(row.closingEnc, CLOSING),
    mayStop: item.state === "WAITING" || isRunning(row, moment.now),
    mayClose: moment.off === null && item.mine && row.approvedAt !== null && row.closingEnc === null
  };
}
