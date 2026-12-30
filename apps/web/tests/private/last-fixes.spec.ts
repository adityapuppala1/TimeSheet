/** Two devices that give two messages the same id, a browser that fails to write at the worst moment, and addresses that look like others. */
import { ASHA, BEN, CHEN, expect, newTab, test, villain, Villain, type Desk, type Site } from "./engine-help.ts";

/* ---------- The same id twice ---------- */

/** One person with two devices of their own making, and their chat with Ben, which is number 2. */
async function twoDevices(desk: (user: string, browser?: string) => Promise<Desk>, site: Site, ben: Desk) {
  const one = await villain((await desk(CHEN)).context, site, CHEN, ben);
  const page = await newTab((await desk(CHEN, "second")).context, `${site.origin}/probe.html`);
  const id = crypto.randomUUID();
  await page.waitForFunction(() => (window as any).Raw);
  await page.evaluate(async ([user, id]) => {
    const all = window as any;
    all.raw = await new all.Raw(user, id).open();
  }, [CHEN, id] as const);
  site.api.devices.push({ id, user: CHEN, browser: "second", name: "Raw 2", state: "ACTIVE", main: false, share: "", at: site.api.now() });
  await one.page.evaluate(async ([user, id]) => {
    await (window as any).raw.refresh(user);
    await (window as any).raw.trustDevice(id);
  }, [CHEN, id] as const);
  await page.evaluate((user) => (window as any).raw.refresh(user), CHEN);
  return [one, new Villain(page, site, CHEN, id)] as const;
}

test("two devices of one person with the same id: a report opens the text that was chosen, never the other one", async ({ pair, site, desk }) => {
  const [, ben] = await pair();
  const [a, b] = await twoDevices(desk, site, ben);
  const id = crypto.randomUUID();
  await a.write(ben, { id, text: "THREAT" }, { chatId: 2 });
  await ben.shows(["THREAT"], 2);
  await b.write(ben, { id, text: "Good morning" }, { chatId: 2 });
  await ben.shows(["THREAT", "Good morning"], 2);
  const opened = (chosen: object) => ben.page.evaluate(([user, chosen]) => window.door.reportable({ chatId: 2, userId: user }, chosen)?.message.text ?? null, [CHEN, chosen] as const);
  expect([await opened({ from: CHEN, device: a.id, id }), await opened({ from: CHEN, device: b.id, id })]).toEqual(["THREAT", "Good morning"]);
  expect([await opened({ from: CHEN, device: ben.here.id, id }), await opened({ from: BEN, device: a.id, id })]).toEqual([null, null]);
});

/* ---------- A browser that doesn't write ---------- */

const isMessage = ({ method, path }: { method: string; path: string }) => method === "POST" && /^\/chats\/\d+\/messages$/.test(path);
const CHAT = { chatId: 1, userId: BEN };

/** "two" is sealed and written down, and was stopped before it left: the stored row says that its number is still free. Then "They match", so that it may go. `faults`: how many of the next
 *  changes of the store fail. */
async function stoppedBeforeItLeft(asha: Desk) {
  await asha.page.evaluate(() => {
    const all = window as any;
    const real = IDBDatabase.prototype.transaction;
    const query = navigator.locks.query.bind(navigator.locks);
    navigator.locks.query = async () => {
      if (all.gate) await all.gate;
      return query();
    };
    all.faults = 0;
    IDBDatabase.prototype.transaction = function (this: IDBDatabase, ...given: any[]) {
      const writes = this.name.endsWith("-vault") && given[1] === "readwrite";
      if (writes && all.faults > 0) {
        all.faults -= 1;
        throw new DOMException("no", "UnknownError");
      }
      if (writes && all.armed && --all.armed === 0) {
        all.gate = new Promise((done) => { all.openGate = done; });
      }
      return (real as any).apply(this, given);
    } as any;
  });
  const { key } = await asha.do("securityNumberOf", 1);
  await asha.page.evaluate(() => { (window as any).armed = 2; }); // the text as it waits, then the finished request
  await asha.do("sendText", 1, "two");
  await asha.page.waitForFunction(() => (window as any).openGate);
  await asha.page.evaluate(async ([chat, key]) => {
    const all = window as any;
    const done = window.door.numbersDiffer(chat, key);
    all.gate = undefined;
    all.openGate();
    await done;
  }, [CHAT, key] as const);
  expect(await asha.notSent()).toBe("NUMBERS_DIFFER");
  expect((await asha.chat()).outgoing[0].maybeSent).toBe(false);
  await asha.do("numbersMatch", 1, key);
}
const tryAgain = (asha: Desk, faults: number) =>
  asha.page.evaluate(([chat, faults]) => {
    (window as any).faults = faults;
    window.door.retry(chat);
  }, [CHAT, faults] as const);

test("a change of the stored row that failed is made good before the message leaves: after a reload it may have been sent, and its number stays used", async ({ pair, site }) => {
  const [asha, ben] = await pair();
  await asha.say("one");
  await ben.shows(["one"]);
  await stoppedBeforeItLeft(asha);
  site.api.malice.fail = (asked) => (asked.who === ASHA && isMessage(asked) ? [503, "BUDDY_BUSY"] : undefined);
  // A change is tried three times.
  await tryAgain(asha, 3);
  await expect.poll(async () => (await asha.chat()).outgoing[0].maybeSent).toBe(true);
  await asha.load();
  site.api.malice = {};
  // Offline, so that what is read from the store can be looked at.
  await asha.page.route("**/api/buddy/private/chats/*/messages", (route) => route.abort());
  await asha.open();
  const [two] = (await asha.chat()).outgoing;
  expect([two.text, two.maybeSent]).toEqual(["two", true]);
  await expect.poll(() => asha.do("discard", two.id)).toBe(true);
  await asha.page.unroute("**/api/buddy/private/chats/*/messages");
  await asha.say("three");
  // Number 2 may be with somebody, so the next one is number 3 and says so. Nothing is missing.
  await ben.shows(["one", "three"]);
  expect((await ben.chat()).lines.map((line: any) => line.message.n)).toEqual([1, 3]);
});

test("while the stored row can't be written, nothing leaves", async ({ pair }) => {
  const [asha, ben] = await pair();
  await asha.say("one");
  await ben.shows(["one"]);
  await stoppedBeforeItLeft(asha);
  const before = asha.asked(/messages$/).length;
  await tryAgain(asha, 1_000_000);
  await expect.poll(() => asha.page.evaluate(() => (window as any).faults), { timeout: 20_000 }).toBeLessThan(999_998);
  expect(asha.asked(/messages$/)).toHaveLength(before);
  expect((await asha.chat()).outgoing[0]).toMatchObject({ text: "two", maybeSent: false });
  await asha.page.evaluate(() => { (window as any).faults = 0; });
  await ben.shows(["one", "two"]);
});
