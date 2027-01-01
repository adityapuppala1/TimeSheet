/** services/hr-media/video-place.ts: small files built by hand, in pieces of every size. */
import { describe, expect, it } from "vitest";
import { withoutPlace } from "../../src/services/hr-media/video-place.js";

const PLACE = "+12.9716+077.5946/";
const box = (name: string, ...inside: (Buffer | string)[]) => {
  const body = Buffer.concat(inside.map((i) => Buffer.from(i as string, "latin1")));
  const head = Buffer.alloc(8);
  head.writeUInt32BE(8 + body.length);
  head.write(name, 4, "latin1");
  return Buffer.concat([head, body]);
};
const long = (name: string, body: Buffer) => {
  const head = Buffer.alloc(16);
  head.writeUInt32BE(1);
  head.write(name, 4, "latin1");
  head.writeBigUInt64BE(BigInt(16 + body.length), 8);
  return Buffer.concat([head, body]);
};
const cleaned = async (file: Buffer, mime: string, size: number) => {
  const pieces = (async function* () {
    for (let at = 0; at < file.length; at += size) yield Buffer.from(file.subarray(at, at + size));
  })();
  const out: Buffer[] = [];
  for await (const p of withoutPlace(pieces, mime)) out.push(p);
  return Buffer.concat(out);
};
const SIZES = [1, 7, 16, 61, 100_000];

describe("an MP4", () => {
  // The picture data holds the same words on purpose: it must come through as it is.
  const media = Buffer.from(`udta meta ${PLACE} ${"frame".repeat(40)}`);
  const track = (...more: Buffer[]) => box("trak", box("tkhd", "t".repeat(40)), box("mdia", "m".repeat(60)), ...more);
  const build = (end: Buffer) => Buffer.concat([box("ftyp", "isom\0\0\0\0isom"), box("moov", box("mvhd", "h".repeat(50)), track(box("meta", PLACE)), box("udta", box("\xa9xyz", PLACE), box("loci", PLACE)), box("meta", box("ilst", PLACE)), track()), box("uuid", `0123456789abcdef${PLACE}`), end]);
  it.each(SIZES)("loses its place and keeps everything else where it was, in pieces of %i", async (size) => {
    for (const end of [box("mdat", media), long("mdat", media)]) {
      const file = build(end);
      const out = await cleaned(file, "video/mp4", size);
      expect(out.length).toBe(file.length);
      expect(out.subarray(-end.length).equals(end)).toBe(true);
      expect(out.subarray(0, -end.length).includes(PLACE)).toBe(false);
      expect(out.subarray(0, -end.length).toString("latin1").match(/free/g)).toHaveLength(4);
      for (const kept of ["mvhd", "tkhd", "mdia", "h".repeat(50), "m".repeat(60)]) expect(out.includes(kept)).toBe(true);
    }
  });
  it("without a place stays the same, and so does one that is not built like an MP4", async () => {
    const plain = Buffer.concat([box("ftyp", "isom"), box("moov", box("mvhd", "h".repeat(50)), track()), box("mdat", media)]);
    const broken = Buffer.concat([box("ftyp", "isom"), Buffer.from(Array.from({ length: 300 }, (_, i) => (i * 31) & 255))]);
    for (const file of [plain, broken]) for (const size of SIZES) expect((await cleaned(file, "video/mp4", size)).equals(file)).toBe(true);
  });
});

describe("a file of nothing but tiny parts", () => {
  it("leaves the server time for everybody else", async () => {
    const file = Buffer.concat([Buffer.from("1853806701ffffffffffffff", "hex"), Buffer.alloc(4 * 1024 * 1024, Buffer.from("e780", "hex"))]);
    let [turns, going] = [0, true];
    const others = () => { turns += 1; if (going) setImmediate(others); };
    setImmediate(others);
    const out = await cleaned(file, "video/webm", file.length);
    going = false;
    expect(out.equals(file)).toBe(true);
    expect(turns).toBeGreaterThan(100);
  });
});

describe("a WebM", () => {
  const part = (id: string, body: Buffer, sizeBytes: number) => {
    const size = Buffer.alloc(sizeBytes);
    let n = body.length;
    for (let i = sizeBytes - 1; i >= 0; i -= 1, n = Math.floor(n / 256)) size[i] = n & 255;
    size[0]! |= 1 << (8 - sizeBytes);
    return Buffer.concat([Buffer.from(id, "hex"), size, body]);
  };
  const open = (id: string, body: Buffer) => Buffer.concat([Buffer.from(`${id}01ffffffffffffff`, "hex"), body]);
  const frame = part("a3", Buffer.from(`frame ${PLACE}`), 1);
  it.each([1, 2, 5, 8].flatMap((s) => SIZES.map((size) => [s, size])))("loses its tags (length in %i bytes, pieces of %i)", async (sizeBytes, size) => {
    const tags = part("1254c367", Buffer.from(`LOCATION ${PLACE} and more words`), sizeBytes);
    for (const cluster of [part("1f43b675", frame, 4), open("1f43b675", Buffer.concat([part("e7", Buffer.from([1]), 1), frame]))]) {
      const before = Buffer.concat([part("1a45dfa3", Buffer.from("webm matroska head"), 1), Buffer.from("1853806701ffffffffffffff", "hex"), part("1549a966", Buffer.from("info"), 1)]);
      const file = Buffer.concat([before, tags, cluster]);
      const out = await cleaned(file, "video/webm", size);
      expect(out.length).toBe(file.length);
      expect(out.subarray(0, before.length).equals(before)).toBe(true);
      expect(out.subarray(-cluster.length).equals(cluster)).toBe(true);
      const empty = out.subarray(before.length, before.length + tags.length);
      const width = Math.clz32(empty[1]!) - 23;
      const body = BigInt(`0x${empty.toString("hex", 1, 1 + width)}`) - (1n << BigInt(7 * width));
      expect([empty[0], 1 + width + Number(body)]).toEqual([0xec, tags.length]);
      expect(empty.subarray(1 + width).every((b) => b === 0)).toBe(true);
    }
  });
});
