/**
 * Buddies, their requests, and blocks. One row is one person's view of another; two people are buddies when both rows say so.
 *
 *   A invites B     A: INVITED (with the note)
 *   B accepts       A: BUDDY, B: BUDDY. B inviting A while A's request waits is the same.
 *   B declines      A: DECLINED. A still sees a waiting request, and can only take it back.
 *   A blocks B      A: BLOCKED. B's row stays as it is, so B sees no difference.
 *   A unblocks B    both rows go: they are no longer buddies.
 */
import { Prisma } from "@prisma/client";
import { BUDDY_CHAT_LIMITS, buddyContactSchema, type BuddyContactInput, type BuddyContacts, type BuddyPeopleFound, type BuddyRelation } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { AppError } from "../../middleware/error.js";
import { openBuddyNote, sealBuddyNote } from "../../utils/buddy-crypto.js";
import { keepWithModule } from "../module-access.service.js";
import { PEOPLE_SEARCH_MAX, PEOPLE_SEARCH_MAX_QUERY, PEOPLE_SEARCH_MIN_QUERY } from "../people-search.service.js";
import { sendRefused } from "./access.js";
import { assertLineAllowed, cleanLine } from "./body.js";
import { directKeyOf, pairStates, type PairStates } from "./direct.js";
import { NO_CHAT, tell } from "./events.js";
import type { BuddyCaller } from "./gate.js";
import { countInvite } from "./limits.js";
import { assertReachable, namePeople, PERSON_SELECT, personNotFound, personView, REACHABLE_WHERE } from "./people.js";
import { newsOfBlock } from "./private/events.js";
import { gathered } from "./shared-read.js";
import { buddyTx, type BuddyDb } from "./tx.js";
import { isWrongKeys } from "./workspace-key.js";

const INCOMING_MAX = 100;

/* ---------- Reading ---------- */

/** Requests waiting for this person. One from somebody they blocked is not among them. */
async function incomingRows(userId: string) {
  const rows = await prisma.buddyContact.findMany({ where: { otherId: userId, state: "INVITED" }, orderBy: [{ createdAt: "desc" }, { userId: "asc" }], take: INCOMING_MAX, select: { userId: true, noteEnc: true, createdAt: true } });
  const blocked = await prisma.buddyContact.findMany({ where: { userId, state: "BLOCKED", otherId: { in: rows.map((row) => row.userId) } }, select: { otherId: true } });
  return rows.filter((row) => !blocked.some((b) => b.otherId === row.userId));
}
/** How many they are. One query for everybody who asks at this moment. */
const requestsNow = gathered<string, number>(200, async (userIds) => {
  const rows = await prisma.$queryRaw<{ otherId: string; n: number | bigint }[]>`
    SELECT r.otherId AS otherId, COUNT(*) AS n FROM \`BuddyContact\` r WHERE r.otherId IN (${Prisma.join([...new Set(userIds)])}) AND r.state = 'INVITED'
      AND NOT EXISTS (SELECT 1 FROM \`BuddyContact\` b WHERE b.userId = r.otherId AND b.otherId = r.userId AND b.state = 'BLOCKED') GROUP BY r.otherId`;
  const found = new Map(rows.map((row) => [row.otherId, Math.min(Number(row.n), INCOMING_MAX)]));
  return userIds.map((userId) => found.get(userId) ?? 0);
});
export const countRequests = ({ orgId, id }: BuddyCaller): Promise<number> => requestsNow(orgId, id);

function readNote(caller: BuddyCaller, fromId: string, stored: string | null): string | null {
  if (stored === null) return null;
  try {
    return openBuddyNote(stored, { orgId: caller.orgId, fromId, toId: caller.id }, caller.workspaceKey);
  } catch (error) {
    if (isWrongKeys(error)) return null;
    throw error;
  }
}

export async function getContacts(caller: BuddyCaller): Promise<BuddyContacts> {
  const [own, incoming] = await Promise.all([
    prisma.buddyContact.findMany({ where: { userId: caller.id }, orderBy: [{ createdAt: "desc" }, { otherId: "asc" }], take: 3 * BUDDY_CHAT_LIMITS.buddiesMax, select: { otherId: true, state: true, createdAt: true } }),
    incomingRows(caller.id)
  ]);
  const people = new Map((await namePeople(caller.orgId, [...own.map((row) => row.otherId), ...incoming.map((row) => row.userId)])).map((p) => [p.id, p]));
  const byName = (state: string) => own.filter((row) => row.state === state).map((row) => people.get(row.otherId)!).sort((a, b) => a.name.localeCompare(b.name));
  return {
    buddies: byName("BUDDY"),
    incoming: incoming.map((row) => ({ person: people.get(row.userId)!, note: readNote(caller, row.userId, row.noteEnc), at: row.createdAt.toISOString() })),
    // A declined request looks like a waiting one: a "no" is not announced.
    outgoing: own.filter((row) => row.state === "INVITED" || row.state === "DECLINED").map((row) => ({ person: people.get(row.otherId)!, at: row.createdAt.toISOString() })),
    blocked: byName("BLOCKED")
  };
}

