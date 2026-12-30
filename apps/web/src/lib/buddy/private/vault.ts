/**
 * WHAT: our own store on this device: messages, copies that were saved, events seen, notes, and one row about trust (trust.ts). Each row is
 * sealed by itself.
 *
 * THE KEY has two halves: a random secret made here, which the browser keeps and never gives out, and the share, which the server gives only to
 * a living session. HKDF makes one key for the library's store and two for this one. The server's half alone opens nothing.
 *
 * NO NAMES IN THE CLEAR. A row lies under an HMAC of its id, so the files don't say whom somebody writes with. (The library's own store does.)
 *
 * USE: `Vault.open(storeName(workspace, person), share)`, with `create: true` only in the set-up. Give `libraryKey` to `Olm.open` and wipe it.
 * `write` takes several changes as one: all are there after a crash, or none. Save a message, what was counted with it, and the `receipt` of its
 * copy (olm.ts) in one `write`. A row that is written more than once, like a counter: read it with `look`, and give its `seen` with the change.
 */
import { PrivateProblem } from "./problem";
import { derivedBytes, derivedNameKey, derivedSealKey, hmac, openBytes, randomBytes, sealBytes, secretFrom, toBase64, utf8 } from "./webcrypto";

export const vaultKinds = ["message", "copy", "event", "note", "trust"] as const;
export type VaultKind = (typeof vaultKinds)[number];
/** `value: null` removes the row. */
export interface VaultChange {
  kind: VaultKind;
  id: string;
  value: unknown;
  /** Of `look`. Then all of this `write` happens only if the row is still the one that was read, and throws `RowChanged` otherwise. */
  seen?: Seen;
}
/** Which writing of a row was read. null: there was no row. */
export type Seen = Uint8Array | null;
/** Another tab has written the row since it was read. Nothing was written. */
export class RowChanged extends Error {
  override name = "RowChanged";
}
interface Row {
  iv: Uint8Array<ArrayBuffer>;
  sealed: Uint8Array<ArrayBuffer>;
}

/** Of both stores of a person, with an ending for each: another person in the same browser has others. */
export const storeName = (workspace: string, person: string) => `timesphere-private-${workspace}-${person}`;

const VAULT = "-vault";
const SECRET = "secret";
const HALF = "half";
/** Whose stores these are, in the clear: it has to be read without the server's half, once the device was removed and nobody gives that half out any more. The server knows the id. */
const DEVICE = "device";
const SHARE_BYTES = 32;
/** A row that opens only with the right key. Written together with the secret, so it is always there. */
const CHECK: VaultChange = { kind: "note", id: "check", value: "ok" };
/** Of trust.ts. Written together with the secret as well: a store without it was tampered with. */
export const TRUST = { kind: "trust", id: "trust", value: { pins: [] } } as const satisfies VaultChange;

const answer = <T>(request: IDBRequest<T>) =>
  new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
const finished = (transaction: IDBTransaction) =>
  new Promise<void>((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onabort = () => reject(transaction.error);
  });

/** Every writing has an `iv` of its own, so it says which one this is. */
const isStill = (row: Row | undefined, seen: Seen) => (row && seen ? row.iv.length === seen.length && row.iv.every((byte, at) => byte === seen[at]) : !row && !seen);

/** null: there is none, and none is made. */
async function openStore(name: string, create: boolean): Promise<IDBDatabase | null> {
  const opening = indexedDB.open(name, 1);
  let missing = false;
  opening.onupgradeneeded = () => {
    if (create) for (const store of [SECRET, ...vaultKinds]) opening.result.createObjectStore(store);
    else {
      missing = true;
      opening.transaction?.abort();
    }
  };
  try {
    const db = await answer(opening);
    // So that "Remove this device" never waits for us.
    db.onversionchange = () => db.close();
    return db;
  } catch (error) {
    if (missing) return null;
    throw error;
  }
}

export class Vault {
  private constructor(
    private readonly db: IDBDatabase,
    private readonly sealKey: CryptoKey,
    private readonly nameKey: CryptoKey
  ) {}

  /** `share`: the server's half, 32 bytes. */
  static async open(name: string, share: Uint8Array<ArrayBuffer>, options: { create?: boolean; device?: string } = {}): Promise<{ vault: Vault; libraryKey: Uint8Array<ArrayBuffer> }> {
    if (share.length !== SHARE_BYTES) throw new PrivateProblem("WRONG_SHARE");
    const db = await openStore(name + VAULT, options.create ?? false);
    if (!db) throw new PrivateProblem("NO_STORE");
    try {
      const held = await answer<CryptoKey | undefined>(db.transaction(SECRET).objectStore(SECRET).get(HALF));
      if (!held && !options.create) throw new PrivateProblem("NO_STORE");
      const secret = held ?? (await newSecret());
      const label = (what: string) => utf8(`timesphere-private-${what}-v1`);
      const [sealKey, nameKey, libraryKey] = await Promise.all([
        derivedSealKey(secret, share, label("vault")),
        derivedNameKey(secret, share, label("names")),
        derivedBytes(secret, share, label("library"), 32)
      ]);
      const vault = new Vault(db, sealKey, nameKey);
      if (held) await vault.check();
      else await vault.write([CHECK, TRUST], { secret, device: options.device });
      return { vault, libraryKey };
    } catch (error) {
      db.close();
      throw error;
    }
  }

