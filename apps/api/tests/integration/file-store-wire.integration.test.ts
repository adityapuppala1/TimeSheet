/**
 * Storage phase C at the wire: the REAL `@aws-sdk/client-s3` and `@azure/storage-blob` clients, through
 * the adapters in services/file-store/remote-stores.ts, against in-process fakes of the two REST APIs
 * (tests/helpers/fake-object-servers.ts). No MinIO, Azurite or Docker daemon exists on the build host, so
 * this proves the requests the SDKs send and how their answers are mapped (not-found vs a missing bucket,
 * create-only, paged lists, the 503), not the behaviour of the real services.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  ConditionalWriteUnsupportedError,
  createAzureStore,
  createS3Store,
  ObjectExistsError,
  type RemoteObjectStore,
  type RemoteStoreTimeouts
} from "../../src/services/file-store/remote-stores.js";
import { setRemoteFileStoreForTests, testFileStorage, WorkspaceFiles } from "../../src/services/file-store/file-store.js";
import { startFakeAzure, startFakeS3, type FakeServer } from "../helpers/fake-object-servers.js";

const ORG = "0a0a0a0a-0000-4000-8000-00000000000a";
const OTHER = "0b0b0b0b-0000-4000-8000-00000000000b";
const HR_ID = "11111111-0000-4000-8000-000000000001";

let s3: FakeServer;
let azure: FakeServer & { connectionString: string };

beforeAll(async () => {
  s3 = await startFakeS3("live-files");
  azure = await startFakeAzure("live-files");
});
afterAll(async () => {
  setRemoteFileStoreForTests(undefined);
  await s3.close();
  await azure.close();
});

const s3Store = (bucket = "live-files", timeouts?: RemoteStoreTimeouts): RemoteObjectStore =>
  createS3Store({ driver: "s3", bucket, region: "us-east-1", endpoint: s3.url, forcePathStyle: true, credentials: { accessKeyId: "test", secretAccessKey: "test-secret" } }, timeouts);
const azureStore = (container = "live-files", timeouts?: RemoteStoreTimeouts): RemoteObjectStore =>
  createAzureStore({ driver: "azure", container, connectionString: azure.connectionString, accountName: null, accountKey: null, endpoint: null }, timeouts);
/** Short enough for a test; the defaults are seconds. */
const QUICK: RemoteStoreTimeouts = { connectMs: 1000, responseMs: 300, idleMs: 300 };

