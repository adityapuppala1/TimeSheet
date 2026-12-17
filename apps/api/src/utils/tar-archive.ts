/**
 * WHAT: the smallest .tar.gz writer and reader the managed backups need (storage phase A): regular
 * files only, written as POSIX ustar with PAX records for long paths and large sizes, read back by a
 * reader that refuses anything that could land outside its destination.
 *
 * WHY NOT A LIBRARY: `tar-stream` and `archiver` are in node_modules only as somebody else's
 * transitive dependency, and adding one means a lockfile change for ~250 lines of a format that
 * has not changed since 2001. What an operator needs is that `tar -xzf` restores the real names,
 * which PAX gives them.
 *
 * STREAMED BOTH WAYS. A file is read in 64 KiB pieces and written straight into gzip, and extraction
 * writes each entry to disk as it arrives. Nothing here holds a whole file in memory, so a 5 GB
 * archive costs the same RAM as a 5 KB one.
 *
 * THE READER IS THE SECURITY BOUNDARY. A test restore extracts an object that came back from a
 * destination which may be a third party's drive. It refuses absolute paths (POSIX, Windows drive or
 * UNC), `..` segments, NUL bytes, links of every kind, device entries, an entry named twice, a header
 * whose checksum fails, and an archive that ends early. Each refusal throws; the caller deletes the
 * scratch directory.
 */
import { createHash } from "node:crypto";
import { createReadStream, createWriteStream, constants as fsConstants } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { once } from "node:events";
import { pipeline } from "node:stream/promises";
import zlib from "node:zlib";

const BLOCK = 512;
const CHUNK = 64 * 1024;
/** ustar's size field holds 11 octal digits; anything larger goes in a PAX `size` record. */
const MAX_OCTAL_SIZE = 0o77777777777;
/** A PAX header is a few short records here; a huge one is not ours. */
const MAX_PAX_BYTES = 1024 * 1024;
const NO_FOLLOW = fsConstants.O_NOFOLLOW ?? 0;

export interface ArchivedFile {
  bytes: number;
  sha256: string;
}

export interface ExtractedEntry extends ArchivedFile {
  path: string;
}

/* ------------------------------------------------------------------------------------------ */
/* Writing                                                                                     */
/* ------------------------------------------------------------------------------------------ */

function octal(value: number, width: number): string {
  return `${value.toString(8).padStart(width - 1, "0")}\0`;
}

/** One ustar header block. `name` must already fit in 100 bytes (the caller puts long names in PAX). */
function ustarHeader(name: string, size: number, type: "0" | "x", mtime: number): Buffer {
  const block = Buffer.alloc(BLOCK);
  block.write(name, 0, 100, "utf8");
  block.write(octal(0o644, 8), 100, "ascii");
  block.write(octal(0, 8), 108, "ascii");
  block.write(octal(0, 8), 116, "ascii");
  block.write(octal(Math.min(size, MAX_OCTAL_SIZE), 12), 124, "ascii");
  block.write(octal(Math.max(0, Math.floor(mtime)), 12), 136, "ascii");
  block.write(type, 156, "ascii");
  block.write("ustar\0", 257, "ascii");
  block.write("00", 263, "ascii");
  block.fill(0x20, 148, 156);
  let sum = 0;
  for (const byte of block) sum += byte;
  block.write(`${sum.toString(8).padStart(6, "0")}\0 `, 148, "ascii");
  return block;
}

/** "<len> <key>=<value>\n", where <len> counts itself. */
function paxRecord(key: string, value: string): string {
  const body = ` ${key}=${value}\n`;
  let length = Buffer.byteLength(body) + 1;
  while (String(length).length + Buffer.byteLength(body) !== length) length += 1;
  return `${length}${body}`;
}

const padding = (size: number) => Buffer.alloc((BLOCK - (size % BLOCK)) % BLOCK);

/** A short, ASCII-only stand-in for the ustar name field; the real name is in the PAX record. */
function fallbackName(archivePath: string): string {
  const base = archivePath.split("/").pop() ?? "file";
  return `PaxHeader/${base.replace(/[^\x20-\x7e]/g, "_")}`.slice(0, 99);
}

