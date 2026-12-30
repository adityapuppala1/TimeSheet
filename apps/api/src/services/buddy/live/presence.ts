/**
 * Who is online, who of them is away, and who is typing: in memory, never stored, and only among the people connected to THIS server.
 *
 * SEVERAL SERVERS. Each knows only its own connections, and says so: somebody missing from an `online` list is "not known to be online",
 * never "offline". Nothing is guessed. To see everybody, send /api/buddy/stream of one workspace to one server (docs/DEPLOYMENT.md).
 *
 * WHO LEARNS IT. Online: buddies, people in the same group, and in a chat of two once the OTHER person has written: a chat is opened without
 * asking them, so that alone must show nothing of them. Typing: people in the chat who have it open. Never with a block between the two, whoever
 * set it, not of somebody who hides it (privacy.ts), and not at all when the workspace switched online status off.
 * status.ts asks the same for leave and the end of a shift, and there a group doesn't count either until they have written in it: people are put
 * into groups without being asked too.
 *
 * AWAY: none of their windows was used for a while. Each browser says so itself. Since when is not kept, and nobody is told.
 */
import { Prisma } from "@prisma/client";
import { BUDDY_LIMITS } from "@timesheet/shared";
import { chatBlock, type BuddyAccess } from "../access.js";
import type { BuddyCaller } from "../gate.js";
import { hidersOfStatus } from "../privacy.js";
import type { BuddyDb } from "../tx.js";
import type { Connection } from "./connection.js";

/** A page that is loaded again, or a short break of the line, is not somebody leaving. */
const GRACE_MS = 15_000;

/** Everybody with a block between them and this person, in either direction. */
async function blockedEitherWay(db: BuddyDb, me: string, ids: readonly string[]): Promise<Set<string>> {
  const rows = await db.buddyContact.findMany({ where: { state: "BLOCKED", OR: [{ userId: me, otherId: { in: [...ids] } }, { otherId: me, userId: { in: [...ids] } }] }, select: { userId: true, otherId: true } });
  return new Set(rows.map((row) => (row.userId === me ? row.otherId : row.userId)));
}

/** Those of these people who are in a chat with this one that counts for it. */
async function togetherWith(db: BuddyDb, me: string, ids: readonly string[], groupsCount: boolean): Promise<string[]> {
  const anyGroup = groupsCount ? Prisma.sql`c.kind = 'GROUP' OR` : Prisma.empty;
  const rows = await db.$queryRaw<{ userId: string }[]>`
    SELECT DISTINCT o.userId AS userId FROM \`BuddyChatMember\` m JOIN \`BuddyChatMember\` o ON o.chatId = m.chatId AND o.leftAt IS NULL JOIN \`BuddyChat\` c ON c.id = m.chatId
    WHERE m.userId = ${me} AND m.leftAt IS NULL AND o.userId IN (${Prisma.join([...ids])})
      AND (${anyGroup} EXISTS (SELECT 1 FROM \`BuddyMessage\` w WHERE w.chatId = m.chatId AND w.senderId = o.userId AND w.kind = 'TEXT'))`;
  return rows.map((row) => row.userId);
}

/** Of these people, the ones this person may see online, or whose leave and shift they may learn (`standing`). */
export async function mayWatch(db: BuddyDb, me: string, ids: readonly string[], what: "online" | "standing"): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const [together, buddies, blocked, hidden] = await Promise.all([
    togetherWith(db, me, ids, what === "online"),
    db.buddyContact.findMany({ where: { userId: me, state: "BUDDY", otherId: { in: [...ids] } }, select: { otherId: true } }),
    blockedEitherWay(db, me, ids),
    hidersOfStatus(db, ids)
  ]);
  return new Set([...together, ...buddies.map((b) => b.otherId)].filter((id) => id !== me && !blocked.has(id) && !hidden.has(id)));
}

export class Presence {
  /** People whose last connection closed a moment ago, with the time until which they still count. */
  private readonly leaving = new Map<string, number>();
  private changed = true;

  constructor(private readonly peopleHere: ReadonlyMap<string, ReadonlySet<Connection>>) {}

