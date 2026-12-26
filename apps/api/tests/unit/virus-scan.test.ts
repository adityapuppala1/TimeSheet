/**
 * The upload malware gate, tested against a real socket speaking clamd's protocol.
 *
 * WHY A FAKE DAEMON RATHER THAN A MOCKED MODULE. What is being tested is the wire protocol — the
 * `zINSTREAM\0` command, the big-endian length prefixes, the zero-length terminator, and the shape
 * of the reply. Mocking `net` would assert that the code calls the functions it calls, which is not
 * the thing that breaks. A tiny TCP server that speaks clamd back is barely more work and tests the
 * only part that can actually be wrong.
 *
 * THE CENTRAL PROPERTY IS THE FAIL-CLOSED ONE. "Scanning is on but the scanner is unreachable" must
 * refuse the upload. An enabled scanner that passes files through when it cannot reach the daemon
 * is worse than no scanner, because an admin has been told files are scanned — so that case gets
 * as much attention here as an actual detection.
 */
import fs from "node:fs";
import net from "node:net";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const settings = { virusScanEnabled: true };
vi.mock("../../src/config/prisma.js", () => ({
  prisma: { globalTicketSettings: { findUnique: async () => settings } }
}));

let port = 0;
const envMock = { CLAMAV_HOST: "127.0.0.1", CLAMAV_PORT: 0 };
vi.mock("../../src/config/env.js", () => ({ env: new Proxy({}, { get: (_t, k) => (envMock as never)[k] }) }));

const { eicar, tinyZip, deepZip } = await import("../../src/services/virus-scan-samples.js");
const { assertScannerWorks, assertUploadIsClean, testVirusScanner } = await import("../../src/services/virus-scan.service.js");

/** A stand-in clamd. `reply` is what it answers after the stream terminator arrives. */
function fakeClamd(reply: (received: Buffer) => string | null): Promise<net.Server> {
  return new Promise((resolve) => {
    const server = net.createServer((socket) => {
      const received = Buffer.alloc(26 * 1024 * 1024);
      let length = 0;
      // Where the next length prefix starts, after "zINSTREAM" and its NUL.
      let frame = 10;
      socket.on("data", (data) => {
        length += data.copy(received, length);
        const all = received.subarray(0, length);
        const text = all.toString("latin1", 0, 10);
        // PING is answered immediately; INSTREAM waits for the four zero bytes that end the stream.
        if (text.startsWith("zPING")) {
          socket.end("PONG\0");
          return;
        }
        if (text.startsWith("zVERSION")) {
          socket.end("ClamAV 1.0.0/27000/Thu Jan  1 00:00:00 2026\0");
          return;
        }
        // The zero LENGTH, not any four zero bytes: a file can hold those.
        while (frame + 4 <= length && all.readUInt32BE(frame) !== 0) frame += 4 + all.readUInt32BE(frame);
        if (frame + 4 === length) {
          const answer = reply(all);
          if (answer === null) socket.destroy(); // simulates a daemon that dies mid-scan
          else socket.end(answer);
        }
      });
    });
    server.listen(0, "127.0.0.1", () => {
      port = (server.address() as net.AddressInfo).port;
      envMock.CLAMAV_PORT = port;
      resolve(server);
    });
  });
}

let server: net.Server | undefined;
beforeEach(() => {
  settings.virusScanEnabled = true;
});
afterEach(async () => {
  if (server) await new Promise((r) => server!.close(r));
  server = undefined;
});

