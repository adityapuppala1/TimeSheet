/**
 * The worker thread that runs pdf-parse and mammoth for requirements-doc-import.service.ts.
 *
 * WHY A THREAD: both libraries run synchronously for long stretches and allocate without limit. In
 * the main process a 64 KB PDF held the event loop for 6.6 s, a 181 KB DOCX took 2.37 GB of memory
 * and a 714 KB DOCX crashed the whole API with "heap out of memory". Here the parent caps the heap
 * (resourceLimits) and a deadline terminates the thread, so the worst a hostile file can do is fail.
 *
 * KEEP THIS FILE SELF-CONTAINED: it imports only Node built-ins and the two parsers, never a local
 * module. It is loaded as `.ts` in dev (tsx) and tests (Node 24 strips the types), and as the
 * compiled `.js` from dist in production; a local import would need a different extension in each.
 * Only erasable TypeScript (annotations and `import type`) belongs here for the same reason.
 *
 * Input (workerData): { kind: "pdf" | "docx", buffer, maxChars, maxPages }.
 * Output (one message): { ok: true, text } or { ok: false } — never the error text, which can quote
 * the document.
 */
import { createRequire } from "node:module";
import { parentPort, workerData } from "node:worker_threads";

const require = createRequire(import.meta.url);

interface Job {
  kind: "pdf" | "docx";
  buffer: Uint8Array;
  maxChars: number;
  maxPages: number;
}

interface TextItem {
  str: string;
  transform: number[];
}

interface PdfPage {
  getTextContent(options: { normalizeWhitespace: boolean; disableCombineTextItems: boolean }): Promise<{ items: TextItem[] }>;
}

type PdfParse = (buffer: Buffer, options: { max: number; pagerender: (page: PdfPage) => Promise<string> | string }) => Promise<{ text: string }>;
type Mammoth = { extractRawText(input: { buffer: Buffer }): Promise<{ value: string }> };

/** pdf-parse's own page renderer, except that it stops reading pages once `maxChars` are collected. */
function cappedRenderer(maxChars: number) {
  let collected = 0;
  return async (page: PdfPage): Promise<string> => {
    if (collected >= maxChars) return "";
    const content = await page.getTextContent({ normalizeWhitespace: false, disableCombineTextItems: false });
    let lastY: number | undefined;
    let text = "";
    for (const item of content.items) {
      const y = item.transform[5];
      text += lastY === y || lastY === undefined ? item.str : `\n${item.str}`;
      lastY = y;
    }
    collected += text.length;
    return text;
  };
}

async function run(job: Job): Promise<string> {
  const buffer = Buffer.from(job.buffer.buffer, job.buffer.byteOffset, job.buffer.byteLength);
  if (job.kind === "pdf") {
    // The library file itself: pdf-parse's index.js has a debug mode that some versions trigger on import.
    const pdfParse = require("pdf-parse/lib/pdf-parse.js") as PdfParse;
    const parsed = await pdfParse(buffer, { max: job.maxPages, pagerender: cappedRenderer(job.maxChars) });
    return parsed.text.slice(0, job.maxChars);
  }
  const mammoth = require("mammoth") as Mammoth;
  const parsed = await mammoth.extractRawText({ buffer });
  return parsed.value.slice(0, job.maxChars);
}

run(workerData as Job).then(
  (text) => parentPort?.postMessage({ ok: true, text }),
  () => parentPort?.postMessage({ ok: false })
);
