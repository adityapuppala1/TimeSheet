/**
 * WHAT: the only file that imports the library (@matrix-org/matrix-sdk-crypto-wasm). It seals and opens copies and keeps the keys. We write no
 * cipher, key exchange or ratchet. tests/unit/buddy-private-library.test.ts holds the list of the library's calls that may be used here.
 *
 * WHAT IT HOLDS (docs/superpowers/plans/2026-12-29-buddy-chat-private.md, sections 3, 5 and 6)
 *   - `pass`: only upload, query and claim of keys leave. The library acts on verification and secret events while it opens a message, before
 *     anybody can see what they are, and wants to answer: once with the private signing keys. Nothing it wants to send to a device goes out.
 *   - One false answer about the person's own identity makes the library throw the private signing keys away for good. So every answer is held
 *     against the person's own keys BEFORE the library gets it.
 *   - The library writes to a changed identity and opens from it. So the pin is checked before each copy, sealed or opened.
 *   - The library uses a message up when it can't open it. So the sender's keys have to be there and fit before it gets the copy.
 *   - One queue: nothing changes between a check and what comes after it. Rounds of receiving have a queue of their own around it.
 *   - Around each piece of work it asks whether it is still open and this tab still holds the lock. After the end no copy and no text comes out.
 *
 * USE
 *   set-up      `Olm.open`, `makeIdentity`
 *   joining     `Olm.open`, `upkeep`, then `joining(device)` on both sides (its number: number.ts), then `approveDevice` on the main device and
 *               `acceptIdentity` on the new one, each with exactly what was on the screen
 *   sending     `fetchKeys([other])`, `seal(devices, content)`, then `await mustHold()` with nothing between it and the request that sends all
 *               copies: a tab that was frozen after sealing would send a second text under a key that another tab has used since
 *   receiving   `receive(fetch, done)`. In `done`: "HELD" stays on the server. "OPEN" and "LOST" are saved together with their `receipt` in one
 *               `Vault.write`, then confirmed. "SAVED" is only confirmed
 *   changes     `contact`, then `accept`, `matches` or `differs` with the key that was on the screen
 *   the end     `close`, in the same step in which the person signs out; `forgetLibraryStore` for "Remove this device"
 * People are named by their id in the product. What is thrown is a `PrivateProblem`, or whatever a function of `KeyRoutes` threw.
 */
import { buddyPrivateCopySchema, type BuddyPrivateCopy } from "@timesheet/shared";
import type { DecryptedToDeviceEvent, Device, OlmMachine, OtherUserIdentity, OwnUserIdentity } from "@matrix-org/matrix-sdk-crypto-wasm";
import { checkPin, Pins, type Pin } from "./pins";
import { PrivateProblem, type PrivateProblemCode } from "./problem";
import { NO_ANSWER, PrivateRefusal } from "./refusal";
import { Trust } from "./trust";
import type { Vault, VaultChange } from "./vault";
import { sha256, toBase64, utf8 } from "./webcrypto";

type Library = typeof import("@matrix-org/matrix-sdk-crypto-wasm");
type Identity = OwnUserIdentity | OtherUserIdentity;

const EVENT_TYPE = "timesphere.private";
const SEALED_TYPE = "m.room.encrypted";
const ONE_TIME = "signed_curve25519";
/** The library asks again while something is open, for instance new one-time keys after a count. */
const ROUNDS = 5;
/** So often in a row the server may say that it has fewer one-time keys than it was given a moment ago. The library would make new ones each time, without end. Then none are made for an
 *  hour: the server gives out the fallback key meanwhile. */
const FALSE_COUNTS = 3;
/** A server that takes them and still says that none are left could go on for ever. So many uploads of only one-time keys in one stretch of NO_KEYS_MS, far more than people use. */
const UPLOADS = 6;
const NO_KEYS_MS = 3_600_000;

export interface DeviceKeys {
  curve25519: string;
  ed25519: string;
}
/** The public halves of the three keys of the person. `sent`: the server has them. */
export interface OwnKeys {
  main: string;
  selfSigning: string;
  userSigning: string;
  sent: boolean;
}

