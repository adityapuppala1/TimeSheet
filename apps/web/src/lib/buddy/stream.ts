/**
 * WHAT: the live connection (packages/shared/src/buddy-live.ts): server-sent events read with fetch, so the sign-in goes in the normal
 * header. It reconnects by the reason it was ended for, and takes silence for twice the heartbeat as a dead line.
 */
import { BUDDY_LIVE, type BuddyByeReason, type BuddyLiveEvent } from "@timesheet/shared";

export type LiveState =
  | "connecting"
  | "live"
  | "reconnecting"
  /** Replaced by another window of the same person: waits until this one is used. */
  | "paused"
  | "off";

/** Feed it text in any pieces; it hands back whole events. */
export function createSseParser(onEvent: (event: BuddyLiveEvent) => void) {
  let rest = "";
  let data: string[] = [];
  return (chunk: string) => {
    rest += chunk;
    const lines = rest.split("\n");
    rest = lines.pop() ?? "";
    for (const raw of lines) {
      const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
      if (line.startsWith("data:")) data.push(line.slice(5).replace(/^ /, ""));
      else if (line === "" && data.length) {
        const text = data.join("\n");
        data = [];
        try {
          onEvent(JSON.parse(text) as BuddyLiveEvent);
        } catch {
          /* a broken event is skipped; the next catch-up brings what it told of */
        }
      }
    }
  };
}

export interface StreamDeps {
  /** Opens the connection. `again` when one worked before. */
  open: (again: boolean, signal: AbortSignal) => Promise<Response>;
  /** A new access token. */
  renew: () => Promise<unknown>;
  /** The person may not stay: true when the status still says available. */
  stillAllowed: () => Promise<boolean>;
  event: (event: BuddyLiveEvent) => void;
  state: (state: LiveState) => void;
  /** Resolves when the window is used again. */
  used: (signal: AbortSignal) => Promise<void>;
  random?: () => number;
}

const QUIET_MS = BUDDY_LIVE.heartbeatSeconds * 2 * 1000;
const BACKOFF = [1000, 2000, 5000, 10000, 30000];

/** Ends early when the network is back. */
const pause = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      window.removeEventListener("online", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener("abort", done);
    window.addEventListener("online", done);
  });

type End = { reason: BuddyByeReason | "LOST" | "UNAUTHORIZED" | "FORBIDDEN" | "UNAVAILABLE"; wasLive: boolean; retryAfterMs?: number };

/** An answer that is not a connection. 503 and 429 say when to come back (Retry-After, in seconds). */
function refusalOf(response: Response): End {
  if (response.status === 401) return { reason: "UNAUTHORIZED", wasLive: false };
  if (response.status === 403) return { reason: "FORBIDDEN", wasLive: false };
  const seconds = Number(response.headers?.get("retry-after"));
  if ((response.status === 503 || response.status === 429) && seconds > 0) return { reason: "UNAVAILABLE", wasLive: false, retryAfterMs: seconds * 1000 };
  return { reason: "LOST", wasLive: false };
}

async function readOnce(deps: StreamDeps, again: boolean, outer: AbortSignal): Promise<End> {
  const connection = new AbortController();
  const stop = () => connection.abort();
  outer.addEventListener("abort", stop);
  let quiet: ReturnType<typeof setTimeout> | undefined;
  const heard = () => {
    clearTimeout(quiet);
    quiet = setTimeout(stop, QUIET_MS);
  };
  let reason: End["reason"] = "LOST";
  let wasLive = false;
  try {
    heard();
    const response = await deps.open(again, connection.signal);
    if (!response.ok || !response.body) return refusalOf(response);
    const reader = response.body.getReader();
    connection.signal.addEventListener("abort", () => {
      reader.cancel().catch(() => undefined);
    });
    const decoder = new TextDecoder();
    let ended = false;
    const parse = createSseParser((event) => {
      if (event.kind === "bye") {
        reason = event.reason;
        ended = true;
        return;
      }
      if (event.kind === "ready") {
        wasLive = true;
        deps.state("live");
      }
      deps.event(event);
    });
    while (!ended && !connection.signal.aborted) {
      const { done, value } = await reader.read();
      if (done) break;
      heard();
      parse(decoder.decode(value, { stream: true }));
    }
  } catch {
    /* a dead line, or one cut here for being quiet */
  } finally {
    clearTimeout(quiet);
    outer.removeEventListener("abort", stop);
    connection.abort();
  }
  return { reason, wasLive };
}

/** After a connection that ended: whether to open the next one at once, after a while, or not at all. */
async function afterEnd(deps: StreamDeps, reason: string, fails: number, signal: AbortSignal): Promise<"stop" | "now" | "later"> {
  // Another window of this person took the place: wait until this one is used again.
  if (reason === "REPLACED") {
    deps.state("paused");
    await deps.used(signal);
    if (!signal.aborted) deps.state("connecting");
    return "now";
  }
  deps.state("reconnecting");
  if (reason === "REFUSED" || reason === "FORBIDDEN") return (await deps.stillAllowed().catch(() => true)) ? "later" : "stop";
  if (reason !== "TOKEN" && reason !== "UNAUTHORIZED") return "later";
  const renewed = await deps.renew().then(() => true, () => false);
  // A token that was just issued and is refused again must not spin.
  return renewed && (reason === "TOKEN" || fails === 0) ? "now" : "later";
}

const waitMs = (reason: string, fails: number, random: () => number) => {
  if (reason === "SERVER") return 2000 + Math.round(random() * 6000);
  const base = BACKOFF[Math.min(fails, BACKOFF.length - 1)];
  return base + Math.round((random() * base) / 2);
};

const countsAsFailure = (next: "now" | "later", reason: string) => (next === "later" || reason === "UNAUTHORIZED" ? 1 : 0);

/** Runs until the signal aborts. */
export async function runStream(deps: StreamDeps, signal: AbortSignal): Promise<void> {
  const random = deps.random ?? Math.random;
  let worked = false;
  let fails = 0;
  deps.state("connecting");
  while (!signal.aborted) {
    const { reason, wasLive, retryAfterMs } = await readOnce(deps, worked, signal);
    if (signal.aborted) return;
    ({ worked, fails } = wasLive ? { worked: true, fails: 0 } : { worked, fails });
    const next = await afterEnd(deps, reason, fails, signal);
    if (next === "stop") break;
    // Straight after a new token there is no wait; only a refused one counts as a failure.
    if (next === "later") await pause(retryAfterMs ? retryAfterMs + Math.round(random() * 2000) : waitMs(reason, fails, random), signal);
    fails += countsAsFailure(next, reason);
  }
  deps.state("off");
}
