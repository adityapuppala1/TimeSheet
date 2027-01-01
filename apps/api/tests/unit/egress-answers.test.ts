/**
 * What `egressFetch` makes of an answer, with real sockets: broken packing, answers that never come, limits and aborts.
 * An error outside the promise would end the server (server.ts), so every test here also fails on one of those.
 */
import { createServer, type RequestListener, type Server } from "node:http";
import { createServer as createRawServer, type AddressInfo, type Server as RawServer, type Socket } from "node:net";
import dns from "node:dns";
import { brotliCompressSync, deflateRawSync, deflateSync, gzipSync } from "node:zlib";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { env } from "../../src/config/env.js";
import { appVersion } from "../../src/config/version.js";
import { egressFetch, fetchThrough, isBlockedAddress } from "../../src/utils/egress.js";

const servers: Array<Server | RawServer> = [];
const sockets = new Set<Socket>();
async function listening(server: Server | RawServer): Promise<string> {
  servers.push(server);
  server.on("connection", (socket: Socket) => {
    sockets.add(socket);
    socket.on("error", () => undefined).on("close", () => sockets.delete(socket));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
}
const serve = (listener: RequestListener) => listening(createServer(listener));
/** Writes these bytes as they are to whoever asks. */
const serveRaw = (answer: string) => listening(createRawServer((socket) => socket.once("data", () => socket.write(answer, "latin1"))));
const call = (url: string, init?: RequestInit, idleMs?: number) => fetchThrough(dns.lookup as never, idleMs)(url, init);
const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));

const stray: unknown[] = [];
const caught = (error: unknown) => stray.push(error);
let others: NodeJS.UncaughtExceptionListener[] = [];
beforeEach(() => {
  stray.length = 0;
  others = process.listeners("uncaughtException");
  process.removeAllListeners("uncaughtException");
  process.on("uncaughtException", caught);
  process.on("unhandledRejection", caught);
});
afterEach(async () => {
  await pause(30);
  process.removeAllListeners("uncaughtException");
  others.forEach((listener) => process.on("uncaughtException", listener));
  process.off("unhandledRejection", caught);
  vi.restoreAllMocks();
  expect(stray).toEqual([]);
});
afterAll(() => {
  sockets.forEach((socket) => socket.destroy());
  servers.forEach((server) => server.close());
});

const LONG = Array.from({ length: 20_000 }, (_, i) => `line ${i * 7919}`).join("\n");
const PACK = { gzip: gzipSync, deflate: deflateSync, br: brotliCompressSync };

describe.each(Object.keys(PACK) as Array<keyof typeof PACK>)("a broken %s answer", (encoding) => {
  const packed = PACK[encoding](LONG);
  const bodies = { empty: Buffer.alloc(0), truncated: packed.subarray(0, packed.length / 2), garbage: Buffer.alloc(500, 0xff) };
  const cases = (Object.keys(bodies) as Array<keyof typeof bodies>).flatMap((body) => [200, 500].map((status) => ({ body, status })));

  it.each(cases)("$body, status $status: read, unread or cancelled, it never ends the server", async ({ body, status }) => {
    const url = await serve((_req, res) => res.writeHead(status, { "content-encoding": encoding }).end(bodies[body]));
    const text = await call(url).then((answer) => answer.text()).catch((error: unknown) => error);
    if (body === "empty") expect(text).toBe("");
    if (body === "truncated") expect(LONG.startsWith(text as string) && (text as string).length > 1_000).toBe(true);
    if (body === "garbage") expect(text).toBeInstanceOf(Error);
    expect((await call(url)).status).toBe(status);
    await pause(30);
    await (await call(url)).body?.cancel().catch(() => undefined);
  });
});

describe("the packing of an answer", () => {
  const answering = (encoding: string, body: Buffer) => serve((_req, res) => res.writeHead(200, { "content-encoding": encoding }).end(body));

  it("is undone from the last to the first", async () => {
    expect(await (await call(await answering("gzip, br", brotliCompressSync(gzipSync(LONG))))).text()).toBe(LONG);
    expect(await (await call(await answering("identity, GZIP", gzipSync(LONG)))).text()).toBe(LONG);
  });
  it("deflate comes with and without its header, in one piece or many", async () => {
    for (const packed of [deflateSync(LONG), deflateRawSync(LONG)]) {
      expect(await (await call(await answering("deflate", packed))).text()).toBe(LONG);
      const slow = await serve(async (_req, res) => {
        res.writeHead(200, { "content-encoding": "deflate" });
        for (const part of [packed.subarray(0, 1), packed.subarray(1, 900), packed.subarray(900)]) {
          res.write(part);
          await pause(5);
        }
        res.end();
      });
      expect(await (await call(slow)).text()).toBe(LONG);
    }
  });
  it("one we don't know is left as it is", async () => {
    for (const name of ["zstd", "constructor", "gzip, zstd"]) expect(await (await call(await answering(name, Buffer.from("as is")))).text()).toBe("as is");
  });
  it("is not asked for, whatever the caller says, and the call says who we are", async () => {
    const url = await serve((req, res) => res.end(JSON.stringify([req.headers["accept-encoding"], req.headers["user-agent"]])));
    expect(await (await call(url, { headers: { "accept-encoding": "zstd" } })).json()).toEqual(["identity", `TimeSphere/${appVersion.version}`]);
    expect(await (await call(url, { headers: { "user-agent": "mine" } })).json()).toEqual(["identity", "mine"]);
  });
  it.each([["HEAD", 200], ["GET", 204], ["GET", 304]])("%s with %i has no body to undo", async (method, status) => {
    const url = await serve((_req, res) => res.writeHead(status, { "content-encoding": "gzip" }).end());
    const answer = await call(url, { method });
    expect([answer.status, answer.body]).toEqual([status, null]);
  });
});

