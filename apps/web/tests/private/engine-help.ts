/** Browsers of people that run the product's engine (pages/engine.ts) against the made-up server with the product's routes. */
import { expect, test as base, type Browser, type BrowserContext, type Page } from "@playwright/test";
import { serve } from "./server/http.ts";
import type { Asked } from "./server/private-api.ts";

declare global {
  interface Window {
    door: any;
    signIn: any;
    load: any;
    signOut: any;
    setAccessToken: any;
    useAuthStore: any;
    useBuddy: any;
    useBuddyShell: any;
    hear: any;
  }
}
export const ASHA = "u1";
export const BEN = "u2";
export const CHEN = "u3";
/** Three browsers run beside each other, and WebKit is slow here. */
const PATIENCE = 60_000;
export type Site = Awaited<ReturnType<typeof serve>>;

export class Desk {
  constructor(
    readonly page: Page,
    readonly context: BrowserContext,
    readonly site: Site,
    readonly user: string,
    readonly browser: string
  ) {}
  /** The page, signed in, with the door loaded and nothing opened. */
  async load() {
    await this.page.goto(`${this.site.origin}/engine.html`);
    await this.page.waitForFunction(() => window.signIn);
    await this.page.evaluate(async ([user, browser]) => {
      window.signIn(user, browser);
      await window.load();
    }, [this.user, this.browser] as const);
    return this;
  }
  /** Calls something of the door. What it throws comes back as `!CODE`. A chat that is given by its number alone is the one on the screen, as a screen would name it. */
  do(name: string, ...given: unknown[]): Promise<any> {
    const takesChat = ["sendText", "retry", "deleteForBoth", "goOn", "numbersMatch", "numbersDiffer", "securityNumberOf", "repliedTo"].includes(name);
    return this.page.evaluate(
      ([name, given, takesChat]) =>
        Promise.resolve()
          .then(() => {
            const { chats } = window.door.usePrivate.getState();
            const [first, ...rest] = given;
            const chat = takesChat && typeof first === "number" ? { chatId: first, userId: chats.find((one: any) => one.view.id === first)?.view.person.id } : first;
            return window.door[name](...(given.length ? [chat, ...rest] : []));
          })
          .catch((error: any) => `!${window.door.whyOf(error) ?? error}`),
      [name, given, takesChat] as [string, unknown[], boolean]
    );
  }
  get state(): Promise<any> {
    return this.page.evaluate(() => window.door.usePrivate.getState());
  }
  phase = async () => (await this.state).phase;
  async open() {
    await this.do("openPrivate");
    return this;
  }
  async setUp(name = "Laptop") {
    await this.open();
    // eslint-disable-next-line sonarjs/no-hardcoded-passwords -- the made-up server's password for made-up people
    expect(await this.do("setUp", { name, password: "right" })).toBeUndefined();
    return this;
  }
  /** As after a reload of the page. */
  async reload() {
    await this.load();
    return this.open();
  }
  /** The live connection says that something of Private chat changed. */
  event = () => this.page.evaluate(() => window.hear());
  chat = async (id = 1) => (await this.state).chats.find((one: any) => one.view.id === id);
  /** What stands in the chat: texts as they are, everything else by its name. */
  async lines(id = 1): Promise<string[]> {
    return ((await this.chat(id))?.lines ?? []).map((one: any) => (one.line === "MESSAGE" ? (one.message.text ?? `(${one.message.is.toLowerCase()})`) : `(${one.line.toLowerCase()})`));
  }
  /** After the live event, until the chat shows exactly this. */
  async shows(lines: string[], id = 1) {
    // The live connection speaks for each message that comes. Here once every other second, for whatever comes meanwhile.
    let spoke = 0;
    const now = async () => {
      if (Date.now() - spoke > 2000) {
        spoke = Date.now();
        await this.event();
      }
      return this.lines(id);
    };
    await expect.poll(now, { timeout: PATIENCE }).toEqual(lines);
  }
  /** Until the server has everything of this chat. */
  async sent(id = 1) {
    await expect.poll(async () => (await this.chat(id)).outgoing, { timeout: PATIENCE }).toEqual([]);
  }
  /** Until sending has stopped. */
  async notSent(id = 1): Promise<string> {
    await expect.poll(async () => (await this.chat(id)).outgoing[0]?.state, { timeout: PATIENCE }).toBe("STOPPED");
    return (await this.chat(id)).outgoing[0].why;
  }
  async say(text: string, id = 1) {
    expect(await this.do("sendText", id, text)).toMatch(/^[0-9a-f-]{36}$/);
    await this.sent(id);
  }
  get here() {
    return this.site.api.here(this.user, this.browser)!;
  }
  /** Copies that wait at the server for this device. */
  get waiting() {
    return this.site.api.waiting.filter((one) => one.device === this.here?.id);
  }
  asked = (path: string | RegExp): Asked[] => this.site.api.asked.filter((one) => one.who === this.user && one.browser === this.browser && (typeof path === "string" ? `${one.method} ${one.path}` === path : path.test(`${one.method} ${one.path}`)));
}

