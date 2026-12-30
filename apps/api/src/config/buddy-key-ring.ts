/**
 * The Buddy Chat master keys, `BUDDY_DATA_KEYS` (architecture 2026-12-26, section 7): the same format as the HR ring. A master key
 * only wraps each workspace's own key (utils/buddy-crypto.ts), so replacing it rewrites one small row per workspace.
 *
 * Refused at boot: a malformed ring, and a key that is also ENCRYPTION_KEY or an HR key. One leaked key must not open the others.
 * Unset is allowed: the server starts, and Buddy Chat can't be switched on.
 */
import { parseHrKeyRing } from "./hr-key-ring.js";
import { KeyRing, parseKeyRing, versionWithKey } from "./key-ring.js";

export class BuddyKeyRing extends KeyRing {
  constructor(keys: ReadonlyMap<number, Buffer>, active: number) {
    super("BuddyKeyRing", keys, active);
  }
}

const VARIABLES = { keys: "BUDDY_DATA_KEYS", active: "BUDDY_DATA_KEY_ACTIVE" };

/** The ring, or null when `raw` is undefined or blank. Throws `Error(message)`, without key material, when malformed. */
export function parseBuddyKeyRing(raw: string | undefined, activeRaw?: string | number): BuddyKeyRing | null {
  return parseKeyRing(VARIABLES, (keys, active) => new BuddyKeyRing(keys, active), raw, activeRaw);
}

/** Every other key this server has, by the name an operator knows it by. A malformed HR ring is reported by its own check. */
function otherKeys(others: { encryptionKey: string; hrKeys?: string }): [string, string][] {
  const list: [string, string][] = [["ENCRYPTION_KEY", others.encryptionKey]];
  try {
    const hr = parseHrKeyRing(others.hrKeys);
    for (const version of hr?.versions() ?? []) list.push([`HR_DATA_KEYS v${version}`, hr!.keyFor(version)!.toString("hex")]);
  } catch {
    // hrKeyRingProblem says what is wrong with it.
  }
  return list;
}

/** null when the ring is fine or absent; otherwise one plain sentence for the boot error. */
export function buddyKeyRingProblem(raw: string | undefined, activeRaw: string | number | undefined, others: { encryptionKey: string; hrKeys?: string }): string | null {
  let ring: BuddyKeyRing | null;
  try {
    ring = parseBuddyKeyRing(raw, activeRaw);
  } catch (error) {
    return (error as Error).message;
  }
  if (!ring) return null;
  for (const [name, hex] of otherKeys(others)) {
    const same = versionWithKey(ring, hex);
    if (same) return `BUDDY_DATA_KEYS v${same} is the same key as ${name}; Buddy Chat must use its own keys (generate one with: openssl rand -hex 32).`;
  }
  return null;
}
