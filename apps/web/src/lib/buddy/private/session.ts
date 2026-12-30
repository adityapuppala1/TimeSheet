/**
 * WHAT: Private chat while it is open on this device: the keys, the stores, and in memory what they hold. sending.ts and receiving.ts work on it, and
 * engine.ts makes and ends it. After `end` nothing of it does anything any more, and nobody holds it.
 */
import type { BuddyPrivateChatView } from "@timesheet/shared";
import { linesOf, notReceived } from "./order";
import type { Olm } from "./olm";
import type { PrivateRoutes } from "./api";
import { PrivateProblem, type PrivateProblemCode } from "./problem";
import { Book, rowId, type ChatRow, type EventRow, type GoneRow, type InRow, type KeptMessage, type OutRow, type SawRow } from "./rows";
import { usePrivate, type PrivateChat, type PrivateOutgoing } from "./store";
import type { Tab } from "./tab";
import { showUnread, unreadIn } from "./unread";
import type { Vault } from "./vault";

export interface SessionParts {
  workspace: string;
  me: string;
  device: string;
  olm: Olm;
  vault: Vault;
  routes: PrivateRoutes;
  tab: Tab;
}
const CHANGES_KEPT = 100;
/** Rows that are taken away in one writing. */
const AT_ONCE = 200;
const DAY_MS = 86_400_000;

/** Whether something the person wrote still waits in it. */
const holdsText = ({ open, waits }: OutRow) => Boolean(waits?.length) || (open !== null && open.body.kind !== "SESSION");

export class Session {
  readonly book: Book;
  readonly workspace: string;
  readonly me: string;
  readonly device: string;
  readonly olm: Olm;
  readonly routes: PrivateRoutes;
  /** By `rowId.message`. */
  readonly messages = new Map<string, KeptMessage>();
  readonly ins = new Map<string, InRow>();
  readonly outs = new Map<string, OutRow>();
  readonly read = new Map<string, number>();
  readonly gone = new Set<string>();
  /** With `person.id` of `owners`, whatever the server says now. */
  chats: BuddyPrivateChatView[] = [];
  /** By the server's number: whose chat it is, as it was the first time. */
  private readonly owners = new Map<number, ChatRow>();
  /** Chats of which something is here, and which the server doesn't list as they were. */
  readonly unlisted = new Set<number>();
  /** Copies wait in a chat that nobody knows here. Of the last round. */
  stray = false;
  /** How far the removed messages were read. */
  removedFrom: string | undefined;
  /** `enter` of engine.ts was here: what was written and not sent goes on once, not twice. */
  entered = false;
  /** One `enter` after another. */
  entering: Promise<unknown> = Promise.resolve();
  readonly contacts = new Map<string, PrivateChat["contact"]>();
  /** By person: why their copies wait. Of the last round. */
  held = new Map<string, PrivateProblemCode>();
  /** Set by sending.ts. */
  outgoing: (other: string) => PrivateOutgoing[] = () => [];
  /** Set by engine.ts: another tab has the lock, and nobody told this one. */
  lost: () => void = () => undefined;
  private readonly vault: Vault;
  private readonly tab: Tab;
  private last = 0;
  private over = false;

  constructor(parts: SessionParts) {
    ({ workspace: this.workspace, me: this.me, device: this.device, olm: this.olm, routes: this.routes, vault: this.vault, tab: this.tab } = parts);
    this.book = new Book(parts.vault, () => parts.olm.mustHold());
  }

  get ended() {
    return this.over;
  }
  /** At once, and without waiting for anything. */
  end() {
    if (this.over) return;
    this.over = true;
    this.olm.close();
    this.vault.close();
    this.tab.release();
    for (const held of [this.messages, this.ins, this.outs, this.read, this.gone, this.contacts, this.held, this.owners, this.unlisted]) held.clear();
    this.chats = [];
  }

  async load() {
    const [messages, rows] = await Promise.all([this.vault.all<KeptMessage>("message"), this.vault.all<EventRow>("event")]);
    // While it was read, the person may have signed out.
    if (this.over) return;
    for (const one of messages) this.remember(one);
    for (const row of rows) this.rememberRow(row);
  }
  remember(one: KeptMessage) {
    this.messages.set(rowId.message(one), one);
    this.last = Math.max(this.last, one.got);
  }
  private rememberRow(row: EventRow) {
    if (row.row === "IN") this.ins.set(rowId.in(row.other, row.from, row.device), row);
    else if (row.row === "OUT") this.outs.set(row.other, row);
    else if (row.row === "READ") {
      this.read.set(row.other, row.got);
      // The messages up to there may be gone. A new one must not get a number that counts as read.
      this.last = Math.max(this.last, row.got);
    } else if (row.row === "CHAT") this.owners.set(row.id, row);
    else if (row.row === "REMOVED") this.removedFrom = row.from;
    else if (row.row === "GONE") this.gone.add(rowId.gone(row.other, row.from, row.id));
  }
  rememberGone(row: GoneRow) {
    this.rememberRow(row);
  }
  nextGot = () => ++this.last;

