/**
 * The HR key ring (config/hr-key-ring.ts) and the AAD-bound field cipher (utils/hr-crypto.ts),
 * spec section 6 C9 and plan 1b decisions D2-D4.
 *
 * Every key here is a throwaway generated for the test run (randomBytes), never a real credential.
 * Rings are built with parseHrKeyRing and passed explicitly; only the "no ring" cases read env,
 * which is mocked so HR_DATA_KEYS is absent.
 */
import { createHmac, hkdfSync, randomBytes } from "node:crypto";
import { inspect } from "node:util";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mockEnv = vi.hoisted(() => ({ env: { HR_DATA_KEYS: undefined as string | undefined, HR_DATA_KEY_ACTIVE: undefined as number | undefined } }));
vi.mock("../../src/config/env.js", () => mockEnv);

const { parseHrKeyRing, hrKeyRingProblem } = await import("../../src/config/hr-key-ring.js");
const crypto = await import("../../src/utils/hr-crypto.js");
const {
  canonicalJson,
  decryptHrField,
  encryptHrField,
  getHrKeyRing,
  hrAadString,
  hrBlindIndex,
  hrBlindIndexCandidates,
  hrCipherVersion,
  hrKeyRingConfigured,
  reencryptHrField,
  rewrapHrDataKey,
  unwrapHrDataKey,
  wrapHrDataKey,
  HR_KEYS_MESSAGE
} = crypto;

const hex = () => randomBytes(32).toString("hex");
const K1 = hex();
const K2 = hex();
const ENC = hex();
const aad = { orgId: "org-1", entity: "HrChangeRequest", id: "req-1", field: "payload" };
const HEX64 = /[0-9a-f]{64}/i;

function ring(raw: string, active?: string | number) {
  const parsed = parseHrKeyRing(raw, active);
  if (!parsed) throw new Error("test ring did not parse");
  return parsed;
}
const ring1 = () => ring(`v1:${K1}`);
const ring12 = () => ring(`v1:${K1},v2:${K2}`);
const ring2only = () => ring(`v2:${K2}`);

/** Runs fn, returns the thrown error (fails the test if nothing is thrown). */
function thrown(fn: () => unknown): { message: string; statusCode?: number; code?: string } {
  try {
    fn();
  } catch (error) {
    return error as { message: string; statusCode?: number; code?: string };
  }
  throw new Error("expected a throw");
}

function flipChar(segment: string): string {
  const c = segment[0] === "A" ? "B" : "A";
  return c + segment.slice(1);
}

describe("parseHrKeyRing / hrKeyRingProblem", () => {
  it("returns null for undefined and blank", () => {
    expect(parseHrKeyRing(undefined)).toBeNull();
    expect(parseHrKeyRing("")).toBeNull();
    expect(parseHrKeyRing("   ")).toBeNull();
    expect(hrKeyRingProblem(undefined, undefined, ENC)).toBeNull();
  });

  it("takes the highest version as active, or the pinned one", () => {
    expect(ring12().active).toBe(2);
    expect(ring(`v1:${K1},v2:${K2}`, "1").active).toBe(1);
    expect(ring(`v1:${K1},v2:${K2}`, 1).active).toBe(1);
    expect(ring(` v2:${K2} , v1:${K1} `).active).toBe(2);
    expect(ring12().keyFor(1)).toEqual(Buffer.from(K1, "hex"));
    expect(ring12().keyFor(2)?.length).toBe(32);
    expect(ring12().keyFor(3)).toBeUndefined();
    expect(ring(` v2:${K2} , v1:${K1} `).versions()).toEqual([1, 2]);
    expect(hrKeyRingProblem(`v1:${K1},v2:${K2}`, "1", ENC)).toBeNull();
  });

  it("refuses a malformed entry, a duplicate version, a reused key, a pin not in the ring, and v0", () => {
    const bad: Array<[string, string | number | undefined]> = [
      [`v1:${K1.slice(2)}`, undefined], // short key
      [`v1:${K1}zz`, undefined],
      [`x1:${K1}`, undefined],
      [`v1:${K1},`, undefined], // empty entry
      [`v1:${K1},,v2:${K2}`, undefined],
      [`v1:${K1},v1:${K2}`, undefined], // duplicate version
      [`v1:${K1},v2:${K1}`, undefined], // same key bytes twice
      [`v1:${K1},v2:${K1.toUpperCase()}`, undefined], // same bytes, other case
      [`v1:${K1},v2:${K2}`, "3"], // pin not in the ring
      [`v1:${K1}`, "abc"],
      [`v0:${K1}`, undefined],
      [`v01:${K1}`, undefined]
    ];
    for (const [raw, active] of bad) {
      const error = thrown(() => parseHrKeyRing(raw, active));
      expect(error.message).not.toMatch(HEX64);
      expect(error.message).toMatch(/HR_DATA_KEY/);
      const problem = hrKeyRingProblem(raw, active, ENC);
      expect(problem).toBeTruthy();
      expect(problem).not.toMatch(HEX64);
    }
  });

  it("refuses a ring key equal to ENCRYPTION_KEY", () => {
    const problem = hrKeyRingProblem(`v1:${K1},v2:${ENC}`, undefined, ENC);
    expect(problem).toMatch(/ENCRYPTION_KEY/);
    expect(problem).toMatch(/v2/);
    expect(problem).not.toMatch(HEX64);
    expect(hrKeyRingProblem(`v1:${ENC.toUpperCase()}`, undefined, ENC)).toMatch(/ENCRYPTION_KEY/);
  });
});

