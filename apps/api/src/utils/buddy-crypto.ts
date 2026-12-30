/**
 * WHAT: every key and ciphertext of Buddy Chat (architecture 2026-12-26, section 7). Nothing of a chat is stored in readable form.
 *
 *   master key (BUDDY_DATA_KEYS, outside the database) wraps the workspace key
 *   workspace key wraps each chat's key
 *   chat key encrypts the chat's messages, and makes its search codes
 *   workspace key also encrypts the words of a buddy request, which belongs to no chat, and wraps the key of each reported message:
 *   whoever opens a report has nothing that opens the chat
 *   and the server's half of the storage key of each device of Private chat, which alone opens nothing (services/buddy/private/share.ts)
 *   the same for the key of each investigation request: it opens that request, and neither a chat nor a report
 *   each file has a key of its own, wrapped by the key of its chat, and once more by the key of a report that holds a copy
 *
 * Each step uses its own HKDF-SHA256 sub-key, so a wrapped key, a message and a search code can never be read as one another.
 * Replacing the master key rewraps one row per workspace. Forgetting a chat's key makes all of that chat unreadable.
 *
 * BOUND TO ITS PLACE: workspace, chat, message and field are authenticated with every ciphertext. Copied elsewhere, it does not
 * open; the answer is the same as for a wrong key or a changed byte.
 *
 * KEYS STAY HIDDEN: BuddyKey prints as "BuddyKey{hidden}" everywhere. No message, detail or log line carries text, ciphertext or
 * key bytes.
 */
import { createHmac, createSecretKey, randomBytes } from "node:crypto";
import { inspect } from "node:util";
import { env } from "../config/env.js";
import { parseBuddyKeyRing, type BuddyKeyRing } from "../config/buddy-key-ring.js";
import { AppError } from "../middleware/error.js";
import { deriveKey, formatSealed, IV_BYTES, openBytes, parseSealed, sealBytes, TAG_BYTES } from "./sealed-bytes.js";

export type { BuddyKeyRing } from "../config/buddy-key-ring.js";

const KEY_BYTES = 32;
const LABELS = {
  workspaceKey: "timesphere-buddy-workspace-key-v1",
  chatKey: "timesphere-buddy-chat-key-v1",
  content: "timesphere-buddy-content-v1",
  note: "timesphere-buddy-note-v1",
  search: "timesphere-buddy-search-v1",
  reportKey: "timesphere-buddy-report-key-v1",
  investigationKey: "timesphere-buddy-investigation-key-v1",
  privateShare: "timesphere-buddy-private-share-v1",
  investigationLog: "timesphere-buddy-investigation-log-v1",
  fileKey: "timesphere-buddy-file-key-v1",
  reportFileKey: "timesphere-buddy-report-file-key-v1",
  fileBytes: "timesphere-buddy-file-bytes-v1"
} as const;

/* ---------- The master keys ---------- */

export const BUDDY_KEYS_MESSAGE = "Buddy Chat has no encryption keys on this server. Ask whoever runs it to set BUDDY_DATA_KEYS.";

let cachedRing: BuddyKeyRing | undefined;
function envRing(): BuddyKeyRing | null {
  cachedRing ??= parseBuddyKeyRing(env.BUDDY_DATA_KEYS, env.BUDDY_DATA_KEY_ACTIVE) ?? undefined;
  return cachedRing ?? null;
}

export const buddyKeysConfigured = (): boolean => envRing() !== null;

/** 503 BUDDY_KEYS_MISSING when the server has none. */
export function getBuddyKeyRing(): BuddyKeyRing {
  const ring = envRing();
  if (!ring) throw new AppError(503, BUDDY_KEYS_MESSAGE, { code: "BUDDY_KEYS_MISSING" });
  return ring;
}

/* ---------- Refusals ---------- */

const decryptFailed = () => new AppError(500, "This part of Buddy Chat could not be decrypted.", { code: "BUDDY_DECRYPT_FAILED" });
const malformed = () => new AppError(500, "This part of Buddy Chat is stored in a form this server cannot read.", { code: "BUDDY_CIPHER_MALFORMED" });
const unknownVersion = (version: number) =>
  new AppError(503, `Buddy Chat was encrypted with key v${version}, which this server no longer has.`, { code: "BUDDY_KEY_VERSION_UNKNOWN", details: { version } });

