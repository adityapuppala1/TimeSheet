/**
 * The zip of a bulk résumé upload, read in memory and never written out: its names are shown, never used as paths.
 *
 * WHAT IS REFUSED WHOLE, before anything is unpacked: ZIP64, a split or encrypted archive, a name with "..", an absolute path or a
 * drive, a link, more than HR_RESUME_BATCH_MAX files, entries that share bytes (the overlapping kind of bomb), and declared sizes past
 * the limits below. A zip inside the zip is one more file that is no résumé: it is never opened.
 * Declared sizes can lie, so unpacking stops at the declared size and at 5 MB, whichever is less. What comes out must match the
 * checksum the zip gives for it.
 */
import { promisify } from "node:util";
import { crc32, inflateRaw } from "node:zlib";
import { HR_RESUME_BATCH_MAX, HR_RESUME_MAX_BYTES } from "@timesheet/shared";
import { AppError } from "../../../middleware/error.js";
import { HrResumeRefusal, hrResumeTooLarge } from "../files.js";

const inflate = promisify<Buffer, { maxOutputLength: number }, Buffer>(inflateRaw);

const LOCAL = 0x04034b50;
const CENTRAL = 0x02014b50;
const END = 0x06054b50;
const END_SIZE = 22;
/** Folders and the files a Mac or Windows adds are not counted as résumés; this bounds them too. */
export const ZIP_MAX_ENTRIES = 500;
export const ZIP_MAX_UNPACKED = 150 * 1024 * 1024;
export const ZIP_MAX_RATIO = 100;
/** Small text compresses very well; the ratio only means something past this. */
const RATIO_FLOOR = 1024 * 1024;
const LINK = 0o120000;
const FILE_TYPE = 0o170000;

const refused = (message: string) => new AppError(422, message, { code: "HR_RESUME_ZIP_INVALID" });
const damaged = () => refused("This zip file is damaged, or is not a zip file. Make it again, or upload the files themselves.");
const tooBig = () => refused("The files in this zip are too large once unpacked. Make smaller zip files, or upload the files themselves.");
const unsafe = () => refused("This zip file holds names or links that are not safe to open. Make it again from a plain folder.");

export interface HrZipFile {
  /** The name alone, without folders. Text from outside: shown, never used as a path. */
  name: string;
  size: number;
  packed: number;
  method: number;
  crc: number;
  dataAt: number;
}
interface Entry extends HrZipFile {
  path: string;
  localAt: number;
  flags: number;
  mode: number;
}

function endOfDirectory(buf: Buffer): number {
  for (let at = buf.length - END_SIZE, stop = Math.max(0, at - 0xffff); at >= stop; at--) if (buf.readUInt32LE(at) === END) return at;
  throw damaged();
}

/** Where the entry's bytes start, by its own header, which must agree with the directory on the name's length. */
function dataStart(buf: Buffer, localAt: number, nameLength: number, limit: number): number {
  if (localAt + 30 > limit || buf.readUInt32LE(localAt) !== LOCAL || buf.readUInt16LE(localAt + 26) !== nameLength) throw damaged();
  return localAt + 30 + nameLength + buf.readUInt16LE(localAt + 28);
}

/** What is shown: no folders, no control or direction-changing characters. */
export function hrShownFileName(path: string): string {
  const name = path.split("/").at(-1)!.normalize("NFC").replaceAll(/[\p{Cc}\p{Cf}\p{Co}\p{Cs}\uFFFD]/gu, "").trim();
  return name.length <= 120 ? name : `${name.slice(0, 110)}...${name.slice(-7)}`;
}

function readEntry(buf: Buffer, at: number, end: number): { entry: Entry; next: number } {
  if (at + 46 > end || buf.readUInt32LE(at) !== CENTRAL) throw damaged();
  const nameLength = buf.readUInt16LE(at + 28);
  const next = at + 46 + nameLength + buf.readUInt16LE(at + 30) + buf.readUInt16LE(at + 32);
  if (next > end) throw damaged();
  // Old Windows tools write folders with a backslash.
  const path = buf.toString("utf8", at + 46, at + 46 + nameLength).replaceAll("\\", "/");
  const [packed, size, localAt] = [buf.readUInt32LE(at + 20), buf.readUInt32LE(at + 24), buf.readUInt32LE(at + 42)];
  if (packed === 0xffffffff || size === 0xffffffff || localAt === 0xffffffff) throw tooBig();
  const entry = { path, name: hrShownFileName(path), size, packed, localAt, method: buf.readUInt16LE(at + 10), crc: buf.readUInt32LE(at + 16), flags: buf.readUInt16LE(at + 8), mode: buf.readUInt16LE(at + 40), dataAt: dataStart(buf, localAt, nameLength, end) };
  return { entry, next };
}