describe("HrKeyRing never shows or shares its key bytes", () => {
  it("util.inspect, console formatting, String() and JSON.stringify show versions only", () => {
    const r = ring(`v1:${K1},v2:${K2}`, 2);
    for (const text of [inspect(r), inspect(r, { showHidden: true, depth: Infinity }), inspect({ nested: { r } }), String(r), JSON.stringify(r), JSON.stringify({ r })]) {
      expect(text).not.toMatch(HEX64);
      expect(text.toLowerCase()).not.toContain(K1.slice(0, 16));
      expect(text.toLowerCase()).not.toContain(K2.slice(0, 16));
    }
    expect(inspect(r)).toBe("HrKeyRing{active:v2, versions:[1,2]}");
    expect(JSON.stringify(r)).toBe('"HrKeyRing{active:v2, versions:[1,2]}"');
    expect(Object.keys(r)).toEqual([]);
    expect((r as unknown as { keys?: unknown }).keys).toBeUndefined();
  });

  it("returns copies: mutating a returned key or versions list does not change the ring", () => {
    const r = ring12();
    const key = r.keyFor(1)!;
    key.fill(0);
    expect(r.keyFor(1)).toEqual(Buffer.from(K1, "hex"));
    const versions = r.versions();
    versions.push(99);
    expect(r.versions()).toEqual([1, 2]);
    const payload = encryptHrField("still works", aad, r);
    expect(decryptHrField(payload, aad, r)).toBe("still works");
  });

  it("is frozen: active cannot be reassigned and no property can be added", () => {
    const r = ring12();
    expect(Object.isFrozen(r)).toBe(true);
    expect(() => {
      (r as unknown as { active: number }).active = 1;
    }).toThrow();
    expect(r.active).toBe(2);
  });
});

