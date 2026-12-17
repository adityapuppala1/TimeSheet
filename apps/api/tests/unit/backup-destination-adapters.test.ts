/**
 * Storage phase A puts a second object beside every dump — the files archive — through the same
 * six adapters. Two things about the adapters mattered for that and were wrong:
 *
 *  1. A DELETE THAT FAILED REPORTED SUCCESS on Google Drive, OneDrive and SFTP (the response was
 *     never checked, or every error was swallowed). Retention then cleared the run as pruned and the
 *     object stayed in the customer's drive forever, unrecorded. A failed delete must throw so the
 *     sweep keeps the run and retries; a delete of something already gone is still success.
 *  2. GOOGLE DRIVE AND ONEDRIVE READ THE WHOLE FILE INTO MEMORY to upload it. A multi-gigabyte files
 *     archive would take the API process down with it, and OneDrive rejects one PUT over 60 MiB
 *     anyway. Google now streams the file; OneDrive sends it in bounded chunks.
 */
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const sftp = { connect: vi.fn(), end: vi.fn(async () => undefined), delete: vi.fn(), mkdir: vi.fn(), fastPut: vi.fn() };
vi.mock("ssh2-sftp-client", () => ({
  default: class {
    constructor() {
      return sftp;
    }
  }
}));

const { adapterFor, encryptDestinationSecret, ONEDRIVE_CHUNK_BYTES } = await import("../../src/services/backup-destination.service.js");

const google = { id: "g", name: "Drive", kind: "GOOGLE_DRIVE" as const, config: { folderId: "folder1" }, encryptedSecret: encryptDestinationSecret({ clientId: "c", clientSecret: "s", refreshToken: "r" }), prefix: null };
const onedrive = { id: "o", name: "OneDrive", kind: "ONEDRIVE" as const, config: { folderPath: "/Backups" }, encryptedSecret: encryptDestinationSecret({ tenantId: "t", clientId: "c", clientSecret: "s" }), prefix: null };
const sftpDest = { id: "s", name: "SFTP", kind: "SFTP" as const, config: { host: "h", directory: "/srv" }, encryptedSecret: encryptDestinationSecret({ username: "u", password: "p" }), prefix: null };

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
const tokenResponse = () => json({ access_token: "tok" });

let work: string;
let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(async () => {
  work = await fs.mkdtemp(path.join(os.tmpdir(), "adapter-test-"));
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
  vi.clearAllMocks();
});

afterEach(async () => {
  vi.unstubAllGlobals();
  await fs.rm(work, { recursive: true, force: true });
});

describe("remove() reports a failed delete", () => {
  it("Google Drive throws when the DELETE is refused", async () => {
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url.includes("oauth2")) return tokenResponse();
      if (init?.method === "DELETE") return new Response("nope", { status: 500 });
      return json({ files: [{ id: "file1", size: "3" }] });
    });
    const adapter = await adapterFor(google);
    await expect(adapter.remove("acme/acme-1.files.tar.gz")).rejects.toThrow(/500/);
  });

  it("Google Drive treats an object that is already gone as removed", async () => {
    fetchMock.mockImplementation(async (url: string) => (url.includes("oauth2") ? tokenResponse() : json({ files: [] })));
    const adapter = await adapterFor(google);
    await expect(adapter.remove("acme/acme-1.files.tar.gz")).resolves.toBeUndefined();
  });

  it("Google Drive throws when it cannot even look the object up", async () => {
    fetchMock.mockImplementation(async (url: string) => (url.includes("oauth2") ? tokenResponse() : new Response("quota", { status: 403 })));
    const adapter = await adapterFor(google);
    await expect(adapter.remove("acme/acme-1.sql")).rejects.toThrow(/403/);
  });

  it("OneDrive throws on a refused DELETE and accepts a 404", async () => {
    fetchMock.mockImplementation(async (url: string) => (url.includes("login.microsoftonline") ? tokenResponse() : new Response(null, { status: 503 })));
    const adapter = await adapterFor(onedrive);
    await expect(adapter.remove("acme/acme-1.sql")).rejects.toThrow(/503/);

    fetchMock.mockImplementation(async (url: string) => (url.includes("login.microsoftonline") ? tokenResponse() : new Response(null, { status: 404 })));
    await expect(adapter.remove("acme/acme-1.sql")).resolves.toBeUndefined();
  });

  it("SFTP passes a real error through and only forgives 'not found'", async () => {
    sftp.delete.mockRejectedValueOnce(new Error("Permission denied"));
    const adapter = await adapterFor(sftpDest);
    await expect(adapter.remove("acme/acme-1.sql")).rejects.toThrow(/Permission denied/);
    expect(sftp.delete).toHaveBeenCalledWith("/srv/acme/acme-1.sql", true);
  });
});

