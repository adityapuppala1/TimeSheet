/**
 * The contract of Private chat (packages/shared/src/buddy-private.ts) against what the library really sends.
 *
 * fixtures/buddy-private-library.json was written by @matrix-org/matrix-sdk-crypto-wasm 19.3.1 between three made-up devices of two made-up people:
 * set-up, joining, looking up keys, taking one, writing. It holds public keys and sealed copies only. A schema that refuses one of them would leave
 * somebody stuck, because the library offers a refused request again and again.
 */
import { createPublicKey, diffieHellman, generateKeyPairSync } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  BUDDY_PRIVATE_LIBRARY,
  BUDDY_PRIVATE_LIMITS,
  BUDDY_PRIVATE_REVIEW,
  buddyLibraryUser,
  buddyPrivateApproveSchema,
  buddyPrivateClaimSchema,
  BUDDY_PRIVATE_ENVELOPE,
  buddyPrivateCopySchema,
  buddyPrivateDeviceSchema,
  buddyPrivateIdentitySchema,
  buddyPrivateInboxQuery,
  buddyPrivateQuerySchema,
  buddyPrivateReceivedSchema,
  buddyPrivateReportSchema,
  buddyPrivateSendSchema,
  buddyPrivateShareSchema,
  buddyPrivateSignaturesSchema,
  buddyPrivateUploadSchema,
  personOfLibraryUser
} from "@timesheet/shared";

const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const ROOT = path.resolve(import.meta.dirname, "..", "..", "..", "..");
type Json = Record<string, any>;
const real: Json = JSON.parse(readFileSync(path.join(import.meta.dirname, "..", "fixtures", "buddy-private-library.json"), "utf8"));
const copyOf = <T>(value: T): T => structuredClone(value);
const accepts = (schema: { safeParse: (value: unknown) => { success: boolean } }, value: unknown) => schema.safeParse(value).success;
const uuid = (n: number) => `11111111-1111-4111-8111-${String(n).padStart(12, "0")}`;

