/**
 * Storage phase C: every write path sends its bytes to the remote store (under the tenant context's
 * own prefix) and writes nothing to disk; every read path tries the store first and falls back to the
 * disk copy only on a definite not-found; a store error is the fixed 503 and gives the quota hold back.
 * HR documents: only ciphertext reaches the store, and an oversized object is refused before buffering.
 */
import { randomBytes, randomUUID } from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { PrismaClient } from "@prisma/client";
import sharp from "sharp";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { fakeObjectStore, sdkError, type FakeObjectStore } from "../helpers/fake-object-store.js";

const tempRoot = await fsp.mkdtemp(path.join(os.tmpdir(), "ts-callsites-"));
process.env.UPLOAD_DIR = tempRoot;
process.env.STORAGE_HR_DIR = `${tempRoot}-hr`;

vi.mock("../../src/services/virus-scan.service.js", () => ({ assertUploadIsClean: async () => ({ scanned: false, clean: true }) }));
const quota = vi.hoisted(() => ({ held: 0, released: 0, recorded: 0 }));
vi.mock("../../src/services/storage-quota.service.js", () => ({
  holdWorkspaceStorage: async () => {
    quota.held += 1;
    return { settle: async () => undefined, release: async () => { quota.released += 1; } };
  },
  recordWorkspaceStorage: async () => { quota.recorded += 1; }
}));
const ringState = vi.hoisted(() => ({ current: null as unknown }));
vi.mock("../../src/utils/hr-crypto.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/utils/hr-crypto.js")>();
  return { ...actual, getHrKeyRing: () => ringState.current };
});

const { setRemoteFileStoreForTests } = await import("../../src/services/file-store/file-store.js");
const { processUpload } = await import("../../src/services/attachment-storage.service.js");
const { writeSourceFile, readSourceFile, deleteSourceFile } = await import("../../src/services/requirements-doc-viewer.service.js");
const { deleteStoredLeaveUpload, sweepOrphanLeaveUploads } = await import("../../src/services/leave-upload-cleanup.service.js");
const { processAvatar, processBrandingLogo } = await import("../../src/utils/image.js");
const { parseHrKeyRing } = await import("../../src/config/hr-key-ring.js");
const { HR_FILE_MAGIC } = await import("../../src/utils/hr-crypto.js");
const { readHrDocumentFile, removeHrDocumentFile, setHrDocumentsDirForTests, writeHrDocumentFile } = await import("../../src/services/hr-documents/document-store.js");
const { documentsDirForOrg } = await import("../../src/config/storage-paths.js");
const { runInTenant } = await import("../helpers/tenant-context.js");

const ORG = "0c1d2e3f-4a5b-4c6d-8e7f-901a2b3c4d5e";
const OTHER = "9f8e7d6c-5b4a-4938-8271-605f4e3d2c1b";
const MARKER = "TS-PLAINTEXT-MARKER";

let store: FakeObjectStore;
function useStore(): FakeObjectStore {
  store = fakeObjectStore();
  setRemoteFileStoreForTests(store);
  return store;
}
const inOrg = <T>(fn: () => Promise<T>, client: unknown = null) => runInTenant(client as PrismaClient, fn, ORG);
const keys = () => [...store.objects.keys()];

afterEach(() => {
  setRemoteFileStoreForTests(undefined);
  setHrDocumentsDirForTests(null);
});
afterAll(async () => {
  await fsp.rm(tempRoot, { recursive: true, force: true });
  await fsp.rm(`${tempRoot}-hr`, { recursive: true, force: true });
});

const png = () => sharp({ create: { width: 64, height: 64, channels: 3, background: { r: 200, g: 30, b: 90 } } }).png().toBuffer();

