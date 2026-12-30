/**
 * The separate address for course packages (scorm-origin.ts), and nothing else. Mounted in app.ts BEFORE everything: helmet, CORS, cookies,
 * the access log and every route of the app. A request to that address always ends here, so no page or API of the app can be reached on it,
 * and a package has nothing there but its own files and one place to report to. No cookie is read or set.
 *
 *   GET  /p/<ticket>/              the page around the package (scorm-player.ts), player.js and player.css beside it
 *   GET  /p/<ticket>/c/<path>      a file of the package, unpacked in memory
 *   POST /p/<ticket>/commit        what it reports (scorm.ts: a claim, never trusted)
 *
 * The ticket is asked on every request (learn.ts#ticketFile): the module, the account, the role, the lesson, the record. Another
 * workspace, person, lesson or file is another ticket.
 */
import express, { Router, type Request, type RequestHandler, type Response } from "express";
import rateLimit from "express-rate-limit";
import { env } from "../../config/env.js";
import { prisma } from "../../config/prisma.js";
import { withOrgTenant } from "../../config/with-org-tenant.js";
import { errorCodeOf } from "../../utils/error-code.js";
import { ticketFile } from "./learn.js";
import { rangeOf, readLearningBytes } from "./learning-files.js";
import { commitScorm, scormReview, scormState } from "./scorm.js";
import { scormOrigin } from "./scorm-origin.js";
import { learnerOf, PLAYER_CSS, PLAYER_JS, playerPage } from "./scorm-player.js";
import { findScormEntry, openScormEntry, type ScormEntry } from "./scorm-zip.js";
import { readLearningTicket, type LearningTicket } from "./tickets.js";

const REQUESTS_PER_MINUTE = 1200;

/* ---------- What a file of a package is ---------- */

const TYPES: Record<string, string> = {
  html: "text/html; charset=utf-8", htm: "text/html; charset=utf-8", xhtml: "application/xhtml+xml", js: "text/javascript; charset=utf-8", mjs: "text/javascript; charset=utf-8", css: "text/css; charset=utf-8",
  json: "application/json", xml: "text/xml", txt: "text/plain; charset=utf-8", vtt: "text/vtt; charset=utf-8", svg: "image/svg+xml", png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif",
  webp: "image/webp", ico: "image/x-icon", bmp: "image/bmp", mp4: "video/mp4", m4v: "video/mp4", webm: "video/webm", mp3: "audio/mpeg", m4a: "audio/mp4", ogg: "audio/ogg", wav: "audio/wav",
  woff: "font/woff", woff2: "font/woff2", ttf: "font/ttf", otf: "font/otf", pdf: "application/pdf", wasm: "application/wasm"
};
export const scormTypeOf = (name: string): string => TYPES[/\.([a-z0-9]{1,5})$/i.exec(name)?.[1]!.toLowerCase() ?? ""] ?? "application/octet-stream";

/** Everything from this address and to this address. Shown only inside the app that opened it. */
const policy = (app: string, scripts: string) =>
  `default-src 'self' data: blob:; script-src ${scripts}; style-src 'self' 'unsafe-inline'; connect-src 'self' data: blob:; object-src 'none'; base-uri 'self'; form-action 'none'; worker-src 'none'; frame-src 'self' data: blob:; frame-ancestors 'self' ${app}`;
const PLAYER_SCRIPTS = "'self'";
/** Course tools write inline scripts and build code at run time. That is why this address is not the app's. */
const PACKAGE_SCRIPTS = "'self' 'unsafe-inline' 'unsafe-eval' data: blob:";

/* ---------- Requests ---------- */

const locals = (res: Response) => res.locals as { ticket: LearningTicket };
const gone = (res: Response, status = 404) => {
  res.status(status).type("text/plain").send(status === 404 ? "This page is not available. Close it and open the lesson again." : "Too many requests. Wait a moment, then open the lesson again.");
};

const headers: RequestHandler = (req, res, next) => {
  res.removeHeader("X-Powered-By");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("Cache-Control", "private, no-store");
  res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=(), payment=(), usb=()");
  res.setHeader("X-Robots-Tag", "noindex");
  // A service worker would stay behind and see the requests of every other package.
  if (req.headers["service-worker"] !== undefined) return gone(res);
  next();
};
const withTicket: RequestHandler = (req, res, next) => {
  const ticket = readLearningTicket(req.params.ticket, "PACKAGE");
  if (!ticket) return gone(res);
  locals(res).ticket = ticket;
  res.setHeader("Content-Security-Policy", policy(ticket.app!, PLAYER_SCRIPTS));
  next();
};
const limit = rateLimit({
  windowMs: 60_000,
  limit: REQUESTS_PER_MINUTE,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (_req, res) => `${locals(res as Response).ticket.org}:${locals(res as Response).ticket.user}`,
  handler: (_req, res) => gone(res, 429)
});

