import { test as base, expect, type Browser, type BrowserContext, type Page } from "@playwright/test";
import { serve } from "./server/http.ts";

declare global {
  interface Window {
    chat: any;
    openChat: any;
    lib: any;
    Raw: any;
    raw: any;
    inside: any;
    signingKeysOf: any;
    uid: any;
    store: any;
    parts: any;
    wasmMemory: any;
  }
}
export const ASHA = "u1";
export const BEN = "u2";
export type Site = Awaited<ReturnType<typeof serve>>;
type Target = { person: string; device: string };

/** One browser of one person. */
export class Seat {
  constructor(
    public page: Page,
    public context: BrowserContext,
    public site: Site,
    public user: string,
    public device: string,
    public path = "/"
  ) {}
  async open(more: object = {}) {
    await this.page.goto(this.site.origin + this.path);
    await this.page.waitForFunction(() => window.openChat);
    await this.page.evaluate(async (settings) => { window.chat = await window.openChat(settings); }, { workspace: "w1", me: this.user, device: this.device, ...more });
    return this;
  }
  /** Calls one thing of TestChat. */
  do(method: string, ...args: unknown[]): Promise<any> {
    return this.page.evaluate(([name, list]) => window.chat[name as string](...(list as unknown[])), [method, args] as const);
  }
  get(name: string): Promise<any> {
    return this.page.evaluate((key) => window.chat[key], name);
  }
  /** All devices the server knows. */
  named(...people: string[]): Target[] {
    return people.flatMap((person) => [...this.site.office.person(person).devices].filter(([, held]) => held.keys.keys).map(([device]) => ({ person, device })));
  }
  send(to: string, text: string, devices = this.named(this.user, to), kind?: string) {
    return this.do("send", to, text, devices, kind);
  }
  async texts(): Promise<string[]> {
    return ((await this.do("messages")) as { text: string }[]).map((message) => message.text).sort();
  }
  async receive() {
    await this.do("receive");
    return this.texts();
  }
  get inbox() {
    return this.site.office.device(this.user, this.device).inbox;
  }
  /** Whether the library still holds the three private signing keys. Needs `probe`. */
  signingKeys(): Promise<boolean[]> {
    return this.page.evaluate(() => window.signingKeysOf(window.inside(window.chat)));
  }
  /** How often this browser called a route. */
  asked(path: string) {
    return this.site.office.requests.filter((request) => request.who === `${this.user}/${this.device}` && request.path === path).length;
  }
}
export const to = (person: string, device: string): Target => ({ person, device });

type Tools = {
  site: Site;
  seat: (user: string, device: string, options?: { identity?: boolean; probe?: boolean }) => Promise<Seat>;
  attacker: (user: string, device: string, options?: { identity?: boolean }) => Promise<Page>;
};
export const test = base.extend<Tools>({
  site: async ({ browserName: _browser }, give) => {
    const site = await serve();
    await give(site);
    await site.stop();
  },
  seat: async ({ browser, site }, give) => {
    const open: BrowserContext[] = [];
    await give(async (user, device, { identity = true, probe = false } = {}) => {
      const context = await (browser as Browser).newContext();
      open.push(context);
      const seat = await new Seat(await context.newPage(), context, site, user, device, probe ? "/probe.html" : "/").open();
      if (identity) await seat.do("makeIdentity");
      return seat;
    });
    for (const context of open) await context.close();
  },
  attacker: async ({ browser, site }, give) => {
    const context = await browser.newContext();
    await give(async (user, device, { identity = true } = {}) => {
      const page = await context.newPage();
      await page.goto(`${site.origin}/probe.html`);
      await page.waitForFunction(() => window.Raw);
      await page.evaluate(async ([name, id, make]) => {
        window.raw = await new window.Raw(name, id).open();
        if (make) await window.raw.makeIdentity();
      }, [user, device, identity] as const);
      return page;
    });
    await context.close();
  }
});
export { expect };

/** Another tab of the same browser. Firefox under Playwright sometimes never loads anything in a second tab: then a new one is opened. */
export async function secondTab(first: Seat): Promise<Seat> {
  for (let attempt = 1; ; attempt++) {
    const page = await first.context.newPage();
    try {
      await page.goto(first.site.origin + first.path, { timeout: 10_000 });
      await page.waitForFunction(() => window.openChat);
      return new Seat(page, first.context, first.site, first.user, first.device, first.path);
    } catch (error) {
      if (attempt === 3) throw error;
      console.log("a second tab that didn't load, attempt", attempt);
    }
  }
}

/** The person compares the two numbers and presses "They match" on both. */
export async function join(main: Seat, joining: Seat) {
  await main.do("refresh");
  await joining.do("refresh");
  expect(await main.do("deviceNumber", joining.device)).toBe(await joining.do("deviceNumber", joining.device));
  await main.do("approve", await main.do("joining", joining.device));
  await joining.do("refresh");
  await joining.do("acceptIdentity", await joining.do("joining", joining.device));
}

/** Everybody but `victim` gets these keys for them. */
export function swap(site: Site, victim: string, fake: Record<string, any>) {
  const name = `@${victim}:w1`;
  site.office.malice.query = (answer, asker) => {
    if (asker === name || !answer.device_keys[name]) return;
    answer.device_keys[name] = fake.devices;
    answer.master_keys[name] = fake.master;
    answer.self_signing_keys[name] = fake.selfSigning;
  };
}

/** Lets the attacker set up a whole second identity under this person's name, with the device FAKE, then hides it again from everybody. */
export async function fakeOf(victim: string, site: Site, attacker: Tools["attacker"]) {
  const { office } = site;
  const name = `@${victim}:w1`;
  const real = office.people.get(name);
  office.people.delete(name);
  const page = await attacker(victim, "FAKE");
  const made = office.people.get(name)!;
  const fake = structuredClone({ master: made.master, userSigning: made.userSigning, selfSigning: made.selfSigning, devices: { FAKE: made.devices.get("FAKE")!.keys } });
  if (real) {
    real.devices.set("FAKE", made.devices.get("FAKE")!);
    office.people.set(name, real);
  }
  return { page, fake };
}
/** The texts the attacker's page could open. */
export const read = (page: Page): Promise<string[]> =>
  page.evaluate(async () => (await window.raw.receive()).map((event: any) => (event.raw.content?.body ? JSON.parse(event.raw.content.body).text : event.kind)));
