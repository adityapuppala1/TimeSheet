/**
 * WHAT: sending, one message after another in each chat (plan, section 6). The keys are fetched and checked for every message, and so is the pin.
 *
 * ONE NUMBER, ONE MESSAGE. The number of a message and the finished request are written down together BEFORE the request goes out. From the moment a request with a number has left, that
 * number is used, whatever the server answers: it may have passed the message on and say that it refused it. So a message that is given up then keeps its number, and the next one says so
 * itself (`gaveUp`), sealed like its text. Only a number that never left is free again. So nothing leaves while the stored row would still say, after a reload, that it never did: a change
 * of the row that failed is made good first (`noteLeaving`), or the message waits.
 *
 * WRITTEN DOWN BEFORE ANYTHING IS ASKED. A text lies in the (sealed) store before the keys for it are fetched (`note`), with the identity it was written to, so a reload loses nothing. In the
 * writing that gives it its number it leaves the list of those that wait: after a crash it is in one of the two places, never in both, and nothing has left before that. It keeps its id, so
 * the server knows it if it comes twice. Sent or discarded, it is taken away in the store as well.
 *
 * RIGHT BEFORE EACH TRY, the first and every later one: the copies are held against the keys as they are now and against the identity that was on the screen when the text was written
 * (`Olm.mayLeave`), and the browser is asked for the lock (`Olm.mustHold`), because a tab that was frozen may have been replaced meanwhile.
 *
 * WHAT STOPS A CHAT stops all that waits in it: a changed identity, "They don't match", a refusal. It is written down with the finished request, so it is still so after a reload. It goes on
 * when the person says so (`retry`), never by itself, and not because one of them was discarded.
 */
import { BUDDY_PRIVATE_CODES, BUDDY_PRIVATE_ENVELOPE, type BuddyPrivateBody, type BuddyPrivateDevicesChanged, type BuddyPrivateSendInput, type BuddyPrivateSent } from "@timesheet/shared";
import { devicesChangedIn } from "./answers";
import { PrivateRefusal } from "./refusal";
import { packEnvelope } from "./envelope";
import type { PrivateDevice } from "./olm";
import { PrivateProblem } from "./problem";
import { rowId, type Changed, type KeptMessage, type OpenRequest, type OutRow, type WaitingText } from "./rows";
import { withoutText, type Session } from "./session";
import type { PrivateOutgoing, PrivateWhy } from "./store";

type Say = WaitingText["say"] | { kind: "SESSION" };
interface Item {
  id: string;
  chatId: number;
  other: string;
  say: Say;
  at: string;
  /** The identity of the other person that was on the screen when it was written, or at the last `retry`. null: none was known yet, and the first one that is seen counts. */
  key: string | null;
  /** It is in the store, in one of the two places. */
  noted: boolean;
  /** The number is counted and the request is written down. */
  written: OpenRequest | null;
  /** A request with it has left. Never taken back. */
  maybeSent: boolean;
  /** The stored row, read after a reload, says that it may have left (`resume`). false: it says that it never did, or nobody knows which of the two. */
  rowSaysLeft: boolean;
}
/** Of one chat. */
interface Queue {
  other: string;
  items: Item[];
  /** Why nothing leaves until `retry`. */
  why: PrivateWhy | null;
  /** Something goes through the items. */
  running: boolean;
  /** The first one is on its way right now. */
  busy: boolean;
  /** How often the other person had no device since something was sent (`AWAY`). */
  away: number;
  /** The row of this chat is written by one after another. */
  saving: Promise<unknown>;
  /** Ends the wait between two tries. */
  hurry?: () => void;
}
/** The server's word about a device list can change again while a copy is sealed. After this many times somebody plays with us. */
const LISTS = 4;
const WAITS = [2_000, 5_000, 15_000, 30_000, 60_000];
/** Somebody who starts again has no device for a moment. It is looked for again so often before the chat is stopped. Every try begins with all checks, so the new identity stops it. */
const AWAY = [2_000, 4_000, 8_000, 15_000];

