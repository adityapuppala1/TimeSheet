/**
 * WEB_PUSH_PRIVATE_KEY and WEB_PUSH_CONTACT, checked at boot (env.ts). No imports from services, and no message contains a key.
 *
 * The key is a P-256 private key: 64 hex characters (`openssl rand -hex 32`), or the 43 characters of base64url other tools print.
 */
import { createECDH } from "node:crypto";

const HEX = /^[0-9a-f]{64}$/i;
const BASE64URL = /^[\w-]{43}$/;
const MALFORMED = "WEB_PUSH_PRIVATE_KEY must be 64 hex characters. Make one with: openssl rand -hex 32";

/** null: not set. Throws an Error without key material when it can't be used. */
export function parsePushKey(raw: string | undefined): Buffer | null {
  const value = raw?.trim();
  if (!value) return null;
  if (!HEX.test(value) && !BASE64URL.test(value)) throw new Error(MALFORMED);
  const secret = Buffer.from(value, HEX.test(value) ? "hex" : "base64url");
  if (secret.length !== 32) throw new Error(MALFORMED);
  try {
    // Zero and numbers beyond the curve's order are refused here.
    createECDH("prime256v1").setPrivateKey(secret);
  } catch {
    throw new Error(MALFORMED);
  }
  return secret;
}

/** What is wrong with the key, for the boot error. null: nothing, or not set. `others`: name and value of the server's other keys. */
export function pushKeyBootProblem(raw: string | undefined, others: readonly (readonly [string, string | undefined])[]): string | null {
  let secret: Buffer | null;
  try {
    secret = parsePushKey(raw);
  } catch (error) {
    return (error as Error).message;
  }
  if (!secret) return null;
  const hex = secret.toString("hex");
  const same = others.find(([, value]) => value?.toLowerCase().includes(hex));
  return same ? `WEB_PUSH_PRIVATE_KEY is the same key as in ${same[0]}. Each needs its own.` : null;
}

const CONTACT = /^(?:mailto:[^\s@<>]+@[^\s@<>.]+(?:\.[^\s@<>.]+)+|https:\/\/[^\s<>]+)$/;
/** Whom a push service writes to when something is wrong with this server's pushes. The app's own https address when nothing is set. */
export function pushContactOf(contact: string | undefined, appBaseUrl: string): string | null {
  const value = contact?.trim();
  if (value) return CONTACT.test(value) ? value : null;
  return CONTACT.test(appBaseUrl) ? appBaseUrl : null;
}
export const pushContactProblem = (contact: string | undefined): string | null =>
  contact?.trim() && !CONTACT.test(contact.trim()) ? "WEB_PUSH_CONTACT must be mailto:somebody@example.com or an https:// address." : null;
