/**
 * The service worker (public/sw.js), run as the browser runs it, in a world made up here.
 *
 * What must hold: it stores the offline page and nothing else, it never touches an answer of the API, it shows words only for this browser's own device, it opens
 * only pages of the app, and the server can switch it off.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createContext, runInContext } from "node:vm";
import { beforeEach, describe, expect, it, vi } from "vitest";

const file = (path: string) => readFileSync(resolve(__dirname, "../..", path), "utf8");
const SOURCE = file("public/sw.js");
const ORIGIN = "https://acme.example.test";
const CHROME = "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36";
const SAFARI = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1";

type Shown = { title: string; options: { body: string; tag: string; renotify: boolean; actions?: { action: string }[]; data: { url: string; approve?: string; device?: string } } };

function world({ device = null as { id: string } | null, userAgent = CHROME, windows = [] as { url: string; focused: boolean; visibilityState: string }[] } = {}) {
  const stored = new Map<string, Map<string, unknown>>();
  const shown: Shown[] = [];
  const opened: string[] = [];
  const listeners = new Map<string, (event: unknown) => void>();
  const unregister = vi.fn(async () => true);
  const net = vi.fn(async (_request: unknown, _init?: RequestInit): Promise<Response> => new Response("page"));
  const pages = windows.map((w) => ({ ...w, focus: vi.fn(async () => undefined), postMessage: vi.fn() }));
  const caches = {
    open: async (name: string) => {
      const box = stored.get(name) ?? stored.set(name, new Map()).get(name)!;
      return { add: async (request: Request) => void box.set(new URL(request.url).pathname, await net(request)), match: async (path: string) => box.get(path) };
    },
    keys: async () => [...stored.keys()],
    delete: async (name: string) => stored.delete(name)
  };
  const clients = { matchAll: async () => pages, claim: vi.fn(async () => undefined), openWindow: async (path: string) => void opened.push(path) };
  /** Only what readDevice() uses. */
  const indexedDB = {
    open: () => {
      const answer = <T,>(result: T) => {
        const request: { result: T; onsuccess?: () => void; onerror?: () => void } = { result };
        queueMicrotask(() => request.onsuccess?.());
        return request;
      };
      return answer({ close: () => undefined, transaction: () => ({ objectStore: () => ({ get: () => answer(device ?? undefined) }) }) });
    }
  };
  class AbsoluteRequest extends Request {
    constructor(path: string, init?: RequestInit) {
      super(new URL(path, ORIGIN), init);
    }
  }
  const self = {
    location: { origin: ORIGIN },
    navigator: { userAgent },
    skipWaiting: vi.fn(async () => undefined),
    addEventListener: (type: string, listener: (event: unknown) => void) => listeners.set(type, listener),
    registration: { unregister, showNotification: async (title: string, options: Shown["options"]) => void shown.push({ title, options }) }
  };
  // eslint-disable-next-line sonarjs/code-eval -- our own worker file, run in a sandbox of the test
  runInContext(SOURCE, createContext({ self, caches, clients, indexedDB, fetch: net, AbortSignal, Request: AbsoluteRequest, Response, URL }));

  /** null: the worker left it to the browser. */
  const send = async (type: string, event: object = {}): Promise<Response | null> => {
    const waits: Promise<unknown>[] = [];
    let answer: Promise<Response> | null = null;
    listeners.get(type)!({ ...event, waitUntil: (p: Promise<unknown>) => waits.push(p), respondWith: (p: Promise<Response>) => (answer = p) });
    const result = answer === null ? null : await (answer as Promise<Response>);
    await Promise.all(waits);
    return result;
  };
  const request = (path: string, patch: object = {}) => send("fetch", { request: { url: new URL(path, ORIGIN).href, method: "GET", mode: "navigate", ...patch } });
  const push = (payload: unknown) => send("push", { data: { json: () => (typeof payload === "string" ? JSON.parse(payload) : payload) } });
  const click = (url: unknown) => send("notificationclick", { notification: { close: vi.fn(), data: { url } } });
  const pressLast = (action: string) => {
    const { data, tag } = shown.at(-1)!.options;
    return send("notificationclick", { action, notification: { close: vi.fn(), data, tag } });
  };
  return { stored, shown, opened, unregister, net, pages, clients, self, send, request, push, click, pressLast };
}

