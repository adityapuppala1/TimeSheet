import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join as path } from "node:path";
import { ASHA, BEN, expect, Seat, secondTab, test } from "./help.ts";
import { headersOfTheProduct } from "./server/http.ts";

test("the product's own CSP: nothing is refused, nothing is loaded before the button, all from our own address", async ({ page, site }) => {
  const asked: string[] = [], errors: string[] = [];
  page.on("request", (request) => asked.push(request.url()));
  page.on("console", (line) => { if (line.type() === "error" || line.type() === "warning") errors.push(line.text()); });
  page.on("pageerror", (error) => errors.push(String(error)));
  await page.addInitScript(() => { (window as any).refused = []; addEventListener("securitypolicyviolation", (event) => (window as any).refused.push(event.violatedDirective)); });
  const answer = await page.goto(site.origin);
  const csp = answer!.headers()["content-security-policy"];
  expect(csp).toBe(headersOfTheProduct()["Content-Security-Policy"]);
  expect(csp).toContain("script-src 'self' 'wasm-unsafe-eval';");
  expect(asked.filter((url) => /crypto|chat|wasm/.test(url))).toEqual([]);
  await page.click("button");
  await expect(page.locator("output")).toHaveText("Private chat is open");
  expect(asked.filter((url) => url.endsWith(".wasm")).length).toBe(1);
  expect(asked.filter((url) => !url.startsWith(site.origin))).toEqual([]);
  expect(await page.evaluate(() => (window as any).refused)).toEqual([]);
  expect(errors.filter((error) => !error.includes("favicon"))).toEqual([]);
});

test("without 'wasm-unsafe-eval' the same page does not open: the check above can fail", async ({ page, site }) => {
  site.pageHeaders["Content-Security-Policy"] = site.pageHeaders["Content-Security-Policy"].replace(" 'wasm-unsafe-eval'", "");
  await page.goto(site.origin);
  await page.waitForFunction(() => window.openChat);
  await expect(page.evaluate(() => window.openChat({ workspace: "w1", me: "u1", device: "A1" }).then(() => "open"))).rejects.toThrow();
});

const half = (page: Seat["page"]) => page.evaluate(async () => {
  const name = (await window.store.names("-vault"))[0];
  const key = (await window.store.copy(name)).secret[0][1] as CryptoKey;
  const out = await crypto.subtle.exportKey("raw", key).then(() => "exported", () => "refused");
  return { kind: key.constructor.name, extractable: key.extractable, out, usages: [...key.usages].sort() };
});

test("the secret half stays a key that can't be exported, over reloads; persist() is asked", async ({ seat }) => {
  const asha = await seat(ASHA, "A1", { probe: true });
  const expected = { kind: "CryptoKey", extractable: false, out: "refused", usages: ["deriveBits", "deriveKey"] };
  expect(await half(asha.page)).toEqual(expected);
  const keys = await asha.get("keys");
  await asha.open();
  expect(await half(asha.page)).toEqual(expected);
  expect(await asha.get("keys")).toEqual(keys); // the same device
  console.log("persist():", await asha.page.evaluate(async () => [isSecureContext, await Promise.race([navigator.storage?.persist?.(), new Promise((done) => setTimeout(() => done("asks the person"), 1500))])]));
});

test("a private window: works while it is open, and starts empty the next time", async ({ browserName, playwright, site, seat }) => {
  const ben = await seat(BEN, "B1");
  const profile = mkdtempSync(path(tmpdir(), "ts-private-"));
  // A context of Chromium and WebKit is a private window already. Firefox needs its own switch.
  const start = () => browserName === "firefox" ? playwright.firefox.launchPersistentContext(profile, { firefoxUserPrefs: { "browser.privatebrowsing.autostart": true } })
    : playwright[browserName].launch().then((browser) => browser.newContext());
  let keys: unknown;
  for (const round of [1, 2]) {
    const context = await start();
    const asha = await new Seat(await context.newPage(), context, site, ASHA, "A1", "/probe.html").open();
    if (round === 1) {
      await asha.do("makeIdentity");
      await ben.send(ASHA, "to a private window");
      expect(await asha.receive()).toEqual(["to a private window"]);
      await asha.open();
      expect(await asha.texts()).toEqual(["to a private window"]);
      keys = await asha.get("keys");
    } else {
      expect(await asha.texts()).toEqual([]);
      expect(await asha.get("keys")).not.toEqual(keys);
    }
    await (browserName === "firefox" ? context.close() : context.browser()!.close());
  }
  rmSync(profile, { recursive: true, force: true });
});

const openIn = (seat: Seat, force: boolean) => seat.page.evaluate((settings) => window.openChat(settings).then((chat: any) => { window.chat = chat; return "open"; }, (error: Error) => error.message), { workspace: "w1", me: seat.user, device: seat.device, force });

test("two tabs: the second waits, and can take over", async ({ seat }) => {
  const asha = await seat(ASHA, "A1"), ben = await seat(BEN, "B1");
  await asha.send(BEN, "from tab 1");
  const tab = await secondTab(asha);
  expect(await openIn(tab, false)).toBe("OTHER_TAB");
  expect(await openIn(tab, true)).toBe("open");
  expect(await asha.get("lost")).toBe(true);
  await expect(asha.send(BEN, "x")).rejects.toThrow("CLOSED");
  await tab.send(BEN, "from tab 2");
  expect(await ben.receive()).toEqual(["from tab 1", "from tab 2"]);
});

test("two tabs: a first tab that hangs is cut off", async ({ seat }) => {
  const asha = await seat(ASHA, "A1"), ben = await seat(BEN, "B1");
  await asha.page.evaluate(() => { setTimeout(() => { const end = Date.now() + 5000; while (Date.now() < end); }, 0); });
  const tab = await secondTab(asha);
  expect(await openIn(tab, true)).toBe("open");
  await tab.send(BEN, "from tab 2");
  await expect.poll(() => asha.get("lost"), { timeout: 15_000 }).toBe(true);
  expect(await ben.receive()).toEqual(["from tab 2"]);
});

test("two tabs without the lock: the same key is used twice and a message is lost", async ({ seat }) => {
  const asha = await seat(ASHA, "A1"), ben = await seat(BEN, "B1");
  await asha.send(BEN, "start");
  await ben.receive();
  await ben.send(ASHA, "answer");
  await asha.receive();
  await asha.context.addInitScript(() => { const held: object[] = []; Object.defineProperty(navigator, "locks", { value: { request: (name: string, ...rest: unknown[]) => { held.push({ name, clientId: "x" }); return Promise.resolve((rest.at(-1) as (lock: object) => unknown)({})); }, query: () => Promise.resolve({ held }) } }); });
  await asha.open();
  const tab = await secondTab(asha);
  expect(await openIn(tab, false)).toBe("open");
  await asha.send(BEN, "tab 1");
  await tab.send(BEN, "tab 2");
  await asha.send(BEN, "tab 1 again"); // each tab keeps the ratchet in memory and doesn't see what the other one did
  await tab.send(BEN, "tab 2 again");
  const texts = (await ben.receive()).filter((text) => text.startsWith("tab"));
  expect(texts.length).toBeLessThan(4);
  expect(await ben.get("problems")).toContain("NOT_OPENED");
});