/** The routes under /api/buddy/private that a request of the library goes to, as it is, and what they answer. */
export interface KeyRoutes {
  upload(body: unknown): Promise<unknown>;
  query(body: unknown): Promise<unknown>;
  claim(body: unknown): Promise<unknown>;
  /** The three public keys and the signature of this device, once. */
  identity(body: { keys: unknown; signatures: unknown }): Promise<unknown>;
  approve(device: string, signatures: unknown): Promise<unknown>;
  signatures(body: unknown): Promise<unknown>;
}

export interface OlmSettings {
  workspace: string;
  /** The person of this device. */
  me: string;
  device: string;
  /** Of vault.ts, both. */
  storeName: string;
  storeKey: Uint8Array;
  routes: KeyRoutes;
  /** Whom this device trusts (trust.ts) and which copies it has saved are kept here. */
  vault: Vault;
  /** `Tab.held` of tab.ts. */
  holdsTab: () => Promise<boolean>;
  /** What the person is called on the screen now, for the pin. */
  nameOf?: (person: string) => string | undefined;
}

export interface PrivateDevice {
  person: string;
  device: string;
}
/** What the two sides of a joining compare. */
export interface Joining {
  identityKey: string;
  device: string;
  keys: DeviceKeys;
}
export interface Contact {
  /** The identity key the library holds now. */
  key: string;
  /** NEW: never written to or read from. CHANGED, DIFFERS: nothing goes in or out. */
  state: "NEW" | "SAME" | "CHANGED" | "DIFFERS";
  /** What this device wrote down. Its `comparedAt` is about `key` only while `state` is SAME. */
  pin?: Pin;
  /** The person was called so when the key was written down or compared, and the server calls them something else now: "This chat was with Ben Okoro until now." It can be a new name, and it
   *  can be another person. "They match" ends it, and before anything was compared "Go on without comparing" as well. Only in `usePrivate`. */
  nameBefore?: string;
}
export interface SealedCopy extends PrivateDevice {
  copy: BuddyPrivateCopy;
}
export interface WaitingCopy {
  /** Whom the server names. Never believed, only held against the copy. */
  from: string;
  copy: unknown;
}
/** What the server has left of this device. The library makes new ones when there are too few. */
export interface KeysLeft {
  oneTime: number;
  fallbackUnused: boolean;
}
/** What the server has for this device, oldest first. */
export interface Waiting<Copy extends WaitingCopy> {
  copies: Copy[];
  left: KeysLeft;
}
export type Received =
  /** `receipt` goes into the same `Vault.write` as the message. As long as it is kept, the same copy is known when it comes again. */
  | (OpenedCopy & { receipt?: VaultChange })
  /** Its receipt is there: the server only didn't hear that it was saved. */
  | { is: "SAVED" };
export type OpenedCopy =
  /** `sender` is proven. `content` is not checked: envelope.ts does that. */
  | { is: "OPEN"; sender: PrivateDevice; content: unknown }
  /** Not given to the library. It stays on the server, and may open in a later round. */
  | { is: "HELD"; why: PrivateProblemCode }
  /** It can't be opened any more, or never could: "This message couldn't be opened here. Ask for it again." */
  | { is: "LOST"; why: "NOT_OPENED" | "NOT_OURS" };

const quiet = { debug() {}, info() {}, warn() {}, error() {} };
/** A slow line needs half of this for the 1.85 MB. */
export const LOAD_LIMIT_MS = 60_000;
let loading: Promise<Library> | undefined;

/** Loads the library, from our own address, the first time somebody opens Private chat. After the limit it goes on in the background, and the next opening may find it. */
async function load(): Promise<Library> {
  loading ??= import("@matrix-org/matrix-sdk-crypto-wasm").then(async (loaded) => {
    await loaded.initAsync();
    return loaded;
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new PrivateProblem("NOT_LOADED")), LOAD_LIMIT_MS);
  });
  try {
    return await Promise.race([loading, late]);
  } catch {
    throw new PrivateProblem("NOT_LOADED");
  } finally {
    clearTimeout(timer);
  }
}

/** "Remove this device", the library's half of it. Ours: `Vault.forget`. */
export async function forgetLibraryStore(name: string): Promise<void> {
  const remove = (database: string) =>
    new Promise<void>((resolve, reject) => {
      const request = indexedDB.deleteDatabase(database);
      request.onsuccess = () => resolve();
      request.onerror = () => reject(request.error);
    });
  await Promise.all([remove(`${name}${STORE}::matrix-sdk-crypto`), remove(`${name}${STORE}::matrix-sdk-crypto-meta`)]);
}
const STORE = "-library";

