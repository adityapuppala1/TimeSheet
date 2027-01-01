/**
 * WHAT: the one place that decides whether this server is allowed to make an HTTP request to a
 * URL somebody configured. Three parts: the format check (`egressUrlProblem`, synchronous — used by
 * the Zod schemas so a bad value is refused at SAVE time with a message that says why); the check
 * before a call (`assertPublicEgressTarget`, async, resolves DNS — the readable refusal); and the
 * call itself (`egressFetch`), which connects only to an address it has checked.
 *
 * WHY IT EXISTS: four features let an admin type a URL that the API then fetches — outbound
 * webhooks (services/webhook-dispatch.service.ts), the Google Chat incoming webhook
 * (services/chat-outbound.service.ts), the Bot Framework reply endpoint, and the BYOK
 * OpenAI-compatible `baseUrl` (services/ai.service.ts). Before this file, all four accepted
 * anything `new URL()` parses. That is server-side request forgery: the API sits inside the
 * deployment's trusted network, so `http://169.254.169.254/latest/meta-data/iam/...`,
 * `http://127.0.0.1:3306`, or an internal admin panel are all reachable from it and from
 * nowhere the caller could otherwise get to.
 *
 * The reason it mattered here rather than being theoretical: a tenant SUPER_ADMIN is a CUSTOMER
 * in the SaaS deployment (controllers/platform-admin.controller.ts is the operator's console,
 * not this one), and two of those four surfaces hand the result back:
 * `POST /settings/ai/available-models` returns the remote body or its error message, and the
 * webhook test/retry routes return `http_<status>` — which turns a blind request into an
 * internal port scanner with a readable oracle.
 *
 * -- WHY DNS IS RESOLVED HERE AND NOT LEFT TO `fetch` ----------------------------------------
 *
 * Checking the hostname's TEXT is not a control: `internal.attacker.com` with an A record of
 * 127.0.0.1 passes every string test there is. So the host is resolved and EVERY returned
 * address must be public — a name that resolves to both a public and a private address is
 * refused, because which one `fetch` picks is not ours to decide.
 *
 * -- WHY THE CALL GOES THROUGH `egressFetch` AND NOT `fetch` ----------------------------------
 *
 * `fetch` resolves the name again by itself. A name whose record changes between the check and the
 * connection (DNS rebinding) passed the check as a public address and was then connected to on
 * 127.0.0.1. `egressFetch` closes that: the lookup of the connection itself is the check, and the
 * address it answers is the one the socket goes to, so there is no second answer to differ. TLS is
 * still checked against the NAME. It never follows a redirect, because that is a call to an address
 * nobody checked: a caller that wants to follow one does so itself, hop by hop.
 *
 * Built on node:http(s) and not on an undici Agent: undici is only in the tree through a
 * development dependency, and Node does not export the copy inside its own `fetch`.
 *
 * -- WHY THE ESCAPE HATCH EXISTS AND WHY IT IS OFF BY DEFAULT --------------------------------
 *
 * A self-hosted, on-prem install genuinely has legitimate private-network webhook targets — an
 * internal ticketing system on 10.x is the normal case there, not an attack. So
 * `ALLOW_PRIVATE_NETWORK_EGRESS=true` re-permits them, and development permits them anyway (a
 * local webhook receiver on localhost is how anyone tests this feature). There `egressFetch` is plain
 * `fetch`, and it follows no redirect either. The DEFAULT is closed,
 * matching TRUST_PROXY_HOPS's posture in app.ts: the safe value ships, and a deployment whose
 * topology needs the other one opts in explicitly.
 *
 * -- WHAT DOES NOT PASS THIS CHECK ------------------------------------------------------------
 *
 * Servers that a workspace admin names and that are no URL: the LDAP directory (sso.service.ts,
 * sso-validation.service.ts) and the SMTP and IMAP servers (mail.service.ts,
 * workers/inbound-email.worker.ts). A company's directory and its mail server normally stand on its
 * own network, so a private address is the ordinary case and not an attack. It does mean that such an
 * admin can make this server open a connection to an inner host and port: a hosting operator who
 * minds closes that with the firewall. docs/DEPLOYMENT.md says so too.
 *
 * WHO calls this: services/webhook-dispatch.service.ts, chat-outbound.service.ts, ai.service.ts,
 * ai-doc-embeddings.ts, platform-alerts.service.ts, backup.service.ts, sso.service.ts,
 * sso-validation.service.ts, native-model-store.service.ts, native-engine.service.ts and
 * hr-connectors/outbound.ts, and the Zod schemas in
 * controllers/settings.controller.ts and controllers/chat-integrations.controller.ts.
 */
