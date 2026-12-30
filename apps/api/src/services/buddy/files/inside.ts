/**
 * Looks into documents and archives for what the virus scanner answers "OK" to without having seen it, and for what is never sent: files with a
 * password, macros, programs and scripts in an archive, and archives that are built so that two programs find different things in them.
 *
 * upload-lock-check.ts does part of this for small uploads that are whole in memory. Here a file can have 250 MB, so it is read where its structure
 * says, and only a document or archive INSIDE an archive is opened in memory, up to NESTED_MAX. "Not sure" is a refusal.
 */
import { constants, createInflateRaw, inflateRaw, type InputType, type ZlibOptions } from "node:zlib";
import { pipeline } from "node:stream/promises";
import { promisify } from "node:util";
import { BUDDY_FILE_LIMITS, buddyFileEnding } from "@timesheet/shared";
import { isLockedPdf, mentionsEncryption } from "../../pdf-lock.js";
import { isLockedOle } from "../../upload-lock-check.js";
import { bufferSource, gather, type ByteSource } from "./blob.js";
import { isShownAsNamed, startsWith, type Family } from "./content.js";
import { FileRefused } from "./refusal.js";

const inflate = promisify<InputType, ZlibOptions, Buffer>(inflateRaw);
const MB = 1024 * 1024;
/** Within what the scanner is set to look at (docker-compose.yml): past it, it stops. */
const ENTRY_MAX = BUDDY_FILE_LIMITS.checkedMbMax * MB;
const TOTAL_MAX = 900 * MB;
const ENTRIES_MAX = 10_000;
const DIRECTORY_MAX = 4 * MB;
/** A document or archive inside an archive, opened in memory; all of them together; and how deep. */
const NESTED_MAX = 32 * MB;
const NESTED_TOTAL_MAX = 160 * MB;
const DEPTH_MAX = 4;
/** Up to this size a PDF with a mark of encryption is read as a whole, to see whether it opens without a password. */
const PDF_WHOLE_MAX = 8 * MB;

export interface LookInside {
  allowMacros: boolean;
  /** Gives rewritten bytes to the virus scanner; throws when it finds something. */
  scanAgain: (bytes: AsyncIterable<Buffer>) => Promise<void>;
}
interface Look extends LookInside {
  entries: number;
  declared: number;
  nested: number;
}

/** `ending`: of the name, in small letters. */
export async function assertNothingHidden(source: ByteSource, family: Family, ending: string, options: LookInside): Promise<void> {
  const look: Look = { ...options, entries: 0, declared: 0, nested: 0 };
  if (family === "ZIP") return lookInZip(source, ending, 0, look);
  // An archive behind a film or a document: programs find it by its end, and what is in it was not looked at.
  if (await findEnd(source).then((end) => end !== null, () => true)) throw new FileRefused("ODD");
  if (family === "OLE") return lookInOle(source, ending, look);
  if (family === "PDF") return lookInPdf(source);
}

/* ---------- ZIP ---------- */

const LOCAL = 0x04034b50;
const CENTRAL = 0x02014b50;
const END = 0x06054b50;
const LOCAL_MAGIC = Buffer.from("PK\u0003\u0004", "latin1");
const END_MAGIC = Buffer.from("PK\u0005\u0006", "latin1");
const END_SIZE = 22;
const COMMENT_MAX = 0xffff;
const ENCRYPTED = 0x1;
const STORED = 0;
const DEFLATED = 8;
const UNKNOWN = 0xffffffff;

interface End {
  at: number;
  entries: number;
  directory: number;
  size: number;
}
interface Entry {
  name: string;
  /** As it is written: programs read letters outside of ASCII differently. */
  label: Buffer;
  flags: number;
  method: number;
  crc: number;
  packed: number;
  size: number;
  header: number;
  /** Where its bytes begin. */
  from: number;
}

/** Control characters, and what makes a drive or a hidden second stream out of a name on Windows. No program that packs files writes them. */
const isBadInName = (byte: number): boolean => byte < 0x20 || byte === 0x7f || byte === 0x3a;
const UNICODE_NAME = 0x7075;
const isOdd = ({ name, label, method, packed, size }: Pick<Entry, "name" | "label" | "method" | "packed" | "size">): boolean =>
  label.some(isBadInName) || (method === STORED && packed !== size) || segmentsOf(name).some((segment) => bareLength(segment) === 0);
