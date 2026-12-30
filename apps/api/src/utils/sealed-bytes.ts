/**
 * AES-256-GCM with a random 12-byte IV and a 16-byte tag, and the text form `v<N>:<iv>:<tag>:<ciphertext>` (base64url). Shared by
 * the HR cipher (hr-crypto.ts) and the Buddy Chat cipher (buddy-crypto.ts), which bring their own keys, contexts and refusals.
 */
import { createCipheriv, createDecipheriv, createSecretKey, hkdfSync, randomBytes } from "node:crypto";

const ALGORITHM = "aes-256-gcm";
export const IV_BYTES = 12;
export const TAG_BYTES = 16;

export interface SealedBytes {
  iv: Buffer;
  tag: Buffer;
  ciphertext: Buffer;
}
export interface SealedText extends SealedBytes {
  version: number;
}

/* Node takes a key as bytes too, and then finds out what it was given in a way that costs six times as much as opening a message does.
   So the bytes are named a key first (createSecretKey), here and wherever a key is used for every message or request. */

/** A sub-key for one purpose. */
export const deriveKey = (key: Buffer, info: string): Buffer => Buffer.from(hkdfSync("sha256", createSecretKey(key), Buffer.alloc(0), info, 32));

export function sealBytes(key: Buffer, plaintext: Buffer, aad: Buffer): SealedBytes {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv(ALGORITHM, createSecretKey(key), iv, { authTagLength: TAG_BYTES });
  cipher.setAAD(aad);
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return { iv, tag: cipher.getAuthTag(), ciphertext };
}

/** null when the tag does not match: another context, another key or a changed byte. Which one is not said. */
export function openBytes(key: Buffer, sealed: SealedBytes, aad: Buffer): Buffer | null {
  const decipher = createDecipheriv(ALGORITHM, createSecretKey(key), sealed.iv, { authTagLength: TAG_BYTES });
  decipher.setAAD(aad);
  decipher.setAuthTag(sealed.tag);
  const body = decipher.update(sealed.ciphertext);
  try {
    decipher.final();
  } catch {
    body.fill(0); // unauthenticated bytes are never handed on
    return null;
  }
  return body;
}

const PAYLOAD = /^v([1-9]\d{0,3}):([\w-]+):([\w-]+):([\w-]*)$/;

export const formatSealed = (version: number, { iv, tag, ciphertext }: SealedBytes): string =>
  `v${version}:${iv.toString("base64url")}:${tag.toString("base64url")}:${ciphertext.toString("base64url")}`;

/** null when it is not of this form. */
export function parseSealed(payload: string): SealedText | null {
  if (typeof payload !== "string") return null;
  const match = PAYLOAD.exec(payload);
  if (!match) return null;
  const [, version, ivText, tagText, ciphertextText] = match;
  const iv = Buffer.from(ivText, "base64url");
  const tag = Buffer.from(tagText, "base64url");
  const ciphertext = Buffer.from(ciphertextText, "base64url");
  if (iv.length !== IV_BYTES || tag.length !== TAG_BYTES) return null;
  // Node's base64url decoder ignores stray trailing bits, so two different strings can decode to
  // the same bytes. Only the canonical spelling is accepted: one stored value, one string.
  const canonical = iv.toString("base64url") === ivText && tag.toString("base64url") === tagText && ciphertext.toString("base64url") === ciphertextText;
  return canonical ? { version: Number(version), iv, tag, ciphertext } : null;
}
