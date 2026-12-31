/**
 * WHAT: the router's error element: one parent route wraps every route with it.
 *
 * WHY: a data router catches route errors itself, so the app-wide <ErrorBoundary> never sees them
 * and React Router showed its raw "Unexpected Application Error! Hey developer" screen instead.
 *
 * The common case is a page chunk that can no longer be fetched: after a deploy replaces the
 * hashed files, or in dev after Vite re-bundles dependencies mid-session ("Outdated Optimize Dep").
 * A fresh load fixes that, so we reload once by ourselves. The sessionStorage guard stops a
 * reload loop when the chunk is genuinely unreachable (offline, server down): the second failure
 * within the window shows the card with a manual reload button instead.
 */
import { AlertTriangle } from "lucide-react";
import { useEffect } from "react";
import { isRouteErrorResponse, useRouteError } from "react-router";
import { usePhoneSignInKept } from "../lib/phone-look";
import { Button } from "./ui/button";

const RELOAD_KEY = "ts:chunk-reload-at";
const RELOAD_WINDOW_MS = 10_000;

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

function errorMessage(error: unknown): string {
  if (isRouteErrorResponse(error)) return `${error.status} ${error.statusText}`.trim();
  if (error instanceof Error) return error.message;
  return "Unknown error";
}

const WORDS = {
  chunk: { title: "This page couldn't load", text: "Part of the app couldn't be downloaded. Check your connection, then reload. Your data hasn't been touched." },
  missing: { title: "This page doesn't exist", text: "The address may be incomplete, or the page has moved. Your data hasn't been touched." },
  broken: { title: "Something broke on this screen", text: "This is a bug in the app, not something you did. Your data hasn't been touched." }
};
export function routeErrorWords(error: unknown): { title: string; text: string } {
  if (isChunkLoadError(error)) return WORDS.chunk;
  return isRouteErrorResponse(error) && error.status === 404 ? WORDS.missing : WORDS.broken;
}

export function RouteError() {
  const error = useRouteError();
  usePhoneSignInKept();
  const chunk = isChunkLoadError(error);
  const { title, text } = routeErrorWords(error);
  const willReload = chunk && typeof window !== "undefined" && claimChunkReload();

  useEffect(() => {
    if (willReload) window.location.reload();
    else console.error("[RouteError]", error);
  }, [willReload, error]);

  if (willReload) {
    return <div className="grid min-h-screen place-items-center bg-background p-4 text-sm text-muted-foreground">Loading the latest version…</div>;
  }

  return (
    <div className="phone-state grid min-h-screen place-items-center bg-background p-4">
      <div role="alert" className="w-full max-w-lg rounded-lg border border-destructive/40 bg-card p-6 shadow-lg">
        <div className="flex items-start gap-3">
          <div className="grid h-10 w-10 shrink-0 place-items-center rounded-lg bg-destructive/10 text-destructive-ink">
            <AlertTriangle className="h-5 w-5" />
          </div>
          <div className="min-w-0">
            <h1 className="text-base font-bold tracking-tight">{title}</h1>
            <p className="mt-1 text-sm text-muted-foreground">{text}</p>
            <p className="mt-3 wrap-break-word rounded-md border border-border bg-muted/40 px-3 py-2 font-mono text-xs text-muted-foreground">
              {errorMessage(error)}
            </p>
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
