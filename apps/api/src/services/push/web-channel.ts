/** Web push: one request to the push service of the browser (RFC 8030). Logged is the service's name and the status, never the address or a header. */
import { errorCodeOf } from "../../utils/error-code.js";
import type { PushChannel, PushOutcome } from "./channel.js";
import { encryptPush, parseTarget } from "./encrypt.js";
import { pushAddress } from "./endpoint.js";
import { pushKeys, vapidHeaderFor } from "./keys.js";

const TIMEOUT_MS = 10_000;
const USUAL_WAIT_MS = 20_000;
const LONGEST_WAIT_MS = 120_000;

export interface WebAddress {
  endpoint: string;
  p256dh: string;
  auth: string;
}

function waitOf(retryAfter: string | null): number {
  const seconds = Number(retryAfter);
  return retryAfter && Number.isFinite(seconds) && seconds > 0 ? Math.min(seconds * 1000, LONGEST_WAIT_MS) : USUAL_WAIT_MS;
}

export function outcomeOf(status: number, retryAfter: string | null): PushOutcome {
  if (status >= 200 && status < 300) return { result: "SENT" };
  if (status === 404 || status === 410) return { result: "GONE" };
  // 429 is often about one device: it says nothing of the service.
  if (status === 429 || status >= 500) return { result: "LATER", afterMs: waitOf(retryAfter), down: status >= 500 };
  // Also every redirect: it could lead anywhere.
  return { result: "FAILED" };
}

export const webChannel: PushChannel = {
  // One that is not on the list any more is refused below.
  serviceOf: (address) => pushAddress((address as WebAddress).endpoint)?.service ?? "none",
  async send({ address, payload, topic, ttlSeconds, urgent }) {
    const { endpoint, p256dh, auth } = address as WebAddress;
    const keys = pushKeys();
    // Asked again here, whatever was stored: the list may have become shorter since.
    const to = pushAddress(endpoint);
    const target = parseTarget({ p256dh, auth });
    if (!keys || !to || !target) return { result: "FAILED" };
    try {
      const answer = await fetch(to.url, {
        method: "POST",
        redirect: "manual",
        signal: AbortSignal.timeout(TIMEOUT_MS),
        headers: {
          Authorization: vapidHeaderFor(keys, to.origin),
          "Content-Type": "application/octet-stream",
          "Content-Encoding": "aes128gcm",
          TTL: String(ttlSeconds),
          Urgency: urgent ? "high" : "normal",
          Topic: topic
        },
        body: new Uint8Array(encryptPush(payload, target))
      });
      await answer.body?.cancel();
      const outcome = outcomeOf(answer.status, answer.headers.get("retry-after"));
      if (outcome.result === "FAILED") console.warn(`[push] ${to.service} answered ${answer.status}.`);
      return outcome;
    } catch (error) {
      console.warn(`[push] ${to.service} not reached: ${errorCodeOf(error)}`);
      return { result: "LATER", afterMs: USUAL_WAIT_MS, down: true };
    }
  }
};
