/**
 * The worker thread that reads a résumé's text (hr-resume-text.ts). Beside requirements-doc-extract.worker.ts because a résumé
 * comes from an anonymous stranger and evidence needs page numbers: fewer pages, less text, pages kept apart, and two more limits.
 *   - The heap cap of a worker does not cover typed arrays, and a PDF stream can unpack a thousandfold into one. So the memory
 *     a PDF may ask for is counted here, and asking for more ends the read.
 *   - Reading text never needs generated code, so code generation is refused while a PDF is read.
 *
 * SELF-CONTAINED, as that file: Node built-ins and the two parsers only, erasable TypeScript only.
 * Input: { kind, buffer, maxChars, maxPages }. Output: { ok: true, pages } or { ok: false }, never an error text (it can quote the file).
 */
import { createRequire } from "node:module";
import { parentPort, workerData } from "node:worker_threads";

const require = createRequire(import.meta.url);

const MAX_ONE_ARRAY = 32 * 1024 * 1024;
const MAX_ALL_ARRAYS = 256 * 1024 * 1024;

interface Job {
  kind: "pdf" | "docx";
  buffer: Uint8Array;
  maxChars: number;
  maxPages: number;
}
interface TextItem {
  str: string;
  width: number;
  transform: number[];
}
interface PdfPage {
  getTextContent(options: { normalizeWhitespace: boolean; disableCombineTextItems: boolean }): Promise<{ items: TextItem[] }>;
}
type PdfParse = (data: Uint8Array, options: { max: number; pagerender: (page: PdfPage) => Promise<string> }) => Promise<unknown>;
type Mammoth = { extractRawText(input: { buffer: Buffer }): Promise<{ value: string }> };

let exhausted = false;

function limitMemory(): void {
  let total = 0;
  const count = (size: unknown) => {
    if (typeof size !== "number") return;
    total += size;
    if (size > MAX_ONE_ARRAY || total > MAX_ALL_ARRAYS) {
      exhausted = true;
      throw new RangeError("limit");
    }
  };
  for (const name of ["Uint8Array", "ArrayBuffer"] as const) {
    const value = new Proxy(globalThis[name] as unknown as new (...args: unknown[]) => object, {
      construct(target, args: unknown[], newTarget) {
        count(args[0]);
        return Reflect.construct(target, args, newTarget) as object;
      }
    });
    Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  }
}

function refuseCodeGeneration(): void {
  const refuse = () => {
    throw new Error("refused");
  };
  const original = globalThis.Function;
  Object.defineProperty(globalThis, "Function", { value: new Proxy(original, { construct: refuse, apply: refuse }), configurable: true, writable: true });
  Object.defineProperty(globalThis, "eval", { value: refuse, configurable: true, writable: true });
}

/** One page's text. Items on one line are joined with a space where the page shows a gap, so columns do not run together. */
function pageText(items: TextItem[]): string {
  let text = "";
  let lastY: number | undefined;
  let lastEnd = 0;
  for (const item of items) {
    const [, , , height, x, y] = item.transform;
    const size = Math.abs(height) || 10;
    if (lastY !== undefined) {
      if (Math.abs(lastY - y) > size * 0.3) text += "\n";
      else if (x - lastEnd > size * 0.15 || x < lastEnd - size) text += " ";
    }
    text += item.str;
    lastY = y;
    lastEnd = x + item.width;
  }
  return text;
}

async function readPdf(job: Job): Promise<string[]> {
  // The library file itself: pdf-parse's index.js has a debug mode that some versions trigger on import.
  const pdfParse = require("pdf-parse/lib/pdf-parse.js") as PdfParse;
  limitMemory();
  refuseCodeGeneration();
  const pages: string[] = [];
  let collected = 0;
  // The plain array, not a Buffer: with a Buffer this pdf.js misreads many files under 64 KB ("bad XRef entry").
  await pdfParse(job.buffer, {
    max: job.maxPages,
    pagerender: async (page) => {
      const index = pages.push("") - 1;
      if (collected < job.maxChars && !exhausted) {
        const { items } = await page.getTextContent({ normalizeWhitespace: false, disableCombineTextItems: false });
        pages[index] = pageText(items).slice(0, job.maxChars - collected);
        collected += pages[index].length;
      }
      return pages[index];
    }
  });
  if (exhausted) throw new Error("limit");
  return pages;
}

async function run(job: Job): Promise<string[]> {
  if (job.kind === "pdf") return readPdf(job);
  const buffer = Buffer.from(job.buffer.buffer, job.buffer.byteOffset, job.buffer.byteLength);
  const mammoth = require("mammoth") as Mammoth;
  const parsed = await mammoth.extractRawText({ buffer });
  return [parsed.value.slice(0, job.maxChars)];
}

run(workerData as Job).then(
  (pages) => parentPort?.postMessage({ ok: true, pages }),
  () => parentPort?.postMessage({ ok: false })
);
