/**
 * WHAT: turns an uploaded PDF/DOCX/TXT into plain text for Requirements Studio's optional
 * "import an existing PRD/BRD" flow (requirements-doc.service.ts's analyzeImportedDocument) and for
 * HR policies' "Draft from a document (AI)" (hr-policy-ai-draft.service.ts).
 *
 * WHY A SEPARATE FILE: this is a distinct concern from the AI orchestration around it — its own
 * dependencies (pdf-parse, mammoth), easy to unit-test in isolation, easy to extend later (e.g.
 * an OCR fallback for a scanned PDF) without touching the orchestration layer. Same split
 * requirements-doc.service.ts's own header draws between itself and ai.service.ts.
 *
 * THE PARSERS NEVER RUN IN THIS PROCESS. Measured before this was moved: a 64 KB PDF blocked the
 * event loop for 6.6 s, a 181 KB DOCX used 2.37 GB of memory, a 714 KB DOCX crashed Node with "heap
 * out of memory" — every tenant's requests with it. Now, in order:
 *   1. a DOCX's zip central directory is read (no inflating) and a zip bomb is refused outright
 *      (docxZipProblem: any entry over 20 MB, over 50 MB in all, or compressed over 100:1);
 *   2. the parse runs in a worker thread (requirements-doc-extract.worker.ts) with a capped heap and
 *      a deadline that terminates it; a PDF is read for at most 300 pages and stops collecting text
 *      past EXTRACT_MAX_CHARS;
 *   3. a crash, a timeout or a parse error is a 422 with a plain message, never a 500 or a dead API.
 *
 * This module only EXTRACTS. Keeping the original bytes is a separate, later decision made once
 * an import is confirmed (requirements-doc-viewer.service.ts) — extraction runs on every analyze,
 * including ones nobody accepts, and those should leave nothing behind.
 */
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Worker, type ResourceLimits } from "node:worker_threads";
import { AppError } from "../middleware/error.js";
import { POLICY_DRAFT_CHUNK_CHARS, POLICY_DRAFT_MAX_CHUNKS } from "./hr-policy-ai-draft-prompt.js";

/**
 * Deliberately narrower than middleware/upload.ts's `allowedAttachmentExtensions` (which also
 * allows legacy binary `.doc`): there is no good pure-JS parser for old `.doc`, so it is rejected
 * clearly here rather than silently mangled.
 */
export const SUPPORTED_IMPORT_EXTENSIONS = new Set([".pdf", ".docx", ".txt", ".md"]);

/**
 * Text kept from a PDF or DOCX. Generous on purpose: it must stay ABOVE the most the policy draft
 * reads (POLICY_DRAFT_MAX_CHUNKS readings), so a document that is too long is still refused as too
 * long rather than silently cut to fit. Requirements Studio keeps far less (24,000).
 */
export const EXTRACT_MAX_CHARS = Math.ceil(POLICY_DRAFT_MAX_CHUNKS * POLICY_DRAFT_CHUNK_CHARS * 1.5);
export const EXTRACT_MAX_PDF_PAGES = 300;
export const EXTRACT_TIMEOUT_MS = 20_000;
export const EXTRACT_RESOURCE_LIMITS: ResourceLimits = { maxOldGenerationSizeMb: 256, maxYoungGenerationSizeMb: 32 };

export const DOCX_MAX_ENTRY_BYTES = 20 * 1024 * 1024;
export const DOCX_MAX_TOTAL_BYTES = 50 * 1024 * 1024;
export const DOCX_MAX_RATIO = 100;
const DOCX_MAX_ENTRIES = 10_000;
/** The ratio check only applies past this size: a tiny, very repetitive part (styles) may compress 200:1 legitimately. */
const DOCX_RATIO_FLOOR_BYTES = 1024 * 1024;

export const CORRUPT_MESSAGE = "Could not read that file — it may be corrupted or password-protected.";
export const UNREADABLE_MESSAGE =
  "This file could not be read: it is too large or too complex to process. Try a smaller file, or save it as a text-based PDF or plain text.";

/**
 * Why this DOCX must not be inflated, or null. Reads only the zip's central directory (the sizes each
 * entry declares) — nothing is decompressed. A declared size can lie; the worker's heap cap and
 * deadline are the backstop for that.
 */
function findEndOfCentralDirectory(buf: Buffer, signature: number): number {
  for (let i = buf.length - 22, stop = Math.max(0, buf.length - 22 - 0xffff); i >= stop; i--) {
    if (buf.readUInt32LE(i) === signature) return i;
  }
  return -1;
}

/** A big declared size out of all proportion to its compressed size is a decompression bomb. */
const ratioTooHigh = (size: number, compressed: number) => size > DOCX_RATIO_FLOOR_BYTES && size > Math.max(compressed, 1) * DOCX_MAX_RATIO;

