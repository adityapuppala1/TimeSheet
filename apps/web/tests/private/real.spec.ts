/** The end of step 6: people in browsers of their own write to each other through the real server and the real live connection. Started by real.mjs. */
import { execFileSync } from "node:child_process";
import { join, resolve } from "node:path";
import { expect, test, type Browser, type Page } from "@playwright/test";
import { serve } from "./server/http.ts";

const { PRIVATE_REAL_API: API, PRIVATE_REAL_PASSWORD: PASSWORD = "" } = process.env;
test.skip(!API, "needs the real server: node tests/private/real.mjs");

type Site = Awaited<ReturnType<typeof serve>>;
let site: Site;
test.beforeAll(async () => { site = await serve(join(import.meta.dirname, "dist/real"), API); });
test.afterAll(() => site?.stop());

/** The calls that name a chat get its number here, and the person who is on the screen with it. */
const ABOUT_A_CHAT = ["sendText", "retry", "deleteForBoth", "goOn", "numbersMatch", "securityNumberOf"];
const door = (page: Page, name: string, ...given: unknown[]): Promise<any> =>
  page.evaluate(([name, given, about]) => Promise.resolve().then(() => {
    const { door } = window as any;
    const [chatId, ...rest] = given;
    if (!about) return door[name](...given);
    return door[name]({ chatId, userId: door.usePrivate.getState().chats.find((one: any) => one.view.id === chatId)?.view.person.id }, ...rest);
  }).catch((error: any) => `!${(window as any).door.whyOf(error) ?? error} ${error.say ?? ""}`), [name, given, ABOUT_A_CHAT.includes(name)] as [string, unknown[], boolean]);
const state = (page: Page): Promise<any> => page.evaluate(() => (window as any).door.usePrivate.getState());
const phase = async (page: Page) => (await state(page)).phase;
const lines = async (page: Page): Promise<string[]> => ((await state(page)).chats[0]?.lines ?? []).map((one: any) => (one.line === "MESSAGE" ? (one.message.text ?? `(${one.message.is.toLowerCase()})`) : `(${one.line.toLowerCase()})`));
const shows = (page: Page, all: string[]) => expect.poll(() => lines(page), { timeout: 30_000 }).toEqual(all);

/** Signs in with the password at the real sign-in, starts the real live connection, and opens Private chat. */
async function open(browser: Browser, email: string, how: "setUp" | "startAgain" = "setUp") {
  const page = await (await browser.newContext()).newPage();
  await page.goto(`${site.origin}/engine.html`);
  await page.waitForFunction(() => (window as any).signInForReal);
  const me = await page.evaluate(([email, password]) => (window as any).signInForReal(email, password), [email, PASSWORD]);
  await door(page, "openPrivate");
  expect(await state(page)).toMatchObject({ phase: expect.stringMatching(/SET_UP/), problem: null });
  expect(await door(page, how, { name: "Laptop", password: PASSWORD })).toBeUndefined();
  return { page, me: me as string };
}