export class Olm {
  /** What the library wanted to send by itself and was not allowed to: the kind only. */
  readonly refused: string[] = [];
  /** The last answer about the person themselves was false. Nothing is sealed or opened until an honest one comes. */
  private ownKeysFalse = false;
  /** Of FALSE_COUNTS: how many there were, and when the last one was. */
  private falseCounts = { times: 0, at: 0 };
  /** Of UPLOADS: when they were. */
  private uploads: number[] = [];
  private closed = false;
  private queue: Promise<unknown> = Promise.resolve();
  private rounds: Promise<unknown> = Promise.resolve();
  private readonly trust: Trust;
  private readonly pins: Pins;
  /** How often somebody said "They don't match" about a person since this was opened. An older decision that still waited sees that it is old. */
  private readonly differed = new Map<string, number>();

  private constructor(
    private readonly lib: Library,
    private readonly machine: OlmMachine,
    private readonly settings: OlmSettings
  ) {
    this.trust = new Trust(settings.vault, () => this.mustHold());
    this.pins = new Pins(this.trust, settings.nameOf);
  }

  /** Makes the store when there is none. No request goes out: call `upkeep` next. */
  static async open(settings: OlmSettings): Promise<Olm> {
    const lib = await load();
    const user = libraryUser(settings.me, settings.workspace);
    let machine: OlmMachine;
    try {
      const store = await lib.StoreHandle.openWithKey(settings.storeName + STORE, settings.storeKey, quiet);
      machine = await lib.OlmMachine.initFromStore(new lib.UserId(user), new lib.DeviceId(settings.device), store, quiet);
    } catch {
      // Our own store has opened with the same two halves, so it isn't the key: the library's store is spoilt.
      throw new PrivateProblem("DAMAGED");
    }
    // Both are on by default, after every start.
    machine.roomKeyRequestsEnabled = false;
    machine.roomKeyForwardingEnabled = false;
    const olm = new Olm(lib, machine, settings);
    try {
      await olm.sameDevice();
      await machine.updateTrackedUsers([new lib.UserId(user)]);
      await olm.mustHold();
    } catch (error) {
      olm.close();
      throw error;
    }
    return olm;
  }

  /**
   * The library makes a new store without a word when its own is gone, and would then put new keys over the old ones on the server. So this
   * device's keys are written down the first time, and compared at every later opening, before anything leaves.
   */
  private async sameDevice(): Promise<void> {
    const { device } = await this.trust.read();
    const keys = this.deviceKeys;
    if (!device) await this.trust.change((row) => ({ ...row, device: keys }));
    else if (!sameKeys(device, keys)) throw new PrivateProblem("NO_STORE");
  }

  /** At once: what waits in the queue is not done any more. */
  close() {
    if (this.closed) return;
    this.closed = true;
    this.machine.close();
  }

  /** The server gave a false key for the person themselves. An honest answer to `fetchKeys` ends it. */
  get stopped() {
    return this.ownKeysFalse;
  }

  get deviceKeys(): DeviceKeys {
    this.mustBeOpen();
    const keys = this.machine.identityKeys;
    return { curve25519: keys.curve25519.toBase64(), ed25519: keys.ed25519.toBase64() };
  }

  /** Throws CLOSED unless Private chat is open and this tab still has the lock. Right before sending: see USE. */
  async mustHold(): Promise<void> {
    if (!this.closed && !(await this.settings.holdsTab())) this.close();
    this.mustBeOpen();
  }

  /** The person's own identity key, as this device wrote it down. undefined: it has not joined yet. */
  ownKey(): Promise<string | undefined> {
    return this.whileHeld(async () => (await this.trust.read()).own?.main);
  }

  /* ---------- Keys ---------- */

  /** Sends what the library has to say about keys. After opening, and now and then. */
  upkeep(left?: KeysLeft): Promise<void> {
    return this.one(async () => {
      if (left) await this.give([], left);
      await this.sendWaiting();
    });
  }

  /** Asks the server for the keys of these people and of the person themselves. Before every message, and before a round of opening. */
  fetchKeys(people: string[]): Promise<void> {
    return this.one(() => this.fetch(people));
  }

  /* ---------- Set-up and joining ---------- */

