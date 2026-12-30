/** Texts that wait before they have a number: they lie in the sealed store before anything is asked of the server, and are sent once, to the person they were written to. */
import { ASHA, BEN, CHEN, expect, newTab, test, type Desk } from "./engine-help.ts";
import type { Asked } from "./server/private-api.ts";

const route = ({ method, path }: Asked) => `${method} ${path.split("?")[0]}`;
const QUERY = "POST /keys/query";
const SEND = "POST /chats/1/messages";
const left = (desk: Desk) => desk.asked(SEND).length;
const outgoing = async (desk: Desk) => ((await desk.chat())?.outgoing ?? []).map((one: any) => [one.text, one.state, one.why]);
const settled = (desk: Desk, ms = 2500) => desk.page.waitForTimeout(ms);
/** Asha gets this for these requests. */
const failing = (...routes: string[]) => (asked: Asked): [number, string] | undefined => (asked.who === ASHA && routes.includes(route(asked)) ? [503, "BUDDY_BUSY"] : undefined);
/** Somebody with the password starts again as Ben. */
async function thiefOf(desk: (user: string, browser?: string) => Promise<Desk>) {
  const thief = await desk(BEN, "elsewhere");
  await thief.open();
  // eslint-disable-next-line sonarjs/no-hardcoded-passwords -- the made-up server's password for made-up people
  await thief.do("startAgain", { name: "Mine", password: "right" });
  return thief;
}
const accept = async (desk: Desk) => expect(await desk.do("goOn", 1, (await desk.do("securityNumberOf", 1)).key)).toBeUndefined();
/** It is written down before the keys are asked for: so once they are asked for, it is there. */
async function waits(desk: Desk, text: string) {
  const before = desk.asked(QUERY).length;
  expect(await desk.do("sendText", 1, text)).toMatch(/^[0-9a-f-]{36}$/);
  await expect.poll(() => desk.asked(QUERY).length).toBeGreaterThan(before);
}

/* ---------- Once, whatever happens in between ---------- */

const POINTS: [string, string, "BEFORE" | "AFTER"][] = [
  ["the one-time keys are asked for", "POST /keys/claim", "BEFORE"],
  ["the keys are asked for", QUERY, "BEFORE"],
  ["the message is on its way", SEND, "BEFORE"],
  ["the server has the message", SEND, "AFTER"]
];
test("a reload while the server is silent, at each of its answers: kept, and sent once", async ({ pair, site }) => {
  const [asha, ben] = await pair();
  const said: string[] = [];
  // The first message is the only one that needs a one-time key.
  for (const [what, at, when] of POINTS) {
    const before = asha.asked(at).length;
    site.api.malice.silent = (asked) => (asked.who === ASHA && route(asked) === at ? when : undefined);
    const id = await asha.do("sendText", 1, what);
    await expect.poll(() => asha.asked(at).length, { message: what }).toBeGreaterThan(before);
    await asha.load();
    site.api.malice = {};
    await asha.open();
    await asha.sent();
    said.push(what);
    expect(await asha.lines(), what).toEqual(said);
    expect([...site.api.messages.keys()].at(-1), what).toBe(id);
    expect(site.api.messages.size, what).toBe(said.length);
  }
  await ben.shows(said);
  // Nothing of it is left.
  await asha.reload();
  await settled(asha);
  expect([await outgoing(asha), site.api.messages.size]).toEqual([[], said.length]);
});

