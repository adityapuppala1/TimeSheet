/**
 * Whom one may write to in Private chat, by the same rules as in the rest of Buddy Chat: active employees who may use both, nobody who is blocked either way, and only
 * buddies where the workspace says so. A block is never told: whoever can't be written to is left out of keys, like somebody who never set anything up. In the list for the picker
 * somebody who blocked you stands like a colleague who is not ready, because everywhere else in Buddy Chat you still see them.
 */
import type { Prisma } from "@prisma/client";
import { BUDDY_PRIVATE_LIMITS, buddyPrivatePeopleQuery, type BuddyPrivatePeople } from "@timesheet/shared";
import { prisma } from "../../../config/prisma.js";
import { keepWithModule } from "../../module-access.service.js";
import { pairBlock, type PairStates } from "../direct.js";
import type { BuddyPrivateCaller } from "../gate.js";
import { keepReachable, mayUseWhere, PERSON_SELECT, personView } from "../people.js";

type Me = Pick<BuddyPrivateCaller, "id" | "orgId" | "settings">;

/** What the caller and others have stored about each other. `ids`: only about these. */
export async function statesWith(me: Pick<Me, "id">, ids?: readonly string[]): Promise<Map<string, PairStates>> {
  const among = ids && { in: [...ids] };
  const rows = await prisma.buddyContact.findMany({ where: { OR: [{ userId: me.id, otherId: among }, { otherId: me.id, userId: among }] }, select: { userId: true, otherId: true, state: true } });
  const states = new Map<string, PairStates>();
  for (const { userId, otherId, state } of rows) {
    const other = userId === me.id ? otherId : userId;
    const known = states.get(other) ?? { mine: null, theirs: null };
    states.set(other, userId === me.id ? { ...known, mine: state } : { ...known, theirs: state });
  }
  return states;
}
export const NO_STATES: PairStates = { mine: null, theirs: null };
const isOpen = (me: Me, states: PairStates | undefined): boolean => pairBlock(states ?? NO_STATES, me.settings.whoCanMessage === "BUDDIES", true, false) === null;

/** Of these people, the ones the caller may write to now. Never the caller. Reads through `prisma`: never inside a transaction. */
export async function writableAmong(me: Me, ids: readonly string[]): Promise<Set<string>> {
  const others = [...new Set(ids)].filter((id) => id !== me.id);
  if (others.length === 0) return new Set();
  const [reachable, states] = await Promise.all([keepReachable(others), statesWith(me, others)]);
  // The stored spelling only: the columns ignore case.
  const open = others.filter((id) => reachable.has(id) && isOpen(me, states.get(id)));
  return new Set(await keepWithModule(open, "buddy.private"));
}

/** May the caller open a new chat with this person: one they may write to, who has set it up? Whoever blocked the caller must look like somebody who never did, so it is one answer for
 *  both, and everything is asked every time, whatever the first answer was: neither the reply nor its time says which it is. */
export async function mayOpenWith(me: Me, other: string): Promise<boolean> {
  const [reachable, states, allowed, device] = await Promise.all([
    keepReachable([other]),
    statesWith(me, [other]),
    keepWithModule([other], "buddy.private"),
    prisma.buddyPrivateDevice.findFirst({ where: { userId: other, state: "ACTIVE" }, select: { id: true } })
  ]);
  // The stored spelling only: the columns ignore case.
  return reachable.has(other) && isOpen(me, states.get(other)) && allowed.length > 0 && device !== null;
}

/** GET /people: colleagues one may write to, by name, and whether they have set it up. */
export async function listPrivatePeople(me: Me, query: unknown): Promise<BuddyPrivatePeople> {
  const { q } = buddyPrivatePeopleQuery.parse(query);
  const [mayChat, mayPrivate, states] = await Promise.all([mayUseWhere(), mayUseWhere("buddy.private"), statesWith(me)]);
  const known = [...states];
  const isShown = (pair: PairStates) => pairBlock(pair, me.settings.whoCanMessage === "BUDDIES", true, true) === null;
  const who: Prisma.UserWhereInput =
    me.settings.whoCanMessage === "BUDDIES" ? { id: { in: known.filter(([, s]) => isShown(s)).map(([id]) => id) } } : { id: { notIn: [me.id, ...known.filter(([, s]) => !isShown(s)).map(([id]) => id)] } };
  const has = q ? { contains: q } : undefined;
  const rows = await prisma.user.findMany({
    where: { AND: [mayChat, mayPrivate, who, ...(has ? [{ OR: [{ name: has }, { email: has }, { designation: has }, { department: has }] }] : [])] },
    orderBy: [{ name: "asc" }, { id: "asc" }],
    take: BUDDY_PRIVATE_LIMITS.peoplePage + 1,
    select: PERSON_SELECT
  });
  const page = rows.slice(0, BUDDY_PRIVATE_LIMITS.peoplePage);
  const ready = new Set((await prisma.buddyPrivateDevice.findMany({ where: { userId: { in: page.map((row) => row.id).filter((id) => isOpen(me, states.get(id))) }, state: "ACTIVE" }, distinct: ["userId"], select: { userId: true } })).map((row) => row.userId));
  return { people: page.map((row) => ({ person: personView(row, me.orgId), ready: ready.has(row.id) })), more: rows.length > page.length };
}