  /** On the first device: makes the identity that signs the person's devices. After a lost answer it sends the same one again. */
  makeIdentity(): Promise<void> {
    return this.one(async () => {
      const { own: before } = await this.trust.read();
      if (before?.sent) throw new PrivateProblem("ALREADY_SET_UP");
      await this.sendWaiting();
      const made = await this.machine.bootstrapCrossSigning(!before);
      if (made.uploadKeysRequest) await this.pass(made.uploadKeysRequest);
      const keys = JSON.parse(made.uploadSigningKeysRequest.body) as { master_key: PublicKey; self_signing_key: PublicKey; user_signing_key: PublicKey };
      const own = { main: onlyKey(keys.master_key), selfSigning: onlyKey(keys.self_signing_key), userSigning: onlyKey(keys.user_signing_key) };
      // Written down from what was made here, before the server hears of it.
      await this.trust.change((row) => ({ ...row, own: { ...own, sent: false } }));
      await this.settings.routes.identity({ keys, signatures: JSON.parse(made.uploadSignaturesRequest.body) });
      await this.trust.change((row) => ({ ...row, own: { ...own, sent: true } }));
      await this.fetch([]);
    });
  }

  /** What to compare when `device` joins: on the new device its own keys, on the main device those the server gave. null: not known (yet). */
  joining(device: string): Promise<Joining | null> {
    return this.one(async () => {
      const identity = await this.identityOf(this.settings.me);
      if (!identity) return null;
      const keys = device === this.settings.device ? this.deviceKeys : keysOf(await this.deviceOf(this.settings.me, device));
      return keys && { identityKey: masterKeyOf(identity), device, keys };
    });
  }

  /** "They match" on the main device. Signs the new one, if its keys are still the ones that were compared. */
  approveDevice(compared: Joining): Promise<void> {
    return this.one(async () => {
      const { me, routes } = this.settings;
      if (this.ownKeysFalse) throw new PrivateProblem("OWN_KEYS");
      if ((await this.trust.read()).own?.main !== compared.identityKey) throw new PrivateProblem("DEVICE_CHANGED", { device: compared.device });
      const device = await this.deviceOf(me, compared.device);
      if (!device || !sameKeys(keysOf(device), compared.keys)) throw new PrivateProblem("DEVICE_CHANGED", { device: compared.device });
      const signed = await device.verify().catch(() => {
        throw new PrivateProblem("NOT_MAIN");
      });
      await routes.approve(compared.device, JSON.parse(signed.body));
      await this.fetch([]);
    });
  }

  /** "They match" on the new device: from now on this is the person's identity here. It can't send without this. */
  acceptIdentity(compared: Joining): Promise<void> {
    return this.one(async () => {
      const { me, device, routes } = this.settings;
      if ((await this.trust.read()).own) throw new PrivateProblem("ALREADY_SET_UP");
      const identity = await this.identityOf(me);
      if (!identity || !isOwn(identity) || masterKeyOf(identity) !== compared.identityKey) throw new PrivateProblem("IDENTITY_CHANGED", { person: me });
      if (compared.device !== device || !sameKeys(this.deviceKeys, compared.keys)) throw new PrivateProblem("DEVICE_CHANGED", { device });
      const signed = await identity.verify();
      await routes.signatures(JSON.parse(signed.body));
      // The library has checked that the main key signed the other two.
      const own = { main: compared.identityKey, selfSigning: keyIn(identity.selfSigningKey), userSigning: keyIn(identity.userSigningKey), sent: true };
      await this.trust.change((row) => ({ ...row, own }));
      await this.fetch([]);
    });
  }

  /* ---------- Other people ---------- */

  /** What the library and the pin say now. null: the server gave no identity for this person. Call `fetchKeys` before. */
  contact(person: string): Promise<Contact | null> {
    return this.one(async () => {
      const identity = await this.identityOf(person);
      if (!identity) return null;
      const key = masterKeyOf(identity);
      const pin = await this.pins.of(person);
      const check = checkPin(pin, key);
      const state = check === "FIRST" ? "NEW" : check;
      return { key, state: state !== "DIFFERS" && isFlagged(identity) ? "CHANGED" : state, pin };
    });
  }

  /** The identity key of this person that is written down here, whatever the library or the server say now. */
  pinned(person: string): Promise<string | null> {
    return this.whileHeld(async () => (await this.pins.of(person))?.identityKey ?? null);
  }

