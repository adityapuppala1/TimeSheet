/**
 * Storage phase C review finding: a remote object stream piped with `.pipe(res)` is never destroyed
 * when the client goes away, so the SDK socket stays checked out of its pool (50 by default) and,
 * after enough aborted downloads, every workspace's file I/O hangs. These tests abort a download
 * part way, over a real socket, and require the store's stream to be destroyed.
 */
import fs from "node:fs";
import fsp from "node:fs/promises";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { fakeObjectStore } from "../helpers/fake-object-store.js";

const tempRoot = await fsp.mkdtemp(path.join(os.tmpdir(), "ts-remote-abort-"));
process.env.UPLOAD_DIR = tempRoot;
process.env.STORAGE_HR_DIR = `${tempRoot}-hr`;

const { app } = await import("../../src/app.js");
const { signFileUrl } = await import("../../src/utils/file-url.js");
const { setRemoteFileStoreForTests } = await import("../../src/services/file-store/file-store.js");
const { streamToResponse } = await import("../../src/services/file-store/stream-to-response.js");

const ORG = "11111111-1111-4111-8111-111111111111";
const servers: http.Server[] = [];

afterEach(() => setRemoteFileStoreForTests(undefined));
afterAll(async () => {
  for (const server of servers) {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  await fsp.rm(tempRoot, { recursive: true, force: true });
  await fsp.rm(`${tempRoot}-hr`, { recursive: true, force: true });
});

/** A store stream that sends one chunk and then waits for more forever, like a large object mid-download. */
function endlessSource(): Readable {
  const source = new Readable({ read() {} });
  source.push(Buffer.alloc(64 * 1024, 7));
  return source;
}

async function serve(handler: http.RequestListener): Promise<string> {
  const server = http.createServer(handler);
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

/** GETs the URL, and destroys the request as soon as the first body bytes arrive. */
function abortAfterFirstChunk(url: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const req = http.get(url, (res) => {
      res.once("data", () => {
        req.destroy();
        resolve(res.statusCode ?? 0);
      });
    });
    req.on("error", (error) => {
      if (!req.destroyed) reject(error);
    });
  });
}

describe("a client that aborts a download destroys the store's stream", () => {
  it("streamToResponse, plain", async () => {
    const source = endlessSource();
    const url = await serve((_req, res) => streamToResponse(source, res));
    await abortAfterFirstChunk(url);
    await vi.waitFor(() => expect(source.destroyed).toBe(true), { timeout: 3000 });
  });

  it("streamToResponse, through the gunzip step", async () => {
    // A gzip stream that is never ended: the gunzipped body keeps waiting for more.
    const source = zlib.createGzip();
    source.write(Buffer.alloc(256 * 1024, 1));
    source.flush();
    const url = await serve((_req, res) => streamToResponse(source, res, { gunzip: true }));
    await abortAfterFirstChunk(url);
    await vi.waitFor(() => expect(source.destroyed).toBe(true), { timeout: 3000 });
  });

  it("the /uploads remote handler, through the real app", async () => {
    const store = fakeObjectStore();
    const source = endlessSource();
    store.open = async (key) => {
      store.calls.push(`open ${key}`);
      return key.endsWith("big.pdf") ? { stream: source, bytes: null } : null;
    };
    setRemoteFileStoreForTests(store);
    const base = await serve(app);
    const status = await abortAfterFirstChunk(`${base}${signFileUrl(`/uploads/${ORG}/big.pdf`, ORG)}`);
    expect(status).toBe(200);
    await vi.waitFor(() => expect(source.destroyed).toBe(true), { timeout: 3000 });
  });

  it("neither the /uploads handler nor the logo route pipes a store stream by hand", () => {
    const src = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../src");
    for (const file of ["services/file-store/serve-remote-upload.ts", "controllers/branding.controller.ts"]) {
      const text = fs.readFileSync(path.join(src, file), "utf8");
      // Code like `stream.pipe(` or `).pipe(`; a comment quoting the old pattern in backticks is fine.
      expect(text, file).not.toMatch(/[\w)]\.pipe\(/);
      expect(text, file).toMatch(/streamToResponse\(/);
    }
  });
});