describe("assertUploadIsClean", () => {
  it("does nothing at all when the workspace has scanning off", async () => {
    settings.virusScanEnabled = false;
    // No daemon is listening on this port, and that must not matter: the default configuration of
    // every existing deployment has no scanner, and uploads have to keep working.
    envMock.CLAMAV_PORT = 1;
    await expect(assertUploadIsClean(Buffer.from("anything"), "notes.txt")).resolves.toEqual({ scanned: false, clean: true });
  });

  it("passes a clean file", async () => {
    server = await fakeClamd(() => "stream: OK\0");
    await expect(assertUploadIsClean(Buffer.from("harmless"), "notes.txt")).resolves.toMatchObject({ scanned: true, clean: true });
  });

  it("refuses an infected file and names the signature", async () => {
    server = await fakeClamd(() => "stream: Eicar-Test-Signature FOUND\0");
    await expect(assertUploadIsClean(Buffer.from("x5o!"), "invoice.pdf")).rejects.toThrow(/Eicar-Test-Signature/);
    await expect(assertUploadIsClean(Buffer.from("x5o!"), "invoice.pdf")).rejects.toThrow(/invoice\.pdf/);
  });

  it("REFUSES the upload when the scanner cannot be reached", async () => {
    // The property the whole feature rests on. Nothing is listening here.
    envMock.CLAMAV_PORT = 1;
    await expect(assertUploadIsClean(Buffer.from("harmless"), "notes.txt")).rejects.toThrow(/couldn't be scanned/i);
  });

  it("refuses when the daemon drops the connection mid-scan", async () => {
    // A half-answer is not a pass. This is the failure a naive implementation reports as success,
    // because it never received the word FOUND.
    server = await fakeClamd(() => null);
    await expect(assertUploadIsClean(Buffer.from("harmless"), "notes.txt")).rejects.toThrow(/couldn't be scanned/i);
  });

  it("refuses when the daemon reports its own error", async () => {
    server = await fakeClamd(() => "INSTREAM size limit exceeded. ERROR\0");
    await expect(assertUploadIsClean(Buffer.from("big"), "big.zip")).rejects.toThrow(/couldn't be scanned/i);
  });

  it("sends the file's actual bytes, length-prefixed and terminated", async () => {
    // Pins the protocol, which is the part a refactor would silently break: a scanner that receives
    // the wrong bytes answers OK to everything.
    let received: Buffer | undefined;
    server = await fakeClamd((all) => {
      received = all;
      return "stream: OK\0";
    });
    const payload = Buffer.from("the quick brown fox");
    await assertUploadIsClean(payload, "fox.txt");

    const text = received!.toString("latin1");
    expect(text.startsWith("zINSTREAM\0")).toBe(true);
    // After the command: a 4-byte big-endian length, the payload, then four zero bytes.
    const body = received!.subarray("zINSTREAM\0".length);
    expect(body.readUInt32BE(0)).toBe(payload.length);
    expect(body.subarray(4, 4 + payload.length).equals(payload)).toBe(true);
    expect(body.subarray(body.length - 4).equals(Buffer.from([0, 0, 0, 0]))).toBe(true);
  });
});

/** Real files made with 7-Zip and pypdf; the password is not empty where the name says "locked". */
const FIXTURES = fileURLToPath(new URL("../fixtures/locked-files/", import.meta.url));
const fixture = (name: string) => fs.readFileSync(FIXTURES + name);
const LOCKED = ["zip-zipcrypto.zip", "zip-aes.zip", "zip-with-locked-zip.zip", "pdf-locked-rc4.pdf", "pdf-locked-aes128.pdf", "pdf-locked-aes256.pdf"];
const OPEN = ["zip-plain.zip", "pdf-plain.pdf", "pdf-noedit-rc4.pdf", "pdf-noedit-aes128.pdf", "pdf-noedit-aes256.pdf"];

/** An Office container: its magic bytes, then `at` the given sector the start of a stream. */
function ole(...sectors: Buffer[]): Buffer {
  const file = Buffer.alloc(512 * (sectors.length + 2));
  Buffer.from("d0cf11e0a1b11ae1", "hex").copy(file);
  sectors.forEach((sector, i) => sector.copy(file, 512 * (i + 1)));
  return file;
}
const word = (flags: number) => {
  const start = Buffer.alloc(32);
  start.writeUInt16LE(0xa5ec, 0);
  start.writeUInt16LE(0x00c1, 2);
  start.writeUInt16LE(flags, 10);
  return start;
};
const excel = (nextRecord: number) => {
  const start = Buffer.alloc(32);
  Buffer.from([0x09, 0x08, 0x10, 0x00, 0x00, 0x06, 0x05, 0x00]).copy(start);
  start.writeUInt16LE(nextRecord, 20);
  return start;
};

/** A ZIP of one deflated entry whose directory may lie about the size. */
function deflatedZip(name: string, packed: Buffer, size: number): Buffer {
  const zip = tinyZip(name, packed);
  const central = zip.indexOf(Buffer.from([0x50, 0x4b, 1, 2]));
  zip.writeUInt16LE(8, 8);
  zip.writeUInt16LE(8, central + 10);
  zip.writeUInt32LE(size, 22);
  zip.writeUInt32LE(size, central + 24);
  return zip;
}

describe("files the scanner cannot look inside, when it says OK", () => {
  beforeEach(async () => {
    server = await fakeClamd(() => "stream: OK\0");
  });
  const check = (bytes: Buffer, name = "file") => assertUploadIsClean(bytes, name);
  const refusedAsLocked = /protected with a password/;

  it.each(LOCKED)("refuses %s", async (name) => {
    await expect(check(fixture(name), name)).rejects.toMatchObject({ statusCode: 422, message: expect.stringMatching(refusedAsLocked) });
  });

  it.each(OPEN)("accepts %s", async (name) => {
    await expect(check(fixture(name), name)).resolves.toMatchObject({ clean: true });
  });

  it("refuses Office files with a password, new and old, and accepts the others", async () => {
    await expect(check(ole(Buffer.from("EncryptedPackage", "utf16le")))).rejects.toThrow(refusedAsLocked);
    await expect(check(ole(word(0x0100)))).rejects.toThrow(refusedAsLocked);
    await expect(check(ole(excel(0x002f)))).rejects.toThrow(refusedAsLocked);
    await expect(check(ole(word(0), excel(0x0042)))).resolves.toMatchObject({ clean: true });
  });

  it("finds a locked file inside another one, however it is named or hidden", async () => {
    const inner = zlib.deflateRawSync(fixture("zip-aes.zip"));
    await expect(check(deflatedZip("photo.jpg", inner, fixture("zip-aes.zip").length))).rejects.toThrow(refusedAsLocked);
    // Empty blocks in front, so that the first bytes show nothing.
    const hidden = Buffer.concat([...Array<Buffer>(400).fill(Buffer.from([0, 0, 0, 0xff, 0xff])), inner]);
    await expect(check(deflatedZip("photo.jpg", hidden, 4))).rejects.toThrow(refusedAsLocked);
    await expect(check(tinyZip("scan.pdf", fixture("pdf-locked-aes256.pdf")))).rejects.toThrow(refusedAsLocked);
    // Bytes in front of the archive (a self-extracting file).
    await expect(check(Buffer.concat([Buffer.from("MZ program"), tinyZip("a.zip", fixture("zip-aes.zip"))]))).rejects.toThrow(refusedAsLocked);
  });

  it("refuses an archive that holds more than can be checked", async () => {
    const tooMuch = /more than the virus scanner can check/;
    await expect(check(deflatedZip("big.txt", zlib.deflateRawSync(Buffer.from("x")), 200 * 1024 * 1024))).rejects.toThrow(tooMuch);
    await expect(check(deepZip())).rejects.toThrow(tooMuch);
    // The directory says 10 bytes; it is an archive of 101 MB.
    const bomb = zlib.deflateRawSync(Buffer.concat([tinyZip("a", Buffer.alloc(1)), Buffer.alloc(101 * 1024 * 1024)]), { level: 1 });
    await expect(check(deflatedZip("a.zip", bomb, 10))).rejects.toThrow(tooMuch);
  // Unpacks 100 MB; slow when the whole suite shares the machine.
  }, 90_000);

  it("finds a locked file behind other bytes, inside a ZIP or an old Office file", async () => {
    const program = Buffer.concat([Buffer.from("MZ a program"), fixture("zip-aes.zip")]);
    await expect(check(tinyZip("setup.exe", program))).rejects.toThrow(refusedAsLocked);
    await expect(check(deflatedZip("setup.exe", zlib.deflateRawSync(program), program.length))).rejects.toThrow(refusedAsLocked);
    await expect(check(ole(word(0), fixture("zip-aes.zip")))).rejects.toThrow(refusedAsLocked);
    // Much more data behind the archive than its comment can hold.
    const packed = deflatedZip("a.bin", zlib.deflateRawSync(program), program.length);
    await expect(check(Buffer.concat([packed, Buffer.alloc(70_000)]))).rejects.toThrow(refusedAsLocked);
  });

  it("refuses packing the scanner cannot read: other ZIP methods, ZIP64, a renamed 7z or RAR", async () => {
    const odd = /packed in a way/;
    const lzma = tinyZip("a.txt", Buffer.from("x"));
    lzma.writeUInt16LE(14, lzma.indexOf(Buffer.from([0x50, 0x4b, 1, 2])) + 10);
    await expect(check(lzma)).rejects.toThrow(odd);
    const zip64 = tinyZip("a.txt", Buffer.from("x"));
    zip64.writeUInt32LE(0xffffffff, zip64.indexOf(Buffer.from([0x50, 0x4b, 1, 2])) + 24);
    await expect(check(zip64)).rejects.toThrow(odd);
    await expect(check(Buffer.concat([Buffer.from("377abcaf271c", "hex"), Buffer.alloc(40)]))).rejects.toThrow(odd);
    await expect(check(Buffer.concat([Buffer.from("Rar!\u001a\u0007\u0001\0", "latin1"), Buffer.alloc(40)]))).rejects.toThrow(odd);
  });

  it("refuses a ZIP that does not name all it holds, which some programs still open", async () => {
    const odd = /packed in a way/;
    const zip = fixture("zip-plain.zip");
    const end = zip.indexOf(Buffer.from([0x50, 0x4b, 5, 6]));
    const broken = Buffer.from(zip);
    broken.writeUInt32LE(broken.readUInt32LE(end + 12) + 1, end + 12);
    const fakes = Buffer.alloc(60 * 22);
    for (let i = 0; i < 60; i++) Buffer.from([0x50, 0x4b, 5, 6]).copy(fakes, i * 22);
    for (const bytes of [zip.subarray(0, end), broken, Buffer.concat([zip, tinyZip("a.txt", Buffer.from("x"))]), Buffer.concat([zip, fakes])]) {
      await expect(check(bytes)).rejects.toThrow(odd);
    }
  });

  it("looks into every archive of a document that holds several", async () => {
    const program = zlib.deflateRawSync(fixture("zip-aes.zip"));
    const first = deflatedZip("a.zip", program, fixture("zip-aes.zip").length);
    await expect(check(ole(word(0), first, fixture("zip-plain.zip")))).rejects.toThrow(refusedAsLocked);
    await expect(check(ole(word(0), fixture("zip-plain.zip"), fixture("zip-plain.zip")))).resolves.toMatchObject({ clean: true });
  });

  it("finds the password of old Office files behind another record, and of the oldest versions", async () => {
    const sheet = (version: number, ...records: number[]) => {
      const start = Buffer.alloc(40);
      [0x0809, 8, version, 5, 0, 0, ...records.flatMap((type) => [type, 0])].forEach((n, i) => start.writeUInt16LE(n, i * 2));
      return start;
    };
    await expect(check(ole(sheet(0x0600, 0x0086, 0x002f)))).rejects.toThrow(refusedAsLocked);
    await expect(check(ole(sheet(0x0500, 0x002f)))).rejects.toThrow(refusedAsLocked);
    await expect(check(ole(sheet(0x0600, 0x0086, 0x0042)))).resolves.toMatchObject({ clean: true });
    const word95 = word(0x0100);
    word95.writeUInt16LE(0xa5dc, 0);
    word95.writeUInt16LE(0x0068, 2);
    await expect(check(ole(word95))).rejects.toThrow(refusedAsLocked);
  });

  it("reads a PDF's record as a PDF reader does", async () => {
    const edit = (name: string, change: (text: string) => string) => Buffer.from(change(fixture(name).toString("latin1")), "latin1");
    // NUL is white space in a PDF.
    await expect(check(edit("pdf-locked-aes128.pdf", (t) => t.replace(/\/Encrypt\s+/, "/Encrypt\0 ")))).rejects.toThrow(refusedAsLocked);
    // A record that opens, inside the one that does not.
    const inner = /obj\s*(<<[\s\S]*?\/Filter \/Standard[\s\S]*?>>)\s*endobj/.exec(fixture("pdf-noedit-aes128.pdf").toString("latin1"))![1]!;
    await expect(check(edit("pdf-locked-aes128.pdf", (t) => t.replace(/<<(?=[^<]*\/Filter \/Standard)/, () => `<< /Zz ${inner} `)))).rejects.toThrow(refusedAsLocked);
    // The real record behind a comment, and one that opens in another comment.
    const number = /\/Encrypt\s+(\d+) 0 R/.exec(fixture("pdf-locked-aes128.pdf").toString("latin1"))![1]!;
    for (const hidden of [`${number}%\n0 obj`, `${number}%7\n0 obj`, `${number} 0%7 0\nobj`]) {
      const bytes = edit("pdf-locked-aes128.pdf", (t) => `${t.replace(`\n${number} 0 obj`, () => `\n${hidden}`)}\n%${number} 0 obj ${inner}\n`);
      await expect(check(bytes)).rejects.toThrow(refusedAsLocked);
    }
    // Saved many times: each save names the same record again.
    const saved = edit("pdf-noedit-aes128.pdf", (t) => t + (/trailer[\s\S]*$/.exec(t)![0] + "\n").repeat(40));
    await expect(check(saved)).resolves.toMatchObject({ clean: true });
  });

  it("answers quickly for a file made to waste time", async () => {
    const started = Date.now();
    await check(Buffer.concat([fixture("pdf-noedit-aes128.pdf"), Buffer.from("/ID[(".repeat(800_000))]));
    expect(Date.now() - started).toBeLessThan(1500);
  });

  it("checks two files at a time, and gives every one its turn", async () => {
    const files = [...Array<string>(6).fill("zip-plain.zip"), "zip-aes.zip", ...Array<string>(6).fill("pdf-noedit-aes256.pdf")];
    const answers = await Promise.allSettled(files.map((name) => check(fixture(name))));
    expect(answers.map((a) => a.status)).toEqual(files.map((name) => (name === "zip-aes.zip" ? "rejected" : "fulfilled")));
  });

  it("does not take a decoy record in a PDF for the real one", async () => {
    const decoy = fixture("pdf-noedit-aes256.pdf");
    await expect(check(Buffer.concat([decoy, fixture("pdf-locked-aes256.pdf")]))).rejects.toThrow(refusedAsLocked);
    const named = Buffer.from(fixture("pdf-locked-aes128.pdf").toString("latin1").replace("/Encrypt", "/#45ncrypt"), "latin1");
    await expect(check(named)).rejects.toThrow(refusedAsLocked);
  });

  it("accepts damaged files and plain text about encryption: clamd has read them", async () => {
    await expect(check(Buffer.from("a photo with PK\u0005\u0006 in it, by chance, and more data"))).resolves.toMatchObject({ clean: true });
    await expect(check(Buffer.from("%PDF-1.4 the /Encrypt entry is explained here"))).resolves.toMatchObject({ clean: true });
    await expect(check(Buffer.alloc(0))).resolves.toMatchObject({ clean: true });
  });
});

describe("a ZIP whose entry headers do not say what its directory says", () => {
  it("is written again with clean headers and scanned a second time", async () => {
    const zip = tinyZip("a.txt", eicar());
    // The entry's own sizes say "see the ZIP64 record": a real clamd answers OK for this one.
    zip.writeUInt32LE(0xffffffff, 18);
    zip.writeUInt32LE(0xffffffff, 22);
    const seen: Buffer[] = [];
    server = await fakeClamd((all) => {
      seen.push(Buffer.from(all));
      return seen.length === 1 ? "stream: OK\0" : FOUND_EICAR;
    });
    await expect(assertUploadIsClean(zip, "a.zip")).rejects.toThrow(/identified it as .*EICAR/);
    const again = seen[1]!.subarray(14);
    expect(again.readUInt32LE(18)).toBe(eicar().length);
    expect(again.includes(eicar())).toBe(true);
  });

  it("an ordinary ZIP is scanned once", async () => {
    let scans = 0;
    server = await fakeClamd(() => {
      scans += 1;
      return "stream: OK\0";
    });
    await assertUploadIsClean(fixture("zip-plain.zip"), "a.zip");
    expect(scans).toBe(1);
  });
});

describe("what a refusal says", () => {
  it.each([
    ["Heuristics.Encrypted.PDF", /protected with a password/],
    ["Heuristics.Limits.Exceeded.MaxFileSize", /more than the virus scanner can check/]
  ])("%s is not called malware", async (signature, message) => {
    server = await fakeClamd(() => `stream: ${signature} FOUND\0`);
    const refusal = assertUploadIsClean(Buffer.from("x"), "a.zip");
    await expect(refusal).rejects.toThrow(message);
    await expect(refusal).rejects.not.toThrow(/Heuristics/);
  });

  it("keeps the scanner's address and error for the log", async () => {
    envMock.CLAMAV_PORT = 1;
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const refusal = assertUploadIsClean(Buffer.from("x"), "a.txt");
    await expect(refusal).rejects.toMatchObject({ statusCode: 503 });
    await expect(refusal).rejects.not.toThrow(/127\.0\.0\.1|ECONNREFUSED/);
    expect(log.mock.calls.flat().join(" ")).toMatch(/ECONNREFUSED/);
    log.mockRestore();
  });
});

const FOUND_EICAR = "stream: Win.Test.EICAR_HDB-1 FOUND\0";
/** A clamd with the recommended settings. */
function goodScanner(all: Buffer): string {
  if (all.includes(eicar())) return FOUND_EICAR;
  if (all.length > 1024 * 1024) return "stream: OK\0";
  if (all.includes("sample.txt")) return "stream: Heuristics.Encrypted.Zip FOUND\0";
  return all.includes("39.zip") ? "stream: Heuristics.Limits.Exceeded.MaxRecursion FOUND\0" : "stream: OK\0";
}

describe("assertScannerWorks: before scanning is switched on", () => {
  it("refuses while the scanner does not work", async () => {
    settings.virusScanEnabled = false;
    envMock.CLAMAV_PORT = 1;
    await expect(assertScannerWorks()).rejects.toMatchObject({ statusCode: 409, code: "VIRUS_SCANNER_NOT_WORKING" });
  });

  it("allows it with a working scanner, and does not test again when it is already on", async () => {
    settings.virusScanEnabled = false;
    server = await fakeClamd(goodScanner);
    await expect(assertScannerWorks()).resolves.toBeUndefined();
    settings.virusScanEnabled = true;
    envMock.CLAMAV_PORT = 1;
    await expect(assertScannerWorks()).resolves.toBeUndefined();
  });
});

describe("testVirusScanner", () => {
  it("reports a reachable daemon and its version", async () => {
    server = await fakeClamd(goodScanner);
    const result = await testVirusScanner();
    expect(result).toMatchObject({ ok: true, version: expect.stringMatching(/ClamAV/) });
    // The fake's signatures are from January 2026.
    expect(result.notes).toEqual([expect.stringMatching(/signatures are \d+ days old/)]);
  });

  it("fails a scanner that answers but recognises nothing", async () => {
    server = await fakeClamd(() => "stream: OK\0");
    await expect(testVirusScanner()).resolves.toMatchObject({ ok: false, message: expect.stringMatching(/did not recognise/) });
  });

  it("fails a scanner that does not look inside ZIP files", async () => {
    server = await fakeClamd((all) => (all.includes(eicar()) && !all.includes("PK") ? FOUND_EICAR : "stream: OK\0"));
    await expect(testVirusScanner()).resolves.toMatchObject({ ok: false, message: expect.stringMatching(/ZIP/) });
  });

  it("says which settings to change on a scanner with its defaults", async () => {
    server = await fakeClamd((all) => {
      if (all.length > 20 * 1024 * 1024) return "INSTREAM size limit exceeded. ERROR\0";
      return all.includes(eicar()) ? FOUND_EICAR : "stream: OK\0";
    });
    const { ok, notes } = await testVirusScanner();
    expect(ok).toBe(true);
    for (const word of ["StreamMaxLength", "AlertEncrypted", "AlertExceedsMax"]) expect(notes!.join(" ")).toContain(word);
  });

  it("returns a failure rather than throwing when nothing is listening", async () => {
    envMock.CLAMAV_PORT = 1;
    const result = await testVirusScanner();
    expect(result.ok).toBe(false);
    expect(result.message).toMatch(/couldn't reach clamd/i);
  });
});