export function docxZipProblem(buf: Buffer): "corrupt" | "too-large" | null {
  const EOCD = 0x06054b50;
  const CENTRAL = 0x02014b50;
  if (buf.length < 22) return "corrupt";
  const eocd = findEndOfCentralDirectory(buf, EOCD);
  if (eocd < 0) return "corrupt";
  const count = buf.readUInt16LE(eocd + 10);
  const dirSize = buf.readUInt32LE(eocd + 12);
  const dirOffset = buf.readUInt32LE(eocd + 16);
  // ZIP64 markers: a Word document never needs them, a crafted archive uses them to hide its sizes.
  if (count === 0xffff || dirSize === 0xffffffff || dirOffset === 0xffffffff) return "too-large";
  if (count > DOCX_MAX_ENTRIES) return "too-large";
  if (dirOffset + dirSize > eocd) return "corrupt";

  let total = 0;
  let totalCompressed = 0;
  let p = dirOffset;
  for (let n = 0; n < count; n++) {
    if (p + 46 > eocd || buf.readUInt32LE(p) !== CENTRAL) return "corrupt";
    const compressed = buf.readUInt32LE(p + 20);
    const size = buf.readUInt32LE(p + 24);
    if (compressed === 0xffffffff || size === 0xffffffff || size > DOCX_MAX_ENTRY_BYTES || ratioTooHigh(size, compressed)) return "too-large";
    total += size;
    totalCompressed += compressed;
    p += 46 + buf.readUInt16LE(p + 28) + buf.readUInt16LE(p + 30) + buf.readUInt16LE(p + 32);
  }
  if (total > DOCX_MAX_TOTAL_BYTES) return "too-large";
  if (ratioTooHigh(total, totalCompressed)) return "too-large";
  return null;
}

/**
 * The worker file next to this module, with this module's own extension: `.ts` under tsx (dev) and
 * Vitest, where Node 24 runs the TypeScript directly (and tsx's loader, inherited through execArgv,
 * would too); `.js` in the compiled dist. The worker imports no local module, so either works.
 */
export function defaultWorkerUrl(): URL {
  const ext = path.extname(fileURLToPath(import.meta.url)) || ".js";
  return new URL(`./requirements-doc-extract.worker${ext}`, import.meta.url);
}

export interface ExtractOptions {
  /** Test seam: a different worker script (a hanging one, one that runs out of memory). */
  workerUrl?: URL;
  timeoutMs?: number;
  resourceLimits?: ResourceLimits;
}

/** Runs one parse in a worker. Resolves with the text; rejects with an AppError(422) whatever happens. */
function extractInWorker(kind: "pdf" | "docx", buffer: Buffer, options: ExtractOptions): Promise<string> {
  return new Promise((resolve, reject) => {
    // A copy the worker owns outright (transferred, not cloned a second time).
    const bytes = new Uint8Array(buffer);
    const worker = new Worker(options.workerUrl ?? defaultWorkerUrl(), {
      workerData: { kind, buffer: bytes, maxChars: EXTRACT_MAX_CHARS, maxPages: EXTRACT_MAX_PDF_PAGES },
      transferList: [bytes.buffer],
      resourceLimits: options.resourceLimits ?? EXTRACT_RESOURCE_LIMITS,
      stdout: true,
      stderr: true
    });
    let settled = false;
    const finish = (error: AppError | null, text?: string) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      // terminate() is safe after the thread has exited; it ends one that is still parsing.
      worker.terminate().catch(() => undefined);
      if (error) reject(error);
      else resolve(text ?? "");
    };
    const timer = setTimeout(() => finish(new AppError(422, UNREADABLE_MESSAGE)), options.timeoutMs ?? EXTRACT_TIMEOUT_MS);
    // pdf.js prints warnings about the document's own content; nothing from the worker reaches the log.
    worker.stdout.resume();
    worker.stderr.resume();
    worker.once("message", (msg: unknown) => {
      const m = msg as { ok?: unknown; text?: unknown };
      if (m && m.ok === true && typeof m.text === "string") finish(null, m.text);
      else finish(new AppError(422, CORRUPT_MESSAGE));
    });
    // ERR_WORKER_OUT_OF_MEMORY and anything else that kills the thread. The error is not logged: its
    // message can carry text from the document.
    worker.once("error", () => finish(new AppError(422, UNREADABLE_MESSAGE)));
    worker.once("exit", () => finish(new AppError(422, UNREADABLE_MESSAGE)));
  });
}

export async function extractRequirementsImportText(file: { buffer: Buffer; originalname: string }, options: ExtractOptions = {}): Promise<{ text: string }> {
  const ext = path.extname(file.originalname).toLowerCase();
  if (!SUPPORTED_IMPORT_EXTENSIONS.has(ext)) {
    throw new AppError(422, `Unsupported file type: ${ext || "(none)"}. Upload a PDF, Word (.docx), Markdown (.md) or plain text file.`);
  }
  if (ext === ".pdf") return { text: await extractInWorker("pdf", file.buffer, options) };
  if (ext === ".docx") {
    const problem = docxZipProblem(file.buffer);
    if (problem) throw new AppError(422, problem === "corrupt" ? CORRUPT_MESSAGE : UNREADABLE_MESSAGE);
    return { text: await extractInWorker("docx", file.buffer, options) };
  }
  return { text: file.buffer.toString("utf8") };
}