/** Not sent, and it stays so until the person does something. */
class Stop extends Error {
  constructor(readonly why: PrivateWhy) {
    super(why);
  }
}
const isShown = ({ say }: Item) => say.kind !== "SESSION";

export class Sending {
  private readonly queues = new Map<string, Queue>();
  /** "They don't match" was pressed: nothing leaves, not even what is finished. */
  private readonly differed = new Set<string>();

  constructor(
    private readonly s: Session,
    /** The server says that this browser or its device is not what it was. */
    private readonly doubted: () => void
  ) {
    s.outgoing = (other) => this.view(this.queues.get(other));
  }

  /** After opening: what was finished and not answered goes on with the same bytes, and then what waited behind it, but for what was stopped. */
  resume() {
    for (const { other, open, waits = [], why: whyWaiting = null } of this.s.outs.values()) {
      if (!open && !waits.length) continue;
      const queue = this.queueOf(other);
      const items = waits.map((one): Item => ({ ...one, other, noted: true, written: null, maybeSent: false, rowSaysLeft: false }));
      if (open) {
        const { chatId, body, key, why, left } = open;
        items.unshift({ id: body.id, chatId, other, say: body, at: body.at, key, noted: true, written: open, maybeSent: why ? left : true, rowSaysLeft: why ? left : true });
      }
      // Something may have been written already since this was opened.
      queue.items.unshift(...items.filter((one) => !queue.items.some(({ id }) => id === one.id)));
      // Nobody waits for an empty message.
      if (queue.items.some(isShown)) queue.why ??= open?.why ?? whyWaiting;
      this.go(queue);
    }
  }

  text(chatId: number, other: string, text: string, replyTo?: string): string {
    if (!text || text.length > BUDDY_PRIVATE_ENVELOPE.textMax) throw new PrivateProblem("NOT_A_MESSAGE");
    return this.add(chatId, other, { kind: "TEXT", text, ...(replyTo ? { replyTo } : {}) });
  }
  /** "Delete for both", of one of your own. */
  remove(chatId: number, other: string, message: KeptMessage): string {
    if (message.other !== other || message.from !== this.s.me || message.is !== "TEXT") throw new PrivateProblem("NOT_A_MESSAGE");
    const waits = this.queues.get(other)?.items.find(({ say }) => say.kind === "DELETE" && say.deletes === message.id);
    return waits?.id ?? this.add(chatId, other, { kind: "DELETE", deletes: message.id });
  }
  /** The empty message that gives two devices a new session. */
  session(chatId: number, other: string) {
    const queue = this.queues.get(other);
    if (!queue?.why && !queue?.items.some((item) => !isShown(item))) this.add(chatId, other, { kind: "SESSION" });
  }

  /** All that was stopped in this chat, in its order, for the identity that is on the screen now. */
  retry(other: string) {
    const queue = this.queues.get(other);
    if (!queue) return;
    if (queue.why) {
      const key = this.s.contacts.get(other)?.key ?? null;
      for (const item of queue.items) item.key = key;
      queue.why = null;
      this.noteWhy(queue);
      this.s.show();
    }
    queue.hurry?.();
    this.go(queue);
  }
  /** Gives one up. false: it is on its way at this moment, or it isn't there any more. */
  async discard(id: string): Promise<boolean> {
    const queue = [...this.queues.values()].find(({ items }) => items.some((one) => one.id === id));
    const item = queue?.items.find((one) => one.id === id);
    if (!queue || !item || (queue.busy && queue.items[0] === item)) return false;
    const { why } = queue;
    const after = queue.items.slice(queue.items.indexOf(item) + 1);
    this.drop(queue, item);
    const done = this.letGo(queue, item).catch((error: unknown) => {
      // It is still written down, and would be there again after a reload. Put back before the next one is looked at.
      // Meanwhile the first ones may have been sent, and the chat may have been stopped for another reason.
      const next = queue.items.findIndex((one) => after.includes(one));
      queue.items.splice(next < 0 ? queue.items.length : next, 0, item);
      queue.why ??= why;
      this.s.show();
      throw error;
    });
    queue.saving = done.catch(() => undefined);
    await done;
    queue.hurry?.();
    this.go(queue);
    return true;
  }
  /** In the same step in which "They don't match" is pressed: all that waits here is stopped, also what is finished. */
  halt(other: string) {
    this.differed.add(other);
    const queue = this.queues.get(other);
    if (queue) this.stop(queue, "NUMBERS_DIFFER");
  }
  allow(other: string) {
    this.differed.delete(other);
  }
  /** Back online: don't sit out the waits. */
  hurry() {
    for (const queue of this.queues.values()) queue.hurry?.();
  }
  end() {
    this.hurry();
    this.queues.clear();
  }

