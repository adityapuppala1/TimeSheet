/**
 * The server's own key for web push (VAPID, RFC 8292), from WEB_PUSH_PRIVATE_KEY. It proves to a push service that a push comes from the server the
 * browser subscribed to. The public half is worked out from it. Neither the key nor a signed header is ever logged.
 *
 * A NEW KEY makes every device's subscription useless. Each device keeps `keyId`, so the browser is told to subscribe again at the next visit.
 */
import { createECDH, createHash, createPrivateKey, sign, type KeyObject } from "node:crypto";
import { env } from "../../config/env.js";
import { parsePushKey, pushContactOf } from "../../config/push-key.js";

const JWT_SECONDS = 12 * 3600;
/** A signed header is used again until this long before it ends. */
const SPARE_SECONDS = 3600;

export interface PushKeys {
  /** The uncompressed point, base64url: what the browser wants. */
  publicKey: string;
  keyId: string;
  contact: string;
  signer: KeyObject;
}

export function pushKeysFrom(raw: string | undefined, contact: string | null): PushKeys | null {
  const secret = parsePushKey(raw);
  if (!secret || !contact) return null;
  const ecdh = createECDH("prime256v1");
  ecdh.setPrivateKey(secret);
  const point = ecdh.getPublicKey();
  const publicKey = point.toString("base64url");
  const jwk = { kty: "EC", crv: "P-256", d: secret.toString("base64url"), x: point.subarray(1, 33).toString("base64url"), y: point.subarray(33, 65).toString("base64url") };
  return { publicKey, keyId: createHash("sha256").update(point).digest("hex").slice(0, 16), contact, signer: createPrivateKey({ key: jwk, format: "jwk" }) };
}

let known: PushKeys | null | undefined;
/** null: this server sends no push. */
export function pushKeys(): PushKeys | null {
  known ??= pushKeysFrom(env.WEB_PUSH_PRIVATE_KEY, pushContactOf(env.WEB_PUSH_CONTACT, env.APP_BASE_URL));
  return known;
}

/** Said to super admins when there is no key. null: ready. */
export function pushKeyProblem(): string | null {
  if (pushKeys()) return null;
  if (!env.WEB_PUSH_PRIVATE_KEY) return "The server has no key for push notifications. Whoever runs the server sets WEB_PUSH_PRIVATE_KEY and starts it again.";
  return "The server has no contact address for the push services. Whoever runs the server sets WEB_PUSH_CONTACT, such as mailto:it@example.com, and starts it again.";
}

const part = (value: unknown): string => Buffer.from(JSON.stringify(value)).toString("base64url");

/** The Authorization header for one push service. */
export function vapidHeader(keys: PushKeys, audience: string, nowSeconds: number): string {
  const unsigned = `${part({ typ: "JWT", alg: "ES256" })}.${part({ aud: audience, exp: nowSeconds + JWT_SECONDS, sub: keys.contact })}`;
  const signature = sign("sha256", Buffer.from(unsigned), { key: keys.signer, dsaEncoding: "ieee-p1363" }).toString("base64url");
  return `vapid t=${unsigned}.${signature}, k=${keys.publicKey}`;
}

const headers = new Map<string, { value: string; until: number }>();
/** At most one for each of the few services on the list (endpoint.ts). */
export function vapidHeaderFor(keys: PushKeys, audience: string, now = Date.now()): string {
  const id = `${keys.keyId} ${audience}`;
  const before = headers.get(id);
  if (before && before.until > now) return before.value;
  const value = vapidHeader(keys, audience, Math.floor(now / 1000));
  headers.set(id, { value, until: now + (JWT_SECONDS - SPARE_SECONDS) * 1000 });
  return value;
}

/** For tests. */
export function forgetPushKeys(): void {
  known = undefined;
  headers.clear();
}
