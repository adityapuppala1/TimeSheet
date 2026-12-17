/**
 * HRMS 3a: the encrypted HR document store (plan 3a D2, D15; spec C8). Files go to a temp directory
 * (setHrDocumentsDirForTests) under os.tmpdir(), removed in afterAll. The key ring is a throwaway built
 * here from randomBytes, served through a vi.mock of getHrKeyRing, so "no ring" and "rotated ring"
 * are one assignment each. fs failures are forced with vi.spyOn on the shared node:fs/promises
 * object (the config's restoreMocks undoes each spy before the next test).
 */
import { createHash, randomBytes, randomUUID } from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { HR_DOCUMENT_MAX_BYTES } from "@timesheet/shared";

import type { HrKeyRing } from "../../src/config/hr-key-ring.js";

const ringState = vi.hoisted(() => ({ current: null as unknown }));
vi.mock("../../src/utils/hr-crypto.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/utils/hr-crypto.js")>();
  const { AppError } = await import("../../src/middleware/error.js");
  return {
    ...actual,
    getHrKeyRing: () => {
      if (!ringState.current) throw new AppError(503, actual.HR_KEYS_MESSAGE, { code: "HR_KEYS_MISSING" });
      return ringState.current;
    }
  };
});

const { parseHrKeyRing } = await import("../../src/config/hr-key-ring.js");
const { decryptHrFile, rewrapHrDataKey, unwrapHrDataKey, wrapHrDataKey, HR_FILE_MAGIC, HR_FILE_OVERHEAD_BYTES } = await import("../../src/utils/hr-crypto.js");
const store = await import("../../src/services/hr-documents/document-store.js");
const {
  HR_DOCUMENT_ENTITY,
  hrDocumentAad,
  hrDocumentPath,
  hrDocumentStorageKey,
  readHrDocumentFile,
  removeHrDocumentFile,
  setHrDocumentsDirForTests,
  writeHrDocumentFile
} = store;
const { runInTenant } = await import("../helpers/tenant-context.js");

const MARKER = "TS-PLAINTEXT-MARKER";
const ORG_A = "0c1d2e3f-4a5b-4c6d-8e7f-901a2b3c4d5e";
const ORG_B = "9f8e7d6c-5b4a-4938-8271-605f4e3d2c1b";
const K1 = randomBytes(32).toString("hex");
const K2 = randomBytes(32).toString("hex");

function ring(raw: string): HrKeyRing {
  const parsed = parseHrKeyRing(raw, undefined);
  if (!parsed) throw new Error("test ring did not parse");
  return parsed;
}
const ring1 = () => ring(`v1:${K1}`);
const ring12 = () => ring(`v1:${K1},v2:${K2}`);
const ring2only = () => ring(`v2:${K2}`);

const client = {} as PrismaClient;
const inOrg = <T>(orgId: string, fn: () => Promise<T>) => runInTenant(client, fn, orgId, "test-org");

interface Thrown {
  message: string;
  statusCode?: number;
  code?: string;
}

async function rejected(promise: Promise<unknown>): Promise<Thrown> {
  try {
    await promise;
  } catch (error) {
    return error as Thrown;
  }
  throw new Error("expected a rejection");
}

function thrown(fn: () => unknown): Thrown {
  try {
    fn();
  } catch (error) {
    return error as Thrown;
  }
  throw new Error("expected a throw");
}

const plaintext = () => Buffer.from(`%PDF-1.4\n1 0 obj << /Title (${MARKER}) >> endobj\n%%EOF\n`, "latin1");

let root: string;
beforeAll(async () => {
  root = await fsp.mkdtemp(path.join(os.tmpdir(), "ts-hr-store-"));
});
afterAll(async () => {
  setHrDocumentsDirForTests(null);
  await fsp.rm(root, { recursive: true, force: true });
});

let dir: string;
beforeEach(async () => {
  ringState.current = ring1();
  dir = await fsp.mkdtemp(path.join(root, "case-"));
  setHrDocumentsDirForTests(dir);
});

/** An fs error the way Node words one: its message carries the absolute path. */
const fsError = (code: string, syscall: string, file: string) =>
  Object.assign(new Error(`${code}: permission denied, ${syscall} '${file}'`), { code, syscall, path: file });

const listTmp = async (orgId: string) => {
  const orgDir = path.join(dir, orgId);
  if (!fs.existsSync(orgDir)) return [];
  return (await fsp.readdir(orgDir)).filter((name) => name.includes(".tmp"));
};

