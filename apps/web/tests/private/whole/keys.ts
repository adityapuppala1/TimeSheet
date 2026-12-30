/**
 * The private keys of a device, found from outside. The product never gives them out, so the test works them out again: the library draws every key from a
 * ChaCha12 stream whose 32-byte seed it gets from the browser's `crypto.getRandomValues`, and that call can be watched (watch.ts). The same stream is made here, and
 * a piece of it is a private key when its public half is one that the device sent to the server. So nothing here depends on how the library stores its keys.
 */
import { createPrivateKey, createPublicKey } from "node:crypto";

const ED = Buffer.from("302e020100300506032b657004220420", "hex");
const X = Buffer.from("302e020100300506032b656e04220420", "hex");
const publicOf = (prefix: Buffer, secret: Buffer) => createPublicKey(createPrivateKey({ key: Buffer.concat([prefix, secret]), format: "der", type: "pkcs8" })).export({ format: "der", type: "spki" }).subarray(-32).toString("base64").replace(/=+$/, "");

const rotate = (value: number, by: number) => (value << by) | (value >>> (32 - by));
function block(state: Uint32Array, out: Uint32Array) {
  const x = Uint32Array.from(state);
  const quarter = (a: number, b: number, c: number, d: number) => {
    x[a] += x[b]; x[d] = rotate(x[d] ^ x[a], 16);
    x[c] += x[d]; x[b] = rotate(x[b] ^ x[c], 12);
    x[a] += x[b]; x[d] = rotate(x[d] ^ x[a], 8);
    x[c] += x[d]; x[b] = rotate(x[b] ^ x[c], 7);
  };
  for (let round = 0; round < 6; round++) {
    quarter(0, 4, 8, 12); quarter(1, 5, 9, 13); quarter(2, 6, 10, 14); quarter(3, 7, 11, 15);
    quarter(0, 5, 10, 15); quarter(1, 6, 11, 12); quarter(2, 7, 8, 13); quarter(3, 4, 9, 14);
  }
  for (let at = 0; at < 16; at++) out[at] = x[at] + state[at];
}
/** What the library draws after it got this seed. */
export function stream(seed: Buffer, bytes: number): Buffer {
  const state = new Uint32Array(16);
  state.set([0x61707865, 0x3320646e, 0x79622d32, 0x6b206574]);
  for (let at = 0; at < 8; at++) state[4 + at] = seed.readUInt32LE(at * 4);
  const out = Buffer.alloc(Math.ceil(bytes / 64) * 64);
  const words = new Uint32Array(16);
  for (let at = 0; at < out.length; at += 64) {
    block(state, words);
    for (let word = 0; word < 16; word++) out.writeUInt32LE(words[word], at + word * 4);
    state[12]++;
  }
  return out;
}

export interface FoundKey {
  secret: Buffer;
  /** Base64 without "=". */
  publicKey: string;
}
/** The private halves of these public keys, as far as they come from one of the seeds. */
export function privateKeysOf(publicKeys: ReadonlySet<string>, seeds: readonly Buffer[], bytes = 16_384): FoundKey[] {
  const found = new Map<string, FoundKey>();
  for (const seed of seeds) {
    const drawn = stream(seed, bytes);
    for (let at = 0; at + 32 <= drawn.length && found.size < publicKeys.size; at += 4) {
      const secret = drawn.subarray(at, at + 32);
      for (const prefix of [X, ED]) {
        const publicKey = publicOf(prefix, secret);
        if (publicKeys.has(publicKey) && !found.has(publicKey)) found.set(publicKey, { secret: Buffer.from(secret), publicKey });
      }
    }
  }
  return [...found.values()];
}
