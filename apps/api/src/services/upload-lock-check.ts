/**
 * WHAT: finds uploads that the virus scanner cannot look inside, so virus-scan.service.ts refuses them.
 *
 * WHY: clamd answers a plain "OK" for a password-protected archive, Office file or PDF, for the parts of an
 * archive past its own limits, and for ZIP entries packed in a way it does not know. "OK" then means "not
 * looked at". Its AlertEncrypted and AlertExceedsMax settings (off by default) catch only some of that.
 *
 * HOW: every file inside an archive is unpacked, within a budget shared by the whole upload, and checked too.
 *   - ZIP, DOCX, XLSX: the "encrypted" flag of any entry, wherever the archive sits in the file. A ZIP must
 *     also account for all it holds: some programs find entries that its directory leaves out.
 *   - A ZIP whose entry headers disagree with its directory: programs read the directory, clamd the headers.
 *     The archive is written again with clean headers and given to clamd once more.
 *   - Office files: the encrypted package of a new file; the encryption records of an old .doc, .xls or .ppt.
 *   - PDF: only one that needs a password to OPEN (pdf-lock.ts).
 * NOT covered here: a locked RAR or 7z file inside a ZIP. Only clamd sees those, with AlertEncrypted on
 * (testVirusScanner tells the admin when it is off).
 */
import { constants, inflateRaw, type InputType, type ZlibOptions } from "node:zlib";
import { setImmediate as nextTurn } from "node:timers/promises";
import { promisify } from "node:util";
import { isLockedPdf } from "./pdf-lock.js";

export type UnreadableReason = "locked" | "too-much" | "odd-packing";
/** Scans a rewritten archive; throws when it must be refused. */
export type ScanAgain = (archive: Buffer) => Promise<void>;

const inflate = promisify<InputType, ZlibOptions, Buffer>(inflateRaw);

const MB = 1024 * 1024;
/** clamd's own defaults (MaxFileSize, MaxScanSize, MaxFiles): past these it stops looking. */
const MAX_ENTRY_BYTES = 100 * MB;
const MAX_TOTAL_BYTES = 400 * MB;
const MAX_ENTRIES = 10_000;
const MAX_DEPTH = 8;
/** What this check itself unpacks, over all levels. */
const MAX_UNPACKED_BYTES = 250 * MB;
/** No upload can be larger than this, so a PDF inside an archive need not be. */
const MAX_PDF_BYTES = 25 * MB;
const DEADLINE_MS = 20_000;
/** Files checked at the same time, in the whole process: each can hold a few hundred MB for a moment. */
const AT_ONCE = 2;

const LOCAL = 0x04034b50;
const CENTRAL = 0x02014b50;
const END = 0x06054b50;
const ENCRYPTED_FLAG = 0x1;
const ZIP_METHODS = new Set([0, 1, 2, 3, 4, 5, 6, 8, 9, 10, 12, 14, 18, 19, 20, 93, 94, 95, 96, 97, 98, 99]);
const STORED = 0;
const DEFLATED = 8;
/** A size field that says "see the ZIP64 record". */
const UNKNOWN = 0xffffffff;

const OLE_MAGIC = Buffer.from("d0cf11e0a1b11ae1", "hex");
const PDF_MAGIC = Buffer.from("%PDF-");
/** Readers accept a PDF whose header is not at the very start. */
const PDF_HEADER_WITHIN = 1024;
/** RAR and 7z: not among the allowed file types, so one that arrives was renamed. */
const OTHER_ARCHIVES = [Buffer.from("Rar!\u001a\u0007", "latin1"), Buffer.from("377abcaf271c", "hex")];

interface Budget {
  entries: number;
  declared: number;
  unpacked: number;
  until: number;
  scanAgain: ScanAgain;
}

interface Entry {
  method: number;
  crc: number;
  compressed: number;
  size: number;
  offset: number;
}

class Refused extends Error {
  constructor(readonly reason: UnreadableReason) {
    super(reason);
  }
}

/* ---------- ZIP ---------- */

const LOCAL_MAGIC = Buffer.from("PK\u0003\u0004", "latin1");
const CENTRAL_MAGIC = Buffer.from("PK\u0001\u0002", "latin1");

/**
 * Reads every entry header, wherever it is in the file, so also those a damaged directory hides. True when one
 * says "encrypted"; refuses one packed with a method that clamd says OK to without unpacking it.
 */
