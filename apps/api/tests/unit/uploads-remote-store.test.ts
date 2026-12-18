/**
 * Storage phase C: `/uploads` with a remote driver, against the real Express app so the ORDER holds
 * (private-subtree guard → signed-grant gate → remote handler → disk mounts). The bytes may now come
 * from a bucket; who may read them must not change, and a file written before the switch must still
 * be served from disk.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import request from "supertest";
import { fakeObjectStore, sdkError, type FakeObjectStore } from "../helpers/fake-object-store.js";

const tempRoot = await fsp.mkdtemp(path.join(os.tmpdir(), "ts-remote-uploads-"));
process.env.UPLOAD_DIR = tempRoot;
const hrDir = `${tempRoot}-hr`;
process.env.STORAGE_HR_DIR = hrDir;

const { app } = await import("../../src/app.js");
const { signFileUrl } = await import("../../src/utils/file-url.js");
const { setRemoteFileStoreForTests } = await import("../../src/services/file-store/file-store.js");

const ORG_A = "11111111-1111-4111-8111-111111111111";
const ORG_B = "22222222-2222-4222-8222-222222222222";

let store: FakeObjectStore;
const put = (key: string, body: Buffer | string) => store.objects.set(key, { body: Buffer.from(body), modifiedAt: new Date() });
const get = (url: string, org = ORG_A) => request(app).get(signFileUrl(url, org)).buffer(true).parse((res, cb) => {
  const chunks: Buffer[] = [];
  res.on("data", (c: Buffer) => chunks.push(c));
  res.on("end", () => cb(null, Buffer.concat(chunks)));
});

beforeAll(() => {
  fs.mkdirSync(path.join(tempRoot, ORG_A), { recursive: true });
  fs.mkdirSync(path.join(tempRoot, "avatars", "user-1"), { recursive: true });
  fs.mkdirSync(path.join(tempRoot, "face", ORG_A), { recursive: true });
  fs.writeFileSync(path.join(tempRoot, ORG_A, "before-the-switch.pdf"), "DISK BYTES");
  fs.writeFileSync(path.join(tempRoot, "avatars", "user-1", "old.png"), "DISK AVATAR");
  fs.writeFileSync(path.join(tempRoot, "face", ORG_A, "ref.jpg"), "BIOMETRIC");
});
afterEach(() => setRemoteFileStoreForTests(undefined));
afterAll(async () => {
  await fsp.rm(tempRoot, { recursive: true, force: true });
  await fsp.rm(hrDir, { recursive: true, force: true });
});

function useStore(): void {
  store = fakeObjectStore();
  setRemoteFileStoreForTests(store);
}

describe("/uploads with a remote driver", () => {
  it("streams an org document from the bucket and still forces a download", async () => {
    useStore();
    put(`${ORG_A}/documents/report.pdf`, "REMOTE PDF");
    const res = await get(`/uploads/${ORG_A}/report.pdf`);
    expect(res.status).toBe(200);
    expect(res.body.toString()).toBe("REMOTE PDF");
    expect(res.headers["content-disposition"]).toBe("attachment");
    expect(res.headers["x-content-type-options"]).toBe("nosniff");
    expect(res.headers["content-type"]).toMatch(/application\/pdf/);
  });

  it("decompresses a gzipped twin", async () => {
    useStore();
    put(`${ORG_A}/documents/notes.txt.gz`, zlib.gzipSync("PLAIN TEXT"));
    const res = await get(`/uploads/${ORG_A}/notes.txt`);
    expect(res.status).toBe(200);
    expect(res.body.toString()).toBe("PLAIN TEXT");
  });

  it("falls back to disk for a file written before the switch", async () => {
    useStore();
    const res = await get(`/uploads/${ORG_A}/before-the-switch.pdf`);
    expect(res.status).toBe(200);
    expect(res.body.toString()).toBe("DISK BYTES");
    expect(store.calls).toContain(`open ${ORG_A}/documents/before-the-switch.pdf`);
  });

  it("looks legacy flat names and avatars up under the GRANT's org, never another", async () => {
    useStore();
    put(`${ORG_A}/documents/1690000000-old invoice.pdf`, "A LEGACY");
    put(`${ORG_B}/documents/1690000000-old invoice.pdf`, "B LEGACY");
    put(`${ORG_B}/avatars/user-1/a.png`, "B AVATAR");
    put(`${ORG_A}/avatars/user-1/a.png`, "A AVATAR");
    expect((await get(`/uploads/${encodeURIComponent("1690000000-old invoice.pdf")}`, ORG_A)).body.toString()).toBe("A LEGACY");
    const avatar = await get("/uploads/avatars/user-1/a.png", ORG_B);
    expect(avatar.body.toString()).toBe("B AVATAR");
    expect(avatar.headers["content-type"]).toBe("image/png");
    expect(avatar.headers["content-disposition"]).toBeUndefined();
    // An avatar the bucket does not have still comes off the disk mount.
    expect((await get("/uploads/avatars/user-1/old.png", ORG_A)).body.toString()).toBe("DISK AVATAR");
  });

  it("keeps both gates: another org's segment is 403, no grant is 403, face is 404, and the bucket is never asked", async () => {
    useStore();
    put(`${ORG_B}/documents/b.pdf`, "B");
    expect((await get(`/uploads/${ORG_B}/b.pdf`, ORG_A)).status).toBe(403);
    expect((await request(app).get(`/uploads/${ORG_A}/report.pdf`)).status).toBe(403);
    expect((await get(`/uploads/face/${ORG_A}/ref.jpg`)).status).toBe(404);
    expect(store.calls.filter((c) => c.startsWith("open"))).toEqual([]);
  });

  it("a store error is the fixed 503, with nothing about the bucket in the body", async () => {
    useStore();
    store.failWith = sdkError();
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const res = await request(app).get(signFileUrl(`/uploads/${ORG_A}/report.pdf`, ORG_A));
    expect(res.status).toBe(503);
    expect(res.body.code).toBe("FILE_STORAGE_UNAVAILABLE");
    expect(JSON.stringify(res.body)).not.toMatch(/secret-bucket|documents\//);
  });

  it("on the local driver the bucket is never consulted", async () => {
    setRemoteFileStoreForTests(null);
    const res = await get(`/uploads/${ORG_A}/before-the-switch.pdf`);
    expect(res.body.toString()).toBe("DISK BYTES");
  });
});
