/**
 * FOR THE TESTS ONLY, never part of the product: the library with everything it can do. It plays the attacker, and it looks into the library
 * and the stores of a victim.
 */
import * as lib from "@matrix-org/matrix-sdk-crypto-wasm";
import { parts, TestChat } from "./chat";

const uid = (person: string) => new lib.UserId(person.startsWith("@") ? person : `@${person}:w1`);
type Request = { id?: string; type: lib.RequestType; body: string; event_type?: string };

class Raw {
  machine!: lib.OlmMachine;
  constructor(
    readonly user: string,
    readonly device: string
  ) {}
  async post(path: string, body: unknown) {
    return (await fetch(`/api${path}`, { method: "POST", headers: { "x-user": this.user, "x-device": this.device }, body: JSON.stringify(body) })).json();
  }
  async open() {
    await lib.initAsync();
    this.machine = await lib.OlmMachine.initialize(uid(this.user), new lib.DeviceId(this.device), undefined, undefined, { debug() {}, info() {}, warn() {}, error() {} });
    await this.machine.updateTrackedUsers([uid(this.user)]);
    await this.upkeep();
    return this;
  }
  async pass(request: Request) {
    const paths = ["/keys/upload", "/keys/query", "/keys/claim", "/to-device", "/keys/signatures"];
    const answer = await this.post(paths[request.type], JSON.parse(request.body));
    if (request.id) await this.machine.markRequestAsSent(request.id, request.type, JSON.stringify(answer));
  }
  async upkeep() {
    for (const request of (await this.machine.outgoingRequests()) as Request[]) await this.pass(request);
  }
  async makeIdentity() {
    const made = await this.machine.bootstrapCrossSigning(true);
    if (made.uploadKeysRequest) await this.pass(made.uploadKeysRequest);
    await this.post("/keys/identity", { keys: JSON.parse(made.uploadSigningKeysRequest.body), signatures: JSON.parse(made.uploadSignaturesRequest.body) });
    await this.refresh(this.user);
  }
  async refresh(...people: string[]) {
    await this.machine.updateTrackedUsers(people.map(uid));
    await this.pass(this.machine.queryKeysForUsers(people.map(uid)));
    const claim = await this.machine.getMissingSessions(people.map(uid));
    if (claim) await this.pass(claim);
  }
  async trustMyself() {
    const mine = await this.machine.getIdentity(uid(this.user));
    await this.post("/keys/signatures", JSON.parse((await mine!.verify()).body));
  }
  async trustDevice(device: string) {
    const mine = await this.machine.getDevice(uid(this.user), new lib.DeviceId(device));
    await this.post("/keys/signatures", JSON.parse((await mine!.verify()).body));
  }
  /** An encrypted event of any type, to anybody, also from an unsigned device. */
  async seal(person: string, device: string, type: string, content: unknown) {
    const target = await this.machine.getDevice(uid(person), new lib.DeviceId(device));
    const { algorithm, sender_key, ciphertext } = JSON.parse(await target!.encryptToDeviceEvent(type, content, lib.CollectStrategy.allDevices()));
    return { algorithm, sender_key, ciphertext };
  }
  async send(person: string, device: string, type: string, content: unknown, commitment = "") {
    await this.post("/send", { chat: person, commitment, copies: [{ person, device, copy: await this.seal(person, device, type, content) }] });
  }
  /** A message with an envelope of its own making. `sent` instead of its commitment, if given. */
  async say(person: string, device: string, change: object = {}, sent?: string) {
    const body = JSON.stringify({ v: 1, kind: "TEXT", workspace: "w1", from: this.user, fromDevice: this.device, to: person, id: crypto.randomUUID(), n: 1, prev: null, seen: {}, at: new Date().toISOString(), text: `from ${this.user}`, ...change });
    const { webcrypto } = parts;
    const opening = webcrypto.randomBytes(32);
    const commitment = sent ?? webcrypto.toBase64(await webcrypto.hmac(await webcrypto.hmacKey(opening), webcrypto.utf8(body)));
    await this.send(person, device, "timesphere.private", { body, opening: webcrypto.toBase64(opening), pad: "" }, commitment);
  }
  async receive() {
    const inbox = await this.post("/inbox", {});
    const events = inbox.items.map((item: { from: string; copy: unknown }) => ({ type: "m.room.encrypted", sender: `@${item.from}:w1`, content: item.copy }));
    const got = await this.machine.receiveSyncChanges(JSON.stringify(events), new lib.DeviceLists(), new Map([["signed_curve25519", inbox.left.oneTime]]), undefined, new lib.DecryptionSettings(lib.TrustRequirement.CrossSigned));
    await this.post("/inbox/received", { ids: inbox.items.map((item: { id: number }) => item.id) });
    return got.map((event) => ({ kind: lib.ProcessedToDeviceEventType[event.type], raw: JSON.parse(event.rawEvent) }));
  }
  async signingKeys() {
    return signingKeysOf(this.machine);
  }
}
async function signingKeysOf(machine: lib.OlmMachine) {
  const status = await machine.crossSigningStatus();
  return [status.hasMaster, status.hasSelfSigning, status.hasUserSigning];
}
/** The library inside an open chat. */
const inside = (chat: TestChat) => (chat.olm as unknown as { machine: lib.OlmMachine }).machine;

/** Copies of a database and back, to look at what is left in it and to play a stolen copy. */
const asked = <T>(request: IDBRequest<T>) =>
  new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
type Copy = Record<string, [IDBValidKey, unknown][]>;
const store = {
  async names(part: string) {
    return (await indexedDB.databases()).map((one) => one.name!).filter((name) => name.includes(part));
  },
  async library() {
    return (await store.names("-library")).find((name) => !name.endsWith("meta"))!;
  },
  async copy(name: string): Promise<Copy> {
    const db = await asked(indexedDB.open(name));
    const out: Copy = {};
    for (const at of db.objectStoreNames) {
      const rows = db.transaction(at).objectStore(at);
      const [keys, values] = await Promise.all([asked(rows.getAllKeys()), asked(rows.getAll())]);
      out[at] = keys.map((key, i) => [key, values[i]]);
    }
    db.close();
    return out;
  },
  async put(name: string, copy: Copy) {
    const db = await asked(indexedDB.open(name));
    const transaction = db.transaction(Object.keys(copy), "readwrite");
    for (const [at, rows] of Object.entries(copy)) {
      transaction.objectStore(at).clear();
      for (const [key, value] of rows) transaction.objectStore(at).put(value, key);
    }
    await new Promise((resolve, reject) => {
      transaction.oncomplete = resolve;
      transaction.onabort = reject;
    });
    db.close();
  }
};
Object.assign(window, { lib, Raw, inside, signingKeysOf, uid, store, parts, openChat: TestChat.open });