  /** The devices the server names for a person, and whether that person signed them. */
  devices(person: string): Promise<{ device: string; signed: boolean }[]> {
    return this.one(async () => (await this.devicesOf(person)).map((one) => ({ device: one.deviceId.toString(), signed: one.isCrossSignedByOwner() })));
  }

  /** "Go on without comparing". `key`: the one that was on the screen. */
  accept(person: string, key: string): Promise<void> {
    return this.decided(person, key, (mayStill) => this.pins.accept(person, key, mayStill));
  }

  /** "They match". `key`: the one the number was made of. */
  matches(person: string, key: string): Promise<void> {
    return this.decided(person, key, (mayStill) => this.pins.matches(person, key, mayStill));
  }

  /** "They don't match". Written at once: it doesn't wait for a server that is silent, and stops a message that is being sealed. */
  differs(person: string, key: string): Promise<void> {
    this.differed.set(person, (this.differed.get(person) ?? 0) + 1);
    return this.whileHeld(() => this.pins.differs(person, key));
  }

  /* ---------- Messages ---------- */

  /**
   * One copy for each device but this one, in the order given. All or nothing: a device that its owner has not signed, or a changed identity,
   * and nobody gets anything. `devices`: all that the server named for both people. Next: `mustHold`, then send.
   */
  seal(devices: PrivateDevice[], content: unknown): Promise<SealedCopy[]> {
    return this.one(async () => {
      const { me, device: here } = this.settings;
      const targets = devices.filter((one) => one.person !== me || one.device !== here);
      if (!targets.some((one) => one.person !== me)) throw new PrivateProblem("NOBODY_TO_SEND_TO");
      for (const target of targets) await this.signedDevice(target);
      const claim = await this.machine.getMissingSessions([...new Set(targets.map((one) => one.person))].map((person) => this.user(person)));
      if (claim) await this.pass(claim);
      const copies: SealedCopy[] = [];
      for (const target of targets) {
        const device = await this.signedDevice(target);
        const made = await device.encryptToDeviceEvent(EVENT_TYPE, content, this.lib.CollectStrategy.identityBasedStrategy()).catch(() => {
          throw new PrivateProblem("NOT_SEALED", target);
        });
        const { algorithm, sender_key, ciphertext } = JSON.parse(made) as Record<string, unknown>;
        const copy = onlyTheCopy({ algorithm, sender_key, ciphertext }); // without the id that the library adds for itself
        if (!copy) throw new PrivateProblem("NOT_SEALED", target);
        copies.push({ ...target, copy });
      }
      // Somebody may have pressed "They don't match" meanwhile.
      for (const person of new Set(targets.map((one) => one.person))) await this.mayUse(person);
      return copies;
    });
  }

  /**
   * Whether finished copies may leave now: `key` is the identity of `person` they were sealed for, and nothing about any of their devices has changed since. A request can be old by the
   * time it goes out, so what `seal` has checked is not enough. Throws like `seal`. Next: `mustHold`, then send.
   */
  mayLeave(person: string, key: string, copies: SealedCopy[]): Promise<void> {
    return this.one(async () => {
      for (const { copy, ...target } of copies) {
        const device = await this.signedDevice(target);
        if (device.curve25519Key?.toBase64() !== Object.keys(copy.ciphertext)[0]) throw new PrivateProblem("UNCONFIRMED_DEVICE", target);
      }
      const identity = await this.identityOf(person);
      if (!identity || masterKeyOf(identity) !== key) throw new PrivateProblem("IDENTITY_CHANGED", { person });
    });
  }

  /**
   * One round: opens waiting copies one after another, oldest first, after the keys of all their senders were fetched. `done` is awaited before
   * the next one is opened: save the message there, then confirm it. A crash in between costs that one message on this device, and no other.
   *
   * A round ends before the next one begins, and only then `fetch` asks the server: a list from before would hold copies that were just opened,
   * and what can be opened only once would be lost. Once a copy of a device is held, so are all after it in this round, also when the person decides or
   * honest keys come in the middle of it: the library keeps the keys of only 40 messages that were skipped. `done` may call this object, but may not wait for another `receive`: that one waits for it.
   */
  receive<Copy extends WaitingCopy>(fetch: () => Promise<Waiting<Copy>>, done: (copy: Copy, received: Received) => Promise<void>): Promise<void> {
    const round = this.rounds.then(async () => {
      const { copies, left } = await this.whileHeld(fetch);
      if (copies.length) await this.fetchKeys([...new Set(copies.map((copy) => copy.from))]);
      const held = new Map<string, Received & { is: "HELD" }>();
      for (const copy of copies) {
        const received = await this.one(async () => held.get(deviceOf(copy)) ?? (await this.openOnce(copy, left)));
        if (received.is === "HELD") held.set(deviceOf(copy), received);
        this.mustBeOpen();
        await done(copy, received);
      }
      await this.upkeep(left);
    });
    this.rounds = round.catch(() => undefined);
    return round;
  }