/**
 * Thrown by `addFile` when the source could not be opened as a regular file BEFORE anything was
 * written for it (gone since it was listed, swapped for a link, unreadable). The archive is still
 * well-formed, so the caller may record the file and carry on. Any other error means a half-written
 * entry, and the archive must be abandoned.
 */
export class TarEntrySkipped extends Error {
  constructor(
    readonly archivePath: string,
    readonly code: string
  ) {
    super(`${archivePath} was not archived (${code}).`);
  }
}

export interface TarGzWriter {
  /** Streams `source` into the archive as `archivePath`; returns the size and sha256 of the bytes archived. */
  addFile(archivePath: string, source: string): Promise<ArchivedFile>;
  addBuffer(archivePath: string, data: Buffer): Promise<ArchivedFile>;
  /** Writes the end-of-archive marker and waits until every byte is on disk. */
  finish(): Promise<void>;
  /** Abandons the archive (the caller deletes the file). Never throws. */
  abort(): Promise<void>;
}

export function createTarGzWriter(outFile: string): TarGzWriter {
  const gzip = zlib.createGzip({ level: 6 });
  const out = createWriteStream(outFile, { flags: "wx", mode: 0o600 });
  const done = pipeline(gzip, out);
  // Observed here so an early failure is not an unhandled rejection; finish() rethrows it.
  let failure: Error | null = null;
  done.catch((error: Error) => {
    failure = error;
  });

  const write = async (chunk: Buffer) => {
    if (failure) throw failure;
    if (!gzip.write(chunk)) await Promise.race([once(gzip, "drain"), done]);
    if (failure) throw failure;
  };

  const writeHeader = async (archivePath: string, size: number, mtime: number) => {
    const nameBytes = Buffer.byteLength(archivePath);
    // Only plain printable-ASCII names go in the ustar field as-is.
    const plain = nameBytes < 100 && /^[\x20-\x7e]+$/.test(archivePath);
    if (plain && size <= MAX_OCTAL_SIZE) {
      await write(ustarHeader(archivePath, size, "0", mtime));
      return;
    }
    const records = Buffer.from(paxRecord("path", archivePath) + (size > MAX_OCTAL_SIZE ? paxRecord("size", String(size)) : ""), "utf8");
    await write(ustarHeader(fallbackName(archivePath), records.length, "x", mtime));
    await write(records);
    await write(padding(records.length));
    await write(ustarHeader(fallbackName(archivePath), size, "0", mtime));
  };

  return {
    async addFile(archivePath, source) {
      assertSafeArchivePath(archivePath);
      let handle: fs.FileHandle;
      try {
        handle = await fs.open(source, fsConstants.O_RDONLY | NO_FOLLOW);
      } catch (error) {
        throw new TarEntrySkipped(archivePath, (error as NodeJS.ErrnoException).code ?? "EOPEN");
      }
      try {
        const stat = await handle.stat().catch(() => null);
        if (!stat?.isFile()) throw new TarEntrySkipped(archivePath, "ENOTFILE");
        const size = stat.size;
        await writeHeader(archivePath, size, stat.mtimeMs / 1000);
        const hash = createHash("sha256");
        const buffer = Buffer.alloc(CHUNK);
        let written = 0;
        while (written < size) {
          const { bytesRead } = await handle.read(buffer, 0, Math.min(CHUNK, size - written), written);
          // A file that shrank after the header promised its size is padded with zeros, so the
          // archive stays well-formed; the hash covers exactly what was archived.
          const piece = bytesRead > 0 ? Buffer.from(buffer.subarray(0, bytesRead)) : Buffer.alloc(Math.min(CHUNK, size - written));
          hash.update(piece);
          await write(piece);
          written += piece.length;
        }
        await write(padding(size));
        return { bytes: size, sha256: hash.digest("hex") };
      } finally {
        await handle.close();
      }
    },
    async addBuffer(archivePath, data) {
      assertSafeArchivePath(archivePath);
      await writeHeader(archivePath, data.length, Date.now() / 1000);
      await write(data);
      await write(padding(data.length));
      return { bytes: data.length, sha256: createHash("sha256").update(data).digest("hex") };
    },
    async finish() {
      await write(Buffer.alloc(BLOCK * 2));
      gzip.end();
      await done;
    },
    async abort() {
      gzip.destroy();
      out.destroy();
      await done.catch(() => undefined);
    }
  };
}