  /** The device whose stores lie here. null: there are none, or they don't say. */
  static async deviceOf(name: string): Promise<string | null> {
    const db = await openStore(name + VAULT, false);
    if (!db) return null;
    try {
      const device = await answer<unknown>(db.transaction(SECRET).objectStore(SECRET).get(DEVICE));
      return typeof device === "string" ? device : null;
    } finally {
      db.close();
    }
  }

  /** "Remove this device", our half of it. The library's store: `forgetLibraryStore`. */
  static async forget(name: string): Promise<void> {
    await answer(indexedDB.deleteDatabase(name + VAULT));
  }

  close() {
    this.db.close();
  }

  async read<T>(kind: VaultKind, id: string): Promise<T | undefined> {
    return (await this.look<T>(kind, id)).value;
  }

  /** To write the row again: `seen` belongs into that change. A tab that was frozen in between would put an old row over a newer one. */
  async look<T>(kind: VaultKind, id: string): Promise<{ value?: T; seen: Seen }> {
    const name = await this.nameOf(kind, id);
    const row = await answer<Row | undefined>(this.db.transaction(kind).objectStore(kind).get(name));
    return row ? { value: await this.openRow<T>(kind, name, row), seen: row.iv } : { seen: null };
  }

  /** In no order. */
  async all<T>(kind: VaultKind): Promise<T[]> {
    const store = this.db.transaction(kind).objectStore(kind);
    const [names, rows] = await Promise.all([answer(store.getAllKeys()), answer<Row[]>(store.getAll())]);
    return Promise.all(rows.map((row, at) => this.openRow<T>(kind, String(names[at]), row)));
  }

  write(changes: VaultChange[]): Promise<void>;
  /** With the new secret, in the same transaction. Only `open` does this. */
  write(changes: VaultChange[], first: { secret: CryptoKey; device?: string }): Promise<void>;
  async write(changes: VaultChange[], first?: { secret: CryptoKey; device?: string }): Promise<void> {
    // All is sealed first: a transaction ends by itself as soon as it has to wait for something else.
    const sealed = await Promise.all(
      changes.map(async ({ kind, id, value, seen }) => {
        const name = await this.nameOf(kind, id);
        return { kind, name, seen, row: value === null ? null : await this.sealRow(kind, name, value) };
      })
    );
    const transaction = this.db.transaction(first ? [SECRET, ...vaultKinds] : vaultKinds, "readwrite", { durability: "strict" });
    const done = finished(transaction);
    let changed = false;
    try {
      if (first) transaction.objectStore(SECRET).add(first.secret, HALF);
      if (first?.device) transaction.objectStore(SECRET).add(first.device, DEVICE);
      for (const { kind, name, seen, row } of sealed) {
        const store = transaction.objectStore(kind);
        const put = () => (row ? store.put(row, name) : store.delete(name));
        if (seen === undefined) {
          put();
          continue;
        }
        // Read again in this transaction: no other tab can write between this look and the end of it.
        const now = store.get(name) as IDBRequest<Row | undefined>;
        now.onsuccess = () => {
          if (isStill(now.result, seen)) {
            put();
            return;
          }
          changed = true;
          transaction.abort();
        };
      }
    } catch (error) {
      // What was asked for before the fault would be written otherwise.
      transaction.abort();
      await done.catch(() => undefined);
      throw error;
    }
    await done.catch((error) => {
      throw changed ? new RowChanged() : error;
    });
  }

  private async check() {
    const ok = await this.read<string>(CHECK.kind, CHECK.id).catch(() => undefined);
    if (ok !== CHECK.value) throw new PrivateProblem("WRONG_SHARE");
  }

  private async nameOf(kind: VaultKind, id: string) {
    return toBase64(await hmac(this.nameKey, utf8(JSON.stringify([kind, id]))));
  }

  /** Bound to its place, so that a row that was moved doesn't open. */
  private async sealRow(kind: VaultKind, name: string, value: unknown): Promise<Row> {
    const iv = randomBytes(12);
    return { iv, sealed: await sealBytes(this.sealKey, iv, utf8(JSON.stringify([kind, name])), utf8(JSON.stringify(value))) };
  }

  private async openRow<T>(kind: VaultKind, name: string, { iv, sealed }: Row): Promise<T> {
    const plain = await openBytes(this.sealKey, iv, utf8(JSON.stringify([kind, name])), sealed).catch(() => {
      throw new PrivateProblem("DAMAGED");
    });
    return JSON.parse(new TextDecoder().decode(plain)) as T;
  }
}

async function newSecret(): Promise<CryptoKey> {
  const bytes = randomBytes(32);
  const secret = await secretFrom(bytes);
  bytes.fill(0);
  return secret;
}
