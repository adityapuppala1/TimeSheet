/**
 * What a device says about keys, checked as far as a server can: whose they are, that nobody else signed them, and that each signature is right.
 *
 * WHY HERE TOO, although every browser checks again. Keys that don't fit would be stored, and handed to everybody who writes to this person: their browsers
 * refuse them, and nobody could write any more. And somebody with a stolen session could put a device of their own under the person's identity without having the
 * keys for it. With this they can't. It is no promise to anybody: whoever runs the server can leave it out.
 *
 * THE SIGNED TEXT is the JSON of the thing without `signatures`, its names in order and without spaces, as the library makes it. The signature is plain
 * Ed25519, which Node has itself. tests/unit/buddy-private-signed.test.ts holds real keys of the library against it.
 *
 * A REQUEST CARRIES ONLY THE NEW SIGNATURE. It is added to what is stored, and never put in place of it (`withSignature`). What is stored is not read with the schemas
 * of the requests: those allow four signatures, and an identity collects one from each device that joins.
 */
import { createPublicKey, verify } from "node:crypto";
import type { BuddyPrivateDeviceKeys, BuddyPrivateIdentity } from "@timesheet/shared";

type Signatures = Record<string, Record<string, string>>;
interface Signed {
  signatures: Signatures;
}

/** JSON with the names in order: the same thing is always the same text. */
export function orderedJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(orderedJson).join(",")}]`;
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  const names = Object.keys(value).sort((a, b) => (a < b ? -1 : 1));
  const entries = names.map((name) => JSON.stringify(name) + ":" + orderedJson((value as Record<string, unknown>)[name]));
  return `{${entries.join(",")}}`;
}
/** Everything but the signatures. Two things with the same text here are the same keys. */
export function signedText(thing: Signed): string {
  return orderedJson(Object.fromEntries(Object.entries(thing).filter(([name]) => name !== "signatures")));
}

/** `key`: 32 bytes, base64 without "=". */
function signatureFits(text: string, signature: string | undefined, key: string): boolean {
  if (signature === undefined) return false;
  try {
    const publicKey = createPublicKey({ key: { kty: "OKP", crv: "Ed25519", x: Buffer.from(key, "base64").toString("base64url") }, format: "jwk" });
    return verify(null, Buffer.from(text, "utf8"), publicKey, Buffer.from(signature, "base64"));
  } catch {
    return false;
  }
}

/** Is this signed by `user` with each of these keys, and by nobody and nothing else? `keys`: the name of a key behind "ed25519:", and the key. */
export function signedByExactly(thing: Signed, user: string, keys: Record<string, string>): boolean {
  if (Object.keys(thing.signatures).join() !== user) return false;
  const given = thing.signatures[user];
  const text = signedText(thing);
  return Object.keys(given).length === Object.keys(keys).length && Object.entries(keys).every(([name, key]) => signatureFits(text, given[`ed25519:${name}`], key));
}

/** The thing as it is stored, and one signature more. */
export const withSignature = <T extends Signed>(stored: T, user: string, name: string, signature: string): T => ({
  ...stored,
  signatures: { ...stored.signatures, [user]: { ...stored.signatures[user], [`ed25519:${name}`]: signature } }
});
/** Without those of these devices: they are gone, and an identity must not collect signatures for ever. */
export const withoutSignatures = <T extends Signed>(stored: T, user: string, names: readonly string[]): T => ({
  ...stored,
  signatures: { ...stored.signatures, [user]: Object.fromEntries(Object.entries(stored.signatures[user] ?? {}).filter(([name]) => !names.some((gone) => name === `ed25519:${gone}`))) }
});

/** The one key of a part of an identity. */
export const keyOf = (part: { keys: Record<string, string> }): string => Object.values(part.keys)[0];
export const signingKeyOf = (device: BuddyPrivateDeviceKeys): string => device.keys[`ed25519:${device.device_id}`];

/** The device's keys as they are kept: with its own signature alone. The library may add the one of the identity it is just making. It comes again with the
 *  identity, where it can be checked. null: they are not the keys of this device of this person, signed by itself. */
export function ownDeviceKeys(given: BuddyPrivateDeviceKeys, user: string, deviceId: string): BuddyPrivateDeviceKeys | null {
  if (given.user_id !== user || given.device_id !== deviceId || Object.keys(given.signatures).join() !== user) return null;
  const kept = { ...given, signatures: { [user]: { [`ed25519:${deviceId}`]: given.signatures[user][`ed25519:${deviceId}`] } } };
  return signedByExactly(kept, user, { [deviceId]: signingKeyOf(given) }) ? kept : null;
}

/** Three different keys of this person, the last two signed by the first, which may be signed by itself and by the device that made it. */
export function identityFits({ master_key: main, self_signing_key: own, user_signing_key: others }: BuddyPrivateIdentity, user: string, device: BuddyPrivateDeviceKeys): boolean {
  const parts = [main, own, others];
  if (parts.some((part) => part.user_id !== user) || new Set([...parts.map(keyOf), signingKeyOf(device)]).size !== 4) return false;
  const key = keyOf(main);
  const may: Record<string, string> = { [key]: key, [device.device_id]: signingKeyOf(device) };
  const signers = Object.keys(main.signatures[user] ?? {}).map((name) => name.slice("ed25519:".length));
  const mainFits = Object.keys(main.signatures).every((name) => name === user) && signers.every((name) => may[name] !== undefined);
  if (!mainFits || (signers.length > 0 && !signedByExactly(main, user, Object.fromEntries(signers.map((name) => [name, may[name]]))))) return false;
  return [own, others].every((part) => signedByExactly(part, user, { [key]: key }));
}
export const sameIdentity = (a: BuddyPrivateIdentity, b: BuddyPrivateIdentity): boolean => (["master_key", "self_signing_key", "user_signing_key"] as const).every((part) => signedText(a[part]) === signedText(b[part]));

/** What our own server stored. */
export const storedIdentity = (text: string): BuddyPrivateIdentity => JSON.parse(text) as BuddyPrivateIdentity;
export const storedDeviceKeys = (text: string): BuddyPrivateDeviceKeys => JSON.parse(text) as BuddyPrivateDeviceKeys;