describe("hrDocumentAad / hrDocumentStorageKey", () => {
  it("binds org, entity HrDocument, the document id and the field", () => {
    expect(HR_DOCUMENT_ENTITY).toBe("HrDocument");
    const id = randomUUID();
    expect(hrDocumentAad(ORG_A, id, "file")).toEqual({ orgId: ORG_A, entity: "HrDocument", id, field: "file" });
    expect(hrDocumentAad(ORG_A, id, "dataKey")).toEqual({ orgId: ORG_A, entity: "HrDocument", id, field: "dataKey" });
  });

  it("hrDocumentStorageKey refuses a non-UUID org or id, including '../x', 'C:\\x' and an empty string", () => {
    const id = randomUUID();
    expect(hrDocumentStorageKey(ORG_A, id)).toBe(`${ORG_A}/${id}.bin`);
    for (const bad of ["", "../x", "C:\\x", "x/../../etc", `${ORG_A}/..`, `${ORG_A}\0`, "org-1", ` ${ORG_A}`, `${ORG_A}.bin`]) {
      expect(() => hrDocumentStorageKey(bad, id)).toThrow();
      expect(() => hrDocumentStorageKey(ORG_A, bad)).toThrow();
    }
  });
});

describe("hrDocumentPath", () => {
  it("resolves a stored key for the current org inside the store", async () => {
    const id = randomUUID();
    const resolved = await inOrg(ORG_A, async () => hrDocumentPath(hrDocumentStorageKey(ORG_A, id), id));
    expect(resolved).toBe(path.join(dir, ORG_A, `${id}.bin`));
  });

  it("hrDocumentPath refuses a stored key for another org, a key with '..', and a key that does not match the id (HR_DOCUMENT_STORAGE_MISMATCH)", async () => {
    const id = randomUUID();
    const other = randomUUID();
    const bad = [
      hrDocumentStorageKey(ORG_B, id), // another org's key
      `${ORG_A}/../${ORG_B}/${id}.bin`,
      `../${ORG_A}/${id}.bin`,
      `${ORG_A}/${other}.bin`, // another document's key
      `${ORG_A}\\${id}.bin`,
      `/${ORG_A}/${id}.bin`,
      path.join(dir, ORG_A, `${id}.bin`), // an absolute path, even the right one
      `${ORG_A}/${id}.bin.tmp-1`,
      ""
    ];
    await inOrg(ORG_A, async () => {
      for (const key of bad) {
        const error = thrown(() => hrDocumentPath(key, id));
        expect(error.statusCode).toBe(500);
        expect(error.code).toBe("HR_DOCUMENT_STORAGE_MISMATCH");
        expect(error.message).toBe("This document's storage record is invalid.");
      }
      // A non-UUID document id never resolves, whatever the key.
      expect(thrown(() => hrDocumentPath(`${ORG_A}/x.bin`, "x")).code).toBe("HR_DOCUMENT_STORAGE_MISMATCH");
      expect(thrown(() => hrDocumentPath(`${ORG_A}/../x.bin`, "../x")).code).toBe("HR_DOCUMENT_STORAGE_MISMATCH");
    });
  });

  it("needs a tenant context: the org never comes from the caller", () => {
    const id = randomUUID();
    expect(() => hrDocumentPath(hrDocumentStorageKey(ORG_A, id), id)).toThrow(/tenant context/i);
  });
});

