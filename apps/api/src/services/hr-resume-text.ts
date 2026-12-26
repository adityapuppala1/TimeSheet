/**
 * A résumé's text as clean, numbered lines. The file may come from anybody, so everything about it is bounded:
 *   - the kind is decided by its bytes, never by its name;
 *   - a Word file's entries are unpacked once with a hard limit each, because the sizes a ZIP declares can lie and what a parser
 *     unpacks is not covered by a worker's heap cap;
 *   - the parsers run in a worker thread (hr-resume-extract.worker.ts) with a heap cap, a deadline and an empty environment;
 *   - pages, characters and lines are capped.
 * Every failure is the same 422 HR_RESUME_UNREADABLE. Nothing is stored or logged.
 */
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { Worker } from "node:worker_threads";
import { inflateRaw } from "node:zlib";
import { HR_RESUME_MAX_BYTES } from "@timesheet/shared";
import { AppError } from "../middleware/error.js";
import { docxZipProblem } from "./requirements-doc-import.service.js";

export const HR_RESUME_MAX_PAGES = 20;
export const HR_RESUME_MAX_CHARS = 30_000;
export const HR_RESUME_MAX_LINES = 1000;
export const HR_RESUME_READ_TIMEOUT_MS = 10_000;
const WORKER_HEAP = { maxOldGenerationSizeMb: 192, maxYoungGenerationSizeMb: 32 };
const DOCX_MAX_ENTRIES = 1000;
const DOCX_MAX_UNPACKED = 25 * 1024 * 1024;
/** Below this it is a scan or a picture, not text. */
const MIN_READABLE_CHARS = 20;
/** A Word paragraph is one line however long it is; past this it is cut into several entries with the same number. */
const MAX_LINE_CHARS = 1000;

export const hrResumeUnreadable = () =>
  new AppError(422, "We could not read the text of this résumé. It may be a scan or protected by a password. Use a PDF with real text, or a Word file.", { code: "HR_RESUME_UNREADABLE" });

export interface HrResumeLine {
  /** null in a Word file: its pages depend on the program that opens it. */
  page: number | null;
  /** Lines with text, counted from 1: on the page, or in the whole Word file. */
  line: number;
  text: string;
}

export function sniffHrResume(buffer: Buffer): "pdf" | "docx" | null {
  if (buffer.length === 0 || buffer.length > HR_RESUME_MAX_BYTES) return null;
  if (buffer.subarray(0, 5).toString("latin1") === "%PDF-") return "pdf";
  return buffer.length > 4 && buffer.readUInt32LE(0) === 0x04034b50 ? "docx" : null;
}

/* ---------- Word: unpack within limits ---------- */

const inflate = promisify<Buffer, { maxOutputLength: number }, Buffer>(inflateRaw);

/** Call after docxZipProblem said the directory is well formed. True when every entry really unpacks to no more than it declares. */
async function docxUnpacksAsDeclared(buf: Buffer): Promise<boolean> {
  let eocd = buf.length - 22;
  while (buf.readUInt32LE(eocd) !== 0x06054b50) eocd -= 1;
  const count = buf.readUInt16LE(eocd + 10);
  if (count > DOCX_MAX_ENTRIES) return false;
  let total = 0;
  let at = buf.readUInt32LE(eocd + 16);
  for (let n = 0; n < count; n++) {
    const method = buf.readUInt16LE(at + 10);
    const packed = buf.readUInt32LE(at + 20);
    const size = buf.readUInt32LE(at + 24);
    const local = buf.readUInt32LE(at + 42);
    total += size;
    if (total > DOCX_MAX_UNPACKED || local + 30 > buf.length || (method !== 0 && method !== 8)) return false;
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    if (start + packed > buf.length || (method === 0 && packed !== size)) return false;
    if (method === 8) await inflate(buf.subarray(start, start + packed), { maxOutputLength: Math.max(size, 1) });
    at += 46 + buf.readUInt16LE(at + 28) + buf.readUInt16LE(at + 30) + buf.readUInt16LE(at + 32);
  }
  return true;
}

/* ---------- The worker ---------- */

/** Beside this module and with its extension: .ts under tsx and Vitest, .js in dist. */
const workerUrl = () => new URL(`./hr-resume-extract.worker${path.extname(fileURLToPath(import.meta.url)) || ".js"}`, import.meta.url);