/* ---------- Where a ciphertext belongs ---------- */

/** A part with "|" in it could make two places look the same. */
function place(...parts: (string | number)[]): Buffer {
  const texts = parts.map(String);
  if (texts.some((text) => text === "" || text.includes("|"))) throw new Error('A Buddy Chat encryption context needs non-empty parts without "|".');
  return Buffer.from(texts.join("|"), "utf8");
}

export interface BuddyChatRef {
  orgId: string;
  chatId: number;
}
/** What of a chat. `item`: a message as "<seq>.<message id>", a draft as "draft.<user id>", what a former member keeps as
 *  "member.<user id>", or "chat" for the chat's own fields. */
export interface BuddyContentRef extends BuddyChatRef {
  item: string;
  field: string;
}
export const buddyMessageItem = (seq: number, messageId: string): string => `${seq}.${messageId}`;

/* ---------- Keys ---------- */

/** A key in memory. It can be used, and not be read, printed or serialised by accident. */
export class BuddyKey {
  readonly #bytes: Buffer;
  readonly #derived = new Map<string, Buffer>();

  constructor(bytes: Buffer) {
    if (!Buffer.isBuffer(bytes) || bytes.length !== KEY_BYTES) throw malformed();
    this.#bytes = Buffer.from(bytes);
  }

  static random(): BuddyKey {
    return new BuddyKey(randomBytes(KEY_BYTES));
  }

  /** The sub-key for one purpose, worked out once. */
  static derive(key: BuddyKey, label: string): Buffer {
    const known = key.#derived.get(label) ?? deriveKey(key.#bytes, label);
    key.#derived.set(label, known);
    return known;
  }

