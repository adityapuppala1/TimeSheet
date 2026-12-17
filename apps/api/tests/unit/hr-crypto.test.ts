/**
 * The HR key ring (config/hr-key-ring.ts) and the AAD-bound field cipher (utils/hr-crypto.ts),
 * spec section 6 C9 and plan 1b decisions D2-D4.
 *
 * Every key here is a throwaway generated for the test run (randomBytes), never a real credential.
 * Rings are built with parseHrKeyRing and passed explicitly; only the "no ring" cases read env,
 * which is mocked so HR_DATA_KEYS is absent.
 */
import { createCipheriv, createDecipheriv, createHmac, hkdfSync, randomBytes } from "node:crypto";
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

describe("file cipher (phase 3a)", () => {
  const { decryptHrFile, encryptHrFile, newHrDataKey, HR_FILE_MAGIC } = crypto;
  const ORG = "0c1d2e3f-4a5b-4c6d-8e7f-901a2b3c4d5e";
  const DOC = "1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d";
  const fileAad = { orgId: ORG, entity: "HrDocument", id: DOC, field: "file" };
  const MARKER = "TS-PLAINTEXT-MARKER";
  const plaintext = () => Buffer.from(`%PDF-1.4\n1 0 obj << /Title (${MARKER}) >> endobj\n%%EOF\n`, "latin1");
  const HEADER = 8 + 12 + 16;

  it("encryptHrFile/decryptHrFile round-trip; the blob starts with HR_FILE_MAGIC and does not contain the plaintext marker", () => {
    expect(HR_FILE_MAGIC).toEqual(Buffer.from([0x54, 0x53, 0x48, 0x52, 0x44, 0x4f, 0x43, 0x01]));
    expect(HR_FILE_MAGIC.subarray(0, 7).toString("latin1")).toBe("TSHRDOC");
    const dek = newHrDataKey();
    expect(dek).toHaveLength(32);
    expect(newHrDataKey().equals(dek)).toBe(false);
    const blob = encryptHrFile(plaintext(), dek, fileAad);
    expect(blob.subarray(0, 8)).toEqual(HR_FILE_MAGIC);
    expect(blob.length).toBe(HEADER + plaintext().length);
    expect(blob.includes(Buffer.from(MARKER))).toBe(false);
    expect(decryptHrFile(blob, dek, fileAad)).toEqual(plaintext());
    // A fresh IV every time: the same file under the same key never repeats a blob.
    expect(encryptHrFile(plaintext(), dek, fileAad).equals(blob)).toBe(false);
    // An empty file still round-trips (the header alone).
    expect(decryptHrFile(encryptHrFile(Buffer.alloc(0), dek, fileAad), dek, fileAad)).toHaveLength(0);
    // Mutating the exported magic cannot change what the cipher writes or accepts.
    const saved = Buffer.from(HR_FILE_MAGIC);
    HR_FILE_MAGIC.fill(0);
    try {
      expect(encryptHrFile(plaintext(), dek, fileAad).subarray(0, 8)).toEqual(saved);
      expect(decryptHrFile(blob, dek, fileAad)).toEqual(plaintext());
    } finally {
      saved.copy(HR_FILE_MAGIC);
    }
  });

  it("decryptHrFile fails HR_DECRYPT_FAILED under another orgId, another document id, another field, another DEK, or one flipped byte", () => {
    const dek = newHrDataKey();
    const blob = encryptHrFile(plaintext(), dek, fileAad);
    const others = [
      { ...fileAad, orgId: "9c1d2e3f-4a5b-4c6d-8e7f-901a2b3c4d5e" },
      { ...fileAad, id: "2a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d" },
      { ...fileAad, field: "dataKey" },
      { ...fileAad, entity: "HrChangeRequest" }
    ];
    for (const other of others) {
      const error = thrown(() => decryptHrFile(blob, dek, other));
      expect(error.code).toBe("HR_DECRYPT_FAILED");
      expect(error.statusCode).toBe(500);
    }
    expect(thrown(() => decryptHrFile(blob, newHrDataKey(), fileAad)).code).toBe("HR_DECRYPT_FAILED");
    // One flipped byte in the IV, the tag, the first and the last ciphertext byte.
    for (const offset of [8, 8 + 11, 20, 20 + 15, HEADER, blob.length - 1]) {
      const tampered = Buffer.from(blob);
      tampered[offset] ^= 0x01;
      const error = thrown(() => decryptHrFile(tampered, dek, fileAad));
      expect(error.code).toBe("HR_DECRYPT_FAILED");
      expect(error.message).not.toContain(MARKER);
    }
    // A truncated ciphertext (the tail cut off) and an appended byte fail the tag too.
    expect(thrown(() => decryptHrFile(blob.subarray(0, blob.length - 1), dek, fileAad)).code).toBe("HR_DECRYPT_FAILED");
    expect(thrown(() => decryptHrFile(Buffer.concat([blob, Buffer.from([0])]), dek, fileAad)).code).toBe("HR_DECRYPT_FAILED");
  });

  it("decryptHrFile fails HR_CIPHER_MALFORMED on a wrong magic or a blob shorter than the header", () => {
    const dek = newHrDataKey();
    const blob = encryptHrFile(plaintext(), dek, fileAad);
    for (const offset of [0, 6, 7]) {
      const tampered = Buffer.from(blob);
      tampered[offset] ^= 0x01;
      const error = thrown(() => decryptHrFile(tampered, dek, fileAad));
      expect(error.code).toBe("HR_CIPHER_MALFORMED");
      expect(error.statusCode).toBe(500);
    }
    for (const short of [Buffer.alloc(0), blob.subarray(0, 8), blob.subarray(0, HEADER - 1)]) {
      expect(thrown(() => decryptHrFile(short, dek, fileAad)).code).toBe("HR_CIPHER_MALFORMED");
    }
    // A plaintext file (never encrypted) is malformed, not "decrypted".
    expect(thrown(() => decryptHrFile(plaintext(), dek, fileAad)).code).toBe("HR_CIPHER_MALFORMED");
  });

  it("binds the 8-byte header (magic + version) into the GCM AAD: the header cannot be swapped under an intact tag", () => {
    const { HR_FILE_OVERHEAD_BYTES } = crypto;
    expect(HR_FILE_OVERHEAD_BYTES).toBe(HEADER);
    const dek = newHrDataKey();
    const blob = encryptHrFile(plaintext(), dek, fileAad);
    const aadBytes = Buffer.from(hrAadString(fileAad), "utf8");
    const openWith = (extraAad: Buffer) => {
      const decipher = createDecipheriv("aes-256-gcm", dek, blob.subarray(8, 20), { authTagLength: 16 });
      decipher.setAAD(extraAad);
      decipher.setAuthTag(blob.subarray(20, HEADER));
      const body = decipher.update(blob.subarray(HEADER));
      decipher.final();
      return body;
    };
    // encryptHrFile binds the header: the AAD string alone does not verify; the AAD string + header does.
    expect(() => openWith(aadBytes)).toThrow();
    expect(openWith(Buffer.concat([aadBytes, blob.subarray(0, 8)]))).toEqual(plaintext());

    // decryptHrFile binds it too: a blob sealed under another header (no header, or a hypothetical
    // version 0x02) but carrying today's header fails authentication rather than decrypting.
    const sealedUnder = (headerInAad: Buffer) => {
      const iv = randomBytes(12);
      const cipher = createCipheriv("aes-256-gcm", dek, iv, { authTagLength: 16 });
      cipher.setAAD(Buffer.concat([aadBytes, headerInAad]));
      const ciphertext = Buffer.concat([cipher.update(plaintext()), cipher.final()]);
      return Buffer.concat([HR_FILE_MAGIC, iv, cipher.getAuthTag(), ciphertext]);
    };
    const v2Header = Buffer.from(HR_FILE_MAGIC);
    v2Header[7] = 0x02;
    for (const headerInAad of [Buffer.alloc(0), v2Header]) {
      const error = thrown(() => decryptHrFile(sealedUnder(headerInAad), dek, fileAad));
      expect(error.code).toBe("HR_DECRYPT_FAILED");
    }
    // The same construction under today's header is accepted, so the refusals above are the header.
    expect(decryptHrFile(sealedUnder(HR_FILE_MAGIC), dek, fileAad)).toEqual(plaintext());
  });

  it("refuses a data key that is not 32 bytes, and an AAD part that is empty or carries '|'", () => {
    for (const bad of [Buffer.alloc(0), randomBytes(16), randomBytes(33)]) {
      expect(() => encryptHrFile(plaintext(), bad, fileAad)).toThrow(/32 bytes/);
      expect(() => decryptHrFile(encryptHrFile(plaintext(), newHrDataKey(), fileAad), bad, fileAad)).toThrow(/32 bytes/);
    }
    expect(() => encryptHrFile(plaintext(), newHrDataKey(), { ...fileAad, id: "" })).toThrow();
    expect(() => encryptHrFile(plaintext(), newHrDataKey(), { ...fileAad, id: "a|b" })).toThrow();
  });

  it("a wrapped DEK under field 'dataKey' does not unwrap under field 'file' or as a field value", () => {
    const dek = newHrDataKey();
    const keyAad = { ...fileAad, field: "dataKey" };
    const wrapped = wrapHrDataKey(dek, keyAad, ring1());
    expect(unwrapHrDataKey(wrapped, keyAad, ring1())).toEqual(dek);
    expect(thrown(() => unwrapHrDataKey(wrapped, fileAad, ring1())).code).toBe("HR_DECRYPT_FAILED");
    expect(thrown(() => decryptHrField(wrapped, keyAad, ring1())).code).toBe("HR_DECRYPT_FAILED");
    // The raw DEK never shows in the wrapped form.
    expect(wrapped).not.toContain(dek.toString("hex"));
    expect(wrapped).not.toContain(dek.toString("base64url"));
    // A file encrypted under the DEK opens with the DEK the wrap gives back, after a rotation too.
    const blob = encryptHrFile(plaintext(), dek, fileAad);
    const rewrapped = rewrapHrDataKey(wrapped, keyAad, ring12());
    const back = unwrapHrDataKey(rewrapped, keyAad, ring2only());
    expect(decryptHrFile(blob, back, fileAad)).toEqual(plaintext());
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