describe("field cipher", () => {
  it("round-trips and prefixes the active version", () => {
    const payload = encryptHrField("4111 1111 1111 1234", aad, ring12());
    expect(payload.startsWith("v2:")).toBe(true);
    expect(payload.split(":")).toHaveLength(4);
    expect(payload).not.toContain("1234");
    expect(hrCipherVersion(payload)).toBe(2);
    expect(decryptHrField(payload, aad, ring12())).toBe("4111 1111 1111 1234");
    expect(decryptHrField(encryptHrField("", aad, ring12()), aad, ring12())).toBe("");
    expect(decryptHrField(encryptHrField("नमस्ते ✓", aad, ring12()), aad, ring12())).toBe("नमस्ते ✓");
  });

  it("never repeats a ciphertext for the same plaintext", () => {
    const seen = new Set(Array.from({ length: 50 }, () => encryptHrField("same", aad, ring1())));
    expect(seen.size).toBe(50);
  });

  it("binds every AAD part: another orgId, entity, id or field fails with HR_DECRYPT_FAILED", () => {
    const payload = encryptHrField("secret", aad, ring1());
    for (const part of ["orgId", "entity", "id", "field"] as const) {
      const error = thrown(() => decryptHrField(payload, { ...aad, [part]: `${aad[part]}x` }, ring1()));
      expect(error.code).toBe("HR_DECRYPT_FAILED");
      expect(error.statusCode).toBe(500);
      expect(error.message).not.toContain("secret");
    }
  });

  it("fails a flipped ciphertext byte or tag with HR_DECRYPT_FAILED", () => {
    const payload = encryptHrField("a value long enough to flip", aad, ring1());
    const [v, iv, tag, ct] = payload.split(":");
    for (const tampered of [`${v}:${iv}:${flipChar(tag)}:${ct}`, `${v}:${iv}:${tag}:${flipChar(ct)}`, `${v}:${flipChar(iv)}:${tag}:${ct}`]) {
      expect(thrown(() => decryptHrField(tampered, aad, ring1())).code).toBe("HR_DECRYPT_FAILED");
    }
    // Wrong key under the right version number.
    const other = ring(`v1:${K2}`);
    expect(thrown(() => decryptHrField(payload, aad, other)).code).toBe("HR_DECRYPT_FAILED");
  });

  it("refuses a malformed payload with HR_CIPHER_MALFORMED and says nothing about its content", () => {
    const payload = encryptHrField("x", aad, ring1());
    const [v, iv, tag, ct] = payload.split(":");
    const shortTag = tag.slice(0, 8);
    for (const bad of ["", "plain text", `${v}:${iv}:${tag}`, `${v}:${iv}:${shortTag}:${ct}`, `${v}:${iv}:${tag}:${ct}:extra`, `v0:${iv}:${tag}:${ct}`, `${v}:${iv}+:${tag}:${ct}`]) {
      const error = thrown(() => decryptHrField(bad, aad, ring1()));
      expect(error.code).toBe("HR_CIPHER_MALFORMED");
      expect(error.statusCode).toBe(500);
      if (bad.length > 0) expect(error.message).not.toContain(bad);
    }
    expect(hrCipherVersion("plain text")).toBeNull();
    expect(hrCipherVersion(`${v}:${iv}:${tag}`)).toBeNull();
  });

  it("decrypts a v1 payload after v2 becomes active (Review Focus 4)", () => {
    const payload = encryptHrField("made under v1", aad, ring1());
    expect(hrCipherVersion(payload)).toBe(1);
    expect(decryptHrField(payload, aad, ring12())).toBe("made under v1");
  });

  it("answers HR_KEY_VERSION_UNKNOWN (503) naming v1 once v1 leaves the ring (Review Focus 4)", () => {
    const payload = encryptHrField("made under v1", aad, ring1());
    const error = thrown(() => decryptHrField(payload, aad, ring2only()));
    expect(error.code).toBe("HR_KEY_VERSION_UNKNOWN");
    expect(error.statusCode).toBe(503);
    expect(error.message).toMatch(/\bv1\b/);
    expect(thrown(() => reencryptHrField(payload, aad, ring2only())).code).toBe("HR_KEY_VERSION_UNKNOWN");
  });

  it("reencryptHrField moves v1 to v2 and returns a v2 payload unchanged", () => {
    const v1 = encryptHrField("move me", aad, ring1());
    const moved = reencryptHrField(v1, aad, ring12());
    expect(hrCipherVersion(moved)).toBe(2);
    expect(decryptHrField(moved, aad, ring2only())).toBe("move me");
    expect(reencryptHrField(moved, aad, ring12())).toBe(moved);
    // Pinned to v1 during a rolling deploy: a v1 payload stays put.
    expect(reencryptHrField(v1, aad, ring(`v1:${K1},v2:${K2}`, 1))).toBe(v1);
    // Re-encryption keeps the AAD binding.
    expect(thrown(() => reencryptHrField(v1, { ...aad, id: "req-2" }, ring12())).code).toBe("HR_DECRYPT_FAILED");
  });

  it("reencryptHrField refuses to move a value to an OLDER version than it is on (HR_REKEY_DOWNGRADE)", () => {
    const v2 = encryptHrField("made under v2", aad, ring12());
    const error = thrown(() => reencryptHrField(v2, aad, ring(`v1:${K1},v2:${K2}`, 1)));
    expect(error.code).toBe("HR_REKEY_DOWNGRADE");
    expect(error.statusCode).toBe(409);
    expect(error.message).toMatch(/v2/);
    expect(error.message).toMatch(/v1/);
    expect(error.message).not.toContain("made under v2");
  });

  it("hrAadString refuses an empty part and a '|'", () => {
    expect(hrAadString(aad)).toBe("org-1|HrChangeRequest|req-1|payload");
    for (const part of ["orgId", "entity", "id", "field"] as const) {
      expect(() => hrAadString({ ...aad, [part]: "" })).toThrow();
      expect(() => hrAadString({ ...aad, [part]: "a|b" })).toThrow();
      expect(() => encryptHrField("x", { ...aad, [part]: "" }, ring1())).toThrow();
    }
  });
});