  private async openOnce({ from, copy: given }: WaitingCopy, left: KeysLeft): Promise<Received> {
    const copy = onlyTheCopy(given);
    if (!copy) return { is: "LOST", why: "NOT_OURS" };
    const receipt: VaultChange = { kind: "copy", id: toBase64(await sha256(utf8(JSON.stringify(copy)))), value: new Date().toISOString() };
    if (await this.settings.vault.read(receipt.kind, receipt.id)) return { is: "SAVED" };
    const opened = await this.openCopy({ from, copy }, left);
    return opened.is === "HELD" ? opened : { ...opened, receipt };
  }

  private async openCopy({ from, copy }: { from: string; copy: BuddyPrivateCopy }, left: KeysLeft): Promise<OpenedCopy> {
    // First everything that can be known without the library: it uses a copy up that it can't open.
    let device: string;
    try {
      await this.mayUse(from);
      const sender = (await this.devicesOf(from)).find((one) => one.curve25519Key?.toBase64() === copy.sender_key);
      if (!sender?.isCrossSignedByOwner()) return { is: "HELD", why: "UNCONFIRMED_DEVICE" };
      device = sender.deviceId.toString();
    } catch (error) {
      if (error instanceof PrivateProblem) return { is: "HELD", why: error.code };
      throw error;
    }
    const [result] = await this.give([{ type: SEALED_TYPE, sender: libraryUser(from, this.settings.workspace), content: copy }], left);
    if (result?.type !== this.lib.ProcessedToDeviceEventType.Decrypted) return { is: "LOST", why: "NOT_OPENED" };
    const { encryptionInfo, rawEvent } = result as DecryptedToDeviceEvent;
    const inner = JSON.parse(rawEvent) as { type?: unknown; content?: unknown };
    const proven = encryptionInfo.sender.toString() === libraryUser(from, this.settings.workspace) && encryptionInfo.senderDevice?.toString() === device && encryptionInfo.senderCurve25519Key === copy.sender_key;
    if (inner.type !== EVENT_TYPE || !proven) return { is: "LOST", why: "NOT_OURS" };
    return { is: "OPEN", sender: { person: from, device }, content: inner.content };
  }

  /* ---------- The checks ---------- */

  /** One thing at a time, so that what was checked is still so when it is used. */
  private one<T>(work: () => Promise<T>): Promise<T> {
    const next = this.queue.then(() => this.whileHeld(work));
    this.queue = next.catch(() => undefined);
    return next;
  }

  /** Nothing comes out of work that ended after the end, and whatever the library or the store say then is CLOSED. */
  private async whileHeld<T>(work: () => Promise<T>): Promise<T> {
    await this.mustHold();
    try {
      return await work();
    } finally {
      await this.mustHold();
    }
  }

  private mustBeOpen() {
    if (this.closed) throw new PrivateProblem("CLOSED");
  }

  /** Throws unless the identity the library holds now for this person is the one we may write to and read from. First contact writes the pin. */
  private async mayUse(person: string): Promise<void> {
    if (this.ownKeysFalse) throw new PrivateProblem("OWN_KEYS");
    const { own } = await this.trust.read();
    if (!own) throw new PrivateProblem("NOT_JOINED");
    const identity = await this.identityOf(person);
    if (!identity) throw new PrivateProblem("NO_KEYS", { person });
    const key = masterKeyOf(identity);
    if (person === this.settings.me) {
      if (key !== own.main || identity.hasVerificationViolation()) throw new PrivateProblem("OWN_KEYS");
      return;
    }
    if (isFlagged(identity)) throw new PrivateProblem("IDENTITY_CHANGED", { person });
    const check = await this.pins.meet(person, key);
    if (check === "CHANGED") throw new PrivateProblem("IDENTITY_CHANGED", { person });
    if (check === "DIFFERS") throw new PrivateProblem("NUMBERS_DIFFER", { person });
  }

