/**
 * The connections of one workspace on this server, and what is told to them. A room exists only while somebody is connected.
 *
 * WHERE EVENTS COME FROM. Only from the table BuddyEvent, whoever wrote them, so there is one way and one check. It is read
 *   - at once after a commit on this server (bus.ts): the newest few rows;
 *   - once a second: every row whose time is at most 15 seconds older than the newest one seen. Ids become visible out of order, so
 *     "after the last id" would lose events (model BuddyEvent). `told` drops what was already handled.
 *
 * WHO GETS THEM. After each read, membership is read again for the chats in it (access.ts, peopleInChats). Nothing about it is kept, so a
 * person who was removed, here or on another server, gets nothing that was read after that.
 *
 * WHO MAY STAY. Session, account, kind of account, role, plan and switch are asked again for each connection about every 40 seconds with
 * the same functions as for a request, and at once when an account changes on this server. Without a "yes" for 60 seconds it is closed.
 */
import type { Request, Response } from "express";
import type { BuddyByeReason, BuddyLiveEvent } from "@timesheet/shared";
import { prisma } from "../../../config/prisma.js";
import { requireAuth } from "../../../middleware/auth.js";
import { AppError } from "../../../middleware/error.js";
import { errorCodeOf } from "../../../utils/error-code.js";
import { peopleInChats } from "../access.js";
import { NO_CHAT, type BuddyChatEventKind, type BuddyPersonEventKind } from "../events.js";
import { buddyWriter } from "../gate.js";
import { hidersOfReads } from "../privacy.js";
import { concerns, messageKey, whomItConcerns, type Concerned } from "../notices/mentions.js";
import { eventLine, type Connection } from "./connection.js";
import { countDelivered, noteStalled, STALLED_MS } from "./health.js";
import { DELETE_AT_ONCE, deleteOldEvents } from "./old-events.js";
import { Presence } from "./presence.js";
import { inWorkspace, lookUpWorkspace, type Workspace } from "./workspace.js";

const PAGE = 2_000;
/** Looked at again after a commit here: a transaction that got its ids earlier may have committed later. */
const NEARBY_IDS = 200n;
const BATCH = 500;
/** Up to this many connected people, membership is asked for them only. With more, a chat's whole list is the smaller question. */
const NAMED_PEOPLE = 40;
/** INTERVAL 15 SECOND in the queries below. */
const LOOK_BACK_MS = 15_000;
/** Ids are remembered a little longer than that. */
const REMEMBER_MS = 20_000;

const CHECK_EVERY_MS = 40_000;
const CHECK_SPREAD_MS = 8_000;
const CHECK_AGAIN_MS = 5_000;
const LONGEST_WITHOUT_YES_MS = 60_000;
/** Those that are due begin in the same moment, so that Prisma asks for all their sessions in one query, for all their people in the
 *  next, and so on: a few queries a second, however many are connected. */
const CHECKS_AT_ONCE = 100;
const LOOK_AT_WORKSPACE_MS = 30_000;
const CLEAN_EVERY_MS = 60_000;

interface StoredEvent {
  id: bigint;
  chatId: number;
  userId: string | null;
  kind: BuddyChatEventKind | BuddyPersonEventKind;
  seq: number | null;
  /** performance.now() of this server when it was stored. */
  storedAt: number;
}
interface EventRow {
  id: bigint | number;
  chatId: number | bigint;
  userId: string | null;
  kind: string;
  seq: number | bigint | null;
  /** The database's own time, as text: it is only given back to the database, so no time zone comes between. */
  at: string;
  age: number | bigint;
}

/** What goes out. Only these fields: a new column of the table does not leave the server by itself. */
export function liveEvent({ kind, chatId, seq }: Pick<StoredEvent, "kind" | "chatId" | "seq">): BuddyLiveEvent {
  switch (kind) {
    case "message":
    case "change":
    case "receipt":
    case "read":
      return { kind, chatId, seq: seq ?? 0 };
    case "contact":
    case "private":
      return { kind };
    default:
      return { kind, chatId };
  }
}
/** Told to that person whether they are in a chat or not: that they are out of it is what it says. */
const isPersonal = (kind: StoredEvent["kind"]): boolean => kind === "removed" || kind === "contact" || kind === "private";
const CHANGES_WHO_SEES_WHOM: readonly string[] = ["added", "removed", "contact"];