test("a tab that ends after each single writing of its store: kept, and sent once", async ({ pair, site }) => {
  const [asha, ben] = await pair();
  await asha.say("one");
  const said = ["one"];
  let ended = 0;
  for (let writes = 1; writes <= 5; writes++) {
    await asha.page.evaluate((writes) => {
      const all = window as any;
      const { transaction } = IDBDatabase.prototype;
      const query = navigator.locks.query.bind(navigator.locks);
      all.ended = false;
      let done = 0;
      IDBDatabase.prototype.transaction = function (this: IDBDatabase, ...given: any[]) {
        const made: IDBTransaction = (transaction as any).apply(this, given);
        if (this.name.endsWith("-vault") && given[1] === "readwrite") made.addEventListener("complete", () => { all.ended ||= ++done === writes; });
        return made;
      } as any;
      // Everything asks for the lock before its next step, and never gets an answer any more.
      navigator.locks.query = () => (all.ended ? new Promise(() => {}) : query());
    }, writes);
    const text = `after ${writes}`;
    await asha.do("sendText", 1, text);
    said.push(text);
    await expect.poll(async () => (await asha.page.evaluate(() => (window as any).ended)) || (await asha.chat()).outgoing.length === 0).toBe(true);
    if ((await asha.chat()).outgoing.length) ended++;
    await asha.reload();
    await asha.sent();
    expect(await asha.lines(), text).toEqual(said);
    expect(site.api.messages.size, text).toBe(said.length);
  }
  // Written down, and sealed: at least these two came before the message left.
  expect(ended).toBeGreaterThanOrEqual(2);
  await ben.shows(said);
  expect((await ben.chat()).lines.map((line: any) => line.message.n)).toEqual(said.map((_, at) => at + 1));
});

test("several that wait: after a reload the same ones in the same order, without the one that was discarded", async ({ pair, site }) => {
  const [asha, ben] = await pair();
  await asha.say("one");
  await ben.shows(["one"]);
  site.api.malice.fail = failing(QUERY);
  for (const text of ["two", "three", "four"]) await asha.do("sendText", 1, text);
  await asha.page.evaluate(() => {
    const [chat] = window.door.usePrivate.getState().chats;
    window.door.deleteForBoth({ chatId: 1, userId: "u2" }, chat.lines[0].message);
  });
  const three = (await asha.chat()).outgoing[1];
  expect(await asha.do("discard", three.id)).toBe(true);
  await asha.reload();
  expect((await asha.chat()).outgoing.map((one: any) => one.text ?? one.kind)).toEqual(["two", "four", "DELETE"]);
  // Another one, and another reload: it comes last.
  await asha.do("sendText", 1, "five");
  await settled(asha, 1000);
  await asha.reload();
  expect((await asha.chat()).outgoing.map((one: any) => one.text ?? one.kind)).toEqual(["two", "four", "DELETE", "five"]);
  expect(left(asha)).toBe(1);
  site.api.malice = {};
  await asha.page.evaluate(() => window.dispatchEvent(new Event("online")));
  await asha.sent();
  await ben.shows(["(deleted)", "two", "four", "five"]);
  expect(site.api.messages.size).toBe(5);
});

test("two tabs: the one that takes over has the text that waited, and it is sent once", async ({ pair, site }) => {
  const [asha, ben] = await pair();
  await asha.say("one");
  site.api.malice.fail = failing(QUERY);
  await waits(asha, "two");
  const two = await newTab(asha.context, `${site.origin}/engine.html`);
  await two.waitForFunction(() => window.signIn);
  await two.evaluate(async () => {
    window.signIn("u1", "browser-of-u1");
    await window.load();
    await window.door.useHere();
  });
  await expect.poll(asha.phase).toBe("OTHER_TAB");
  const inTwo = () => two.evaluate(() => window.door.usePrivate.getState().chats[0].outgoing.map((one: any) => one.text));
  expect(await inTwo()).toEqual(["two"]);
  site.api.malice = {};
  await expect.poll(inTwo, { timeout: 60_000 }).toEqual([]);
  // Back in the first one: it has what the other one did.
  await asha.do("useHere");
  await expect.poll(() => asha.lines()).toEqual(["one", "two"]);
  await settled(asha);
  expect([await outgoing(asha), site.api.messages.size]).toEqual([[], 2]);
  await ben.shows(["one", "two"]);
});

/* ---------- To whom it was written ---------- */

test("another identity since it was written, and a reload: it stays here until 'Try again', also after the new one was accepted", async ({ pair, site, desk }) => {
  const [asha, ben] = await pair();
  await asha.say("one");
  await ben.shows(["one"]);
  site.api.malice.fail = failing(QUERY);
  await waits(asha, "for Ben alone");
  await asha.load();
  const thief = await thiefOf(desk);
  site.api.malice = {};
  await asha.open();
  expect(await asha.notSent()).toBe("IDENTITY_CHANGED");
  await accept(asha);
  await asha.reload();
  await settled(asha, 4000);
  expect(await outgoing(asha)).toEqual([["for Ben alone", "STOPPED", "IDENTITY_CHANGED"]]);
  expect(left(asha)).toBe(1);
  await asha.do("retry", 1);
  await asha.sent();
  await thief.shows(["(earlier)", "for Ben alone"]);
});