describe("data-key wrap and blind index", () => {
  it("wraps and unwraps a 32-byte key, AAD-bound", () => {
    const dek = randomBytes(32);
    const fileAad = { orgId: "org-1", entity: "HrDocument", id: "doc-1", field: "dataKey" };
    const wrapped = wrapHrDataKey(dek, fileAad, ring12());
    expect(wrapped.startsWith("v2:")).toBe(true);
    expect(wrapped).not.toContain(dek.toString("hex"));
    expect(unwrapHrDataKey(wrapped, fileAad, ring12())).toEqual(dek);
    expect(thrown(() => unwrapHrDataKey(wrapped, { ...fileAad, id: "doc-2" }, ring12())).code).toBe("HR_DECRYPT_FAILED");
    expect(() => wrapHrDataKey(randomBytes(16), fileAad, ring12())).toThrow();
    // A wrapped key survives rotation byte-for-byte, through rewrapHrDataKey.
    const underV1 = wrapHrDataKey(dek, fileAad, ring1());
    const rewrapped = rewrapHrDataKey(underV1, fileAad, ring12());
    expect(hrCipherVersion(rewrapped)).toBe(2);
    expect(unwrapHrDataKey(rewrapped, fileAad, ring2only())).toEqual(dek);
    expect(rewrapHrDataKey(rewrapped, fileAad, ring12())).toBe(rewrapped);
    expect(thrown(() => rewrapHrDataKey(rewrapped, fileAad, ring(`v1:${K1},v2:${K2}`, 1))).code).toBe("HR_REKEY_DOWNGRADE");
  });

  it("wraps under its own sub-key: a wrapped key is not a field, and a field is not a wrapped key", () => {
    const fileAad = { orgId: "org-1", entity: "HrDocument", id: "doc-1", field: "dataKey" };
    const dek = randomBytes(32);
    const wrapped = wrapHrDataKey(dek, fileAad, ring1());
    expect(thrown(() => decryptHrField(wrapped, fileAad, ring1())).code).toBe("HR_DECRYPT_FAILED");
    expect(thrown(() => reencryptHrField(wrapped, fileAad, ring12())).code).toBe("HR_DECRYPT_FAILED");
    // A 32-character field value: the right length for a key, still refused.
    const field = encryptHrField("a".repeat(32), fileAad, ring1());
    expect(thrown(() => unwrapHrDataKey(field, fileAad, ring1())).code).toBe("HR_DECRYPT_FAILED");
    expect(thrown(() => rewrapHrDataKey(field, fileAad, ring12())).code).toBe("HR_DECRYPT_FAILED");
  });

  it("hrBlindIndex is stable for the same purpose, value and org, and differs by purpose and by org", () => {
    const a = hrBlindIndex("bank-account", "001234567890", "org-1", ring12());
    expect(a).toMatch(/^v2:[0-9a-f]{64}$/);
    expect(hrBlindIndex("bank-account", "001234567890", "org-1", ring12())).toBe(a);
    expect(hrBlindIndex("pan", "001234567890", "org-1", ring12())).not.toBe(a);
    expect(hrBlindIndex("bank-account", "001234567890", "org-2", ring12())).not.toBe(a);
    expect(hrBlindIndex("bank-account", "001234567891", "org-1", ring12())).not.toBe(a);
    expect(a).not.toContain(K2);
    expect(() => hrBlindIndex("", "x", "org-1", ring12())).toThrow();
    expect(() => hrBlindIndex("a:b", "x", "org-1", ring12())).toThrow();
    expect(() => hrBlindIndex("bank-account", "x", "", ring12())).toThrow();
  });

  it("hrBlindIndex derives its sub-key with the versioned info string timesphere-hr-index-v1:<purpose>:<orgId>", () => {
    const subKey = Buffer.from(hkdfSync("sha256", Buffer.from(K1, "hex"), Buffer.alloc(0), "timesphere-hr-index-v1:bank-account:org-1", 32));
    const expected = `v1:${createHmac("sha256", subKey).update("001234567890", "utf8").digest("hex")}`;
    expect(hrBlindIndex("bank-account", "001234567890", "org-1", ring1())).toBe(expected);
  });

  it("hrBlindIndexCandidates has one entry per version, the active one first, equal to hrBlindIndex", () => {
    const candidates = hrBlindIndexCandidates("bank-account", "001234567890", "org-1", ring12());
    expect(candidates).toHaveLength(2);
    expect(candidates[0]).toBe(hrBlindIndex("bank-account", "001234567890", "org-1", ring12()));
    expect(candidates[1]).toBe(hrBlindIndex("bank-account", "001234567890", "org-1", ring1()));
    const pinned = hrBlindIndexCandidates("bank-account", "001234567890", "org-1", ring(`v1:${K1},v2:${K2}`, 1));
    expect(pinned[0].startsWith("v1:")).toBe(true);
    expect(pinned[1].startsWith("v2:")).toBe(true);
  });
});

