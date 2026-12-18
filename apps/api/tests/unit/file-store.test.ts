/**
 * Storage phase C (docs/superpowers/specs/2026-12-18-storage-phase-c-design.md): the key builder is
 * the containment control for one shared bucket, and the WorkspaceFiles layer is what turns a store
 * error into one fixed 503 that never echoes a bucket, key or credential.
 */
import { Readable } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";
import { fileStorageConfigOf, fileStorageConfigProblem, type FileStorageEnv } from "../../src/config/file-storage-config.js";
import {
  activeStorageDriver,
  ConditionalWriteUnsupportedError,
  describeFileStorage,
  FILE_STORAGE_UNAVAILABLE,
  ObjectExistsError,
  ObjectTooLargeError,
  remoteFileStore,
  setRemoteFileStoreForTests,
  testFileStorage,
  WorkspaceFiles
} from "../../src/services/file-store/file-store.js";
import { objectKeyFor, parseObjectKey, probeObjectKey, tryObjectKeyFor } from "../../src/services/file-store/object-key.js";
import { fakeObjectStore, sdkError } from "../helpers/fake-object-store.js";

const ORG_A = "11111111-1111-4111-8111-111111111111";
const ORG_B = "22222222-2222-4222-8222-222222222222";
const DOC_ID = "33333333-3333-4333-8333-333333333333";

afterEach(() => setRemoteFileStoreForTests(undefined));

describe("objectKeyFor: a workspace can only name its own prefix", () => {
  it("builds <orgId>/<area>/<relative> for every area", () => {
    expect(objectKeyFor(ORG_A, "documents", "a__ticket-1__x.pdf")).toBe(`${ORG_A}/documents/a__ticket-1__x.pdf`);
    expect(objectKeyFor(ORG_A, "avatars", "user-1/avatar-user-1-1.png")).toBe(`${ORG_A}/avatars/user-1/avatar-user-1-1.png`);
    expect(objectKeyFor(ORG_A, "branding", "logo-1-abcd.png")).toBe(`${ORG_A}/branding/logo-1-abcd.png`);
    expect(objectKeyFor(ORG_A, "hr", `${DOC_ID}.bin`)).toBe(`${ORG_A}/hr/${DOC_ID}.bin`);
    // Legacy flat names were the uploader's own filename: spaces and brackets are fine, separators are not.
    expect(objectKeyFor(ORG_A, "documents", "1690000000-My Report (final).pdf")).toBe(`${ORG_A}/documents/1690000000-My Report (final).pdf`);
  });

  it.each([
    ["..", "a dot-dot climb"],
    ["../x", "a climb with a name"],
    [`../${ORG_B}/documents/x`, "a climb into another org"],
    ["a/b", "an extra level"],
    ["a\\b", "a backslash"],
    [".", "a dot"],
    ["", "an empty name"],
    ["x\u0000y", "NUL"],
    ["x\ny", "a control character"],
    ["a".repeat(256), "an over-long segment"]
  ])("refuses %j in documents (%s)", (relative) => {
    expect(() => objectKeyFor(ORG_A, "documents", relative)).toThrow(/not allowed/);
  });

  it("refuses a non-UUID org (another prefix, the probe prefix, a climb) and an unknown area", () => {
    for (const org of ["_probe", "..", "", `${ORG_A}/x`, "avatars"]) expect(tryObjectKeyFor(org, "documents", "x.pdf")).toBeNull();
    expect(tryObjectKeyFor(ORG_A, "face" as never, "x.jpg")).toBeNull();
    expect(tryObjectKeyFor(ORG_A, "incoming" as never, "x")).toBeNull();
  });

  it("hr takes only <uuid>.bin, avatars at most two segments, the others one", () => {
    expect(tryObjectKeyFor(ORG_A, "hr", "notes.bin")).toBeNull();
    expect(tryObjectKeyFor(ORG_A, "hr", `${DOC_ID}.bin.tmp-ab`)).toBeNull();
    expect(tryObjectKeyFor(ORG_A, "avatars", "a/b/c.png")).toBeNull();
    expect(tryObjectKeyFor(ORG_A, "branding", "a/b.png")).toBeNull();
  });

  it("parseObjectKey is the inverse for this org and refuses anything else", () => {
    expect(parseObjectKey(ORG_A, `${ORG_A}/avatars/u/a.png`)).toEqual({ area: "avatars", relative: "u/a.png" });
    expect(parseObjectKey(ORG_A, `${ORG_B}/documents/x.pdf`)).toBeNull();
    expect(parseObjectKey(ORG_A, `${ORG_A}/face/x.jpg`)).toBeNull();
    expect(parseObjectKey(ORG_A, `${ORG_A}/documents/a/b`)).toBeNull();
    expect(parseObjectKey(ORG_A, `${ORG_A}/documents/..`)).toBeNull();
  });

  it("probe keys live under _probe/ and take hex only", () => {
    expect(probeObjectKey("abcdef0123456789")).toBe("_probe/abcdef0123456789");
    expect(() => probeObjectKey("../x")).toThrow();
  });
});

