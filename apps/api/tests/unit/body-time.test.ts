/** middleware/body-time.ts: real connections to a real server, with short times. */
import http from "node:http";
import net, { type AddressInfo } from "node:net";
import { EventEmitter } from "node:events";
import { afterEach, describe, expect, it, vi } from "vitest";
import { allowLongBody, limitBodyTime, LONG_BODY, throwRestAway } from "../../src/middleware/body-time.js";

let server: http.Server | undefined;
afterEach(async () => {
  vi.useRealTimers();
  server?.closeAllConnections();
  await new Promise((done) => (server ? server.close(done) : done(null)));
  server = undefined;
});

const listen = async (usualMs: number, handler: http.RequestListener) => {
  server = http.createServer(handler);
  limitBodyTime(server, usualMs);
  await new Promise<void>((done) => server!.listen(0, "127.0.0.1", done));
  return (server.address() as AddressInfo).port;
};
const open = (usualMs: number, long?: typeof LONG_BODY) =>
  listen(usualMs, (req, res) => {
    if (long && req.url === "/long") allowLongBody(req, long);
    req.on("error", () => undefined).on("end", () => setTimeout(() => res.end("done"), req.url === "/slow-answer" ? usualMs * 2 : 0)).resume();
  });
/** Announces 1000 bytes and sends `each` of them every 20 ms. */
const slowly = async (port: number, path: string, each: number, more = "Connection: close\r\n"): Promise<string> =>
  new Promise((done) => {
    let [answer, sent] = ["", 0];
    const socket = net.connect(port, "127.0.0.1", () => socket.write(`POST ${path} HTTP/1.1\r\nHost: x\r\nContent-Length: 1000\r\n${more}\r\n`));
    const timer = setInterval(() => {
      const now = Math.min(each, 1000 - sent);
      if (now > 0) socket.write("x".repeat(now));
      sent += now;
    }, 20);
    socket.on("data", (d) => (answer += d)).on("error", () => undefined).on("close", () => { clearInterval(timer); done(answer.split("\r\n")[0]!); });
  });

describe("a body that comes slowly", () => {
  it("is cut off at the usual time, as before, and headers keep their own minute", async () => {
    const port = await open(150);
    expect([server!.headersTimeout, server!.requestTimeout > LONG_BODY.longestMs]).toEqual([60_000, true]);
    expect(await slowly(port, "/", 10)).toBe("HTTP/1.1 408 Request Timeout");
  });
  it("gets more time only where a route gave it", async () => {
    const port = await open(150, { longestMs: 10_000, lookMs: 100, leastBytes: 10, freeMs: 0 });
    expect(await slowly(port, "/long", 20)).toBe("HTTP/1.1 200 OK");
    expect(await slowly(port, "/other", 10)).toBe("HTTP/1.1 408 Request Timeout");
  });
  it("is cut off there too when almost nothing comes, and at the longest time", async () => {
    expect(await slowly(await open(10_000, { longestMs: 10_000, lookMs: 100, leastBytes: 500, freeMs: 0 }), "/long", 1)).toBe("HTTP/1.1 408 Request Timeout");
    await new Promise((done) => server!.close(done));
    expect(await slowly(await open(10_000, { longestMs: 250, lookMs: 50, leastBytes: 1, freeMs: 0 }), "/long", 5)).toBe("HTTP/1.1 408 Request Timeout");
  });
  it("may be as slow as it likes at first: a small picture over a bad line arrives", async () => {
    expect(await slowly(await open(150, { longestMs: 10_000, lookMs: 50, leastBytes: 1000, freeMs: 5_000 }), "/long", 50)).toBe("HTTP/1.1 200 OK");
  });
  it("is no way around it with an expectation nobody knows, and the known one works", async () => {
    const port = await open(3_000);
    const began = Date.now();
    expect(await slowly(port, "/", 1, "Expect: bogus\r\n")).toBe("HTTP/1.1 417 Expectation Failed");
    expect(Date.now() - began).toBeLessThan(1_500);
    expect(await slowly(port, "/", 1000, "Connection: close\r\nExpect: 100-continue\r\n")).toBe("HTTP/1.1 100 Continue");
  });
  it("leaves no timer behind when the client is gone before, or is cut off", () => {
    vi.useFakeTimers();
    const request = (destroyed: boolean) => Object.assign(new EventEmitter(), { destroyed, complete: false, headers: {}, socket: { bytesRead: 0, writable: true, write: vi.fn(), destroySoon: vi.fn() } });
    allowLongBody(request(true) as unknown as http.IncomingMessage);
    expect(vi.getTimerCount()).toBe(0);
    const slow = request(false);
    allowLongBody(slow as unknown as http.IncomingMessage, { longestMs: 1000, lookMs: 100, leastBytes: 1, freeMs: 0 });
    vi.advanceTimersByTime(100);
    expect(slow.socket.destroySoon).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });
  it("counts only until it is here: an answer may take longer", async () => {
    expect(await slowly(await open(150), "/slow-answer", 1000)).toBe("HTTP/1.1 200 OK");
  });
});

describe("the rest of a body nobody wants", () => {
  const refuse = (waitMs: number, lingerMs: number) =>
    listen(60_000, (req, res) => {
      req.on("error", () => undefined);
      throwRestAway(req, res, { waitMs, lingerMs }).then(() => res.writeHead(415).end("no"), () => undefined);
    });
  it("is taken in first when it comes soon, and the line stays open", async () => {
    const port = await refuse(5_000, 50);
    const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });
    const ask = () => new Promise<[number | undefined, boolean]>((done, fail) => {
      const req = http.request({ port, method: "POST", agent }, (res) => void res.resume().on("end", () => done([res.statusCode, req.reusedSocket])));
      req.on("error", fail).end(Buffer.alloc(3_000_000));
    });
    expect(await ask()).toEqual([415, false]);
    await new Promise((done) => setTimeout(done, 200));
    expect(await ask()).toEqual([415, true]);
    agent.destroy();
  });
  it("is cut off after the answer when it trickles, and the answer arrives", async () => {
    const began = Date.now();
    const port = await refuse(100, 200);
    const answer = await new Promise<string>((done) => {
      let text = "";
      const socket = net.connect(port, "127.0.0.1", () => socket.write("POST / HTTP/1.1\r\nHost: x\r\nContent-Length: 100000000\r\n\r\n"));
      const timer = setInterval(() => { if (!socket.connecting) socket.write(Buffer.alloc(50_000)); }, 10);
      socket.on("data", (d) => (text += d)).on("error", () => undefined).on("close", () => { clearInterval(timer); done(text); });
    });
    expect(answer).toMatch(/^HTTP\/1\.1 415 /);
    expect(Date.now() - began).toBeLessThan(3_000);
  });
});