  private async signedDevice(target: PrivateDevice): Promise<Device> {
    await this.mayUse(target.person);
    const device = await this.deviceOf(target.person, target.device);
    if (!device?.isCrossSignedByOwner()) throw new PrivateProblem("UNCONFIRMED_DEVICE", target);
    return device;
  }

  /**
   * The person has decided about a key. It has to be the one the library holds now, and not one that came in the meantime. Nor may
   * "They don't match" have come: that one doesn't wait in the queue, so it can be written before an older decision. The last word counts.
   */
  private decided(person: string, key: string, write: (mayStill: () => void) => Promise<void>): Promise<void> {
    const before = this.differed.get(person);
    const mayStill = () => {
      if (this.differed.get(person) !== before) throw new PrivateProblem("NUMBERS_DIFFER", { person });
    };
    return this.one(async () => {
      const identity = await this.identityOf(person);
      if (!identity || isOwn(identity) || masterKeyOf(identity) !== key) throw new PrivateProblem("IDENTITY_CHANGED", { person });
      await write(mayStill);
      if (identity.identityNeedsUserApproval()) await identity.pinCurrentMasterKey();
    });
  }

  /**
   * Every answer about keys comes through here before the library gets it. A key of the person themselves that is wrong or missing: the whole
   * answer is dropped. An answer that says something about them without being asked is checked in the same way.
   */
  private async checkOwnKeys(asked: { device_keys?: object }, answer: KeyAnswer): Promise<void> {
    const { own } = await this.trust.read();
    if (!own) return;
    const me = libraryUser(this.settings.me, this.settings.workspace);
    const given = [answer.master_keys?.[me], answer.self_signing_keys?.[me], answer.user_signing_keys?.[me]];
    const nothing = given.every((key) => key === undefined);
    // The set-up was interrupted: the server may not have them yet.
    if (nothing && !own.sent) return;
    if (nothing && !Object.hasOwn(asked.device_keys ?? {}, me) && !answer.device_keys?.[me]) return;
    this.ownKeysFalse = ![own.main, own.selfSigning, own.userSigning].every((key, at) => isOnly(given[at], key));
    if (this.ownKeysFalse) throw new PrivateProblem("OWN_KEYS");
  }

  /* ---------- To the library and back ---------- */

  /** The only way out for what the library wants to send. */
  private async pass(request: { id?: string; type: number; body: string }): Promise<void> {
    const { RequestType } = this.lib;
    const { routes } = this.settings;
    const body = JSON.parse(request.body) as { device_keys?: object; one_time_keys?: object };
    let answer: unknown;
    switch (request.type) {
      case RequestType.KeysUpload:
        if (!body.device_keys && this.enoughKeys()) return;
        answer = await routes.upload(body);
        this.countKeys(body, answer);
        break;
      case RequestType.KeysQuery:
        answer = await routes.query(body);
        await this.checkOwnKeys(body, (answer ?? {}) as KeyAnswer);
        break;
      case RequestType.KeysClaim:
        answer = await routes.claim(body);
        break;
      default:
        this.refused.push(RequestType[request.type]);
        // Told as sent, so that the library doesn't offer it again.
        answer = {};
    }
    // While the server answered, Private chat was closed, or this tab slept and another one took over. The library must not write any more.
    await this.mustHold();
    if (!request.id) return;
    try {
      await this.machine.markRequestAsSent(request.id, request.type, JSON.stringify(answer));
    } catch {
      // It has the form of an answer and isn't one. The library has taken nothing of it.
      throw new PrivateRefusal(NO_ANSWER);
    }
  }

  /** Whether one-time keys alone may not be uploaded now. When they may, it is counted. */
  private enoughKeys(): boolean {
    const now = Date.now();
    this.uploads = this.uploads.filter((at) => now - at < NO_KEYS_MS);
    if (this.uploads.length >= UPLOADS || (this.falseCounts.times >= FALSE_COUNTS && now - this.falseCounts.at < NO_KEYS_MS)) return true;
    this.uploads.push(now);
    return false;
  }
  private countKeys(body: { one_time_keys?: object }, answer: unknown) {
    const given = Object.keys(body.one_time_keys ?? {}).length;
    if (!given) return;
    const left = (answer as { one_time_key_counts?: Record<string, unknown> } | undefined)?.one_time_key_counts?.[ONE_TIME] ?? 0;
    const isTrue = Number(left) >= given;
    this.falseCounts = isTrue ? { times: 0, at: 0 } : { times: this.falseCounts.times + 1, at: Date.now() };
  }

