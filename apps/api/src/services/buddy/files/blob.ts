/**
 * The bytes of a file, encrypted on the way in and opened on the way out, one block of 64 KB at a time. No file is ever whole in memory, and nothing
 * readable is written to a disk.
 *
 * Every block says for which workspace, blob, part, stored object and place it was made, and whether it is the last one. So a block that was
 * swapped, dropped, repeated, cut or taken from another file does not open: the reader gets an error, never wrong bytes.
 */
import { randomUUID } from "node:crypto";
import { BUDDY_FILE_LIMITS } from "@timesheet/shared";
import { AppError } from "../../../middleware/error.js";
import { BUDDY_BLOCK_BYTES, BuddyKey, openFileBlock, sealFileBlock } from "../../../utils/buddy-crypto.js";
import { BLOCKS_IN_PART, blocksOf, partBytes, partsOf, SEALED_BLOCK, sealedBytes } from "./space.js";
import { fileDamaged, newNonce, openStored, storePart, type StoredPart } from "./store.js";

const PART = BUDDY_FILE_LIMITS.partBytes;

export interface BlobRef {
  orgId: string;
  blobId: string;
  bytes: number;
}
const refOf = ({ orgId, blobId, bytes }: BlobRef, part: number, nonce: string, block: number) => ({ orgId, blobId, part, nonce, block, last: (part - 1) * BLOCKS_IN_PART + block + 1 === blocksOf(bytes) });

/** Cuts any stream into pieces of `size` bytes; the last one is shorter. */
export async function* inPieces(source: AsyncIterable<Buffer | Uint8Array>, size: number): AsyncGenerator<Buffer> {
  let held: Buffer[] = [];
  let count = 0;
  for await (const chunk of source) {
    let rest = Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength);
    while (count + rest.length >= size) {
      const room = size - count;
      yield held.length === 0 ? rest.subarray(0, room) : Buffer.concat([...held, rest.subarray(0, room)], size);
      rest = rest.subarray(room);
      held = [];
      count = 0;
    }
    if (rest.length > 0) {
      held.push(rest);
      count += rest.length;
    }
  }
  if (count > 0) yield Buffer.concat(held, count);
}

export const wrongSize = () => new AppError(400, "This part of the file does not have the right size. Send it again.", { code: "BUDDY_FILE_PART_SIZE" });

/** Stores one part. It must have exactly the size it was announced with, so the bytes that count are the bytes that are there. */
export async function writePart(ref: BlobRef, part: number, source: AsyncIterable<Buffer | Uint8Array>, key: BuddyKey): Promise<StoredPart> {
  const stored = { blobId: ref.blobId, part, nonce: newNonce() };
  const expected = partBytes(ref.bytes, part);
  await storePart(ref.orgId, stored, async (write) => {
    let seen = 0;
    let block = 0;
    for await (const plain of inPieces(source, BUDDY_BLOCK_BYTES)) {
      seen += plain.length;
      if (seen > expected) throw wrongSize();
      await write(sealFileBlock(plain, refOf(ref, part, stored.nonce, block), key));
      block += 1;
    }
    if (seen !== expected) throw wrongSize();
  });
  return stored;
}

async function* once(bytes: Buffer): AsyncGenerator<Buffer> {
  yield bytes;
}
/** A new blob of bytes made here: a rebuilt or a small picture. */
export async function writeBlob(orgId: string, bytes: Buffer, key: BuddyKey): Promise<{ row: { id: string; bytes: number; heldBytes: number; parts: number; createdAt: Date }; stored: StoredPart[] }> {
  const ref = { orgId, blobId: randomUUID(), bytes: bytes.length };
  const stored: StoredPart[] = [];
  for (let part = 1; part <= partsOf(bytes.length); part += 1) stored.push(await writePart(ref, part, once(bytes.subarray((part - 1) * PART, part * PART)), key));
  return { row: { id: ref.blobId, bytes: bytes.length, heldBytes: sealedBytes(bytes.length), parts: stored.length, createdAt: new Date() }, stored };
}