type Package = { id: string; launch: string; entries: ScormEntry[] };
/** The list of a package never changes. A few are kept, so that a page with a hundred pictures reads it once. */
const KEPT = 20;
const kept = new Map<string, Package>();
async function packageOf(org: string, id: string): Promise<Package | null> {
  const key = `${org}:${id}`;
  const known = kept.get(key);
  if (known) return known;
  const row = await prisma.hrLearningPackage.findUnique({ where: { id } });
  if (!row) return null;
  const found = { id, launch: row.launch, entries: row.entries as unknown as ScormEntry[] };
  if (kept.size >= KEPT) kept.delete(kept.keys().next().value!);
  kept.set(key, found);
  return found;
}

/** Inside the ticket's workspace, and only while the person may still see the lesson. */
const serve = (work: (req: Request, res: Response, ticket: LearningTicket, pack: Package) => Promise<void>): RequestHandler => async (req, res) => {
  const { ticket } = locals(res);
  try {
    await withOrgTenant(
      ticket.slug,
      async () => {
        const file = await ticketFile(ticket);
        const pack = file?.kind === "PACKAGE" ? await packageOf(ticket.org, file.id) : null;
        if (pack) await work(req, res, ticket, pack);
        else gone(res);
      },
      undefined,
      { workingOnly: true }
    );
  } catch (error) {
    // The address holds a ticket, so it is in no log.
    const status = (error as { statusCode?: number }).statusCode ?? ((error as { name?: string }).name === "ZodError" ? 400 : 500);
    if (status >= 500) console.error(`[hr-learning] a package request failed: ${errorCodeOf(error)}`);
    if (res.headersSent) res.destroy();
    else gone(res);
  }
};

const page = serve(async (_req, res, ticket, pack) => {
  const [saved, review] = await Promise.all([scormState(ticket), scormReview(ticket)]);
  res.type("html").send(playerPage({ launch: pack.launch, app: ticket.app!, learner: learnerOf(ticket.org, ticket.user, ticket.lesson), saved, review }));
});
const content = serve(async (req, res, ticket, pack) => {
  const name = ([] as string[]).concat((req.params as unknown as { path: string | string[] }).path).join("/");
  const entry = findScormEntry(pack.entries, name);
  if (!entry) return gone(res);
  const [, , offset, packed, size] = entry;
  const range = rangeOf(req.headers.range, size);
  res.setHeader("Content-Security-Policy", policy(ticket.app!, PACKAGE_SCRIPTS));
  res.setHeader("Accept-Ranges", "bytes");
  res.setHeader("Content-Type", scormTypeOf(entry[0]));
  if (range === "BAD") {
    res.setHeader("Content-Range", `bytes */${size}`);
    res.status(416).end();
    return;
  }
  const { start, end } = range ?? { start: 0, end: size };
  if (range) res.status(206).setHeader("Content-Range", `bytes ${start}-${end - 1}/${size}`);
  res.setHeader("Content-Length", String(end - start));
  if (req.method === "HEAD") {
    res.end();
    return;
  }
  const bytes = await openScormEntry(entry, await readLearningBytes(pack.id, offset, offset + packed));
  res.end(bytes.subarray(start, end));
});
const commit = serve(async (req, res, ticket) => {
  res.json({ done: await commitScorm(ticket, req.body) });
});

const pages = Router({ caseSensitive: true });
pages.use(headers);
pages.use("/p/:ticket", withTicket, limit);
pages.get("/p/:ticket/player.js", (_req, res) => {
  res.type("text/javascript").send(PLAYER_JS);
});
pages.get("/p/:ticket/player.css", (_req, res) => {
  res.type("text/css").send(PLAYER_CSS);
});
pages.get("/p/:ticket/c/*path", content);
pages.post("/p/:ticket/commit", express.json({ limit: "300kb", strict: true }), commit);
pages.get("/p/:ticket/", page);
pages.use((_req: Request, res: Response) => gone(res));
pages.use(((_error, _req, res, _next) => gone(res)) as express.ErrorRequestHandler);

const nameOf = (host: string | undefined) => host?.replace(/:\d+$/, "").toLowerCase();
/**
 * Both the address the browser used and the one a proxy passes on: a program on the separate address can add the second to its own requests,
 * and must not reach the app that way.
 */
export const scormHost: RequestHandler = (req, res, next) => {
  if (env.LEARNING_SCORM_ORIGIN === "") return next();
  const found = scormOrigin();
  if ("problem" in found) return next();
  const own = found.url.hostname.toLowerCase();
  if (nameOf(req.headers.host) !== own && req.hostname?.toLowerCase() !== own) return next();
  pages(req, res, () => gone(res));
};
