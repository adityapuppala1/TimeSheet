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
 * THE RING HIDES ITS KEYS (config/key-ring.ts, shared with Buddy Chat): it prints and serialises as
 * "HrKeyRing{active:v2, versions:[1,2]}" (util.inspect, console.log, String, JSON.stringify), is
 * frozen, and hands out COPIES (keyFor), so a log line cannot leak a key and a caller cannot
 * change the ring hr-crypto.ts caches for the whole process.
 */
import { KeyRing, parseKeyRing, versionWithKey } from "./key-ring.js";

/** Never used directly: hr-crypto.ts derives sub-keys (D4). */
export class HrKeyRing extends KeyRing {
  constructor(keys: ReadonlyMap<number, Buffer>, active: number) {
    super("HrKeyRing", keys, active);
  }
}

const VARIABLES = { keys: "HR_DATA_KEYS", active: "HR_DATA_KEY_ACTIVE" };

/**
 * The ring, or null when `raw` is undefined or blank (HR encryption simply not configured).
 * Throws `Error(message)` when malformed; the message never contains key material.
 */
export function parseHrKeyRing(raw: string | undefined, activeRaw?: string | number): HrKeyRing | null {
  return parseKeyRing(VARIABLES, (keys, active) => new HrKeyRing(keys, active), raw, activeRaw);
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
  const same = ring && versionWithKey(ring, encryptionKeyHex);
  if (!same) return null;
  return `HR_DATA_KEYS v${same} is the same key as ENCRYPTION_KEY; the HR key ring must use its own keys (generate one with: openssl rand -hex 32).`;
}
