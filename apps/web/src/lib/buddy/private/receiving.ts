/**
 * WHAT: receiving, in the order of section 6 of the plan. A round reads the waiting copies page by page, oldest first, and begins at the oldest one every
 * time. For each page: open, save, then confirm by a list of ids, and only then ask for the next page.
 *
 * WHAT IS NOT SAID OUT LOUD. What a copy proves is held against what the server says: the chat it put it into, the sender, the commitment. The number of
 * the server's chat gives the other person, and nothing else is taken from it.
 *
 * WHAT STAYS WAITING ("HELD") is tried again in the next round: after the person has decided about a changed key, or once the server gives the keys. One
 * device's copies are never opened past one that is held, because the library keeps the keys of only 40 that were skipped.
 */
import { BUDDY_PRIVATE_LIMITS, type BuddyPrivateInbox, type BuddyPrivateInboxItem } from "@timesheet/shared";
import { PrivateRefusal } from "./refusal";
import { readEnvelope, type ReadEnvelope } from "./envelope";
import type { Received } from "./olm";
import { placeOf, type Placed } from "./order";
import { PrivateProblem, type PrivateProblemCode } from "./problem";
import { rowId, type Changed, type GoneRow, type InRow, type KeptMessage, type RepairRow } from "./rows";
import type { Sending } from "./sending";
import { withoutText, type Session } from "./session";
import type { VaultChange } from "./vault";

const HOUR_MS = 3_600_000;
/** The live connection says when something waits. These are for when it doesn't, and for copies that wait for something else. */
const EVERY_MS = 60_000;
/** After a fault of the browser's database. */
const SOON_MS = 5_000;
/** Rounds are counted by the server, 60 a minute. */
const APART_MS = 1_200;
/** Of one round. A list that never ends would keep it from ever being shown. The next round goes on. */
const PAGES = 60;

interface Copy {
  why?: PrivateProblemCode;
  from: string;
  copy: unknown;
  item: BuddyPrivateInboxItem;
  /** The other person of the chat the server put it into. */
  other: string;
}
type Opened = Exclude<Received, { is: "SAVED" } | { is: "HELD" }>;
type Known = Extract<ReadEnvelope, { ok: true } | { why: "NEWER" }>;
type Message = Extract<ReadEnvelope, { ok: true }>["message"];

export interface Arrived {
  chatId: number;
  person: string;
}

const isPerson = (id: unknown) => typeof id === "string" && /^[\w-]{1,64}$/.test(id);
const isId = (id: unknown) => typeof id === "string" && /^[1-9]\d{0,18}$/.test(id);
/** The server's own fields. One that is broken must not keep the others of its page from being opened. */
const isItem = (item: BuddyPrivateInboxItem | null) => isId(item?.id) && isPerson(item?.senderId) && typeof item?.commitment === "string" && Number.isSafeInteger(item.seq) && !Number.isNaN(Date.parse(item.sentAt));

export class Receiving {
  private going: Promise<void> | null = null;
  private again = false;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private began = 0;

  constructor(
    private readonly s: Session,
    private readonly sending: Sending,
    private readonly arrived: (one: Arrived) => void
  ) {}

  /** Something may wait. While a round goes on, one more comes after it. */
  wake() {
    if (this.s.ended) return;
    if (this.going) {
      this.again = true;
      return;
    }
    const wait = this.began + APART_MS - Date.now();
    if (wait > 0) this.later(wait);
    else this.start();
  }
  end() {
    clearTimeout(this.timer);
    this.again = false;
  }

  private later(ms: number) {
    clearTimeout(this.timer);
    if (!this.s.ended) this.timer = setTimeout(() => this.start(), ms);
  }
  private start() {
    if (this.going || this.s.ended) return;
    clearTimeout(this.timer);
    this.again = false;
    this.began = Date.now();
    let next = EVERY_MS;
    this.going = this.round()
      .then(() => this.s.daily())
      .catch((error: unknown) => {
        if (error instanceof PrivateProblem && error.code === "CLOSED") this.s.lost();
        if (error instanceof PrivateRefusal) next = error.retryAfterMs ?? EVERY_MS;
        else if (!(error instanceof PrivateProblem)) next = SOON_MS;
      })
      .finally(() => {
        this.going = null;
        // First the next round, whatever the screens do.
        this.later(this.again ? APART_MS : next);
        this.s.show();
      });
  }

  /* ---------- One round ---------- */