/* ------------------------------------------------------------------------------------------ */
/* Reading                                                                                     */
/* ------------------------------------------------------------------------------------------ */

/** Throws unless `archivePath` is a relative, forward-slash path with no `.`/`..`/empty segments. */
export function assertSafeArchivePath(archivePath: string): void {
  const unsafe =
    typeof archivePath !== "string" ||
    archivePath.length === 0 ||
    archivePath.includes("\0") ||
    archivePath.includes("\\") ||
    archivePath.startsWith("/") ||
    /^[A-Za-z]:/.test(archivePath) ||
    archivePath.split("/").some((segment) => segment === "" || segment === "." || segment === "..");
  if (unsafe) throw new Error(`The archive holds an unsafe path: ${JSON.stringify(String(archivePath).slice(0, 200))}`);
}

/** Pulls exact byte counts out of a chunked stream. */
class ByteReader {
  private buffered: Buffer = Buffer.alloc(0);
  private ended = false;

  constructor(private readonly source: AsyncIterator<Buffer>) {}

  private async fill(min: number): Promise<void> {
    while (this.buffered.length < min && !this.ended) {
      const next = await this.source.next();
      if (next.done) this.ended = true;
      else this.buffered = this.buffered.length ? Buffer.concat([this.buffered, next.value]) : next.value;
    }
  }

  async read(size: number): Promise<Buffer> {
    await this.fill(size);
    if (this.buffered.length < size) throw new Error("The archive is truncated.");
    const out = this.buffered.subarray(0, size);
    this.buffered = this.buffered.subarray(size);
    return out;
  }

  /** Up to `max` bytes, at least one. */
  async readSome(max: number): Promise<Buffer> {
    await this.fill(1);
    if (this.buffered.length === 0) throw new Error("The archive is truncated.");
    const take = Math.min(max, this.buffered.length);
    const out = this.buffered.subarray(0, take);
    this.buffered = this.buffered.subarray(take);
    return out;
  }
}

function field(block: Buffer, start: number, length: number): string {
  const raw = block.subarray(start, start + length);
  const end = raw.indexOf(0);
  return raw.subarray(0, end === -1 ? length : end).toString("utf8");
}

function parseOctal(block: Buffer, start: number, length: number): number {
  if (block[start] & 0x80) throw new Error("The archive uses a binary size field this reader does not accept.");
  const text = field(block, start, length).trim();
  if (text === "") return 0;
  if (!/^[0-7]+$/.test(text)) throw new Error("The archive has a malformed header.");
  return Number.parseInt(text, 8);
}

function verifyChecksum(block: Buffer): void {
  const stored = parseOctal(block, 148, 8);
  let sum = 0;
  for (let i = 0; i < BLOCK; i += 1) sum += i >= 148 && i < 156 ? 0x20 : block[i];
  if (sum !== stored) throw new Error("The archive has a header whose checksum does not match.");
}

function parsePax(data: Buffer): Record<string, string> {
  const records: Record<string, string> = {};
  let offset = 0;
  while (offset < data.length) {
    const space = data.indexOf(0x20, offset);
    if (space === -1) break;
    const length = Number.parseInt(data.subarray(offset, space).toString("ascii"), 10);
    if (!Number.isInteger(length) || length <= 0 || offset + length > data.length) throw new Error("The archive has a malformed PAX record.");
    const record = data.subarray(space + 1, offset + length - 1).toString("utf8");
    const eq = record.indexOf("=");
    if (eq > 0) records[record.slice(0, eq)] = record.slice(eq + 1);
    offset += length;
  }
  return records;
}

const LINK_TYPES = new Set(["1", "2"]);

/** The path under `destDir` for `archivePath`, after the containment check. */
function targetFor(destDir: string, archivePath: string): string {
  assertSafeArchivePath(archivePath);
  const base = path.resolve(destDir);
  const target = path.resolve(base, ...archivePath.split("/"));
  const relative = path.relative(base, target);
  if (relative === "" || relative.startsWith("..") || path.isAbsolute(relative)) throw new Error(`The archive holds an unsafe path: ${JSON.stringify(archivePath)}`);
  return target;
}