  /* ---------- The queue ---------- */

  private queueOf(other: string): Queue {
    const queue = this.queues.get(other) ?? { other, items: [], why: null, running: false, busy: false, away: 0, saving: Promise.resolve() };
    this.queues.set(other, queue);
    return queue;
  }
  private add(chatId: number, other: string, say: Say): string {
    const id = crypto.randomUUID();
    const queue = this.queueOf(other);
    const item: Item = { id, chatId, other, say, at: new Date().toISOString(), key: this.s.contacts.get(other)?.key ?? null, noted: false, written: null, maybeSent: false, rowSaysLeft: false };
    queue.items.push(item);
    // At once. If it fails, `sendOne` does it again before it asks for anything.
    if (isShown(item)) this.note(queue, item).catch(() => undefined);
    this.s.show();
    this.go(queue);
    return id;
  }
  private drop(queue: Queue, item: Item) {
    queue.items = queue.items.filter((one) => one !== item);
    // Nothing is left that the person could try again.
    if (!queue.items.some(isShown)) queue.why = null;
    this.s.show();
  }
  /** Nothing of this chat leaves any more. An empty message that hasn't been sealed is not worth waiting for. */
  private stop(queue: Queue, why: PrivateWhy) {
    queue.items = queue.items.filter((item) => isShown(item) || item.written);
    if (queue.items.some(isShown)) queue.why = why;
    queue.away = 0;
    this.noteWhy(queue);
    this.s.show();
  }
  private view(queue: Queue | undefined): PrivateOutgoing[] {
    if (!queue) return [];
    let first = true;
    const why = this.whyNow(queue);
    return queue.items.filter(isShown).map((item) => {
      const { id, say, at, maybeSent } = item;
      const text = say.kind === "TEXT" ? say : null;
      const goes = !queue.why || (queue.busy && item === queue.items[0]);
      const stopped = !goes && first;
      if (!goes) first = false;
      const behind = stopped ? "STOPPED" : "WAITING";
      return {
        id,
        kind: say.kind === "DELETE" ? "DELETE" : "TEXT",
        text: text?.text ?? null,
        replyTo: text?.replyTo ?? null,
        deletes: say.kind === "DELETE" ? say.deletes : null,
        at,
        state: goes ? "SENDING" : behind,
        why: stopped ? why : null,
        maybeSent
      };
    });
  }
  /** Whoever had no device may have started again since: then that is what the person has to know. */
  private whyNow({ other, why, items }: Queue): PrivateWhy | null {
    const contact = this.s.contacts.get(other);
    if (!contact || !why || !NO_DEVICES.includes(why)) return why;
    const isOther = items.some(({ key }) => key !== null && key !== contact.key);
    return contact.state === "CHANGED" || isOther ? "IDENTITY_CHANGED" : why;
  }

  private go(queue: Queue) {
    if (queue.running) return;
    queue.running = true;
    this.work(queue).catch(() => {
      queue.running = false; // it was closed meanwhile
    });
  }
  private async work(queue: Queue) {
    let fails = 0;
    for (;;) {
      await queue.saving;
      const item = queue.items[0];
      // In one step with the look, so that whoever adds something right after it begins again.
      if (!item || queue.why || this.s.ended) {
        queue.running = false;
        return;
      }
      queue.busy = true;
      let wait: number | null = null;
      try {
        await this.sendOne(queue, item);
        fails = 0;
        queue.away = 0;
        this.drop(queue, item);
      } catch (error) {
        if (!this.s.ended) wait = await this.failed(queue, item, error, fails++);
      } finally {
        queue.busy = false;
      }
      if (!this.s.ended) this.s.show();
      if (wait) await this.pause(queue, wait);
    }
  }
  private pause(queue: Queue, ms: number) {
    return new Promise<void>((resolve) => {
      const done = () => {
        clearTimeout(timer);
        queue.hurry = undefined;
        resolve();
      };
      const timer = setTimeout(done, ms);
      queue.hurry = done;
    });
  }