  /** The raw bytes, for wrapping only. */
  static bytesOf(key: BuddyKey): Buffer {
    return Buffer.from(key.#bytes);
  }

  toString(): string {
    return "BuddyKey{hidden}";
  }
  toJSON(): string {
    return this.toString();
  }
  [inspect.custom](): string {
    return this.toString();
  }
}

/** The stored form of `key`: `v<version of the wrapping key>:<iv>:<tag>:<ciphertext>`. */
function wrap(key: BuddyKey, version: number, wrappingKey: Buffer, aad: Buffer): string {
  const bytes = BuddyKey.bytesOf(key);
  try {
    return formatSealed(version, sealBytes(wrappingKey, bytes, aad));
  } finally {
    bytes.fill(0);
  }
}

function unwrap(stored: string, wrappingKeyOf: (version: number) => Buffer, aad: Buffer): BuddyKey {
  const parsed = parseSealed(stored);
  if (!parsed) throw malformed();
  const bytes = openBytes(wrappingKeyOf(parsed.version), parsed, aad);
  if (!bytes) throw decryptFailed();
  try {
    return new BuddyKey(bytes);
  } finally {
    bytes.fill(0);
  }
}

/** The number in front of a wrapped key: which key wrapped it. null when it is not one. */
export const buddyWrapVersion = (stored: string): number | null => parseSealed(stored)?.version ?? null;

function masterSubKey(ring: BuddyKeyRing, version: number): Buffer {
  const key = ring.keyFor(version);
  if (!key) throw unknownVersion(version);
  try {
    return deriveKey(key, LABELS.workspaceKey);
  } finally {
    key.fill(0);
  }
}

export interface WorkspaceKeyRef {
  orgId: string;
  /** The number of the workspace key itself, not of the master key. */
  version: number;
}
const workspacePlace = ({ orgId, version }: WorkspaceKeyRef) => place(orgId, "workspace", version, "key");

export const sealWorkspaceKey = (key: BuddyKey, ref: WorkspaceKeyRef, ring: BuddyKeyRing = getBuddyKeyRing()): string => wrap(key, ring.active, masterSubKey(ring, ring.active), workspacePlace(ref));
export const openWorkspaceKey = (stored: string, ref: WorkspaceKeyRef, ring: BuddyKeyRing = getBuddyKeyRing()): BuddyKey => unwrap(stored, (version) => masterSubKey(ring, version), workspacePlace(ref));

/** Moves a workspace key onto the active master key; returns the same text when it is there already. Never onto an older one:
 *  that would undo a finished replacement. */
export function rewrapWorkspaceKey(stored: string, ref: WorkspaceKeyRef, ring: BuddyKeyRing = getBuddyKeyRing()): string {
  const version = buddyWrapVersion(stored);
  if (version === null) throw malformed();
  if (version > ring.active) {
    throw new AppError(409, `This workspace key is on master key v${version}, newer than the active v${ring.active}. Unpin BUDDY_DATA_KEY_ACTIVE first.`, { code: "BUDDY_REKEY_DOWNGRADE", details: { version, active: ring.active } });
  }
  const key = openWorkspaceKey(stored, ref, ring);
  return version === ring.active ? stored : sealWorkspaceKey(key, ref, ring);
}

/** A workspace key with its number. */
export interface BuddyWorkspaceKeyInUse {
  version: number;
  key: BuddyKey;
}
const chatPlace = ({ orgId, chatId }: BuddyChatRef) => place(orgId, chatId, "chat", "key");

export const sealChatKey = (key: BuddyKey, ref: BuddyChatRef, workspace: BuddyWorkspaceKeyInUse): string => wrap(key, workspace.version, BuddyKey.derive(workspace.key, LABELS.chatKey), chatPlace(ref));
/** The workspace's sub-key for one kind of wrapped key. */
const fromWorkspace = (workspace: BuddyWorkspaceKeyInUse, label: string) => (version: number): Buffer => {
  if (version !== workspace.version) throw unknownVersion(version);
  return BuddyKey.derive(workspace.key, label);
};
export const openChatKey = (stored: string, ref: BuddyChatRef, workspace: BuddyWorkspaceKeyInUse): BuddyKey => unwrap(stored, fromWorkspace(workspace, LABELS.chatKey), chatPlace(ref));

/** A device of Private chat. Its half is bound to the person too: in the row of another device or person it does not open. */
export interface BuddyPrivateDeviceRef {
  orgId: string;
  userId: string;
  deviceId: string;
}
const privatePlace = ({ orgId, userId, deviceId }: BuddyPrivateDeviceRef) => place(orgId, "private", userId, deviceId, "share");
export const sealPrivateShare = (half: BuddyKey, ref: BuddyPrivateDeviceRef, workspace: BuddyWorkspaceKeyInUse): string => wrap(half, workspace.version, BuddyKey.derive(workspace.key, LABELS.privateShare), privatePlace(ref));
export const openPrivateShare = (stored: string, ref: BuddyPrivateDeviceRef, workspace: BuddyWorkspaceKeyInUse): BuddyKey => unwrap(stored, fromWorkspace(workspace, LABELS.privateShare), privatePlace(ref));

export interface BuddyReportRef {
  orgId: string;
  reportId: string;
}
const reportPlace = ({ orgId, reportId }: BuddyReportRef) => place(orgId, "report", reportId, "key");
export const sealReportKey = (key: BuddyKey, ref: BuddyReportRef, workspace: BuddyWorkspaceKeyInUse): string => wrap(key, workspace.version, BuddyKey.derive(workspace.key, LABELS.reportKey), reportPlace(ref));
export const openReportKey = (stored: string, ref: BuddyReportRef, workspace: BuddyWorkspaceKeyInUse): BuddyKey => unwrap(stored, fromWorkspace(workspace, LABELS.reportKey), reportPlace(ref));

/** The key of one investigation request. Its label is its own, so a report's key never opens an investigation, nor the other way round. */
export interface BuddyInvestigationRef {
  orgId: string;
  investigationId: string;
}
const investigationPlace = ({ orgId, investigationId }: BuddyInvestigationRef, item: string) => place(orgId, "investigation", investigationId, item);
export const sealInvestigationKey = (key: BuddyKey, ref: BuddyInvestigationRef, workspace: BuddyWorkspaceKeyInUse): string => wrap(key, workspace.version, BuddyKey.derive(workspace.key, LABELS.investigationKey), investigationPlace(ref, "key"));
export const openInvestigationKey = (stored: string, ref: BuddyInvestigationRef, workspace: BuddyWorkspaceKeyInUse): BuddyKey => unwrap(stored, fromWorkspace(workspace, LABELS.investigationKey), investigationPlace(ref, "key"));
/** What an entry of its log says and which one came before it, as a mark that only the app can make. */
export const investigationMark = (key: BuddyKey, text: string): string => createHmac("sha256", createSecretKey(BuddyKey.derive(key, LABELS.investigationLog))).update(text, "utf8").digest("hex");

/* ---------- Content ---------- */

/** First byte of every stored text. Authenticated, so a later form can never be read as this one. */
const FORMAT = Buffer.from([1]);
const HEADER_BYTES = FORMAT.length + IV_BYTES + TAG_BYTES;
/** What encryption adds to a text, in bytes. */
export const BUDDY_CONTENT_OVERHEAD = HEADER_BYTES;

/** Format byte, IV, tag, ciphertext: for a BLOB column. */
function sealText(text: string, where: Buffer, key: BuddyKey): Buffer {
  const { iv, tag, ciphertext } = sealBytes(BuddyKey.derive(key, LABELS.content), Buffer.from(text, "utf8"), Buffer.concat([where, FORMAT]));
  return Buffer.concat([FORMAT, iv, tag, ciphertext]);
}

function openText(stored: Uint8Array, where: Buffer, key: BuddyKey): string {
  const blob = Buffer.from(stored.buffer, stored.byteOffset, stored.byteLength);
  if (blob.length < HEADER_BYTES || blob[0] !== FORMAT[0]) throw malformed();
  const ivEnd = FORMAT.length + IV_BYTES;
  const parts = { iv: blob.subarray(FORMAT.length, ivEnd), tag: blob.subarray(ivEnd, HEADER_BYTES), ciphertext: blob.subarray(HEADER_BYTES) };
  const bytes = openBytes(BuddyKey.derive(key, LABELS.content), parts, Buffer.concat([where, FORMAT]));
  if (!bytes) throw decryptFailed();
  return bytes.toString("utf8");
}

const contentPlace = ({ orgId, chatId, item, field }: BuddyContentRef) => place(orgId, chatId, item, field);
export const sealBuddyText = (text: string, ref: BuddyContentRef, chatKey: BuddyKey): Buffer => sealText(text, contentPlace(ref), chatKey);
export const openBuddyText = (stored: Uint8Array, ref: BuddyContentRef, chatKey: BuddyKey): string => openText(stored, contentPlace(ref), chatKey);

/** A text of a report: the copy of a message, a reason, a note. `item` says which. */
const reportTextPlace = ({ orgId, reportId }: BuddyReportRef, item: string) => place(orgId, "report", reportId, item);
export const sealReportText = (text: string, ref: BuddyReportRef, item: string, reportKey: BuddyKey): Buffer => sealText(text, reportTextPlace(ref, item), reportKey);
export const openReportText = (stored: Uint8Array, ref: BuddyReportRef, item: string, reportKey: BuddyKey): string => openText(stored, reportTextPlace(ref, item), reportKey);

/** A text of an investigation request: its reason, its scope, a note. `item` says which. */
export const sealInvestigationText = (text: string, ref: BuddyInvestigationRef, item: string, key: BuddyKey): Buffer => sealText(text, investigationPlace(ref, item), key);
export const openInvestigationText = (stored: Uint8Array, ref: BuddyInvestigationRef, item: string, key: BuddyKey): string => openText(stored, investigationPlace(ref, item), key);

/* ---------- Files ---------- */

/** A file's key under the key of its chat, or of a report. The number in front says nothing here: those keys are never replaced. */
export type BuddyFilePlace = ({ chatId: number } | { reportId: string }) & { orgId: string; fileId: string };
const filePlace = (ref: BuddyFilePlace) => ("chatId" in ref ? place(ref.orgId, ref.chatId, "file", ref.fileId, "key") : place(ref.orgId, "report", ref.reportId, "file", ref.fileId, "key"));
const fileLabel = (ref: BuddyFilePlace) => ("chatId" in ref ? LABELS.fileKey : LABELS.reportFileKey);
export const sealFileKey = (key: BuddyKey, ref: BuddyFilePlace, holder: BuddyKey): string => wrap(key, 1, BuddyKey.derive(holder, fileLabel(ref)), filePlace(ref));
export const openFileKey = (stored: string, ref: BuddyFilePlace, holder: BuddyKey): BuddyKey => unwrap(stored, () => BuddyKey.derive(holder, fileLabel(ref)), filePlace(ref));

/** Plain bytes of a block, and what encryption adds to one. A download that begins in the middle opens whole blocks. */
export const BUDDY_BLOCK_BYTES = 64 * 1024;
export const BUDDY_BLOCK_OVERHEAD = IV_BYTES + TAG_BYTES;
/** One block of one stored part of one blob. `last`: the last block of all of it, so that a blob that was cut off is noticed. */
export interface BuddyBlockRef {
  orgId: string;
  blobId: string;
  part: number;
  nonce: string;
  block: number;
  last: boolean;
}
const blockPlace = ({ orgId, blobId, part, nonce, block, last }: BuddyBlockRef) => place(orgId, "blob", blobId, part, nonce, block, last ? "last" : "more");
export function sealFileBlock(plain: Buffer, ref: BuddyBlockRef, fileKey: BuddyKey): Buffer {
  const { iv, tag, ciphertext } = sealBytes(BuddyKey.derive(fileKey, LABELS.fileBytes), plain, blockPlace(ref));
  return Buffer.concat([iv, tag, ciphertext]);
}
/** A swapped, changed, moved or cut block does not open. */
export function openFileBlock(sealed: Buffer, ref: BuddyBlockRef, fileKey: BuddyKey): Buffer {
  if (sealed.length <= BUDDY_BLOCK_OVERHEAD) throw decryptFailed();
  const parts = { iv: sealed.subarray(0, IV_BYTES), tag: sealed.subarray(IV_BYTES, BUDDY_BLOCK_OVERHEAD), ciphertext: sealed.subarray(BUDDY_BLOCK_OVERHEAD) };
  const plain = openBytes(BuddyKey.derive(fileKey, LABELS.fileBytes), parts, blockPlace(ref));
  if (!plain) throw decryptFailed();
  return plain;
}

/** The words `fromId` sent with a buddy request to `toId`, for a TEXT column: `v<workspace key>:<iv>:<tag>:<ciphertext>`. */
export interface BuddyNoteRef {
  orgId: string;
  fromId: string;
  toId: string;
}
const notePlace = ({ orgId, fromId, toId }: BuddyNoteRef) => place(orgId, "contact", fromId, toId, "note");

export const sealBuddyNote = (text: string, ref: BuddyNoteRef, workspace: BuddyWorkspaceKeyInUse): string =>
  formatSealed(workspace.version, sealBytes(BuddyKey.derive(workspace.key, LABELS.note), Buffer.from(text, "utf8"), notePlace(ref)));
export function openBuddyNote(stored: string, ref: BuddyNoteRef, workspace: BuddyWorkspaceKeyInUse): string {
  const parsed = parseSealed(stored);
  if (!parsed) throw malformed();
  if (parsed.version !== workspace.version) throw unknownVersion(parsed.version);
  const bytes = openBytes(BuddyKey.derive(workspace.key, LABELS.note), parsed, notePlace(ref));
  if (!bytes) throw decryptFailed();
  return bytes.toString("utf8");
}

/* ---------- Search codes (architecture, section 6) ---------- */

/** Messages per stored block of positions, bytes of a code, the beginnings of a word that can be searched, in letters, and the
 *  bytes of positions one row can hold (BuddySearchWord.positions). */
export const BUDDY_SEARCH = { block: 1024, codeBytes: 8, beginFrom: 2, beginTo: 8, positionsMaxBytes: 8192 } as const;

const WORDS = /[\p{L}\p{M}\p{N}]+/gu;
const letters = new Intl.Segmenter("und", { granularity: "grapheme" });

/** Two invisible marks that only change how letters are joined on screen. They stand inside words of many Indian scripts. */
const JOINERS = /[\u200C\u200D]/gu;

/** Malayalam final letters written as one character, and the older way: the plain letter with its vowel removed. */
const MALAYALAM_FINALS = new Map([["\u0D7A", "\u0D23\u0D4D"], ["\u0D7B", "\u0D28\u0D4D"], ["\u0D7C", "\u0D30\u0D4D"], ["\u0D7D", "\u0D32\u0D4D"], ["\u0D7E", "\u0D33\u0D4D"], ["\u0D7F", "\u0D15\u0D4D"]]);

/**
 * One spelling for what people see as the same text. In this order:
 *   1. without the joining marks, which would cut a word in two and keep letters apart;
 *   2. NFKC, small letters, NFKC again: "ΐ", "ǰ" and "ẖ" have no capital of their own, so the small form of their capital
 *      comes out in pieces;
 *   3. one sigma: Greek writes it differently at the end of a word, and a typed beginning ends sooner than the word;
 *   4. one form of the Malayalam final letters, which Unicode does not count as equal.
 * Stored codes depend on it: a change here means that every chat must be indexed again.
 */
const sameSpelling = (text: string): string => text.replace(JOINERS, "").normalize("NFKC").toLowerCase().normalize("NFKC").replaceAll("\u03C2", "\u03C3").replace(/[\u0D7A-\u0D7F]/gu, (letter) => MALAYALAM_FINALS.get(letter) ?? letter);

/** Every word of a text in its order, the same for every spelling Unicode counts as equal and for capital and small letters. */
export const buddyWordsInOrder = (text: string): string[] => sameSpelling(text).match(WORDS) ?? [];
/** The same, each word once. */
export const buddyWords = (text: string): string[] => [...new Set(buddyWordsInOrder(text))];

/** The letters of a word as people see them: "नमस्ते" is never cut inside one. */
export const buddyLetters = (word: string): string[] => [...letters.segment(word)].map((part) => part.segment);
/** A word and its beginnings, by letters. */
export function buddyWordForms(word: string): string[] {
  const parts = buddyLetters(word);
  const forms = new Set([word]);
  for (let n = BUDDY_SEARCH.beginFrom; n <= Math.min(BUDDY_SEARCH.beginTo, parts.length); n += 1) forms.add(parts.slice(0, n).join(""));
  return [...forms];
}

/** The code of one word form in one chat. The same word has another code in every chat. */
export const buddySearchCode = (chatKey: BuddyKey, form: string): Buffer =>
  createHmac("sha256", createSecretKey(BuddyKey.derive(chatKey, LABELS.search))).update(form, "utf8").digest().subarray(0, BUDDY_SEARCH.codeBytes);

/** Every code a message is found under, once each. */
export const buddySearchCodes = (chatKey: BuddyKey, text: string): Buffer[] => [...new Set(buddyWords(text).flatMap(buddyWordForms))].map((form) => buddySearchCode(chatKey, form));

/** Where a message stands in the search table: its block, and its place in it as the two bytes that are stored. */
export function buddySearchPosition(seq: number): { block: number; position: Buffer } {
  const position = Buffer.alloc(2);
  position.writeUInt16LE(seq % BUDDY_SEARCH.block);
  return { block: Math.floor(seq / BUDDY_SEARCH.block), position };
}

/** The places in a stored value, each once. Half a place at the end (a value that was cut off) is left out. */
function placesOf(positions: Uint8Array): Set<number> {
  const bytes = Buffer.from(positions.buffer, positions.byteOffset, positions.byteLength);
  const found = new Set<number>();
  for (let at = 0; at + 1 < bytes.length; at += 2) found.add(bytes.readUInt16LE(at));
  return found;
}

/** The message numbers of one stored block, newest first, each once. */
export const buddySearchSeqs = (block: number, positions: Uint8Array): number[] => [...placesOf(positions)].map((place) => block * BUDDY_SEARCH.block + place).sort((a, b) => b - a);

/**
 * The value to store when `added` comes to what a row holds: every place once, in order. Never more than 2 bytes for each message
 * of a block, however often a batch is repeated or a message edited. The rule for its use stands at BuddySearchWord in schema.prisma:
 * lock the row, merge, write the whole value.
 */
export function mergeBuddySearchPositions(stored: Uint8Array, added: Uint8Array): Buffer {
  const places = [...new Set([...placesOf(stored), ...placesOf(added)])].sort((a, b) => a - b);
  if (places.some((place) => place >= BUDDY_SEARCH.block)) throw malformed();
  const merged = Buffer.alloc(places.length * 2);
  places.forEach((place, i) => merged.writeUInt16LE(place, i * 2));
  return merged;
}