const isFolder = (e: Entry) => e.path.endsWith("/");
/** What macOS and Windows put beside the files. */
const isClutter = (e: Entry) => /(?:^|\/)(?:__MACOSX\/|\.|Thumbs\.db$|desktop\.ini$)/i.test(e.path);
const isUnsafe = (e: Entry) => e.path.includes("\0") || e.path.startsWith("/") || /^[A-Za-z]:/.test(e.path) || e.path.split("/").includes("..") || (e.mode & FILE_TYPE) === LINK;
const outOfProportion = (size: number, packed: number) => size > RATIO_FLOOR && size > Math.max(packed, 1) * ZIP_MAX_RATIO;

function assertWithinLimits(entries: readonly Entry[], directoryAt: number): void {
  if (entries.some((e) => (e.flags & 1) !== 0)) throw refused("This zip file is protected by a password. Make it again without one.");
  if (entries.some(isUnsafe)) throw unsafe();
  const total = entries.reduce((sum, e) => sum + e.size, 0);
  const packed = entries.reduce((sum, e) => sum + e.packed, 0);
  if (total > ZIP_MAX_UNPACKED || outOfProportion(total, packed) || entries.some((e) => outOfProportion(e.size, e.packed))) throw tooBig();
  let free = 0;
  for (const e of [...entries].sort((a, b) => a.localAt - b.localAt)) {
    if (e.localAt < free || e.dataAt + e.packed > directoryAt) throw damaged();
    free = e.dataAt + e.packed;
  }
}

/** The files somebody meant to send, in the zip's order. Nothing is unpacked here. */
export function listHrResumeZip(buf: Buffer): HrZipFile[] {
  if (buf.length < END_SIZE || (buf.readUInt32LE(0) !== LOCAL && buf.readUInt32LE(0) !== END)) throw damaged();
  const end = endOfDirectory(buf);
  const [disk, startDisk, here, count] = [4, 6, 8, 10].map((offset) => buf.readUInt16LE(end + offset));
  const [size, start] = [buf.readUInt32LE(end + 12), buf.readUInt32LE(end + 16)];
  if (count === 0xffff || size === 0xffffffff || start === 0xffffffff || count > ZIP_MAX_ENTRIES) throw refused(`This zip file holds too many files. Put up to ${HR_RESUME_BATCH_MAX} résumés in it.`);
  if (disk !== 0 || startDisk !== 0 || here !== count || start + size > end) throw damaged();
  const entries: Entry[] = [];
  for (let at = start, n = 0; n < count; n++) {
    const { entry, next } = readEntry(buf, at, end);
    entries.push(entry);
    at = next;
  }
  assertWithinLimits(entries, start);
  const files = entries.filter((e) => !isFolder(e) && !isClutter(e));
  if (files.length === 0) throw refused("There are no files in this zip.");
  if (files.length > HR_RESUME_BATCH_MAX) throw refused(`This zip file holds ${files.length} files. Send up to ${HR_RESUME_BATCH_MAX} at a time.`);
  return files.map(({ name, size: unpacked, packed, method, crc, dataAt }) => ({ name, size: unpacked, packed, method, crc, dataAt }));
}

/** One file's bytes: a copy, so the zip can be wiped. */
export async function unpackHrResume(buf: Buffer, file: HrZipFile): Promise<Buffer> {
  const broken = () => new HrResumeRefusal(422, "This file is damaged in the zip.", "HR_RESUME_INVALID", "DAMAGED");
  if (file.size > HR_RESUME_MAX_BYTES) throw hrResumeTooLarge();
  const packed = buf.subarray(file.dataAt, file.dataAt + file.packed);
  if (file.method !== 0 && file.method !== 8) throw broken();
  const bytes = file.method === 0 ? Buffer.from(packed) : await inflate(packed, { maxOutputLength: Math.max(file.size, 1) }).catch(() => { throw broken(); });
  if (bytes.length !== file.size || crc32(bytes) !== file.crc) throw broken();
  return bytes;
}