  private async round(): Promise<void> {
    const held = new Map<string, PrivateProblemCode>();
    /** Devices of which a copy is held: nothing after it is opened. */
    const stuck = new Set<string>();
    const news: Arrived[] = [];
    let after: string | undefined;
    let removedAfter = this.s.removedFrom;
    let stray = false;
    for (let pages = 0; pages < PAGES; pages++) {
      const { page, waiting, strays } = await this.page({ after, removedAfter }, stuck, news);
      stray ||= strays;
      this.s.show();
      await this.holdBack(waiting, held);
      // What was removed first is done, then its place is kept: after a crash it comes again.
      if (page.removed.length) await this.s.removed(page.removed);
      if (page.removedFrom) await this.s.keepRemovedFrom(page.removedFrom, page.removed.length > 0);
      removedAfter = page.removedNext ?? undefined;
      const last = (page.items.at(-1) as Partial<BuddyPrivateInboxItem> | null | undefined)?.id;
      const goesOn = isId(last) && (!after || BigInt(last!) > BigInt(after));
      // A list that doesn't go on would never end.
      if (!removedAfter && !(page.more && goesOn)) break;
      if (goesOn) after = last;
    }
    if (this.s.ended) return;
    this.s.held = held;
    this.s.stray = stray;
    this.s.show();
    for (const one of news) this.tell(one);
  }
  private async holdBack(waiting: Copy[], held: Map<string, PrivateProblemCode>) {
    const gone = await this.giveUp(waiting);
    for (const copy of waiting) if (!gone.has(copy)) held.set(copy.other, copy.why!);
    // What came after them can be told apart now.
    if (gone.size) this.again = true;
  }
  private tell(one: Arrived) {
    try {
      this.arrived(one);
    } catch {
      // A screen that fails is not a reason to stop receiving.
    }
  }

  private async page(place: { after?: string; removedAfter?: string }, stuck: Set<string>, news: Arrived[]) {
    const { s } = this;
    let page: BuddyPrivateInbox | undefined;
    const waiting: Copy[] = [];
    const ready: string[] = [];
    let strays = false;
    const fetch = async () => {
      page = await s.routes.inbox(place);
      const items = page.items.filter(isItem);
      if (items.some((item) => !s.chats.some((chat) => chat.id === item.chatId))) await s.loadChats();
      // Of a chat that this person doesn't have: it waits, and so does what that device sent after it.
      const copies = items.flatMap((item): Copy[] => {
        const other = s.personOf(item.chatId);
        if (!other) {
          strays = true;
          stuck.add(deviceOf(item));
        }
        return other && !stuck.has(deviceOf(item)) ? [{ from: item.senderId, copy: item.copy, item, other }] : [];
      });
      return { copies, left: page.keys };
    };
    try {
      await s.olm.receive(fetch, async (copy, received) => {
        if (received.is === "HELD") {
          stuck.add(deviceOf(copy.item));
          waiting.push({ ...copy, why: received.why });
          return;
        }
        if (received.is !== "SAVED") await this.save(copy, received, news);
        ready.push(copy.item.id);
      });
    } finally {
      // What was saved before something went wrong is confirmed all the same.
      if (ready.length && !s.ended) await this.confirm(ready);
    }
    for (const person of new Set(page!.items.filter(isItem).map((item) => item.senderId))) if (person !== s.me && s.chatWith(person)) await s.look(person);
    return { page: page!, waiting, strays };
  }

  private async confirm(ids: string[]) {
    for (let at = 0; at < ids.length; at += BUDDY_PRIVATE_LIMITS.inboxPage) await this.s.routes.received(ids.slice(at, at + BUDDY_PRIVATE_LIMITS.inboxPage));
  }

  /* ---------- One copy ---------- */

  private async save({ item, other }: Copy, received: Opened, news: Arrived[]): Promise<void> {
    const { s } = this;
    const more = received.receipt ? [received.receipt] : [];
    if (received.is === "LOST") {
      await this.put(lineOf(received.why === "NOT_OPENED" ? "LOST" : "STRANGE", item, other), more);
      if (received.why === "NOT_OPENED" && !item.silent) await this.repair(item, other);
      return;
    }
    const { sender } = received;
    const read = await readEnvelope(received.content, { workspace: s.workspace, me: s.me, other, sender, commitment: item.commitment });
    // The id in the text has to be the one the server knows it by. Otherwise a sender could make a text that neither the workspace nor an erase can take away here.
    if ((read.ok || read.why === "NEWER") && (read.ok ? read.message : read.head).id === item.messageId) {
      const isNew = await this.take(item, other, read, more);
      if (isNew && sender.person !== s.me) news.push({ chatId: item.chatId, person: other });
    } else await this.put({ ...lineOf("STRANGE", item, other), from: sender.person, device: sender.device }, more);
  }