  of(other: string): KeptMessage[] {
    return [...this.messages.values()].filter((one) => one.other === other);
  }
  insOf(other: string): InRow[] {
    return [...this.ins.values()].filter((row) => row.other === other);
  }
  /** One that the server lists, if there is one. */
  chatWith = (other: string) => this.chats.find((chat) => chat.person.id === other && !this.unlisted.has(chat.id)) ?? this.chats.find((chat) => chat.person.id === other);
  /** The other person of a chat, by what was written down here the first time. */
  personOf = (chatId: number): string | undefined => this.owners.get(chatId)?.person ?? this.chats.find((chat) => chat.id === chatId)?.person.id;

  async loadChats() {
    const { chats } = await this.routes.chats();
    if (this.over) return;
    // An empty chat is listed only for the person who opened it first. The one that was opened here is there all the same.
    const missing = this.openedHere.filter((one) => !chats.some((chat) => chat.id === one.id));
    await this.settle([...missing, ...chats]);
  }
  private openedHere: BuddyPrivateChatView[] = [];
  /** The chat with this person, made when there is none. */
  async openChat(person: string): Promise<number> {
    const view = await this.routes.openChat(person);
    if (this.over) throw new PrivateProblem("CLOSED");
    if (view.person.id !== person || (this.personOf(view.id) ?? person) !== person) throw new PrivateProblem("WRONG_CHAT", { person });
    this.openedHere = [view, ...this.openedHere.filter((one) => one.id !== view.id)];
    await this.loadChats();
    return view.id;
  }

  /**
   * THE SERVER'S LIST SAYS WHO THE PERSON OF A CHAT IS ONLY ONCE. Everything on the screen goes by the number, so a number that changed hands would give a text for one person to
   * another. Somebody who was erased has no id any more in the list: their chat stays theirs here.
   */
  private async settle(given: BuddyPrivateChatView[]) {
    const fresh = [...new Map(given.filter((chat) => chat.person.id && !this.owners.has(chat.id)).map((chat) => [chat.id, chat])).values()];
    for (let at = 0; at < fresh.length; at += AT_ONCE) {
      const some = fresh.slice(at, at + AT_ONCE);
      const rows: ChatRow[] = [];
      await this.book.change(some.map((chat) => ({ kind: "event", id: rowId.chat(chat.id) })), (held) => {
        rows.splice(0, rows.length, ...some.map((chat, one) => (held[one] as ChatRow | undefined) ?? { row: "CHAT" as const, id: chat.id, person: chat.person.id, name: chat.person.name }));
        return { rows: held.map((row, one) => (row ? undefined : rows[one])) };
      });
      if (this.over) return;
      for (const row of rows) this.owners.set(row.id, row);
    }
    const listed = given.flatMap((view) => {
      const owner = this.owners.get(view.id);
      // Erased before this device ever saw them: a person that nobody else is.
      const person = owner?.person ?? `former-${view.id}`;
      return view.person.id && view.person.id !== person ? [] : [{ ...view, person: { ...view.person, id: person } }];
    });
    // Also one that holds only what still waits to be sent: out of sight it could neither be seen going nor be given up.
    const waiting = [...this.outs.values()].filter(holdsText);
    const withText = new Set([...this.messages.values(), ...waiting].map((one) => one.other));
    const lost = [...this.owners.values()].filter((owner) => withText.has(owner.person) && !listed.some((chat) => chat.person.id === owner.person));
    this.unlisted.clear();
    for (const { id } of lost) this.unlisted.add(id);
    this.chats = [...listed, ...lost.map((owner) => this.viewOf(owner))];
  }
  /** Of a chat that the server doesn't list: what is here can still be read. */
  private viewOf({ id, person, name }: ChatRow): BuddyPrivateChatView {
    const at = this.of(person).reduce((last, one) => (one.sentAt > last ? one.sentAt : last), "");
    return { id, person: { id: person, name, avatarUrl: null, designation: null, active: false }, lastMessageAt: at || null, createdAt: at || new Date().toISOString(), ready: false, sendBlock: "PERSON_UNAVAILABLE" };
  }

  /* ---------- What goes away ---------- */

  /** What becomes of some messages. null: the row goes. All of it is in the store before the memory changes. */
  private async changeAll(all: KeptMessage[], next: (one: KeptMessage) => KeptMessage | null) {
    for (let at = 0; at < all.length; at += AT_ONCE) {
      const some = all.slice(at, at + AT_ONCE);
      await this.book.change(some.map((one) => ({ kind: "message", id: rowId.message(one) })), (held) => ({ rows: held.map((row) => (row ? next(row as KeptMessage) : undefined)) }));
      if (this.over) return;
      for (const one of some) {
        const now = next(one);
        if (now) this.messages.set(rowId.message(one), now);
        else this.messages.delete(rowId.message(one));
      }
    }
  }
  /** The workspace removed these: "Removed by the workspace." They are found by the number of the chat, because the server doesn't name a person who was erased. */
  async removed(given: readonly { chatId: number; messageId: string }[]) {
    const ids = new Set(given.map(({ chatId, messageId }) => JSON.stringify([this.personOf(chatId), messageId])));
    const all = [...this.messages.values()].filter((one) => one.n !== null && one.is !== "REMOVED" && ids.has(JSON.stringify([one.other, one.id])));
    await this.changeAll(all, (one) => withoutText(one, "REMOVED"));
  }
  /** The workspace keeps messages for so many days: older ones go here as well, by the server's clock, which gave them their time. */
  async clearOld({ retentionDays, now }: { retentionDays: number | null; now: string }) {
    if (this.over) return;
    this.clearedAt = Date.now();
    if (retentionDays === null) return;
    const before = Date.parse(now) - retentionDays * DAY_MS;
    await this.changeAll([...this.messages.values()].filter((one) => Date.parse(one.sentAt) < before), () => null);
  }

