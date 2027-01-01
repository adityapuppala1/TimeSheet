/**
 * WHAT: the ways a PDF, a workbook or a file's stream reaches an HTTP response without being able to end the server.
 *
 * WHY: a document piped into the response while it is still being drawn has two faults. When the drawing throws, the error
 * handler answers and the document goes on writing: ERR_STREAM_WRITE_AFTER_END, emitted on the response, and an "error" event
 * nobody listens to ends the process (role test 2027-01, finding 3). And once a first byte is out, no readable answer is possible.
 * So a document is drawn to the end first (every one of them is capped in rows), and a stream is waited for until it has
 * something to give. Whatever fails before that is an ordinary error with an ordinary answer.
 */
import PDFDocument from "pdfkit";
import type { RequestHandler, Response } from "express";
import { pipeline, type Readable } from "node:stream";
import zlib from "node:zlib";
import { AppError } from "../middleware/error.js";
import { streamToResponse } from "../services/file-store/stream-to-response.js";
import { errorCodeOf } from "./error-code.js";
import { pdfTurn } from "./pdf-turn.js";

/** Headers that describe the file, and would be wrong on the error that is sent instead. */
const FILE_HEADERS = ["Content-Type", "Content-Length", "Content-Disposition"];

/** Draws the whole document. The caller's own AppError goes through; anything else is logged and answered in plain words. */
export const renderPdf = (options: PDFKit.PDFDocumentOptions, draw: (doc: PDFKit.PDFDocument) => void): Promise<Buffer> => pdfTurn(() => drawWhole(options, draw));

async function drawWhole(options: PDFKit.PDFDocumentOptions, draw: (doc: PDFKit.PDFDocument) => void): Promise<Buffer> {
  const doc = new PDFDocument(options);
  const whole = new Promise<Buffer>((resolve, reject) => {
    const chunks: Buffer[] = [];
    doc.on("data", (chunk: Buffer) => chunks.push(chunk));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);
  });
  // A failed drawing leaves this promise unused; its rejection must not become one nobody handles.
  whole.catch(() => undefined);
  try {
    draw(doc);
    doc.end();
    return await whole;
  } catch (error) {
    doc.destroy();
    if (error instanceof AppError) throw error;
    console.error("[pdf] a document could not be drawn", error);
    throw new AppError(500, "This PDF could not be made. Try again, and tell whoever runs the server if it happens again.", { code: "PDF_FAILED" });
  }
}

/** Resolves once the stream has something to give (or is empty), rejects when it fails before that. */
function firstBytes(body: Readable, res: Response): Promise<void> {
  return new Promise((resolve, reject) => {
    const settle = (finish: () => void) => () => {
      body.off("readable", ready).off("close", gone).off("error", failed);
      res.off("close", left);
      finish();
    };
    const ready = settle(resolve);
    const gone = settle(() => reject(new Error("closed before the first byte")));
    const failed = (error: Error) => settle(() => reject(error))();
    const left = () => body.destroy();
    body.once("readable", ready).once("close", gone).once("error", failed);
    res.once("close", left);
  });
}

/** Sends a file's stream. Unreadable from the start: a readable 500. Later failures can only cut the connection. */
export async function sendStream(source: Readable, res: Response, opts: { gunzip?: boolean } = {}): Promise<void> {
  // The reader left before the file was opened: nobody listens, and a "close" that already happened does not come again.
  if (res.destroyed) {
    source.destroy();
    return;
  }
  // pipeline closes both of them when either fails; what happened is asked of the last one, below.
  const body: Readable = opts.gunzip ? pipeline(source, zlib.createGunzip(), () => undefined) : source;
  body.on("error", () => undefined);
  try {
    await firstBytes(body, res);
  } catch (error) {
    if (res.destroyed) return;
    console.error(`[file] a stored file could not be read: ${errorCodeOf(error)}`);
    FILE_HEADERS.forEach((name) => res.removeHeader(name));
    throw new AppError(500, "This file could not be read. Try again, and tell whoever runs the server if it happens again.", { code: "FILE_UNREADABLE" });
  }
  streamToResponse(body, res);
}

/** The floor under every route: an "error" on a response always has a listener, so a late write is a log line and not the end of the server. */
export const responseErrorsHandled: RequestHandler = (_req, res, next) => {
  res.on("error", (error) => console.error(`[response] writing an answer failed: ${errorCodeOf(error)}`));
  next();
};
