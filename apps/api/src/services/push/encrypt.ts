/**
 * Encrypts one push for one browser: RFC 8291 (keys) and RFC 8188 (aes128gcm). Only the browser that made the subscription can open it; the push
 * service passes it on unread. The RFC's own example is a test.
 */
import { createCipheriv, createECDH, hkdfSync, randomBytes } from "node:crypto";

export interface PushTarget {
  /** The browser's public point, 65 bytes. */
  p256dh: Buffer;
  /** Its shared secret, 16 bytes. */
  auth: Buffer;
}
/** Every push is as long as this before it is encrypted, so that its length says nothing. */
export const PLAIN_BYTES = 1024;
const RECORD_SIZE = 4096;

/** null: not what a browser gives. */
export function parseTarget(keys: { p256dh: string; auth: string }): PushTarget | null {
  const p256dh = Buffer.from(keys.p256dh, "base64url");
  const auth = Buffer.from(keys.auth, "base64url");
  if (p256dh.length !== 65 || p256dh[0] !== 4 || auth.length !== 16) return null;
  try {
    // A point that is not on the curve is refused here, not when the first push is sent.
    const ecdh = createECDH("prime256v1");
    ecdh.generateKeys();
    ecdh.computeSecret(p256dh);
  } catch {
    return null;
  }
  return { p256dh, auth };
}

const hkdf = (secret: Buffer, salt: Buffer, info: Buffer, bytes: number): Buffer => Buffer.from(hkdfSync("sha256", secret, salt, info, bytes));

/** `made`: for the RFC's example only. A real push takes a new key and salt each time. */
export function encryptPush(plain: Buffer, target: PushTarget, made: { privateKey?: Buffer; salt?: Buffer; padTo?: number } = {}): Buffer {
  const ecdh = createECDH("prime256v1");
  if (made.privateKey) ecdh.setPrivateKey(made.privateKey);
  else ecdh.generateKeys();
  const point = ecdh.getPublicKey();
  const salt = made.salt ?? randomBytes(16);
  const keyInfo = Buffer.concat([Buffer.from("WebPush: info\0"), target.p256dh, point]);
  const secret = hkdf(ecdh.computeSecret(target.p256dh), target.auth, keyInfo, 32);
  const key = hkdf(secret, salt, Buffer.from("Content-Encoding: aes128gcm\0"), 16);
  const nonce = hkdf(secret, salt, Buffer.from("Content-Encoding: nonce\0"), 12);

  const padTo = made.padTo ?? PLAIN_BYTES;
  if (plain.length > padTo) throw new Error("The push is too long.");
  // One record, the last one: the text, 0x02, then zeros.
  const record = Buffer.concat([plain, Buffer.from([2]), Buffer.alloc(padTo - plain.length)]);
  const cipher = createCipheriv("aes-128-gcm", key, nonce);
  const sealed = Buffer.concat([cipher.update(record), cipher.final(), cipher.getAuthTag()]);
  const header = Buffer.alloc(21);
  salt.copy(header, 0);
  header.writeUInt32BE(RECORD_SIZE, 16);
  header[20] = point.length;
  return Buffer.concat([header, point, sealed]);
}