test("written before the keys were known again: it is for the identity of before, not for one that is accepted afterwards", async ({ pair, site, desk }) => {
  const [asha, ben] = await pair();
  await asha.say("one");
  await ben.shows(["one"]);
  site.api.malice.fail = failing(QUERY);
  await asha.reload();
  expect((await asha.chat()).contact).toBeNull();
  await waits(asha, "for Ben alone");
  await thiefOf(desk);
  // The next try comes after 15 seconds. She accepts before that.
  const before = asha.asked(QUERY).length;
  await expect.poll(() => asha.asked(QUERY).length, { timeout: 40_000 }).toBeGreaterThanOrEqual(before + 2);
  await settled(asha, 500);
  site.api.malice = {};
  await accept(asha);
  expect(await outgoing(asha)).toEqual([["for Ben alone", "SENDING", null]]);
  expect(await asha.notSent()).toBe("IDENTITY_CHANGED");
  expect(left(asha)).toBe(1);
});

test("stopped before it had a number, and the reason is settled: after a reload it is still stopped, until 'Try again'", async ({ pair, site }) => {
  const [asha, ben] = await pair();
  await asha.say("one");
  await ben.shows(["one"]);
  const { key } = await asha.do("securityNumberOf", 1);
  site.api.malice.fail = failing(QUERY);
  await waits(asha, "two");
  await asha.do("sendText", 1, "three");
  await asha.do("numbersDiffer", 1, key);
  site.api.malice = {};
  await asha.do("numbersMatch", 1, key);
  await settled(asha, 1000);
  await asha.reload();
  await settled(asha, 4000);
  expect(await outgoing(asha)).toEqual([["two", "STOPPED", "NUMBERS_DIFFER"], ["three", "WAITING", null]]);
  expect(left(asha)).toBe(1);
  await asha.do("retry", 1);
  await asha.sent();
  await ben.shows(["one", "two", "three"]);
});

/* ---------- When it goes ---------- */

test("Start again: what waited is gone, and is never sent", async ({ pair, site }) => {
  const [asha] = await pair();
  await asha.say("one");
  site.api.malice.fail = failing(QUERY);
  await waits(asha, "from before");
  site.api.malice.fail = failing(SEND);
  // eslint-disable-next-line sonarjs/no-hardcoded-passwords -- the made-up server's password for made-up people
  await asha.do("startAgain", { name: "New", password: "right" });
  expect(await asha.phase()).toBe("OPEN");
  const before = left(asha);
  site.api.malice = {};
  expect(await outgoing(asha)).toEqual([]);
  await asha.reload();
  await settled(asha, 4000);
  expect([await outgoing(asha), left(asha), site.api.messages.size]).toEqual([[], before, 1]);
});

test("signed out: another person in this browser has none of it, and it is there for the one who wrote it", async ({ pair, site }) => {
  const [asha, ben] = await pair();
  await asha.say("one");
  site.api.malice.fail = failing(QUERY);
  await waits(asha, "two");
  await asha.page.evaluate(() => window.signOut({ endSession: async () => undefined, clearLocal: () => { window.setAccessToken(null); window.useAuthStore.setState({ user: null }); } }));
  expect((await asha.state).chats).toEqual([]);
  await settled(asha, 1800);
  site.api.malice = {};
  await asha.page.evaluate((chen) => window.signIn(chen, "browser-of-u1"), CHEN);
  await asha.setUp("Chen's");
  await settled(asha);
  expect([(await asha.state).chats, site.api.messages.size]).toEqual([[], 1]);
  await asha.reload();
  await asha.sent();
  await ben.shows(["one", "two"]);
});

/* ---------- What the second review found ---------- */

const breakVault = (one: { page: import("@playwright/test").Page }) =>
  one.page.evaluate(() => {
    const all = window as unknown as { real: IDBDatabase["transaction"] };
    all.real = IDBDatabase.prototype.transaction;
    IDBDatabase.prototype.transaction = function (this: IDBDatabase, ...given: Parameters<IDBDatabase["transaction"]>) {
      if (this.name.endsWith("-vault") && given[1] === "readwrite") throw new DOMException("A fault that passes", "UnknownError");
      return all.real.apply(this, given);
    };
  });