describe("the review", () => {
  it("is filled only together with its document, and for the version that is used", () => {
    const review = BUDDY_PRIVATE_REVIEW as { by: string; date: string; commit: string; libraryMajor: number } | null;
    const written = existsSync(path.join(ROOT, "docs", "BUDDY_PRIVATE_REVIEW.md"));
    if (review === null) return;
    expect(written, "docs/BUDDY_PRIVATE_REVIEW.md is missing").toBe(true);
    expect(review.by.trim().length).toBeGreaterThan(2);
    expect(review.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(review.commit).toMatch(/^[a-f0-9]{7,40}$/);
    const web = JSON.parse(readFileSync(path.join(ROOT, "apps", "web", "package.json"), "utf8")) as { dependencies: Record<string, string> };
    expect(web.dependencies[BUDDY_PRIVATE_LIBRARY.name]).toBe(BUDDY_PRIVATE_LIBRARY.version);
    expect(review.libraryMajor).toBe(Number(BUDDY_PRIVATE_LIBRARY.version.split(".")[0]));
  });
});

const copies = real.copy.map(({ "org.matrix.msgid": _number, ...copy }: Json) => copy);
describe("what the library sends is accepted as it is", () => {
  const cases: [string, { safeParse: (value: unknown) => { success: boolean; data?: unknown } }, unknown[]][] = [
    ["its keys, at the first time and later", buddyPrivateUploadSchema, real.upload],
    ["looking up people", buddyPrivateQuerySchema, real.query],
    ["taking a key", buddyPrivateClaimSchema, real.claim],
    ["the identity", buddyPrivateIdentitySchema, real.identity],
    ["the main device's signature for a new one", buddyPrivateApproveSchema, real.approve],
    ["a new device's signature under its own identity", buddyPrivateSignaturesSchema, real.signatures],
    ["a sealed copy, without the library's own number (the browser takes it out)", buddyPrivateCopySchema, copies]
  ];
  it.each(cases)("%s", (_name, schema, requests) => {
    expect(requests.length).toBeGreaterThan(0);
    // Nothing is dropped or changed on the way: a signature covers all of it.
    for (const request of requests) expect(schema.safeParse(request)).toEqual({ success: true, data: request });
  });

  it("many people at once, because it asks about everybody it lost sight of", () => {
    const people = (count: number) => ({ device_keys: Object.fromEntries(Array.from({ length: count }, (_, i) => [buddyLibraryUser(uuid(i), uuid(0)), []])) });
    expect(accepts(buddyPrivateQuerySchema, people(BUDDY_PRIVATE_LIMITS.libraryPeopleMax))).toBe(true);
    expect(accepts(buddyPrivateQuerySchema, people(BUDDY_PRIVATE_LIMITS.libraryPeopleMax + 1))).toBe(false);
    expect(accepts(buddyPrivateQuerySchema, { device_keys: {} })).toBe(false);
  });
});

describe("anything else is refused", () => {
  it("a field nobody knows, anywhere", () => {
    for (const [schema, request] of [[buddyPrivateUploadSchema, real.upload[0]], [buddyPrivateQuerySchema, real.query[0]], [buddyPrivateClaimSchema, real.claim[0]], [buddyPrivateIdentitySchema, real.identity[0]], [buddyPrivateCopySchema, copies[0]]] as const) {
      expect(accepts(schema, { ...request, more: 1 })).toBe(false);
    }
    const inside = copyOf(real.upload[0]);
    inside.device_keys.unsigned = { device_display_name: "Ana's laptop" };
    expect(accepts(buddyPrivateUploadSchema, inside)).toBe(false);
  });

  it("device keys that don't carry their own name and signature", () => {
    const keys = real.upload[0].device_keys;
    const without = copyOf(keys);
    without.signatures[keys.user_id] = {};
    expect(accepts(buddyPrivateUploadSchema, { device_keys: without })).toBe(false);
    expect(accepts(buddyPrivateUploadSchema, { device_keys: { ...copyOf(keys), device_id: uuid(1) } })).toBe(false);
  });

  it("a key of an identity under another name, or in another place", () => {
    const renamed = copyOf(real.identity[0]);
    const [name, value] = Object.entries(renamed.keys.master_key.keys)[0];
    renamed.keys.master_key.keys = { [name]: String(value).replace(/^./, (first) => (first === "A" ? "B" : "A")) };
    expect(accepts(buddyPrivateIdentitySchema, renamed)).toBe(false);
    const swapped = copyOf(real.identity[0]);
    [swapped.keys.self_signing_key, swapped.keys.user_signing_key] = [swapped.keys.user_signing_key, swapped.keys.self_signing_key];
    expect(accepts(buddyPrivateIdentitySchema, swapped)).toBe(false);
  });

  /** The same bytes, with bits at the end that belong to none of them. */
  const respelled = (text: string) => {
    const other = text.slice(0, -1) + ALPHABET[ALPHABET.indexOf(text.at(-1)!) + 1];
    expect([other === text, Buffer.from(other, "base64").equals(Buffer.from(text, "base64"))]).toEqual([false, true]);
    return other;
  };
  /** Every text in `request` that `pick` finds, one after the other in another spelling. */
  const inTurn = (request: Json, pick: RegExp, change: (text: string) => string) => [...new Set(JSON.stringify(request).match(pick))].map((text) => JSON.parse(JSON.stringify(request).replaceAll(text, change(text))));
  const requests = [[buddyPrivateUploadSchema, real.upload[0]], [buddyPrivateIdentitySchema, real.identity[0]], [buddyPrivateApproveSchema, real.approve[0]], [buddyPrivateSignaturesSchema, real.signatures[0]]] as const;

  it("a key or a signature in another spelling of the same bytes", () => {
    let tried = 0;
    // Between a quote or a colon and a quote: keys of 43 signs, signatures of 86.
    for (const [schema, request] of requests) {
      for (const changed of inTurn(request, /(?<=")(?:[A-Za-z0-9+/]{43}|[A-Za-z0-9+/]{86})(?=")/g, respelled)) {
        expect(accepts(schema, changed)).toBe(false);
        tried += 1;
      }
    }
    expect(tried).toBeGreaterThan(15);
    const commitment = "A".repeat(43);
    const message = (over: object) => ({ id: uuid(1), commitment, silent: false, copies: [{ deviceId: uuid(2), copy: copies[0] }], ...over });
    expect([accepts(buddyPrivateSendSchema, message({})), accepts(buddyPrivateSendSchema, message({ commitment: respelled(commitment) }))]).toEqual([true, false]);
  });

  const weak = [...readFileSync(path.join(ROOT, "packages", "shared", "src", "buddy-private.ts"), "utf8").split("WEAK_KEYS")[1].matchAll(/^ {2}"([A-Za-z0-9+/]{43})"/gm)].map((found) => found[1]);
  it("the eighteen spellings of a key that is worth nothing, wherever a key can stand", () => {
    expect(new Set(weak).size).toBe(18);
    for (const key of weak) for (const [schema, request] of requests) for (const changed of inTurn(request, /(?<=")[A-Za-z0-9+/]{43}(?=")/g, () => key)) expect(accepts(schema, changed), key).toBe(false);
  });
  it("and they are worth nothing: anybody signs with them, or everybody agrees on the same key", () => {
    const point = (crv: string, key: string) => createPublicKey({ key: { kty: "OKP", crv, x: Buffer.from(key, "base64").toString("base64url") }, format: "jwk" });
    // Counted, not asked of OpenSSL: its newer versions refuse such a key by themselves. Eight times the point is the neutral one (0, 1).
    const P = 2n ** 255n - 19n;
    const mod = (n: bigint) => ((n % P) + P) % P;
    const power = (base: bigint, exponent: bigint) => {
      let [result, square] = [1n, mod(base)];
      for (let left = exponent; left > 0n; left >>= 1n) {
        if (left & 1n) result = mod(result * square);
        square = mod(square * square);
      }
      return result;
    };
    const inverse = (n: bigint) => power(n, P - 2n);
    const D = mod(-121665n * inverse(121666n));
    const signs = (key: string) => {
      let y = mod(BigInt(`0x${Buffer.from(key, "base64").reverse().toString("hex")}`) & (2n ** 255n - 1n));
      const xx = mod((y * y - 1n) * inverse(D * y * y + 1n));
      let x = power(xx, (P + 3n) / 8n);
      if (mod(x * x) !== xx) x = mod(x * power(2n, (P - 1n) / 4n));
      if (mod(x * x) !== xx) return false; // no point of the curve
      for (let times = 0; times < 3; times += 1) {
        const product = mod(D * x * x * y * y);
        [x, y] = [mod(2n * x * y * inverse(1n + product)), mod((y * y + x * x) * inverse(1n - product))];
      }
      return x === 0n && y === 1n;
    };
    const agrees = (key: string) => {
      try {
        return !diffieHellman({ privateKey: generateKeyPairSync("x25519").privateKey, publicKey: point("X25519", key) }).every((byte) => byte === 0);
      } catch {
        return false;
      }
    };
    expect(weak.filter((key) => !signs(key) && agrees(key))).toEqual([]);
    const good = Buffer.from(generateKeyPairSync("ed25519").publicKey.export({ format: "jwk" }).x!, "base64url").toString("base64").replace("=", "");
    expect([signs(good), agrees(good)]).toEqual([false, true]);
  });

  it("signatures for two things, or for a device where an identity belongs", () => {
    const [person, signed] = Object.entries(real.approve[0])[0] as [string, Json];
    expect(accepts(buddyPrivateApproveSchema, { [person]: { ...signed, [uuid(1)]: Object.values(signed)[0] } })).toBe(false);
    expect(accepts(buddyPrivateSignaturesSchema, real.approve[0])).toBe(false);
    expect(accepts(buddyPrivateApproveSchema, real.signatures[0])).toBe(false);
  });

  it("too many keys at once, or a fallback key among the others", () => {
    const [, one] = Object.entries(real.upload[0].one_time_keys)[0];
    const keys = (count: number) => Object.fromEntries(Array.from({ length: count }, (_, i) => [`signed_curve25519:A${i}`, one]));
    expect(accepts(buddyPrivateUploadSchema, { one_time_keys: keys(BUDDY_PRIVATE_LIMITS.oneTimeKeysMax) })).toBe(true);
    expect(accepts(buddyPrivateUploadSchema, { one_time_keys: keys(BUDDY_PRIVATE_LIMITS.oneTimeKeysMax + 1) })).toBe(false);
    const withFallback = real.upload.find((upload: Json) => Object.keys(upload.fallback_keys).length > 0);
    expect(accepts(buddyPrivateUploadSchema, { one_time_keys: withFallback.fallback_keys })).toBe(false);
  });

  it("a copy that is too long, for two devices, of another kind, or with anything beside it", () => {
    const [copy] = copies;
    const [key, sealed] = Object.entries(copy.ciphertext)[0] as [string, Json];
    const of = (body: string, more = {}) => ({ ...copy, ciphertext: { [key]: { ...sealed, body }, ...more } });
    const room = BUDDY_PRIVATE_ENVELOPE.copyBodyMax;
    expect(JSON.stringify(of("A".repeat(room))).length).toBeLessThanOrEqual(BUDDY_PRIVATE_LIMITS.copyMaxBytes);
    expect(accepts(buddyPrivateCopySchema, real.copy[0])).toBe(false);
    expect(accepts(buddyPrivateCopySchema, of("A".repeat(room)))).toBe(true);
    expect(accepts(buddyPrivateCopySchema, of("A".repeat(room + 1)))).toBe(false);
    expect(accepts(buddyPrivateCopySchema, of("AAAA", { [key.replace(/^./, "z")]: sealed }))).toBe(false);
    expect(accepts(buddyPrivateCopySchema, { ...copy, algorithm: "m.megolm.v1.aes-sha2" })).toBe(false);
    expect(accepts(buddyPrivateCopySchema, of("a text that is not sealed"))).toBe(false);
  });
});

describe("our own requests", () => {
  const copy = copies[0];
  const message = { id: uuid(1), commitment: "A".repeat(43), silent: false, copies: [{ deviceId: uuid(2), copy }] };

  it("a message names each device once", () => {
    expect(buddyPrivateSendSchema.parse(message).leftOut).toEqual([]);
    expect(accepts(buddyPrivateSendSchema, { ...message, copies: [...message.copies, ...message.copies] })).toBe(false);
    expect(accepts(buddyPrivateSendSchema, { ...message, leftOut: [uuid(2)] })).toBe(false);
    expect(accepts(buddyPrivateSendSchema, { ...message, copies: [] })).toBe(false);
    expect(accepts(buddyPrivateSendSchema, { ...message, copies: Array.from({ length: BUDDY_PRIVATE_LIMITS.copiesMax + 1 }, (_, i) => ({ deviceId: uuid(i), copy })) })).toBe(false);
  });

  it("there is no field a text, a name or a file could travel in", () => {
    for (const more of [{ text: "hello" }, { mentions: [] }, { fileIds: [] }, { preview: "h" }]) expect(accepts(buddyPrivateSendSchema, { ...message, ...more })).toBe(false);
  });

  it("the share is asked for this browser only: no device can be named", () => {
    expect(accepts(buddyPrivateShareSchema, {})).toBe(true);
    expect(accepts(buddyPrivateShareSchema, { deviceId: uuid(1) })).toBe(false);
  });

  it("a device has a plain name", () => {
    expect(accepts(buddyPrivateDeviceSchema, { name: "Chrome on Windows", password: "x" })).toBe(true);
    for (const name of ["", "   ", "a\nb", "evil\u202egnp.exe", "x".repeat(61)]) expect(accepts(buddyPrivateDeviceSchema, { name })).toBe(false);
  });

  it("copies are confirmed one by one, by numbers of the database", () => {
    expect(accepts(buddyPrivateReceivedSchema, { ids: ["1", "9007199254740993"] })).toBe(true);
    for (const ids of [[], [1], ["0"], ["-1"], ["1 OR 1=1"]]) expect(accepts(buddyPrivateReceivedSchema, { ids })).toBe(false);
    expect(accepts(buddyPrivateInboxQuery, { after: "12" })).toBe(true);
    expect(accepts(buddyPrivateInboxQuery, { after: "all" })).toBe(false);
  });

  it("a report holds the exact text and its opening, and at most five earlier messages", () => {
    const opened = { body: "{ \"b\":1 }", opening: "A".repeat(43) };
    const report = { chatId: 1, reason: "HARASSMENT", message: opened };
    expect(buddyPrivateReportSchema.parse(report)).toEqual({ ...report, earlier: [] });
    expect(accepts(buddyPrivateReportSchema, { ...report, earlier: Array.from({ length: 6 }, () => opened) })).toBe(false);
  });
});

describe("names of people", () => {
  it("are read back only for their own workspace", () => {
    expect(real.upload[0].device_keys.user_id).toBe(buddyLibraryUser(real.ana, real.workspaceId));
    expect(personOfLibraryUser(buddyLibraryUser(real.ana, real.workspaceId), real.workspaceId)).toBe(real.ana);
    expect(personOfLibraryUser(buddyLibraryUser(real.ana, uuid(9)), real.workspaceId)).toBeNull();
    for (const name of ["", real.ana, `@${real.ana}`, `@${real.ana}:${real.workspaceId}:x`]) expect(personOfLibraryUser(name, real.workspaceId)).toBeNull();
  });
});
