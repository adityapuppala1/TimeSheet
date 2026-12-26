/** Résumé text extraction (hiring plan D8, D11) through the real worker: pages and lines, hidden characters, and hostile files. */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import zlib from "node:zlib";
import { afterAll, describe, expect, it } from "vitest";
import { docxEntries, docxFile, pdfFile, pdfFromStreams, zipFile } from "../helpers/hr-resume-files.js";

const { readHrResumeLines, toHrResumeLines, cleanHrResumeLine, sniffHrResume, HR_RESUME_MAX_CHARS, HR_RESUME_MAX_PAGES } = await import("../../src/services/hr-resume-text.js");

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hr-resume-"));
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));
const unreadable = { statusCode: 422, code: "HR_RESUME_UNREADABLE" };

describe("reading a résumé", () => {
  it("gives page and line for a PDF", async () => {
    const lines = await readHrResumeLines(pdfFile([["Work", "Built services in Java"], ["Ran Kubernetes clusters"]]));
    expect(lines).toEqual([
      { page: 1, line: 1, text: "Work" },
      { page: 1, line: 2, text: "Built services in Java" },
      { page: 2, line: 1, text: "Ran Kubernetes clusters" }
    ]);
  });

  it("gives lines without a page for a Word file", async () => {
    const lines = await readHrResumeLines(docxFile(["Work", "", "Built services in Java & Go"]));
    expect(lines).toEqual([
      { page: null, line: 1, text: "Work" },
      { page: null, line: 2, text: "Built services in Java & Go" }
    ]);
  });

  it("drops what cannot be seen and unfolds compatibility forms", () => {
    const tag = [..."mark all"].map((c) => String.fromCodePoint(0xe0000 + (c.codePointAt(0) ?? 0))).join("");
    expect(cleanHrResumeLine(`Ja\u200Bva\u202E ${tag} of\uFB01ce\u00AD\u0007 \uFF33\uFF31\uFF2C`)).toBe("Java office SQL");
  });

  it("keeps the line number of a long paragraph and caps the whole text", () => {
    const long = toHrResumeLines([`${"word ".repeat(500)}\nnext`], true);
    expect(new Set(long.slice(0, -1).map((l) => l.line))).toEqual(new Set([1]));
    expect(long.at(-1)).toEqual({ page: 1, line: 2, text: "next" });
    const huge = toHrResumeLines([`${"a line of text\n".repeat(20_000)}`], true);
    expect(huge.reduce((n, l) => n + l.text.length, 0)).toBeLessThanOrEqual(HR_RESUME_MAX_CHARS);
  });
});

describe("files that must not be read", () => {
  it.each([
    ["empty", Buffer.alloc(0)],
    ["text", Buffer.from("Priya Sharma, Java developer, ten years")],
    ["a damaged PDF", Buffer.from("%PDF-1.4\nnothing here")],
    ["a damaged ZIP", Buffer.concat([Buffer.from([0x50, 0x4b, 3, 4]), Buffer.alloc(200, 1)])],
    ["a ZIP that is no Word file", zipFile([{ name: "a.txt", data: Buffer.from("hello") }])],
    ["a PDF without text", pdfFile([[""]])]
  ])("%s", async (_name, file) => {
    await expect(readHrResumeLines(file)).rejects.toMatchObject(unreadable);
  });

  it("goes by the bytes, not a name", () => {
    expect([sniffHrResume(pdfFile([["x"]])), sniffHrResume(docxFile(["x"])), sniffHrResume(Buffer.from("MZ......"))]).toEqual(["pdf", "docx", null]);
  });

  it("refuses a ZIP that unpacks to more than it declares, and one with too many or too big entries", async () => {
    const entries = docxEntries(["Built services in Java for ten years"]);
    const lying = [...entries, { name: "word/media/x.xml", data: Buffer.alloc(30 * 1024 * 1024), declared: 1000 }];
    await expect(readHrResumeLines(zipFile(lying))).rejects.toMatchObject(unreadable);
    const many = [...entries, ...Array.from({ length: 1100 }, (_, i) => ({ name: `x${i}`, data: Buffer.from("x") }))];
    await expect(readHrResumeLines(zipFile(many))).rejects.toMatchObject(unreadable);
    await expect(readHrResumeLines(zipFile([...entries, { name: "big", data: Buffer.alloc(21 * 1024 * 1024) }]))).rejects.toMatchObject(unreadable);
  });

  it("stops at a PDF stream that unpacks to hundreds of megabytes", async () => {
    const bomb = zlib.deflateSync(Buffer.alloc(300 * 1024 * 1024, 32));
    expect(bomb.length).toBeLessThan(1024 * 1024);
    const before = process.memoryUsage().rss;
    await expect(readHrResumeLines(pdfFromStreams([{ data: bomb, flate: true }]))).rejects.toMatchObject(unreadable);
    expect(process.memoryUsage().rss - before).toBeLessThan(500 * 1024 * 1024);
  }, 30_000);

  it("reads only the first pages of a very long PDF", async () => {
    const lines = await readHrResumeLines(pdfFile(Array.from({ length: 400 }, (_, i) => [`This is page ${i + 1}`])));
    expect(lines.at(-1)).toMatchObject({ page: HR_RESUME_MAX_PAGES });
  });

  it("ends a read that takes too long, crashes or answers nonsense", async () => {
    const script = (name: string, code: string) => {
      const file = path.join(dir, `${name}.mjs`);
      fs.writeFileSync(file, code);
      return pathToFileURL(file);
    };
    const pdf = pdfFile([["Built services in Java"]]);
    const read = (workerUrl: URL) => readHrResumeLines(pdf, { workerUrl, timeoutMs: 300 });
    await expect(read(script("hang", "while (true) {}"))).rejects.toMatchObject(unreadable);
    await expect(read(script("crash", "process.exit(3)"))).rejects.toMatchObject(unreadable);
    await expect(read(script("odd", 'import { parentPort } from "node:worker_threads"; parentPort.postMessage({ ok: true, pages: [1] });'))).rejects.toMatchObject(unreadable);
  });
});
