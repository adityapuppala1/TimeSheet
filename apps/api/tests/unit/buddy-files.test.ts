/** Buddy Chat's files, without a database: the stored blocks, what a file is, what is hidden in it, the scanner's answers, and the parts of a download. */
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import sharp from "sharp";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { env } from "../../src/config/env.js";
import { bufferSource, blobSource, gather, inPieces, readBlob, writeBlob, writePart } from "../../src/services/buddy/files/blob.js";
import { assertAsNamed } from "../../src/services/buddy/files/content.js";
import { rangeOf } from "../../src/services/buddy/files/download.js";
import { assertNothingHidden } from "../../src/services/buddy/files/inside.js";
import { drawAnew } from "../../src/services/buddy/files/picture.js";
import { FileRefused } from "../../src/services/buddy/files/refusal.js";
import { filesVerdicts } from "../../src/services/buddy/files/health.js";
import { assertClean, definitionsOf, forgetScannerVersion, scannerVersion, ScannerTrouble, trySamples } from "../../src/services/buddy/files/scanner.js";
import { sealedBytes } from "../../src/services/buddy/files/space.js";
import { partName, setBuddyFilesDirForTests, type StoredPart } from "../../src/services/buddy/files/store.js";
import { splitFileNotes, withFileNotes } from "../../src/services/buddy/files/trailer.js";
import { cleanFileName } from "../../src/services/buddy/files/upload.js";
import { eicar, tinyZip } from "../../src/services/virus-scan-samples.js";
import { BUDDY_BLOCK_BYTES, BuddyKey } from "../../src/utils/buddy-crypto.js";
import { fakeClamd, type FakeClamd } from "../helpers/fake-clamd.js";
import { docx, mp4, ole, otherName, pdf, zipOf, type ZipPart } from "../helpers/sample-files.js";

const MB = 1024 * 1024;
const PART = 8 * MB;
const orgId = randomUUID();
let dir: string;
beforeAll(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "tsf-files-"));
  setBuddyFilesDirForTests(dir);
});
afterAll(async () => {
  setBuddyFilesDirForTests(null);
  await fs.rm(dir, { recursive: true, force: true });
});
beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});

const problemOf = (work: Promise<unknown>): Promise<string> =>
  work.then(
    () => "fine",
    (error: unknown) => {
      if (error instanceof FileRefused) return error.problem;
      throw error;
    }
  );
const objectOf = (part: StoredPart) => path.join(dir, orgId, partName(part));

