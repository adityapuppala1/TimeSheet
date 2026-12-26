/**
 * The one way out to a connected service: an allowed address, a time limit, no redirects, a size limit on the answer, and every
 * failure told apart by whether the service may have received the call. Nothing of the call or the answer is logged.
 *
 * THE ADDRESS is checked where the connection is made (`checkedLookup`), so a name that answers differently a moment later is of no use.
 * That is why this uses node:https and not fetch, which looks the name up by itself.
 */
import { lookup as dnsLookup, type LookupAddress, type LookupOptions } from "node:dns";
import { request as httpRequest, type IncomingMessage } from "node:http";
import { request as httpsRequest } from "node:https";
import type { LookupFunction } from "node:net";
import { env } from "../../config/env.js";
import { egressUrlProblem, isBlockedAddress, privateEgressAllowed } from "../../utils/egress.js";
import { errorCodeOf } from "../../utils/error-code.js";
import { HrServiceFailure } from "./provider.js";

const TIMEOUT_MS = 10_000;
const ANSWER_MAX_BYTES = 12 * 1024 * 1024;
/** The connection was never made, so nothing was received. */
const NOT_CONNECTED = new Set(["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "ENETUNREACH", "EHOSTUNREACH"]);

interface HrServiceRequestInit {
  method: "GET" | "POST" | "PUT" | "DELETE";
  headers?: Record<string, string>;
  body?: string | Buffer;
}

function failureOfStatus(status: number, method: HrServiceRequestInit["method"]): HrServiceFailure | null {
  if (status >= 200 && status < 300) return null;
  if (status === 401 || status === 403) return new HrServiceFailure("KEY_REFUSED", "NO", false);
  if (status === 429) return new HrServiceFailure("BUSY", "NO", true);
  // A 503 can come from in front of a service that did take the call.
  if (status === 503) return new HrServiceFailure("BUSY", "MAYBE", true);
  if (status === 408 || status >= 500) return new HrServiceFailure("NO_ANSWER", "MAYBE", true);
  // Not followed: the address that was checked is the one that is called. After a POST it often means "done, look over there".
  if (status < 400 && method !== "GET") return new HrServiceFailure("REFUSED", "MAYBE", false);
  return new HrServiceFailure("REFUSED", "NO", false);
}

async function readBody(response: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of response as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > ANSWER_MAX_BYTES) throw new HrServiceFailure("BAD_ANSWER", "MAYBE", false);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

/** The system's lookup, refusing a name when any of its addresses is an inner one. What it answers is what is connected to. */
export const checkedLookup: LookupFunction = (hostname, options, callback) => {
  dnsLookup(hostname, { ...(options as LookupOptions), all: true }, (error, addresses: LookupAddress[]) => {
    const blocked = !error && !privateEgressAllowed() && addresses.some((a) => isBlockedAddress(a.address));
    if (error || blocked || addresses.length === 0) {
      callback(error ?? new HrServiceFailure(blocked ? "ADDRESS_BLOCKED" : "NO_ANSWER", "NO", !blocked), "", 0);
      return;
    }
    if (options.all) (callback as unknown as (e: null, a: LookupAddress[]) => void)(null, addresses);
    else callback(null, addresses[0].address, addresses[0].family);
  });
};

function assertAllowed(url: string): void {
  // Personal data never leaves unencrypted from a real server.
  const unencrypted = env.NODE_ENV === "production" && !url.toLowerCase().startsWith("https://");
  if (unencrypted || egressUrlProblem(url) !== null) throw new HrServiceFailure("ADDRESS_BLOCKED", "NO", false);
}

function answerOf(url: string, { method, headers, body }: HrServiceRequestInit, signal: AbortSignal): Promise<IncomingMessage> {
  const make = url.toLowerCase().startsWith("https:") ? httpsRequest : httpRequest;
  const bytes = body === undefined ? undefined : Buffer.from(body);
  return new Promise((resolve, reject) => {
    const call = make(url, { method, headers: { ...headers, ...(bytes ? { "content-length": String(bytes.length) } : {}) }, lookup: checkedLookup, agent: false, signal });
    call.on("response", resolve);
    call.on("error", reject);
    call.end(bytes);
  });
}

export async function callHrService(url: string, init: HrServiceRequestInit): Promise<Buffer> {
  assertAllowed(url);
  try {
    const response = await answerOf(url, init, AbortSignal.timeout(TIMEOUT_MS));
    const failure = failureOfStatus(response.statusCode ?? 0, init.method);
    if (failure) {
      response.destroy();
      throw failure;
    }
    return await readBody(response);
  } catch (error) {
    if (error instanceof HrServiceFailure) throw error;
    throw new HrServiceFailure("NO_ANSWER", NOT_CONNECTED.has(errorCodeOf(error)) ? "NO" : "MAYBE", true);
  }
}