export class Room {
  readonly connections = new Set<Connection>();
  private readonly people = new Map<string, Set<Connection>>();
  readonly presence = new Presence(this.people);
  /** Requests that wait for this room to begin. */
  expected = 0;

  private workspace: Workspace | null = null;
  private lookedAt = 0;
  private looking = false;

  private newestAt = "";
  private newestId = 0n;
  /** Ids already handled, with their time. */
  private readonly told = new Map<bigint, string>();
  private waiting: StoredEvent[] = [];
  private running = false;
  private showing = false;
  private everything = false;
  private nearby = false;
  private readAt = Date.now();
  private cleanedAt = Date.now();
  private checksRunning = 0;

  constructor(readonly orgId: string) {}

  /** Before the first connection: what is in the table now is over, and is learned by catching up. */
  async begin(): Promise<void> {
    this.workspace = await lookUpWorkspace(this.orgId);
    if (!this.workspace) throw new AppError(503, "Buddy Chat can't open a live connection right now.", { code: "BUDDY_LIVE_UNAVAILABLE" });
    this.lookedAt = Date.now();
    await inWorkspace(this.workspace, async () => {
      const [now] = await prisma.$queryRaw<{ at: string }[]>`SELECT CAST(UTC_TIMESTAMP(3) AS CHAR) AS at`;
      this.newestAt = now.at;
      await this.readWindow();
    });
    this.waiting = [];
    this.readAt = Date.now();
  }

  /** For the health counters. */
  count(): { connections: number; people: number } {
    return { connections: this.connections.size, people: this.people.size };
  }

  /* ---------- Connections ---------- */

  /** `again`: something about this account changed while the request was being checked, so that check may already be out of date. */
  join(connection: Connection, again: boolean): void {
    this.connections.add(connection);
    const own = this.people.get(connection.userId) ?? new Set<Connection>();
    this.people.set(connection.userId, own.add(connection));
    this.presence.arrived(connection.userId);
    connection.checksAt = again ? checksAfterChange() : [nextCheck(connection.allowedAt)];
    this.check();
  }
  leave(connection: Connection, refused = false): void {
    if (!this.connections.delete(connection)) return;
    const own = this.people.get(connection.userId);
    own?.delete(connection);
    if (own?.size !== 0) return;
    this.people.delete(connection.userId);
    this.presence.left(connection.userId, refused);
  }
  private end(connection: Connection, reason: BuddyByeReason): void {
    connection.close(reason);
    this.leave(connection, reason === "REFUSED");
  }
  closeAll(reason: BuddyByeReason): void {
    for (const connection of [...this.connections]) this.end(connection, reason);
  }
  /** Closes the oldest ones of a person who has more than this. */
  keepNewest(userId: string, most: number): void {
    const own = [...(this.people.get(userId) ?? [])];
    for (const connection of own.slice(0, Math.max(0, own.length - most))) this.end(connection, "REPLACED");
  }

  /* ---------- Events ---------- */

  /** Something was committed on this server. */
  committed(): void {
    this.nearby = true;
    this.run();
  }

  /** Once a second. */
  tick(now = Date.now()): void {
    if (now - this.readAt > STALLED_MS) noteStalled(this.orgId);
    if (now - this.readAt > LONGEST_WITHOUT_YES_MS) return this.closeAll("SERVER");
    for (const connection of [...this.connections]) {
      if (now - connection.allowedAt > LONGEST_WITHOUT_YES_MS) this.end(connection, "SERVER");
      else if (connection.tokenEndsAt !== null && now >= connection.tokenEndsAt) this.end(connection, "TOKEN");
    }
    this.everything = true;
    this.run();
    this.showPresence();
    this.check(now);
    if (now - this.lookedAt > LOOK_AT_WORKSPACE_MS) this.lookAgain();
  }

