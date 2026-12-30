/**
 * The made-up server with the routes of the product (/api/buddy/private, contract: packages/shared/src/buddy-private.ts), in memory, for the tests of
 * the engine. Keys lie in the post office. It is honest until `malice` says something else. Who asks stands in the token: person and browser.
 */
import { randomBytes, randomUUID } from "node:crypto";
import { buddyPrivateSendSchema } from "@timesheet/shared";
import { AT, PostOffice, type Json } from "./post-office.ts";

export interface Device {
  id: string;
  user: string;
  browser: string;
  name: string;
  state: "WAITING" | "ACTIVE" | "REMOVED";
  main: boolean;
  share: string;
  at: string;
}
export type Waiting = { device: string; id: string; chatId: number; seq: number; messageId: string; senderId: string; senderDeviceId: string; commitment: string; silent: boolean; sentAt: string; copy: Json };
interface Chat {
  id: number;
  people: [string, string];
  by: string;
  seq: number;
  last: string | null;
  at: string;
}
export type Asked = { who: string; browser: string; method: string; path: string; body: Json };

class Refused extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    readonly details: Json = {}
  ) {
    super(code);
  }
}
const off = () => new Refused(404, "BUDDY_PRIVATE_NOT_FOUND");

export class PrivateApi {
  devices: Device[] = [];
  chats: Chat[] = [];
  messages = new Map<string, { chatId: number; seq: number; sentAt: string; by: string; device: string; commitment: string }>();
  waiting: Waiting[] = [];
  events: { id: string; user: string; what: string; deviceName: string; at: string }[] = [];
  asked: Asked[] = [];
  removed: { chatId: number; messageId: string }[] = [];
  /** What it calls somebody now. */
  names = new Map<string, string>([["u1", "Asha Rao"], ["u2", "Ben Okoro"], ["u3", "Chen Li"]]);
  /** Their entries hold no person any more. */
  erased = new Set<string>();
  retentionDays: number | null = null;
  full = new Set<string>();
  blocked = false;
  mode: "TRIAL" | "STOPPED" | "OFF" = "TRIAL";
  remembered = true;
  // eslint-disable-next-line sonarjs/no-hardcoded-passwords -- for made-up people
  password = "right";
  version = new Map<string, { identity: number; device: number }>();
  /** Added to the server's clock. */
  ahead = 0;
  private last = 0;
  malice: {
    /** Changes an answer, or throws, before it goes out. */
    answer?: (asked: Asked, answer: any) => void;
    /** Never answers a request like this, after or before it was done. */
    silent?: (asked: Asked) => "BEFORE" | "AFTER" | undefined;
    /** Answers with this status, before anything is done. */
    fail?: (asked: Asked) => [number, string, Json?] | undefined;
    query?: (answer: Json, asker: string, asked: string[]) => void;
    /** Names more devices in its refusal of a message, or fewer. */
    named?: (devices: { userId: string; deviceId: string }[]) => { userId: string; deviceId: string }[];
  } = {};

  constructor(readonly office: PostOffice) {}

  refuse = (status: number, code: string, details?: Json) => new Refused(status, code, details);
  now = () => new Date(Date.now() + this.ahead).toISOString();
  here = (who: string, browser: string) => this.devices.find((one) => one.user === who && one.browser === browser && one.state !== "REMOVED");
  active = (who: string) => this.devices.filter((one) => one.user === who && one.state === "ACTIVE");
  private note(user: string, what: string, deviceName: string) {
    this.events.push({ id: String(++this.last), user, what, deviceName, at: this.now() });
  }
  private versionOf(user: string) {
    const row = this.version.get(user) ?? { identity: 0, device: 0 };
    this.version.set(user, row);
    return row;
  }

  /** null: it never answers. */
  async handle(asked: Asked): Promise<{ status: number; body: Json } | null> {
    this.asked.push(asked);
    this.office.seen.push(JSON.stringify(asked.body ?? {}));
    const quiet = this.malice.silent?.(asked);
    if (quiet === "BEFORE") return null;
    try {
      const failure = this.malice.fail?.(asked);
      if (failure) throw new Refused(...failure);
      const answer = structuredClone(this.answer(asked)) ?? {};
      this.malice.answer?.(asked, answer);
      return quiet === "AFTER" ? null : { status: 200, body: answer };
    } catch (error) {
      if (!(error instanceof Refused)) throw error;
      return { status: error.status, body: { code: error.code, message: `Said by the server: ${error.code}`, details: error.details } };
    }
  }