describe("attachments (processUpload)", () => {
  it("puts the stored bytes at <org>/documents/<diskName>, writes nothing on disk and removes the staged file", async () => {
    useStore();
    const staged = path.join(tempRoot, "staged-upload");
    fs.writeFileSync(staged, "%PDF-1.4 remote attachment");
    const file = { originalname: "spec.pdf", path: staged, mimetype: "application/pdf", size: 26 } as Express.Multer.File;
    const out = await inOrg(() => processUpload(file, { userName: "Priya", entityType: "ticket", entityId: "abcdef1234567890" }));
    expect(keys()).toEqual([`${ORG}/documents/${out.storageKey.slice(ORG.length + 1)}`]);
    expect(store.objects.get(keys()[0])?.body.toString()).toBe("%PDF-1.4 remote attachment");
    expect(fs.existsSync(path.join(documentsDirForOrg(ORG), out.storageKey.slice(ORG.length + 1)))).toBe(false);
    expect(fs.existsSync(staged)).toBe(false);
  });

  it("a store error is the 503 and gives the quota hold back", async () => {
    useStore().failWith = sdkError();
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const released = quota.released;
    const file = { originalname: "a.pdf", buffer: Buffer.from("%PDF"), mimetype: "application/pdf", size: 4 } as Express.Multer.File;
    await expect(inOrg(() => processUpload(file, { entityType: "ticket", entityId: "abcdef1234567890" }))).rejects.toMatchObject({ statusCode: 503, code: "FILE_STORAGE_UNAVAILABLE" });
    expect(quota.released).toBe(released + 1);
  });
});

describe("Requirements Studio source files", () => {
  it("write and delete go to the store; read falls back to disk only when the store has nothing", async () => {
    useStore();
    await inOrg(() => writeSourceFile("reqdoc-new.md", Buffer.from("# remote")));
    expect(keys()).toEqual([`${ORG}/documents/reqdoc-new.md`]);
    expect((await inOrg(() => readSourceFile("reqdoc-new.md"))).toString()).toBe("# remote");

    fs.mkdirSync(documentsDirForOrg(ORG), { recursive: true });
    fs.writeFileSync(path.join(documentsDirForOrg(ORG), "reqdoc-old.md"), "# disk");
    expect((await inOrg(() => readSourceFile("reqdoc-old.md"))).toString()).toBe("# disk");

    await inOrg(() => deleteSourceFile("reqdoc-new.md"));
    expect(keys()).toEqual([]);
  });

  it("a store outage on read is the 503, not a misleading 404", async () => {
    useStore().failWith = sdkError();
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    await expect(inOrg(() => readSourceFile("reqdoc-old.md"))).rejects.toMatchObject({ statusCode: 503 });
  });
});

describe("leave uploads", () => {
  it("delete removes the object only under the caller's own org", async () => {
    useStore();
    const name = "u__leave-12345678__doc__20260101-000000__ab.pdf";
    store.objects.set(`${ORG}/documents/${name}`, { body: Buffer.from("x"), modifiedAt: new Date() });
    store.objects.set(`${OTHER}/documents/${name}`, { body: Buffer.from("y"), modifiedAt: new Date() });
    await inOrg(() => deleteStoredLeaveUpload(`${OTHER}/${name}`));
    await inOrg(() => deleteStoredLeaveUpload(`${ORG}/${name}`));
    expect(keys()).toEqual([`${OTHER}/documents/${name}`]);
  });

  it("the orphan sweep lists the store too and keeps referenced uploads", async () => {
    useStore();
    const old = new Date(Date.now() - 48 * 3600_000);
    const orphan = "u__leave-11111111__a__20260101-000000__aa.pdf";
    const kept = "u__leave-22222222__b__20260101-000000__bb.pdf";
    for (const n of [orphan, kept, "u__ticket-1__c__x.pdf"]) store.objects.set(`${ORG}/documents/${n}`, { body: Buffer.from("x"), modifiedAt: old });
    const client = { leaveRequest: { findMany: async () => [{ attachmentUrl: `/uploads/${ORG}/${encodeURIComponent(kept)}` }] } };
    const removed = await inOrg(() => sweepOrphanLeaveUploads(), client);
    expect(removed).toBe(1);
    expect(keys().sort()).toEqual([`${ORG}/documents/${kept}`, `${ORG}/documents/u__ticket-1__c__x.pdf`].sort());
  });
});

describe("avatars and the logo", () => {
  it("an avatar goes to <org>/avatars/<userId>/<file> and nothing is written on disk", async () => {
    useStore();
    const dest = path.join(tempRoot, "avatars", "user-9");
    const out = await inOrg(async () => processAvatar(await png(), "user-9", dest));
    expect(keys()).toEqual([`${ORG}/avatars/user-9/${out.filename}`]);
    expect(fs.existsSync(out.filePath)).toBe(false);
  });

  it("a logo goes to <org>/branding/<file> and is still counted", async () => {
    useStore();
    const recorded = quota.recorded;
    const out = await inOrg(async () => processBrandingLogo(await png(), path.join(tempRoot, "branding")));
    expect(keys()).toEqual([`${ORG}/branding/${out.filename}`]);
    expect(quota.recorded).toBe(recorded + 1);
  });
});