describe("an answer that is none", () => {
  it.each(["HTTP/1.1 101 Switching Protocols\r\n\r\n", "HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n"])("101 is refused (%j)", async (answer) => {
    await expect(call(await serveRaw(answer))).rejects.toThrow(/without an answer|status 101/);
  });
  it("neither is a closed connection", async () => {
    const url = await listening(createRawServer((socket) => socket.once("data", () => socket.end())));
    await expect(call(url)).rejects.toThrow();
  });
  it.each([600, 999])("nor the status %i", async (status) => {
    await expect(call(await serveRaw(`HTTP/1.1 ${status} Odd\r\nContent-Encoding: gzip\r\nContent-Length: 2\r\n\r\nxx`))).rejects.toThrow(/status/);
  });
  it("odd words beside the status are dropped, and the answer knows its address", async () => {
    const url = await serveRaw("HTTP/1.1 200 a\x01b\r\nContent-Length: 2\r\n\r\nok");
    const answer = await call(`${url}x?y=1#part`);
    expect([answer.status, answer.statusText, answer.url, await answer.text()]).toEqual([200, "", `${url}x?y=1`, "ok"]);
  });
});

describe("limits", () => {
  it("a server that says nothing, or stops in the middle, is left after the idle time", async () => {
    const silent = await serve(() => undefined);
    await expect(call(silent, {}, 100)).rejects.toMatchObject({ code: "ETIMEDOUT" });
    for (const headers of [{}, { "content-encoding": "gzip" }]) {
      const half = await serve((_req, res) => { res.writeHead(200, headers).write(gzipSync(LONG).subarray(0, 500)); });
      await expect((await call(half, {}, 100)).text()).rejects.toMatchObject({ code: "ETIMEDOUT" });
    }
    await vi.waitFor(() => expect(sockets.size).toBe(0));
  });
  it("a slow one that keeps going is not", async () => {
    const url = await serve(async (_req, res) => {
      for (let i = 0; i < 6; i += 1) {
        res.write("x");
        await pause(60);
      }
      res.end();
    });
    expect(await (await call(url, {}, 200)).text()).toBe("xxxxxx");
  });
  it.each(["identity", "gzip"])("an abort gives its own reason, before the answer and in its middle (%s)", async (encoding) => {
    const url = await serve((req, res) => {
      if (req.url === "/half") res.writeHead(200, { "content-encoding": encoding }).write(encoding === "gzip" ? gzipSync(LONG).subarray(0, 500) : "half");
    });
    const reason = new Error("enough");
    await expect(call(url, { signal: AbortSignal.abort(reason) })).rejects.toBe(reason);
    await expect(call(url, { signal: AbortSignal.timeout(50) })).rejects.toMatchObject({ name: "TimeoutError" });
    for (const [given, expected] of [[undefined, { name: "AbortError" }], [reason, { message: "enough" }]] as const) {
      const control = new AbortController();
      const answer = await call(`${url}half`, { signal: control.signal });
      const text = answer.text();
      setTimeout(() => control.abort(given), 30);
      await expect(text).rejects.toMatchObject(expected);
    }
    await vi.waitFor(() => expect(sockets.size).toBe(0));
  });
  it.each(["identity", "gzip"])("a cancelled body closes the connection (%s)", async (encoding) => {
    const big = encoding === "gzip" ? gzipSync(Buffer.from(LONG.repeat(10))) : Buffer.alloc(5_000_000);
    const url = await serve((_req, res) => { res.writeHead(200, { "content-encoding": encoding }).write(big); });
    await (await call(url)).body?.cancel();
    await vi.waitFor(() => expect(sockets.size).toBe(0));
  });
});

it("where private addresses are allowed it follows no redirect either", async () => {
  expect(env.NODE_ENV).not.toBe("production");
  const url = await serve((_req, res) => res.writeHead(307, { location: "/elsewhere" }).end());
  expect((await egressFetch(url)).status).toBe(307);
});

describe("addresses that carry another one", () => {
  it.each(["2002:7f00:1::", "2002:a9fe:a9fe::1", "2001:0:4136:e378:8000:63bf:3fff:fdd2", "2001::1", "::7f00:1", "::10.0.0.1", "::ffff:0:127.0.0.1", "0:0:0:0:0:ffff:7f00:1", "64:ff9b::7f00:1", "ff02::1", "ff0e::1", "fec0::1", "fe80::1%eth0", "168.63.129.16", "192.88.99.1"])("%s is blocked", (address) => {
    expect(isBlockedAddress(address)).toBe(true);
  });
  it.each(["2001:4860:4860::8888", "2003::1", "2a00:1450:4001:80e::200e", "168.63.129.17", "192.88.98.1"])("%s is not", (address) => {
    expect(isBlockedAddress(address)).toBe(false);
  });
});
