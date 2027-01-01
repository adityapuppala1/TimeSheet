/**
 * HOW LONG A BODY MAY TAKE TO ARRIVE. Node has one limit for the whole server (`requestTimeout`, 5 minutes), which ends a large upload over a slow
 * line. Raised for everybody, it would let anybody hold connections open with bodies that never end. So the server's own limit is only the last
 * resort, every request has the 5 minutes as before (counted from its headers), and a route that has checked who asks gives its request more.
 * `headersTimeout` is not touched: headers still have a minute.
 */
import type { IncomingMessage, Server, ServerResponse } from "node:http";

const MINUTE = 60_000;
export const USUAL_BODY_MS = 5 * MINUTE;
/** After `freeMs`, which everybody has, `leastBytes` in every `lookMs`: until then a small picture may come as slowly as it likes. */
export const LONG_BODY = { longestMs: 30 * MINUTE, freeMs: USUAL_BODY_MS, lookMs: 2 * MINUTE, leastBytes: 512 * 1024 };

const timers = new WeakMap<IncomingMessage, NodeJS.Timeout>();
const hasBody = ({ headers }: IncomingMessage): boolean => headers["transfer-encoding"] !== undefined || Number(headers["content-length"] ?? 0) > 0;

/** As Node does it: an answer if none has begun, and the connection ends. */
function cut(req: IncomingMessage & { res?: { headersSent: boolean } }): void {
  clearInterval(timers.get(req));
  if (req.res?.headersSent !== true && req.socket.writable) req.socket.write("HTTP/1.1 408 Request Timeout\r\nConnection: close\r\n\r\n");
  req.socket.destroySoon();
}
function watch(req: IncomingMessage, timer: NodeJS.Timeout): void {
  clearInterval(timers.get(req));
  if (!timers.has(req)) req.once("close", () => clearInterval(timers.get(req)));
  timers.set(req, timer.unref());
}

export function limitBodyTime(server: Server, usualMs = USUAL_BODY_MS): void {
  server.requestTimeout = LONG_BODY.longestMs + MINUTE;
  server.prependListener("request", (req: IncomingMessage) => {
    if (hasBody(req)) watch(req, setTimeout(() => { if (!req.complete) cut(req); }, usualMs));
  });
  // Node answers an expectation it does not know by itself, without a "request", so without the limit above. "100-continue" does not come here.
  server.on("checkExpectation", (_req: IncomingMessage, res: ServerResponse) => { res.writeHead(417, { Connection: "close" }).end(); });
}

/** Only after it is certain who asks and that they may: until then the usual limit counts. */
export function allowLongBody(req: IncomingMessage, { longestMs, freeMs, lookMs, leastBytes } = LONG_BODY): void {
  // Gone already: no "close" would come that ends the timer.
  if (req.destroyed) return;
  const began = Date.now();
  let before = req.socket.bytesRead;
  const look = () => {
    const now = req.socket.bytesRead;
    const passed = Date.now() - began;
    if (req.complete) clearInterval(timers.get(req));
    else if (passed >= longestMs || (passed > freeMs && now - before < leastBytes)) cut(req);
    before = now;
  };
  watch(req, setInterval(look, lookMs));
}

export const REST = { waitMs: 30_000, lingerMs: 2_000 };
/**
 * For a body that was refused before it was read to the end. The answer waits for the rest, as one in between can break the connection and never arrive,
 * but not for longer than `waitMs`. What is still not here then is given up: shortly after the answer, so that the client can read it, the connection ends.
 */
export async function throwRestAway(req: IncomingMessage, res: ServerResponse, { waitMs, lingerMs } = REST): Promise<void> {
  if (req.readableEnded || req.destroyed) return;
  await new Promise<void>((resolve) => {
    const late = setTimeout(resolve, waitMs);
    const done = () => {
      clearTimeout(late);
      resolve();
    };
    for (const event of ["end", "close", "error"]) req.once(event, done);
    req.resume();
  });
  if (req.complete || req.destroyed) return;
  res.once("finish", () => setTimeout(() => { if (!req.complete) req.socket.destroy(); }, lingerMs).unref());
}