describe("no ring", () => {
  beforeEach(() => {
    mockEnv.env.HR_DATA_KEYS = undefined;
    mockEnv.env.HR_DATA_KEY_ACTIVE = undefined;
  });

  it("getHrKeyRing throws 503 HR_KEYS_MISSING, and encryptHrField without a ring does too (Review Focus 5)", () => {
    expect(hrKeyRingConfigured()).toBe(false);
    const error = thrown(() => getHrKeyRing());
    expect(error.statusCode).toBe(503);
    expect(error.code).toBe("HR_KEYS_MISSING");
    expect(error.message).toBe(HR_KEYS_MESSAGE);
    for (const fn of [
      () => encryptHrField("x", aad),
      () => decryptHrField("v1:AAAAAAAAAAAAAAAA:AAAAAAAAAAAAAAAAAAAAAA:AA", aad),
      () => hrBlindIndex("bank-account", "1", "org-1"),
      () => wrapHrDataKey(randomBytes(32), aad)
    ]) {
      const e = thrown(fn);
      expect(e.statusCode).toBe(503);
      expect(e.code).toBe("HR_KEYS_MISSING");
    }
  });

  it("reads the ring from env once it is configured", () => {
    mockEnv.env.HR_DATA_KEYS = `v1:${K1},v2:${K2}`;
    mockEnv.env.HR_DATA_KEY_ACTIVE = 1;
    expect(hrKeyRingConfigured()).toBe(true);
    expect(getHrKeyRing().active).toBe(1);
    const payload = encryptHrField("from env", aad);
    expect(hrCipherVersion(payload)).toBe(1);
    expect(decryptHrField(payload, aad, ring12())).toBe("from env");
  });
});