  /** How long to wait before the next try, or null when it is stopped or given up. */
  private async failed(queue: Queue, item: Item, error: unknown, fails: number): Promise<number | null> {
    const later = WAITS[Math.min(fails, WAITS.length - 1)];
    if (error instanceof PrivateRefusal && !error.final) return error.retryAfterMs ?? later;
    const why = whyOf(error);
    if (why === "CLOSED") {
      this.s.lost();
      return null;
    }
    // The browser's database failed. Nothing was sent, or the same bytes go again.
    const isFull = error instanceof DOMException && error.name === "QuotaExceededError";
    // Waiting makes no room.
    if (!why && !isFull && fails < WAITS.length) return later;
    if (isShown(item) && why && NO_DEVICES.includes(why) && this.s.contacts.get(item.other) && queue.away < AWAY.length) return AWAY[queue.away++];
    if (why === BUDDY_PRIVATE_CODES.NO_DEVICE || why === BUDDY_PRIVATE_CODES.NOT_HERE || why === BUDDY_PRIVATE_CODES.WAITING || why === BUDDY_PRIVATE_CODES.STOPPED) this.doubted();
    if (isShown(item)) this.stop(queue, why ?? (isFull ? "NO_ROOM" : "DAMAGED"));
    else {
      // Nobody waits for an empty message.
      if (item.written) await this.letGo(queue, item);
      this.drop(queue, item);
    }
    return null;
  }

  /* ---------- The row of this chat ---------- */