  private async sendWaiting(): Promise<void> {
    for (let round = 0; round < ROUNDS; round++) {
      const requests = await this.machine.outgoingRequests();
      if (!requests.length) return;
      for (const request of requests) await this.pass(request);
    }
  }

  private async fetch(people: string[]): Promise<void> {
    const all = [...new Set([this.settings.me, ...people])];
    // What the library asks about a new person is answered at once: until then every question about them waits a full second.
    await this.machine.updateTrackedUsers(all.map((person) => this.user(person)));
    await this.sendWaiting();
    await this.pass(this.machine.queryKeysForUsers(all.map((person) => this.user(person))));
  }

  /** Without the last argument the library opens from everybody. A count that is left out means "none left" to it. */
  private give(events: { type: typeof SEALED_TYPE; sender: string; content: unknown }[], left: KeysLeft) {
    const { DecryptionSettings, DeviceLists, TrustRequirement } = this.lib;
    const unused = new Set(left.fallbackUnused ? [ONE_TIME] : []);
    return this.machine.receiveSyncChanges(JSON.stringify(events), new DeviceLists(), new Map([[ONE_TIME, left.oneTime]]), unused, new DecryptionSettings(TrustRequirement.CrossSigned));
  }

  private user(person: string) {
    return new this.lib.UserId(libraryUser(person, this.settings.workspace));
  }
  private identityOf(person: string): Promise<Identity | undefined> {
    return this.machine.getIdentity(this.user(person));
  }
  private deviceOf(person: string, device: string): Promise<Device | undefined> {
    return this.machine.getDevice(this.user(person), new this.lib.DeviceId(device));
  }
  private async devicesOf(person: string): Promise<Device[]> {
    return (await this.machine.getUserDevices(this.user(person), 0)).devices();
  }
}

/* ---------- Small readers ---------- */

type PublicKey = { keys: Record<string, string> };
type KeyAnswer = Partial<Record<"device_keys" | "master_keys" | "self_signing_keys" | "user_signing_keys", Record<string, unknown>>>;

/** How the library names a person, and how the server finds them in its requests. */
export const libraryUser = (person: string, workspace: string) => `@${person}:${workspace}`;

const isOwn = (identity: Identity): identity is OwnUserIdentity => "userSigningKey" in identity;
/** The library's own two warnings, beside our pin. */
const isFlagged = (identity: Identity) => identity.hasVerificationViolation() || (!isOwn(identity) && identity.identityNeedsUserApproval());

function onlyKey({ keys }: PublicKey): string {
  const all = Object.values(keys);
  if (all.length !== 1) throw new PrivateProblem("NO_KEYS");
  return all[0];
}
const keyIn = (json: string) => onlyKey(JSON.parse(json) as PublicKey);
const masterKeyOf = (identity: Identity) => keyIn(identity.masterKey);
/** Exactly this key, under its own name, and no other one beside it. */
function isOnly(given: unknown, key: string): boolean {
  const entries = Object.entries((given as PublicKey | undefined)?.keys ?? {});
  return entries.length === 1 && entries[0][0] === `ed25519:${key}` && entries[0][1] === key;
}

function keysOf(device: Device | undefined): DeviceKeys | null {
  if (!device?.curve25519Key || !device.ed25519Key) return null;
  return { curve25519: device.curve25519Key.toBase64(), ed25519: device.ed25519Key.toBase64() };
}
const sameKeys = (a: DeviceKeys | null, b: DeviceKeys) => a?.curve25519 === b.curve25519 && a.ed25519 === b.ed25519;

/** The pair that a session belongs to, as far as a copy says it. */
const deviceOf = ({ from, copy }: WaitingCopy) => JSON.stringify([from, (copy as { sender_key?: unknown } | null)?.sender_key ?? null]);

/** A new object with what belongs into a copy, or null when anything is missing, wrong or more. */
function onlyTheCopy(given: unknown): BuddyPrivateCopy | null {
  const checked = buddyPrivateCopySchema.safeParse(given);
  return checked.success ? checked.data : null;
}
