/**
 * WHAT: the HR field cipher, data-key wrap, file cipher and blind index (spec 2026-12-14-hrms-design.md,
 * section 6 C8 and C9; plan 1b decisions D2, D3 and D4; plan 3a D2 for the file cipher). Every HR value
 * and HR document file stored encrypted goes through here.
 *
 * FORMAT (C9): AES-256-GCM, 12-byte random IV, 16-byte tag, AAD = `orgId|entity|id|field`.
 * A ciphertext is `v<N>:<iv b64url>:<tag b64url>:<ct b64url>`, where N is the ring version that
 * wrote it. Nothing is decrypted without the AAD it was written with, so a ciphertext copied to
 * another org, row or column fails its tag check instead of decrypting there.
 *
 * KEYS (D3, D4): the ring comes from `HR_DATA_KEYS` (config/hr-key-ring.ts). Raw ring keys are never
 * used directly: the field cipher uses HKDF-SHA256(key, info "timesphere-hr-field-v1"), the data-key
 * wrap its own HKDF-SHA256(key, info "timesphere-hr-wrap-v1") so a wrapped key and a field value can
 * never be read as each other, and the blind index HKDF-SHA256(key, info "timesphere-hr-index-v1:" +
 * purpose + ":" + orgId). New ciphertexts use the active version; older versions stay readable while
 * they are in the ring, and reencryptHrField / rewrapHrDataKey move a value onto the active one
 * (rotation, `npm run hr:rekey`). Neither ever moves a value to an OLDER version than it is on
 * (HR_REKEY_DOWNGRADE): a ring pinned below its newest key must not undo a finished rotation.
 *
 * WHY NOT ENCRYPTION_KEY (C9): that key also seeds the kiosk HMAC and encrypts admin-entered
 * credentials (utils/encryption.ts). HR data gets its own ring, which env.ts refuses to let equal
 * it, so a leak of one does not open the other and the HR keys can rotate on their own schedule.
 *
 * MISSING KEYS FAIL CLOSED AT USE (D2): `HR_DATA_KEYS` is optional so an upgrade boots without a
 * new secret, but anything here that needs the ring throws 503 HR_KEYS_MISSING before touching
 * data. A malformed ring never gets this far: env.ts refuses to boot.
 *
 * Errors are AppErrors with stable codes. No message, detail or log line ever carries plaintext,
 * ciphertext or key bytes.
 */
import { createCipheriv, createDecipheriv, createHmac, hkdfSync, randomBytes } from "node:crypto";

import { env } from "../config/env.js";
import { parseHrKeyRing, type HrKeyRing } from "../config/hr-key-ring.js";
import { AppError } from "../middleware/error.js";

export type { HrKeyRing } from "../config/hr-key-ring.js";

export interface HrAad {
  orgId: string;
  entity: string;
  id: string;
  field: string;
}

export const HR_KEYS_MESSAGE = "HR encryption keys are not configured on this server. Ask whoever runs it to set HR_DATA_KEYS.";

const ALGORITHM = "aes-256-gcm";
const IV_BYTES = 12;
const TAG_BYTES = 16;
const DATA_KEY_BYTES = 32;
const FIELD_INFO = "timesphere-hr-field-v1";
const WRAP_INFO = "timesphere-hr-wrap-v1";
/** Versioned so a future change to the index derivation can live beside this one. */
const INDEX_INFO_PREFIX = "timesphere-hr-index-v1:";
/** v<N>:<iv>:<tag>:<ct>; the ciphertext part may be empty (an empty plaintext). */
const PAYLOAD = /^v([1-9]\d{0,3}):([\w-]+):([\w-]+):([\w-]*)$/;

// ---------------------------------------------------------------------------------------------
// The ring from env
// ---------------------------------------------------------------------------------------------

let cachedRing: HrKeyRing | undefined;

/**
 * The ring from env, or null when HR_DATA_KEYS is unset. Only a found ring is memoised: env does
 * not change at runtime, and an absent one costs a blank-string check per call.
 */
function envRing(): HrKeyRing | null {
  if (cachedRing) return cachedRing;
  const ring = parseHrKeyRing(env.HR_DATA_KEYS, env.HR_DATA_KEY_ACTIVE);
  if (ring) cachedRing = ring;
  return ring;
}

export function hrKeyRingConfigured(): boolean {
  return envRing() !== null;
}

