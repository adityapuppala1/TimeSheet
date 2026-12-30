/**
 * WHAT: says whether an encrypted PDF asks for a password before it opens.
 *
 * WHY: most encrypted PDFs in daily use (bank statements, government forms) are only protected against editing
 * or printing: the password for opening them is empty, so anybody, clamd included, can read them. The others
 * cannot be looked inside, and upload-lock-check.ts refuses them.
 *
 * HOW: the standard check of the PDF specification (ISO 32000-2, 7.6.4) with an empty password, on the file's
 * own encryption record. The document itself is not parsed. Whatever cannot be read or checked counts as
 * locked, and when a file holds several records, all of them must open.
 */
import crypto from "node:crypto";

/** "/Encrypt", also with letters written as #hex, which readers accept. Not "/EncryptMetadata". */
const ENCRYPT = /\/(?:E|#45)(?:n|#6e)(?:c|#63)(?:r|#72)(?:y|#79)(?:p|#70)(?:t|#74)(?![a-z#])/gi;
/** White space in a PDF: it includes NUL, which "\s" does not. */
const WS = "[\\0\\t\\n\\f\\r ]";
const REFERENCE = new RegExp(`^${WS}*0*(\\d{1,10})${WS}+0*(\\d{1,5})${WS}+R(?![A-Za-z0-9])`);
const MAX_RECORDS = 20;
/** An encryption record is well under this. */
const RECORD_CHARS = 8192;

/** What the specification fills a short password up with. */
const PADDING = Buffer.from("28bf4e5e4e758a4164004e56fffa01082e2e00b6d0683e802f0ca9fe6453697a", "hex");

// The format fixes these methods; nothing of ours is protected by them.
// eslint-disable-next-line sonarjs/hashing
const md5 = (...parts: Buffer[]): Buffer => crypto.createHash("md5").update(Buffer.concat(parts)).digest();
const sha = (bits: 256 | 384 | 512, ...parts: Buffer[]): Buffer => crypto.createHash(`sha${bits}`).update(Buffer.concat(parts)).digest();

/** RC4, by hand: OpenSSL 3 no longer offers it. */
function rc4(key: Buffer, data: Buffer): Buffer {
  const state = Uint8Array.from({ length: 256 }, (_, i) => i);
  for (let i = 0, j = 0; i < 256; i++) {
    j = (j + state[i]! + key[i % key.length]!) & 255;
    [state[i], state[j]] = [state[j]!, state[i]!];
  }
  let i = 0;
  let j = 0;
  return Buffer.from(data.map((byte) => {
    i = (i + 1) & 255;
    j = (j + state[i]!) & 255;
    [state[i], state[j]] = [state[j]!, state[i]!];
    return byte ^ state[(state[i]! + state[j]!) & 255]!;
  }));
}

/* ---------- Reading the record ---------- */

const ESCAPES: Record<string, string> = { n: "\n", r: "\r", t: "\t", b: "\b", f: "\f" };

/** One "\\…" of a string: what it stands for, and how many characters it takes. */
function escaped(text: string): { value: string; length: number } {
  const octal = /^\\([0-7]{1,3})/.exec(text)?.[1];
  if (octal) return { value: String.fromCharCode(Number.parseInt(octal, 8) & 255), length: 1 + octal.length };
  // A line break after the backslash stands for nothing.
  if (text.startsWith("\\\r\n")) return { value: "", length: 3 };
  const next = text[1] ?? "";
  if (next === "\r" || next === "\n") return { value: "", length: 2 };
  return { value: ESCAPES[next] ?? next, length: 2 };
}

interface Token {
  /** The bytes of a string; the text of anything else. */
  value: Buffer | string;
  length: number;
}

/** A "(…)" string from its opening bracket on. */
function literalString(text: string): Token | null {
  let out = "";
  let depth = 1;
  let at = 1;
  while (at < text.length) {
    const char = text[at]!;
    if (char === "\\") {
      const { value, length } = escaped(text.slice(at, at + 4));
      out += value;
      at += length;
      continue;
    }
    if (char === "(") depth += 1;
    if (char === ")") depth -= 1;
    at += 1;
    if (depth === 0) return { value: Buffer.from(out, "latin1"), length: at };
    out += char;
  }
  return null;
}

/** The string at the start of `text`: "(…)" or "<hex>". */
function stringToken(text: string): Token | null {
  if (text.startsWith("(")) return literalString(text);
  const found = /^<([\da-f\0\s]*)>/i.exec(text);
  if (!found) return null;
  const hex = found[1]!.replace(/[\0\s]/g, "");
  // A missing last digit counts as 0.
  return { value: Buffer.from(hex.length % 2 === 0 ? hex : `${hex}0`, "hex"), length: found[0].length };
}

const SPACE_OR_COMMENT = /^(?:[\0\t\n\f\r ]+|%[^\r\n]*)/;
function skipSpace(text: string): string {
  let rest = text;
  for (let found = SPACE_OR_COMMENT.exec(rest); found; found = SPACE_OR_COMMENT.exec(rest)) rest = rest.slice(found[0].length);
  return rest;
}
const BRACKET = /^(?:<<|>>|\[|\])/;
const WORD = /^\/?[^\0\t\n\f\r ()<>[\]{}/%]*/;

function nextToken(text: string): Token | null {
  const bracket = BRACKET.exec(text)?.[0];
  if (bracket) return { value: bracket, length: bracket.length };
  if (text.startsWith("(") || text.startsWith("<")) return stringToken(text);
  const word = WORD.exec(text)?.[0];
  // A name may have its letters written as #hex.
  return word ? { value: word.replace(/#([\da-f]{2})/gi, (_, code: string) => String.fromCharCode(Number.parseInt(code, 16))), length: word.length } : null;
}

/** How a bracket changes the nesting. */
const NESTING: Record<string, number> = { "<<": 1, "[": 1, ">>": -1, "]": -1 };

/** The dictionary at the start of `text`: its own keys only, each with the tokens of its value. Null when it cannot be read. */
function readDictionary(text: string): Map<string, Token["value"][]> | null {
  const keys = new Map<string, Token["value"][]>();
  let depth = 0;
  let value: Token["value"][] = [];
  let rest = skipSpace(text);
  while (rest.length > 0) {
    const token = nextToken(rest);
    if (!token || (depth === 0 && token.value !== "<<")) return null;
    rest = skipSpace(rest.slice(token.length));
    const word = typeof token.value === "string" ? token.value : "";
    depth += NESTING[word] ?? 0;
    if (depth === 0) return keys;
    // A name after a name's value starts the next key; "/Filter /Standard" is a name as a value.
    if (depth !== 1 || !word.startsWith("/") || (keys.size > 0 && value.length === 0)) {
      value.push(token.value);
      continue;
    }
    // Twice the same key: readers differ in which one they take.
    if (keys.has(word)) return null;
    value = [];
    keys.set(word, value);
  }
  return null;
}

type EncryptionRecord = Map<string, Token["value"][]>;

function stringOf(record: EncryptionRecord, key: "/O" | "/U"): Buffer | null {
  const [value, ...more] = record.get(key) ?? [];
  return Buffer.isBuffer(value) && more.length === 0 ? value : null;
}

function numberOf(record: EncryptionRecord, key: string): number | null {
  const [value, ...more] = record.get(key) ?? [];
  return typeof value === "string" && /^[+-]?\d{1,10}$/.test(value) && more.length === 0 ? Number(value) : null;
}

/** The first half of every "/ID [ … … ]" in the file, and the empty one of a file without. */
function fileIds(text: string): Buffer[] {
  const ids: Buffer[] = [];
  let seen = 0;
  for (const found of text.matchAll(/\/ID[\0\s]*\[[\0\s]*(?=[(<])/g)) {
    // Every one counts, readable or not: reading them costs time. A file saved many times repeats the same one.
    if (++seen > MAX_RECORDS) break;
    const id = stringToken(text.slice(found.index + found[0].length, found.index + found[0].length + 1024));
    if (id) ids.push(id.value as Buffer);
  }
  return [...ids, Buffer.alloc(0)];
}

/** "5 0 " in front of "obj", on one line, as programs write it. */
const OBJECT_NUMBER = /(?<!\d)(\d{1,10})[\0\t\f ]+(\d{1,5})[\0\t\f ]*$/;
/** A line break, or nothing but white space and digits: a comment may hide the number. */
// Only ever run on NUMBER_CHARS characters.
// eslint-disable-next-line sonarjs/slow-regex
const HIDDEN_NUMBER = /(?:^|[\r\n])[\0\s\d]*$/;
const NUMBER_CHARS = 40;
const MAX_OBJECTS = 300_000;

/** What follows "5 0 obj" for every object in `names`, in every version; null when the file hides or floods them. */
function objectTexts(text: string, names: Set<string>): Map<string, string[]> | null {
  const texts = new Map<string, string[]>();
  let kept = 0;
  let seen = 0;
  for (let at = text.indexOf("obj"); at !== -1; at = text.indexOf("obj", at + 3)) {
    if (text.startsWith("end", at - 3)) continue;
    if (++seen > MAX_OBJECTS) return null;
    const before = text.slice(Math.max(0, at - NUMBER_CHARS), at);
    const number = OBJECT_NUMBER.exec(before);
    if (!number && HIDDEN_NUMBER.test(before)) return null;
    const name = number ? `${Number(number[1])} ${Number(number[2])}` : "";
    if (!names.has(name)) continue;
    if (++kept > MAX_RECORDS) return null;
    texts.set(name, [...(texts.get(name) ?? []), text.slice(at + 3, at + 3 + RECORD_CHARS)]);
  }
  return texts;
}

/** Every encryption record the file names; null when one is missing or unreadable, or there are too many. */
function encryptionRecords(text: string): EncryptionRecord[] | null {
  const inline: string[] = [];
  const names = new Set<string>();
  for (const found of text.matchAll(ENCRYPT)) {
    const from = found.index + found[0].length;
    const after = text.slice(from, from + 64);
    // Only the word, in a sentence of the document.
    if (!/^[\0\s]*(?:[\d<%]|$)/.test(after)) continue;
    const reference = REFERENCE.exec(after);
    // A file saved many times names the same record each time.
    if (reference) names.add(`${Number(reference[1])} ${Number(reference[2])}`);
    else inline.push(text.slice(from, from + RECORD_CHARS));
    if (names.size + inline.length > MAX_RECORDS) return null;
  }
  const objects = names.size > 0 ? objectTexts(text, names) : new Map<string, string[]>();
  if (!objects || objects.size < names.size) return null;
  const records = [...inline, ...[...objects.values()].flat()].map(readDictionary);
  return records.every((record) => record !== null) ? records : null;
}

/* ---------- The check ---------- */

/** Revisions 2 to 4 (RC4 and AES-128). */
function opensOld(record: EncryptionRecord, revision: number, ids: Buffer[]): boolean {
  const owner = stringOf(record, "/O");
  const user = stringOf(record, "/U");
  const permissions = numberOf(record, "/P");
  if (!owner || !user || owner.length < 32 || user.length < 16 || permissions === null) return false;
  const bits = numberOf(record, "/V") === 4 ? 128 : (numberOf(record, "/Length") ?? 40);
  const keyBytes = revision === 2 ? 5 : bits / 8;
  if (!Number.isInteger(keyBytes) || keyBytes < 5 || keyBytes > 16) return false;
  const flags = Buffer.alloc(4);
  flags.writeInt32LE(permissions | 0);
  const openMetadata = revision >= 4 && record.get("/EncryptMetadata")?.[0] === "false" ? Buffer.alloc(4, 255) : Buffer.alloc(0);

  return ids.some((id) => {
    let key = md5(PADDING, owner.subarray(0, 32), flags, id, openMetadata).subarray(0, keyBytes);
    if (revision === 2) return rc4(key, PADDING).equals(user.subarray(0, 32));
    for (let i = 0; i < 50; i++) key = md5(key).subarray(0, keyBytes);
    let proof = md5(PADDING, id);
    for (let i = 0; i < 20; i++) proof = rc4(Buffer.from(key.map((byte) => byte ^ i)), proof);
    return proof.equals(user.subarray(0, 16));
  });
}

/** Revision 6's own hash (algorithm 2.B), for an empty password. */
function hardenedHash(salt: Buffer): Buffer {
  let key = sha(256, salt);
  let last = 0;
  for (let round = 0; round < 64 || last > round - 32; round++) {
    // eslint-disable-next-line sonarjs/encryption-secure-mode
    const cipher = crypto.createCipheriv("aes-128-cbc", key.subarray(0, 16), key.subarray(16, 32)).setAutoPadding(false);
    const mixed = cipher.update(Buffer.concat(Array<Buffer>(64).fill(key)));
    const kind = mixed.subarray(0, 16).reduce((sum, byte) => sum + byte, 0) % 3;
    key = sha(([256, 384, 512] as const)[kind]!, mixed);
    last = mixed[mixed.length - 1]!;
  }
  return key.subarray(0, 32);
}

/** Revisions 5 and 6 (AES-256). */
function opensNew(record: EncryptionRecord, revision: number): boolean {
  const user = stringOf(record, "/U");
  if (!user || user.length < 48) return false;
  const salt = user.subarray(32, 40);
  return (revision === 5 ? sha(256, salt) : hardenedHash(salt)).equals(user.subarray(0, 32));
}

function opensWithoutPassword(record: EncryptionRecord, ids: Buffer[]): boolean {
  // Any other kind of lock (a certificate) needs a key we do not have.
  if (record.get("/Filter")?.[0] !== "/Standard") return false;
  const revision = numberOf(record, "/R") ?? 0;
  if (revision >= 2 && revision <= 4) return opensOld(record, revision, ids);
  return (revision === 5 || revision === 6) && opensNew(record, revision);
}

/** The mark of encryption is in this piece of a PDF. For files that are too large to be read whole. */
export const mentionsEncryption = (piece: Buffer): boolean => piece.toString("latin1").search(ENCRYPT) !== -1;

/** True when the PDF is encrypted and does not open with an empty password. */
export function isLockedPdf(buf: Buffer): boolean {
  const text = buf.toString("latin1");
  if (text.search(ENCRYPT) === -1) return false;
  const records = encryptionRecords(text);
  if (records === null) return true;
  const ids = fileIds(text);
  return !records.every((record) => opensWithoutPassword(record, ids));
}