describe.each([
  ["s3", () => s3Store(), () => s3],
  ["azure", () => azureStore(), () => azure]
] as const)("%s adapter with the real SDK", (driver, make, server) => {
  it("puts, reads back, lists (across pages) and deletes under the workspace prefix", async () => {
    const files = new WorkspaceFiles(make());
    await files.put(ORG, "documents", "a report (final).pdf", Buffer.from("PDF BYTES"), { contentType: "application/pdf" });
    await files.put(ORG, "avatars", "user-1/a.png", Buffer.from("PNG"));
    await files.put(ORG, "hr", `${HR_ID}.bin`, Buffer.from("CIPHERTEXT"), { createOnly: true });
    await files.put(OTHER, "documents", "b.pdf", Buffer.from("OTHER"));
    expect(server().objects.has(`${ORG}/documents/a report (final).pdf`)).toBe(true);

    expect((await files.read(ORG, "documents", "a report (final).pdf"))?.toString()).toBe("PDF BYTES");
    const listed = await files.list(ORG);
    expect(listed.map((o) => `${o.area}/${o.relative}`).sort()).toEqual(["avatars/user-1/a.png", "documents/a report (final).pdf", `hr/${HR_ID}.bin`]);
    expect(listed.find((o) => o.area === "hr")?.bytes).toBe(10);

    await files.remove(ORG, "documents", "a report (final).pdf");
    await files.remove(ORG, "documents", "a report (final).pdf"); // already gone is success
    expect(await files.read(ORG, "documents", "a report (final).pdf")).toBeNull();
  });

  it("a create-only put never replaces an existing object", async () => {
    const files = new WorkspaceFiles(make());
    await files.put(ORG, "branding", "logo-1.png", Buffer.from("ONE"), { createOnly: true });
    await expect(files.put(ORG, "branding", "logo-1.png", Buffer.from("TWO"), { createOnly: true })).rejects.toBeInstanceOf(ObjectExistsError);
    expect((await files.read(ORG, "branding", "logo-1.png"))?.toString()).toBe("ONE");
  });

  it("head returns the size and the sha256 recorded at put, and null for a missing object", async () => {
    const files = new WorkspaceFiles(make());
    await files.put(ORG, "documents", "hashed.pdf", Buffer.from("HASHED"), { sha256: "a".repeat(64) });
    await files.put(ORG, "documents", "plain.pdf", Buffer.from("PLAIN!"));
    expect(await files.head(ORG, "documents", "hashed.pdf")).toEqual({ bytes: 6, sha256: "a".repeat(64) });
    expect(await files.head(ORG, "documents", "plain.pdf")).toEqual({ bytes: 6, sha256: null });
    expect(await files.head(ORG, "documents", "never-written.pdf")).toBeNull();
  });

  it("a store without conditional writes (501 NotImplemented) is ConditionalWriteUnsupportedError, and nothing is written", async () => {
    server().conditionalPut = { status: 501, code: "NotImplemented" };
    try {
      const files = new WorkspaceFiles(make());
      await expect(files.put(ORG, "hr", `${HR_ID.slice(0, -1)}9.bin`, Buffer.from("X"), { createOnly: true })).rejects.toBeInstanceOf(ConditionalWriteUnsupportedError);
      expect(server().objects.has(`${ORG}/hr/${HR_ID.slice(0, -1)}9.bin`)).toBe(false);
    } finally {
      server().conditionalPut = null;
    }
  });

  it("a response that never comes is a timeout (the 503), not a hung socket", async () => {
    server().hang.add(`${ORG}/documents/hang.pdf`);
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const files = new WorkspaceFiles(driver === "s3" ? s3Store("live-files", QUICK) : azureStore("live-files", QUICK));
    const started = Date.now();
    await expect(files.open(ORG, "documents", "hang.pdf")).rejects.toMatchObject({ statusCode: 503 });
    expect(Date.now() - started).toBeLessThan(8000);
  });

  it("a body that stops half way errors out instead of hanging", async () => {
    server().objects.set(`${ORG}/documents/stall.pdf`, Buffer.alloc(64 * 1024, 3));
    server().stall.add(`${ORG}/documents/stall.pdf`);
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const files = new WorkspaceFiles(driver === "s3" ? s3Store("live-files", QUICK) : azureStore("live-files", QUICK));
    const started = Date.now();
    await expect(files.read(ORG, "documents", "stall.pdf")).rejects.toMatchObject({ statusCode: 503 });
    expect(Date.now() - started).toBeLessThan(8000);
  });

  it("the console's connection test passes and leaves nothing behind", async () => {
    setRemoteFileStoreForTests(make());
    const before = server().objects.size;
    expect(await testFileStorage()).toMatchObject({ ok: true });
    expect(server().objects.size).toBe(before);
    expect(server().requests.some((r) => r.path.includes("/_probe/"))).toBe(true);
    setRemoteFileStoreForTests(undefined);
  });
});

describe("S3's 409 ConditionalRequestConflict (a concurrent conditional write)", () => {
  it("is ObjectExistsError, like the 412", async () => {
    s3.conditionalPut = { status: 409, code: "ConditionalRequestConflict" };
    try {
      await expect(new WorkspaceFiles(s3Store()).put(ORG, "branding", "race.png", Buffer.from("R"), { createOnly: true })).rejects.toBeInstanceOf(ObjectExistsError);
    } finally {
      s3.conditionalPut = null;
    }
  });
});

describe("a missing bucket or container is an error, never a silent not-found", () => {
  it.each([
    ["s3", () => s3Store("no-such-bucket"), "NoSuchBucket"],
    ["azure", () => azureStore("no-such-container"), "ContainerNotFound"]
  ] as const)("%s: open is the 503, logged by code only", async (_driver, make, code) => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const files = new WorkspaceFiles(make());
    const error = await files.open(ORG, "documents", "x.pdf").catch((e: unknown) => e);
    expect(error).toMatchObject({ statusCode: 503, code: "FILE_STORAGE_UNAVAILABLE" });
    expect(JSON.stringify(error)).not.toMatch(/no-such|x\.pdf/);
    const lines = logged.mock.calls.map((c) => String(c[0])).join("\n");
    expect(lines).toContain(code);
    expect(lines).not.toMatch(/no-such|x\.pdf|0a0a0a0a/);
    logged.mockRestore();
  });
});
