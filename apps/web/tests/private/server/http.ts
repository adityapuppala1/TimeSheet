/** Serves the built pages with the headers of the product's own nginx template, and the made-up server under /api. */
import { randomInt } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { createServer, request as ask, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { extname, join, resolve } from "node:path";
import { PostOffice } from "./post-office.ts";
import { PrivateApi } from "./private-api.ts";

const TEMPLATE = resolve(import.meta.dirname, "../../../nginx.conf.template");
const TYPES: Record<string, string> = { ".html": "text/html", ".js": "application/javascript", ".wasm": "application/wasm", ".css": "text/css", ".svg": "image/svg+xml", ".json": "application/json" };
/** Any free port may be one that browsers refuse (6000, for example). They are all below this, and so are those of a running TimeSphere. */
const FIRST_PORT = 20_000;
const listens = (server: Server) =>
  new Promise<boolean>((done) => {
    const taken = () => done(false);
    server.once("error", taken);
    server.listen(randomInt(FIRST_PORT, 60_000), "127.0.0.1", () => {
      server.off("error", taken);
      done(true);
    });
  });

/** Every `add_header` of `location /`, with the variables empty as in a normal installation. */
export function headersOfTheProduct() {
  const page = readFileSync(TEMPLATE, "utf8").split("location / {")[1];
  return Object.fromEntries([...page.matchAll(/^\s*add_header (\S+) "([^"]*)" always;/gm)].map(([, name, value]) => [name, value.replace(/\$\{\w+\}/g, "")]));
}

/** Hands everything under /api on to a real server, the live connection too. */
function handOn(real: string, request: IncomingMessage, response: ServerResponse) {
  const on = ask(new URL(request.url!, real), { method: request.method, headers: { ...request.headers, origin: "http://localhost:5173", host: "localhost" } }, (answer) => {
    response.writeHead(answer.statusCode!, answer.headers);
    answer.pipe(response);
  });
  on.on("error", () => response.destroy());
  response.on("close", () => on.destroy());
  request.pipe(on);
}

/** `real`: the address of a real server that answers instead of the made-up one. */
export async function serve(dist = join(import.meta.dirname, "../dist/pages"), real?: string) {
  const office = new PostOffice();
  const api = new PrivateApi(office);
  const pageHeaders = headersOfTheProduct();
  const loaded: { path: string; bytes: number }[] = [];
  /** The product's own routes, and a new token for whoever has one. */
  const product = async (request: IncomingMessage, response: ServerResponse) => {
    const parts: Buffer[] = [];
    for await (const part of request) parts.push(part as Buffer);
    const { sub, browser } = JSON.parse(Buffer.from(String(request.headers.authorization ?? request.headers.cookie).split(".")[1] ?? "", "base64").toString() || "{}");
    const answer = await api.handle({ who: sub, browser, method: request.method!, path: request.url!.slice("/api/buddy/private".length), body: JSON.parse(Buffer.concat(parts).toString() || "{}") });
    if (answer) response.writeHead(answer.status, { "content-type": "application/json", "cache-control": "no-store" }).end(JSON.stringify(answer.body));
  };
  const server = createServer(async (request, response) => {
    const path = request.url!.split("?")[0];
    if (real && path.startsWith("/api/")) return handOn(real, request, response);
    if (path === "/api/auth/refresh") {
      // The cookie is the token, so that the next one is the same person's.
      response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ accessToken: /session=([^;]*)/.exec(String(request.headers.cookie))?.[1] }));
      return;
    }
    if (path.startsWith("/api/buddy/private")) {
      await product(request, response).catch((error: unknown) => response.writeHead(500, { "content-type": "application/json" }).end(JSON.stringify({ code: "BROKEN", message: String(error) })));
      return;
    }
    if (path.startsWith("/api/")) {
      const parts: Buffer[] = [];
      for await (const part of request) parts.push(part as Buffer);
      try {
        const answer = office.handle(path.slice(4), String(request.headers["x-user"]), String(request.headers["x-device"]), JSON.parse(Buffer.concat(parts).toString() || "{}"));
        response.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" }).end(JSON.stringify(answer));
      } catch (error) {
        response.writeHead(500).end(String(error));
      }
      return;
    }
    // A page of the product is its index.html, as in the nginx template.
    const file = join(dist, extname(path) ? path : "index.html");
    if (path.includes("..") || !existsSync(file)) {
      response.writeHead(404).end();
      return;
    }
    const packed = existsSync(`${file}.gz`) && String(request.headers["accept-encoding"]).includes("gzip");
    const body = readFileSync(packed ? `${file}.gz` : file);
    loaded.push({ path, bytes: body.length });
    const headers = path.startsWith("/assets/") ? { "Cache-Control": "public, max-age=31536000, immutable", "X-Content-Type-Options": "nosniff" } : pageHeaders;
    response.writeHead(200, { ...headers, "content-type": TYPES[extname(file)] ?? "application/octet-stream", ...(packed ? { "content-encoding": "gzip" } : {}) }).end(body);
  });
  while (!(await listens(server))) continue;
  return {
    office,
    api,
    loaded,
    pageHeaders,
    origin: `http://localhost:${(server.address() as AddressInfo).port}`,
    stop: () =>
      new Promise((closed) => {
        server.closeAllConnections();
        server.close(closed);
      })
  };
}