function relationOf({ mine, theirs }: PairStates): BuddyRelation {
  if (mine === "BLOCKED" || mine === "BUDDY") return mine;
  if (mine !== null) return "INVITED";
  return theirs === "INVITED" ? "INCOMING" : "NONE";
}

/** Colleagues who can use Buddy Chat, by name, job title or department. The work email is searched too, and not shown. */
export async function findColleagues(caller: BuddyCaller, query: unknown): Promise<BuddyPeopleFound> {
  const q = typeof query === "string" ? query.trim().slice(0, PEOPLE_SEARCH_MAX_QUERY) : "";
  if (q.length < PEOPLE_SEARCH_MIN_QUERY) return { people: [] };
  const has = { contains: q };
  const rows = await prisma.user.findMany({
    where: { AND: [REACHABLE_WHERE, { id: { not: caller.id } }, { OR: [{ name: has }, { email: has }, { designation: has }, { department: has }] }] },
    orderBy: [{ name: "asc" }, { id: "asc" }],
    // A few more, because the role is asked afterwards.
    take: 2 * PEOPLE_SEARCH_MAX,
    select: { ...PERSON_SELECT, department: true }
  });
  const kept = new Set((await keepWithModule(rows.map((row) => row.id), "buddy.chat")).slice(0, PEOPLE_SEARCH_MAX));
  return { people: await withRelations(caller, rows.filter((row) => kept.has(row.id))) };
}

/** Colleagues as they are listed, each with what the caller and they are to each other. */
export async function withRelations(caller: BuddyCaller, rows: readonly (Parameters<typeof personView>[0] & { department: string | null })[]): Promise<BuddyPeopleFound["people"]> {
  const ids = rows.map((row) => row.id);
  const contacts = await prisma.buddyContact.findMany({ where: { OR: [{ userId: caller.id, otherId: { in: ids } }, { otherId: caller.id, userId: { in: ids } }] }, select: { userId: true, otherId: true, state: true } });
  const states = new Map(contacts.map((c) => [`${c.userId} ${c.otherId}`, c.state]));
  const between = (from: string, to: string) => states.get(`${from} ${to}`) ?? null;
  return rows.map((row) => ({ ...personView(row, caller.orgId), department: row.department, relation: relationOf({ mine: between(caller.id, row.id), theirs: between(row.id, caller.id) }) }));
}

/* ---------- Changing ---------- */

/** Both people's rows, then what they have about each other. Contact rows may not exist yet, so the people are locked instead; before
 *  them their direct chat, so that nobody is writing while a block is stored. */
async function lockPair(tx: BuddyDb, me: string, other: string): Promise<PairStates> {
  const chat = await tx.buddyChat.findUnique({ where: { directKey: directKeyOf(me, other) }, select: { id: true } });
  if (chat) await tx.$queryRaw`SELECT id FROM \`BuddyChat\` WHERE id = ${chat.id} FOR UPDATE`;
  await tx.$queryRaw`SELECT id FROM \`User\` WHERE id IN (${me}, ${other}) ORDER BY id FOR UPDATE`;
  return pairStates(tx, me, other);
}

async function setState(tx: BuddyDb, userId: string, otherId: string, state: string, noteEnc: string | null = null): Promise<void> {
  const data = { state, noteEnc };
  await tx.buddyContact.upsert({ where: { userId_otherId: { userId, otherId } }, create: { userId, otherId, ...data }, update: data, select: { userId: true } });
}
const forget = (tx: BuddyDb, userId: string, otherId: string, states: string[]) => tx.buddyContact.deleteMany({ where: { userId, otherId, state: { in: states } } });

const tooMany = () => new AppError(409, `You can have ${BUDDY_CHAT_LIMITS.buddiesMax} buddies.`, { code: "BUDDY_LIST_FULL" });
async function assertRoom(tx: BuddyDb, userId: string): Promise<void> {
  if ((await tx.buddyContact.count({ where: { userId, state: { not: "BLOCKED" } } })) >= BUDDY_CHAT_LIMITS.buddiesMax) throw tooMany();
}