describe("uploads stream instead of reading the whole file", () => {
  it("Google Drive sends the file as a stream with its length", async () => {
    const file = path.join(work, "a.tar.gz");
    await fs.writeFile(file, Buffer.alloc(4096, 1));
    const readFile = vi.spyOn(fs, "readFile");
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url.includes("oauth2")) return tokenResponse();
      if (url.includes("uploadType=resumable")) return new Response(null, { status: 200, headers: { location: "https://upload.example/session" } });
      if (init?.method === "PUT") {
        expect(init.body).not.toBeInstanceOf(Uint8Array);
        expect((init.headers as Record<string, string>)["content-length"]).toBe("4096");
        expect((init.headers as Record<string, string>)["content-type"]).toBe("application/gzip");
        return json({ id: "new" });
      }
      throw new Error(`unexpected ${url}`);
    });
    const adapter = await adapterFor(google);
    await adapter.put({ key: "acme/acme-1.files.tar.gz", filePath: file, bytes: 4096, contentType: "application/gzip" });
    expect(readFile).not.toHaveBeenCalled();
  });

  it("OneDrive sends a large file in chunks whose ranges cover it exactly", async () => {
    const size = ONEDRIVE_CHUNK_BYTES * 2 + 1234;
    const file = path.join(work, "big.tar.gz");
    await fs.writeFile(file, Buffer.alloc(size, 7));
    const ranges: string[] = [];
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url.includes("login.microsoftonline")) return tokenResponse();
      if (url.includes("createUploadSession")) return json({ uploadUrl: "https://upload.example/s" });
      if (init?.method === "PUT") {
        const headers = init.headers as Record<string, string>;
        ranges.push(headers["content-range"]);
        expect((init.body as Uint8Array).byteLength).toBe(Number(headers["content-length"]));
        expect(Number(headers["content-length"])).toBeLessThanOrEqual(ONEDRIVE_CHUNK_BYTES);
        return new Response(null, { status: ranges.length < 3 ? 202 : 201 });
      }
      throw new Error(`unexpected ${url}`);
    });
    const adapter = await adapterFor(onedrive);
    await adapter.put({ key: "acme/acme-1.files.tar.gz", filePath: file, bytes: size });
    expect(ranges).toEqual([
      `bytes 0-${ONEDRIVE_CHUNK_BYTES - 1}/${size}`,
      `bytes ${ONEDRIVE_CHUNK_BYTES}-${ONEDRIVE_CHUNK_BYTES * 2 - 1}/${size}`,
      `bytes ${ONEDRIVE_CHUNK_BYTES * 2}-${size - 1}/${size}`
    ]);
  });

  it("OneDrive stops at the first refused chunk", async () => {
    const file = path.join(work, "x.tar.gz");
    await fs.writeFile(file, Buffer.alloc(ONEDRIVE_CHUNK_BYTES + 10, 1));
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url.includes("login.microsoftonline")) return tokenResponse();
      if (url.includes("createUploadSession")) return json({ uploadUrl: "https://upload.example/s" });
      if (init?.method === "PUT") return new Response(null, { status: 416 });
      throw new Error(`unexpected ${url}`);
    });
    const adapter = await adapterFor(onedrive);
    await expect(adapter.put({ key: "k.files.tar.gz", filePath: file, bytes: ONEDRIVE_CHUNK_BYTES + 10 })).rejects.toThrow(/416/);
  });
});
