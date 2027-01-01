/**
 * WHAT: the router's error element: one parent route wraps every route with it.
 *
 * WHY: a data router catches route errors itself, so the app-wide <ErrorBoundary> never sees them
 * and React Router showed its raw "Unexpected Application Error! Hey developer" screen instead.
 *
 * The common case is a page chunk that can no longer be fetched: after a deploy replaces the
 * hashed files, or in dev after Vite re-bundles dependencies mid-session ("Outdated Optimize Dep").
 * A fresh load fixes that, so we reload once by ourselves. The sessionStorage guard stops a
 * reload loop: a second failure within the window shows the card with a manual reload button.
 *
 * Without a connection a reload would only lose the screen, so the server is asked first. While it
 * does not answer the card says so, and the page is loaded again as soon as it does.
 *
 * Firefox stops the downloads of a page somebody is leaving, which looks the same as a failed one. A
 * reload then would cancel the way out and pull the person back, so nothing is reloaded while they leave.
 */
import { AlertTriangle } from "lucide-react";
import { useEffect, useState } from "react";
import { isRouteErrorResponse, useRouteError } from "react-router";
import { usePhoneSignInKept } from "../lib/phone-look";
import { runInBackground } from "../lib/run-in-background";
import { SERVER_ORIGIN } from "../services/api";
import { GlobeScene } from "./phone/globe/GlobeScene";
import { usePhoneLooks } from "./phone/globe/use-phone-looks";
import { Button } from "./ui/button";

const RELOAD_KEY = "ts:chunk-reload-at";
// Longer than a slow load plus the question to the server (PROBE_TIMEOUT_MS), or a slow link would reload for ever.
const RELOAD_WINDOW_MS = 30_000;
const PROBE_EVERY_MS = 4_000;
const PROBE_TIMEOUT_MS = 8_000;
// "beforeunload" also comes for a download or a mail link, where the page stays: after this long it may reload again.
const LEAVING_MS = 15_000;

let leftAt = Number.NEGATIVE_INFINITY;
// Listening from the start, because the downloads are stopped right after this event.
globalThis.addEventListener?.("beforeunload", () => {
  leftAt = Date.now();
});

/** How long to hold back a reload because the person is on the way to another page; 0 when they are not. */
export function leavingFor(now = Date.now(), since = leftAt): number {
  return Math.max(0, since + LEAVING_MS - now);
}

export function isChunkLoadError(error: unknown): boolean {
  let message = "";
  if (error instanceof Error) message = error.message;
  else if (typeof error === "string") message = error;
  return /dynamically imported module|Importing a module script failed|error loading dynamically imported module|Outdated Optimize Dep/i.test(
    message
  );
}

/** True when we may reload now; records the attempt. False when we already reloaded recently. */
export function claimChunkReload(now = Date.now(), storage: Pick<Storage, "getItem" | "setItem"> = sessionStorage): boolean {
  try {
    const last = Number(storage.getItem(RELOAD_KEY) ?? 0);
    if (now - last < RELOAD_WINDOW_MS) return false;
    storage.setItem(RELOAD_KEY, String(now));
    return true;
  } catch {
    return false; // storage blocked: never risk a loop
  }
}

export type ChunkStep = "reload" | "wait" | "stop";

/**
 * What to do after asking the server. Once a lost connection was seen we keep waiting even when the reload is refused, because the
 * refusal only means "too soon"; with a server that answered all along a refusal means the reload did not help.
 */
export function chunkStep(reachable: boolean, wasDown: boolean, claim: () => boolean): ChunkStep {
  if (!reachable) return "wait";
  if (claim()) return "reload";
  return wasDown ? "wait" : "stop";
}

