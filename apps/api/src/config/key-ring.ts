/**
 * A ring of numbered 32-byte keys from one environment variable: `v1:<64 hex>[,v2:<64 hex>...]`. Used by the HR ring
 * (hr-key-ring.ts, where the format and the refusals are explained) and the Buddy Chat ring (buddy-key-ring.ts).
 *
 * THE RING HIDES ITS KEYS: private fields, prints and serialises as "HrKeyRing{active:v2, versions:[1,2]}", is frozen, and hands
 * out copies. Error messages name positions and versions, never key material. No import from env.ts, which calls this while it
 * validates.
 */
import { timingSafeEqual } from "node:crypto";
import { inspect } from "node:util";

export class KeyRing {
  readonly #label: string;
  /** Version -> the raw key. Never used directly: the ciphers derive sub-keys. */
  readonly #keys: ReadonlyMap<number, Buffer>;
  readonly #active: number;

  /** Copies `keys`; the parser has already validated them. */
  constructor(label: string, keys: ReadonlyMap<number, Buffer>, active: number) {
    if (!keys.has(active)) throw new Error(`${label} has no v${active} to make active.`);
    this.#label = label;
    this.#keys = new Map([...keys].map(([version, key]) => [version, Buffer.from(key)]));
    this.#active = active;
    Object.freeze(this);
  }

  /** The version new ciphertexts are written under. */
  get active(): number {
    return this.#active;
  }

  /** A COPY of the raw key for `version` (the caller may zero it), or undefined when not in the ring. */
  keyFor(version: number): Buffer | undefined {
    const key = this.#keys.get(version);
    return key ? Buffer.from(key) : undefined;
  }

  /** The ring's versions, ascending (a fresh array). */
  versions(): number[] {
    return [...this.#keys.keys()].sort((a, b) => a - b);
  }

  toString(): string {
    return `${this.#label}{active:v${this.active}, versions:[${this.versions().join(",")}]}`;
  }

  toJSON(): string {
    return this.toString();
  }

  [inspect.custom](): string {
    return this.toString();
  }
}

/** The names of the two variables, for the messages. */
export interface RingVariables {
  keys: string;
  active: string;
}

const ENTRY = /^v([1-9]\d{0,3}):([0-9a-fA-F]{64})$/;
const VERSION = /^[1-9]\d{0,3}$/;
const HEX_KEY = /^[0-9a-f]{64}$/i;

function parseActive(names: RingVariables, activeRaw: string | number | undefined): number | undefined {
  if (activeRaw === undefined) return undefined;
  const text = typeof activeRaw === "number" ? String(activeRaw) : activeRaw.trim();
  if (text === "") return undefined;
  if (!VERSION.test(text)) throw new Error(`${names.active} must be a key version number from ${names.keys}, such as 2.`);
  return Number(text);
}

function assertKeyNotReused(names: RingVariables, keys: ReadonlyMap<number, Buffer>, key: Buffer, version: number): void {
  for (const [otherVersion, otherKey] of keys) {
    if (timingSafeEqual(key, otherKey)) throw new Error(`${names.keys} uses the same key for v${otherVersion} and v${version}; each version needs its own key.`);
  }
}

/** The ring, or null when `raw` is undefined or blank. Throws `Error(message)` when malformed. */
export function parseKeyRing<R extends KeyRing>(names: RingVariables, make: (keys: ReadonlyMap<number, Buffer>, active: number) => R, raw: string | undefined, activeRaw?: string | number): R | null {
  if (raw === undefined || raw.trim() === "") return null;

  const keys = new Map<number, Buffer>();
  for (const [index, rawEntry] of raw.split(",").entries()) {
    const position = index + 1;
    const entry = rawEntry.trim();
    if (entry === "") throw new Error(`${names.keys} entry ${position} is empty (a stray comma).`);
    const match = ENTRY.exec(entry);
    if (!match) {
      throw new Error(`${names.keys} entry ${position} is not of the form v<N>:<64 hex characters> (N from 1, no leading zero). Generate a key with: openssl rand -hex 32`);
    }
    const version = Number(match[1]);
    if (keys.has(version)) throw new Error(`${names.keys} lists v${version} twice; each version must appear once.`);
    const key = Buffer.from(match[2], "hex");
    assertKeyNotReused(names, keys, key, version);
    keys.set(version, key);
  }

  const pinned = parseActive(names, activeRaw);
  if (pinned !== undefined && !keys.has(pinned)) throw new Error(`${names.active}=${pinned} names a version that is not in ${names.keys}.`);
  const ring = make(keys, pinned ?? Math.max(...keys.keys()));
  for (const key of keys.values()) key.fill(0); // the ring holds its own copies
  return ring;
}

/** The first version of `ring` that is the same key as `hex`, or null. A malformed `hex` has nothing to compare against. */
export function versionWithKey(ring: KeyRing, hex: string): number | null {
  if (!HEX_KEY.test(hex)) return null;
  const other = Buffer.from(hex, "hex");
  const found = ring.versions().find((version) => {
    const key = ring.keyFor(version)!;
    const same = timingSafeEqual(key, other);
    key.fill(0);
    return same;
  });
  other.fill(0);
  return found ?? null;
}