describe("HR documents", () => {
  const K1 = randomBytes(32).toString("hex");
  const useRing = () => {
    ringState.current = parseHrKeyRing(`v1:${K1}`, undefined);
  };

  it("only the ciphertext goes to <org>/hr/<id>.bin, create-only; the round trip decrypts and the disk is untouched", async () => {
    useStore();
    useRing();
    const hrDir = await fsp.mkdtemp(path.join(os.tmpdir(), "ts-hr-remote-"));
    setHrDocumentsDirForTests(hrDir);
    const id = randomUUID();
    const plaintext = Buffer.from(`${MARKER} passport scan`);
    const sealed = await inOrg(() => writeHrDocumentFile(id, plaintext));
    const object = store.objects.get(`${ORG}/hr/${id}.bin`);
    expect(object).toBeDefined();
    expect(object!.body.subarray(0, HR_FILE_MAGIC.length).equals(HR_FILE_MAGIC)).toBe(true);
    expect(object!.body.includes(Buffer.from(MARKER))).toBe(false);
    expect(fs.existsSync(path.join(hrDir, ORG, `${id}.bin`))).toBe(false);

    const read = await inOrg(() => readHrDocumentFile({ id, storageKey: sealed.storageKey, dataKeyEnc: sealed.dataKeyEnc, sha256: sealed.sha256 }));
    expect(read.equals(plaintext)).toBe(true);
    // Never overwritten: a second write for the same id fails instead of replacing the object.
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    await expect(inOrg(() => writeHrDocumentFile(id, plaintext))).rejects.toMatchObject({ code: "HR_DOCUMENT_WRITE_FAILED" });

    await inOrg(() => removeHrDocumentFile(sealed.storageKey, id));
    expect(store.objects.has(`${ORG}/hr/${id}.bin`)).toBe(false);
    await fsp.rm(hrDir, { recursive: true, force: true });
  });

  it("a document written before the switch is read from disk; an oversized object is refused as corrupt", async () => {
    useRing();
    const hrDir = await fsp.mkdtemp(path.join(os.tmpdir(), "ts-hr-remote-"));
    setHrDocumentsDirForTests(hrDir);
    setRemoteFileStoreForTests(null);
    const id = randomUUID();
    const sealed = await inOrg(() => writeHrDocumentFile(id, Buffer.from("written locally")));
    useStore();
    const row = { id, storageKey: sealed.storageKey, dataKeyEnc: sealed.dataKeyEnc, sha256: sealed.sha256 };
    expect((await inOrg(() => readHrDocumentFile(row))).toString()).toBe("written locally");

    store.objects.set(`${ORG}/hr/${id}.bin`, { body: Buffer.alloc(30 * 1024 * 1024), modifiedAt: new Date() });
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    await expect(inOrg(() => readHrDocumentFile(row))).rejects.toMatchObject({ code: "HR_DOCUMENT_CORRUPT" });
    await fsp.rm(hrDir, { recursive: true, force: true });
  });

  it("a store without conditional writes (501) gets one retry without the header: the id is a fresh UUID", async () => {
    useRing();
    const fake = useStore();
    fake.conditionalWrites = false;
    const id = randomUUID();
    const sealed = await inOrg(() => writeHrDocumentFile(id, Buffer.from(`${MARKER} contract`)));
    expect(fake.calls.filter((c) => c.startsWith("put"))).toEqual([`put ${ORG}/hr/${id}.bin`, `put ${ORG}/hr/${id}.bin`]);
    const read = await inOrg(() => readHrDocumentFile({ id, storageKey: sealed.storageKey, dataKeyEnc: sealed.dataKeyEnc, sha256: sealed.sha256 }));
    expect(read.toString()).toBe(`${MARKER} contract`);
  });

  it("a store outage on write is the 503, not a 500", async () => {
    useRing();
    useStore().failWith = sdkError();
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    await expect(inOrg(() => writeHrDocumentFile(randomUUID(), Buffer.from("x")))).rejects.toMatchObject({ statusCode: 503, code: "FILE_STORAGE_UNAVAILABLE" });
  });
});
