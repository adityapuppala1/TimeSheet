/**
 * What lies packed in files: the browsers keep their data in LevelDB (Chromium) and SQLite (Firefox, WebKit), often squeezed with Snappy, LZ4 or gzip. A text in there would not be found in
 * the bytes of the file. `unpacked` gives everything that can be read out of a file beside its own bytes. What it can't: README.md, "What this can't see".
 */
import { constants, inflateRawSync, inflateSync, zstdDecompressSync } from "node:zlib";
import { DatabaseSync } from "node:sqlite";

/* ---------- Snappy and LZ4 ---------- */

/** Snappy without a frame. null: it is none. */
export function snappy(from: Buffer): Buffer | null {
  let at = 0;
  let size = 0;
  for (let shift = 0; ; shift += 7) {
    const byte = from[at++];
    if (byte === undefined || shift > 28) return null;
    size += (byte & 127) * 2 ** shift;
    if (byte < 128) break;
  }
  if (size === 0 || size > 200e6 || size > from.length * 100) return null;
  const to = Buffer.alloc(size);
  let end = 0;
  while (at < from.length) {
    const tag = from[at++];
    let length = (tag >> 2) + 1;
    if ((tag & 3) === 0) {
      if (length > 60) {
        const bytes = length - 60;
        if (at + bytes > from.length) return null;
        length = from.readUIntLE(at, bytes) + 1;
        at += bytes;
      }
      if (at + length > from.length || end + length > size) return null;
      from.copy(to, end, at, at + length);
      at += length;
      end += length;
      continue;
    }
    let back: number;
    if (at + [0, 1, 2, 4][tag & 3] > from.length) return null;
    if ((tag & 3) === 1) {
      length = ((tag >> 2) & 7) + 4;
      back = ((tag >> 5) << 8) | from[at++];
    } else if ((tag & 3) === 2) {
      back = from.readUInt16LE(at);
      at += 2;
    } else {
      back = from.readUInt32LE(at);
      at += 4;
    }
    if (back === 0 || back > end || end + length > size) return null;
    for (let n = 0; n < length; n++, end++) to[end] = to[end - back];
  }
  return end === size ? to : null;
}
/** Of Firefox: "mozLz40", the size, one block. */
export function mozLz4(from: Buffer): Buffer | null {
  if (from.toString("latin1", 0, 8) !== "mozLz40\0") return null;
  const to = Buffer.alloc(from.readUInt32LE(8));
  let [at, end] = [12, 0];
  const more = (length: number) => {
    let sum = length;
    for (let byte = length === 15 ? 255 : 0; byte === 255; ) {
      byte = from[at++];
      sum += byte;
    }
    return sum;
  };
  while (at < from.length) {
    const token = from[at++];
    const plain = more(token >> 4);
    from.copy(to, end, at, at + plain);
    at += plain;
    end += plain;
    if (at >= from.length) break;
    const back = from.readUInt16LE(at);
    at += 2;
    const length = more(token & 15) + 4;
    for (let n = 0; n < length; n++, end++) to[end] = to[end - back];
  }
  return to.subarray(0, end);
}
const tried = (work: () => Buffer): Buffer | null => {
  try {
    const out = work();
    return out.length ? out : null;
  } catch {
    return null;
  }
};
const LOOSE = { finishFlush: constants.Z_SYNC_FLUSH, maxOutputLength: 500e6 };
/** Where the squeezed bytes begin, behind the head of a gzip. `gunzipSync` itself falls over what comes after the end. */
function behindHead(gzip: Buffer): number {
  const flags = gzip[3];
  let at = 10;
  if (flags & 4) at += 2 + (at + 2 <= gzip.length ? gzip.readUInt16LE(at) : 0);
  // A name, and a remark: each ends with a zero.
  for (const flag of [8, 16]) if (flags & flag) at = gzip.indexOf(0, at) + 1 || gzip.length;
  return flags & 2 ? at + 2 : at;
}
/** Every gzip that begins somewhere in here. */
function gzips(from: Buffer): Buffer[] {
  const all: Buffer[] = [];
  for (let at = from.indexOf("1f8b08", 0, "hex"); at >= 0; at = from.indexOf("1f8b08", at + 1, "hex")) {
    const one = from.subarray(at);
    const out = tried(() => inflateRawSync(one.subarray(behindHead(one)), LOOSE));
    if (out) all.push(out);
  }
  return all;
}
/** A value as the browsers store it: squeezed, with up to 16 bytes of their own before it. */
function squeezed(value: Buffer): Buffer[] {
  const all: Buffer[] = [];
  if (value.length < 8) return all;
  for (let skip = 0; skip <= 16 && skip < value.length; skip++) {
    const out = snappy(value.subarray(skip));
    if (out) all.push(out);
  }
  if (value.readUInt32LE(0) === 0xfd2fb528) all.push(...[tried(() => zstdDecompressSync(value))].filter((one) => one !== null));
  if (value[0] === 0x78) all.push(...[tried(() => inflateSync(value, LOOSE))].filter((one) => one !== null));
  return all;
}