import dnsCallback, { type LookupAddress, type LookupOptions } from "node:dns";
import dns from "node:dns/promises";
import { request as httpRequest, type IncomingMessage } from "node:http";
import { request as httpsRequest } from "node:https";
import net, { type LookupFunction } from "node:net";
import { pipeline, Readable, Transform, type TransformCallback } from "node:stream";
import { constants, createBrotliDecompress, createGunzip, createInflate, createInflateRaw } from "node:zlib";
import { z } from "zod";
import { env } from "../config/env.js";
import { appVersion } from "../config/version.js";
import { AppError } from "../middleware/error.js";

/** Only these two. `file:`, `gopher:`, `ftp:` and friends all parse fine as URLs and none of
 *  them is a webhook — `new URL()` accepting them is exactly the gap. */
const ALLOWED_PROTOCOLS = new Set(["http:", "https:"]);

/**
 * Hostname suffixes that never name an internet host. `.internal` is GCP's metadata domain,
 * `.local`/`.localhost` are mDNS/loopback, and the rest are RFC 6761 reserved names.
 */
const BLOCKED_HOST_SUFFIXES = [".localhost", ".local", ".internal", ".intranet", ".lan", ".home.arpa"];

/** Exact hostnames worth naming even though the IP checks below would also catch most of them —
 *  a clear refusal beats a confusing one, and `metadata.google.internal` resolves differently
 *  depending on where you ask. */
const BLOCKED_HOSTNAMES = new Set(["localhost", "metadata", "metadata.google.internal", "instance-data"]);

/** Reads an IPv4 dotted quad into its 32-bit integer, or null if it isn't one. */
function ipv4ToInt(address: string): number | null {
  const parts = address.split(".");
  if (parts.length !== 4) return null;
  let value = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const octet = Number(part);
    if (octet > 255) return null;
    value = value * 256 + octet;
  }
  return value;
}

/**
 * The IPv4 space that is not routable on the public internet.
 *
 * 169.254.0.0/16 is the one that matters most and is the least obvious: it is link-local, and it
 * is where EVERY major cloud puts its instance-metadata service (169.254.169.254 on AWS, Azure
 * and GCP alike). A credential-issuing endpoint reachable with no authentication from any process
 * on the box is the single highest-value SSRF target there is.
 */
// Reviewed: `sonarjs/no-hardcoded-ip` asks whether a literal address is safe here. These
// literals ARE the security control — a blocklist of the IANA special-purpose ranges, which are
// fixed by RFC and cannot be configuration. Sourcing them from an env var would let a deployment
// weaken the very check this file exists to perform. Disabled for the table only, then re-enabled
// immediately below, so the rule keeps guarding the rest of the file.
/* eslint-disable sonarjs/no-hardcoded-ip -- the blocklist itself; see the note above */
const BLOCKED_IPV4_CIDRS: Array<[string, number]> = [
  ["0.0.0.0", 8], //        "this host on this network"
  ["10.0.0.0", 8], //       RFC 1918 private
  ["100.64.0.0", 10], //    RFC 6598 carrier-grade NAT
  ["127.0.0.0", 8], //      loopback
  ["169.254.0.0", 16], //   link-local — cloud instance metadata
  ["168.63.129.16", 32], // Azure's own services for a virtual machine
  ["172.16.0.0", 12], //    RFC 1918 private
  ["192.0.0.0", 24], //     IETF protocol assignments
  ["192.0.2.0", 24], //     TEST-NET-1
  ["192.88.99.0", 24], //   6to4 relays (deprecated)
  ["192.168.0.0", 16], //   RFC 1918 private
  ["198.18.0.0", 15], //    benchmarking
  ["198.51.100.0", 24], //  TEST-NET-2
  ["203.0.113.0", 24], //   TEST-NET-3
  ["224.0.0.0", 4], //      multicast
  ["240.0.0.0", 4] //       reserved, incl. 255.255.255.255 broadcast
];

