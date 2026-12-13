/**
 * `requirements-doc-import.service.ts` — text extraction for Requirements Studio's "import an
 * existing PRD/BRD" upload and the HR policy AI draft.
 *
 * The parsers run in a worker thread now (requirements-doc-extract.worker.ts), so nothing here mocks
 * them: every fixture is built at runtime — a real DOCX (a small zip writer below), a real PDF (with
 * exact xref offsets, which is what the old pdf.js build inside pdf-parse is picky about), and zip
 * bombs — and goes through the real worker. No binary fixture is committed.
 *
 * What is pinned: the DOCX central-directory check refuses a bomb before anything is inflated; a PDF
 * is read for at most 300 pages and stops collecting text past EXTRACT_MAX_CHARS; and a worker that
 * hangs, runs out of memory or dies becomes a clean 422, never a crash (through the workerUrl seam).
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import zlib from "node:zlib";
import { afterAll, describe, expect, it } from "vitest";

const {
  extractRequirementsImportText,
  docxZipProblem,
  CORRUPT_MESSAGE,
  UNREADABLE_MESSAGE,
  EXTRACT_MAX_CHARS,
  EXTRACT_MAX_PDF_PAGES,
  DOCX_MAX_ENTRY_BYTES
} = await import("../../src/services/requirements-doc-import.service.js");
const { POLICY_DRAFT_CHUNK_CHARS, POLICY_DRAFT_MAX_CHUNKS } = await import("../../src/services/hr-policy-ai-draft-prompt.js");

/* ---------------- fixtures, built at runtime ---------------- */

interface ZipEntry {
  name: string;
  data: Buffer;
}

/** A real zip (deflate), enough for mammoth. */
function zip(entries: ZipEntry[]): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const e of entries) {
    const name = Buffer.from(e.name, "utf8");
    const packed = zlib.deflateRawSync(e.data);
    const crc = zlib.crc32(e.data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(packed.length, 18);
    local.writeUInt32LE(e.data.length, 22);
    local.writeUInt16LE(name.length, 26);
    locals.push(local, name, packed);
    centrals.push(centralEntry(e.name, packed.length, e.data.length, offset, crc));
    offset += local.length + name.length + packed.length;
  }
  return Buffer.concat([...locals, ...centrals, eocd(entries.length, Buffer.concat(centrals).length, offset)]);
}

function centralEntry(nameText: string, compressed: number, size: number, localOffset = 0, crc = 0): Buffer {
  const name = Buffer.from(nameText, "utf8");
  const c = Buffer.alloc(46);
  c.writeUInt32LE(0x02014b50, 0);
  c.writeUInt16LE(20, 4);
  c.writeUInt16LE(20, 6);
  c.writeUInt16LE(8, 10);
  c.writeUInt32LE(crc, 16);
  c.writeUInt32LE(compressed, 20);
  c.writeUInt32LE(size, 24);
  c.writeUInt16LE(name.length, 28);
  c.writeUInt32LE(localOffset, 42);
  return Buffer.concat([c, name]);
}

function eocd(count: number, dirSize: number, dirOffset: number): Buffer {
  const e = Buffer.alloc(22);
  e.writeUInt32LE(0x06054b50, 0);
  e.writeUInt16LE(count, 8);
  e.writeUInt16LE(count, 10);
  e.writeUInt32LE(dirSize, 12);
  e.writeUInt32LE(dirOffset, 16);
  return e;
}

/** Only a central directory, with whatever sizes it claims: docxZipProblem never reads past it. */
function claimedZip(entries: Array<{ name: string; compressed: number; size: number }>): Buffer {
  const dir = Buffer.concat(entries.map((e) => centralEntry(e.name, e.compressed, e.size)));
  return Buffer.concat([dir, eocd(entries.length, dir.length, 0)]);
}

const xml = (s: string) => Buffer.from(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>${s}`, "utf8");

function docx(paragraphs: string[]): Buffer {
  const body = paragraphs.map((p) => `<w:p><w:r><w:t>${p}</w:t></w:r></w:p>`).join("");
  return zip([
    {
      name: "[Content_Types].xml",
      data: xml(
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'
      )
    },
    {
      name: "_rels/.rels",
      data: xml(
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>'
      )
    },
    { name: "word/document.xml", data: xml(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`) }
  ]);
}

/**
 * A real PDF, one page per string (plain letters, digits and spaces only), with exact xref offsets.
 * Padded past 64 KB with a comment line: the pdf.js 1.10 build inside pdf-parse refuses ("bad XRef
 * entry") many hand-built files smaller than its 64 KB chunk, while real small PDFs (a 40 KB
 * Chrome-printed one was checked) read fine in the worker and in the main thread alike.
 */