/** The file's bytes `from` up to and without `to`. */
export async function* readBlob(ref: BlobRef, stored: readonly StoredPart[], key: BuddyKey, from = 0, to = ref.bytes): AsyncGenerator<Buffer> {
  if (from < 0 || to > ref.bytes || from > to) throw fileDamaged();
  const nonces = new Map(stored.map((s) => [s.part, s.nonce]));
  for (let at = from; at < to; ) {
    const part = Math.floor(at / PART) + 1;
    const nonce = nonces.get(part);
    if (nonce === undefined) throw fileDamaged();
    const end = Math.min(to, part * PART);
    yield* readPart(ref, { blobId: ref.blobId, part, nonce }, key, at, end);
    at = end;
  }
}
/** `from` and `to` are places in the file, both inside this part. */
async function* readPart(ref: BlobRef, stored: StoredPart, key: BuddyKey, from: number, to: number): AsyncGenerator<Buffer> {
  const { part, nonce } = stored;
  const partStart = (part - 1) * PART;
  const size = partBytes(ref.bytes, part);
  const first = Math.floor((from - partStart) / BUDDY_BLOCK_BYTES);
  const last = Math.ceil((to - partStart) / BUDDY_BLOCK_BYTES);
  const source = await openStored(ref.orgId, stored, first * SEALED_BLOCK, Math.min(last * SEALED_BLOCK, sealedBytes(size)));
  let block = first;
  try {
    for await (const sealed of inPieces(source, SEALED_BLOCK)) {
      // A store that does not know ranges sends more than was asked for: those blocks don't open.
      if (block >= last) throw fileDamaged();
      const plain = open(sealed, ref, part, nonce, block, key);
      const start = partStart + block * BUDDY_BLOCK_BYTES;
      if (plain.length !== Math.min(BUDDY_BLOCK_BYTES, partStart + size - start)) throw fileDamaged();
      yield plain.subarray(Math.max(0, from - start), Math.min(plain.length, to - start));
      block += 1;
    }
  } catch (error) {
    if (error instanceof AppError) throw error;
    console.error("[buddy-files] reading a stored part stopped");
    throw fileDamaged();
  } finally {
    source.destroy();
  }
  if (block !== last) throw fileDamaged();
}
function open(sealed: Buffer, ref: BlobRef, part: number, nonce: string, block: number, key: BuddyKey): Buffer {
  try {
    return openFileBlock(sealed, refOf(ref, part, nonce, block), key);
  } catch {
    console.error("[buddy-files] a stored block does not open");
    throw fileDamaged();
  }
}

/** Reads anywhere in a file, for looking at its structure. */
export interface ByteSource {
  readonly size: number;
  /** Shorter at the end of the file. */
  at: (offset: number, length: number) => Promise<Buffer>;
  all: () => AsyncIterable<Buffer>;
}
export const bufferSource = (bytes: Buffer): ByteSource => ({ size: bytes.length, at: async (offset, length) => bytes.subarray(offset, offset + length), all: () => once(bytes) });

/** The last pieces that were read stay for a moment: a structure is read in many small steps. */
const KEPT_PIECES = 32;
export function blobSource(ref: BlobRef, stored: readonly StoredPart[], key: BuddyKey): ByteSource {
  const kept = new Map<number, Buffer>();
  const piece = async (n: number): Promise<Buffer> => {
    const known = kept.get(n);
    if (known) {
      kept.delete(n);
      kept.set(n, known);
      return known;
    }
    const read = await gather(readBlob(ref, stored, key, n * BUDDY_BLOCK_BYTES, Math.min(ref.bytes, (n + 1) * BUDDY_BLOCK_BYTES)));
    kept.set(n, read);
    if (kept.size > KEPT_PIECES) kept.delete(kept.keys().next().value!);
    return read;
  };
  return {
    size: ref.bytes,
    all: () => readBlob(ref, stored, key),
    at: async (offset, length) => {
      const to = Math.min(ref.bytes, offset + length);
      if (offset < 0 || offset >= to) return Buffer.alloc(0);
      // Long pieces are read in one go, past the kept ones.
      if (to - offset > 4 * BUDDY_BLOCK_BYTES) return gather(readBlob(ref, stored, key, offset, to));
      const first = Math.floor(offset / BUDDY_BLOCK_BYTES);
      const pieces: Buffer[] = [];
      for (let n = first; n * BUDDY_BLOCK_BYTES < to; n += 1) pieces.push(await piece(n));
      const start = first * BUDDY_BLOCK_BYTES;
      return Buffer.concat(pieces).subarray(offset - start, to - start);
    }
  };
}
export async function gather(source: AsyncIterable<Buffer>): Promise<Buffer> {
  const pieces: Buffer[] = [];
  for await (const piece of source) pieces.push(piece);
  return Buffer.concat(pieces);
}