/** The same for IPv6, and every range whose addresses carry an IPv4 one: judged as "some IPv6 address", a loopback gets waved through. */
const BLOCKED_IPV6_CIDRS: Array<[string, number]> = [
  ["::", 96], //            unspecified, loopback, and the old ::a.b.c.d
  ["::ffff:0:0", 96], //    IPv4-mapped
  ["::ffff:0:0:0", 96], //  IPv4-translated
  ["64:ff9b::", 32], //     NAT64, also for local use
  ["2001::", 32], //        Teredo
  ["2002::", 16], //        6to4
  ["fc00::", 7], //         unique-local
  ["fe80::", 10], //        link-local
  ["fec0::", 10], //        site-local (deprecated)
  ["ff00::", 8] //          multicast
];
/* eslint-enable sonarjs/no-hardcoded-ip */

function isBlockedIpv4(address: string): boolean {
  const value = ipv4ToInt(address);
  if (value === null) return false;
  return BLOCKED_IPV4_CIDRS.some(([network, bits]) => {
    const base = ipv4ToInt(network);
    if (base === null) return false;
    // `2 ** (32 - bits)` rather than a bit shift: `<<` in JS is a 32-bit SIGNED operation, so a
    // /0 or /1 mask overflows into a negative number and silently matches nothing.
    const mask = bits === 0 ? 0 : -(2 ** (32 - bits));
    return (value & mask) === (base & mask);
  });
}

const BLOCKED_IPV6 = new net.BlockList();
for (const [network, bits] of BLOCKED_IPV6_CIDRS) BLOCKED_IPV6.addSubnet(network, bits, "ipv6");

const isBlockedIpv6 = (address: string): boolean => BLOCKED_IPV6.check(address.split("%")[0], "ipv6");

/**
 * Strips the brackets a URL wraps an IPv6 literal in.
 *
 * WHY THIS EXISTS AS ITS OWN STEP (a real bypass, found by probing the running server rather than
 * by unit-testing the predicate): `new URL("http://[::ffff:127.0.0.1]/").hostname` returns
 * `"[::ffff:127.0.0.1]"` — brackets INCLUDED. `net.isIP` says that is not an IP address, so the
 * IPv6 branch below never ran, the hostname matched no blocked name or suffix, and a loopback
 * target sailed through the guard while `isBlockedAddress("::ffff:127.0.0.1")` — the same address
 * without brackets — was correctly refused in the tests. The predicate was right; nothing was
 * handing it the form the URL parser actually produces.
 */
function unbracket(host: string): string {
  return host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : host;
}

/** True when this address must never be the target of a server-initiated request. Accepts either
 *  a bare address or the bracketed form a URL's `hostname` yields for IPv6. */
export function isBlockedAddress(address: string): boolean {
  const bare = unbracket(address);
  const family = net.isIP(bare);
  if (family === 4) return isBlockedIpv4(bare);
  if (family === 6) return isBlockedIpv6(bare);
  return false;
}

/** Whether private/loopback targets are permitted for this deployment — see the header. */
export function privateEgressAllowed(): boolean {
  return env.ALLOW_PRIVATE_NETWORK_EGRESS || env.NODE_ENV !== "production";
}

/**
 * Format-level validation, no DNS. Returns an error MESSAGE (not a boolean) so the Zod schemas
 * and the pre-fetch gate can both say the same specific thing to the same person; `null` means
 * the shape is fine.
 *
 * Deliberately not the whole control — a hostname that resolves to a private address passes this
 * and is caught by `assertPublicEgressTarget`. This exists so the settings form rejects an
 * obviously-wrong value while the admin is still looking at it.
 */