/* ---------- LevelDB ---------- */

const TABLE_END = Buffer.from("57fb808b247547db", "hex");
class Reader {
  constructor(
    readonly bytes: Buffer,
    public at = 0
  ) {}
  varint() {
    let value = 0;
    for (let shift = 0; shift < 64; shift += 7) {
      const byte = this.bytes[this.at++];
      value += (byte & 127) * 2 ** shift;
      if (byte < 128) break;
    }
    return value;
  }
  take(length: number) {
    this.at += length;
    return this.bytes.subarray(this.at - length, this.at);
  }
}
function tableBlock(file: Buffer, offset: number, size: number): Buffer | null {
  const raw = file.subarray(offset, offset + size);
  const kind = file[offset + size];
  if (kind === 0) return raw;
  return kind === 1 ? snappy(raw) : tried(() => zstdDecompressSync(raw));
}
/** Keys are written without what they share with the one before, so they are put together again. */
function entries(block: Buffer): { key: Buffer; value: Buffer }[] {
  const end = block.length - 4 - block.readUInt32LE(block.length - 4) * 4;
  const reader = new Reader(block);
  const all: { key: Buffer; value: Buffer }[] = [];
  let key = Buffer.alloc(0);
  while (reader.at < end) {
    const [shared, own, length] = [reader.varint(), reader.varint(), reader.varint()];
    key = Buffer.concat([key.subarray(0, shared), reader.take(own)]);
    all.push({ key, value: reader.take(length) });
  }
  return all;
}
export function levelTable(file: Buffer): Buffer[] {
  if (file.length < 48 || !file.subarray(-8).equals(TABLE_END)) return [];
  const footer = new Reader(file.subarray(-48));
  footer.varint();
  footer.varint();
  const index = tableBlock(file, footer.varint(), footer.varint());
  if (!index) return [];
  return entries(index).flatMap(({ value }) => {
    const at = new Reader(value);
    const block = tableBlock(file, at.varint(), at.varint());
    return block ? entries(block).flatMap((one) => [one.key, one.value, ...squeezed(one.value)]) : [];
  });
}
/** What was written since the last table, in pieces of at most 32 KB, put together again. */
export function levelLog(file: Buffer): Buffer[] {
  const all: Buffer[] = [];
  let parts: Buffer[] = [];
  for (let page = 0; page < file.length; page += 32_768) {
    let at = page;
    const end = Math.min(page + 32_768, file.length);
    while (at + 7 <= end) {
      const length = file.readUInt16LE(at + 4);
      const kind = file[at + 6];
      if (kind === 0 || kind > 4 || at + 7 + length > end) break;
      const part = file.subarray(at + 7, at + 7 + length);
      if (kind === 1 || kind === 2) parts = [];
      parts.push(part);
      if (kind === 1 || kind === 4) {
        const whole = Buffer.concat(parts);
        all.push(whole, ...changesOf(whole));
      }
      at += 7 + length;
    }
  }
  return all;
}
/** One writing is several changes. The values may be squeezed. */
function changesOf(whole: Buffer): Buffer[] {
  const all: Buffer[] = [];
  const reader = new Reader(whole, 12);
  while (reader.at < whole.length) {
    const kind = whole[reader.at++];
    if (kind > 1) break;
    reader.take(reader.varint());
    if (kind === 1) all.push(...squeezed(reader.take(reader.varint())));
  }
  return all;
}

/* ---------- SQLite ---------- */

const quoted = (name: string) => `"${name.replaceAll('"', '""')}"`;
/** Every cell of every table, as it is and unpacked. `path`: a copy, because opening one writes beside it. */
export function sqliteCells(path: string): Buffer[] {
  const db = new DatabaseSync(path);
  const all: Buffer[] = [];
  try {
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[];
    for (const { name } of tables) {
      try {
        const rows = db.prepare(`SELECT * FROM ${quoted(name)}`);
        rows.setReadBigInts(true);
        for (const row of rows.iterate()) {
          for (const cell of Object.values(row as Record<string, unknown>)) {
            if (typeof cell === "string") all.push(Buffer.from(cell, "utf8"));
            else if (cell instanceof Uint8Array) {
              const bytes = Buffer.from(cell);
              all.push(bytes, ...squeezed(bytes));
            }
          }
        }
      } catch {
        // A table of a kind that this SQLite doesn't have (full text search). Its rows also lie in ordinary tables.
      }
    }
  } finally {
    db.close();
  }
  return all;
}

/** Everything that can be read out of these bytes beside themselves, SQLite aside. */
export function unpacked(file: Buffer, name: string): Buffer[] {
  const all = [...gzips(file), ...squeezed(file)];
  const lz4 = mozLz4(file);
  if (lz4) all.push(lz4);
  if (/\.(ldb|sst)$/.test(name)) all.push(...levelTable(file));
  // LevelDB calls its log 000003.log.
  if (/^\d{6}\.log$/.test(name)) all.push(...levelLog(file));
  return all;
}
