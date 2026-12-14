/**
 * WHAT: the pure parser for the HR key ring, `HR_DATA_KEYS` (spec 2026-12-14-hrms-design.md,
 * section 6 C9; plan 1b decisions D2 and D3), and the boot cross-check env.ts runs on it.
 *
 * FORMAT: `HR_DATA_KEYS="v1:<64 hex>[,v2:<64 hex>...]"`. Entries are comma-separated and trimmed;
 * each is `v<N>:<32 bytes as hex>`, N in 1..9999 with no leading zero. The active (encrypting)
 * version is the highest one, unless `HR_DATA_KEY_ACTIVE=<n>` pins another (D3: during a rolling
 * deploy, ship v2 pinned to 1 to every replica first, then unpin).
 *
 * REFUSED (each one a boot failure, D2): an empty entry, a malformed entry, a version listed twice,
 * the same key bytes under two versions, a pin that is not in the ring, and (hrKeyRingProblem) a
 * ring key equal to ENCRYPTION_KEY. That last one keeps the two apart on purpose: ENCRYPTION_KEY
 * also seeds the kiosk HMAC and encrypts admin-entered credentials, so a leak of either must not
 * open the other.
 *
 * NO IMPORT FROM env.ts: env.ts calls this during its own validation, and production-secrets.ts
 * (which a test imports without booting env) reads the ring through it too.
 *
 * Error messages name entry positions and versions only, never key material.
 *
 * THE RING HIDES ITS KEYS: HrKeyRing keeps them in a private field, prints and serialises as
 * "HrKeyRing{active:v2, versions:[1,2]}" (util.inspect, console.log, String, JSON.stringify), is
 * frozen, and hands out COPIES (keyFor), so a log line cannot leak a key and a caller cannot
 * change the ring hr-crypto.ts caches for the whole process.
 */
import { timingSafeEqual } from "node:crypto";
import { inspect } from "node:util";

export class HrKeyRing {
  /** Version -> the raw 32-byte ring key. Never used directly: hr-crypto.ts derives sub-keys (D4). */
  readonly #keys: ReadonlyMap<number, Buffer>;
  readonly #active: number;

  /** Copies `keys`; built by parseHrKeyRing, which has already validated them. */
  constructor(keys: ReadonlyMap<number, Buffer>, active: number) {
    if (!keys.has(active)) throw new Error(`HR key ring has no v${active} to make active.`);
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
    return `HrKeyRing{active:v${this.active}, versions:[${this.versions().join(",")}]}`;
  }

  toJSON(): string {
    return this.toString();
  }

  [inspect.custom](): string {
    return this.toString();
  }
}

const ENTRY = /^v([1-9]\d{0,3}):([0-9a-fA-F]{64})$/;
const VERSION = /^[1-9]\d{0,3}$/;

function parseActive(activeRaw: string | number | undefined): number | undefined {
  if (activeRaw === undefined) return undefined;
  const text = typeof activeRaw === "number" ? String(activeRaw) : activeRaw.trim();
  if (text === "") return undefined;
  if (!VERSION.test(text)) {
    throw new Error("HR_DATA_KEY_ACTIVE must be a key version number from HR_DATA_KEYS, such as 2.");
  }
  return Number(text);
}

function assertKeyNotReused(keys: ReadonlyMap<number, Buffer>, key: Buffer, version: number): void {
  for (const [otherVersion, otherKey] of keys) {
    if (timingSafeEqual(key, otherKey)) {
      throw new Error(`HR_DATA_KEYS uses the same key for v${otherVersion} and v${version}; each version needs its own key.`);
    }
  }
}

/**
 * The ring, or null when `raw` is undefined or blank (HR encryption simply not configured).
 * Throws `Error(message)` when malformed; the message never contains key material.
 */
export function parseHrKeyRing(raw: string | undefined, activeRaw?: string | number): HrKeyRing | null {
  if (raw === undefined || raw.trim() === "") return null;

  const keys = new Map<number, Buffer>();
  const entries = raw.split(",");
  for (const [index, rawEntry] of entries.entries()) {
    const position = index + 1;
    const entry = rawEntry.trim();
    if (entry === "") {
      throw new Error(`HR_DATA_KEYS entry ${position} is empty (a stray comma).`);
    }
    const match = ENTRY.exec(entry);
    if (!match) {
      throw new Error(
        `HR_DATA_KEYS entry ${position} is not of the form v<N>:<64 hex characters> (N from 1, no leading zero). Generate a key with: openssl rand -hex 32`
      );
    }
    const version = Number(match[1]);
    if (keys.has(version)) {
      throw new Error(`HR_DATA_KEYS lists v${version} twice; each version must appear once.`);
    }
    const key = Buffer.from(match[2], "hex");
    assertKeyNotReused(keys, key, version);
    keys.set(version, key);
  }

  const pinned = parseActive(activeRaw);
  if (pinned !== undefined && !keys.has(pinned)) {
    throw new Error(`HR_DATA_KEY_ACTIVE=${pinned} names a version that is not in HR_DATA_KEYS.`);
  }
  const active = pinned ?? Math.max(...keys.keys());
  const ring = new HrKeyRing(keys, active);
  for (const key of keys.values()) key.fill(0); // the ring holds its own copies
  return ring;
}

/**
 * null when the ring is fine (or absent); otherwise one plain sentence for the boot error. Runs
 * parseHrKeyRing and also refuses a ring key equal to ENCRYPTION_KEY (C9).
 */
export function hrKeyRingProblem(raw: string | undefined, activeRaw: string | number | undefined, encryptionKeyHex: string): string | null {
  let ring: HrKeyRing | null;
  try {
    ring = parseHrKeyRing(raw, activeRaw);
  } catch (error) {
    return (error as Error).message;
  }
  if (!ring) return null;

  // ENCRYPTION_KEY's own format is env.ts's job; a malformed one has nothing to compare against.
  if (!/^[0-9a-f]{64}$/i.test(encryptionKeyHex)) return null;
  const encryptionKey = Buffer.from(encryptionKeyHex, "hex");
  for (const version of ring.versions()) {
    const key = ring.keyFor(version);
    const same = key !== undefined && timingSafeEqual(key, encryptionKey);
    key?.fill(0);
    if (same) {
      return `HR_DATA_KEYS v${version} is the same key as ENCRYPTION_KEY; the HR key ring must use its own keys (generate one with: openssl rand -hex 32).`;
    }
  }
  return null;
}