export interface HrResumeReadOptions {
  /** Test seam: a worker that hangs or fails. */
  workerUrl?: URL;
  timeoutMs?: number;
}

function readPages(kind: "pdf" | "docx", buffer: Buffer, options: HrResumeReadOptions): Promise<string[]> {
  return new Promise((resolve, reject) => {
    const bytes = new Uint8Array(buffer);
    const worker = new Worker(options.workerUrl ?? workerUrl(), {
      workerData: { kind, buffer: bytes, maxChars: HR_RESUME_MAX_CHARS * 2, maxPages: HR_RESUME_MAX_PAGES },
      transferList: [bytes.buffer],
      resourceLimits: WORKER_HEAP,
      env: {},
      stdout: true,
      stderr: true
    });
    // The parsers print warnings about the file's own content.
    worker.stdout.resume();
    worker.stderr.resume();
    let settled = false;
    const finish = (pages: string[] | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      worker.terminate().catch(() => undefined);
      if (pages) resolve(pages);
      else reject(hrResumeUnreadable());
    };
    const timer = setTimeout(() => finish(null), options.timeoutMs ?? HR_RESUME_READ_TIMEOUT_MS);
    worker.once("message", (message: { ok?: unknown; pages?: unknown } | null) => {
      const pages = message?.ok === true && Array.isArray(message.pages) ? message.pages : null;
      finish(pages?.every((p) => typeof p === "string") ? (pages as string[]) : null);
    });
    worker.once("error", () => finish(null));
    worker.once("exit", () => finish(null));
  });
}

/* ---------- Lines ---------- */

/** Characters nobody sees: controls, joiners, direction marks, fillers, variation selectors and the invisible "tag" alphabet. */
const HIDDEN = new RegExp([String.raw`[\p{Cc}\p{Cf}\p{Co}\p{Cs}]`, ..."034F 115F 1160 17B4 17B5 3164 FFA0".split(" ").map((c) => `\\u${c}`), String.raw`[\u{FE00}-\u{FE0F}]`, String.raw`[\u{E0100}-\u{E01EF}]`].join("|"), "gu");

/** Compatibility forms become plain letters (a PDF's "fi" ligature, full-width text), and what cannot be seen is dropped. */
export function cleanHrResumeLine(text: string): string {
  return text.normalize("NFKC").replaceAll(/\s/g, " ").replaceAll(HIDDEN, "").replaceAll(/ {2,}/g, " ").trim();
}

function pieces(text: string): string[] {
  const out: string[] = [];
  let rest = text;
  while (rest.length > MAX_LINE_CHARS) {
    const space = rest.lastIndexOf(" ", MAX_LINE_CHARS);
    const cut = space > 0 ? space : MAX_LINE_CHARS;
    out.push(rest.slice(0, cut));
    rest = rest.slice(cut).trimStart();
  }
  out.push(rest);
  return out;
}

/** One page's lines with text, numbered from 1. */
function pageLines(text: string, page: number | null): HrResumeLine[] {
  const shown = text.split(/\r\n?|[\n\u2028\u2029]/).map(cleanHrResumeLine).filter((l) => l !== "");
  return shown.flatMap((l, i) => pieces(l).map((piece) => ({ page, line: i + 1, text: piece })));
}

export function toHrResumeLines(pages: readonly string[], paged: boolean): HrResumeLine[] {
  const all = pages.flatMap((text, i) => pageLines(text, paged ? i + 1 : null)).slice(0, HR_RESUME_MAX_LINES);
  let chars = 0;
  const tooMuch = all.findIndex((l) => (chars += l.text.length) > HR_RESUME_MAX_CHARS);
  return tooMuch === -1 ? all : all.slice(0, tooMuch);
}

export async function readHrResumeLines(buffer: Buffer, options: HrResumeReadOptions = {}): Promise<HrResumeLine[]> {
  const kind = sniffHrResume(buffer);
  if (kind === null) throw hrResumeUnreadable();
  if (kind === "docx") {
    const safe = docxZipProblem(buffer) === null && (await docxUnpacksAsDeclared(buffer).catch(() => false));
    if (!safe) throw hrResumeUnreadable();
  }
  const lines = toHrResumeLines(await readPages(kind, buffer, options), kind === "pdf");
  if (lines.reduce((n, l) => n + l.text.replaceAll(" ", "").length, 0) < MIN_READABLE_CHARS) throw hrResumeUnreadable();
  return lines;
}
