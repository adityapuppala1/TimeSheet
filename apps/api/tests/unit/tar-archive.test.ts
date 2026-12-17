/**
 * Storage phase A: the files archive next to each database dump is a plain .tar.gz, written and read
 * by utils/tar-archive.ts (no new dependency). These pin the two halves an operator relies on:
 *
 *  - what is WRITTEN is a standard archive (long paths travel in PAX records, so `tar -xzf` restores
 *    the real names), and the hash returned for each file is the hash of the bytes in the archive;
 *  - what is READ BACK is refused when it could write outside the scratch directory: absolute
 *    paths, `..` segments, and links of any kind.
 */
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createTarGzWriter, extractTarGz } from "../../src/utils/tar-archive.js";

let work: string;

beforeEach(async () => {
  work = await fs.mkdtemp(path.join(os.tmpdir(), "tar-archive-test-"));
});

afterEach(async () => {
  await fs.rm(work, { recursive: true, force: true });
});

const sha = (data: Buffer | string) => createHash("sha256").update(data).digest("hex");

/** A raw ustar header for hand-built hostile archives. */
function header(name: string, size: number, type: string, linkname = ""): Buffer {
  const block = Buffer.alloc(512);
  block.write(name, 0, 100, "utf8");
  block.write("0000644\0", 100, "ascii");
  block.write("0000000\0", 108, "ascii");
  block.write("0000000\0", 116, "ascii");
  block.write(`${size.toString(8).padStart(11, "0")}\0`, 124, "ascii");
  block.write("00000000000\0", 136, "ascii");
  block.write(type, 156, "ascii");
  block.write(linkname, 157, 100, "utf8");
  block.write("ustar\0", 257, "ascii");
  block.write("00", 263, "ascii");
  block.fill(0x20, 148, 156);
  let sum = 0;
  for (const byte of block) sum += byte;
  block.write(`${sum.toString(8).padStart(6, "0")}\0 `, 148, "ascii");
  return block;
}

function entry(name: string, content: string, type = "0", linkname = ""): Buffer {
  const data = Buffer.from(content);
  const pad = Buffer.alloc((512 - (data.length % 512)) % 512);
  return Buffer.concat([header(name, type === "0" ? data.length : 0, type, linkname), type === "0" ? data : Buffer.alloc(0), type === "0" ? pad : Buffer.alloc(0)]);
}

async function writeGz(name: string, ...entries: Buffer[]): Promise<string> {
  const file = path.join(work, name);
  await fs.writeFile(file, zlib.gzipSync(Buffer.concat([...entries, Buffer.alloc(1024)])));
  return file;
}

describe("createTarGzWriter + extractTarGz", () => {
  it("round-trips files, including a path longer than ustar's 100 bytes, with the hash of the archived bytes", async () => {
    const source = path.join(work, "source.bin");
    await fs.writeFile(source, "hello archive");
    const longName = `documents/00000000-0000-4000-8000-000000000001/${"a".repeat(140)}.webp`;

    const out = path.join(work, "out.tar.gz");
    const writer = createTarGzWriter(out);
    const added = await writer.addFile(longName, source);
    await writer.addBuffer("manifest.json", Buffer.from("{}"));
    await writer.finish();

    expect(added).toEqual({ bytes: 13, sha256: sha("hello archive") });

    const dest = path.join(work, "dest");
    await fs.mkdir(dest);
    const entries = await extractTarGz(out, dest);
    expect(entries.map((e) => e.path)).toEqual([longName, "manifest.json"]);
    expect(entries[0]).toMatchObject({ bytes: 13, sha256: sha("hello archive") });
    expect(await fs.readFile(path.join(dest, ...longName.split("/")), "utf8")).toBe("hello archive");
  });

  it("refuses an entry with a .. segment and writes nothing outside the destination", async () => {
    const archive = await writeGz("traversal.tar.gz", entry("../escaped.txt", "pwned"));
    const dest = path.join(work, "dest");
    await fs.mkdir(dest);
    await expect(extractTarGz(archive, dest)).rejects.toThrow(/unsafe path/i);
    await expect(fs.stat(path.join(work, "escaped.txt"))).rejects.toThrow();
  });

  it("refuses an absolute path", async () => {
    const archive = await writeGz("absolute.tar.gz", entry("/etc/evil", "x"));
    const dest = path.join(work, "dest");
    await fs.mkdir(dest);
    await expect(extractTarGz(archive, dest)).rejects.toThrow(/unsafe path/i);
  });

  it("refuses a Windows drive path", async () => {
    const archive = await writeGz("drive.tar.gz", entry("C:/evil.txt", "x"));
    const dest = path.join(work, "dest");
    await fs.mkdir(dest);
    await expect(extractTarGz(archive, dest)).rejects.toThrow(/unsafe path/i);
  });

  it("refuses symlink and hard-link entries", async () => {
    const dest = path.join(work, "dest");
    await fs.mkdir(dest);
    await expect(extractTarGz(await writeGz("sym.tar.gz", entry("link", "", "2", "/etc/passwd")), dest)).rejects.toThrow(/link/i);
    await expect(extractTarGz(await writeGz("hard.tar.gz", entry("link", "", "1", "other")), dest)).rejects.toThrow(/link/i);
  });

  it("refuses a duplicate entry instead of overwriting the first", async () => {
    const archive = await writeGz("dup.tar.gz", entry("a.txt", "one"), entry("a.txt", "two"));
    const dest = path.join(work, "dest");
    await fs.mkdir(dest);
    await expect(extractTarGz(archive, dest)).rejects.toThrow(/more than once/i);
  });

  it("refuses a truncated archive", async () => {
    const file = path.join(work, "truncated.tar.gz");
    await fs.writeFile(file, zlib.gzipSync(header("a.txt", 2000, "0")));
    const dest = path.join(work, "dest");
    await fs.mkdir(dest);
    await expect(extractTarGz(file, dest)).rejects.toThrow(/truncated/i);
  });

  it("refuses a header whose checksum does not add up", async () => {
    const bad = header("a.txt", 0, "0");
    bad[0] = "b".charCodeAt(0);
    const archive = await writeGz("checksum.tar.gz", bad);
    const dest = path.join(work, "dest");
    await fs.mkdir(dest);
    await expect(extractTarGz(archive, dest)).rejects.toThrow(/checksum/i);
  });
});