/** Without the dots, blanks and zeros at its end, which some systems leave out. Step by step: an archive can name an entry with 64 KB of dots. */
function bareLength(segment: string): number {
  let end = segment.length;
  while (end > 0 && /[\s.\0]/.test(segment[end - 1])) end -= 1;
  return end;
}
/** The folders and the name at the end. "./" at the beginning and "/" behind a folder are common and say nothing. One that is empty or only dots leads elsewhere: Windows makes
 *  "a.bat" of "a.bat/." and of "a.bat/x/..". */
function segmentsOf(name: string): string[] {
  if (name === "./") return [];
  return name.replace(/^\.\//, "").replace(/\/$/, "").split(/[\\/]/);
}
/** The fields behind a name. One of them can give the entry another name, which some programs show and others don't. */
function assertExtra(extra: Buffer, label: Buffer): void {
  // Fewer than four bytes at the end are room that some programs leave.
  for (let at = 0; at + 4 <= extra.length; ) {
    const end = at + 4 + extra.readUInt16LE(at + 2);
    if (end > extra.length) throw new FileRefused("ODD");
    // A version and a checksum stand before the name.
    if (extra.readUInt16LE(at) === UNICODE_NAME && !extra.subarray(at + 9, end).equals(label)) throw new FileRefused("ODD");
    at = end;
  }
}

/** The end record, which is the last thing in the file. null: there is none. */
async function findEnd(source: ByteSource): Promise<End | null> {
  const start = Math.max(0, source.size - END_SIZE - COMMENT_MAX);
  const tail = await source.at(start, source.size - start);
  for (let at = tail.lastIndexOf(END_MAGIC); at !== -1; at = at === 0 ? -1 : tail.lastIndexOf(END_MAGIC, at - 1)) {
    if (at + END_SIZE > tail.length || at + END_SIZE + tail.readUInt16LE(at + 20) !== tail.length) continue;
    return { at: start + at, entries: tail.readUInt16LE(at + 10), size: tail.readUInt32LE(at + 12), directory: tail.readUInt32LE(at + 16) };
  }
  return null;
}

/** One archive that begins at the first byte and names everything it holds, in the plain old form: no program reads that differently. */
async function readEntries(source: ByteSource, look: Look): Promise<Entry[]> {
  const end = await findEnd(source);
  if (!end || end.entries === 0xffff || end.size === UNKNOWN || end.directory === UNKNOWN || end.directory + end.size !== end.at) throw new FileRefused("ODD");
  if (end.size > DIRECTORY_MAX) throw new FileRefused("TOO_MUCH");
  const directory = await source.at(end.directory, end.size);
  const entries: Entry[] = [];
  for (let at = 0; at < directory.length; ) {
    if (at + 46 > directory.length || directory.readUInt32LE(at) !== CENTRAL) throw new FileRefused("ODD");
    const nameLength = directory.readUInt16LE(at + 28);
    const label = directory.subarray(at + 46, at + 46 + nameLength);
    const entry = {
      name: label.toString("utf8"),
      label,
      flags: directory.readUInt16LE(at + 8),
      method: directory.readUInt16LE(at + 10),
      crc: directory.readUInt32LE(at + 16),
      packed: directory.readUInt32LE(at + 20),
      size: directory.readUInt32LE(at + 24),
      header: directory.readUInt32LE(at + 42),
      from: 0
    };
    if ((entry.flags & ENCRYPTED) !== 0) throw new FileRefused("LOCKED");
    if ([entry.packed, entry.size, entry.header].includes(UNKNOWN) || (entry.method !== STORED && entry.method !== DEFLATED)) throw new FileRefused("ODD");
    if (isOdd(entry)) throw new FileRefused("ODD");
    assertExtra(directory.subarray(at + 46 + nameLength, at + 46 + nameLength + directory.readUInt16LE(at + 30)), label);
    look.entries += 1;
    look.declared += entry.size;
    if (look.entries > ENTRIES_MAX || entry.size > ENTRY_MAX || look.declared > TOTAL_MAX) throw new FileRefused("TOO_MUCH");
    entries.push(entry);
    at += 46 + nameLength + directory.readUInt16LE(at + 30) + directory.readUInt16LE(at + 32);
  }
  if (entries.length !== end.entries) throw new FileRefused("ODD");
  await placeEntries(source, entries, end.directory);
  return entries;
}

const isPlaced = new WeakMap<Entry[], boolean>();
/** Whether each header says the same as the directory. */
const agrees = (entries: Entry[]): boolean => isPlaced.get(entries) === true;

/** Finds where each entry's bytes are, and that it has the same name there. Entries that lie on each other, or bytes between them that hold a file nobody names, are refused. */
async function placeEntries(source: ByteSource, entries: Entry[], directory: number): Promise<void> {
  let at = 0;
  let same = true;
  for (const entry of [...entries].sort((a, b) => a.header - b.header)) {
    await assertGap(source, at, entry.header);
    const header = await source.at(entry.header, 30);
    if (header.length < 30 || header.readUInt32LE(0) !== LOCAL) throw new FileRefused("ODD");
    if ((header.readUInt16LE(6) & ENCRYPTED) !== 0) throw new FileRefused("LOCKED");
    const [nameLength, extraLength] = [header.readUInt16LE(26), header.readUInt16LE(28)];
    const behind = await source.at(entry.header + 30, nameLength + extraLength);
    if (!behind.subarray(0, nameLength).equals(entry.label)) throw new FileRefused("ODD");
    assertExtra(behind.subarray(nameLength), entry.label);
    entry.from = entry.header + 30 + nameLength + extraLength;
    at = entry.from + entry.packed;
    if (at > directory) throw new FileRefused("ODD");
    same &&= header.readUInt16LE(8) === entry.method && header.readUInt32LE(18) === entry.packed && header.readUInt32LE(22) === entry.size;
  }
  await assertGap(source, at, directory);
  isPlaced.set(entries, same);
}
/** Room for the sizes some programs write behind an entry, and a little more. */
const GAP_MAX = 64 * 1024;
async function assertGap(source: ByteSource, from: number, to: number): Promise<void> {
  if (from === to) return;
  if (from > to || to - from > GAP_MAX || (await source.at(from, to - from)).includes(LOCAL_MAGIC)) throw new FileRefused("ODD");
}

/** The same packed bytes with headers that say what the directory says: programs go by the directory, the scanner by the headers. */
async function* rewritten(source: ByteSource, entries: readonly Entry[]): AsyncGenerator<Buffer> {
  const directory: Buffer[] = [];
  let offset = 0;
  for (const [n, entry] of entries.entries()) {
    const name = Buffer.from(`file-${n}`);
    const fields = Buffer.alloc(22);
    fields.writeUInt16LE(entry.method, 0);
    fields.writeUInt32LE(entry.crc, 6);
    fields.writeUInt32LE(entry.packed, 10);
    fields.writeUInt32LE(entry.size, 14);
    fields.writeUInt16LE(name.length, 18);
    const local = Buffer.alloc(8);
    local.writeUInt32LE(LOCAL, 0);
    local.writeUInt16LE(20, 4);
    yield Buffer.concat([local, fields, name]);
    for (let at = 0; at < entry.packed; at += MB) yield await source.at(entry.from + at, Math.min(MB, entry.packed - at));
    const central = Buffer.alloc(10);
    central.writeUInt32LE(CENTRAL, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    const rest = Buffer.alloc(14);
    rest.writeUInt32LE(offset, 10);
    directory.push(central, fields, rest, name);
    offset += 30 + name.length + entry.packed;
  }
  const end = Buffer.alloc(END_SIZE);
  end.writeUInt32LE(END, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directory.reduce((sum, part) => sum + part.length, 0), 12);
  end.writeUInt32LE(offset, 16);
  yield Buffer.concat([...directory, end]);
}

async function unpack(source: ByteSource, entry: Entry, most: number): Promise<Buffer> {
  if (entry.size > most || entry.packed > most) throw new FileRefused("TOO_MUCH");
  const packed = await source.at(entry.from, entry.packed);
  if (entry.method === STORED) return packed;
  const opened = await inflate(packed, { finishFlush: constants.Z_SYNC_FLUSH, maxOutputLength: Math.max(1, entry.size) }).catch(() => null);
  if (opened?.length !== entry.size) throw new FileRefused("ODD");
  return opened;
}
const HEAD = 4096;
const TAIL = END_SIZE + COMMENT_MAX;
/** The first bytes of an entry, and the last ones, where an archive has its end record. All of it is unpacked for this, and forgotten piece by piece: one that opens to another size than it says is refused, because the limits
 *  go by what it says. */
async function endsOf(source: ByteSource, entry: Entry): Promise<{ head: Buffer; tail: Buffer }> {
  if (entry.method === STORED) {
    const length = Math.min(TAIL, entry.packed);
    return { head: await source.at(entry.from, Math.min(HEAD, entry.packed)), tail: await source.at(entry.from + entry.packed - length, length) };
  }
  const packed = async function* () {
    for (let at = 0; at < entry.packed; at += MB) yield await source.at(entry.from + at, Math.min(MB, entry.packed - at));
  };
  const head: Buffer[] = [];
  const tail: Buffer[] = [];
  let [kept, size, held] = [0, 0, 0];
  await pipeline(packed, createInflateRaw(), async (opened: AsyncIterable<Buffer>) => {
    for await (const piece of opened) {
      size += piece.length;
      if (size > entry.size) throw new FileRefused("ODD");
      if (kept < HEAD) head.push(Buffer.from(piece.subarray(0, HEAD - kept)));
      kept += piece.length;
      tail.push(piece);
      held += piece.length;
      while (held - tail[0].length >= TAIL) held -= tail.shift()!.length;
    }
  }).catch((error: unknown) => {
    // A block that can't be read is no fault of the archive.
    if (error instanceof FileRefused || !String((error as NodeJS.ErrnoException).code).startsWith("Z_")) throw error;
    throw new FileRefused("ODD");
  });
  if (size !== entry.size) throw new FileRefused("ODD");
  return { head: Buffer.concat(head), tail: Buffer.concat(tail).subarray(-TAIL) };
}

/* ---------- What is in it ---------- */

/** Programs, scripts, pages, shortcuts, disk images and settings that a double click runs or opens. */
const RUNS = new Set(
  (
    "exe dll com scr pif msi msix appx msp mst cpl ocx sys drv bat cmd ps1 psm1 psd1 ps1xml vb vbs vbe js jse mjs cjs ws wsf wsh wsc sct hta html htm xhtml shtml mht mhtml svg svgz jar class jnlp apk aab ipa app deb rpm pkg dmg iso img vhd vhdx vmdk wim " +
    "lnk url desktop webloc scf inf reg chm hlp sh bash zsh csh ksh fish py pyc pyw pyz rb pl php phtml asp aspx jsp command tool action workflow so dylib elf run gadget application appref-ms msc library-ms settingcontent-ms search-ms searchconnector-ms xll xla xlam ppa ppam wll one rdp diagcab theme"
  ).split(" ")
);
/** Other archives: the scanner opens most of them, but nobody looks here for locked ones among them. */
const PACKED = new Set("rar 7z tar gz tgz bz2 tbz xz txz zst lz lzh lha cab ace arj z zipx".split(" "));
const PACKED_MAGIC = [Buffer.from("Rar!\u001a\u0007", "latin1"), Buffer.from("377abcaf271c", "hex"), Buffer.from("fd377a585a00", "hex"), Buffer.from("1f8b08", "hex"), Buffer.from("MSCF\u0000", "latin1")];
const PROGRAM_MAGIC = ["7f454c46", "feedface", "feedfacf", "cefaedfe", "cffaedfe", "cafebabe", "4c0000000114020000"].map((hex) => Buffer.from(hex, "hex"));
const isProgram = (head: Buffer): boolean => PROGRAM_MAGIC.some((magic) => startsWith(head, magic)) || head.toString("latin1", 0, 2) === "#!" || (head.toString("latin1", 0, 2) === "MZ" && head.includes(0));

const OFFICE: Readonly<Record<string, RegExp>> = { docx: /^word\//, dotx: /^word\//, docm: /^word\//, xlsx: /^xl\//, xltx: /^xl\//, xlsm: /^xl\//, xlsb: /^xl\//, pptx: /^ppt\//, potx: /^ppt\//, ppsx: /^ppt\//, pptm: /^ppt\// };
const OPEN_DOCUMENT: Readonly<Record<string, string>> = { odt: "application/vnd.oasis.opendocument.text", ods: "application/vnd.oasis.opendocument.spreadsheet", odp: "application/vnd.oasis.opendocument.presentation" };
const isMacro = (name: string): boolean => /(?:^|\/)(?:vbaproject\.bin|vbadata\.xml)$|(?:^|\/)macrosheets\/|^(?:basic|scripts)\//i.test(name);
/** As Windows reads it: without dots and blanks at the end. */
function endingIn(name: string): string {
  const last = segmentsOf(name).at(-1) ?? "";
  return buddyFileEnding(`_${last.slice(0, bareLength(last))}`);
}
/** "._report.docx" of a Mac and "~$report.docx" of Word: small files beside a document, with its name and without its content. */
const isBeside = (name: string): boolean => /^(?:\._|~\$)/.test(segmentsOf(name).at(-1) ?? "");

async function assertDocumentKind(source: ByteSource, entries: readonly Entry[], ending: string): Promise<void> {
  const inDocument = OFFICE[ending];
  if (inDocument && !(entries.some((e) => e.name === "[Content_Types].xml") && entries.some((e) => inDocument.test(e.name)))) throw new FileRefused("NOT_AS_NAMED");
  const type = OPEN_DOCUMENT[ending];
  if (type === undefined) return;
  const said = entries.find((e) => e.name === "mimetype");
  if (!said || (await unpack(source, said, 1024)).toString("latin1").trim() !== type) throw new FileRefused("NOT_AS_NAMED");
}

async function lookInZip(source: ByteSource, ending: string, depth: number, look: Look): Promise<void> {
  if (depth > DEPTH_MAX) throw new FileRefused("TOO_MUCH");
  const entries = await readEntries(source, look);
  await assertDocumentKind(source, entries, ending);
  if (!look.allowMacros && entries.some((e) => isMacro(e.name))) throw new FileRefused("MACROS");
  const isDocument = entries.some((e) => e.name === "[Content_Types].xml") || entries.some((e) => e.name === "mimetype");
  for (const entry of entries) {
    if (entry.name.endsWith("/") && entry.size === 0) continue;
    const kind = endingIn(entry.name);
    // Documents hold pictures as SVG, and show them as pictures.
    if (RUNS.has(kind) && !(isDocument && kind === "svg")) throw new FileRefused("PROGRAM_INSIDE");
    if (PACKED.has(kind)) throw new FileRefused("ODD");
    await lookAtEntry(source, entry, kind, depth, look);
  }
  if (!agrees(entries)) await look.scanAgain(rewritten(source, entries));
}

const MANIFEST = "META-INF/manifest.xml";
/** Before it is opened in memory. */
function addNested(entry: Entry, look: Look): void {
  look.nested += entry.size;
  if (look.nested > NESTED_TOTAL_MAX) throw new FileRefused("TOO_MUCH");
}
/** An archive with bytes in front of it: programs find it by its end record, and what is in it was not looked at. */
async function assertNoArchiveBehind(entry: Entry, kind: string, { head, tail }: { head: Buffer; tail: Buffer }): Promise<void> {
  if (entry.size === 0) return;
  if ((Object.hasOwn(OFFICE, kind) || Object.hasOwn(OPEN_DOCUMENT, kind)) && !isBeside(entry.name)) throw new FileRefused("ODD");
  if (!isShownAsNamed(head, kind) && (await findEnd(bufferSource(tail))) !== null) throw new FileRefused("ODD");
}
/** `kind`: the ending of its name. */
async function lookAtEntry(source: ByteSource, entry: Entry, kind: string, depth: number, look: Look): Promise<void> {
  if (entry.packed === 0) {
    if (entry.size !== 0) throw new FileRefused("ODD");
    return;
  }
  const ends = await endsOf(source, entry);
  const { head } = ends;
  if (entry.name === MANIFEST) {
    addNested(entry, look);
    if ((await unpack(source, entry, NESTED_MAX)).includes("encryption-data")) throw new FileRefused("LOCKED");
  }
  if (isProgram(head)) throw new FileRefused("PROGRAM_INSIDE");
  if (PACKED_MAGIC.some((magic) => startsWith(head, magic))) throw new FileRefused("ODD");
  const [isZip, isOle, isPdf] = [startsWith(head, LOCAL_MAGIC), startsWith(head, OLE_MAGIC), head.subarray(0, 1024).includes("%PDF-")];
  // An Office file with a password is an old one around it: that is said first, below.
  if (!isZip && !isOle) await assertNoArchiveBehind(entry, kind, ends);
  if (!isZip && !isOle && !isPdf) return;
  addNested(entry, look);
  const inner = bufferSource(await unpack(source, entry, NESTED_MAX));
  if (isZip) await lookInZip(inner, "", depth + 1, look);
  else if (isOle) {
    await lookInOle(inner, "", look);
    await assertNoArchiveBehind(entry, kind, ends);
  } else await lookInPdf(inner);
}

/* ---------- Old Office files ---------- */

const OLE_MAGIC = Buffer.from("d0cf11e0a1b11ae1", "hex");
const utf16 = (name: string) => Buffer.from(name, "utf16le");
/** The main stream of each kind. Installers and mails are built the same way and have none of them. */
const MAIN_STREAM: Readonly<Record<string, readonly Buffer[]>> = { doc: [utf16("WordDocument")], xls: [utf16("Workbook"), utf16("Book")], ppt: [utf16("PowerPoint Document")] };
const MACRO_STREAMS = [utf16("_VBA_PROJECT"), utf16("Macros\u0000")];
/** "This presentation has macros", in a PowerPoint file: a container, the record in it, and a number that is not 0. */
const SLIDE_MACROS = Buffer.from("1f00ff031400000002000004 0c000000".replaceAll(" ", ""), "hex");
const SHEET_RECORD = Buffer.from([0x85, 0x00]);

const OLE_WINDOW = MB;
/** Aligned to the sectors of the file, with the sector before and enough behind for a row of records. */
const OLE_BEFORE = 512;
const OLE_BEHIND = 64 * 1024;

async function lookInOle(source: ByteSource, ending: string, look: Look): Promise<void> {
  const wanted = MAIN_STREAM[ending];
  let isKind = wanted === undefined;
  for (let at = 0; at < source.size; at += OLE_WINDOW) {
    const from = Math.max(0, at - OLE_BEFORE);
    const window = await source.at(from, at - from + OLE_WINDOW + OLE_BEHIND);
    if (isLockedOle(window)) throw new FileRefused("LOCKED");
    if (!look.allowMacros && hasOldMacros(window)) throw new FileRefused("MACROS");
    isKind ||= wanted!.some((name) => window.includes(name));
  }
  if (!isKind) throw new FileRefused("NOT_AS_NAMED");
}
function hasOldMacros(window: Buffer): boolean {
  if (MACRO_STREAMS.some((name) => window.includes(name))) return true;
  for (let at = window.indexOf(SLIDE_MACROS); at !== -1; at = window.indexOf(SLIDE_MACROS, at + 1)) {
    const flag = at + SLIDE_MACROS.length + 4;
    if (flag + 4 <= window.length && window.readUInt32LE(flag) !== 0) return true;
  }
  // A sheet of Excel 4 macros: a sheet record of kind 1 whose lengths fit together.
  for (let at = window.indexOf(SHEET_RECORD); at !== -1 && at + 12 <= window.length; at = window.indexOf(SHEET_RECORD, at + 1)) {
    const letters = window[at + 10];
    const wide = window[at + 11];
    if (window[at + 9] === 1 && window[at + 8] <= 2 && wide <= 1 && letters > 0 && window.readUInt16LE(at + 2) === 8 + letters * (wide + 1)) return true;
  }
  return false;
}

/* ---------- PDF ---------- */

const PDF_OVERLAP = 64;
async function lookInPdf(source: ByteSource): Promise<void> {
  let before = Buffer.alloc(0);
  for await (const piece of source.all()) {
    if (mentionsEncryption(Buffer.concat([before, piece]))) {
      if (source.size > PDF_WHOLE_MAX || isLockedPdf(await gather(source.all()))) throw new FileRefused("LOCKED");
      return;
    }
    before = Buffer.from(piece.subarray(Math.max(0, piece.length - PDF_OVERLAP)));
  }
}