export function egressUrlProblem(raw: string): string | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return "must be a valid absolute URL (including http:// or https://)";
  }

  if (!ALLOWED_PROTOCOLS.has(url.protocol)) {
    return `must use http:// or https:// (got "${url.protocol}")`;
  }
  // Credentials in the URL get logged, cached and forwarded in ways nobody expects, and no
  // legitimate webhook receiver needs them — there is an Authorization header for that.
  if (url.username || url.password) {
    return "must not embed a username or password";
  }
  if (privateEgressAllowed()) return null;

  const hostname = unbracket(url.hostname.toLowerCase());
  if (BLOCKED_HOSTNAMES.has(hostname)) {
    return `must not point at "${hostname}" — the target has to be reachable from the internet`;
  }
  const blockedSuffix = BLOCKED_HOST_SUFFIXES.find((suffix) => hostname.endsWith(suffix));
  if (blockedSuffix) {
    return `must not point at an internal-only name ending in "${blockedSuffix}"`;
  }
  if (isBlockedAddress(hostname)) {
    return `must not point at the private or loopback address ${hostname}`;
  }
  return null;
}

/**
 * The Zod field type for every admin-entered URL this server will later fetch.
 *
 * WHY BOTH THIS AND THE PRE-FETCH GATE, when the gate alone is what actually stops the request:
 * so the person typing the value finds out immediately, on the form, instead of saving something
 * that silently never delivers and reading "blocked" in a status column later. The gate is the
 * security control; this is the error message. Same two-layer split as
 * services/ai-chat-guardrails.ts's "a tool is filtered twice" — the cheap early check exists to
 * make the expensive real one legible, and neither is load-bearing alone.
 *
 * `maxLength` is passed through rather than fixed because the existing columns differ (300 for
 * the AI base URL, 500 for the Google Chat webhook) and a validator that silently widened a
 * database column's limit would move the failure to the INSERT.
 */
export function egressUrl(maxLength: number) {
  return z
    .string()
    .max(maxLength)
    .superRefine((value, ctx) => {
      const problem = egressUrlProblem(value);
      if (problem) ctx.addIssue({ code: z.ZodIssueCode.custom, message: `URL ${problem}.` });
    });
}

/**
 * The check before a call: everything `egressUrlProblem` checks, plus DNS resolution of the hostname
 * with every returned address required to be public. Then call with `egressFetch`, never `fetch`.
 *
 * Throws `AppError(422)` rather than returning false so a misconfigured integration surfaces as a
 * readable message on the admin's own screen, and so a caller cannot forget to check a boolean.
 *
 * A hostname that does not resolve at all is REFUSED here rather than passed through to `fetch`:
 * "I could not verify where this points" is not a reason to send the request anyway.
 */
export async function assertPublicEgressTarget(raw: string, label = "This URL"): Promise<URL> {
  const problem = egressUrlProblem(raw);
  if (problem) throw new AppError(422, `${label} ${problem}.`);

  const url = new URL(raw);
  if (privateEgressAllowed()) return url;

  // `unbracket` for the same reason as isBlockedAddress: a URL yields `[::1]`, not `::1`, and
  // without it a bracketed literal is not recognised as an IP and gets sent to a DNS lookup that
  // can only fail.
  const hostname = unbracket(url.hostname.toLowerCase());
  // Already an IP literal — `egressUrlProblem` checked it, and there is nothing to resolve.
  if (net.isIP(hostname)) return url;

  let addresses: Array<{ address: string }>;
  try {
    addresses = await dns.lookup(hostname, { all: true, verbatim: true });
  } catch {
    throw new AppError(422, `${label} points at "${hostname}", which could not be resolved.`);
  }
  if (addresses.length === 0) {
    throw new AppError(422, `${label} points at "${hostname}", which resolved to no addresses.`);
  }

  // EVERY address, not the first: a name with one public and one loopback record would otherwise
  // pass this check and then connect to whichever the resolver handed `fetch`.
  const blocked = addresses.find((entry) => isBlockedAddress(entry.address));
  if (blocked) throw privateAddressRefusal(label, hostname, blocked.address);
  return url;
}

const privateAddressRefusal = (label: string, hostname: string, address: string) =>
  new AppError(
    422,
    `${label} points at "${hostname}", which resolves to the private or loopback address ${address}. ` +
      `Set ALLOW_PRIVATE_NETWORK_EGRESS=true only if this server is meant to reach internal hosts.`
  );