  /** One at a time. What comes in meanwhile is done by one more turn, so a busy workspace reads less often, not more. */
  private run(): void {
    if (this.running) return;
    this.running = true;
    this.turns()
      .catch((error: unknown) => console.error(`[buddy-live] reading events failed: ${errorCodeOf(error)}`))
      .finally(() => {
        this.running = false;
      });
  }
  private async turns(): Promise<void> {
    while (this.connections.size > 0 && (this.everything || this.nearby) && this.workspace) {
      const { everything } = this;
      this.everything = false;
      this.nearby = false;
      await inWorkspace(this.workspace, async () => {
        await (everything ? this.readWindow() : this.readNearby());
        await this.deliver();
        if (!everything) return;
        await this.clean();
      });
      this.readAt = Date.now();
    }
  }

  /** Who is online, asked for each window that shows somebody. By itself: with hundreds of windows it takes a while, and messages must not wait for it. */
  private showPresence(): void {
    if (this.showing || !this.workspace) return;
    this.showing = true;
    inWorkspace(this.workspace, () => this.presence.refresh(prisma, this.connections))
      .then(() => this.presence.show(this.connections))
      .catch((error: unknown) => console.error(`[buddy-live] reading who is online failed: ${errorCodeOf(error)}`))
      .finally(() => {
        this.showing = false;
      });
  }

  private async readWindow(): Promise<void> {
    // The rule is about the newest one seen before this read.
    const from = this.newestAt;
    if (await this.knowsAllSince(from)) return this.forgetOld();
    let lastAt = "1000-01-01 00:00:00.000";
    let lastId: bigint | number = 0;
    let rows: EventRow[];
    do {
      rows = await prisma.$queryRaw<EventRow[]>`
        SELECT id, chatId, userId, kind, seq, CAST(createdAt AS CHAR) AS at, TIMESTAMPDIFF(MICROSECOND, createdAt, UTC_TIMESTAMP(6)) AS age FROM \`BuddyEvent\`
        WHERE createdAt >= CAST(${from} AS DATETIME(3)) - INTERVAL 15 SECOND
          AND (createdAt > CAST(${lastAt} AS DATETIME(3)) OR (createdAt = CAST(${lastAt} AS DATETIME(3)) AND id > ${lastId}))
        ORDER BY createdAt, id LIMIT ${PAGE}`;
      this.take(rows);
      const last = rows.at(-1);
      if (last) [lastAt, lastId] = [last.at, last.id];
    } while (rows.length === PAGE);
    this.forgetOld();
  }
  /** Nearly always there is nothing new in these seconds, and one number says so: in a busy workspace they hold thousands of rows. Whatever
   *  was told is in the table, so as many rows as were told are the same rows. */
  private async knowsAllSince(from: string): Promise<boolean> {
    const [{ n }] = await prisma.$queryRaw<{ n: number | bigint }[]>`SELECT COUNT(*) AS n FROM \`BuddyEvent\` WHERE createdAt >= CAST(${from} AS DATETIME(3)) - INTERVAL 15 SECOND`;
    const since = textTime(timeOf(from) - LOOK_BACK_MS);
    return Number(n) === [...this.told.values()].filter((at) => at >= since).length;
  }
  private forgetOld(): void {
    const forget = textTime(timeOf(this.newestAt) - REMEMBER_MS);
    for (const [id, at] of this.told) if (at < forget) this.told.delete(id);
  }

  private async readNearby(): Promise<void> {
    let after = this.newestId > NEARBY_IDS ? this.newestId - NEARBY_IDS : 0n;
    const from = this.newestAt;
    let rows: EventRow[];
    do {
      rows = await prisma.$queryRaw<EventRow[]>`
        SELECT id, chatId, userId, kind, seq, CAST(createdAt AS CHAR) AS at, TIMESTAMPDIFF(MICROSECOND, createdAt, UTC_TIMESTAMP(6)) AS age FROM \`BuddyEvent\`
        WHERE id > ${after} AND createdAt >= CAST(${from} AS DATETIME(3)) - INTERVAL 15 SECOND ORDER BY id LIMIT ${PAGE}`;
      this.take(rows);
      const last = rows.at(-1);
      if (last) after = BigInt(last.id);
    } while (rows.length === PAGE);
  }