function hasEncryptedEntry(buf: Buffer): boolean {
  let isOdd = false;
  const flagged = (magic: Buffer, flagsAt: number) => {
    for (let at = buf.indexOf(magic); at !== -1; at = buf.indexOf(magic, at + 4)) {
      if (at + flagsAt + 4 > buf.length) return false;
      const method = buf.readUInt16LE(at + flagsAt + 2);
      if (!ZIP_METHODS.has(method)) continue;
      if ((buf.readUInt16LE(at + flagsAt) & ENCRYPTED_FLAG) !== 0) return true;
      isOdd ||= method !== STORED && method !== DEFLATED;
    }
    return false;
  };
  if (flagged(LOCAL_MAGIC, 6) || flagged(CENTRAL_MAGIC, 8)) return true;
  if (isOdd) throw new Refused("odd-packing");
  return false;
}

const END_MAGIC = Buffer.from("PK\u0005\u0006", "latin1");
const MAX_FALSE_ENDS = 50;

interface Archive {
  entries: Entry[];
  /** Where it starts, where its directory starts, and where its end record is. */
  start: number;
  directory: number;
  end: number;
}

/** Whether a real end record is here: its directory lies right in front of it. */
function isArchiveEnd(buf: Buffer, at: number): boolean {
  if (at + 22 > buf.length) return false;
  const size = buf.readUInt32LE(at + 12);
  // ZIP64: no upload this small needs it, and clamd and other programs read it differently.
  if (buf.readUInt16LE(at + 10) === 0xffff || size === UNKNOWN || buf.readUInt32LE(at + 16) === UNKNOWN) throw new Refused("odd-packing");
  const directory = at - size;
  return size >= 46 && directory - buf.readUInt32LE(at + 16) >= 0 && buf.readUInt32LE(directory) === CENTRAL;
}

function readArchive(buf: Buffer, end: number, budget: Budget): Archive {
  const directory = end - buf.readUInt32LE(end + 12);
  // Bytes before the first entry (a self-extracting archive) move every offset.
  const shift = directory - buf.readUInt32LE(end + 16);
  const entries: Entry[] = [];
  let start = directory;
  for (let at = directory; at + 46 <= end && buf.readUInt32LE(at) === CENTRAL; ) {
    const entry = { method: buf.readUInt16LE(at + 10), crc: buf.readUInt32LE(at + 16), compressed: buf.readUInt32LE(at + 20), size: buf.readUInt32LE(at + 24), offset: buf.readUInt32LE(at + 42) + shift };
    if ([entry.size, entry.compressed, entry.offset - shift].includes(UNKNOWN)) throw new Refused("odd-packing");
    if (entry.method !== STORED && entry.method !== DEFLATED) throw new Refused("odd-packing");
    budget.entries += 1;
    budget.declared += entry.size;
    if (budget.entries > MAX_ENTRIES || entry.size > MAX_ENTRY_BYTES || budget.declared > MAX_TOTAL_BYTES) throw new Refused("too-much");
    entries.push(entry);
    start = Math.min(start, entry.offset);
    at += 46 + buf.readUInt16LE(at + 28) + buf.readUInt16LE(at + 30) + buf.readUInt16LE(at + 32);
  }
  return { entries, start, directory, end };
}

/** Every archive in the file, the last one first: other data can stand before, between and behind them. */
function archivesIn(buf: Buffer, budget: Budget): Archive[] {
  const archives: Archive[] = [];
  let falseEnds = 0;
  let at = buf.lastIndexOf(END_MAGIC);
  while (at !== -1) {
    let before = at;
    if (isArchiveEnd(buf, at)) {
      const archive = readArchive(buf, at, budget);
      archives.push(archive);
      before = archive.start;
    } else if (++falseEnds > MAX_FALSE_ENDS) {
      throw new Refused("odd-packing");
    }
    at = before === 0 ? -1 : buf.lastIndexOf(END_MAGIC, before - 1);
  }
  return archives;
}

const isZip = (buf: Buffer) => buf.length >= 4 && buf.readUInt32LE(0) === LOCAL;

/** Whether an entry lies outside what the archives of this ZIP file name: some programs find it, clamd may not. */
function hasUnlistedEntry(buf: Buffer, archives: Archive[], files: Packed[]): boolean {
  const known = [
    ...files.map((file) => ({ from: file.entry.offset, to: file.end })),
    ...archives.map(({ directory, end }) => ({ from: directory, to: end }))
  ].sort((a, b) => a.from - b.from);
  let at = 0;
  for (const { from, to } of known) {
    if (from > at && buf.subarray(at, from).includes(LOCAL_MAGIC)) return true;
    at = Math.max(at, to);
  }
  return buf.subarray(at).includes(LOCAL_MAGIC);
}