describe("stored blocks", { timeout: 60_000 }, () => {
  const plain = mp4(PART + 3 * BUDDY_BLOCK_BYTES + 77);
  const key = BuddyKey.random();
  const damaged = { code: "BUDDY_FILE_DAMAGED" };
  const write = () => writeBlob(orgId, plain, key);
  const read = ({ row, stored }: Awaited<ReturnType<typeof write>>, from?: number, to?: number) => gather(readBlob({ orgId, blobId: row.id, bytes: row.bytes }, stored, key, from, to));

  it("gives back what was stored, whole and any piece of it", async () => {
    const blob = await write();
    expect((await read(blob)).equals(plain)).toBe(true);
    for (const [from, to] of [[0, 1], [BUDDY_BLOCK_BYTES - 1, BUDDY_BLOCK_BYTES + 1], [PART - 5, PART + 5], [plain.length - 1, plain.length], [PART, PART], [100_000, PART + 100_000]]) expect((await read(blob, from, to)).equals(plain.subarray(from, to))).toBe(true);
    const source = blobSource({ orgId, blobId: blob.row.id, bytes: blob.row.bytes }, blob.stored, key);
    expect((await source.at(PART - 3, 9)).equals(plain.subarray(PART - 3, PART + 6))).toBe(true);
    expect((await source.at(plain.length - 2, 100)).length).toBe(2);
  });

  it("holds nothing readable, and exactly the space that was counted", async () => {
    const blob = await write();
    const stored = Buffer.concat(await Promise.all(blob.stored.map((p) => fs.readFile(objectOf(p)))));
    expect(stored.length).toBe(sealedBytes(plain.length));
    expect(stored.includes(Buffer.from("ftypisom"))).toBe(false);
    expect(stored.includes(plain.subarray(40_000, 40_032))).toBe(false);
  });

  it("does not open when a block was changed, swapped, repeated, dropped or cut, or a part exchanged", async () => {
    const sealed = BUDDY_BLOCK_BYTES + (sealedBytes(1) - 1);
    const change = async (work: (bytes: Buffer) => Buffer) => {
      const blob = await write();
      const file = objectOf(blob.stored[1]);
      await fs.writeFile(file, work(await fs.readFile(file)));
      return blob;
    };
    const flip = (b: Buffer) => ((b[100] ^= 1), b);
    const swap = (b: Buffer) => Buffer.concat([b.subarray(sealed, 2 * sealed), b.subarray(0, sealed), b.subarray(2 * sealed)]);
    const repeat = (b: Buffer) => Buffer.concat([b.subarray(0, sealed), b.subarray(0, sealed), b.subarray(2 * sealed)]);
    const drop = (b: Buffer) => Buffer.concat([b.subarray(0, sealed), b.subarray(2 * sealed)]);
    const cut = (b: Buffer) => b.subarray(0, 3 * sealed);
    const cutInside = (b: Buffer) => b.subarray(0, b.length - 9);
    for (const work of [flip, swap, repeat, drop, cut, cutInside]) await expect(read(await change(work)), work.name).rejects.toMatchObject(damaged);
    const [one, two] = [await write(), await write()];
    await fs.copyFile(objectOf(one.stored[0]), objectOf(two.stored[0]));
    await expect(read(two)).rejects.toMatchObject(damaged);
    await expect(gather(readBlob({ orgId, blobId: one.row.id, bytes: PART }, [one.stored[0]], key))).rejects.toMatchObject(damaged);
    await expect(read({ ...one, stored: [one.stored[0]] })).rejects.toMatchObject(damaged);
    await expect(gather(readBlob({ orgId, blobId: one.row.id, bytes: one.row.bytes }, one.stored, BuddyKey.random()))).rejects.toMatchObject(damaged);
  });

  it("takes a part only with its exact size, and leaves nothing of another one behind", async () => {
    const ref = { orgId, blobId: randomUUID(), bytes: 1000 };
    async function* of(bytes: number) {
      yield Buffer.alloc(bytes);
    }
    for (const bytes of [0, 999, 1001, 300_000]) await expect(writePart(ref, 1, of(bytes), key)).rejects.toMatchObject({ code: "BUDDY_FILE_PART_SIZE" });
    expect((await fs.readdir(path.join(dir, orgId))).filter((name) => name.includes(ref.blobId) || name.startsWith(".tmp-"))).toEqual([]);
  });

  it("cuts a stream into equal pieces", async () => {
    async function* odd() {
      for (const n of [1, 7, 20, 2]) yield Buffer.alloc(n, n);
    }
    const sizes: number[] = [];
    for await (const piece of inPieces(odd(), 8)) sizes.push(piece.length);
    expect(sizes).toEqual([8, 8, 8, 6]);
  });
});