function pdf(pages: string[]): Buffer {
  const objects: string[] = [];
  const n = pages.length;
  const font = 3 + 2 * n;
  objects.push("<< /Type /Catalog /Pages 2 0 R >>");
  objects.push(`<< /Type /Pages /Kids [${pages.map((_, i) => `${3 + 2 * i} 0 R`).join(" ")}] /Count ${n} >>`);
  pages.forEach((text, i) => {
    const stream = `BT /F1 10 Tf 20 700 Td (${text}) Tj ET`;
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents ${4 + 2 * i} 0 R /Resources << /Font << /F1 ${font} 0 R >> >> >>`);
    objects.push(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
  });
  objects.push("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
  let out = `%PDF-1.4\n%${"x".repeat(70_000)}\n`;
  const offsets: number[] = [];
  objects.forEach((body, i) => {
    offsets.push(out.length);
    out += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const o of offsets) out += `${String(o).padStart(10, "0")} 00000 n \n`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, "latin1");
}

/** Throwaway worker scripts for the failure seam, written outside the repo. */
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "extract-worker-"));
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));
function workerScript(name: string, source: string): URL {
  const file = path.join(tmp, name);
  fs.writeFileSync(file, source);
  return pathToFileURL(file);
}

/* ---------------- tests ---------------- */

describe("extractRequirementsImportText", () => {
  it("round-trips a .txt file as-is, without a worker", async () => {
    const result = await extractRequirementsImportText({ buffer: Buffer.from("Plain text requirements doc."), originalname: "notes.txt" });
    expect(result.text).toBe("Plain text requirements doc.");
  });

  it("refuses an unsupported extension with a clear message", async () => {
    await expect(extractRequirementsImportText({ buffer: Buffer.from("binary"), originalname: "legacy.doc" })).rejects.toMatchObject({
      statusCode: 422,
      message: expect.stringContaining("PDF, Word (.docx), Markdown (.md) or plain text")
    });
  });

  it("extracts text from a real .docx in the worker", async () => {
    const result = await extractRequirementsImportText({ buffer: docx(["Casual Leave: 12 days per year.", "Work starts at 9:30 AM."]), originalname: "policy.docx" });
    expect(result.text).toContain("Casual Leave: 12 days per year.");
    expect(result.text).toContain("Work starts at 9:30 AM.");
  });

  it("extracts text from a real .pdf in the worker", async () => {
    const result = await extractRequirementsImportText({ buffer: pdf(["Sick Leave 10 days per year", "Holidays 2026"]), originalname: "policy.pdf" });
    expect(result.text).toContain("Sick Leave 10 days per year");
    expect(result.text).toContain("Holidays 2026");
  });

  it("422s a corrupt .pdf and a .docx that is not a zip, or is a zip mammoth cannot read", async () => {
    await expect(extractRequirementsImportText({ buffer: Buffer.from("%PDF-1.4 garbage"), originalname: "broken.pdf" })).rejects.toMatchObject({ statusCode: 422, message: CORRUPT_MESSAGE });
    await expect(extractRequirementsImportText({ buffer: Buffer.from("garbage"), originalname: "broken.docx" })).rejects.toMatchObject({ statusCode: 422, message: CORRUPT_MESSAGE });
    const notWord = zip([{ name: "hello.txt", data: Buffer.from("not a word document") }]);
    await expect(extractRequirementsImportText({ buffer: notWord, originalname: "broken.docx" })).rejects.toMatchObject({ statusCode: 422, message: CORRUPT_MESSAGE });
  });

  it("reads a PDF for at most 300 pages", async () => {
    const pages = Array.from({ length: EXTRACT_MAX_PDF_PAGES + 1 }, (_, i) => `Page ${i + 1} end`);
    const result = await extractRequirementsImportText({ buffer: pdf(pages), originalname: "long.pdf" });
    expect(result.text).toContain(`Page ${EXTRACT_MAX_PDF_PAGES} end`);
    expect(result.text).not.toContain(`Page ${EXTRACT_MAX_PDF_PAGES + 1} end`);
  }, 60_000);

  it("stops collecting PDF text past the cap, which stays above what the policy draft reads", async () => {
    expect(EXTRACT_MAX_CHARS).toBeGreaterThan(POLICY_DRAFT_MAX_CHUNKS * POLICY_DRAFT_CHUNK_CHARS);
    const filler = "word ".repeat(200);
    const pages = Array.from({ length: Math.ceil(EXTRACT_MAX_CHARS / 1000) + 40 }, (_, i) => `Page ${i + 1} ${filler}`);
    const result = await extractRequirementsImportText({ buffer: pdf(pages), originalname: "huge.pdf" });
    expect(result.text.length).toBeLessThanOrEqual(EXTRACT_MAX_CHARS);
    expect(result.text.length).toBeGreaterThan(POLICY_DRAFT_MAX_CHUNKS * POLICY_DRAFT_CHUNK_CHARS);
    expect(result.text).not.toContain(`Page ${pages.length} `);
  }, 60_000);
});

describe("DOCX zip bombs are refused before anything is inflated", () => {
  it("passes a normal document", () => {
    expect(docxZipProblem(docx(["Hello"]))).toBeNull();
  });

  it("refuses an entry over 20 MB, over 50 MB in all, a 100:1 ratio and ZIP64 markers", () => {
    expect(docxZipProblem(claimedZip([{ name: "word/document.xml", compressed: 15_000_000, size: DOCX_MAX_ENTRY_BYTES + 1 }]))).toBe("too-large");
    // Three entries of 19 MB at 2:1: each under 20 MB and no ratio problem, but 57 MB in all.
    const big = { compressed: 9_500_000, size: 19_000_000 };
    expect(docxZipProblem(claimedZip([{ name: "a.xml", ...big }, { name: "b.xml", ...big }, { name: "c.xml", ...big }]))).toBe("too-large");
    expect(docxZipProblem(claimedZip([{ name: "word/document.xml", compressed: 20_000, size: 5_000_000 }]))).toBe("too-large");
    expect(docxZipProblem(claimedZip([{ name: "word/document.xml", compressed: 0xffffffff, size: 100 }]))).toBe("too-large");
    // A tiny, very repetitive part is fine: the ratio only counts past 1 MB.
    expect(docxZipProblem(claimedZip([{ name: "word/styles.xml", compressed: 50, size: 60_000 }]))).toBeNull();
  });

  it("refuses a real deflate bomb with a clean 422, without starting a worker", async () => {
    // 21 MB of zeros deflates to about 20 KB: over the per-entry limit and over 100:1.
    const bomb = zip([{ name: "word/document.xml", data: Buffer.alloc(DOCX_MAX_ENTRY_BYTES + 1024 * 1024) }]);
    expect(bomb.length).toBeLessThan(100_000);
    const neverRun = workerScript("never.mjs", "throw new Error('the worker must not start');");
    await expect(extractRequirementsImportText({ buffer: bomb, originalname: "bomb.docx" }, { workerUrl: neverRun })).rejects.toMatchObject({ statusCode: 422, message: UNREADABLE_MESSAGE });
  });

  it("refuses a corrupt central directory as corrupt", () => {
    const real = docx(["Hello"]);
    const broken = Buffer.from(real);
    broken.writeUInt32LE(0xdeadbeef, broken.readUInt32LE(broken.length - 6));
    expect(docxZipProblem(broken)).toBe("corrupt");
    expect(docxZipProblem(Buffer.from("short"))).toBe("corrupt");
  });
});

describe("a worker that hangs, runs out of memory or dies is a clean 422", () => {
  const file = { buffer: pdf(["x"]), originalname: "any.pdf" };

  it("terminates a worker past its deadline", async () => {
    const hang = workerScript("hang.mjs", "for (;;) {}");
    const started = Date.now();
    await expect(extractRequirementsImportText(file, { workerUrl: hang, timeoutMs: 300 })).rejects.toMatchObject({ statusCode: 422, message: UNREADABLE_MESSAGE });
    expect(Date.now() - started).toBeLessThan(5_000);
  });

  it("survives a worker that runs out of heap", async () => {
    const hog = workerScript("hog.mjs", "const keep = []; for (;;) keep.push(new Array(1e5).fill({ a: 1 }));");
    await expect(
      extractRequirementsImportText(file, { workerUrl: hog, timeoutMs: 15_000, resourceLimits: { maxOldGenerationSizeMb: 16, maxYoungGenerationSizeMb: 4 } })
    ).rejects.toMatchObject({ statusCode: 422, message: UNREADABLE_MESSAGE });
  }, 20_000);

  it("maps a worker that throws or exits without answering", async () => {
    const thrower = workerScript("throw.mjs", "throw new Error('boom: secret document text');");
    await expect(extractRequirementsImportText(file, { workerUrl: thrower })).rejects.toMatchObject({ statusCode: 422, message: UNREADABLE_MESSAGE });
    const quitter = workerScript("quit.mjs", "process.exit(3);");
    await expect(extractRequirementsImportText(file, { workerUrl: quitter })).rejects.toMatchObject({ statusCode: 422, message: UNREADABLE_MESSAGE });
    const liar = workerScript("liar.mjs", "import { parentPort } from 'node:worker_threads'; parentPort.postMessage({ ok: true, text: 42 });");
    await expect(extractRequirementsImportText(file, { workerUrl: liar })).rejects.toMatchObject({ statusCode: 422, message: CORRUPT_MESSAGE });
  });
});
