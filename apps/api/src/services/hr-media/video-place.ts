/**
 * Where a video was taken, out of its file while it comes in. Phones write it, like the camera and the owner's own words, into a few boxes at known
 * places of an MP4 (`udta`, `meta`, `uuid`) and into `Tags` of a WebM. Each becomes an empty box of the same length, filled with zeros, so nothing else
 * in the file moves and it plays as before. Nothing is held back but the few bytes of a header that is cut in two.
 *
 * NOT FOUND HERE: what a camera records as a track of its own, second by second (some action cameras and drones), or writes into the picture or the sound.
 * A file that is not built like one passes as it came.
 */
import { setImmediate as giveWay } from "node:timers/promises";

type Act = "ENTER" | "KEEP" | "BLANK";
interface Box {
  act: Act;
  /** Its header, and what follows that belongs to it. Infinity: to the end of the file. */
  head: number;
  body: number;
}
const HEADER_MOST = 16;
/** A file can be made of millions of tiny boxes. After so many of them everybody else has a turn. */
const BOXES_AT_ONCE = 5_000;

const MP4_ACTS: Record<string, Act> = { moov: "ENTER", trak: "ENTER", udta: "BLANK", meta: "BLANK", uuid: "BLANK" };
function mp4Box(data: Buffer, at: number): Box | null {
  const name = data.toString("latin1", at + 4, at + 8);
  if (!/^[\x20-\x7e\xa9]{4}$/.test(name)) return null;
  const short = data.readUInt32BE(at);
  const head = short === 1 ? 16 : 8;
  const size = short === 1 ? Number(data.readBigUInt64BE(at + 8)) : short;
  const act = MP4_ACTS[name] ?? "KEEP";
  if (short === 0) return { act, head, body: Infinity };
  return size < head ? null : { act, head, body: size - head };
}
const mp4Empty = (data: Buffer, at: number): number => data.write("free", at + 4, "latin1");

const SEGMENT = 0x18538067;
const CLUSTER = 0x1f43b675;
const TAGS = 0x1254c367;
const VOID = 0xec;
function webmBox(data: Buffer, at: number): Box | null {
  const idLength = Math.clz32(data[at]!) - 23;
  const sizeLength = Math.clz32(data[at + idLength] ?? 0) - 23;
  if (idLength > 4 || sizeLength > 8) return null;
  const id = data.readUIntBE(at, idLength);
  const head = idLength + sizeLength;
  let size = BigInt(`0x${data.toString("hex", at + idLength, at + head)}`);
  const mark = 1n << BigInt(7 * sizeLength);
  size -= mark;
  const openEnded = size === mark - 1n;
  // What is inside a part of unknown length lies there like its neighbours.
  if (id === SEGMENT || (id === CLUSTER && openEnded)) return { act: "ENTER", head, body: 0 };
  return openEnded ? null : { act: id === TAGS ? "BLANK" : "KEEP", head, body: Number(size) };
}
/** The name of an empty part is three bytes shorter, so its length is written longer, or begins further back. */
function webmEmpty(data: Buffer, at: number, { head, body }: Box): void {
  const width = Math.min(8, head - 1);
  const size = BigInt(body + head - 1 - width) + (1n << BigInt(7 * width));
  data.fill(0, at, at + head);
  data[at] = VOID;
  data.write(size.toString(16).padStart(2 * width, "0"), at + 1, "hex");
}

const FORMATS: Record<string, { box: (data: Buffer, at: number) => Box | null; empty: (data: Buffer, at: number, box: Box) => unknown }> = {
  "video/mp4": { box: mp4Box, empty: mp4Empty },
  "video/webm": { box: webmBox, empty: webmEmpty }
};

/** Goes from box to box. Between two pieces it knows how much of the current one is still to come. */
class Walk {
  private left = 0;
  private blank = false;
  constructor(private readonly format: (typeof FORMATS)[string]) {}

  /** Nothing more to do with this piece: at its end, or at a header of which the rest is still to come. */
  isThrough(data: Buffer, at: number): boolean {
    return at >= data.length || (this.left === 0 && data.length - at < HEADER_MOST);
  }
  /** Answers how far it got. */
  go(data: Buffer, from: number): number {
    let at = from;
    for (let n = 0; n < BOXES_AT_ONCE && !this.isThrough(data, at); n += 1) at = this.left > 0 ? this.inside(data, at) : this.next(data, at);
    return at;
  }
  private inside(data: Buffer, at: number): number {
    const end = Math.min(data.length, at + this.left);
    if (this.blank) data.fill(0, at, end);
    this.left -= end - at;
    return end;
  }
  private next(data: Buffer, at: number): number {
    const found = this.format.box(data, at) ?? { act: "KEEP", head: 0, body: Infinity };
    this.blank = found.act === "BLANK";
    if (this.blank) this.format.empty(data, at, found);
    this.left = found.act === "ENTER" ? 0 : found.body;
    return at + found.head;
  }
}

/** Same length, same order. It writes into the pieces it is given. */
export async function* withoutPlace(pieces: AsyncIterable<Buffer>, mime: string): AsyncGenerator<Buffer> {
  const walk = new Walk(FORMATS[mime]!);
  let rest: Buffer = Buffer.alloc(0);
  for await (const piece of pieces) {
    const data = rest.length > 0 ? Buffer.concat([rest, piece]) : piece;
    let at = walk.go(data, 0);
    while (!walk.isThrough(data, at)) {
      await giveWay();
      at = walk.go(data, at);
    }
    rest = data.subarray(at);
    if (at > 0) yield data.subarray(0, at);
  }
  if (rest.length > 0) yield rest;
}