describe("writeHrDocumentFile / readHrDocumentFile", () => {
  it("writes <dir>/<orgId>/<id>.bin whose bytes are ciphertext (no marker), and readHrDocumentFile returns the original bytes", async () => {
    const id = randomUUID();
    const sealed = await inOrg(ORG_A, () => writeHrDocumentFile(id, plaintext()));
    expect(sealed.storageKey).toBe(`${ORG_A}/${id}.bin`);
    expect(sealed.sizeBytes).toBe(plaintext().length);
    expect(sealed.sha256).toBe(createHash("sha256").update(plaintext()).digest("hex"));
    expect(sealed.dataKeyEnc.startsWith("v1:")).toBe(true);

    const onDisk = await fsp.readFile(path.join(dir, ORG_A, `${id}.bin`));
    expect(onDisk.subarray(0, 8)).toEqual(HR_FILE_MAGIC);
    expect(onDisk.includes(Buffer.from(MARKER))).toBe(false);
    expect(onDisk.includes(Buffer.from("%PDF"))).toBe(false);
    // The wrapped key opens with the ring under AAD orgId|HrDocument|<id>|dataKey, and the file under ...|file.
    const dek = unwrapHrDataKey(sealed.dataKeyEnc, { orgId: ORG_A, entity: "HrDocument", id, field: "dataKey" }, ring1());
    expect(decryptHrFile(onDisk, dek, { orgId: ORG_A, entity: "HrDocument", id, field: "file" })).toEqual(plaintext());

    const back = await inOrg(ORG_A, () => readHrDocumentFile({ id, ...sealed }));
    expect(back).toEqual(plaintext());
  });

  it("the file is mode 0600 and the org directory 0700 (skipped on win32)", async (ctx) => {
    if (process.platform === "win32") ctx.skip();
    const id = randomUUID();
    await inOrg(ORG_A, () => writeHrDocumentFile(id, plaintext()));
    expect(fs.statSync(path.join(dir, ORG_A, `${id}.bin`)).mode & 0o777).toBe(0o600);
    expect(fs.statSync(path.join(dir, ORG_A)).mode & 0o777).toBe(0o700);
    // A looser org directory (an operator's mkdir) is tightened on the next write.
    fs.chmodSync(path.join(dir, ORG_A), 0o750);
    await inOrg(ORG_A, () => writeHrDocumentFile(randomUUID(), plaintext()));
    expect(fs.statSync(path.join(dir, ORG_A)).mode & 0o777).toBe(0o700);
  });

  it("refuses an org directory that is a symlink (the store never follows one out of the tree)", async (ctx) => {
    const outside = await fsp.mkdtemp(path.join(root, "outside-"));
    try {
      await fsp.symlink(outside, path.join(dir, ORG_A), "junction");
    } catch {
      ctx.skip(); // no symlink privilege on this machine
    }
    const id = randomUUID();
    const error = await rejected(inOrg(ORG_A, () => writeHrDocumentFile(id, plaintext())));
    expect(error.code).toBe("HR_DOCUMENT_STORAGE_MISMATCH");
    expect(await fsp.readdir(outside)).toEqual([]);
  });

  it("a file copied to another document id or read under another org fails HR_DECRYPT_FAILED", async () => {
    const id = randomUUID();
    const sealed = await inOrg(ORG_A, () => writeHrDocumentFile(id, plaintext()));

    // Under another org: the same row read by org B (its own key and path) does not open.
    const otherId = randomUUID();
    await fsp.mkdir(path.join(dir, ORG_B), { recursive: true });
    await fsp.copyFile(path.join(dir, ORG_A, `${id}.bin`), path.join(dir, ORG_B, `${id}.bin`));
    const crossOrg = await rejected(inOrg(ORG_B, () => readHrDocumentFile({ id, storageKey: `${ORG_B}/${id}.bin`, dataKeyEnc: sealed.dataKeyEnc, sha256: sealed.sha256 })));
    expect(crossOrg.code).toBe("HR_DECRYPT_FAILED");

    // Copied to another id with the wrapped key moved along: the wrap is bound to the id.
    await fsp.copyFile(path.join(dir, ORG_A, `${id}.bin`), path.join(dir, ORG_A, `${otherId}.bin`));
    const copiedRow = { id: otherId, storageKey: `${ORG_A}/${otherId}.bin`, dataKeyEnc: sealed.dataKeyEnc, sha256: sealed.sha256 };
    expect((await rejected(inOrg(ORG_A, () => readHrDocumentFile(copiedRow)))).code).toBe("HR_DECRYPT_FAILED");

    // Even with the DEK re-wrapped for the other id (an attacker holding the ring), the FILE is bound to its id.
    const dek = unwrapHrDataKey(sealed.dataKeyEnc, hrDocumentAad(ORG_A, id, "dataKey"), ring1());
    const rewrappedForOther = wrapHrDataKey(dek, hrDocumentAad(ORG_A, otherId, "dataKey"), ring1());
    dek.fill(0);
    const forged = { ...copiedRow, dataKeyEnc: rewrappedForOther };
    expect((await rejected(inOrg(ORG_A, () => readHrDocumentFile(forged)))).code).toBe("HR_DECRYPT_FAILED");
  });

  it("refuses a tampered file: header -> HR_CIPHER_MALFORMED, IV/tag/ciphertext -> HR_DECRYPT_FAILED", async () => {
    const id = randomUUID();
    const sealed = await inOrg(ORG_A, () => writeHrDocumentFile(id, plaintext()));
    const file = path.join(dir, ORG_A, `${id}.bin`);
    const original = await fsp.readFile(file);
    const cases: Array<[number, string]> = [
      [0, "HR_CIPHER_MALFORMED"],
      [7, "HR_CIPHER_MALFORMED"],
      [8, "HR_DECRYPT_FAILED"],
      [25, "HR_DECRYPT_FAILED"],
      [36, "HR_DECRYPT_FAILED"],
      [original.length - 1, "HR_DECRYPT_FAILED"]
    ];
    for (const [offset, code] of cases) {
      const tampered = Buffer.from(original);
      tampered[offset] ^= 0x80;
      await fsp.writeFile(file, tampered);
      const error = await rejected(inOrg(ORG_A, () => readHrDocumentFile({ id, ...sealed })));
      expect(error.code).toBe(code);
      expect(error.message).not.toContain(MARKER);
    }
    await fsp.writeFile(file, original.subarray(0, 20));
    expect((await rejected(inOrg(ORG_A, () => readHrDocumentFile({ id, ...sealed })))).code).toBe("HR_CIPHER_MALFORMED");
  });

  it("a changed sha256 on the row is HR_DOCUMENT_CORRUPT; a missing file is HR_DOCUMENT_FILE_MISSING", async () => {
    const id = randomUUID();
    const sealed = await inOrg(ORG_A, () => writeHrDocumentFile(id, plaintext()));
    for (const sha256 of [createHash("sha256").update("other").digest("hex"), "", "not-hex", sealed.sha256.toUpperCase().replace(/^./, "0")]) {
      const error = await rejected(inOrg(ORG_A, () => readHrDocumentFile({ id, ...sealed, sha256 })));
      expect(error.statusCode).toBe(500);
      expect(error.code).toBe("HR_DOCUMENT_CORRUPT");
      expect(error.message).not.toContain(MARKER);
    }
    await fsp.unlink(path.join(dir, ORG_A, `${id}.bin`));
    const missing = await rejected(inOrg(ORG_A, () => readHrDocumentFile({ id, ...sealed })));
    expect(missing.statusCode).toBe(500);
    expect(missing.code).toBe("HR_DOCUMENT_FILE_MISSING");
    expect(missing.message).toBe("This document's file is missing from storage. Ask whoever runs the server to restore the HR storage backup.");
  });

  it("rotation re-wraps the data key and leaves the file on disk untouched and readable", async () => {
    const id = randomUUID();
    const sealed = await inOrg(ORG_A, () => writeHrDocumentFile(id, plaintext()));
    const file = path.join(dir, ORG_A, `${id}.bin`);
    const before = await fsp.readFile(file);
    // What `npm run hr:rekey` does for HrDocument.dataKeyEnc (hr-rekey.service.ts, kind "dataKey").
    const rewrapped = rewrapHrDataKey(sealed.dataKeyEnc, hrDocumentAad(ORG_A, id, "dataKey"), ring12());
    expect(rewrapped.startsWith("v2:")).toBe(true);
    ringState.current = ring2only(); // v1 retired after the rotation
    const back = await inOrg(ORG_A, () => readHrDocumentFile({ id, ...sealed, dataKeyEnc: rewrapped }));
    expect(back).toEqual(plaintext());
    expect((await fsp.readFile(file)).equals(before)).toBe(true);
    // The old wrap no longer opens once v1 left the ring.
    const stale = await rejected(inOrg(ORG_A, () => readHrDocumentFile({ id, ...sealed })));
    expect(stale.code).toBe("HR_KEY_VERSION_UNKNOWN");
  });

  it("writeHrDocumentFile never overwrites an existing <id>.bin and leaves no .tmp file behind on success or failure", async () => {
    const id = randomUUID();
    await inOrg(ORG_A, () => writeHrDocumentFile(id, plaintext()));
    expect(await listTmp(ORG_A)).toEqual([]);
    const file = path.join(dir, ORG_A, `${id}.bin`);
    const first = await fsp.readFile(file);
    const error = await rejected(inOrg(ORG_A, () => writeHrDocumentFile(id, Buffer.from("replacement"))));
    expect(error.statusCode).toBe(500);
    expect(error.code).toBe("HR_DOCUMENT_WRITE_FAILED");
    expect(error.message).toBe("This document's file could not be stored.");
    expect((await fsp.readFile(file)).equals(first)).toBe(true);
    expect(await listTmp(ORG_A)).toEqual([]);
    // A non-UUID id is refused before anything is written.
    await expect(inOrg(ORG_A, () => writeHrDocumentFile("../../escape", plaintext()))).rejects.toThrow();
    expect(fs.existsSync(path.join(dir, "escape.bin"))).toBe(false);
    expect(fs.existsSync(path.join(root, "escape.bin"))).toBe(false);
  });

  it("falls back to check + rename when the filesystem has no hard links (link EPERM): placed, readable, never overwritten, no .tmp left", async () => {
    const link = vi.spyOn(fsp, "link").mockRejectedValue(fsError("EPERM", "link", path.join(dir, ORG_A, "x.bin")));
    const id = randomUUID();
    const sealed = await inOrg(ORG_A, () => writeHrDocumentFile(id, plaintext()));
    expect(link).toHaveBeenCalledTimes(1);
    expect(await listTmp(ORG_A)).toEqual([]);
    expect(await inOrg(ORG_A, () => readHrDocumentFile({ id, ...sealed }))).toEqual(plaintext());

    const file = path.join(dir, ORG_A, `${id}.bin`);
    const first = await fsp.readFile(file);
    const error = await rejected(inOrg(ORG_A, () => writeHrDocumentFile(id, Buffer.from("replacement"))));
    expect(link).toHaveBeenCalledTimes(2);
    expect(error.statusCode).toBe(500);
    expect(error.code).toBe("HR_DOCUMENT_WRITE_FAILED");
    expect((await fsp.readFile(file)).equals(first)).toBe(true);
    expect(await listTmp(ORG_A)).toEqual([]);
  });

  it("a forced fs error never reaches the caller or the log with its path (HR_DOCUMENT_WRITE_FAILED / HR_DOCUMENT_REMOVE_FAILED)", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const orgDir = path.join(dir, ORG_A);
    const expectNoLeak = (error: Thrown) => {
      expect(error.message).not.toContain(dir);
      expect(error.message).not.toContain("EACCES");
      expect(error.message).not.toContain(".tmp-");
      const log = logged.mock.calls.flat().map(String).join("\n");
      expect(log).not.toContain(dir);
      expect(log).not.toContain(".tmp-");
    };

    // mkdir of the org directory, then the temp file's open: each is the fixed 500, never Node's text.
    for (const method of ["mkdir", "open"] as const) {
      const spy = vi.spyOn(fsp, method).mockRejectedValue(fsError("EACCES", method, path.join(orgDir, `${randomUUID()}.bin.tmp-0011223344556677`)));
      const id = randomUUID();
      const error = await rejected(inOrg(ORG_A, () => writeHrDocumentFile(id, plaintext())));
      spy.mockRestore();
      expect(error.statusCode).toBe(500);
      expect(error.code).toBe("HR_DOCUMENT_WRITE_FAILED");
      expect(error.message).toBe("This document's file could not be stored.");
      expectNoLeak(error);
      expect(logged.mock.calls.flat().map(String).join("\n")).toContain(id);
      expect(fs.existsSync(path.join(orgDir, `${id}.bin`))).toBe(false);
    }

    // unlink on remove: anything but ENOENT is the fixed 500, and the file stays.
    const id = randomUUID();
    const sealed = await inOrg(ORG_A, () => writeHrDocumentFile(id, plaintext()));
    vi.spyOn(fsp, "unlink").mockRejectedValue(fsError("EACCES", "unlink", path.join(orgDir, `${id}.bin`)));
    const removeError = await rejected(inOrg(ORG_A, () => removeHrDocumentFile(sealed.storageKey, id)));
    expect(removeError.statusCode).toBe(500);
    expect(removeError.code).toBe("HR_DOCUMENT_REMOVE_FAILED");
    expect(removeError.message).toBe("This document's file could not be removed.");
    expectNoLeak(removeError);
    expect(fs.existsSync(path.join(orgDir, `${id}.bin`))).toBe(true);
  });

  it("a stored file bigger than any write can make is refused (HR_DOCUMENT_CORRUPT) before it is read into memory", async () => {
    const id = randomUUID();
    const sealed = await inOrg(ORG_A, () => writeHrDocumentFile(id, plaintext()));
    const file = path.join(dir, ORG_A, `${id}.bin`);
    const ceiling = HR_DOCUMENT_MAX_BYTES + HR_FILE_OVERHEAD_BYTES;
    // At the ceiling the file is read (and then fails its tag: it was zero-padded).
    await fsp.truncate(file, ceiling);
    expect((await rejected(inOrg(ORG_A, () => readHrDocumentFile({ id, ...sealed })))).code).toBe("HR_DECRYPT_FAILED");
    // One byte over it is refused by size.
    await fsp.truncate(file, ceiling + 1);
    const error = await rejected(inOrg(ORG_A, () => readHrDocumentFile({ id, ...sealed })));
    expect(error.statusCode).toBe(500);
    expect(error.code).toBe("HR_DOCUMENT_CORRUPT");
    expect(error.message).toBe("This document's file failed its integrity check.");
  });

  it("fsyncs the org directory after placing a file (POSIX only), and a failing directory fsync never fails the write", async () => {
    const orgDir = path.join(dir, ORG_A);
    const realOpen = fsp.open.bind(fsp);
    const open = vi.spyOn(fsp, "open").mockImplementation(async (...args: Parameters<typeof fsp.open>) => {
      if (path.resolve(String(args[0])) === orgDir) throw fsError("EISDIR", "open", orgDir);
      return realOpen(...args);
    });
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const id = randomUUID();
    const sealed = await inOrg(ORG_A, () => writeHrDocumentFile(id, plaintext()));
    expect(await inOrg(ORG_A, () => readHrDocumentFile({ id, ...sealed }))).toEqual(plaintext());
    const dirOpens = open.mock.calls.filter(([file]) => path.resolve(String(file)) === orgDir);
    if (process.platform === "win32") {
      expect(dirOpens).toHaveLength(0);
    } else {
      expect(dirOpens).toHaveLength(1);
      const log = logged.mock.calls.flat().map(String).join("\n");
      expect(log).toContain("EISDIR");
      expect(log).not.toContain(dir);
    }
  });

  it("without HR_DATA_KEYS nothing is written and the error is 503 HR_KEYS_MISSING", async () => {
    ringState.current = null;
    const id = randomUUID();
    const error = await rejected(inOrg(ORG_A, () => writeHrDocumentFile(id, plaintext())));
    expect(error.statusCode).toBe(503);
    expect(error.code).toBe("HR_KEYS_MISSING");
    expect(fs.existsSync(path.join(dir, ORG_A))).toBe(false);
    expect(await fsp.readdir(dir)).toEqual([]);
  });

  it("removeHrDocumentFile is idempotent (ENOENT is success)", async () => {
    const id = randomUUID();
    const sealed = await inOrg(ORG_A, () => writeHrDocumentFile(id, plaintext()));
    await inOrg(ORG_A, () => removeHrDocumentFile(sealed.storageKey, id));
    expect(fs.existsSync(path.join(dir, ORG_A, `${id}.bin`))).toBe(false);
    await expect(inOrg(ORG_A, () => removeHrDocumentFile(sealed.storageKey, id))).resolves.toBeUndefined();
    // The same path checks as a read: another org's key is refused, never unlinked.
    const keep = randomUUID();
    await inOrg(ORG_B, () => writeHrDocumentFile(keep, plaintext()));
    const error = await rejected(inOrg(ORG_A, () => removeHrDocumentFile(hrDocumentStorageKey(ORG_B, keep), keep)));
    expect(error.code).toBe("HR_DOCUMENT_STORAGE_MISMATCH");
    expect(fs.existsSync(path.join(dir, ORG_B, `${keep}.bin`))).toBe(true);
  });
});

describe("setHrDocumentsDirForTests", () => {
  it("is refused outside NODE_ENV=test", async () => {
    const saved = process.env.NODE_ENV;
    vi.resetModules();
    try {
      vi.doMock("../../src/config/env.js", async (importOriginal) => {
        const actual = await importOriginal<typeof import("../../src/config/env.js")>();
        return { ...actual, env: { ...actual.env, NODE_ENV: "production" } };
      });
      const fresh = await import("../../src/services/hr-documents/document-store.js");
      expect(() => fresh.setHrDocumentsDirForTests(dir)).toThrow();
    } finally {
      vi.doUnmock("../../src/config/env.js");
      process.env.NODE_ENV = saved;
    }
  });
});
