/** The zip of a bulk résumé upload: every way one can be made to hurt, refused before or while it is unpacked. Invented files only. */
import zlib from "node:zlib";
import { describe, expect, it } from "vitest";
import { hrShownFileName, listHrResumeZip, unpackHrResume, ZIP_MAX_ENTRIES } from "../../src/services/hr-hiring/bulk/zip.js";
import { docxFile, pdfFile, zipFile } from "../helpers/hr-resume-files.js";

const pdf = pdfFile([["Asha Rao"]]);
const plain = (...names: string[]) => zipFile(names.map((name) => ({ name, data: pdf })));
const refusal = (buf: Buffer) => {
  try {
    listHrResumeZip(buf);
  } catch (error) {
    return error as { statusCode: number; code: string; message: string };
  }
  throw new Error("expected a refusal");
};
/** Changes the directory's entry `n`: the fields a real tool would never write that way. */
function forge(buf: Buffer, change: (buf: Buffer, at: number, end: number) => void, n = 0): Buffer {
  const out = Buffer.from(buf);
  const end = out.length - 22;
  let at = out.readUInt32LE(end + 16);
  for (let i = 0; i < n; i++) at += 46 + out.readUInt16LE(at + 28);
  change(out, at, end);
  return out;
}

describe("an honest zip", () => {
  it("lists the files with folders and system files left out, and unpacks each", async () => {
    const docx = docxFile(["Ben Cruz"]);
    const buf = zipFile([
      { name: "people/", data: Buffer.alloc(0) },
      { name: "people/Asha Rao.pdf", data: pdf },
      { name: "people/Ben.docx", data: docx },
      { name: "__MACOSX/people/._Asha Rao.pdf", data: Buffer.from("x") },
      { name: "people/.DS_Store", data: Buffer.from("x") },
      { name: "Thumbs.db", data: Buffer.from("x") }
    ]);
    const files = listHrResumeZip(buf);
    expect(files.map((f) => f.name)).toEqual(["Asha Rao.pdf", "Ben.docx"]);
    expect(await Promise.all(files.map((f) => unpackHrResume(buf, f)))).toEqual([pdf, docx]);
  });

  it("a folder written the old Windows way is a folder; a zip in the zip is only a file", () => {
    expect(listHrResumeZip(plain("cvs\\asha.pdf")).map((f) => f.name)).toEqual(["asha.pdf"]);
    expect(listHrResumeZip(zipFile([{ name: "more.zip", data: plain("a.pdf") }])).map((f) => f.name)).toEqual(["more.zip"]);
  });

  it("takes 50 files and refuses 51", () => {
    const names = (n: number) => Array.from({ length: n }, (_, i) => `${i}.pdf`);
    expect(listHrResumeZip(plain(...names(50)))).toHaveLength(50);
    expect(refusal(plain(...names(51)))).toMatchObject({ statusCode: 422, code: "HR_RESUME_ZIP_INVALID", message: expect.stringContaining("51 files") });
  });
});