describe("driver config", () => {
  const base: FileStorageEnv = {
    STORAGE_DRIVER: "local",
    STORAGE_S3_BUCKET: "",
    STORAGE_S3_REGION: "",
    STORAGE_S3_ENDPOINT: "",
    STORAGE_S3_FORCE_PATH_STYLE: false,
    STORAGE_S3_ACCESS_KEY_ID: "",
    STORAGE_S3_SECRET_ACCESS_KEY: "",
    STORAGE_AZURE_CONTAINER: "",
    STORAGE_AZURE_CONNECTION_STRING: "",
    STORAGE_AZURE_ACCOUNT_NAME: "",
    STORAGE_AZURE_ACCOUNT_KEY: "",
    STORAGE_AZURE_ENDPOINT: ""
  };

  it("local needs nothing and is the default the unit env runs on", () => {
    expect(fileStorageConfigProblem(base)).toBeNull();
    expect(fileStorageConfigOf(base)).toEqual({ driver: "local" });
    expect(remoteFileStore()).toBeNull();
    expect(activeStorageDriver()).toBe("local");
  });

  it("s3 needs a bucket, and keys come in pairs; messages name variables, never values", () => {
    expect(fileStorageConfigProblem({ ...base, STORAGE_DRIVER: "s3" })).toMatch(/STORAGE_S3_BUCKET/);
    const half = fileStorageConfigProblem({ ...base, STORAGE_DRIVER: "s3", STORAGE_S3_BUCKET: "secret-bucket", STORAGE_S3_ACCESS_KEY_ID: "AKIAXYZ" });
    expect(half).toMatch(/both/);
    expect(half).not.toMatch(/secret-bucket|AKIAXYZ/);
    const ok = { ...base, STORAGE_DRIVER: "s3" as const, STORAGE_S3_BUCKET: "b" };
    expect(fileStorageConfigProblem(ok)).toBeNull();
    expect(fileStorageConfigOf(ok)).toMatchObject({ driver: "s3", region: "us-east-1", endpoint: null, credentials: null });
  });

  it("azure needs a container and a connection string or an account name and key", () => {
    expect(fileStorageConfigProblem({ ...base, STORAGE_DRIVER: "azure" })).toMatch(/STORAGE_AZURE_CONTAINER/);
    expect(fileStorageConfigProblem({ ...base, STORAGE_DRIVER: "azure", STORAGE_AZURE_CONTAINER: "c", STORAGE_AZURE_ACCOUNT_NAME: "n" })).toMatch(/ACCOUNT_KEY/);
    expect(fileStorageConfigProblem({ ...base, STORAGE_DRIVER: "azure", STORAGE_AZURE_CONTAINER: "c", STORAGE_AZURE_CONNECTION_STRING: "x" })).toBeNull();
  });
});