describe("what the worker stores", () => {
  it("the offline page and nothing else, also after pages, files and answers have gone by", async () => {
    const w = world();
    await w.send("install");
    for (const path of ["/app", "/app/profile?tab=account", "/api/users", "/uploads/a.pdf", "/assets/index-1.js"]) await w.request(path);
    expect([...w.stored.values()].flatMap((box) => [...box.keys()])).toEqual(["/offline.html"]);
    expect(SOURCE.match(/\.(?:put|addAll|add)\(/g)).toEqual([".add("]);
  });

  it("a new release removes the old page, and only our own stores", async () => {
    const w = world();
    w.stored.set("timesphere-offline-old", new Map());
    w.stored.set("somebody-elses", new Map());
    await w.send("install");
    await w.send("activate");
    expect([...w.stored.keys()]).toEqual(["somebody-elses", "timesphere-offline-__STAMP__"]);
    expect(w.self.skipWaiting).toHaveBeenCalled();
    expect(w.clients.claim).toHaveBeenCalled();
  });

  it("the build names the store after the page's content", () => {
    expect(SOURCE).toContain("__STAMP__");
    expect(file("package.json")).toMatch(/vite build && node scripts\/stamp-worker\.mjs && node scripts\/precompress\.mjs/);
  });
});

describe("which requests it answers", () => {
  it.each([
    ["an answer of the API", "/api/hr/salary", {}],
    ["the API opened in a tab", "/api", {}],
    ["an uploaded file", "/uploads/x.png", {}],
    ["a script", "/assets/index.js", { mode: "no-cors" }],
    ["a request of the page", "/app/data", { mode: "cors" }],
    ["a form", "/app", { method: "POST" }],
    ["another site", "https://elsewhere.example/app", {}]
  ])("not %s", async (_what, path, patch) => {
    const w = world();
    expect(await w.request(path, patch)).toBeNull();
    expect(w.net).not.toHaveBeenCalled();
  });

  it("a page comes from the network, and without one says that you are offline", async () => {
    const w = world();
    w.net.mockImplementation(async (r) => new Response(r instanceof Request ? "offline page" : "fresh page"));
    await w.send("install");
    expect(await (await w.request("/app"))!.text()).toBe("fresh page");
    w.net.mockRejectedValue(new TypeError("Failed to fetch"));
    expect(await (await w.request("/app/tickets"))!.text()).toBe("offline page");
  });

  it("a server's error page is shown as it is", async () => {
    const w = world();
    w.net.mockResolvedValue(new Response("down", { status: 502 }));
    expect((await w.request("/app"))!.status).toBe(502);
  });

  it("the offline page needs nothing from elsewhere and runs no script, which the security header would refuse", () => {
    const page = file("public/offline.html");
    expect(page).not.toMatch(/<script|\bsrc=|<link|\son\w+=/i);
    expect(page).toContain("You are offline");
  });
});

describe("the kill switch", () => {
  const config = (answer: () => Response) => async (r: unknown) => (r === "/api/app/config" ? answer() : new Response("page"));

  it("removes the worker and what it stored", async () => {
    const w = world();
    await w.send("install");
    w.net.mockImplementation(config(() => Response.json({ serviceWorker: false })));
    await w.request("/app");
    expect(w.unregister).toHaveBeenCalledTimes(1);
    expect(w.stored.size).toBe(0);
  });

  it.each([
    ["true", () => Response.json({ serviceWorker: true })],
    ["an error", () => Response.json({ serviceWorker: false }, { status: 500 })],
    ["the app's page instead of an answer", () => new Response("<!doctype html>")]
  ])("%s is no order to stop, and it asks only now and then", async (_what, answer) => {
    const w = world();
    w.net.mockImplementation(config(answer));
    await w.request("/app");
    await w.request("/app/tickets");
    expect(w.unregister).not.toHaveBeenCalled();
    expect(w.net.mock.calls.filter(([r]) => r === "/api/app/config")).toHaveLength(1);
  });
});

describe("a push", () => {
  const payload = { d: "device-1", title: "Meera Joshi", body: "New message", url: "/app/chat/7", tag: "chat-7" };
  const neutral = { title: "TimeSphere", options: { body: "You have a new notification.", data: { url: "/app" } } };

  it("for this device is shown as sent", async () => {
    const w = world({ device: { id: "device-1" } });
    await w.push(payload);
    expect(w.shown).toMatchObject([{ title: "Meera Joshi", options: { body: "New message", tag: "chat-7", renotify: true, data: { url: "/app/chat/7" } } }]);
  });

  it.each([
    ["somebody who used this browser before", { id: "device-2" }],
    ["nobody, after signing out", null]
  ])("when the browser belongs to %s says only that there is something", async (_who, device) => {
    const w = world({ device });
    await w.push(payload);
    expect(w.shown).toMatchObject([neutral]);
    expect(JSON.stringify(w.shown)).not.toContain("Meera");
  });

  it("that can't be read is neutral too", async () => {
    const w = world({ device: { id: "device-1" } });
    await w.push("{");
    await w.push(null);
    expect(w.shown).toMatchObject([neutral, neutral]);
  });

  // eslint-disable-next-line sonarjs/code-eval -- addresses the worker must never open
  it.each(["https://evil.example/app", "//evil.example/app", "/app\\..\\x", "/api/files/1", "/application", "javascript:alert(1)", "/app/../api/files/1", 7, undefined])("never opens %s", async (url) => {
    const w = world({ device: { id: "device-1" } });
    await w.push({ ...payload, url });
    expect(w.shown[0]!.options.data.url).toBe("/app");
    await w.click(url);
    expect(w.opened).toEqual(["/app"]);
  });

  const looking = { url: `${ORIGIN}/app/tickets`, focused: true, visibilityState: "visible" };
  it("is not shown while somebody is looking at the app", async () => {
    const w = world({ device: { id: "device-1" }, windows: [looking] });
    await w.push(payload);
    expect(w.shown).toEqual([]);
  });
  it.each([
    ["the window is behind another", { ...looking, focused: false }, CHROME],
    ["it is a public page of the site", { ...looking, url: `${ORIGIN}/careers` }, CHROME],
    ["it is Safari, which ends silent subscriptions", looking, SAFARI]
  ])("is shown when %s", async (_why, window, userAgent) => {
    const w = world({ device: { id: "device-1" }, windows: [window], userAgent });
    await w.push(payload);
    expect(w.shown).toHaveLength(1);
  });

  it("pressed, it uses the open app without loading it anew, so nothing being written is lost", async () => {
    const w = world({ windows: [{ ...looking, focused: false }] });
    await w.click("/app/open/n1");
    expect(w.pages[0]!.focus).toHaveBeenCalled();
    expect(w.pages[0]!.postMessage).toHaveBeenCalledWith({ type: "timesphere-open", path: "/app/open/n1" });
    expect(w.opened).toEqual([]);
  });
});

describe("the button that approves", () => {
  const SECRET = "s".repeat(43);
  const payload = { d: "device-1", title: "Acme", body: "Asha Rao asks for leave: 12 Jan 2027, 1 day", url: "/app/open/n1", tag: "notice-n1", approve: SECRET };
  const mine = { device: { id: "device-1" } };
  async function pressed(answer: () => Promise<Response>) {
    const w = world(mine);
    w.net.mockImplementation(answer);
    await w.push(payload);
    await w.pressLast("approve");
    return w;
  }

  it("is there only when the server sent a secret, so an older server gives none", async () => {
    const w = world(mine);
    for (const approve of [SECRET, undefined, "short", 7, `${SECRET}<`]) await w.push({ ...payload, approve });
    expect(w.shown.map((n) => n.options.actions?.map((a) => a.action))).toEqual([["approve", "open"], undefined, undefined, undefined, undefined]);
    expect(w.shown[1]!.options.data).toEqual({ url: "/app/open/n1" });
  });

  it("is not there, nor the words or the secret, when the browser belongs to somebody else now", async () => {
    const w = world({ device: { id: "device-2" } });
    await w.push(payload);
    expect(w.shown[0]!.options.actions).toBeUndefined();
    expect(JSON.stringify(w.shown)).not.toMatch(/Asha|sss/);
  });

  it("sends the secret and the device, and nothing of the browser's: no cookie, no address of a page", async () => {
    const w = await pressed(async () => Response.json({ result: "APPROVED" }));
    expect(w.net).toHaveBeenCalledTimes(1);
    const [address, init] = w.net.mock.calls[0]!;
    expect(address).toBe("/api/push/approve");
    expect(init).toMatchObject({ method: "POST", credentials: "omit", cache: "no-store", redirect: "error" });
    expect(JSON.parse(String(init!.body))).toEqual({ secret: SECRET, device: "device-1" });
  });

  it("says Approved when the server says so, without a second button, and opens the request", async () => {
    const w = await pressed(async () => Response.json({ result: "APPROVED" }));
    expect(w.shown).toHaveLength(2);
    expect(w.shown[1]).toMatchObject({ title: "Approved", options: { tag: "notice-n1", data: { url: "/app/open/n1" } } });
    expect(w.shown[1]!.options.actions).toBeUndefined();
    expect(JSON.stringify(w.shown[1])).not.toContain(SECRET);
    expect(w.opened).toEqual([]);
  });

  it.each([
    ["a refusal", async () => Response.json({ code: "PUSH_NOT_APPROVED" }, { status: 409 }), "Not approved"],
    ["a server that does not know the address", async () => new Response("", { status: 401 }), "Not approved"],
    ["a fault of the server", async () => Response.json({}, { status: 500 }), "No answer"],
    ["no connection", async () => Promise.reject(new TypeError("Failed to fetch")), "No answer"],
    ["a page instead of an answer", async () => new Response("<!doctype html>"), "No answer"],
    ["another answer", async () => Response.json({ result: "PENDING" }), "No answer"]
  ])("never makes a success of %s", async (_what, answer, title) => {
    const w = await pressed(answer);
    expect(w.shown[1]).toMatchObject({ title, options: { data: { url: "/app/open/n1" } } });
    expect(w.shown[1]!.options.body).not.toMatch(/is approved\.$/);
  });

  it("sends nothing after a sign-out, and opens the app", async () => {
    const before = world(mine);
    await before.push(payload);
    const { data, tag } = before.shown[0]!.options;
    const after = world({ device: null });
    await after.send("notificationclick", { action: "approve", notification: { close: vi.fn(), data, tag } });
    expect(after.net).not.toHaveBeenCalled();
    expect(after.opened).toEqual(["/app/open/n1"]);
  });

  it("Open, and a press beside the buttons, approve nothing", async () => {
    const w = world(mine);
    await w.push(payload);
    await w.pressLast("open");
    await w.pressLast("");
    expect(w.net).not.toHaveBeenCalled();
    expect(w.opened).toEqual(["/app/open/n1", "/app/open/n1"]);
  });
});

describe("the page and the server's side of it", () => {
  let html: string;
  beforeEach(() => {
    html = file("index.html");
  });
  it("the page names the manifest the server makes, and pictures that exist", () => {
    expect(html).toContain('rel="manifest" href="/api/app/manifest.webmanifest"');
    const icon = /apple-touch-icon" href="([^"]+)"/.exec(html)![1]!;
    for (const path of [icon, "/icons/icon-192.png", "/icons/icon-512.png", "/icons/icon-maskable-512.png", "/icons/badge-96.png"]) expect(readFileSync(resolve(__dirname, "../../public", `.${path}`)).subarray(1, 4).toString()).toBe("PNG");
  });
  it("nginx lets a browser ask for a new worker each time, and runs it from this address only", () => {
    const nginx = file("nginx.conf.template");
    expect(nginx).toMatch(/worker-src 'self'/);
    // No rule of its own that could cache it: `location /` sends no-cache.
    expect(nginx).not.toMatch(/location[^{]*sw\\?\.js/);
    expect(nginx).toMatch(/location \/ \{[\s\S]*Cache-Control "no-cache" always/);
  });
});