  private clearedAt = 0;
  /** After every round: once a day while it is open. */
  async daily() {
    if (this.over || Date.now() - this.clearedAt < DAY_MS) return;
    await this.clearOld(await this.routes.state());
  }
  /** Where the next round reads on among the removed ones. Without anything new it is not worth writing: from the place before, only some come twice. */
  async keepRemovedFrom(from: string, write: boolean) {
    if (write) await this.book.change([{ kind: "event", id: rowId.removed }], () => ({ rows: [{ row: "REMOVED", from }] }));
    if (!this.over) this.removedFrom = from;
  }

  /** Notes what this device sees of somebody's keys now, and shows it. The keys were fetched just before. */
  async look(person: string): Promise<PrivateChat["contact"]> {
    const contact = await this.olm.contact(person);
    if (contact) {
      const devices = (await this.olm.devices(person)).filter((one) => one.signed).map((one) => one.device);
      await this.book.change([{ kind: "event", id: rowId.saw(person) }], ([held]) => sawNow(held as SawRow | undefined, person, contact.key, devices));
    }
    if (!this.over) this.contacts.set(person, contact);
    return contact;
  }
  saw = (person: string) => this.vault.read<SawRow>("event", rowId.saw(person));

  async markRead(other: string) {
    const got = Math.max(0, ...this.of(other).map((one) => one.got));
    if (got <= (this.read.get(other) ?? 0)) return;
    await this.book.change([{ kind: "event", id: rowId.read(other) }], () => ({ rows: [{ row: "READ", other, got }] }));
    if (this.over) return;
    this.read.set(other, got);
    this.show();
  }

  /** Everything is drawn anew: it is asked for after a page, not after each message. A part of the screen that fails must not stop what goes on here. */
  show() {
    if (this.over) return;
    try {
      this.draw();
    } catch {
      // The next one draws everything again.
    }
  }
  private draw() {
    const chats = this.chats.map((view): PrivateChat => {
      const other = view.person.id;
      const [messages, ins, contact] = [this.of(other), this.insOf(other), this.contacts.get(other) ?? null];
      const nameBefore = contact?.pin?.name;
      return {
        view,
        unlisted: this.unlisted.has(view.id),
        contact: contact && nameBefore && nameBefore !== view.person.name ? { ...contact, nameBefore } : contact,
        lines: linesOf(messages, ins),
        outgoing: this.outgoing(other),
        unread: unreadIn(messages, this.me, this.read.get(other) ?? 0),
        held: this.held.get(other) ?? null,
        notReceived: notReceived(messages, ins, this.me, this.device)
      };
    });
    const at = (chat: PrivateChat) => chat.view.lastMessageAt ?? chat.view.createdAt;
    chats.sort((a, b) => at(b).localeCompare(at(a)));
    const unread = chats.reduce((sum, chat) => sum + chat.unread, 0);
    // First the number in the menu: it must be right also when the page throws.
    showUnread(unread);
    usePrivate.setState({ chats, unread, stray: this.stray, stopped: this.olm.stopped });
  }
}

/** As it stays after "Delete for both", or after the workspace removed it: that something was there, and nothing of what. */
export function withoutText({ hash: _hash, ...one }: KeptMessage, is: "DELETED" | "REMOVED" = "DELETED"): KeptMessage {
  return { ...one, is, text: null, replyTo: null, sealed: null };
}

function sawNow(held: SawRow | undefined, person: string, key: string, devices: string[]) {
  if (!held) return { rows: [{ row: "SAW", person, key, devices, changes: [] } satisfies SawRow] };
  const at = new Date().toISOString();
  const changes: SawRow["changes"] = [
    ...(held.key === key ? [] : [{ at, what: "KEY" as const }]),
    ...devices.filter((one) => !held.devices.includes(one)).map((device) => ({ at, what: "DEVICE_ADDED" as const, device })),
    ...held.devices.filter((one) => !devices.includes(one)).map((device) => ({ at, what: "DEVICE_GONE" as const, device }))
  ];
  if (!changes.length) return null;
  return { rows: [{ ...held, key, devices, changes: [...held.changes, ...changes].slice(-CHANGES_KEPT) }] };
}