async function becomeBuddies(tx: BuddyDb, me: string, other: string): Promise<string[]> {
  await assertRoom(tx, me);
  await setState(tx, me, other, "BUDDY");
  await setState(tx, other, me, "BUDDY");
  return [me, other];
}

interface Change {
  caller: BuddyCaller;
  other: string;
  states: PairStates;
  noteEnc: string | null;
}
/** Each answers whose devices must hear of it. The other person is named only when they may know. */
const CHANGES: Record<BuddyContactInput["action"], (tx: BuddyDb, change: Change) => Promise<string[]>> = {
  INVITE: async (tx, { caller, other, states: { mine, theirs }, noteEnc }) => {
    if (mine === "BLOCKED") throw sendRefused("YOU_BLOCKED");
    if (mine !== null) return [];
    // They asked first, even if it was declined: now both want it.
    if (theirs === "INVITED" || theirs === "DECLINED") return becomeBuddies(tx, caller.id, other);
    await assertRoom(tx, caller.id);
    await setState(tx, caller.id, other, "INVITED", noteEnc);
    return theirs === "BLOCKED" ? [caller.id] : [caller.id, other];
  },
  ACCEPT: async (tx, { caller, other, states: { mine, theirs } }) => {
    if (mine === "BUDDY" && theirs === "BUDDY") return [];
    if (mine === "BLOCKED" || theirs !== "INVITED") throw new AppError(409, "This request is no longer there.", { code: "BUDDY_REQUEST_GONE" });
    return becomeBuddies(tx, caller.id, other);
  },
  DECLINE: async (tx, { caller, other, states: { theirs } }) => {
    if (theirs !== "INVITED") return [];
    await setState(tx, other, caller.id, "DECLINED");
    return [caller.id];
  },
  REMOVE: async (tx, { caller, other, states: { mine, theirs } }) => {
    if (mine === null || mine === "BLOCKED") return [];
    await forget(tx, caller.id, other, ["INVITED", "DECLINED", "BUDDY"]);
    await forget(tx, other, caller.id, ["BUDDY"]);
    return theirs === "BLOCKED" ? [caller.id] : [caller.id, other];
  },
  BLOCK: async (tx, { caller, other, states: { mine } }) => {
    if (mine === "BLOCKED") return [];
    if ((await tx.buddyContact.count({ where: { userId: caller.id, state: "BLOCKED" } })) >= BUDDY_CHAT_LIMITS.buddiesMax) throw tooMany();
    await setState(tx, caller.id, other, "BLOCKED");
    return [caller.id];
  },
  UNBLOCK: async (tx, { caller, other, states: { mine } }) => {
    if (mine !== "BLOCKED") return [];
    await forget(tx, caller.id, other, ["BLOCKED"]);
    const { count } = await forget(tx, other, caller.id, ["BUDDY"]);
    return count > 0 ? [caller.id, other] : [caller.id];
  }
};

export async function changeContact(caller: BuddyCaller, otherId: string, body: unknown): Promise<BuddyContacts> {
  const input = buddyContactSchema.parse(body);
  const person = await prisma.user.findUnique({ where: { id: otherId }, select: { id: true, isAgent: true } });
  if (!person || person.id !== otherId || person.isAgent || otherId === caller.id) throw personNotFound();
  if (input.action === "INVITE" || input.action === "ACCEPT") await assertReachable([otherId]);
  let noteEnc: string | null = null;
  if (input.action === "INVITE") {
    const note = cleanLine(input.note ?? "");
    assertLineAllowed(caller.settings, note);
    await countInvite(caller);
    if (note !== "") noteEnc = sealBuddyNote(note, { orgId: caller.orgId, fromId: caller.id, toId: otherId }, caller.workspaceKey);
  }
  await buddyTx(async (tx) => {
    const states = await lockPair(tx, caller.id, otherId);
    const told = await CHANGES[input.action](tx, { caller, other: otherId, states, noteEnc });
    // In Private chat whoever is blocked sees somebody whose devices are gone, so they hear of it as of that.
    const seen = input.action === "BLOCK" && told.length > 0 ? await newsOfBlock(tx, caller.id, otherId) : [];
    await tell(tx, [...told.map((userId) => ({ chatId: NO_CHAT, kind: "contact" as const, userId })), ...seen]);
  });
  return getContacts(caller);
}