  private take(rows: readonly EventRow[]): void {
    const now = performance.now();
    for (const row of rows) {
      const id = BigInt(row.id);
      if (row.at > this.newestAt) this.newestAt = row.at;
      if (id > this.newestId) this.newestId = id;
      if (this.told.has(id)) continue;
      this.told.set(id, row.at);
      this.waiting.push({ id, chatId: Number(row.chatId), userId: row.userId, kind: row.kind as StoredEvent["kind"], seq: row.seq === null ? null : Number(row.seq), storedAt: now - Number(row.age) / 1_000 });
    }
  }

  /** What could not be delivered because the database failed stays in line, and is tried again in the next turn. */
  private async deliver(): Promise<void> {
    while (this.waiting.length > 0) {
      const batch = this.waiting.slice(0, BATCH);
      const chatIds = [...new Set(batch.filter((e) => !isPersonal(e.kind) && e.chatId !== NO_CHAT).map((e) => e.chatId))];
      const here = [...this.people.keys()];
      const [inChats, concerned] = await Promise.all([
        peopleInChats(prisma, chatIds, here.length <= NAMED_PEOPLE ? here : undefined),
        whomItConcerns(batch.filter((e) => e.kind === "message"))
      ]);
      const readIn = [...new Set(batch.filter((e) => e.kind === "receipt").map((e) => e.chatId))];
      const hiders = await hidersOfReads([...new Set(readIn.flatMap((chatId) => [...(inChats.get(chatId)?.keys() ?? [])].filter((id) => this.people.has(id))))]);
      this.waiting = this.waiting.slice(batch.length);
      this.send(batch.sort((a, b) => (a.id < b.id ? -1 : 1)), inChats, concerned, hiders);
    }
  }

  private send(batch: readonly StoredEvent[], inChats: Awaited<ReturnType<typeof peopleInChats>>, concerned: Concerned, hiders: ReadonlySet<string>): void {
    // One write for each connection, however many events there are.
    const lines = new Map<Connection, string>();
    const reached = batch.map((event) => {
      const told = liveEvent(event);
      const line = eventLine(told);
      const audience = this.audience(event, inChats);
      // Whoever hides what they have read is not told what others have.
      const people = told.kind === "receipt" ? audience.filter((userId) => !hiders.has(userId)) : audience;
      const connections = people.flatMap((userId) => [...(this.people.get(userId) ?? [])]);
      const key = messageKey(event.chatId, event.seq);
      const noticed = told.kind === "message" && concerned.has(key) ? eventLine({ ...told, notify: true }) : null;
      for (const connection of connections) lines.set(connection, (lines.get(connection) ?? "") + (noticed !== null && concerns(concerned, key, connection.userId) ? noticed : line));
      if (event.userId !== null && CHANGES_WHO_SEES_WHOM.includes(event.kind)) this.presence.doubt(event.userId, this.connections);
      const writer = concerned.get(key)?.senderId;
      if (writer) this.presence.wrote(writer, connections);
      return { storedAt: event.storedAt, connections: connections.length };
    });
    for (const [connection, text] of lines) connection.write(text);
    const now = performance.now();
    for (const { storedAt, connections } of reached) countDelivered(this.orgId, now - storedAt, connections);
  }

  private audience(event: StoredEvent, inChats: Awaited<ReturnType<typeof peopleInChats>>): string[] {
    if (event.userId !== null && isPersonal(event.kind)) return [event.userId];
    const members = inChats.get(event.chatId);
    if (!members) return [];
    if (event.userId !== null) return members.has(event.userId) ? [event.userId] : [];
    return [...members].filter(([, { fromSeq }]) => event.seq === null || event.seq > fromSeq).map(([userId]) => userId);
  }

  private async clean(): Promise<void> {
    if (Date.now() - this.cleanedAt < CLEAN_EVERY_MS) return;
    // As many as fit in one go means there are more: the next second goes on.
    if ((await deleteOldEvents()) < DELETE_AT_ONCE) this.cleanedAt = Date.now();
  }