  /** Only this one writes it, one change after another. `next` gets the row as it is in the store. null: nothing is to be done. Every writing says why the chat is stopped. `before` runs
   *  when it is the turn of this one. */
  private change(queue: Queue, next: (out: OutRow | undefined, held: unknown[]) => { out: OutRow; rows?: unknown[]; more?: Changed["more"] } | null, places: { kind: "message"; id: string }[] = [], before?: () => Promise<void>): Promise<void> {
    const { s } = this;
    const change = queue.saving.then(async () => {
      await before?.();
      let after: OutRow | undefined;
      await s.book.change([{ kind: "event", id: rowId.out(queue.other) }, ...places], ([held, ...others]) => {
        const changed = next(held as OutRow | undefined, others);
        after = changed ? { ...changed.out, why: queue.why } : undefined;
        return changed && { rows: [after, ...(changed.rows ?? [])], more: changed.more };
      });
      if (after && !s.ended) s.outs.set(queue.other, after);
    });
    queue.saving = change.catch(() => undefined);
    return change;
  }
  /** Among those that wait, in their order, with the identity they are written to now. Always before `write`, so nothing that has left is ever put back here. */
  private async note(queue: Queue, item: Item): Promise<void> {
    const { id, chatId, other, say, at } = item;
    if (say.kind === "SESSION") return;
    const place = (one: WaitingText) => queue.items.findIndex((other) => other.id === one.id);
    const next = (out: OutRow = { row: "OUT", other, n: 0, hash: null, open: null }) => {
      // Discarded before it was its turn.
      if (!queue.items.includes(item)) return null;
      const waits = [...(out.waits ?? []).filter((one) => one.id !== id), { id, chatId, say, at, key: item.key }];
      return { out: { ...out, waits: waits.sort((a, b) => place(a) - place(b)) } };
    };
    // Nobody has asked for the keys of this person since it was opened: then it is written to the one that was seen last.
    const withKey = async () => {
      item.key ??= await this.s.olm.pinned(other);
    };
    await this.change(queue, next, [], withKey);
    item.noted = true;
  }
  /** Only what couldn't be written when it came. Those behind the first one as well: they must not wait for their turn to be safe from a reload, nor hold it up. */
  private async noteMissed(queue: Queue, first: Item): Promise<void> {
    if (!first.noted) await this.note(queue, first);
    // What is being written at this moment is not written twice.
    await queue.saving;
    const missed = queue.items.filter((one) => one !== first && isShown(one) && !one.noted && !one.written);
    for (const one of missed) await this.note(queue, one).catch(() => undefined);
  }
  /** `queue.why`, beside the finished request and those that wait, so that a reload changes nothing about it. If that fails, the row says what it said before: `noteLeaving` asks before
   *  anything leaves. */
  private noteWhy({ other, items, why }: Queue) {
    const item = items.find((one) => one.written);
    if (!item && !items.some((one) => one.noted)) return;
    // Once it has left, every change of the row says so.
    if (item && !item.maybeSent) item.rowSaysLeft = false;
    const keyOf = (one: WaitingText) => items.find(({ id }) => id === one.id)?.key ?? one.key;
    const next = (out: OutRow | undefined) => {
      if (!out) return null;
      const open = item && out.open?.body.id === item.id ? { ...out.open, why, left: item.maybeSent } : out.open;
      return { out: { ...out, open, waits: out.waits?.map((one) => ({ ...one, key: keyOf(one) })) } };
    };
    this.change(this.queueOf(other), next).catch(() => undefined);
  }
  /** Right before a request leaves for the first time. Throws when it can't be written, and then nothing leaves. */
  private async noteLeaving(queue: Queue, item: Item): Promise<void> {
    // Before the writing begins: whoever stops the chat meanwhile takes it back, and writes after this.
    item.rowSaysLeft = true;
    try {
      await this.change(queue, (out) => {
        if (out?.open?.body.id !== item.id) throw new PrivateProblem("CLOSED");
        return { out: { ...out, open: { ...out.open, left: true } } };
      });
    } catch (error) {
      item.rowSaysLeft = false;
      throw error;
    }
  }
  /** Gives up what is written down. If it has left, its number stays used and the next message says so. */
  private letGo(queue: Queue, item: Item): Promise<void> {
    if (!item.written) return this.change(queue, (out) => (out?.waits?.some(({ id }) => id === item.id) ? { out: { ...out, waits: without(out, item) } } : null));
    const { body } = item.written;
    return this.change(queue, (out) => {
      if (out?.open?.body.id !== item.id) return null;
      if (!item.maybeSent) return { out: { ...out, open: null, n: body.n - 1, hash: body.prev } };
      return { out: { ...out, open: null, gaveUp: [...(out.gaveUp ?? []), body.n].slice(-BUDDY_PRIVATE_ENVELOPE.gaveUpMax) } };
    });
  }

  /* ---------- One message ---------- */

  private async sendOne(queue: Queue, item: Item): Promise<void> {
    const { s } = this;
    const { other } = item;
    await this.noteMissed(queue, item);
    await s.olm.fetchKeys([other]);
    const contact = await s.look(other);
    s.show();
    if (!contact) throw new Stop("NOT_SET_UP");
    if (contact.state === "CHANGED") throw new Stop("IDENTITY_CHANGED");
    if (contact.state === "DIFFERS") throw new Stop("NUMBERS_DIFFER");
    if (item.key === null) {
      item.key = contact.key;
      if (!item.written) await this.note(queue, item);
    }
    // Accepting another identity is not yet "send it to that one": `retry` is.
    if (item.key !== contact.key) throw new Stop("IDENTITY_CHANGED");
    if (!item.written || !(await this.stillFits(item))) await this.write(queue, item, await this.devicesNow(other), []);
    for (let lists = 0; ; lists++) {
      try {
        const sent = await this.post(queue, item);
        await this.keep(queue, item, sent);
        return;
      } catch (error) {
        const changed = devicesChangedIn(error);
        if (!changed || lists === LISTS) throw error;
        // The same message, with its id, its number and its commitment, for other devices.
        const { targets, leftOut } = this.asNamed(other, changed);
        await s.olm.fetchKeys([other]);
        await this.write(queue, item, targets, leftOut);
      }
    }
  }