/**
 * The lookup of a connection: refuses a name when ANY of its addresses is private, with this error. What it answers is what is
 * connected to. Where private addresses are allowed it is the system's own.
 */
export function lookupRefusing(refusal: (hostname: string, address: string) => Error): LookupFunction {
  return (hostname, options, done) => {
    dnsCallback.lookup(hostname, { ...(options as LookupOptions), all: true }, (error, addresses: LookupAddress[]) => {
      const blocked = error || privateEgressAllowed() ? undefined : addresses.find((entry) => isBlockedAddress(entry.address));
      const problem = error ?? (blocked && refusal(hostname, blocked.address));
      if (problem) done(problem, "", 0);
      else if (options.all) done(null, addresses);
      else done(null, addresses[0].address, addresses[0].family);
    });
  };
}

/** As Node's own fetch: what there is of a packed body that was cut off is given, and is no error. */
const ZLIB = { flush: constants.Z_SYNC_FLUSH, finishFlush: constants.Z_SYNC_FLUSH };
const BROTLI = { flush: constants.BROTLI_OPERATION_FLUSH, finishFlush: constants.BROTLI_OPERATION_FLUSH };

/** Servers mean two things by "deflate": with the header of zlib, as the standard says, or without. The first byte tells. */
class InflateEither extends Transform {
  private inner: Transform | null = null;

  override _transform(chunk: Buffer, encoding: BufferEncoding, done: TransformCallback): void {
    this.inner ??= this.begin(chunk[0]);
    this.inner.write(chunk, encoding, done);
  }
  override _flush(done: TransformCallback): void {
    if (!this.inner || this.inner.readableEnded) return done();
    this.inner.once("end", () => done());
    this.inner.end();
  }
  override _read(size: number): void {
    this.inner?.resume();
    super._read(size);
  }
  override _destroy(error: Error | null, done: (error?: Error | null) => void): void {
    this.inner?.destroy();
    done(error);
  }
  private begin(first: number): Transform {
    const inner = (first & 0x0f) === 8 ? createInflate(ZLIB) : createInflateRaw(ZLIB);
    inner.on("data", (part) => {
      if (!this.push(part)) inner.pause();
    });
    inner.on("end", () => this.push(null));
    inner.on("error", (error) => this.destroy(error));
    return inner;
  }
}

/** Nothing packed is asked for; some servers send it all the same, and `fetch` unpacks it. */
const UNPACK = new Map<string, () => Transform>([
  ["gzip", () => createGunzip(ZLIB)],
  ["x-gzip", () => createGunzip(ZLIB)],
  ["deflate", () => new InflateEither()],
  ["br", () => createBrotliDecompress(BROTLI)]
]);
/** As in Node's fetch: more layers than this are no honest answer. */
const MOST_LAYERS = 5;

/** What undoes the packing, the last one first. None when a layer is unknown: then the body stays as it came. */
function unpackersOf(header: string | null): Transform[] {
  const layers = (header ?? "").split(",").map((name) => name.trim().toLowerCase()).filter((name) => name && name !== "identity");
  const known = layers.flatMap((name) => UNPACK.get(name) ?? []);
  if (known.length < layers.length || layers.length > MOST_LAYERS) return [];
  return known.reverse().map((make) => make());
}

const ignore = () => undefined;
/** The Response constructor refuses a body for these. */
const WITHOUT_BODY = new Set([204, 205, 304]);

/** The body as its reader gets it. `pipeline` hands an error of any stream on to the last one, so none is left without a listener. */
function bodyOf(message: IncomingMessage, unpackers: Transform[]): Readable {
  if (unpackers.length === 0) return message;
  pipeline([message, ...unpackers], ignore);
  return unpackers.at(-1)!;
}

