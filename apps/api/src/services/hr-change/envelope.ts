/**
 * WHAT: the sealed payload of an HR change request (spec S2, S3; plan 1b decision D5).
 *
 * FORMAT: the stored `payloadEnc` is the hr-crypto field cipher (AES-256-GCM, AAD
 * {orgId, "HrChangeRequest", <request id>, "payload"}) over the canonical JSON of the envelope
 *   { "v": 1, "salt": <32 random bytes, base64url>, "payload": <the parsed payload> }.
 * `payloadHash` is sha256(salt + "|" + canonicalJson(payload)) as 64 lowercase hex, where `salt`
 * is the base64url text exactly as stored in the envelope.
 *
 * WHY SALTED, AND WHY THE SALT IS ONLY INSIDE THE CIPHERTEXT (D5): the hash is shown to checkers and
 * sent back on approve, so the approver provably decided the payload they saw. Unsalted, it would
 * leak the value: a bank account number is a small space to brute-force. The salt never appears in
 * any column, so the hash cannot be attacked without the key; and since a re-key re-encrypts the
 * same envelope bytes, the hash never changes on rotation.
 *
 * The AAD is built by the caller from requireTenantContext() (never from input).
 */
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { AppError } from "../../middleware/error.js";
import { canonicalJson, decryptHrField, encryptHrField, type HrAad, type HrKeyRing } from "../../utils/hr-crypto.js";

const ENVELOPE_VERSION = 1;
const SALT_BYTES = 32;
const HASH = /^[0-9a-f]{64}$/;

function hashOf(salt: string, payload: unknown): string {
  return createHash("sha256").update(`${salt}|${canonicalJson(payload)}`, "utf8").digest("hex");
}

function damaged(): AppError {
  return new AppError(500, "This HR request's stored change is damaged.", { code: "HR_PAYLOAD_INTEGRITY" });
}

export function sealPayload(payload: unknown, aad: HrAad, ring?: HrKeyRing): { payloadEnc: string; payloadHash: string } {
  const salt = randomBytes(SALT_BYTES).toString("base64url");
  // canonicalJson throws on anything JSON cannot carry exactly, so the hash is always reproducible.
  const payloadHash = hashOf(salt, payload);
  const payloadEnc = encryptHrField(canonicalJson({ v: ENVELOPE_VERSION, salt, payload }), aad, ring);
  return { payloadEnc, payloadHash };
}

/** Decrypts under `aad` and recomputes the hash from the decrypted salt. The caller compares it with
 *  the stored column (HR_PAYLOAD_INTEGRITY on a mismatch). */
export function openPayload(payloadEnc: string, aad: HrAad, ring?: HrKeyRing): { payload: unknown; hash: string } {
  const text = decryptHrField(payloadEnc, aad, ring);
  let envelope: unknown;
  try {
    envelope = JSON.parse(text);
  } catch {
    throw damaged();
  }
  if (envelope === null || typeof envelope !== "object" || Array.isArray(envelope)) throw damaged();
  const { v, salt, payload } = envelope as { v?: unknown; salt?: unknown; payload?: unknown };
  if (v !== ENVELOPE_VERSION || typeof salt !== "string" || !Object.hasOwn(envelope, "payload")) throw damaged();
  const saltBytes = Buffer.from(salt, "base64url");
  if (saltBytes.length !== SALT_BYTES || saltBytes.toString("base64url") !== salt) throw damaged();
  return { payload, hash: hashOf(salt, payload) };
}

/** Constant-time on two 64-hex strings; false for anything else (never throws). */
export function payloadHashMatches(a: string, b: string): boolean {
  if (typeof a !== "string" || typeof b !== "string" || !HASH.test(a) || !HASH.test(b)) return false;
  return timingSafeEqual(Buffer.from(a, "hex"), Buffer.from(b, "hex"));
}
