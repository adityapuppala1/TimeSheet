/** The engine when something breaks in between: an answer that is lost, a tab that ends, a silent server, a database that fails. */
import { ASHA, BEN, expect, letIn, stores, test } from "./engine-help.ts";
import type { Asked } from "./server/private-api.ts";

const isSend = (asked: Asked) => /^\/chats\/\d+\/messages$/.test(asked.path);

test("the tab ends before the server's answer: after the reload the same bytes go out, and it is there once", async ({ pair, site }) => {
  const [asha, ben] = await pair();
  await asha.say("one");
  site.api.malice.silent = (asked) => (isSend(asked) ? "AFTER" : undefined);
  await asha.do("sendText", 1, "two");
  await expect.poll(() => site.api.messages.size).toBe(2);
  await asha.do("sendText", 1, "not even sealed");
  await asha.page.waitForTimeout(1000);
  site.api.malice = {};
  await asha.reload();
  await asha.sent();
  expect(await asha.lines()).toEqual(["one", "two", "not even sealed"]);
  const tries = asha.asked(/messages$/).slice(1);
  expect(tries.length).toBe(3);
  expect(tries[1].body).toEqual(tries[0].body);
  await asha.say("three");
  await ben.shows(["one", "two", "not even sealed", "three"]);
});

test("the server is away: the same bytes again, and then what waited behind them", async ({ pair, site }) => {
  const [asha, ben] = await pair();
  site.api.malice.fail = (asked) => (isSend(asked) ? [503, "BUDDY_BUSY"] : undefined);
  await asha.do("sendText", 1, "one");
  await asha.do("sendText", 1, "two");
  await expect.poll(() => asha.asked(/messages$/).length).toBe(1);
  await expect.poll(async () => (await asha.chat()).outgoing[0].maybeSent).toBe(true);
  site.api.malice = {};
  await asha.page.evaluate(() => window.dispatchEvent(new Event("online")));
  await asha.sent();
  const tries = asha.asked(/messages$/);
  expect(tries[1].body).toEqual(tries[0].body);
  await ben.shows(["one", "two"]);
});

test("a server that never answers holds nothing up for longer than its time", async ({ pair, site }) => {
  const [asha, ben] = await pair();
  await asha.say("one");
  let silent = true;
  site.api.malice.silent = (asked) => (silent && asked.who === BEN && asked.path.startsWith("/keys/query") ? "BEFORE" : undefined);
  await ben.event();
  await expect.poll(() => ben.asked(/query/).length).toBeGreaterThan(1);
  silent = false;
  // The round is over once the time is, and the next one opens it.
  await ben.page.waitForTimeout(21_000);
  await ben.shows(["one"]);
});

test("a refused token: a new one, and the lock is asked for before the second try as well", async ({ pair, site }) => {
  const [asha, ben] = await pair();
  let left = 1;
  site.api.malice.fail = (asked) => (isSend(asked) && left-- > 0 ? [401, "TOKEN"] : undefined);
  await asha.say("one");
  expect(asha.asked(/messages$/).length).toBe(2);
  await ben.shows(["one"]);
  // Now another tab takes the lock while the token is renewed, and this tab isn't told.
  await asha.page.evaluate(() => {
    const query = navigator.locks.query.bind(navigator.locks);
    const all = window as any;
    all.taken = false;
    navigator.locks.query = async () => (all.taken ? { held: [], pending: [] } : query());
  });
  left = 1;
  site.api.malice.fail = (asked) => (isSend(asked) && left-- > 0 ? [401, "TOKEN"] : undefined);
  await asha.page.route("**/api/auth/refresh", async (route) => {
    await asha.page.evaluate(() => { (window as any).taken = true; });
    await route.continue();
  });
  await asha.do("sendText", 1, "must not leave");
  await expect.poll(asha.phase).toBe("OTHER_TAB");
  expect(asha.asked(/messages$/).length).toBe(3);
  expect(site.api.messages.size).toBe(1);
});