  /** Whether it is a new text. A message from a newer app ("Update TimeSphere to see this message.") has a number like every other one, and stays as it was sealed. */
  private async take(item: BuddyPrivateInboxItem, other: string, read: Known, more: VaultChange[]): Promise<boolean> {
    const { s } = this;
    const { sealed, hash } = read;
    const message = read.ok ? read.message : null;
    const head = read.ok ? read.message : read.head;
    const { from, fromDevice: device, id, n } = head;
    const inId = rowId.in(other, from, device);
    const counted = message ?? { from, fromDevice: device, n };
    const text = message?.kind === "TEXT" ? message : null;
    const whole: KeptMessage = {
      ...lineOf(read.ok ? "TEXT" : "NEWER", item, other),
      ...{ from, device, id, n, hash, got: s.nextGot() },
      ...{ text: text?.text ?? null, replyTo: text?.replyTo ?? null, at: message?.at ?? null, sealed: { body: sealed.body, opening: sealed.opening } },
      ...(message ? { seen: message.seen } : {})
    };
    // By sender, device and id together: another person, or another device, may use the same id.
    const messageId = rowId.message(whole);
    const ofDevice = s.of(other).filter((one) => one.from === from && one.device === device && one.n !== null);
    const sameNumber = ofDevice.find((one) => one.n === n);
    // What its own device gave up, and it came all the same: nobody else shows it, so neither does this one.
    const givenUp = ofDevice.filter((one) => message?.gaveUp?.includes(one.n!));
    const deleted = message?.kind === "DELETE" ? this.deletedBy(message, other) : [];
    const targets = [...new Set([...givenUp, ...deleted])];
    let placed: Placed | undefined;
    let line: KeptMessage | undefined;
    let taken: KeptMessage[] = [];
    let gone: GoneRow | undefined;
    let isStrange = false;
    const places = [{ kind: "event" as const, id: inId }, { kind: "message" as const, id: messageId }, ...targets.map((target) => ({ kind: "message" as const, id: rowId.message(target) }))];
    await s.book.change(places, ([row, known, ...held]): Changed => {
      placed = placeOf(row as InRow | undefined, other, s.device, counted, hash, item.sentAt);
      line = undefined;
      taken = [];
      const before = isMessage(known) ? (known as KeptMessage) : undefined;
      isStrange = before ? before.n !== n || (before.hash ?? hash) !== hash : placed.is === "KNOWN" && (sameNumber?.hash ?? placed.hash) !== hash;
      if (before || placed.is === "KNOWN") {
        // A number that is new counts all the same, or it would seem to be missing. A repetition counts nothing.
        const counts = isStrange && placed.is !== "KNOWN";
        if (!counts) placed = undefined;
        return { rows: [placed?.row], more: isStrange ? [] : more };
      }
      const gaveItUp = (row as InRow | undefined)?.gaveUp?.includes(n) ?? false;
      if (text || !message) line = gaveItUp || s.gone.has(rowId.gone(other, from, id)) ? withoutText(whole) : whole;
      gone = message?.kind === "DELETE" && !gaveItUp ? { row: "GONE", other, from, id: message.deletes } : undefined;
      const rows = held.map((target, at) => {
        if (!target || (gaveItUp && !givenUp.includes(targets[at]))) return undefined;
        const now = withoutText(target as KeptMessage);
        taken.push(now);
        return now;
      });
      return { rows: [placed.row, line, ...rows], more: gone ? [...more, { kind: "event", id: rowId.gone(other, from, gone.id), value: gone }] : more };
    });
    if (s.ended) return false;
    if (placed) s.ins.set(inId, placed.row);
    if (isStrange) {
      // Another message under a number or an id that is taken. By its hash, so that each of them has one line.
      await this.put({ ...lineOf("STRANGE", item, other), from, device, id: hash }, more);
      return false;
    }
    for (const one of taken) s.remember(one);
    if (gone) s.rememberGone(gone);
    if (!line) return false;
    s.remember(line);
    const chat = s.chatWith(other);
    if (chat && (chat.lastMessageAt ?? "") < item.sentAt) chat.lastMessageAt = item.sentAt;
    return line.is === "TEXT";
  }

