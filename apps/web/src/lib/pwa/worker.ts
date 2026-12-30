/**
 * WHAT: starts the service worker (public/sw.js), or removes it when the server says so (SERVICE_WORKER_ENABLED=false).
 *
 * Only in a built app: in development Vite serves the pages, and a worker left behind would answer for every other project on localhost:5173.
 * It is started for people who are signed in. Whoever reads the careers page needs none.
 */
import type { AppConfig } from "@timesheet/shared";
import { SERVER_ORIGIN } from "../../services/api";

const OURS = "timesphere-";
const supported = (): boolean => "serviceWorker" in navigator;

/** GET /api/app/config. null: the server was not reached. */
export async function serverAllowsWorker(): Promise<boolean | null> {
  try {
    const answer = await fetch(`${SERVER_ORIGIN}/api/app/config`, { cache: "no-store", credentials: "omit" });
    return answer.ok ? ((await answer.json()) as AppConfig).serviceWorker !== false : null;
  } catch {
    // Not reached: leave everything as it is.
    return null;
  }
}

async function remove(): Promise<void> {
  for (const one of await navigator.serviceWorker.getRegistrations()) await one.unregister();
  if (!("caches" in window)) return;
  for (const name of await caches.keys()) if (name.startsWith(OURS)) await caches.delete(name);
}

/** At every start of the app, also when nobody is signed in: the switch must reach a browser that still has a worker. */
export async function obeyTheSwitch(): Promise<void> {
  if (!supported() || (await navigator.serviceWorker.getRegistrations()).length === 0) return;
  if ((await serverAllowsWorker()) === false) await remove();
}

let started: Promise<ServiceWorkerRegistration | null> | null = null;
/** null: this browser or this server has none. `updateViaCache: "none"`: a new worker is noticed at the next visit, whatever a cache says. */
export function startWorker(): Promise<ServiceWorkerRegistration | null> {
  if (!supported() || !import.meta.env.PROD) return Promise.resolve(null);
  started ??= (async () => {
    if ((await serverAllowsWorker()) === false) {
      await remove();
      return null;
    }
    return navigator.serviceWorker.register("/sw.js", { updateViaCache: "none" });
  })().catch(() => {
    started = null;
    return null;
  });
  return started;
}

/** Only pages of the app. The worker checks it too. */
const PAGE = /^\/app(?:[/?#]|$)/;
/** Somebody pressed a notification while the app is open: go there without loading the page anew. */
export function onOpenFromWorker(go: (path: string) => void): () => void {
  if (!supported()) return () => undefined;
  const listener = (event: MessageEvent<{ type?: unknown; path?: unknown } | null>) => {
    const { type, path } = event.data ?? {};
    if (type === "timesphere-open" && typeof path === "string" && PAGE.test(path)) go(path);
  };
  navigator.serviceWorker.addEventListener("message", listener);
  return () => navigator.serviceWorker.removeEventListener("message", listener);
}