interface Packed {
  entry: Entry;
  bytes: Buffer;
  end: number;
  /** The header in front of the data says the same as the directory. */
  agrees: boolean;
}

/** One entry's packed bytes, as the directory describes them; null when they are not where it says. */
function packedEntry(buf: Buffer, entry: Entry): Packed | null {
  const at = entry.offset;
  if (at + 30 > buf.length || buf.readUInt32LE(at) !== LOCAL) {
    if (isZip(buf)) throw new Refused("odd-packing");
    return null;
  }
  const from = at + 30 + buf.readUInt16LE(at + 26) + buf.readUInt16LE(at + 28);
  const agrees = buf.readUInt16LE(at + 8) === entry.method && buf.readUInt32LE(at + 18) === entry.compressed && buf.readUInt32LE(at + 22) === entry.size;
  return { entry, bytes: buf.subarray(from, from + entry.compressed), end: from + entry.compressed, agrees };
}

/** The same packed bytes with headers that say what the directory says. */
function rewrittenZip(files: Packed[]): Buffer {
  if (files.reduce((sum, { bytes }) => sum + bytes.length, 0) > MAX_ENTRY_BYTES) throw new Refused("too-much");
  const parts: Buffer[] = [];
  const directory: Buffer[] = [];
  let offset = 0;
  files.forEach(({ entry, bytes }, index) => {
    const name = Buffer.from(`file-${index}`);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(LOCAL, 0);
    local.writeUInt16LE(20, 4);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(CENTRAL, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt32LE(offset, 42);
    // The fields from the method to the name's length are the same in both, two bytes apart.
    for (const [header, shift] of [[local, 0], [central, 2]] as const) {
      header.writeUInt16LE(entry.method, 8 + shift);
      header.writeUInt32LE(entry.crc, 14 + shift);
      header.writeUInt32LE(bytes.length, 18 + shift);
      header.writeUInt32LE(entry.size, 22 + shift);
      header.writeUInt16LE(name.length, 26 + shift);
    }
    parts.push(local, name, bytes);
    directory.push(central, name);
    offset += local.length + name.length + bytes.length;
  });
  const end = Buffer.alloc(22);
  end.writeUInt32LE(END, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(directory.reduce((sum, part) => sum + part.length, 0), 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, ...directory, end]);
}

async function unpack({ entry, bytes }: Packed, budget: Budget): Promise<Buffer> {
  const room = Math.min(MAX_UNPACKED_BYTES - budget.unpacked, MAX_ENTRY_BYTES);
  if (room <= 0) throw new Refused("too-much");
  let unpacked = bytes;
  if (entry.method === DEFLATED) {
    try {
      // SYNC_FLUSH: a cut-off input gives what it has instead of an error.
      unpacked = await inflate(bytes, { finishFlush: constants.Z_SYNC_FLUSH, maxOutputLength: room });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ERR_BUFFER_TOO_LARGE") throw new Refused("too-much");
      // Damaged data: no program can open it either.
      return Buffer.alloc(0);
    }
  }
  budget.unpacked += unpacked.length;
  return unpacked;
}

async function lockedInsideZip(buf: Buffer, depth: number, budget: Budget): Promise<boolean> {
  if (hasEncryptedEntry(buf)) return true;
  const archives = archivesIn(buf, budget);
  const files = archives.flatMap(({ entries }) => entries.map((entry) => packedEntry(buf, entry)).filter((file) => file !== null));
  // A ZIP file (not: a program or document with one inside) is one archive, and names all it holds.
  if (isZip(buf) && (archives.length !== 1 || hasUnlistedEntry(buf, archives, files))) throw new Refused("odd-packing");
  if (files.length > 0 && depth >= MAX_DEPTH) throw new Refused("too-much");
  if (files.some((file) => !file.agrees)) await budget.scanAgain(rewrittenZip(files));
  for (const file of files) {
    if (await isLocked(await unpack(file, budget), depth + 1, budget)) return true;
  }
  return false;
}

/* ---------- Office files ---------- */

const utf16 = (name: string) => Buffer.from(name, "utf16le");
/** A new Office file saved with a password; an old one encrypted with the newer methods. */
const OLE_LOCKED_STREAMS = [utf16("EncryptedPackage"), utf16("EncryptedSummary")];
/** Old Word files, by the first two numbers of their main stream: Word 97 and later, and Word 6 and 95. */
const WORD_VERSIONS = new Map([
  [0xa5ec, new Set([0x00c0, 0x00c1, 0x00c2, 0x00d9, 0x0101, 0x010c, 0x0112])],
  [0xa5dc, new Set([0x0065, 0x0066, 0x0067, 0x0068, 0x0069])]
]);
const WORD_ENCRYPTED = 0x0100;
/** Old Excel files are a row of records: a type, a length, the data. */
const EXCEL_START = 0x0809;
const EXCEL_VERSIONS = new Set([0x0500, 0x0600]);
const EXCEL_WORKBOOK = 0x0005;
const EXCEL_FILE_PASS = 0x002f;
/** The password's record is among the first ones. */
const EXCEL_RECORDS = 8;
const OLE_SECTOR = 512;
const STREAM_START = 32;

const isLockedWord = (buf: Buffer, at: number) =>
  WORD_VERSIONS.get(buf.readUInt16LE(at))?.has(buf.readUInt16LE(at + 2)) === true && (buf.readUInt16LE(at + 10) & WORD_ENCRYPTED) !== 0;

function isLockedExcel(buf: Buffer, start: number): boolean {
  if (buf.readUInt16LE(start) !== EXCEL_START || !EXCEL_VERSIONS.has(buf.readUInt16LE(start + 4)) || buf.readUInt16LE(start + 6) !== EXCEL_WORKBOOK) return false;
  let at = start;
  for (let n = 0; n < EXCEL_RECORDS && at + 4 <= buf.length; n++) {
    if (buf.readUInt16LE(at) === EXCEL_FILE_PASS) return true;
    at += 4 + buf.readUInt16LE(at + 2);
  }
  return false;
}

export function isLockedOle(buf: Buffer): boolean {
  if (OLE_LOCKED_STREAMS.some((name) => buf.includes(name))) return true;
  // The main stream of an old file starts at a sector: read each sector's first bytes.
  for (let at = OLE_SECTOR; at + STREAM_START <= buf.length; at += OLE_SECTOR) {
    if (isLockedWord(buf, at) || isLockedExcel(buf, at)) return true;
  }
  return false;
}

const isPdf = (buf: Buffer) => buf.subarray(0, PDF_HEADER_WITHIN).includes(PDF_MAGIC);
/* ---------- All of them ---------- */

const isOle = (buf: Buffer) => buf.subarray(0, OLE_MAGIC.length).equals(OLE_MAGIC);

async function isLocked(buf: Buffer, depth: number, budget: Budget): Promise<boolean> {
  // Between two files, other requests get their turn.
  await nextTurn();
  if (Date.now() > budget.until) throw new Refused("too-much");
  if (isOle(buf) && isLockedOle(buf)) return true;
  if (isPdf(buf)) {
    if (buf.length > MAX_PDF_BYTES) throw new Refused("too-much");
    if (isLockedPdf(buf)) return true;
  }
  // Whatever its first bytes are: programs find a ZIP by its end.
  return buf.length >= 22 && lockedInsideZip(buf, depth, budget);
}

let running = 0;
const waiting: Array<() => void> = [];

/** Runs `work` when fewer than AT_ONCE others are running. */
async function inTurn<T>(work: () => Promise<T>): Promise<T> {
  // A finishing one hands its place over, so `running` stays as it is.
  if (running >= AT_ONCE) await new Promise<void>((go) => waiting.push(go));
  else running += 1;
  try {
    return await work();
  } finally {
    const next = waiting.shift();
    if (next) next();
    else running -= 1;
  }
}

/** Why the scanner cannot look inside this upload, or null when it can. Throws only what `scanAgain` throws. */
export const findUnreadablePart = (buffer: Buffer, scanAgain: ScanAgain): Promise<UnreadableReason | null> => inTurn(() => check(buffer, scanAgain));

async function check(buffer: Buffer, scanAgain: ScanAgain): Promise<UnreadableReason | null> {
  const budget: Budget = { entries: 0, declared: 0, unpacked: 0, until: Date.now() + DEADLINE_MS, scanAgain };
  if (OTHER_ARCHIVES.some((magic) => buffer.subarray(0, magic.length).equals(magic))) return "odd-packing";
  try {
    return (await isLocked(buffer, 0, budget)) ? "locked" : null;
  } catch (error) {
    if (error instanceof Refused) return error.reason;
    throw error;
  }
}