  /* ---------- Who may stay ---------- */

  /** Asks again about these. */
  doubt(concerns: (connection: Connection) => boolean): void {
    for (const connection of this.connections) if (concerns(connection)) connection.checksAt.push(...checksAfterChange());
    this.check();
  }

  private check(now = Date.now()): void {
    if (!this.workspace) return;
    // The ones that have waited longest first.
    const due = [...this.connections].filter((c) => !c.checking && c.checksAt.some((at) => at <= now)).sort((a, b) => a.allowedAt - b.allowedAt);
    const begin = due.slice(0, Math.max(0, CHECKS_AT_ONCE - this.checksRunning));
    if (begin.length === 0) return;
    for (const connection of begin) {
      connection.checksAt = connection.checksAt.filter((at) => at > now);
      connection.checking = true;
    }
    this.checksRunning += begin.length;
    inWorkspace(this.workspace, () => Promise.all(begin.map((c) => this.mayStay(c).catch(() => this.askLater(c)))))
      .catch(() => begin.forEach((c) => this.askLater(c)))
      .finally(() => {
        for (const connection of begin) connection.checking = false;
        this.checksRunning -= begin.length;
        this.check();
      });
  }
  /** No answer is not a "no" either. tick() ends the connection when that goes on for too long. */
  private askLater(connection: Connection): void {
    connection.checksAt.push(Date.now() + CHECK_AGAIN_MS);
  }

  private async mayStay(connection: Connection): Promise<void> {
    if (!connection.open) return;
    const begun = Date.now();
    try {
      const { settings } = await buddyWriter((await signedIn(connection.authorization)).user!);
      connection.allowedAt = begun;
      connection.presence = settings.onlineStatus;
      connection.view.stale = true;
      // Keeps the checks that were asked for, and one usual one.
      connection.checksAt = [...connection.checksAt.filter((at) => at <= begun + CHECK_AGAIN_MS), nextCheck(begun)];
    } catch (error) {
      if (!isRefusal(error)) throw error;
      this.end(connection, "REFUSED");
    }
  }

  private lookAgain(): void {
    if (this.looking) return;
    this.looking = true;
    lookUpWorkspace(this.orgId)
      .then((workspace) => {
        this.lookedAt = Date.now();
        if (workspace) this.workspace = workspace;
        else this.closeAll("REFUSED");
      })
      .catch((error: unknown) => console.error(`[buddy-live] reading the workspace failed: ${errorCodeOf(error)}`))
      .finally(() => {
        this.looking = false;
      });
  }
}

/** "YYYY-MM-DD hh:mm:ss.mmm" of the database's clock, taken as UTC both ways, only to subtract from it. */
const timeOf = (text: string): number => new Date(`${text.replace(" ", "T")}Z`).getTime();
const textTime = (ms: number): string => new Date(ms).toISOString().slice(0, 23).replace("T", " ");

/** At once and twice more: the change may still be on its way into the database. */
const checksAfterChange = (now = Date.now()): number[] => [now, now + 1_000, now + CHECK_AGAIN_MS];

/** Spread, so that connections opened together are not all asked about together. */
// eslint-disable-next-line sonarjs/pseudo-random -- only spreads work over time
const nextCheck = (from: number): number => from + CHECK_EVERY_MS + Math.random() * CHECK_SPREAD_MS;

/** A clear "no". Anything else (the database is away, the rules can't be read) is asked again. */
const isRefusal = (error: unknown): boolean => error instanceof AppError && (error.statusCode < 500 || ["MAINTENANCE", "BUDDY_SERVER"].includes(error.code ?? ""));

/** The same check as for a request, for the address of the stream. */
async function signedIn(authorization: string): Promise<Request> {
  const request = { method: "GET", originalUrl: "/api/buddy/stream", baseUrl: "/api/buddy", path: "/stream", headers: { authorization } } as unknown as Request;
  await requireAuth(request, {} as Response, () => undefined);
  return request;
}