  private isOnline(userId: string): boolean {
    return this.peopleHere.has(userId) || this.leaving.has(userId);
  }

  private isAway(userId: string): boolean {
    const connections = this.peopleHere.get(userId);
    return connections !== undefined && [...connections].every((connection) => connection.idle);
  }

  arrived(userId: string): void {
    this.leaving.delete(userId);
    this.changed = true;
  }
  /** `atOnce`: the account was refused, so they are not on their way back. */
  left(userId: string, atOnce: boolean): void {
    if (!atOnce) this.leaving.set(userId, Date.now() + GRACE_MS);
    this.changed = true;
  }

  /** What this window shows from now on. */
  watch(connection: Connection, chatIds: readonly number[], userIds: readonly string[], idle = false): void {
    const { view } = connection;
    connection.idle = idle;
    view.chats = new Set(chatIds);
    view.asked = [...new Set(userIds)];
    view.people = new Set();
    view.stale = true;
    this.changed = true;
  }

  /** Something between this person and others changed: a block, a chat they share. Nobody is shown until it has been asked again. */
  doubt(userId: string, connections: Iterable<Connection>): void {
    for (const { userId: watcher, view } of connections) {
      if (watcher === userId) view.people = new Set();
      else if (view.asked.includes(userId)) view.people.delete(userId);
      else continue;
      view.stale = true;
      this.changed = true;
    }
  }

  /** A chat of two counts once this person has written in it: whoever waits for them is asked about again. */
  wrote(userId: string, connections: Iterable<Connection>): void {
    for (const { view } of connections) if (!view.people.has(userId) && view.asked.includes(userId)) view.stale = true;
  }

  async refresh(db: BuddyDb, connections: Iterable<Connection>): Promise<void> {
    for (const connection of connections) {
      const { view } = connection;
      if (!view.stale) continue;
      view.stale = false;
      const { asked } = view;
      try {
        const people = connection.presence ? await mayWatch(db, connection.userId, asked, "online") : new Set<string>();
        // Asked again or in doubt again meanwhile: this answer is an old one, and the next turn brings a new one.
        if (view.stale || view.asked !== asked) continue;
        view.people = people;
        this.changed = true;
      } catch (error) {
        view.stale = true;
        throw error;
      }
    }
  }

  /** The lists that are different from what was told last. */
  show(connections: Iterable<Connection>): void {
    const now = Date.now();
    for (const [userId, until] of this.leaving) {
      if (until > now) continue;
      this.leaving.delete(userId);
      this.changed = true;
    }
    if (!this.changed) return;
    this.changed = false;
    for (const connection of connections) {
      const { view } = connection;
      const userIds = connection.presence ? view.asked.filter((id) => view.people.has(id) && this.isOnline(id)) : [];
      const away = userIds.filter((id) => this.isAway(id));
      const shown = `${userIds.join(" ")}|${away.join(" ")}`;
      if (shown === view.shown) continue;
      view.shown = shown;
      connection.tell({ kind: "online", userIds, ...(away.length > 0 ? { away } : {}) });
    }
  }

  /** Whoever is in the chat, has it open and has no block with the one who types. Larger groups see nobody typing. */
  async typing(db: BuddyDb, caller: BuddyCaller, access: BuddyAccess, connections: Iterable<Connection>): Promise<void> {
    const chatId = access.chat.id;
    if (!caller.settings.onlineStatus || chatBlock(access) !== null) return;
    const watching = [...connections].filter((c) => c.presence && c.userId !== caller.id && c.view.chats.has(chatId));
    if (watching.length === 0) return;
    const members = await db.buddyChatMember.findMany({ where: { chatId, leftAt: null }, take: BUDDY_LIMITS.smallGroupPeople + 1, select: { userId: true } });
    if (members.length > BUDDY_LIMITS.smallGroupPeople || (await hidersOfStatus(db, [caller.id])).size > 0) return;
    const ids = members.map((m) => m.userId);
    const blocked = await blockedEitherWay(db, caller.id, ids);
    const told = new Set(ids.filter((id) => !blocked.has(id)));
    for (const connection of watching) if (told.has(connection.userId)) connection.tell({ kind: "typing", chatId, userId: caller.id });
  }
}