describe("WorkspaceFiles", () => {
  it("round-trips an object under the org's prefix and lists only that org's valid keys", async () => {
    const fake = fakeObjectStore();
    const files = new WorkspaceFiles(fake);
    await files.put(ORG_A, "documents", "a.pdf", Buffer.from("A"));
    await files.put(ORG_B, "documents", "b.pdf", Buffer.from("B"));
    fake.objects.set(`${ORG_A}/documents/nested/x`, { body: Buffer.from("?"), modifiedAt: new Date() });
    expect((await files.read(ORG_A, "documents", "a.pdf"))?.toString()).toBe("A");
    expect(await files.read(ORG_A, "documents", "b.pdf")).toBeNull();
    expect((await files.list(ORG_A)).map((o) => o.relative)).toEqual(["a.pdf"]);
    expect(fake.calls).toContain(`list ${ORG_A}/`);
  });

  it("turns any store error into the fixed 503 and logs the code only", async () => {
    const fake = fakeObjectStore();
    fake.failWith = sdkError();
    const files = new WorkspaceFiles(fake);
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    for (const call of [
      () => files.put(ORG_A, "documents", "a.pdf", Buffer.from("A")),
      () => files.read(ORG_A, "documents", "a.pdf"),
      () => files.open(ORG_A, "documents", "a.pdf"),
      () => files.head(ORG_A, "documents", "a.pdf"),
      () => files.remove(ORG_A, "documents", "a.pdf"),
      () => files.list(ORG_A)
    ]) {
      const error = await call().catch((e: unknown) => e);
      expect(error).toMatchObject({ statusCode: 503, code: FILE_STORAGE_UNAVAILABLE });
      expect(String((error as Error).message)).not.toMatch(/secret-bucket|1111|documents\//);
    }
    const lines = logged.mock.calls.map((c) => String(c[0])).join("\n");
    expect(lines).toMatch(/AccessDenied 403/);
    expect(lines).not.toMatch(/secret-bucket|a\.pdf|1111/);
  });

  it("refuses an object over maxBytes before or while reading", async () => {
    const fake = fakeObjectStore();
    const files = new WorkspaceFiles(fake);
    await files.put(ORG_A, "documents", "big.bin", Buffer.alloc(100));
    await expect(files.read(ORG_A, "documents", "big.bin", 10)).rejects.toBeInstanceOf(ObjectTooLargeError);
    // A store that does not report a length is still cut off while streaming.
    fake.open = async () => ({ stream: Readable.from([Buffer.alloc(8), Buffer.alloc(8)]), bytes: null });
    await expect(files.read(ORG_A, "documents", "big.bin", 10)).rejects.toBeInstanceOf(ObjectTooLargeError);
  });

  it("a create-only put never replaces an object", async () => {
    const files = new WorkspaceFiles(fakeObjectStore());
    await files.put(ORG_A, "hr", `${DOC_ID}.bin`, Buffer.from("1"), { createOnly: true });
    await expect(files.put(ORG_A, "hr", `${DOC_ID}.bin`, Buffer.from("2"), { createOnly: true })).rejects.toBeInstanceOf(ObjectExistsError);
  });

  it("a store without conditional writes surfaces as its own typed error, not the 503", async () => {
    const fake = fakeObjectStore();
    fake.conditionalWrites = false;
    const files = new WorkspaceFiles(fake);
    await expect(files.put(ORG_A, "hr", `${DOC_ID}.bin`, Buffer.from("1"), { createOnly: true })).rejects.toBeInstanceOf(ConditionalWriteUnsupportedError);
  });

  it("head reports the size and the sha256 a put recorded", async () => {
    const files = new WorkspaceFiles(fakeObjectStore());
    await files.put(ORG_A, "documents", "a.pdf", Buffer.from("ABC"), { sha256: "f".repeat(64) });
    expect(await files.head(ORG_A, "documents", "a.pdf")).toEqual({ bytes: 3, sha256: "f".repeat(64) });
    expect(await files.head(ORG_A, "documents", "missing.pdf")).toBeNull();
  });
});

describe("connection test", () => {
  it("writes, reads back and deletes one object under _probe/, leaving nothing behind", async () => {
    const fake = fakeObjectStore("azure");
    setRemoteFileStoreForTests(fake);
    expect(describeFileStorage()).toEqual({ driver: "azure", label: "Azure Blob Storage container" });
    const result = await testFileStorage();
    expect(result).toMatchObject({ ok: true, driver: "azure" });
    expect(fake.calls.map((c) => c.split(" ")[0])).toEqual(["put", "open", "remove"]);
    expect(fake.calls[0]).toMatch(/^put _probe\/[0-9a-f]+$/);
    expect(fake.objects.size).toBe(0);
  });

  it("names the failing step and the code, never the bucket", async () => {
    const fake = fakeObjectStore();
    fake.failWith = sdkError("NoSuchBucket", 404);
    setRemoteFileStoreForTests(fake);
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const result = await testFileStorage();
    expect(result).toEqual({ ok: false, driver: "s3", message: "Could not write the test object (NoSuchBucket)." });
  });

  it.each(["put", "open", "remove"] as const)("never echoes the SDK's message when %s fails, in the answer or the log", async (verb) => {
    const fake = fakeObjectStore();
    fake[verb] = async () => {
      throw sdkError();
    };
    setRemoteFileStoreForTests(fake);
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const result = await testFileStorage();
    expect(result.ok).toBe(false);
    expect(result.message).toMatch(/\(AccessDenied\)\.$/);
    const everything = [result.message, ...logged.mock.calls.flat().map(String)].join("\n");
    expect(everything).not.toMatch(/secret-bucket|Access Denied|11111111\/documents/);
    logged.mockRestore();
  });

  it("a store that refuses conditional writes fails the test with a plain explanation", async () => {
    const fake = fakeObjectStore();
    fake.conditionalWrites = false;
    setRemoteFileStoreForTests(fake);
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const result = await testFileStorage();
    expect(result.ok).toBe(false);
    expect(result.message).toMatch(/conditional writes \(If-None-Match\)/);
    expect(fake.objects.size).toBe(0);
  });
});