/** The configured ring. Throws 503 HR_KEYS_MISSING when HR_DATA_KEYS is not set (D2). */
export function getHrKeyRing(): HrKeyRing {
  const ring = envRing();
  if (!ring) throw new AppError(503, HR_KEYS_MESSAGE, { code: "HR_KEYS_MISSING" });
  return ring;
}

// ---------------------------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------------------------

/** "orgId|entity|id|field". Throws on an empty part or one containing "|" (it would be ambiguous). */
export function hrAadString(a: HrAad): string {
  const parts: Array<[keyof HrAad, string]> = [
    ["orgId", a.orgId],
    ["entity", a.entity],
    ["id", a.id],
    ["field", a.field]
  ];
  for (const [name, value] of parts) {
    if (typeof value !== "string" || value === "" || value.includes("|")) {
      throw new Error(`HR encryption context part "${name}" must be a non-empty string without "|".`);
    }
  }
  return parts.map(([, value]) => value).join("|");
}

function decryptFailed(): AppError {
  return new AppError(500, "This HR record could not be decrypted.", { code: "HR_DECRYPT_FAILED" });
}

function malformed(): AppError {
  return new AppError(500, "This HR record is stored in a form this server cannot read.", { code: "HR_CIPHER_MALFORMED" });
}

/** HKDF-SHA256 sub-key of ring key `version` for `info` (D4). The raw key copy is zeroed after use. */
function subKey(ring: HrKeyRing, version: number, info: string): Buffer {
  const key = ring.keyFor(version);
  if (!key) {
    throw new AppError(503, `This HR record was encrypted with key v${version}, which this server no longer has.`, {
      code: "HR_KEY_VERSION_UNKNOWN",
      details: { version }
    });
  }
  try {
    return Buffer.from(hkdfSync("sha256", key, Buffer.alloc(0), info, 32));
  } finally {
    key.fill(0);
  }
}

interface ParsedPayload {
  version: number;
  iv: Buffer;
  tag: Buffer;
  ciphertext: Buffer;
}