describe("canonicalJson", () => {
  it("sorts nested keys by UTF-16 code unit and keeps array order", () => {
    expect(canonicalJson({ b: 1, a: { d: [3, { z: 1, y: 2 }, 1], c: "x" } })).toBe('{"a":{"c":"x","d":[3,{"y":2,"z":1},1]},"b":1}');
    expect(canonicalJson({ a: 1, b: 2 })).toBe(canonicalJson({ b: 2, a: 1 }));
    expect(canonicalJson([2, 1])).not.toBe(canonicalJson([1, 2]));
    expect(canonicalJson({ b: null })).toBe('{"b":null}');
    expect(canonicalJson("s")).toBe('"s"');
    expect(canonicalJson(true)).toBe("true");
    expect(canonicalJson(null)).toBe("null");
    expect(canonicalJson(1.5)).toBe("1.5");
    // Code-unit order, not locale order: "Z" (0x5A) < "a" (0x61) < "é" (0xE9) < "😀" (0xD83D...).
    expect(canonicalJson({ "😀": 1, é: 2, a: 3, Z: 4 })).toBe('{"Z":4,"a":3,"é":2,"😀":1}');
    // Strings are escaped exactly as JSON.stringify does.
    expect(canonicalJson({ 'q"\\\n': "\u2028" })).toBe(JSON.stringify({ 'q"\\\n': "\u2028" }));
    // A null-prototype object is plain.
    const bare = Object.create(null) as Record<string, unknown>;
    bare.k = 1;
    expect(canonicalJson(bare)).toBe('{"k":1}');
  });

  it("keeps a \"__proto__\" key out: it throws rather than silently dropping it", () => {
    const parsed = JSON.parse('{"__proto__":{"admin":true},"a":1}') as unknown;
    expect(() => canonicalJson(parsed)).toThrow(/__proto__/);
    expect(() => canonicalJson({ nested: [parsed] })).toThrow(/__proto__/);
    // "constructor" and "prototype" are ordinary keys once emitted as text.
    expect(canonicalJson({ constructor: 1, prototype: 2 })).toBe('{"constructor":1,"prototype":2}');
  });

  it("throws on numbers JSON cannot carry exactly: NaN, Infinity, -Infinity and -0", () => {
    for (const bad of [NaN, Infinity, -Infinity, -0]) {
      expect(() => canonicalJson(bad), String(bad)).toThrow();
      expect(() => canonicalJson({ n: bad }), String(bad)).toThrow();
      expect(() => canonicalJson([bad]), String(bad)).toThrow();
    }
    expect(canonicalJson(0)).toBe("0");
  });

  it("throws on undefined (top level, as a value, in an array) instead of treating it as missing", () => {
    expect(() => canonicalJson(undefined)).toThrow();
    expect(() => canonicalJson({ a: undefined, b: null })).toThrow();
    expect(() => canonicalJson([1, undefined])).toThrow();
    // A hole in a sparse array is an undefined too.
    // eslint-disable-next-line no-sparse-arrays
    expect(() => canonicalJson([1, , 2])).toThrow();
  });

  it("throws on BigInt, functions and symbols, as values or as keys", () => {
    expect(() => canonicalJson(BigInt(1))).toThrow();
    expect(() => canonicalJson({ f: () => 1 })).toThrow();
    expect(() => canonicalJson({ s: Symbol("x") })).toThrow();
    expect(() => canonicalJson({ [Symbol("k")]: 1 })).toThrow();
  });

  it("throws on any object that is not plain: Map, Set, Date, class instances, Buffer, typed arrays, boxed primitives", () => {
    class Point {
      constructor(public x = 1) {}
    }
    const notPlain: unknown[] = [
      new Map([["a", 1]]),
      new Set([1]),
      new Date("2026-12-14T00:00:00.000Z"),
      new Point(),
      Buffer.from("ab"),
      new Uint8Array(2),
      Object("s") as unknown, // a boxed String
      { toJSON: () => "x" },
      /re/
    ];
    for (const value of notPlain) {
      expect(() => canonicalJson(value)).toThrow();
      expect(() => canonicalJson({ v: value })).toThrow();
    }
  });

  it("throws on a cycle instead of overflowing the stack", () => {
    const a: Record<string, unknown> = { x: 1 };
    a.self = a;
    expect(() => canonicalJson(a)).toThrow(/cycl/i);
    // A shared (non-cyclic) reference is fine.
    const shared = { k: 1 };
    expect(canonicalJson({ a: shared, b: [shared] })).toBe('{"a":{"k":1},"b":[{"k":1}]}');
  });
});
