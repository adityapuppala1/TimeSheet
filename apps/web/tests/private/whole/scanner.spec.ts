/** The search itself: every form of a text or a key is found in the middle of noise, and in every kind of file that it says it can read. */
import { createCipheriv, createPrivateKey, createPublicKey, randomBytes } from "node:crypto";
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { deflateSync, gzipSync, zstdCompressSync } from "node:zlib";
import { DatabaseSync } from "node:sqlite";
import { expect, test } from "@playwright/test";
import { privateKeysOf, stream } from "./keys.ts";
import { byteNeedles, Finder, textNeedles } from "./needles.ts";
import { levelLog, levelTable, mozLz4, snappy, sqliteCells, unpacked } from "./unpack.ts";

const MARK = "zq7b1kd93mx0ep5tuw2hs8vc";
const finds = (bytes: Buffer, secret?: Buffer) => new Finder(secret ? byteNeedles("x", secret) : textNeedles("x", MARK)).find(bytes).length > 0;
const noise = () => randomBytes(1000);

test("each form of a text and of a key, behind any number of bytes", () => {
  const key = randomBytes(32);
  for (const [bytes, secret] of [[Buffer.from(MARK), undefined], [Buffer.from(MARK, "utf16le"), undefined], [Buffer.from(MARK, "utf16le").swap16(), undefined], [key, key]] as const) {
    const forms: Buffer[] = [bytes];
    for (const before of [0, 1, 2, 3, 4]) {
      const around = Buffer.concat([randomBytes(before), bytes, randomBytes(7)]);
      const texts = [around.toString("base64"), around.toString("base64url"), around.toString("hex"), around.toString("hex").toUpperCase(), around.toString("base64").replaceAll("/", String.raw`\/`), [...around].join(","), JSON.stringify([...around]), [...around].map((one) => `%${one.toString(16).padStart(2, "0").toUpperCase()}`).join(""), encodeURIComponent(around.toString("base64url"))];
      for (const text of texts) forms.push(Buffer.from(text), Buffer.from(text, "utf16le"));
    }
    for (const form of forms) expect(finds(Buffer.concat([noise(), form, noise()]), secret), form.toString("latin1").slice(0, 60)).toBe(true);
  }
  const inJson = Buffer.from(JSON.stringify({ a: JSON.stringify({ text: `"${MARK}"` }) }));
  expect(finds(inJson)).toBe(true);
  expect(finds(Buffer.from(encodeURIComponent(`about ${MARK}?`)))).toBe(true);
});

test("noise, and the same text sealed, has no find", () => {
  expect(finds(randomBytes(5e6))).toBe(false);
  const cipher = createCipheriv("aes-256-gcm", randomBytes(32), randomBytes(12));
  expect(finds(Buffer.concat([cipher.update(MARK.repeat(50)), cipher.final()]))).toBe(false);
});

test("squeezed: gzip in the middle of a file, zlib, zstd, Snappy, Firefox's LZ4", () => {
  const long = Buffer.from(`${"what a day, what a day. ".repeat(50)}${MARK}`);
  for (const file of [Buffer.concat([noise(), gzipSync(long), noise()]), deflateSync(long), zstdCompressSync(long)]) {
    expect(finds(file)).toBe(false);
    expect(unpacked(file, "x").some((one) => finds(one))).toBe(true);
  }
  // By hand: "ab", then seven letters copied from two back.
  expect(snappy(Buffer.from([9, 4, 0x61, 0x62, 0x01 | (3 << 2), 2]))?.toString()).toBe("ababababa");
  // A token of 2 plain letters and a copy of 4 + 3 from two back.
  expect(mozLz4(Buffer.concat([Buffer.from("mozLz40\0"), Buffer.from([9, 0, 0, 0, 0x23, 0x61, 0x62, 2, 0])]))?.toString()).toBe("ababababa");
});

test("LevelDB: a log in two pieces, and a table whose keys share their beginning", () => {
  const varint = (n: number) => (n < 128 ? Buffer.from([n]) : Buffer.from([(n & 127) | 128, n >> 7]));
  const record = (kind: number, part: Buffer) => { const head = Buffer.alloc(7); head.writeUInt16LE(part.length, 4); head[6] = kind; return Buffer.concat([head, part]); };
  const batch = Buffer.concat([Buffer.alloc(12), Buffer.from([1]), varint(1), Buffer.from("k"), varint(MARK.length), Buffer.from(MARK)]);
  const log = Buffer.concat([record(2, batch.subarray(0, 25)), record(4, batch.subarray(25))]);
  expect(finds(log)).toBe(false);
  expect(levelLog(log).some((one) => finds(one))).toBe(true);

  const block = (rows: [number, Buffer, Buffer][]) => Buffer.concat([...rows.flatMap(([shared, own, value]) => [varint(shared), varint(own.length), varint(value.length), own, value]), Buffer.from([0, 0, 0, 0, 1, 0, 0, 0])]);
  const data = block([[0, Buffer.from(MARK), Buffer.from("1")], [12, Buffer.from("other"), Buffer.from("2")]]);
  const index = block([[0, Buffer.from("z"), Buffer.concat([varint(0), varint(data.length)])]]);
  const footer = Buffer.alloc(48);
  Buffer.concat([varint(0), varint(0), varint(data.length + 5), varint(index.length)]).copy(footer);
  Buffer.from("57fb808b247547db", "hex").copy(footer, 40);
  const table = Buffer.concat([data, Buffer.alloc(5), index, Buffer.alloc(5), footer]);
  expect(levelTable(table).map(String)).toContain(`${MARK.slice(0, 12)}other`);
});

test("SQLite: a cell on several pages", () => {
  const folder = join(import.meta.dirname, "../test-results/whole-one-scanner");
  rmSync(folder, { recursive: true, force: true });
  mkdirSync(folder, { recursive: true });
  const path = join(folder, "a.sqlite");
  const db = new DatabaseSync(path);
  db.exec("CREATE TABLE t (a BLOB)");
  db.prepare("INSERT INTO t VALUES (?)").run(Buffer.concat([randomBytes(9000), Buffer.from(MARK), randomBytes(9000)]));
  db.close();
  expect(sqliteCells(path).some((one) => finds(one))).toBe(true);
});

test("a private key is worked out from its seed", () => {
  const seed = randomBytes(32);
  // The public half of what was drawn at place 64, made by Node.
  const secret = stream(seed, 128).subarray(64, 96);
  const known = privateKeysOf(new Set([publicOf(secret)]), [randomBytes(32), seed], 256);
  expect(known.map((one) => one.secret.toString("hex"))).toEqual([secret.toString("hex")]);
});
function publicOf(secret: Buffer) {
  return createPublicKey(createPrivateKey({ key: Buffer.concat([Buffer.from("302e020100300506032b656e04220420", "hex"), secret]), format: "der", type: "pkcs8" })).export({ format: "der", type: "spki" }).subarray(-32).toString("base64").replace(/=+$/, "");
}