  /** What the library has of both people. One's own device that only waits is not signed yet, and gets nothing. */
  private async devicesNow(other: string): Promise<PrivateDevice[]> {
    const { me, device: here, olm } = this.s;
    const [theirs, mine] = [await olm.devices(other), await olm.devices(me)];
    return [...theirs.map(({ device }) => ({ person: other, device })), ...mine.filter((one) => one.signed && one.device !== here).map(({ device }) => ({ person: me, device }))];
  }

  /** The devices as the server's refusal names them. `Olm.seal` refuses all of it when one of them was not signed by its owner. */
  private asNamed(other: string, { devices, full }: BuddyPrivateDevicesChanged): { targets: PrivateDevice[]; leftOut: PrivateDevice[] } {
    const { me, device: here } = this.s;
    const named = devices.filter((one) => one.deviceId !== here).map((one) => ({ person: one.userId, device: one.deviceId }));
    if (named.some((one) => one.person !== me && one.person !== other)) throw new Stop("UNCONFIRMED_DEVICE");
    if (!named.some((one) => one.person === other)) throw new Stop("NOT_SET_UP");
    const targets = named.filter((one) => !full.includes(one.device));
    if (!targets.some((one) => one.person === other)) throw new Stop("ALL_CLOSED");
    return { targets, leftOut: named.filter((one) => full.includes(one.device)) };
  }

  /** Whether the finished copies may go out as they are. Asked for a request of an earlier try, and again right before each one leaves. */
  private mayLeave({ other, key, written }: Item): Promise<void> {
    const { request, people, key: sealedFor } = written!;
    if (key !== sealedFor) throw new PrivateProblem("IDENTITY_CHANGED", { person: other });
    return this.s.olm.mayLeave(
      other,
      sealedFor,
      request.copies.map(({ deviceId, copy }, at) => ({ person: people[at], device: deviceId, copy }))
    );
  }
  /** false: it has to be sealed again, for another identity or for the devices there are now. */
  private async stillFits(item: Item): Promise<boolean> {
    try {
      await this.mayLeave(item);
      return true;
    } catch (error) {
      if (error instanceof PrivateProblem && (error.code === "IDENTITY_CHANGED" || error.code === "UNCONFIRMED_DEVICE")) return false;
      throw error;
    }
  }

  /** Seals a copy for each device, and writes the finished request down. The first time the message gets its number here. */
  private async write(queue: Queue, item: Item, targets: PrivateDevice[], leftOut: PrivateDevice[]): Promise<void> {
    const { s } = this;
    const before = item.written;
    const body = before?.body ?? this.bodyOf(item, s.outs.get(item.other));
    const packed = before ? null : await packEnvelope(body);
    const sealed = before?.sealed ?? packed!.content;
    const commitment = before?.request.commitment ?? packed!.commitment;
    const copies = await s.olm.seal(targets, sealed);
    const request: BuddyPrivateSendInput = { id: item.id, commitment, silent: body.kind !== "TEXT", copies: copies.map(({ device, copy }) => ({ deviceId: device, copy })), leftOut: leftOut.map(({ device }) => device) };
    const theirs = leftOut.filter(({ person }) => person === item.other).length;
    const open: OpenRequest = { chatId: item.chatId, body, sealed, request, key: item.key!, people: copies.map(({ person }) => person), leftOut: theirs, why: null, left: item.maybeSent };
    // Without a reason to stand still it counts as left. Whoever stops the chat meanwhile takes this back, and writes after it.
    item.rowSaysLeft = true;
    await this.change(queue, (out) => {
      // Only this tab sends. If the row says something else, another one has taken over since.
      const isNext = !out?.open && (out?.n ?? 0) === body.n - 1 && (out?.hash ?? null) === body.prev && (!isShown(item) || Boolean(out?.waits?.some(({ id }) => id === item.id)));
      if (!(before ? out?.open?.body.id === item.id : isNext)) throw new PrivateProblem("CLOSED");
      return { out: { ...out, row: "OUT", other: item.other, n: body.n, hash: packed?.hash ?? out!.hash, open, waits: without(out, item) } };
    }).catch((error: unknown) => {
      item.rowSaysLeft = false;
      throw error;
    });
    if (s.ended) throw new PrivateProblem("CLOSED");
    item.written = open;
  }

