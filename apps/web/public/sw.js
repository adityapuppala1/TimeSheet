/*
 * The service worker of the installed app (docs/superpowers/plans/2026-12-28-installable-app.md). Plain JavaScript: the browser runs this file as it is.
 *
 * THE ONE THING IT STORES is /offline.html. No answer of the API, no file, no page and no script of the app is ever stored, so nothing personal stays on a shared
 * computer, and no old version of the app can come back after a release. It looks only at page loads; every other request goes past it.
 *
 * It takes over at once when a new one is there. That is safe because it holds no code of the app, and it never reloads a page.
 *
 * THE KILL SWITCH: SERVICE_WORKER_ENABLED=false on the API server. This worker asks after a page load, at most once an hour, and then removes itself.
 *
 * tests/unit/service-worker.test.ts runs this file with a browser of its own making.
 */
/* global self, caches, clients, fetch, indexedDB, Request, Response, URL */

const OFFLINE = "/offline.html";
/** The build writes a hash of offline.html here (scripts/stamp-worker.mjs), so that a new one replaces the old one. */
const CACHE = "timesphere-offline-__STAMP__";
const OURS = "timesphere-";
const CONFIG = "/api/app/config";
const ASK_EVERY_MS = 60 * 60 * 1000;

self.addEventListener("install", (event) => {
  // "reload": not from the browser's own cache.
  event.waitUntil(caches.open(CACHE).then((cache) => cache.add(new Request(OFFLINE, { cache: "reload" }))).then(() => self.skipWaiting()));
});

async function takeOver() {
  for (const name of await caches.keys()) if (name.startsWith(OURS) && name !== CACHE) await caches.delete(name);
  if (self.registration.navigationPreload) await self.registration.navigationPreload.enable();
  await clients.claim();
}
self.addEventListener("activate", (event) => event.waitUntil(takeOver()));

/* ---------- Page loads ---------- */

/** A page of the app, and nothing else: what the API or an upload answers is not this worker's business, not even when it is opened in a tab. */
function isPage(request) {
  if (request.mode !== "navigate" || request.method !== "GET") return false;
  const url = new URL(request.url);
  return url.origin === self.location.origin && !/^\/(?:api|uploads)(?:\/|$)/.test(url.pathname);
}

async function load(event) {
  try {
    return (await event.preloadResponse) || (await fetch(event.request));
  } catch {
    const cache = await caches.open(CACHE);
    return (await cache.match(OFFLINE)) || Response.error();
  }
}
self.addEventListener("fetch", (event) => {
  if (!isPage(event.request)) return;
  event.respondWith(load(event));
  event.waitUntil(mindTheSwitch());
});

/* ---------- The kill switch ---------- */

let askedAt = 0;
async function mindTheSwitch() {
  if (Date.now() - askedAt < ASK_EVERY_MS) return;
  askedAt = Date.now();
  try {
    const answer = await fetch(CONFIG, { cache: "no-store", credentials: "omit" });
    if (!answer.ok || (await answer.json()).serviceWorker !== false) return;
  } catch {
    // Not reached, or not the API that answered: that is no order to stop.
    return;
  }
  for (const name of await caches.keys()) if (name.startsWith(OURS)) await caches.delete(name);
  await self.registration.unregister();
}

/* ---------- Pushes ---------- */

const NEUTRAL = { title: "TimeSphere", body: "You have a new notification.", url: "/app", tag: "notice" };
const WORDS = 200;

/** Which device this browser is for whoever is signed in. Written by the page (src/lib/pwa/device-record.ts). null: nobody. */
function readDevice() {
  return new Promise((resolve) => {
    const opening = indexedDB.open("timesphere-push", 1);
    opening.onupgradeneeded = () => opening.result.createObjectStore("device");
    opening.onerror = () => resolve(null);
    opening.onsuccess = () => {
      const db = opening.result;
      const asking = db.transaction("device").objectStore("device").get("here");
      asking.onerror = () => { db.close(); resolve(null); };
      asking.onsuccess = () => { db.close(); resolve(asking.result || null); };
    };
  });
}

/** Only a page of the signed-in app on this address. */
function safePath(value) {
  if (typeof value !== "string" || !/^\/app(?:[/?#]|$)/.test(value) || value.includes("\\")) return NEUTRAL.url;
  const url = new URL(value, self.location.origin);
  return url.origin === self.location.origin && /^\/app(?:\/|$)/.test(url.pathname) ? url.pathname + url.search + url.hash : NEUTRAL.url;
}
const text = (value, otherwise) => (typeof value === "string" && value !== "" ? value.slice(0, WORDS) : otherwise);

/** What to show. For another device than the one known here, such as the person's before a sign-out without a connection: that there is something, and no more. */
async function read(data) {
  let payload = null;
  try {
    payload = data ? data.json() : null;
  } catch {
    // Not from our server.
  }
  const device = await readDevice().catch(() => null);
  if (!payload || !device || payload.d !== device.id) return NEUTRAL;
  return { title: text(payload.title, NEUTRAL.title), body: text(payload.body, NEUTRAL.body), url: safePath(payload.url), tag: text(payload.tag, NEUTRAL.tag) };
}

/** Safari ends a subscription that shows nothing, also when the app is open. */
const mustAlwaysShow = () => /^((?!chrome|android|crios|fxios).)*safari/i.test(self.navigator.userAgent);

const inApp = (window) => /^\/app(?:\/|$)/.test(new URL(window.url).pathname);

async function show(event) {
  const { title, body, url, tag } = await read(event.data);
  // Somebody is looking at the app: it shows its own notices.
  const windows = await clients.matchAll({ type: "window", includeUncontrolled: true });
  if (!mustAlwaysShow() && windows.some((w) => w.focused && w.visibilityState === "visible" && inApp(w))) return;
  await self.registration.showNotification(title, { body, tag, renotify: tag.startsWith("chat-"), icon: "/icons/icon-192.png", badge: "/icons/badge-96.png", data: { url } });
}
self.addEventListener("push", (event) => event.waitUntil(show(event)));

async function open(path) {
  const windows = await clients.matchAll({ type: "window", includeUncontrolled: true });
  const app = windows.find(inApp);
  if (!app) return clients.openWindow(path);
  // The page goes there itself (src/lib/pwa/worker.ts). Loading it anew would lose what somebody is writing.
  await app.focus();
  app.postMessage({ type: "timesphere-open", path });
}
self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil(open(safePath(event.notification.data && event.notification.data.url)));
});