async function extractFile(reader: ByteReader, target: string, size: number): Promise<string> {
  await fs.mkdir(path.dirname(target), { recursive: true });
  let handle: fs.FileHandle;
  try {
    // Exclusive create: an entry named twice must not overwrite (or follow) what the first wrote.
    handle = await fs.open(target, fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL | NO_FOLLOW, 0o600);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") throw new Error("The archive names the same file more than once.");
    throw error;
  }
  const hash = createHash("sha256");
  try {
    let remaining = size;
    while (remaining > 0) {
      const piece = await reader.readSome(Math.min(CHUNK, remaining));
      hash.update(piece);
      await handle.write(piece);
      remaining -= piece.length;
    }
  } finally {
    await handle.close();
  }
  await reader.read((BLOCK - (size % BLOCK)) % BLOCK);
  return hash.digest("hex");
}

/**
 * Extracts every regular file of a .tar.gz into `destDir`, returning each one's path, size and the
 * sha256 of the bytes written. Throws on the first unsafe or malformed entry; `maxTotalBytes`
 * bounds what a hostile archive can make the reader write.
 */
interface ParsedHeader {
  type: string;
  name: string;
  size: number;
}

/** A ustar header block resolved against the PAX record that preceded it (PAX wins). */
function entryHeader(block: Buffer, type: string, declared: number, pax: Record<string, string>): ParsedHeader {
  const prefix = field(block, 345, 155);
  const name = pax.path ?? (prefix ? `${prefix}/${field(block, 0, 100)}` : field(block, 0, 100));
  const size = pax.size === undefined ? declared : Number(pax.size);
  if (!Number.isSafeInteger(size) || size < 0) throw new Error("The archive has a malformed size.");
  return { type, name, size };
}

/** Reads one entry's header (folding in a preceding PAX header), or null at the end-of-archive marker. */
async function nextHeader(reader: ByteReader): Promise<ParsedHeader | null> {
  let pax: Record<string, string> = {};
  for (;;) {
    const block = await reader.read(BLOCK);
    if (block.every((byte) => byte === 0)) return null;
    verifyChecksum(block);
    const type = String.fromCodePoint(block[156] || 0x30);
    const declared = parseOctal(block, 124, 12);
    if (type !== "x") return entryHeader(block, type, declared, pax);
    if (declared > MAX_PAX_BYTES) throw new Error("The archive has an oversized PAX header.");
    pax = parsePax(await reader.read(declared));
    await reader.read((BLOCK - (declared % BLOCK)) % BLOCK);
  }
}

/** `name` without trailing slashes (a directory entry's form), by a linear scan. */
function withoutTrailingSlashes(name: string): string {
  let end = name.length;
  while (end > 0 && name[end - 1] === "/") end -= 1;
  return name.slice(0, end);
}

/**
 * Extracts every regular file of a .tar.gz into `destDir`, returning each one's path, size and the
 * sha256 of the bytes written. Throws on the first unsafe or malformed entry; `maxTotalBytes`
 * bounds what a hostile archive can make the reader write.
 */
export async function extractTarGz(archiveFile: string, destDir: string, opts: { maxTotalBytes?: number } = {}): Promise<ExtractedEntry[]> {
  const source = createReadStream(archiveFile);
  const gunzip = zlib.createGunzip();
  source.on("error", (error) => gunzip.destroy(error));
  source.pipe(gunzip);
  const reader = new ByteReader(gunzip[Symbol.asyncIterator]() as AsyncIterator<Buffer>);
  const entries: ExtractedEntry[] = [];
  let total = 0;

  try {
    for (let header = await nextHeader(reader); header; header = await nextHeader(reader)) {
      const { type, name, size } = header;
      if (LINK_TYPES.has(type)) throw new Error("The archive contains a link entry; links are never extracted.");
      if (type === "5") {
        await fs.mkdir(targetFor(destDir, withoutTrailingSlashes(name)), { recursive: true });
        continue;
      }
      if (type !== "0") throw new Error(`The archive contains an unsupported entry type (${JSON.stringify(type)}).`);
      total += size;
      if (opts.maxTotalBytes !== undefined && total > opts.maxTotalBytes) throw new Error("The archive expands past the size this restore allows.");
      const sha256 = await extractFile(reader, targetFor(destDir, name), size);
      entries.push({ path: name, bytes: size, sha256 });
    }
  } finally {
    gunzip.destroy();
    source.destroy();
  }
  return entries;
}