type Tools = {
  site: Site;
  /** A browser of a person, signed in. */
  desk: (user: string, browser?: string) => Promise<Desk>;
  /** Two people who have set up, and their chat, which is number 1. */
  pair: () => Promise<[Desk, Desk]>;
};
export const test = base.extend<Tools>({
  site: async ({ browserName: _browser }, give) => {
    const site = await serve();
    await give(site);
    await site.stop();
  },
  desk: async ({ browser, site }, give) => {
    const open: BrowserContext[] = [];
    await give(async (user, name = `browser-of-${user}`) => {
      const context = await (browser as Browser).newContext();
      open.push(context);
      return new Desk(await context.newPage(), context, site, user, name).load();
    });
    for (const context of open) await context.close();
  },
  pair: async ({ desk }, give) => {
    await give(async () => {
      const [asha, ben] = [await (await desk(ASHA)).setUp(), await (await desk(BEN)).setUp()];
      expect(await asha.do("openChatWith", BEN)).toBe(1);
      return [asha, ben];
    });
  }
});
export { expect };

/** The two numbers are compared, and "They match" is pressed on both. */
export async function letIn(main: Desk, joining: Desk) {
  const id = joining.here.id;
  const [there, here] = [await joining.do("joining", id), await main.do("joining", id)];
  expect(there.number).toMatch(/^(\d{5} ){11}\d{5}$/);
  expect(here.number).toBe(there.number);
  expect(await main.do("joinMatches", here.compared)).toBeUndefined();
  expect(await joining.do("joinMatches", there.compared)).toBeUndefined();
}

/** A real person whose device is not the product: it seals whatever it likes, with the library itself (pages/probe.ts). */
export class Villain {
  n = 0;
  prev: string | null = null;
  constructor(
    readonly page: Page,
    readonly site: Site,
    readonly user: string,
    readonly id: string
  ) {}
  /** One text for this desk. `over` changes the envelope, `more` what the server says of it. */
  async write(to: Desk, over: Record<string, unknown> = {}, more: { chatId?: number; messageId?: string; commitment?: string; silent?: boolean } = {}) {
    const chatId = more.chatId ?? 1;
    const made = await this.page.evaluate(async ([user, id, person, device, n, prev, over]) => {
      const { raw, parts } = window as any;
      await raw.refresh(person);
      const { utf8, toBase64, randomBytes, hmac, hmacKey, sha256 } = parts.webcrypto;
      const whole = { v: 1, kind: "TEXT", workspace: "w1", from: user, fromDevice: id, to: person, id: crypto.randomUUID(), n, prev, seen: {}, at: new Date().toISOString(), text: `text ${n}`, ...over };
      const body = JSON.stringify(Object.fromEntries(Object.entries(whole).filter(([, value]) => value !== undefined)));
      const opening = randomBytes(32);
      const commitment = toBase64(await hmac(await hmacKey(opening), utf8(body)));
      const copy = await raw.seal(person, device, "timesphere.private", { body, opening: toBase64(opening), pad: "" });
      return { copy, commitment, id: whole.id as string, hash: toBase64(await sha256(utf8(body))) as string };
    }, [this.user, this.id, to.user, to.here.id, over.n ?? this.n + 1, "prev" in over ? over.prev : this.prev, over] as [string, string, string, string, number, string | null, Record<string, unknown>]);
    if (!("n" in over)) Object.assign(this, { n: this.n + 1, prev: made.hash });
    const chat = this.site.api.chats.find((one) => one.id === chatId)!;
    this.site.api.put({ device: to.here.id, chatId, seq: ++chat.seq, messageId: more.messageId ?? made.id, senderId: this.user, senderDeviceId: this.id, commitment: more.commitment ?? made.commitment, silent: more.silent ?? false, sentAt: this.site.api.now(), copy: made.copy });
    return made;
  }
}
/** A tab of its own in this browser. Firefox under Playwright sometimes never loads anything in a second tab: then a new one is opened. */
export async function newTab(context: BrowserContext, address: string): Promise<Page> {
  for (let attempt = 1; ; attempt++) {
    const page = await context.newPage();
    try {
      await page.goto(address, { timeout: 30_000 });
      return page;
    } catch (error) {
      if (attempt === 3) throw error;
      console.log("a tab that didn't load, attempt", attempt);
    }
  }
}
/** Such a person, who has set up, and has a chat with everybody in `desks`, numbered from the next free number. */
export async function villain(context: BrowserContext, site: Site, user: string, ...desks: Desk[]): Promise<Villain> {
  const page = await newTab(context, `${site.origin}/probe.html`);
  const id = crypto.randomUUID();
  await page.waitForFunction(() => (window as any).Raw);
  await page.evaluate(async ([user, id]) => {
    const all = window as any;
    all.raw = await new all.Raw(user, id).open();
    await all.raw.makeIdentity();
  }, [user, id] as const);
  site.api.devices.push({ id, user, browser: "villain", name: "Raw", state: "ACTIVE", main: true, share: "", at: site.api.now() });
  for (const desk of desks) await desk.do("openChatWith", user);
  return new Villain(page, site, user, id);
}

/** The names of all databases of Private chat in this browser. Firefox and WebKit know `databases` as well. */
export const stores = (page: Page): Promise<string[]> => page.evaluate(async () => (await indexedDB.databases()).map((one) => one.name!).filter((name) => name.startsWith("timesphere-private")).sort());