  /** Only what the same person wrote, on any of their devices. */
  private deletedBy = (message: Message & { kind: "DELETE" }, other: string) => this.s.of(other).filter((one) => one.from === message.from && one.id === message.deletes);

  /** A line that has no text. Of many strange ones after another the last line counts them. */
  private async put(one: KeptMessage, more: VaultChange[]) {
    const { s } = this;
    one.got = s.nextGot();
    const last = one.is === "STRANGE" ? s.of(one.other).reduce<KeptMessage | undefined>((top, next) => (top && top.seq > next.seq ? top : next), undefined) : undefined;
    const joins = last?.is === "STRANGE" && last.from === one.from && last.seq <= one.seq && rowId.message(last) !== rowId.message(one) ? last : undefined;
    let now: KeptMessage | undefined;
    await s.book.change([{ kind: "message", id: rowId.message(one) }, ...(joins ? [{ kind: "message" as const, id: rowId.message(joins) }] : [])], ([held, line]) => {
      now = undefined;
      if (held) return { more };
      if (!line) {
        now = one;
        return { rows: [one], more };
      }
      now = { ...(line as KeptMessage), times: ((line as KeptMessage).times ?? 1) + 1, seq: one.seq, sentAt: one.sentAt };
      return { rows: [undefined, now], more };
    });
    if (now && !s.ended) s.remember(now);
  }

  /* ---------- What can't be opened ---------- */

  /**
   * A copy whose device was removed since can never be opened, because nobody gives out its keys any more. That is so only when the server says both: the
   * device is not among the active ones, and one was removed after the message. Otherwise the copy goes on waiting. A list without any device says only
   * something together with "started again": whoever blocked this person looks like that as well.
   */
  private async giveUp(waiting: Copy[]): Promise<Set<Copy>> {
    const { s } = this;
    const all = new Set<Copy>();
    const candidates = waiting.filter((copy) => copy.item.senderDeviceId);
    for (const person of new Set(candidates.map((copy) => copy.from))) {
      const answer = await s.routes.events(person).catch((error: unknown) => {
        if (error instanceof PrivateRefusal) return null;
        throw error;
      });
      if (!answer || (s.contacts.get(person)?.state === "CHANGED" || s.contacts.get(person)?.state === "DIFFERS")) continue;
      const endings = answer.devices.length ? ["REMOVED", "STARTED_AGAIN"] : ["STARTED_AGAIN"];
      const isGone = ({ item }: Copy) => !answer.devices.some((one) => one.id === item.senderDeviceId) && answer.events.some((one) => endings.includes(one.what) && one.at >= item.sentAt);
      const gone = candidates.filter((copy) => copy.from === person && isGone(copy));
      for (const copy of gone) {
        await this.put(lineOf("LOST", copy.item, copy.other), []);
        all.add(copy);
      }
      if (gone.length) await this.confirm(gone.map(({ item }) => item.id));
    }
    return all;
  }

  /** Once an hour for a pair of devices. A SESSION and a DELETE are `silent`, so a SESSION that didn't open is never answered with another one. */
  private async repair(item: BuddyPrivateInboxItem, other: string) {
    const now = Date.now();
    let due = false;
    await this.s.book.change([{ kind: "event", id: rowId.repair(item.senderId, item.copy.sender_key) }], ([held]) => {
      due = !(held && now - (held as RepairRow).at < HOUR_MS);
      return due ? { rows: [{ row: "REPAIR", at: now } satisfies RepairRow] } : null;
    });
    if (due) this.sending.session(item.chatId, other);
  }
}

/** Not one of the lines for something that didn't open: the server named those, and could name one that is still to come. */
const isMessage = (held: unknown) => held !== undefined && !["LOST", "STRANGE"].includes((held as KeptMessage).is);

/** The library has a session for each pair of keys. The key is not proven, and only copies that say the same one wait for each other. */
const deviceOf = (item: BuddyPrivateInboxItem) => JSON.stringify([item.senderId, (item.copy as { sender_key?: unknown } | null)?.sender_key ?? null]);

/** As the server names it: nothing of it is proven. */
const lineOf = (is: KeptMessage["is"], item: BuddyPrivateInboxItem, other: string): KeptMessage => ({
  is,
  other,
  from: item.senderId,
  device: String(item.senderDeviceId),
  id: String(item.messageId),
  n: null,
  text: null,
  replyTo: null,
  at: null,
  seq: item.seq,
  sentAt: item.sentAt,
  got: 0,
  sealed: null
});