function responseOf(message: IncomingMessage, request: Request): { response: Response; body: Readable } {
  const status = message.statusCode ?? 0;
  if (status < 200 || status > 599) throw new Error(`The answer has the unknown status ${status}.`);
  const headers = new Headers();
  for (let i = 0; i < message.rawHeaders.length; i += 2) headers.append(message.rawHeaders[i], message.rawHeaders[i + 1]);
  // Only what the Response constructor takes.
  const statusText = /^[\t\x20-\x7e\x80-\xff]*$/.test(message.statusMessage ?? "") ? message.statusMessage : "";
  const empty = request.method === "HEAD" || WITHOUT_BODY.has(status);
  const body = bodyOf(message, empty ? [] : unpackersOf(headers.get("content-encoding")));
  if (empty) body.on("error", ignore).resume();
  const response = new Response(empty ? null : (Readable.toWeb(body) as ReadableStream<Uint8Array>), { status, statusText, headers });
  Object.defineProperty(response, "url", { value: request.url.split("#")[0] });
  return { response, body };
}

const headersOf = (request: Request, body: Buffer | undefined): Record<string, string> => ({
  accept: "*/*",
  "user-agent": `TimeSphere/${appVersion.version}`,
  ...Object.fromEntries(request.headers),
  "accept-encoding": "identity",
  ...(body ? { "content-length": String(body.length) } : {})
});

/** As in Node's own fetch: how long nothing may move, before the answer and in its middle. Also when it is the reader who stopped. */
const IDLE_MS = 300_000;

interface Sending {
  request: Request;
  body: Buffer | undefined;
  signal: AbortSignal | null | undefined;
  lookup: LookupFunction;
  idleMs: number;
}

function send({ request, body, signal, lookup, idleMs }: Sending): Promise<Response> {
  return new Promise((resolve, reject) => {
    const make = request.url.startsWith("https:") ? httpsRequest : httpRequest;
    // No agent: a kept connection would be one that a different lookup opened.
    const call = make(request.url, { method: request.method, headers: headersOf(request, body), lookup, agent: false, timeout: idleMs });
    let answer: Readable | undefined;
    const stop = (reason: Error) => {
      reject(reason);
      answer?.destroy(reason);
      call.destroy(reason);
    };
    const abort = () => stop(signal?.reason as Error);
    const settled = () => signal?.removeEventListener("abort", abort);
    signal?.addEventListener("abort", abort, { once: true });
    call.on("error", reject);
    call.on("timeout", () => stop(Object.assign(new Error(`The other side was silent for ${idleMs / 1000} seconds.`), { code: "ETIMEDOUT" })));
    // A 101 ends here: nobody asked for another protocol.
    call.on("upgrade", (_message, socket) => socket.destroy());
    call.on("close", () => {
      if (!answer) settled();
      reject(new Error("The connection ended without an answer."));
    });
    call.on("response", (message) => {
      try {
        const { response, body: read } = responseOf(message, request);
        answer = read.once("close", settled);
        resolve(response);
      } catch (error) {
        message.on("error", ignore).destroy();
        reject(error as Error);
      }
    });
    call.end(body);
  });
}

/** `fetch`, over connections that use this lookup, and without following a redirect: its 3xx answer is returned. */
export function fetchThrough(lookup: LookupFunction, idleMs = IDLE_MS): typeof fetch {
  return async (input, init) => {
    const request = new Request(input, { ...init, redirect: "manual" });
    const body = request.body ? Buffer.from(await request.arrayBuffer()) : undefined;
    // The caller's own signal: the one of `request` is gone with it.
    const signal = init?.signal === undefined && input instanceof Request ? input.signal : init?.signal;
    signal?.throwIfAborted();
    return send({ request, body, signal, lookup, idleMs });
  };
}

const checkedFetch = fetchThrough(lookupRefusing((hostname, address) => privateAddressRefusal("This URL", hostname, address)));

/**
 * The one way to call an address somebody typed. In place of `fetch`, also for an SDK that takes one. Where private addresses are
 * allowed (development, ALLOW_PRIVATE_NETWORK_EGRESS) it is `fetch`, without following a redirect. A caller that doesn't read the
 * body cancels it, or the connection stays open.
 */
export const egressFetch: typeof fetch = async (input, init) => {
  if (privateEgressAllowed()) return fetch(input, { ...init, redirect: "manual" });
  // An address given as a number is connected to without any lookup, so it has to be judged here.
  const problem = egressUrlProblem(input instanceof Request ? input.url : String(input));
  if (problem) throw new AppError(422, `This URL ${problem}.`);
  return checkedFetch(input, init);
};
