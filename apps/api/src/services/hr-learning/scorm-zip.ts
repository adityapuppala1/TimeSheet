/**
 * Reads the zip of a course package WITHOUT unpacking it: a list of what is inside, checked at the import, and one entry at a time in
 * memory with a fixed limit. Nothing is ever written to a path that comes from the package.
 *
 * REFUSED AT THE IMPORT: names that leave the package or that Windows reads differently, links, passwords, other compression than the usual
 * one, two entries with one name, entries that lie on top of each other, programs, too many or too large files, too much compression, and
 * an entry whose real size or checksum is not the one it states. The rules hold for the entries as they really are, never as announced.
 */
import { crc32, inflateRaw } from "node:zlib";
import { promisify } from "node:util";
import { AppError } from "../../middleware/error.js";

export const SCORM_MAX_ENTRIES = 5_000;
export const SCORM_MAX_ENTRY_BYTES = 25 * 1024 * 1024;
export const SCORM_MAX_TOTAL_BYTES = 200 * 1024 * 1024;
/** Real course text reaches about 20 to 1. A few small files may do more. */
const MAX_RATIO = 200;
const RATIO_FROM_BYTES = 1024 * 1024;
const NAME_MAX = 300;

const EOCD = 0x06054b50;
const CENTRAL = 0x02014b50;
const LOCAL = 0x04034b50;
const inflate = promisify(inflateRaw);

/** Where an entry lies: [name, method, offset of its data, packed size, real size]. */
export type ScormEntry = readonly [name: string, method: 0 | 8, offset: number, packed: number, size: number];

const refused = (why: string) => new AppError(422, `This package can't be used: ${why}`, { code: "HR_LEARNING_PACKAGE_INVALID" });
const BROKEN = "the file is damaged or is not a zip file.";

/** What a server or a computer would run. JavaScript is what a package is made of, and stays on the separate address. */
const PROGRAMS = new Set("exe dll com bat cmd msi msix msp scr pif cpl ps1 psm1 vbs vbe wsf wsh hta lnk reg inf sys drv jar class apk ipa app dmg pkg deb rpm sh bash zsh run bin elf so dylib php phtml phar jsp jspx asp aspx ashx cer cgi pl py rb htaccess swf iso img vhd".split(" "));
const RESERVED = /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i;