test("another person signs in while a message waits: nothing goes out as them", async ({ pair, site }) => {
  const [asha] = await pair();
  site.api.malice.fail = (asked) => (isSend(asked) ? [401, "TOKEN"] : undefined);
  await asha.page.route("**/api/auth/refresh", async (route) => {
    await route.fulfill({ json: { accessToken: `x.${btoa(JSON.stringify({ sub: "u3", browser: "browser-of-u1" }))}.x` } });
  });
  await asha.do("sendText", 1, "mine");
  await asha.page.waitForTimeout(4000);
  expect((await asha.chat()).outgoing[0].state).toBe("SENDING");
  expect(site.api.messages.size).toBe(0);
  expect(site.api.asked.filter((asked) => asked.who === "u3")).toEqual([]);
});

for (const path of ["/keys/upload", "/keys/identity", "/state"])
  test(`the set-up breaks off at ${path}: it goes on where it was, with the same identity`, async ({ desk, site }) => {
    const asha = await desk(ASHA);
    await asha.open();
    let broken = true;
    site.api.malice.answer = (asked) => { if (broken && asked.path === path) throw site.api.refuse(503, "SERVER_BUSY"); };
    await asha.do("setUp", { name: "Laptop", password: "right" });
    expect(["FAILED", "OPEN"]).toContain(await asha.phase());
    const before = JSON.stringify(site.office.person(ASHA).master?.keys);
    broken = false;
    await asha.reload();
    expect(await asha.phase()).toBe("OPEN");
    if (path !== "/keys/upload") expect(JSON.stringify(site.office.person(ASHA).master!.keys)).toBe(before);
    expect([asha.here.main, site.api.devices.length]).toEqual([true, 1]);
    expect(await asha.do("openChatWith", BEN)).toBe(1);
  });

test("the server says that a joining device is the first one: it makes no identity", async ({ desk, site }) => {
  const asha = await (await desk(ASHA)).setUp();
  const phone = await (await desk(ASHA, "phone")).setUp("Phone");
  site.api.malice.answer = (asked, answer) => { if (asked.browser === "phone" && asked.path === "/state") Object.assign(answer, { hasIdentity: false }); };
  await phone.reload();
  expect(await phone.phase()).toBe("WAITING");
  expect(phone.asked(/identity/)).toEqual([]);
  site.api.malice = {};
  await letIn(asha, phone);
  await expect.poll(phone.phase).toBe("OPEN");
});

test("the browser's data is gone: said, removed, and set up again", async ({ pair }) => {
  const [asha] = await pair();
  await asha.load();
  await asha.page.evaluate(async () => { for (const { name } of await indexedDB.databases()) if (name!.startsWith("timesphere-private")) await new Promise((done) => { indexedDB.deleteDatabase(name!).onsuccess = done; }); });
  await asha.open();
  expect(await asha.phase()).toBe("LOST");
  expect(asha.asked(/upload|identity/).length).toBeLessThan(4); // no new keys over the old ones
  await asha.do("removeDevice", (await asha.state).server.hereId);
  expect(await asha.phase()).toBe("SET_UP");
  await asha.setUp("Again");
  expect(await asha.phase()).toBe("OPEN");
});