describe("what a file really is", () => {
  const family = (name: string, bytes: Buffer) => assertAsNamed(bufferSource(bytes), name);
  it("knows each kind by its content", async () => {
    const png = await sharp({ create: { width: 4, height: 4, channels: 3, background: "red" } }).png().toBuffer();
    expect(await family("a.PNG", png)).toBe("PNG");
    expect(await family("a.pdf", pdf())).toBe("PDF");
    expect(await family("a.docx", docx())).toBe("ZIP");
    expect(await family("a.mp4", mp4(4000))).toBe("MOVIE");
    expect(await family("a.txt", Buffer.from("Hello, wörld\r\n\tMZ is a word"))).toBe("TEXT");
    expect(await family("a.csv", Buffer.from("\ufeffa;b\n", "utf16le"))).toBe("TEXT");
    expect(await family("a.doc", ole("WordDocument"))).toBe("OLE");
  });
  it("refuses what is not what its name says", async () => {
    const program = Buffer.concat([Buffer.from("MZ\u0090\u0000\u0003", "latin1"), Buffer.alloc(200)]);
    for (const name of ["a.jpg", "a.pdf", "a.txt", "a.docx", "a.mp4", "a.zip"]) expect(await problemOf(family(name, program)), name).toBe("NOT_AS_NAMED");
    expect(await problemOf(family("a.jpg", pdf()))).toBe("NOT_AS_NAMED");
    expect(await problemOf(family("a.png", Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'/>")))).toBe("NOT_AS_NAMED");
    for (const text of ["<!doctype html><script>alert(1)</script>", "  <html>", "#!/bin/sh\nrm", "<?php echo 1;", "MZ this"]) expect(await problemOf(family("a.txt", Buffer.from(text))), text).toBe("NOT_AS_NAMED");
    expect(await problemOf(family("a.txt", Buffer.concat([Buffer.alloc(200_000, 0x61), Buffer.from([0])])))).toBe("NOT_AS_NAMED");
  });
});

describe("what is hidden in a file", () => {
  const scanned: number[] = [];
  const look = async (name: string, bytes: Buffer, allowMacros = false) => {
    const source = bufferSource(bytes);
    const work = async () => assertNothingHidden(source, await assertAsNamed(source, name), name.split(".").at(-1)!, { allowMacros, scanAgain: async (all) => void scanned.push((await gather(all)).length) });
    return problemOf(work());
  };
  const zip = (...parts: ZipPart[]) => look("a.zip", zipOf(parts));
  afterEach(() => void scanned.splice(0));

  it("lets ordinary documents and archives through", async () => {
    expect(await look("a.docx", docx())).toBe("fine");
    expect(await zip({ name: "notes/", data: "" }, { name: "notes/a.txt", data: "hello" }, { name: "b.docx", data: docx() }, { name: "c.pdf", data: pdf(), packed: false })).toBe("fine");
    expect(await look("a.pdf", pdf())).toBe("fine");
    expect(await look("a.xls", ole("Workbook"))).toBe("fine");
    expect(scanned).toEqual([]);
  });
  it("refuses files with a password", async () => {
    expect(await look("a.zip", tinyZip("a.txt", Buffer.from("x"), { locked: true }))).toBe("LOCKED");
    expect(await zip({ name: "inner.zip", data: tinyZip("a.txt", Buffer.from("x"), { locked: true }) })).toBe("LOCKED");
    expect(await look("a.zip", zipOf([{ name: "x", data: "x" }, { name: "META-INF/manifest.xml", data: "<manifest:encryption-data/>" }]))).toBe("LOCKED");
    expect(await look("a.pdf", pdf("5 0 obj << /Filter /Standard /V 4 /R 4 /O (0123) /U (4567) /P -44 >> endobj trailer << /Encrypt 5 0 R >>"))).toBe("LOCKED");
    expect(await look("a.docx", ole("EncryptedPackage"))).toBe("LOCKED");
    expect(await look("a.docx", ole("WordDocument"))).toBe("NOT_AS_NAMED");
  });
  it("refuses macros, unless the workspace allows them", async () => {
    const withMacros = docx([{ name: "word/vbaProject.bin", data: "x" }]);
    expect(await look("a.docx", withMacros)).toBe("MACROS");
    expect(await look("a.docm", withMacros, true)).toBe("fine");
    expect(await look("a.doc", ole("WordDocument", "_VBA_PROJECT"))).toBe("MACROS");
    expect(await look("a.doc", ole("WordDocument", "_VBA_PROJECT"), true)).toBe("fine");
    expect(await zip({ name: "b.docx", data: withMacros })).toBe("MACROS");
  });
  it("refuses programs and scripts in an archive, by name and by content", async () => {
    for (const name of ["a.exe", "deep/er/run.PS1", "x.js", "page.html", "trick.exe. ", "a.lnk"]) expect(await zip({ name, data: "hello" }), name).toBe("PROGRAM_INSIDE");
    expect(await zip({ name: "photo.jpg", data: Buffer.concat([Buffer.from("MZ"), Buffer.alloc(100)]) })).toBe("PROGRAM_INSIDE");
    expect(await zip({ name: "readme.txt", data: "#!/bin/sh\necho" })).toBe("PROGRAM_INSIDE");
    // Names made to keep the server busy.
    const before = Date.now();
    expect(await zip(...Array.from({ length: 40 }, (_, n) => ({ name: `${n}${".".repeat(60_000)}x`, data: "x" })))).toBe("fine");
    expect(Date.now() - before).toBeLessThan(8_000);
    expect(await zip({ name: "inner.zip", data: zipOf([{ name: "a.exe", data: "x" }]) })).toBe("PROGRAM_INSIDE");
  });
  it("refuses archives in which two programs would find different things", async () => {
    const hidden = tinyZip("a.exe", Buffer.from("x"));
    expect(await look("a.zip", zipOf([{ name: "a.txt", data: "x" }], { between: hidden }))).toBe("ODD");
    expect(await look("a.zip", zipOf([{ name: "a.txt", data: "x" }], { behind: Buffer.from("more") }))).toBe("ODD");
    expect(await look("a.zip", Buffer.concat([hidden, zipOf([{ name: "a.txt", data: "x" }])]))).toBe("ODD");
    expect(await look("film.mp4", Buffer.concat([mp4(4000), zipOf([{ name: "a.txt", data: "x" }])]))).toBe("ODD");
    expect(await zip({ name: "a.rar", data: "x" })).toBe("ODD");
    expect(await zip({ name: "a.dat", data: Buffer.from("377abcaf271c0004", "hex") })).toBe("ODD");
  });
  it("refuses names that programs read differently", async () => {
    for (const name of ["a.txt\u0000.exe", "a.txt\r", "a\u007f.txt", "a.txt:run.exe", "C:a.txt"]) expect(await zip({ name, data: "hello" }), JSON.stringify(name)).toBe("ODD");
    expect(await zip({ name: "a.txt", localName: "a.exe", data: "hello" })).toBe("ODD");
    expect(await zip({ name: "a.txt", localName: "a.txt.exe", data: "hello" })).toBe("ODD");
    expect(await zip({ name: "a.txt", extra: otherName("a.exe"), data: "hello" })).toBe("ODD");
    expect(await zip({ name: "a.txt", localExtra: otherName("a.exe"), data: "hello" })).toBe("ODD");
    expect(await zip({ name: "inner.zip", data: zipOf([{ name: "a.txt", localName: "a.exe", data: "x" }]) })).toBe("ODD");
    // Behind another field, and a field that is longer than the room for it.
    const time = Buffer.from("55540500030000000000".slice(0, 18), "hex");
    expect(await zip({ name: "a.txt", extra: Buffer.concat([time, otherName("a.exe")]), data: "hello" })).toBe("ODD");
    expect(await zip({ name: "a.txt", extra: Buffer.from("5554ff0003", "hex"), data: "hello" })).toBe("ODD");
    // What ordinary programs write.
    expect(await zip({ name: "a.txt", extra: Buffer.concat([time, otherName("a.txt")]), localExtra: Buffer.concat([time, otherName("a.txt")]), data: "hello" })).toBe("fine");
    expect(await zip({ name: "Übersicht/Größe.txt", data: "hello" })).toBe("fine");
  });
  it("refuses names with an empty part or one of dots: Windows makes another file of them", async () => {
    for (const name of ["a.bat/.", "c.bat\\.", "b.bat/x/..", "a.bat/...", "a.bat/. ", "a//b.txt", "/a.txt", "../a.txt", "x/../a.txt", "a.bat//", "././a.txt", "..", ""]) {
      expect(await zip({ name, data: "hello" }), JSON.stringify(name)).toBe("ODD");
      expect(await zip({ name: "inner.zip", data: zipOf([{ name, data: "x" }]) }), JSON.stringify(name)).toBe("ODD");
    }
    expect(await zip({ name: "a.bat/..", data: "" })).toBe("ODD");
    for (const name of ["./a.bat", "a.bat/", "./x/a.bat"]) expect(await zip({ name, data: "hello" }), name).toBe("PROGRAM_INSIDE");
    // Common, and harmless.
    expect(await zip({ name: "./", data: "" }, { name: "./notes/", data: "" }, { name: "./notes/a.txt", data: "x" }, { name: "notes/v1.2/.hidden", data: "x" }, { name: "notes/b..c.txt", data: "x" })).toBe("fine");
  });
  it("looks for an archive behind other bytes in what is inside, too", async () => {
    const behind = (front: Buffer | string, inner = zipOf([{ name: "a.exe", data: "x" }])) => Buffer.concat([Buffer.from(front as string), inner]);
    for (const packed of [true, false]) {
      for (const name of ["b.zipped", "b", "b.bin", "b.txt", "b.epub"]) expect(await zip({ name, data: behind("front"), packed }), name).toBe("ODD");
      expect(await zip({ name: "b.docx", data: behind("front", docx()), packed })).toBe("ODD");
      // The name of one and the content of the other: a program that goes by the name does not show the picture.
      expect(await zip({ name: "b.dat", data: behind(mp4(4000)), packed })).toBe("ODD");
      expect(await zip({ name: "b.jpg", data: behind(mp4(4000)), packed })).toBe("ODD");
      expect(await zip({ name: "b.doc", data: behind(ole("WordDocument")), packed })).toBe("ODD");
      // Larger than what is kept of its end, with a comment as long as it can be.
      expect(await zip({ name: "b.bin", data: behind(Buffer.alloc(3 * MB, 65)), packed })).toBe("ODD");
    }
    // An Office kind that is none, also without an archive in it.
    for (const name of ["b.docx", "b.XLSM", "b.odt", "b.docx."]) expect(await zip({ name, data: "hello" }), name).toBe("ODD");
    expect(await zip({ name: "b.docx", data: ole("WordDocument") })).toBe("ODD");
    expect(await zip({ name: "b.docx", data: ole("EncryptedPackage") })).toBe("LOCKED");
    expect(await zip({ name: "__MACOSX/._b.docx", data: behind("front") })).toBe("ODD");
  });
  it("does not refuse honest files inside for bytes that look like the end of an archive", async () => {
    const end = zipOf([{ name: "a.txt", data: "x" }]);
    const drawn = sharp({ create: { width: 9, height: 9, channels: 3, background: "red" } });
    const honest: [string, Buffer][] = [
      ["a.png", await drawn.clone().png().toBuffer()],
      ["a.jpg", await drawn.clone().jpeg().toBuffer()],
      ["a.mp4", mp4(4000)],
      ["a.mov", mp4(4000)],
      ["a.pdf", pdf()]
    ];
    for (const packed of [true, false]) for (const [name, bytes] of honest) expect(await zip({ name, data: Buffer.concat([bytes, end]), packed }), name).toBe("fine");
    // Not at the end: no program takes it for an archive.
    expect(await zip({ name: "a.bin", data: Buffer.concat([Buffer.from("x"), end, Buffer.from("more")]) })).toBe("fine");
    // What a Mac and Word put beside a document, and an empty one.
    expect(await zip({ name: "__MACOSX/._b.docx", data: Buffer.from("0005160700020000", "hex") }, { name: "~$b.docx", data: Buffer.alloc(162, 1) }, { name: "new.xlsx", data: "" }, { name: "a.constructor", data: "x" })).toBe("fine");
  });
  it("refuses an entry that opens to another size than it says", async () => {
    for (const says of [1, 4_999, 5_001, 90_000]) expect(await zip({ name: "a.txt", data: Buffer.alloc(5_000, 65), says }), String(says)).toBe("ODD");
    expect(await zip({ name: "a.txt", data: "hello", packed: false, says: 4 })).toBe("ODD");
    expect(await zip({ name: "a.txt", data: Buffer.alloc(3 * MB, 65), says: 10 })).toBe("ODD");
    expect(await zip({ name: "a.txt", data: Buffer.alloc(3 * MB, 65) })).toBe("fine");
  });
  it("counts the list of an OpenDocument file like an archive inside, because it is opened as a whole", async () => {
    const list = { name: "META-INF/manifest.xml", data: Buffer.alloc(30 * MB, 32) };
    expect(await zip(list)).toBe("fine");
    expect(await zip({ name: "META-INF/manifest.xml", data: Buffer.alloc(33 * MB, 32) })).toBe("TOO_MUCH");
    expect(await zip(...Array.from({ length: 6 }, () => list))).toBe("TOO_MUCH");
  }, 180_000);
  it("gives an archive whose headers say something else to the scanner once more", async () => {
    expect(await zip({ name: "a.txt", data: "hello", headerSize: 0 })).toBe("fine");
    expect(scanned.length).toBe(1);
  });
  it("refuses more than can be checked", async () => {
    let deep = zipOf([{ name: "a.txt", data: "x" }]);
    for (let i = 0; i < 6; i += 1) deep = zipOf([{ name: "a.zip", data: deep }]);
    expect(await look("a.zip", deep)).toBe("TOO_MUCH");
    expect(await zip({ name: "large.zip", data: Buffer.concat([zipOf([{ name: "a.txt", data: "x" }]), Buffer.alloc(33 * MB)]) })).toBe("TOO_MUCH");
    expect(await look("a.zip", zipOf(Array.from({ length: 10_001 }, (_, i) => ({ name: `${i}`, data: "", packed: false }))))).toBe("TOO_MUCH");
  });
  it("wants an office file to be the one of its name", async () => {
    expect(await look("a.xlsx", docx())).toBe("NOT_AS_NAMED");
    expect(await look("a.ppt", ole("WordDocument"))).toBe("NOT_AS_NAMED");
    expect(await look("a.docx", zipOf([{ name: "a.txt", data: "x" }]))).toBe("NOT_AS_NAMED");
  });
});

describe("pictures", () => {
  it("are drawn anew, without where and with what they were taken", async () => {
    const original = await sharp({ create: { width: 900, height: 600, channels: 3, background: "blue" } })
      .withExif({ IFD0: { Make: "SecretCamera", Copyright: "SecretPerson" }, IFD3: { GPSLatitude: "51/1 30/1 0/1" } })
      .withMetadata({ orientation: 6 })
      .jpeg()
      .toBuffer();
    expect(original.includes("SecretCamera")).toBe(true);
    const { full, preview, type, width, height } = await drawAnew(Buffer.concat([original, Buffer.from("hidden behind")]), "JPEG");
    expect({ type, width, height }).toEqual({ type: "image/jpeg", width: 600, height: 900 });
    for (const picture of [full, preview]) {
      const { exif, xmp, iptc } = await sharp(picture).metadata();
      expect([exif, xmp, iptc]).toEqual([undefined, undefined, undefined]);
      expect(picture.includes("Secret") || picture.includes("hidden behind")).toBe(false);
    }
    expect(Math.max((await sharp(preview).metadata()).width, (await sharp(preview).metadata()).height)).toBe(480);
  });
  it("keep moving", async () => {
    const frames = await Promise.all(["red", "green", "blue"].map((background) => sharp({ create: { width: 20, height: 10, channels: 4, background } }).png().toBuffer()));
    const gif = await sharp(frames, { join: { animated: true } }).gif().toBuffer();
    const drawn = await drawAnew(gif, "GIF");
    expect({ pages: (await sharp(drawn.full).metadata()).pages, width: drawn.width, height: drawn.height }).toEqual({ pages: 3, width: 20, height: 10 });
  });
  it("are refused when they don't open or hold too many points", async () => {
    expect(await problemOf(drawAnew(Buffer.concat([Buffer.from("ffd8ff", "hex"), Buffer.alloc(100)]), "JPEG"))).toBe("PICTURE");
    const huge = await sharp({ create: { width: 9000, height: 6000, channels: 3, background: "white" } }).png().toBuffer();
    expect(huge.length).toBeLessThan(MB);
    expect(await problemOf(drawAnew(huge, "PNG"))).toBe("PICTURE");
    // 25 million points for all frames together; a WebP has less, because it takes most memory.
    const plain = (width: number, height: number) => sharp({ create: { width, height, channels: 3, background: "white" } });
    expect(await problemOf(drawAnew(await plain(5_100, 5_000).png().toBuffer(), "PNG"))).toBe("PICTURE");
    const wide = await plain(4_001, 3_000).webp().toBuffer();
    expect(await problemOf(drawAnew(wide, "WEBP"))).toBe("PICTURE");
    const frame = await sharp({ create: { width: 1_300, height: 1_000, channels: 4, background: "red" } }).png().toBuffer();
    const other = await sharp({ create: { width: 1_300, height: 1_000, channels: 4, background: "blue" } }).png().toBuffer();
    const long = await sharp(Array.from({ length: 20 }, (_, i) => (i % 2 ? frame : other)), { join: { animated: true } }).gif().toBuffer();
    expect(await problemOf(drawAnew(long, "GIF"))).toBe("PICTURE");
  });
});

describe("the scanner", () => {
  let clamd: FakeClamd;
  async function* of(bytes: Buffer) {
    yield bytes;
  }
  beforeAll(async () => {
    clamd = await fakeClamd();
  });
  afterAll(() => clamd.close().catch(() => undefined));
  beforeEach(() => {
    Object.assign(env, { CLAMAV_HOST: "127.0.0.1", CLAMAV_PORT: clamd.port });
    clamd.mode = "SCANS";
    forgetScannerVersion();
  });

  it("says clean, harmful, locked or too much, and never clean when it does not know", async () => {
    expect(await problemOf(assertClean(of(mp4(3 * MB))))).toBe("fine");
    expect(clamd.seen()).toBe(3 * MB);
    expect(await problemOf(assertClean(of(Buffer.concat([Buffer.alloc(MB), eicar(), Buffer.alloc(MB)]))))).toBe("INFECTED");
    expect(await problemOf(assertClean(of(tinyZip("a", Buffer.from("x"), { locked: true }))))).toBe("LOCKED");
    clamd.mode = "DIES";
    await expect(assertClean(of(Buffer.from("x")))).rejects.toMatchObject({ name: "ScannerTrouble", reached: true });
    await clamd.close();
    await expect(assertClean(of(Buffer.from("x")))).rejects.toMatchObject({ name: "ScannerTrouble", reached: false });
    await expect(scannerVersion()).rejects.toBeInstanceOf(ScannerTrouble);
    await clamd.open();
  });
  it("hands on an error of the bytes as it is", async () => {
    async function* broken() {
      yield Buffer.alloc(10);
      throw new Error("a block does not open");
    }
    await expect(assertClean(broken())).rejects.toThrow("a block does not open");
  });
  it("is ready only when it finds what it must", async () => {
    expect(await trySamples(3)).toMatchObject({ state: "OK", message: null });
    clamd.mode = "BLIND";
    expect(await trySamples(1)).toMatchObject({ state: "FAILED" });
    clamd.mode = "DIES";
    expect(await trySamples(1)).toMatchObject({ state: "FAILED" });
    await clamd.close();
    expect(await trySamples(1)).toMatchObject({ state: "AWAY" });
    await clamd.open();
  });
  it("knows how old its definitions are", () => {
    expect(definitionsOf("ClamAV 1.5.5/28210/Sun Dec 13 06:26:32 2026")?.toISOString()).toBe("2026-12-13T06:26:32.000Z");
    expect(definitionsOf("ClamAV 1.5.5")).toBeNull();
  });
  it("is a problem on the dashboard after five minutes away, at once when it finds nothing, and with old definitions", () => {
    const now = new Date("2026-12-20T12:00:00Z");
    const state = { id: "global", scanner: "OK", since: null, message: null, version: null, definitionsAt: new Date("2026-12-19T12:00:00Z"), testedAt: now, testedMb: 100, askedAt: now, infectedAt: null as Date | null, goodAt: now, failures: 0, closeFrom: null, updatedAt: now };
    expect(filesVerdicts(state, true, now)).toEqual({ SCANNER: { is: "GOOD" }, DEFINITIONS: { is: "GOOD" }, INFECTED: { is: "GOOD" } });
    expect(filesVerdicts({ ...state, scanner: "AWAY", since: new Date(now.getTime() - 60_000) }, true, now).SCANNER.is).toBe("DOUBT");
    expect(filesVerdicts({ ...state, scanner: "AWAY", since: new Date(now.getTime() - 6 * 60_000) }, true, now).SCANNER).toEqual({ is: "BAD", amount: 0 });
    expect(filesVerdicts({ ...state, scanner: "FAILED", since: now }, true, now).SCANNER).toEqual({ is: "BAD", amount: 1 });
    expect(filesVerdicts({ ...state, definitionsAt: new Date("2026-12-16T12:00:00Z") }, true, now).DEFINITIONS).toEqual({ is: "BAD", amount: 4 });
    expect(filesVerdicts({ ...state, infectedAt: new Date("2026-12-20T01:00:00Z") }, true, now).INFECTED).toEqual({ is: "BAD" });
    expect(filesVerdicts({ ...state, scanner: "FAILED" }, false, now).SCANNER.is).toBe("GOOD");
  });
});

describe("names, and ranges of a download", () => {
  it("cleans a name and keeps its ending", () => {
    // eslint-disable-next-line sonarjs/publicly-writable-directories -- a name to be cleaned; no file is touched
    expect(cleanFileName("C:\\temp\\..\\Report.pdf")).toBe("Report.pdf");
    expect(cleanFileName("../../etc/passwd")).toBe("passwd");
    expect(cleanFileName(".htaccess")).toBe("htaccess");
    expect(cleanFileName("a\u202Efdp.exe").includes("\u202E")).toBe(false);
    expect(cleanFileName("a\r\nb.txt")).not.toMatch(/[\r\n]/);
    const long = cleanFileName(`${"x".repeat(400)}.docx`);
    expect([long.length, long.endsWith(".docx")]).toEqual([200, true]);
  });
  it("keeps the names of files behind the text, where nobody can write one", () => {
    const files = [{ kind: "DOCUMENT" as const, name: "a --> <b>.pdf" }, { kind: "PICTURE" as const, name: "é.png" }];
    const stored = withFileNotes("<p>Hi</p>", files);
    expect(splitFileNotes(stored)).toEqual({ html: "<p>Hi</p>", files });
    expect(stored.slice("<p>Hi</p>".length).match(/-->/g)).toHaveLength(1);
    expect(splitFileNotes("<p>Hi</p>")).toEqual({ html: "<p>Hi</p>", files: [] });
  });
  it("reads one range, and gives everything for what it does not understand", () => {
    expect(rangeOf("bytes=0-", 100)).toEqual({ from: 0, to: 100 });
    expect(rangeOf("bytes=10-19", 100)).toEqual({ from: 10, to: 20 });
    expect(rangeOf("bytes=90-500", 100)).toEqual({ from: 90, to: 100 });
    expect(rangeOf("bytes=-5", 100)).toEqual({ from: 95, to: 100 });
    expect(rangeOf("bytes=-500", 100)).toEqual({ from: 0, to: 100 });
    for (const header of ["bytes=100-", "bytes=-0"]) expect(rangeOf(header, 100)).toBe("NONE");
    for (const header of [undefined, "", "bytes=-", "bytes=5-4", "bytes=0-1,5-6", "items=0-1", "bytes=a-b"]) expect(rangeOf(header, 100)).toBeNull();
  });
});