test("two people, a second device, a reply and a deleted message, through the real server", async ({ browser }) => {
  const [mira, dev] = [await open(browser, "manager@timesheet.local"), await open(browser, "employee@timesheet.local")];
  expect([await phase(mira.page), await phase(dev.page)]).toEqual(["OPEN", "OPEN"]);
  expect((await state(mira.page)).server).toMatchObject({ mode: "TRIAL", hasIdentity: true, remembered: true });
  expect((await door(mira.page, "findPeople", "Dev")).people.map((one: any) => one.person.id)).toContain(dev.me);

  // Nobody tells the pages anything here: what comes, comes by the live connection.
  const chat = await door(mira.page, "openChatWith", dev.me);
  await door(mira.page, "sendText", chat, "hello");
  await shows(dev.page, ["hello"]);
  expect((await state(dev.page)).unread).toBe(1);
  await door(dev.page, "sendText", chat, "hello to you", (await state(dev.page)).chats[0].lines[0].message.id);
  await shows(mira.page, ["hello", "hello to you"]);
  const numbers = [await door(mira.page, "securityNumberOf", chat), await door(dev.page, "securityNumberOf", chat)];
  expect(numbers[0].number).toBe(numbers[1].number);
  expect(await door(mira.page, "numbersMatch", chat, numbers[0].key)).toBeUndefined();

  // A second device of Dev, which the first one lets in.
  const phone = await open(browser, "employee@timesheet.local");
  expect(await phase(phone.page)).toBe("WAITING");
  const id = (await state(phone.page)).server.hereId;
  const [there, here] = [await door(phone.page, "joining", id), await door(dev.page, "joining", id)];
  expect(here.number).toBe(there.number);
  expect(await door(dev.page, "joinMatches", here.compared)).toBeUndefined();
  expect(await door(phone.page, "joinMatches", there.compared)).toBeUndefined();
  await expect.poll(() => phase(phone.page)).toBe("OPEN");
  await door(mira.page, "sendText", chat, "to both");
  // Mira's "hello" was not for this device.
  await shows(phone.page, ["(earlier)", "to both"]);
  await door(phone.page, "sendText", chat, "from the phone");
  await shows(mira.page, ["hello", "hello to you", "to both", "from the phone"]);
  await shows(dev.page, ["hello", "hello to you", "to both", "from the phone"]);

  await door(mira.page, "deleteForBoth", chat, (await state(mira.page)).chats[0].lines[0].message);
  await shows(dev.page, ["(deleted)", "hello to you", "to both", "from the phone"]);

  // A long line at once, a reload in the middle of it, and everything is there once.
  await mira.page.evaluate((chat) => { for (let at = 1; at <= 30; at++) (window as any).door.sendText(chat, `no. ${at}`); }, { chatId: chat, userId: dev.me });
  const all = ["(deleted)", "hello to you", "to both", "from the phone", ...Array.from({ length: 30 }, (_, at) => `no. ${at + 1}`)];
  await expect.poll(() => lines(dev.page).then((some) => some.length)).toBeGreaterThan(8);
  await dev.page.reload();
  await dev.page.waitForFunction(() => (window as any).again);
  await dev.page.evaluate(() => (window as any).again());
  await door(dev.page, "openPrivate");
  // The server takes 30 a minute: the others wait, and go by themselves.
  await expect.poll(() => lines(dev.page), { timeout: 90_000 }).toEqual(all);

  // The phone is removed: it closes by itself, and what comes after doesn't reach it.
  expect(await door(dev.page, "removeDevice", id)).toBeUndefined();
  await expect.poll(() => phase(phone.page), { timeout: 30_000 }).toBe("SET_UP");
  await door(mira.page, "sendText", chat, "after");
  await expect.poll(() => lines(dev.page), { timeout: 90_000 }).toEqual([...all, "after"]);

  // Dev starts again elsewhere: the old device closes, and Mira is stopped until she decides.
  const tablet = await open(browser, "employee@timesheet.local", "startAgain");
  await expect.poll(() => phase(dev.page), { timeout: 30_000 }).toBe("SET_UP");
  await door(mira.page, "sendText", chat, "is it still you?");
  const stopped = async () => (await state(mira.page)).chats[0].outgoing.map((one: any) => one.why);
  await expect.poll(stopped).toEqual(["IDENTITY_CHANGED"]);
  expect((await door(mira.page, "keyChanges", chat)).server.events.slice(0, 2).map((one: any) => one.what)).toEqual(["SET_UP", "STARTED_AGAIN"]);
  // She had compared, so she must compare again.
  const now = await door(mira.page, "securityNumberOf", chat);
  expect(now.number).not.toBe(numbers[0].number);
  expect(await door(mira.page, "goOn", chat, now.key)).toMatch(/MUST_COMPARE/);
  expect(await door(mira.page, "numbersMatch", chat, now.key)).toBeUndefined();
  await door(mira.page, "retry", chat);
  await shows(tablet.page, ["(earlier)", "is it still you?"]);

  // Dev is erased while Mira's browser is closed: the server doesn't say any more who it was, and her device drops the texts all the same.
  await door(tablet.page, "sendText", chat, "still me");
  await expect.poll(() => lines(mira.page), { timeout: 60_000 }).toContain("still me");
  const before = await lines(mira.page);
  await mira.page.reload();
  const api = resolve(import.meta.dirname, "../../../api");
  execFileSync(process.execPath, [resolve(api, "../../node_modules/tsx/dist/cli.mjs"), resolve(import.meta.dirname, "real-erase.ts"), dev.me], { cwd: api, stdio: "pipe" });
  const back = async () => {
    await mira.page.waitForFunction(() => (window as any).again);
    await mira.page.evaluate(() => (window as any).again());
    await door(mira.page, "openPrivate");
  };
  await back();
  const his = ["hello to you", "from the phone", "still me"];
  const after = before.map((line) => (his.includes(line) ? "(removed)" : line));
  await expect.poll(() => lines(mira.page), { timeout: 30_000 }).toEqual(after);
  // It is so in the store, not only on the screen.
  await mira.page.reload();
  await back();
  expect(await lines(mira.page)).toEqual(after);
  expect(JSON.stringify(await state(mira.page))).not.toMatch(/hello to you|from the phone|still me/);
});