  private bodyOf({ id, other, say, at }: Item, out: OutRow | undefined): BuddyPrivateBody {
    const { workspace, me, device } = this.s;
    // The devices it heard from last: there is room for so many, and removed ones stay in the list.
    const heard = this.s.insOf(other).filter((row) => row.from === other).sort((a, b) => Date.parse(b.at) - Date.parse(a.at)).slice(0, BUDDY_PRIVATE_ENVELOPE.seenMax);
    const seen = Object.fromEntries(heard.map((row) => [row.device, row.n]));
    const gaveUp = out?.gaveUp?.length ? { gaveUp: out.gaveUp } : {};
    return { v: BUDDY_PRIVATE_ENVELOPE.version, workspace, from: me, fromDevice: device, to: other, id, n: (out?.n ?? 0) + 1, prev: out?.hash ?? null, seen, at, ...gaveUp, ...say };
  }

  private post(queue: Queue, item: Item): Promise<BuddyPrivateSent> {
    const { chatId, request } = item.written!;
    return this.s.routes.send(chatId, request, async () => {
      if (!item.rowSaysLeft) await this.noteLeaving(queue, item);
      await this.mayLeave(item);
      await this.s.olm.mustHold();
      // The chat was stopped and let go on in the meantime. Nothing has left, and the next try begins with the row.
      if (!item.rowSaysLeft) throw new Error("stopped meanwhile");
      // Asked last, and without waiting: it may have been pressed a moment ago.
      if (this.differed.has(item.other)) throw new PrivateProblem("NUMBERS_DIFFER");
      if (item.maybeSent) return;
      item.maybeSent = true;
      this.s.show();
    });
  }

  /** The server has it. */
  private async keep(queue: Queue, item: Item, { seq, sentAt }: BuddyPrivateSent): Promise<void> {
    const { s } = this;
    const { body, sealed, leftOut } = item.written!;
    const hash = s.outs.get(item.other)?.hash ?? undefined;
    const kept: KeptMessage[] = [];
    if (body.kind === "TEXT") {
      const { text, replyTo = null, seen } = body;
      const one: KeptMessage = { is: "TEXT", other: item.other, from: s.me, device: s.device, id: item.id, n: body.n, text, replyTo, at: body.at, seq, sentAt, got: s.nextGot(), sealed: { body: sealed.body, opening: sealed.opening }, hash, seen };
      kept.push(leftOut ? { ...one, leftOut } : one);
    }
    const targets = body.kind === "DELETE" ? s.of(item.other).filter((one) => one.from === s.me && one.id === body.deletes) : [];
    await this.change(
      queue,
      (out, held) => ({
        out: { ...out!, open: null },
        rows: held.map((one) => one && withoutText(one as KeptMessage)),
        more: kept.map((one) => ({ kind: "message", id: rowId.message(one), value: one }))
      }),
      targets.map((one) => ({ kind: "message", id: rowId.message(one) }))
    );
    if (s.ended) return;
    for (const one of [...kept, ...targets.map((target) => withoutText(target))]) s.remember(one);
    const chat = s.chatWith(item.other);
    if (chat && body.kind === "TEXT") chat.lastMessageAt = sentAt;
  }
}

/** The other person has set up, and the server names no device of theirs. */
const NO_DEVICES: PrivateWhy[] = ["NOBODY_TO_SEND_TO", "NOT_SET_UP"];
const without = (out: OutRow | undefined, { id }: Item) => out?.waits?.filter((one) => one.id !== id);

function whyOf(error: unknown): PrivateWhy | null {
  if (error instanceof Stop) return error.why;
  if (error instanceof PrivateRefusal || error instanceof PrivateProblem) return error.code;
  return null;
}