export function badScormName(name: string): boolean {
  if (name === "" || name.length > NAME_MAX || /[\p{Cc}\\:*?"<>|]/u.test(name) || name.startsWith("/")) return true;
  const steps = name.replace(/\/$/, "").split("/");
  return steps.some((s) => s === "" || s === "." || s === ".." || /[. ]$/.test(s) || RESERVED.test(s));
}
export function isScormProgram(name: string): boolean {
  const last = name.slice(name.lastIndexOf("/") + 1).toLowerCase();
  // "a.php.txt" too: some servers run it. "htaccess" has no name before its dot.
  return last.split(".").slice(1).some((ext, i, all) => PROGRAMS.has(ext) && (i === all.length - 1 || /^(php|phtml|phar|jsp|asp|aspx|cgi)$/.test(ext)));
}
const runs = (bytes: Buffer) => bytes.length > 4 && ((bytes[0] === 0x4d && bytes[1] === 0x5a) || bytes.readUInt32BE(0) === 0x7f454c46 || (bytes[0] === 0x23 && bytes[1] === 0x21));

function endOfZip(zip: Buffer): number {
  const from = Math.max(0, zip.length - 22 - 65_535);
  for (let at = zip.length - 22; at >= from; at -= 1) if (zip.readUInt32LE(at) === EOCD && at + 22 + zip.readUInt16LE(at + 20) === zip.length) return at;
  throw refused(BROKEN);
}

interface Listed {
  entry: ScormEntry;
  crc: number;
  /** Of its header and data, to find entries that share bytes. */
  from: number;
  to: number;
}
/** The entry's own header, which must say the same as the list. Gives where its data starts. */
function dataStart(zip: Buffer, local: number, centralFrom: number, rawName: Buffer, method: number): number {
  if (local + 30 > centralFrom || zip.readUInt32LE(local) !== LOCAL) throw refused(BROKEN);
  const nameLength = zip.readUInt16LE(local + 26);
  // Two names for one entry: a scanner reads one, we would serve the other.
  if (!zip.subarray(local + 30, local + 30 + nameLength).equals(rawName) || zip.readUInt16LE(local + 8) !== method) throw refused(BROKEN);
  return local + 30 + nameLength + zip.readUInt16LE(local + 28);
}
function readEntry(zip: Buffer, at: number, centralFrom: number): { next: number; listed: Listed | null } {
  if (at + 46 > zip.length || zip.readUInt32LE(at) !== CENTRAL) throw refused(BROKEN);
  const [flags, method, crc, packed, size] = [zip.readUInt16LE(at + 8), zip.readUInt16LE(at + 10), zip.readUInt32LE(at + 16), zip.readUInt32LE(at + 20), zip.readUInt32LE(at + 24)];
  const [nameLength, extra, comment] = [zip.readUInt16LE(at + 28), zip.readUInt16LE(at + 30), zip.readUInt16LE(at + 32)];
  const [attributes, local] = [zip.readUInt32LE(at + 38), zip.readUInt32LE(at + 42)];
  const rawName = zip.subarray(at + 46, at + 46 + nameLength);
  const name = rawName.toString("utf8");
  const next = at + 46 + nameLength + extra + comment;
  if ([packed, size, local].includes(0xffffffff)) throw refused("it uses the format for very large zip files.");
  if (badScormName(name)) throw refused("a file in it has a name or a path that is not allowed.");
  if ((flags & 0x41) !== 0) throw refused("it is protected with a password.");
  const fileType = (attributes >>> 16) & 0xf000;
  if (fileType !== 0 && fileType !== 0x8000 && fileType !== 0x4000) throw refused("it holds a link to another place.");
  if (method !== 0 && method !== 8) throw refused("it uses a compression that is not supported. Export it again as a normal zip file.");
  const offset = dataStart(zip, local, centralFrom, rawName, method);
  if (offset + packed > centralFrom || (method === 0 && packed !== size)) throw refused(BROKEN);
  if (name.endsWith("/")) {
    if (size !== 0) throw refused(BROKEN);
    return { next, listed: null };
  }
  if (isScormProgram(name)) throw refused("it holds a program or a server script.");
  if (size > SCORM_MAX_ENTRY_BYTES) throw refused(`a file in it is larger than ${SCORM_MAX_ENTRY_BYTES / 1024 / 1024} MB.`);
  return { next, listed: { entry: [name, method, offset, packed, size], crc, from: local, to: offset + packed } };
}

/** One entry, unpacked in memory. More bytes than it states: refused, before they are all there. */
export async function openScormEntry([, method, , , size]: ScormEntry, packed: Buffer): Promise<Buffer> {
  if (method === 0) return packed;
  try {
    const bytes = await inflate(packed, { maxOutputLength: Math.max(1, size) });
    if (bytes.length === size) return bytes;
  } catch {
    // Too long, or damaged: the same answer.
  }
  throw refused(BROKEN);
}

function assertListed(all: readonly Listed[]): void {
  if (new Set(all.map((l) => l.entry[0].normalize("NFC").toLowerCase())).size !== all.length) throw refused("two files in it have the same name.");
  const total = all.reduce((sum, l) => sum + l.entry[4], 0);
  if (total > SCORM_MAX_TOTAL_BYTES) throw refused(`it is larger than ${SCORM_MAX_TOTAL_BYTES / 1024 / 1024} MB when it is unpacked.`);
  const byPlace = [...all].sort((a, b) => a.from - b.from);
  if (byPlace.some((l, i) => i > 0 && l.from < byPlace[i - 1]!.to)) throw refused(BROKEN);
}
/** The list of a checked package. Every entry is unpacked once to see what it really is, one at a time, and dropped. */
export async function readScormZip(zip: Buffer): Promise<ScormEntry[]> {
  if (zip.length < 22 || zip.readUInt32LE(0) !== LOCAL) throw refused(BROKEN);
  const end = endOfZip(zip);
  const [count, centralSize, centralFrom] = [zip.readUInt16LE(end + 10), zip.readUInt32LE(end + 12), zip.readUInt32LE(end + 16)];
  if (zip.readUInt16LE(end + 4) !== 0 || zip.readUInt16LE(end + 8) !== count || count === 0xffff || centralFrom + centralSize !== end) throw refused(BROKEN);
  if (count > SCORM_MAX_ENTRIES) throw refused(`it holds more than ${SCORM_MAX_ENTRIES} files.`);
  const all: Listed[] = [];
  let at = centralFrom;
  for (let i = 0; i < count; i += 1) {
    const { next, listed } = readEntry(zip, at, centralFrom);
    if (listed) all.push(listed);
    at = next;
  }
  if (at !== end) throw refused(BROKEN);
  assertListed(all);
  for (const { entry, crc } of all) {
    const [, , offset, packed, size] = entry;
    if (size > RATIO_FROM_BYTES && size > packed * MAX_RATIO) throw refused("a file in it is packed far too tightly.");
    const bytes = await openScormEntry(entry, zip.subarray(offset, offset + packed));
    if (crc32(bytes) !== crc) throw refused(BROKEN);
    if (runs(bytes)) throw refused("it holds a program or a server script.");
  }
  return all.map((l) => l.entry);
}

export function findScormEntry(entries: readonly ScormEntry[], name: string): ScormEntry | null {
  const exact = entries.find((e) => e[0] === name);
  if (exact) return exact;
  // Packages made on Windows mix upper and lower case. The names are unique without it (readScormZip).
  const loose = name.normalize("NFC").toLowerCase();
  return entries.find((e) => e[0].normalize("NFC").toLowerCase() === loose) ?? null;
}
