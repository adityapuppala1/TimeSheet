/**
 * Opening a file: the rule of its message is asked on every request, each range of a video included. So a file is as reachable as the message it is in,
 * and ends with it. There is no address that works without that question.
 *
 * WHAT THE BROWSER MAY DO WITH IT is fixed here and never comes from the person who uploaded it: the type by the checked content, "attachment" for everything
 * the app does not show itself, no guessing of types, and a policy under which the answer can load or run nothing.
 */
import type { IncomingHttpHeaders } from "node:http";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { Response } from "express";
import { prisma } from "../../../config/prisma.js";
import type { BuddyKey } from "../../../utils/buddy-crypto.js";
import { errorCodeOf } from "../../../utils/error-code.js";
import { maySee, openChat } from "../access.js";
import type { BuddyCaller } from "../gate.js";
import { chatCipher } from "../keys.js";
import { readBlob } from "./blob.js";
import { FILE_SELECT, fileNotFound, nameOf, shownAs, storedBlob } from "./rows.js";

export interface OpenFile {
  /** What stays the same for as long as the file does. */
  tag: string;
  name: string;
  type: string;
  inline: boolean;
  bytes: number;
  read: (from: number, to: number) => AsyncIterable<Buffer>;
}
export type FilePiece = "content" | "preview";

/** The parts of a file or of a report's copy that opening needs. */
export async function openPiece(orgId: string, id: string, name: string, row: { kind: string; contentType: string; blobId: string | null; thumbId: string | null }, key: () => BuddyKey, piece: FilePiece): Promise<OpenFile> {
  const blobId = piece === "preview" ? row.thumbId : row.blobId;
  if (blobId === null) throw fileNotFound();
  // The small one is as open as the picture it was made from.
  if (piece === "preview" && row.blobId !== null) await storedBlob(orgId, row.blobId);
  const { ref, stored } = await storedBlob(orgId, blobId);
  const opened = key();
  return {
    tag: `"${piece}-${id}"`,
    name,
    type: piece === "preview" ? "image/webp" : row.contentType,
    inline: piece === "preview" || shownAs(row.kind, row.contentType) !== null,
    bytes: ref.bytes,
    read: (from, to) => readBlob(ref, stored, opened, from, to)
  };
}

export async function openFile(caller: BuddyCaller, chatId: number, fileId: string, piece: FilePiece): Promise<OpenFile> {
  const access = await openChat(prisma, caller, chatId);
  const row = await prisma.buddyFile.findFirst({ where: { id: fileId, chatId }, select: FILE_SELECT });
  // Not sent, not checked, withdrawn, or of a message they can't see: all the same answer.
  if (!row || row.id !== fileId || row.seq === null || !maySee(access, row.seq) || row.state !== "CLEAN" || row.wrappedKey === null) throw fileNotFound();
  const { wrappedKey } = row;
  const cipher = chatCipher(caller, access.chat);
  return openPiece(caller.orgId, row.id, nameOf(cipher, row) ?? "File", row, () => cipher.openFile(wrappedKey, row.id), piece);
}

/* ---------- The answer ---------- */

const RANGE = /^bytes=(\d{0,12})-(\d{0,12})$/;
/** One range, as players ask for it. null: everything (also for a header that is not understood, as the standard says). "NONE": nothing of it is there. */
export function rangeOf(header: string | undefined, bytes: number): { from: number; to: number } | "NONE" | null {
  const found = RANGE.exec(header?.trim() ?? "");
  if (!found || (found[1] === "" && found[2] === "")) return null;
  if (found[1] === "") return Number(found[2]) === 0 ? "NONE" : { from: Math.max(0, bytes - Number(found[2])), to: bytes };
  const from = Number(found[1]);
  const last = found[2] === "" ? Number.MAX_SAFE_INTEGER - 1 : Number(found[2]);
  if (last < from) return null;
  return from >= bytes ? "NONE" : { from, to: Math.min(bytes, last + 1) };
}

/** Both names: a plain one, and the real one in the form every browser of today reads. */
function disposition({ inline, name }: OpenFile): string {
  const plain = name.replace(/[^\w .()-]/g, "_");
  const real = encodeURIComponent(name.replace(/\p{Surrogate}/gu, "\uFFFD")).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  return `${inline ? "inline" : "attachment"}; filename="${plain}"; filename*=UTF-8''${real}`;
}

/** `keep` false: nothing of it may stay in the browser. */
export async function answerFile(file: OpenFile, headers: IncomingHttpHeaders, res: Response, keep = true): Promise<void> {
  res.set({
    // Kept by this person's browser at most, and asked again each time: who left the chat must not open it from there either. Never packed: it is encrypted or packed already.
    "Cache-Control": keep ? "private, no-cache, no-transform" : "no-store, no-transform",
    ETag: file.tag,
    "Accept-Ranges": keep ? "bytes" : "none",
    "Content-Type": file.type,
    "Content-Disposition": disposition(file),
    "Content-Security-Policy": "default-src 'none'; frame-ancestors 'self'; sandbox",
    "X-Content-Type-Options": "nosniff",
    "Cross-Origin-Resource-Policy": "same-origin",
    "Referrer-Policy": "no-referrer"
  });
  if (headers["if-none-match"] === file.tag) {
    res.status(304).end();
    return;
  }
  const range = headers["if-range"] === undefined || headers["if-range"] === file.tag ? rangeOf(headers.range, file.bytes) : null;
  if (range === "NONE") {
    res.removeHeader("Content-Disposition");
    res.status(416).set("Content-Range", `bytes */${file.bytes}`).end();
    return;
  }
  const { from, to } = range ?? { from: 0, to: file.bytes };
  if (range) res.status(206).set("Content-Range", `bytes ${from}-${to - 1}/${file.bytes}`);
  res.set("Content-Length", String(to - from));
  if (res.req.method === "HEAD") {
    res.end();
    return;
  }
  // The first piece before the headers go out: a file that can't be read gets an answer, not half a file.
  const pieces = file.read(from, to)[Symbol.asyncIterator]();
  const first = await pieces.next();
  const all = async function* (): AsyncGenerator<Buffer> {
    if (first.done) return;
    yield first.value;
    for (let next = await pieces.next(); !next.done; next = await pieces.next()) yield next.value;
  };
  try {
    await pipeline(Readable.from(all(), { objectMode: false, highWaterMark: 64 * 1024 }), res);
  } catch (error) {
    // The browser went away, or a block did not open. The connection is cut, so the browser knows that it is not whole.
    if (errorCodeOf(error) !== "ERR_STREAM_PREMATURE_CLOSE") console.error(`[buddy-files] a download was cut off: ${errorCodeOf(error)}`);
    res.destroy();
  } finally {
    await pieces.return?.(undefined);
  }
}