describe("a hostile zip is refused whole", () => {
  it.each(["../../etc/passwd.pdf", "a/../../b.pdf", "/etc/a.pdf", "C:\\Windows\\a.pdf", "..\\a.pdf", "a\0.pdf"])("the name %j", (name) => {
    expect(refusal(plain("ok.pdf", name)).message).toContain("not safe to open");
  });

  it("a link", () => {
    expect(refusal(forge(plain("a.pdf"), (b, at) => b.writeUInt16LE(0o120777, at + 40))).message).toContain("not safe to open");
  });

  it("a password", () => {
    expect(refusal(forge(plain("a.pdf"), (b, at) => b.writeUInt16LE(1, at + 8))).message).toContain("password");
  });

  it("a bomb by its declared sizes: one file, all together, and by ratio", () => {
    const zeros = (mb: number, name: string) => ({ name, data: Buffer.alloc(mb * 1024 * 1024) });
    expect(refusal(zipFile([zeros(4, "a.pdf")])).message).toContain("too large once unpacked");
    expect(refusal(forge(plain("a.pdf"), (b, at) => b.writeUInt32LE(200 * 1024 * 1024, at + 24))).message).toContain("too large once unpacked");
    const noisy = zipFile([{ name: "a.pdf", data: pdf }, { name: "b.pdf", data: pdf }]);
    expect(refusal(forge(forge(noisy, (b, at) => b.writeUInt32LE(900_000, at + 24)), (b, at) => b.writeUInt32LE(900_000, at + 24), 1)).message).toContain("too large once unpacked");
  });

  it("two entries that share bytes", () => {
    const two = plain("a.pdf", "b.pdf");
    const first = forge(two, (b, at) => b.writeUInt32LE(0, at + 42), 1);
    expect(refusal(first).message).toContain("damaged");
  });

  it("zip64 marks, a second disk, too many entries, a directory outside the file", () => {
    expect(refusal(forge(plain("a.pdf"), (b, _at, end) => b.writeUInt16LE(0xffff, end + 10))).code).toBe("HR_RESUME_ZIP_INVALID");
    expect(refusal(forge(plain("a.pdf"), (b, at) => b.writeUInt32LE(0xffffffff, at + 24))).code).toBe("HR_RESUME_ZIP_INVALID");
    expect(refusal(forge(plain("a.pdf"), (b, _at, end) => b.writeUInt16LE(1, end + 4))).message).toContain("damaged");
    expect(refusal(zipFile(Array.from({ length: ZIP_MAX_ENTRIES + 1 }, (_, i) => ({ name: `d${i}/`, data: Buffer.alloc(0) })))).message).toContain("too many");
    expect(refusal(forge(plain("a.pdf"), (b, _at, end) => b.writeUInt32LE(b.length + 5, end + 16))).message).toContain("damaged");
  });

  it("not a zip, cut short, empty, and only folders", () => {
    for (const buf of [Buffer.alloc(0), Buffer.from("%PDF-1.4 hello, this is no zip file at all"), plain("a.pdf").subarray(0, 60)]) expect(refusal(buf).message).toContain("damaged");
    expect(refusal(zipFile([])).message).toContain("no files");
    expect(refusal(zipFile([{ name: "empty/", data: Buffer.alloc(0) }])).message).toContain("no files");
  });
});

describe("unpacking one file", () => {
  it("stops at the size the zip declares, so a small declared size cannot hide a large file", async () => {
    const buf = zipFile([{ name: "a.pdf", data: Buffer.alloc(900_000, 1), declared: 100 }]);
    await expect(unpackHrResume(buf, listHrResumeZip(buf)[0]!)).rejects.toMatchObject({ reason: "DAMAGED" });
  });

  it("refuses a file over 5 MB without unpacking it, a method nobody uses, and bytes that do not unpack", async () => {
    const file = { name: "a.pdf", size: 6 * 1024 * 1024, packed: 10, method: 8, crc: 0, dataAt: 0 };
    await expect(unpackHrResume(Buffer.alloc(10), file)).rejects.toMatchObject({ reason: "TOO_LARGE" });
    await expect(unpackHrResume(Buffer.alloc(10), { ...file, size: 10, method: 12 })).rejects.toMatchObject({ reason: "DAMAGED" });
    await expect(unpackHrResume(Buffer.from("not deflate"), { ...file, size: 10, packed: 11 })).rejects.toMatchObject({ reason: "DAMAGED" });
  });

  it("refuses bytes that do not match the zip's checksum", async () => {
    const buf = forge(plain("a.pdf"), (b, at) => b.writeUInt32LE((b.readUInt32LE(at + 16) ^ 1) >>> 0, at + 16));
    await expect(unpackHrResume(buf, listHrResumeZip(buf)[0]!)).rejects.toMatchObject({ reason: "DAMAGED" });
  });

  it("takes a stored (uncompressed) file, as a copy", async () => {
    const buf = Buffer.from("hello world");
    const out = await unpackHrResume(buf, { name: "a", size: 5, packed: 5, method: 0, crc: zlib.crc32(Buffer.from("world")), dataAt: 6 });
    buf.fill(0);
    expect(out.toString()).toBe("world");
  });
});

describe("the shown name", () => {
  it("is the last part, without control or direction-changing characters, and short", () => {
    expect(hrShownFileName("a/b/Asha\u202Efdp.exe\u0007.pdf")).toBe("Ashafdp.exe.pdf");
    expect(hrShownFileName(`${"x".repeat(300)}.docx`)).toHaveLength(120);
  });
});

it("the helper's zips are real: Node can read them", () => {
  expect(zlib.inflateRawSync(plain("a.pdf").subarray(30 + 5, -22 - 46 - 5))).toEqual(pdf);
});