/** The same bare question as hooks/use-backend-health.ts: no sign-in, no retry, no cache. */
async function serverReachable(): Promise<boolean> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), PROBE_TIMEOUT_MS);
  try {
    return (await fetch(`${SERVER_ORIGIN}/api/health`, { signal: controller.signal, cache: "no-store" })).ok;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

/** "reload" also stands for "still asking": both show the short loading line. */
function useChunkRecovery(chunk: boolean, error: unknown): ChunkStep {
  const [step, setStep] = useState<ChunkStep>("reload");
  useEffect(() => {
    if (!chunk) return;
    let over = false;
    let asking = false;
    let wasDown = false;
    let timer: number | undefined;
    const ask = async () => {
      if (over || asking) return;
      asking = true;
      window.clearTimeout(timer);
      const reachable = await serverReachable();
      asking = false;
      if (over) return;
      const leaving = leavingFor();
      if (leaving > 0) {
        timer = window.setTimeout(again, leaving);
        return;
      }
      const next = chunkStep(reachable, wasDown, () => claimChunkReload());
      if (!reachable) wasDown = true;
      setStep(next);
      if (next === "wait") timer = window.setTimeout(again, PROBE_EVERY_MS);
      else over = true;
      if (next === "reload") window.location.reload();
    };
    const again = () => runInBackground(ask());
    again();
    window.addEventListener("online", again);
    return () => {
      over = true;
      window.clearTimeout(timer);
      window.removeEventListener("online", again);
    };
  }, [chunk, error]);
  return chunk ? step : "stop";
}

function errorMessage(error: unknown): string {
  if (isRouteErrorResponse(error)) return `${error.status} ${error.statusText}`.trim();
  if (error instanceof Error) return error.message;
  return "Unknown error";
}

const WORDS = {
  chunk: { title: "This page couldn't load", text: "Part of the app couldn't be downloaded. Check your connection, then reload. Your data hasn't been touched." },
  offline: { title: "This page needs a connection", text: "TimeSphere can't be reached right now. The page opens by itself as soon as the connection is back. Your data hasn't been touched." },
  missing: { title: "This page doesn't exist", text: "The address may be incomplete, or the page has moved. Your data hasn't been touched." },
  broken: { title: "Something broke on this screen", text: "This is a bug in the app, not something you did. Your data hasn't been touched." }
};
export function routeErrorWords(error: unknown, waiting = false): { title: string; text: string } {
  if (isChunkLoadError(error)) return waiting ? WORDS.offline : WORDS.chunk;
  return isRouteErrorResponse(error) && error.status === 404 ? WORDS.missing : WORDS.broken;
}

export function RouteError() {
  const error = useRouteError();
  usePhoneSignInKept();
  const chunk = isChunkLoadError(error);
  const step = useChunkRecovery(chunk, error);
  const { title, text } = routeErrorWords(error, step === "wait");

  useEffect(() => {
    console.error("[RouteError]", error);
  }, [error]);

  // The same picture as "Can't reach the server" (BackendHealthGate.tsx).
  const calling = usePhoneLooks() && step === "wait";

  if (step === "reload") {
    return <div className="grid min-h-screen place-items-center bg-background p-4 text-sm text-muted-foreground">Loading the latest version…</div>;
  }

  return (
    <div className="phone-state grid min-h-screen place-items-center bg-background p-4">
      <div role="alert" className="w-full max-w-lg rounded-lg border border-destructive/40 bg-card p-6 shadow-lg">
        {calling && <div className="mb-4"><GlobeScene mood="offline" /></div>}
        <div className="flex items-start gap-3">
          {/* Hidden, not left out: phone-states.css styles the first child as the icon. */}
          <div className={calling ? "hidden" : "grid h-10 w-10 shrink-0 place-items-center rounded-lg bg-destructive/10 text-destructive-ink"}>
            <AlertTriangle className="h-5 w-5" />
          </div>
          <div className="min-w-0">
            <h1 className="text-base font-bold tracking-tight">{title}</h1>
            <p className="mt-1 text-sm text-muted-foreground">{text}</p>
            {!chunk && (
              <p className="mt-3 wrap-break-word rounded-md border border-border bg-muted/40 px-3 py-2 font-mono text-xs text-muted-foreground">
                {errorMessage(error)}
              </p>
            )}
            <div className="mt-4 flex flex-wrap gap-2">
              <Button size="sm" onClick={() => window.location.reload()}>
                Reload page
              </Button>
              <Button size="sm" variant="outline" onClick={() => window.location.assign("/app")}>
                Back to dashboard
              </Button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