  private answer({ who, browser, method, path, body }: Asked): any {
    if (this.mode === "OFF") throw off();
    const url = new URL(path, "https://x");
    const route = `${method} ${url.pathname}`;
    const here = this.here(who, browser);
    const must = (state?: "ACTIVE") => {
      if (!here) throw new Refused(409, "BUDDY_PRIVATE_NO_DEVICE");
      if (state && here.state !== state) throw new Refused(409, "BUDDY_PRIVATE_WAITING");
      return here;
    };
    switch (route) {
      case "GET /state": {
        const open = this.devices.filter((one) => one.user === who && one.state !== "REMOVED");
        const { identity, device } = this.versionOf(who);
        return {
          mode: this.mode,
          reason: this.mode === "STOPPED" ? "SETTING" : null,
          trial: { until: "2027-03-01", peopleMax: 25 },
          me: { id: who, workspaceId: "w1" },
          hasIdentity: Boolean(this.office.person(who).master),
          identityVersion: identity,
          deviceVersion: device,
          devices: open.map(({ id, name, state, main, at }) => ({ id, name, state, main, createdAt: at, lastSeenAt: at })),
          hereId: here?.id ?? null,
          remembered: this.remembered,
          waiting: this.waiting.some((one) => one.device === here?.id && !one.silent && one.senderId !== who),
          retentionDays: this.retentionDays,
          now: this.now()
        };
      }
      case "POST /devices":
      case "POST /start-again": {
        if (body.password !== this.password) throw new Refused(403, "BUDDY_PRIVATE_SIGN_IN_AGAIN", { needs: "PASSWORD" });
        const again = route.endsWith("again");
        if (again) this.end(who, this.devices.filter((one) => one.user === who), "STARTED_AGAIN");
        else if (here) throw new Refused(409, "BUDDY_PRIVATE_KEYS");
        const joining = Boolean(this.office.person(who).master);
        const device: Device = { id: randomUUID(), user: who, browser, name: body.name, state: "WAITING", main: false, share: randomBytes(32).toString("base64").replace(/=+$/, ""), at: this.now() };
        this.devices.push(device);
        this.versionOf(who).device++;
        if (joining) this.note(who, "ASKED", device.name);
        return { deviceId: device.id, share: device.share, joining };
      }
      case "POST /devices/here/share":
        return { deviceId: must().id, share: must().share };
      case "POST /keys/upload":
        return this.office.handle("/keys/upload", who, must().id, body);
      case "POST /keys/query":
        must();
        return this.query(who, body);
      case "POST /keys/claim":
        return this.office.handle("/keys/claim", who, must().id, body);
      case "POST /keys/identity": {
        const device = must();
        const first = !this.office.person(who).master;
        this.office.handle("/keys/identity", who, device.id, body);
        Object.assign(device, { state: "ACTIVE", main: true });
        this.versionOf(who).identity++;
        if (first && this.events.some((one) => one.user === who && one.what === "SET_UP")) this.note(who, "STARTED_AGAIN", device.name);
        if (first) this.note(who, "SET_UP", device.name);
        return {};
      }
      case "POST /keys/signatures":
        return this.office.handle("/keys/signatures", who, must().id, body);
      case "GET /people":
        return { people: ["u1", "u2", "u3"].filter((one) => one !== who).map((one) => ({ person: this.view(one), ready: this.active(one).length > 0 })), more: false };
      case "GET /chats":
        return { chats: this.chats.filter((chat) => chat.people.includes(who) && (chat.seq > 0 || chat.by === who)).map((chat) => this.chatView(chat, who)) };
      case "POST /chats": {
        must("ACTIVE");
        const people = [who, body.userId].sort() as [string, string];
        let chat = this.chats.find((one) => one.people.join() === people.join());
        if (!chat) {
          chat = { id: this.chats.length + 1, people, by: who, seq: 0, last: null, at: this.now() };
          this.chats.push(chat);
        }
        return this.chatView(chat, who);
      }
      case "GET /inbox": {
        const device = must("ACTIVE");
        const all = this.waiting.filter((one) => one.device === device.id && BigInt(one.id) > BigInt(url.searchParams.get("after") ?? 0));
        const { oneTime, fallback } = this.office.device(who, device.id);
        const keys = { oneTime: oneTime.size, fallbackUnused: fallback.size > 0 };
        return { items: all.slice(0, 100).map(({ device: _device, ...one }) => one), more: all.length > 100, keys, ...this.removedPage(url.searchParams) };
      }
      case "POST /inbox/received": {
        const device = must("ACTIVE");
        this.waiting = this.waiting.filter((one) => one.device !== device.id || !body.ids.includes(one.id));
        return {};
      }
    }
    const [, first, id, last] = url.pathname.split("/");
    if (method === "DELETE" && first === "devices") {
      const device = this.devices.find((one) => one.id === id && one.user === who);
      if (!device) throw off();
      if (device.state !== "REMOVED") this.end(who, [device], device.state === "ACTIVE" ? "REMOVED" : "REFUSED");
      return {};
    }
    if (first === "devices" && last === "approve") {
      if (!must("ACTIVE").main) throw new Refused(409, "BUDDY_PRIVATE_KEYS");
      this.office.handle("/keys/signatures", who, must().id, body);
      const device = this.devices.find((one) => one.id === id && one.state !== "REMOVED");
      if (!device) throw off();
      device.state = "ACTIVE";
      this.note(who, "APPROVED", device.name);
      return {};
    }
    if (first === "events") {
      const events = this.events.filter((one) => one.user === id && (id === who || !["ASKED", "REFUSED"].includes(one.what))).reverse();
      return { userId: id, identityVersion: this.versionOf(id).identity, devices: this.active(id).map(({ id: device, name, main, at }) => ({ id: device, name, main, createdAt: at })), events: events.map(({ user: _user, ...one }) => one) };
    }
    if (first === "chats" && last === "messages") return this.send(who, must("ACTIVE"), Number(id), body);
    throw off();
  }