function parsePayload(payload: string): ParsedPayload | null {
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

function encryptBytes(plaintext: Buffer, aad: HrAad, ring: HrKeyRing, info: string): string {
  const aadBytes = Buffer.from(hrAadString(aad), "utf8");
  const version = ring.active;
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv(ALGORITHM, subKey(ring, version, info), iv, { authTagLength: TAG_BYTES });
  cipher.setAAD(aadBytes);
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v${version}:${iv.toString("base64url")}:${tag.toString("base64url")}:${ciphertext.toString("base64url")}`;
}

function decryptBytes(payload: string, aad: HrAad, ring: HrKeyRing, info: string): Buffer {
  const aadBytes = Buffer.from(hrAadString(aad), "utf8");
  const parsed = parsePayload(payload);
  if (!parsed) throw malformed();
  const decipher = createDecipheriv(ALGORITHM, subKey(ring, parsed.version, info), parsed.iv, { authTagLength: TAG_BYTES });
  decipher.setAAD(aadBytes);
  decipher.setAuthTag(parsed.tag);
  try {
    return Buffer.concat([decipher.update(parsed.ciphertext), decipher.final()]);
  } catch {
    // GCM's tag check: wrong AAD, wrong key under this version, or a tampered byte. One answer for
    // all of them, deliberately, and never the underlying OpenSSL text.
    throw decryptFailed();
  }
}

/**
 * The same bytes under the active version (AAD and sub-key purpose unchanged), or the SAME string
 * when already there. Refuses to move a payload to a version older than its own: with the ring
 * pinned below its newest key (HR_DATA_KEY_ACTIVE), a re-key would otherwise undo a rotation.
 */
function moveToActive(payload: string, aad: HrAad, ring: HrKeyRing, info: string, check?: (bytes: Buffer) => void): string {
  const parsed = parsePayload(payload);
  if (!parsed) throw malformed();
  if (parsed.version === ring.active) return payload;
  if (parsed.version > ring.active) {
    throw new AppError(
      409,
      `This HR record is on key v${parsed.version}, newer than the active v${ring.active}; re-keying would move it to an older key. Unpin HR_DATA_KEY_ACTIVE first.`,
      { code: "HR_REKEY_DOWNGRADE", details: { version: parsed.version, active: ring.active } }
    );
  }
  const bytes = decryptBytes(payload, aad, ring, info);
  try {
    check?.(bytes);
    return encryptBytes(bytes, aad, ring, info);
  } finally {
    bytes.fill(0);
  }
}

// ---------------------------------------------------------------------------------------------
// Field cipher
// ---------------------------------------------------------------------------------------------

export function encryptHrField(plaintext: string, aad: HrAad, ring?: HrKeyRing): string {
  return encryptBytes(Buffer.from(plaintext, "utf8"), aad, ring ?? getHrKeyRing(), FIELD_INFO);
}

export function decryptHrField(payload: string, aad: HrAad, ring?: HrKeyRing): string {
  return decryptBytes(payload, aad, ring ?? getHrKeyRing(), FIELD_INFO).toString("utf8");
}

/** The ring version a payload was written under, or null when it is not an HR ciphertext. */
export function hrCipherVersion(payload: string): number | null {
  return parsePayload(payload)?.version ?? null;
}

/**
 * A field value under the active version, AAD unchanged. Returns the SAME string when the payload
 * is already on the active version; throws 409 HR_REKEY_DOWNGRADE when it is on a NEWER one than
 * the active (pinned) version. Field values only: a wrapped data key moves with rewrapHrDataKey.
 */
export function reencryptHrField(payload: string, aad: HrAad, ring?: HrKeyRing): string {
  return moveToActive(payload, aad, ring ?? getHrKeyRing(), FIELD_INFO);
}

// ---------------------------------------------------------------------------------------------
// Data-key wrap (phase 3 file keys): the same format as the field cipher but under its own sub-key
// (WRAP_INFO), so a wrapped key never decrypts as a field value or the other way round. Rotation
// re-wraps them with rewrapHrDataKey and never touches the files themselves.
// ---------------------------------------------------------------------------------------------

function assertDataKey(dek: Buffer): void {
  if (dek.length !== DATA_KEY_BYTES) throw malformed();
}

export function wrapHrDataKey(dek: Buffer, aad: HrAad, ring?: HrKeyRing): string {
  const keyRing = ring ?? getHrKeyRing();
  if (!Buffer.isBuffer(dek) || dek.length !== DATA_KEY_BYTES) {
    throw new Error(`An HR data key must be ${DATA_KEY_BYTES} bytes.`);
  }
  return encryptBytes(dek, aad, keyRing, WRAP_INFO);
}

export function unwrapHrDataKey(wrapped: string, aad: HrAad, ring?: HrKeyRing): Buffer {
  const dek = decryptBytes(wrapped, aad, ring ?? getHrKeyRing(), WRAP_INFO);
  assertDataKey(dek);
  return dek;
}

/** reencryptHrField for a wrapped data key: same rules (same string when current, no downgrade). */
export function rewrapHrDataKey(wrapped: string, aad: HrAad, ring?: HrKeyRing): string {
  return moveToActive(wrapped, aad, ring ?? getHrKeyRing(), WRAP_INFO, assertDataKey);
}

// ---------------------------------------------------------------------------------------------
// File cipher (phase 3a, plan 3a D2): an HR document's bytes under its own random data key (DEK).
//
// The DEK is used directly as the AES-256-GCM key (it is random, never derived from a ring key),
// with a fresh 12-byte IV per file and AAD `orgId|HrDocument|<documentId>|file`, so a file copied
// to another document id or org fails its tag check. The DEK itself is stored only wrapped
// (wrapHrDataKey, field "dataKey"): rotation re-wraps the DEK and never touches a file.
//
// On disk: MAGIC "TSHRDOC" + version 0x01 (8 bytes) | IV (12) | tag (16) | ciphertext. The GCM AAD
// is `orgId|HrDocument|<documentId>|file` followed by those 8 header bytes, so the version byte is
// authenticated too: a future format can never be read as this one (or this one as it) by swapping
// the header, and decrypt also requires the header to equal this version's exactly. Decryption
// is whole-file and in memory (C8): GCM releases nothing until the tag over every byte has been
// checked, so a tampered or truncated file yields an error, never a prefix of the plaintext.
// ---------------------------------------------------------------------------------------------

/** "TSHRDOC" + 0x01. Built from bytes; the private copy is what the cipher reads and writes. */
const FILE_MAGIC: Buffer = Buffer.from([0x54, 0x53, 0x48, 0x52, 0x44, 0x4f, 0x43, 0x01]);
const FILE_HEADER_BYTES = FILE_MAGIC.length + IV_BYTES + TAG_BYTES;

/** "TSHRDOC" + version 0x01: 8 bytes. A copy: mutating it changes nothing the cipher does. */
export const HR_FILE_MAGIC: Buffer = Buffer.from(FILE_MAGIC);

/** Bytes an encrypted file adds to its plaintext: header 8 + IV 12 + tag 16 = 36. */
export const HR_FILE_OVERHEAD_BYTES: number = FILE_HEADER_BYTES;

/** The GCM AAD of a file: the AAD string, then the 8-byte header (magic + version). */
function fileAadBytes(aad: HrAad): Buffer {
  return Buffer.concat([Buffer.from(hrAadString(aad), "utf8"), FILE_MAGIC]);
}

function assertFileKey(dek: Buffer): void {
  if (!Buffer.isBuffer(dek) || dek.length !== DATA_KEY_BYTES) {
    throw new Error(`An HR data key must be ${DATA_KEY_BYTES} bytes.`);
  }
}

/** A fresh random 32-byte data key. The caller zeroes it (fill(0)) after wrapping and encrypting. */
export function newHrDataKey(): Buffer {
  return randomBytes(DATA_KEY_BYTES);
}

/** MAGIC | iv(12) | tag(16) | AES-256-GCM(plaintext) under `dek`, AAD = hrAadString(aad) + MAGIC. Throws Error on a dek that is not 32 bytes. */
export function encryptHrFile(plaintext: Buffer, dek: Buffer, aad: HrAad): Buffer {
  assertFileKey(dek);
  const aadBytes = fileAadBytes(aad);
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv(ALGORITHM, dek, iv, { authTagLength: TAG_BYTES });
  cipher.setAAD(aadBytes);
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return Buffer.concat([FILE_MAGIC, iv, cipher.getAuthTag(), ciphertext]);
}

/** Inverse. 500 HR_CIPHER_MALFORMED on a wrong magic or a short blob; 500 HR_DECRYPT_FAILED on any tag failure (wrong AAD, key or byte). */
export function decryptHrFile(blob: Buffer, dek: Buffer, aad: HrAad): Buffer {
  assertFileKey(dek);
  const aadBytes = fileAadBytes(aad);
  if (!Buffer.isBuffer(blob) || blob.length < FILE_HEADER_BYTES || !blob.subarray(0, FILE_MAGIC.length).equals(FILE_MAGIC)) {
    throw malformed();
  }
  const ivEnd = FILE_MAGIC.length + IV_BYTES;
  const decipher = createDecipheriv(ALGORITHM, dek, blob.subarray(FILE_MAGIC.length, ivEnd), { authTagLength: TAG_BYTES });
  decipher.setAAD(aadBytes);
  decipher.setAuthTag(blob.subarray(ivEnd, FILE_HEADER_BYTES));
  const body = decipher.update(blob.subarray(FILE_HEADER_BYTES));
  try {
    decipher.final();
  } catch {
    // The tag did not verify: the unauthenticated bytes are wiped and never returned.
    body.fill(0);
    throw decryptFailed();
  }
  return body;
}

// ---------------------------------------------------------------------------------------------
// Blind index: HMAC-SHA256 under a per-purpose, per-org sub-key (D4), so equal values can be found
// (the same bank account on two people) without storing or decrypting them. Callers normalise the
// value first (strip spaces, upper-case, ...); this only hashes what it is given.
// ---------------------------------------------------------------------------------------------

function blindIndexFor(version: number, purpose: string, normalized: string, orgId: string, ring: HrKeyRing): string {
  const key = subKey(ring, version, `${INDEX_INFO_PREFIX}${purpose}:${orgId}`);
  return `v${version}:${createHmac("sha256", key).update(normalized, "utf8").digest("hex")}`;
}

function checkIndexInputs(purpose: string, normalized: string, orgId: string): void {
  // A ":" in the purpose would let ("a:b", org "c") and ("a", org "b:c") share a sub-key.
  if (typeof purpose !== "string" || purpose === "" || purpose.includes(":")) {
    throw new Error('An HR blind index purpose must be a non-empty string without ":".');
  }
  if (typeof orgId !== "string" || orgId === "") throw new Error("An HR blind index needs the orgId.");
  // An empty value would "match" every other empty value.
  if (typeof normalized !== "string" || normalized === "") throw new Error("An HR blind index needs a non-empty value.");
}

/**
 * "v<N>:<64 hex>" under the active version. Callers MUST normalise `normalized` through the ONE
 * normaliser for that purpose (phase 2), at write and at lookup alike, or equal values will not match.
 */
export function hrBlindIndex(purpose: string, normalized: string, orgId: string, ring?: HrKeyRing): string {
  const keyRing = ring ?? getHrKeyRing();
  checkIndexInputs(purpose, normalized, orgId);
  return blindIndexFor(keyRing.active, purpose, normalized, orgId, keyRing);
}

/** One index per ring version, the active one first: what to look a value up by mid-rotation. */
export function hrBlindIndexCandidates(purpose: string, normalized: string, orgId: string, ring?: HrKeyRing): string[] {
  const keyRing = ring ?? getHrKeyRing();
  checkIndexInputs(purpose, normalized, orgId);
  const others = keyRing.versions().filter((version) => version !== keyRing.active).sort((a, b) => b - a);
  return [keyRing.active, ...others].map((version) => blindIndexFor(version, purpose, normalized, orgId, keyRing));
}

// ---------------------------------------------------------------------------------------------
// Canonical JSON (for payloadHash, D5)
// ---------------------------------------------------------------------------------------------

function compareCodeUnits(a: string, b: string): number {
  if (a < b) return -1;
  return a > b ? 1 : 0;
}

function notCanonical(path: string, why: string): Error {
  return new Error(`canonicalJson: ${path} ${why}.`);
}

function isPlainObject(value: object): boolean {
  const proto = Object.getPrototypeOf(value) as unknown;
  return proto === Object.prototype || proto === null;
}

/** A scalar's JSON text; refuses the ones JSON cannot carry exactly. */
function writeScalar(value: unknown, path: string): string {
  if (value === null) return "null";
  switch (typeof value) {
    case "string":
      return JSON.stringify(value);
    case "boolean":
      return value ? "true" : "false";
    case "number":
      if (!Number.isFinite(value)) throw notCanonical(path, "is not a finite number");
      if (Object.is(value, -0)) throw notCanonical(path, "is -0, which JSON cannot tell from 0");
      return JSON.stringify(value);
    default:
      // undefined, bigint, function, symbol: none has one exact JSON spelling.
      throw notCanonical(path, `is ${typeof value}, which JSON cannot carry`);
  }
}

function writeArray(value: unknown[], path: string, stack: Set<object>): string {
  if (Object.getPrototypeOf(value) !== Array.prototype) throw notCanonical(path, "is not a plain array");
  const items: string[] = [];
  for (let index = 0; index < value.length; index += 1) {
    // A hole reads as undefined and is refused with it.
    items.push(writeCanonical(value[index], `${path}[${index}]`, stack));
  }
  return `[${items.join(",")}]`;
}

function writeObject(value: object, path: string, stack: Set<object>): string {
  if (!isPlainObject(value)) throw notCanonical(path, "is not a plain object (Map, Set, Date, Buffer, class instance, ...)");
  if (Object.getOwnPropertySymbols(value).length > 0) throw notCanonical(path, "has a symbol key");
  const source = value as Record<string, unknown>;
  const members: string[] = [];
  for (const key of Object.keys(source).sort(compareCodeUnits)) {
    if (key === "__proto__") throw notCanonical(path, 'has a "__proto__" key');
    const childPath = `${path}.${key}`;
    members.push(`${JSON.stringify(key)}:${writeCanonical(source[key], childPath, stack)}`);
  }
  return `{${members.join(",")}}`;
}

/** Writes the text directly (never builds an intermediate object, so no key can hit a setter). */
function writeCanonical(value: unknown, path: string, stack: Set<object>): string {
  if (value === null || typeof value !== "object") return writeScalar(value, path);
  if (stack.has(value)) throw notCanonical(path, "is cyclic");
  stack.add(value);
  try {
    return Array.isArray(value) ? writeArray(value as unknown[], path, stack) : writeObject(value, path, stack);
  } finally {
    stack.delete(value);
  }
}

/**
 * JSON with object keys sorted recursively (by UTF-16 code unit, locale-free); arrays keep order.
 * Total and exact: it THROWS rather than guess on anything JSON cannot round-trip: a "__proto__"
 * key, NaN, Infinity, -0, undefined (also as a value or an array hole), BigInt, functions, symbols,
 * cycles, and any object that is not a plain object or array (Map, Set, Date, Buffer, class
 * instances, boxed primitives; toJSON is NOT called). Pass dates as ISO strings.
 */
export function canonicalJson(value: unknown): string {
  return writeCanonical(value, "value", new Set());
}