const mendVault = (one: { page: import("@playwright/test").Page }) =>
  one.page.evaluate(() => {
    IDBDatabase.prototype.transaction = (window as unknown as { real: IDBDatabase["transaction"] }).real;
  });

test("a chat that the server doesn't list any more is still there while a text waits in it, and the text can be given up", async ({ pair, site }) => {
  const [asha] = await pair();
  site.api.malice.fail = (a) => (a.who === ASHA && a.path.startsWith("/keys/query") ? [503, "BUDDY_BUSY"] : undefined);
  const asked = asha.asked(QUERY).length;
  await asha.do("sendText", 1, "not lost");
  // The keys are asked for only once the text is written down.
  await expect.poll(() => asha.asked(QUERY).length).toBeGreaterThan(asked);
  await asha.load();
  site.api.end(BEN, site.api.devices.filter((one) => one.user === BEN), "STARTED_AGAIN");
  site.api.malice = { answer: (a, r) => { if (a.who === ASHA && a.path === "/chats" && a.method === "GET") (r as { chats: unknown[] }).chats = []; } };
  await asha.open();
  await expect.poll(async () => (await asha.chat())?.outgoing.map((one: any) => [one.text, one.state]), { timeout: 60_000 }).toEqual([["not lost", "STOPPED"]]);
  expect((await asha.chat())!.unlisted).toBe(true);
  expect(site.api.messages.size).toBe(0);
  await asha.do("discard", (await asha.chat())!.outgoing[0].id);
  await expect.poll(async () => (await asha.chat())?.outgoing.length ?? 0).toBe(0);
});

test("a text whose first writing failed is written down while the one before it still waits", async ({ pair, site }) => {
  const [asha] = await pair();
  await asha.say("one");
  site.api.malice.fail = (a) => (a.who === ASHA && a.path.startsWith("/keys/query") ? [503, "BUDDY_BUSY"] : undefined);
  await asha.do("sendText", 1, "two");
  await asha.page.waitForTimeout(1_000);
  await breakVault(asha);
  await asha.do("sendText", 1, "three");
  await asha.page.waitForTimeout(500);
  await mendVault(asha);
  // At least one more try of "two".
  const tries = asha.asked("POST /keys/query").length;
  await expect.poll(() => asha.asked("POST /keys/query").length, { timeout: 60_000 }).toBeGreaterThan(tries);
  await asha.reload();
  expect((await asha.chat())!.outgoing.map((one: any) => one.text)).toEqual(["two", "three"]);
});

test("a server that takes keys and always says that none are left gets only a few uploads", async ({ pair, site }) => {
  const [asha] = await pair();
  await asha.page.waitForTimeout(2_000);
  const uploads = () => asha.asked("POST /keys/upload").length;
  const before = uploads();
  site.api.malice.answer = (a, r) => { if (a.who === ASHA && a.path.startsWith("/inbox") && a.method === "GET") (r as { keys: unknown }).keys = { oneTime: 0, fallbackUnused: true }; };
  for (let i = 0; i < 10; i++) {
    await asha.event();
    await asha.page.waitForTimeout(1_400);
  }
  expect(uploads() - before).toBeGreaterThan(2);
  expect(uploads() - before).toBeLessThanOrEqual(6);
});

test("a discard that couldn't be written changes nothing about the order", async ({ pair, site }) => {
  const [asha] = await pair();
  await asha.say("one");
  site.api.malice.fail = (a) => (a.who === ASHA && a.path.startsWith("/keys/query") ? [503, "BUDDY_BUSY"] : undefined);
  for (const text of ["two", "three", "four"]) await asha.do("sendText", 1, text);
  await asha.page.waitForTimeout(1_000);
  await breakVault(asha);
  await asha.do("discard", (await asha.chat())!.outgoing[1].id).catch(() => undefined);
  await mendVault(asha);
  await expect.poll(async () => (await asha.chat())!.outgoing.map((one: any) => one.text)).toEqual(["two", "three", "four"]);
});