  /** A place is the number of those before it. */
  private removedPage(query: URLSearchParams) {
    const place = query.get("removedAfter");
    if (query.has("after") && place === null) return { removed: [], removedNext: null, removedFrom: null };
    const from = Number(place?.split("-")[0] ?? 0);
    const until = Math.min(from + 500, this.removed.length);
    return { removed: this.removed.slice(from, until), removedNext: until < this.removed.length ? `${until}-0-0` : null, removedFrom: `${until}-0-0` };
  }
  private view = (id: string) => ({ id: this.erased.has(id) ? "" : id, name: this.erased.has(id) ? "Former colleague" : (this.names.get(id) ?? id), avatarUrl: null, designation: null, active: !this.erased.has(id) });
  private chatView(chat: Chat, who: string) {
    const other = chat.people.find((one) => one !== who)!;
    return { id: chat.id, person: this.view(other), lastMessageAt: chat.last, createdAt: chat.at, ready: this.active(other).length > 0, sendBlock: null };
  }

  /** Others see ACTIVE devices only, the person themselves the waiting one as well. */
  private query(who: string, body: Json) {
    const answer = this.office.handle("/keys/query", who, "-", body);
    for (const [name, devices] of Object.entries(answer.device_keys as Json)) {
      const person = name.slice(1).split(":")[0];
      for (const id of Object.keys(devices as Json)) {
        const device = this.devices.find((one) => one.id === id);
        if (device && (device.state === "REMOVED" || (device.state === "WAITING" && person !== who))) delete (devices as Json)[id];
      }
    }
    this.malice.query?.(answer, who, Object.keys(body.device_keys));
    return answer;
  }

  private send(who: string, from: Device, chatId: number, given: Json) {
    // The product's own schema: what the engine sends has to pass it.
    const message = buddyPrivateSendSchema.parse(given);
    const chat = this.chats.find((one) => one.id === chatId && one.people.includes(who));
    if (!chat) throw off();
    const before = this.messages.get(message.id);
    if (before) {
      if (before.by !== who || before.device !== from.id || before.commitment !== message.commitment) throw off();
      return { id: message.id, chatId, seq: before.seq, sentAt: before.sentAt };
    }
    if (this.mode === "STOPPED") throw new Refused(409, "BUDDY_PRIVATE_STOPPED", { reason: "SETTING" });
    if (this.blocked) throw new Refused(403, "BUDDY_PRIVATE_BLOCKED", { block: "PERSON_UNAVAILABLE" });
    let named = chat.people.flatMap((person) => this.active(person)).filter((one) => one !== from).map((one) => ({ userId: one.user, deviceId: one.id }));
    named = this.malice.named?.(named) ?? named;
    const full = named.filter((one) => this.full.has(one.deviceId)).map((one) => one.deviceId);
    const same = (a: string[], b: string[]) => [...a].sort().join() === [...b].sort().join();
    const open = named.filter((one) => !full.includes(one.deviceId)).map((one) => one.deviceId);
    if (!same(open, message.copies.map((copy) => copy.deviceId)) || !same(full, message.leftOut)) throw new Refused(409, "BUDDY_PRIVATE_DEVICES", { devices: named, full });
    chat.seq++;
    const sentAt = this.now();
    if (!message.silent) chat.last = sentAt;
    this.messages.set(message.id, { chatId, seq: chat.seq, sentAt, by: who, device: from.id, commitment: message.commitment });
    for (const { deviceId, copy } of message.copies) this.put({ device: deviceId, chatId, seq: chat.seq, messageId: message.id, senderId: who, senderDeviceId: from.id, commitment: message.commitment, silent: message.silent, sentAt, copy });
    return { id: message.id, chatId, seq: chat.seq, sentAt };
  }
  put(one: Omit<Waiting, "id">) {
    this.waiting.push({ id: String(++this.last), ...one });
  }

  end(who: string, gone: Device[], what: string) {
    for (const device of gone) {
      if (device.state === "REMOVED") continue;
      if (what !== "STARTED_AGAIN") this.note(who, what, device.name);
      device.state = "REMOVED";
      this.office.person(who).devices.delete(device.id);
      this.waiting = this.waiting.filter((one) => one.device !== device.id);
    }
    if (!this.active(who).length) {
      const had = this.office.person(who).master;
      this.office.people.delete(AT(who));
      if (had && what === "STARTED_AGAIN") this.note(who, what, gone[0]?.name ?? "");
    }
    this.versionOf(who).device++;
  }
}