for (const what of ["the library's keys", "the library's rows", "our own rows"])
  test(`${what} are spoilt: DAMAGED, and the device can be removed and set up again in the same page`, async ({ pair }) => {
    const [asha] = await pair();
    await asha.load();
    await asha.page.evaluate(async (what) => {
      const names = (await indexedDB.databases()).map((one) => one.name!).filter((name) => (what === "our own rows" ? name.endsWith("-vault") : name.endsWith(what.endsWith("keys") ? "-crypto-meta" : "-crypto")));
      for (const name of names) {
        const db = await new Promise<IDBDatabase>((done) => { const open = indexedDB.open(name); open.onsuccess = () => done(open.result); });
        for (const store of db.objectStoreNames) {
          if (store === "secret") continue;
          const all = db.transaction(store, "readwrite");
          await new Promise((done) => {
            all.oncomplete = done;
            const cursor = all.objectStore(store).openCursor();
            cursor.onsuccess = () => {
              if (!cursor.result) return;
              if (what.endsWith("keys")) cursor.result.delete();
              else cursor.result.update(what === "our own rows" ? { iv: new Uint8Array(12), sealed: new Uint8Array(40) } : "nothing");
              cursor.result.continue();
            };
          });
        }
        db.close();
      }
    }, what);
    await asha.open();
    expect(await asha.phase()).toBe("DAMAGED");
    const before = await stores(asha.page);
    expect(before.length).toBe(3);
    const began = Date.now();
    expect(await asha.do("removeDevice", (await asha.state).server.hereId)).toBeUndefined();
    expect(Date.now() - began).toBeLessThan(4000);
    expect([await asha.phase(), await stores(asha.page)]).toEqual(["SET_UP", []]);
    await asha.setUp("Again");
    expect(await asha.phase()).toBe("OPEN");
  });

test("a passing fault of the browser's database: DAMAGED, and after a reload everything is there", async ({ pair }) => {
  const [asha, ben] = await pair();
  await asha.say("still here");
  await ben.shows(["still here"]);
  await ben.load();
  await ben.page.evaluate(() => {
    const real = IDBFactory.prototype.open;
    IDBFactory.prototype.open = function (name: string, version?: number) {
      if (name.endsWith("-crypto-meta")) throw new DOMException("disk", "UnknownError");
      return real.call(this, name, version);
    };
  });
  await ben.open();
  expect(await ben.phase()).toBe("DAMAGED");
  await ben.reload();
  expect(await ben.lines()).toEqual(["still here"]);
});

test("the database fails once as a message is saved: it is saved all the same", async ({ pair }) => {
  const [asha, ben] = await pair();
  await ben.do("openChatWith", ASHA);
  await asha.say("one");
  const failTwice = () => ben.page.evaluate(() => {
    const real = IDBDatabase.prototype.transaction;
    const all = window as any;
    all.failed = 0;
    IDBDatabase.prototype.transaction = function (this: IDBDatabase, ...given: any[]) {
      // Ours is the only one that writes to all of its tables at once.
      if (this.name.endsWith("-vault") && given[1] === "readwrite" && all.failed < 2) {
        all.failed++;
        throw new DOMException("disk", "UnknownError");
      }
      return (real as any).apply(this, given);
    } as any;
  });
  // Once as the first pin is written, and once as the message is.
  await failTwice();
  await ben.shows(["one"]);
  expect(await ben.page.evaluate(() => (window as any).failed)).toBe(2);
  await asha.say("two");
  await failTwice();
  await ben.shows(["one", "two"]);
  expect(await ben.page.evaluate(() => (window as any).failed)).toBe(2);
});

test("the database stays broken: the server keeps the copy, and afterwards it says that one couldn't be opened", async ({ pair }) => {
  const [asha, ben] = await pair();
  await asha.say("one");
  await ben.shows(["one"]);
  await asha.say("two");
  await ben.page.evaluate(() => {
    const real = IDBDatabase.prototype.transaction;
    const all = window as any;
    all.broken = true;
    IDBDatabase.prototype.transaction = function (this: IDBDatabase, ...given: any[]) {
      if (all.broken && this.name.endsWith("-vault") && given[1] === "readwrite") throw new DOMException("disk", "UnknownError");
      return (real as any).apply(this, given);
    } as any;
  });
  await ben.event();
  await ben.page.waitForTimeout(4000);
  expect([ben.waiting.length, await ben.lines()]).toEqual([1, ["one"]]);
  await ben.page.evaluate(() => { (window as any).broken = false; });
  await ben.shows(["one", "(lost)"]);
  await expect.poll(() => ben.waiting.length).toBe(0);
});
