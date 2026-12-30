/** The engine against a server that lies, and against a person whose device is not the product. Section 6 of the plan, "Attacks on delivery". */
import { ASHA, BEN, CHEN, expect, letIn, test, villain, type Desk } from "./engine-help.ts";
import type { Waiting } from "./server/private-api.ts";

/** Asha's first messages at the server, taken out of Ben's inbox. */
async function held(asha: Desk, ben: Desk, ...texts: string[]): Promise<Waiting[]> {
  for (const text of texts) await asha.say(text);
  const mine = ben.waiting;
  asha.site.api.waiting = asha.site.api.waiting.filter((one) => !mine.includes(one));
  return mine;
}
const settled = (desk: Desk) => desk.page.waitForTimeout(2500);

test("the same copy again, under another number and into the same inbox: shown once", async ({ pair, site }) => {
  const [asha, ben] = await pair();
  const [copy] = await held(asha, ben, "once");
  site.api.put(copy);
  await ben.shows(["once"]);
  site.api.put(copy);
  site.api.put({ ...copy, messageId: crypto.randomUUID(), seq: 9 });
  await ben.event();
  await expect.poll(() => ben.waiting.length).toBe(0);
  expect(await ben.lines()).toEqual(["once"]);
});

test("left out, and another order: 'missing' is said, and goes when it comes; their own order counts", async ({ pair, site }) => {
  const [asha, ben] = await pair();
  const [one, two, three, four] = await held(asha, ben, "one", "two", "three", "four");
  site.api.put(one);
  site.api.put(four);
  await ben.shows(["one", "(missing)", "four"]);
  site.api.put(two);
  await ben.shows(["one", "(missing)", "two", "(missing)", "four"].filter((line, at) => at !== 1));
  // The server changes places: what it says about the place is not believed within one device.
  site.api.put({ ...three, seq: 99 });
  await ben.shows(["one", "two", "three", "four"]);
  const lines = (await ben.chat()).lines;
  expect(lines.map((line: any) => line.moved)).toEqual([false, false, true, true]);
});

test("the last ones left out: said with the next message of the other one", async ({ pair, site }) => {
  const [asha, ben] = await pair();
  await asha.say("one");
  await ben.shows(["one"]);
  await held(asha, ben, "two", "three");
  await ben.say("early");
  await asha.shows(["one", "two", "three", "early"]);
  // They may have crossed.
  expect((await asha.chat()).notReceived).toBe(0);
  await ben.page.clock.setSystemTime(Date.now() + 20 * 60_000);
  await ben.say("late");
  await asha.shows(["one", "two", "three", "early", "late"]);
  expect((await asha.chat()).notReceived).toBe(2);
  expect((await asha.chat()).lines.at(-1).clocks).toBe(true);
});

test("a wrong chat, a wrong sender: not shown as a message", async ({ pair, desk, site }) => {
  const [asha, ben] = await pair();
  const chen = await (await desk(CHEN)).setUp();
  await ben.do("openChatWith", CHEN); // chat 2
  await chen.do("openChatWith", BEN);
  const [copy] = await held(asha, ben, "for the chat with Asha");
  site.api.put({ ...copy, chatId: 2 });
  await ben.shows(["(strange)"], 2);
  expect((await ben.state).unread).toBe(0);
  // The server says that it is from Chen: nobody of that name has this key. It waits, and is opened once the server tells the truth.
  const [second] = await held(asha, ben, "from Asha");
  site.api.put({ ...second, senderId: CHEN, chatId: 2 });
  await ben.event();
  await expect.poll(async () => (await ben.chat(2)).held).toBe("UNCONFIRMED_DEVICE");
  expect(ben.waiting.length).toBe(1);
  site.api.waiting = [];
  site.api.put(second);
  await ben.event();
  await expect.poll(async () => (await ben.lines(1)).at(-1)).toBe("from Asha");
  expect((await ben.chat(2)).held).toBeNull();
  await asha.event();
});

test("two different copies of one message: the one that doesn't fit the commitment is refused", async ({ pair, site }) => {
  const [asha, ben] = await pair();
  const [one, two] = await held(asha, ben, "one", "two");
  site.api.put({ ...one, commitment: two.commitment });
  site.api.put(two);
  await ben.shows(["(strange)", "(earlier)", "two"]);
});

test("a person whose device writes what it likes", async ({ pair, site, desk }) => {
  const [asha, ben] = await pair();
  await asha.say("Asha's own");
  await ben.shows(["Asha's own"]);
  const hers = (await ben.chat()).lines[0].message;
  const context = (await desk(CHEN)).context;
  const chen = await villain(context, site, CHEN, ben, asha); // chats 2 and 3
  const write = (over: Record<string, unknown>, more = {}) => chen.write(ben, over, { chatId: 2, ...more });

  await write({ text: "hello" });
  await ben.shows(["hello"], 2);
  // Another workspace, another receiver, another device, another person: each is sealed by Chen's device, and says something else.
  for (const over of [{ workspace: "w2" }, { to: ASHA }, { fromDevice: hers.device }, { from: ASHA }]) await write({ n: 50, prev: hers.id, ...over });
  // One line for all that come one after another.
  await ben.shows(["hello", "(strange)"], 2);
  await expect.poll(async () => { await ben.event(); return (await ben.chat(2)).lines[1].message.times; }, { intervals: [1500] }).toBe(4);
  expect(await ben.lines(1)).toEqual(["Asha's own"]);

  // The id of Asha's message, in Chen's chat: it is another message, and neither goes away.
  await write({ id: hers.id, text: "same id" });
  await expect.poll(async () => { await ben.event(); return (await ben.lines(2)).at(-1); }, { intervals: [1500] }).toBe("same id");
  expect(await ben.lines(1)).toEqual(["Asha's own"]);
  // Deleting what somebody else wrote, and what nobody wrote.
  await write({ kind: "DELETE", text: undefined, deletes: crypto.randomUUID() }, { silent: true });
  await ben.do("sendText", 2, "Ben's own");
  await write({ kind: "DELETE", text: undefined, deletes: hers.id }, { silent: true });
  await expect.poll(async () => { await ben.event(); return ben.lines(2); }, { intervals: [1500] }).toEqual(["hello", "(strange)", "(deleted)", "Ben's own"]);
  expect(await ben.lines(1)).toEqual(["Asha's own"]);

  // A number twice, and the same id twice with another text: neither is shown, and neither is dropped without a word.
  const before = await ben.lines(2);
  const { id } = await write({ text: "right" });
  await write({ n: chen.n, text: "the same number" });
  await write({ id, text: "the same id" });
  await expect.poll(async () => { await ben.event(); return ben.waiting.length; }, { intervals: [1500] }).toBe(0);
  await expect.poll(() => ben.lines(2)).toEqual([...before, "right", "(strange)"]);
  expect((await ben.chat(2)).lines.at(-1).message.times).toBe(2);
  // A newer app; a number that is far away; and a field nobody knows.
  await write({ v: 2, text: undefined, sticker: "x" });
  await write({ colour: "red" });
  await write({ n: Number.MAX_SAFE_INTEGER, text: "far" });
  await expect.poll(async () => { await ben.event(); return (await ben.lines(2)).slice(-4); }, { intervals: [1500] }).toEqual(["(newer)", "(strange)", "(missing)", "far"]);
  // All of it stays so after a reload.
  const all = await ben.lines(2);
  await ben.reload();
  expect(await ben.lines(2)).toEqual(all);
});

test("a DELETE that deletes what somebody else wrote does nothing, and one's own before it came does", async ({ pair, site, desk }) => {
  const [, ben] = await pair();
  const chen = await villain((await desk(CHEN)).context, site, CHEN, ben); // chat 2
  await chen.write(ben, { text: "hello" }, { chatId: 2 });
  await ben.shows(["hello"], 2);
  await ben.say("Ben's own", 2);
  const own = (await ben.chat(2)).lines[1].message.id;
  const late = crypto.randomUUID();
  await chen.write(ben, { kind: "DELETE", text: undefined, deletes: own }, { chatId: 2, silent: true });
  await chen.write(ben, { kind: "DELETE", text: undefined, deletes: late }, { chatId: 2, silent: true });
  await chen.write(ben, { id: late, text: "taken back already" }, { chatId: 2 });
  await ben.shows(["hello", "Ben's own", "(deleted)"], 2);
});

test("a changed identity while a message waits: it stays here, nothing goes in or out, and the person decides", async ({ pair, site, desk }) => {
  const [asha, ben] = await pair();
  await asha.say("one");
  await ben.shows(["one"]);
  site.api.malice.fail = (asked) => (asked.who === ASHA && asked.path.endsWith("/messages") ? [503, "BUDDY_BUSY"] : undefined);
  await asha.do("sendText", 1, "waits");
  await expect.poll(async () => (await asha.chat()).outgoing[0].maybeSent).toBe(true);
  // Until Ben has a device again: without one it would stop as well, for another reason.
  site.api.malice.fail = (asked) => (asked.who === ASHA && (asked.path.endsWith("/messages") || asked.path === "/keys/query") ? [503, "BUDDY_BUSY"] : undefined);
  // Somebody with the password starts again as Ben.
  const thief = await desk(BEN, "elsewhere");
  await thief.open();
  await thief.do("startAgain", { name: "Mine", password: "right" });
  site.api.malice = {};
  const tries = asha.asked(/messages$/).length;
  await asha.page.evaluate(() => window.dispatchEvent(new Event("online")));
  expect(await asha.notSent()).toBe("IDENTITY_CHANGED");
  await asha.do("sendText", 1, "behind it");
  await settled(asha);
  expect(asha.asked(/messages$/).length).toBe(tries);
  // What the thief writes waits.
  await thief.do("openChatWith", ASHA);
  await thief.say("send me the file");
  await asha.event();
  await expect.poll(async () => (await asha.chat()).held).toBe("IDENTITY_CHANGED");
  expect(await asha.lines()).toEqual(["one"]);
  expect(asha.waiting.length).toBe(1);

  // She compares, and they don't match: it stays so, and only comparing ends it.
  const { key, contact } = await asha.do("securityNumberOf", 1);
  expect(contact.state).toBe("CHANGED");
  await asha.do("numbersDiffer", 1, key);
  expect((await asha.chat()).contact.state).toBe("DIFFERS");
  expect(await asha.do("goOn", 1, key)).toBe("!MUST_COMPARE");
  await asha.do("retry", 1);
  await expect.poll(async () => (await asha.chat()).outgoing[0].why).toBe("NUMBERS_DIFFER");
  await asha.do("numbersMatch", 1, key);
  // What was not sent goes out only when she says so: it was written to somebody with another key.
  await settled(asha);
  expect(asha.asked(/messages$/).length).toBe(tries);
  await asha.do("retry", 1);
  await asha.sent();
  await expect.poll(() => asha.lines()).toEqual(["one", "send me the file", "waits", "behind it"]);
});

test("'They don't match' stops a message that is on its way out", async ({ pair, site }) => {
  const [asha, ben] = await pair();
  await asha.say("one");
  await ben.shows(["one"]);
  const { key } = await asha.do("securityNumberOf", 1);
  // The copies are ready, and the last look at the lock takes long.
  await asha.page.evaluate(() => {
    const all = window as any;
    const query = navigator.locks.query.bind(navigator.locks);
    const { transaction } = IDBDatabase.prototype;
    all.sealed = false;
    let writes = 0;
    IDBDatabase.prototype.transaction = function (this: IDBDatabase, ...given: any[]) {
      const made: IDBTransaction = (transaction as any).apply(this, given);
      if (this.name.endsWith("-vault") && given[1] === "readwrite") made.addEventListener("complete", () => { all.sealed ||= ++writes === 2; }); // first the text, then the copies
      return made;
    } as any;
    const gate = new Promise<void>((open) => { all.open = open; });
    // The two around the look at the keys go through. The third one is the last thing before the request.
    let looks = 0;
    navigator.locks.query = async () => { if (all.sealed && !all.pressed && ++looks > 2) { all.waits = true; await gate; } return query(); };
  });
  await asha.do("sendText", 1, "must not leave");
  await asha.page.waitForFunction(() => (window as any).waits);
  await asha.page.evaluate(async (key) => {
    const all = window as any;
    all.pressed = true;
    const done = all.door.numbersDiffer({ chatId: 1, userId: "u2" }, key);
    all.open();
    await done;
  }, key);
  expect(await asha.notSent()).toBe("NUMBERS_DIFFER");
  expect(site.api.messages.size).toBe(1);
});

test("the server names a device that Ben did not sign: nobody gets anything, and nothing is used up", async ({ pair, site }) => {
  const [asha, ben] = await pair();
  await asha.say("one");
  const stranger = crypto.randomUUID();
  site.api.malice.named = (devices) => [...devices, { userId: BEN, deviceId: stranger }];
  await asha.do("sendText", 1, "two");
  expect(await asha.notSent()).toBe("UNCONFIRMED_DEVICE");
  expect(site.api.messages.size).toBe(1);
  // One of a third person, in this chat.
  site.api.malice.named = (devices) => [...devices, { userId: CHEN, deviceId: stranger }];
  await asha.do("retry", 1);
  await settled(asha);
  expect(await asha.notSent()).toBe("UNCONFIRMED_DEVICE");
  site.api.malice = {};
  await asha.do("retry", 1);
  await asha.sent();
  await ben.shows(["one", "two"]);
});

test("a server that changes the devices each time is not followed for ever", async ({ pair, site }) => {
  const [asha, ben] = await pair();
  await asha.say("one");
  site.api.malice.answer = (asked) => { if (asked.path.endsWith("/messages")) throw site.api.refuse(409, "BUDDY_PRIVATE_DEVICES", { devices: [{ userId: BEN, deviceId: ben.here.id }], full: [] }); };
  await asha.do("sendText", 1, "two");
  expect(await asha.notSent()).toBe("BUDDY_PRIVATE_DEVICES");
  expect(asha.asked(/messages$/).length).toBeLessThan(8);
});

test("a false key of one's own: stopped, what is here can be read, and an honest answer ends it", async ({ pair, site }) => {
  const [asha, ben] = await pair();
  await asha.say("one");
  await ben.shows(["one"]);
  site.api.malice.query = (answer, asker) => {
    if (asker !== BEN) return;
    answer.master_keys["@u2:w1"] = answer.master_keys["@u1:w1"] ?? { ...answer.master_keys["@u2:w1"], keys: { "ed25519:AAAA": "AAAA" } };
  };
  await asha.say("two");
  await ben.event();
  await expect.poll(async () => (await ben.state).stopped).toBe(true);
  expect(await ben.lines()).toEqual(["one"]);
  await ben.do("sendText", 1, "x");
  expect(await ben.notSent()).toBe("OWN_KEYS");
  await ben.reload();
  await expect.poll(async () => (await ben.state).stopped).toBe(true);
  expect([await ben.phase(), await ben.lines()]).toEqual(["OPEN", ["one"]]);
  expect(await ben.do("checkAgain")).toBe(false);
  site.api.malice = {};
  expect(await ben.do("checkAgain")).toBe(true);
  expect((await ben.state).stopped).toBe(false);
  await ben.shows(["one", "two"]);
  expect((await ben.state).stopped).toBe(false);
});

test("60 copies wait for a decision that comes in the middle of a round: none is lost", async ({ pair, site }) => {
  const [asha, ben] = await pair();
  await asha.say("0");
  await ben.shows(["0"]);
  const { key } = await ben.do("securityNumberOf", 1);
  await ben.do("numbersDiffer", 1, key);
  const texts = Array.from({ length: 60 }, (_, at) => String(at + 1));
  await asha.page.evaluate((all) => { for (const text of all) window.door.sendText({ chatId: 1, userId: "u2" }, text); }, texts);
  await expect.poll(async () => (await asha.chat()).outgoing.length, { timeout: 150_000 }).toBe(0);
  await ben.event();
  await expect.poll(async () => (await ben.chat()).held).toBe("NUMBERS_DIFFER");
  await settled(ben);
  // The decision comes when 45 copies of a round were looked at and held. If the 46th were opened now, the library would keep the keys of only 40.
  await ben.page.evaluate((key) => {
    // Asked before and after each copy, whether it is held or opened.
    const query = navigator.locks.query.bind(navigator.locks);
    let asked = 0;
    navigator.locks.query = () => {
      if (++asked === 95) void window.door.numbersMatch({ chatId: 1, userId: "u1" }, key);
      return query();
    };
  }, key);
  await ben.event();
  await expect.poll(async () => (await ben.lines()).length, { timeout: 60_000 }).toBe(61);
  expect(await ben.lines()).toEqual(["0", ...texts]);
  expect(site.api.waiting).toEqual([]);
});

test("a copy whose device was removed since: said, and it doesn't wait for ever", async ({ pair, desk, site }) => {
  const [asha, ben] = await pair();
  const phone = await (await desk(ASHA, "phone")).setUp("Phone");
  await letIn(asha, phone);
  await expect.poll(phone.phase).toBe("OPEN");
  await asha.say("hello");
  await ben.shows(["hello"]);
  await phone.event();
  await expect.poll(() => phone.lines()).toEqual(["hello"]);
  await phone.say("from the phone");
  await phone.say("and another");
  await asha.do("removeDevice", phone.here.id);
  await asha.say("after");
  await ben.shows(["hello", "(lost)", "(lost)", "after"]);
  expect(ben.waiting).toEqual([]);
  expect((await ben.chat()).held).toBeNull();
  expect(site.api.messages.size).toBe(4);
});

test("somebody who blocked this person looks like one without devices: nothing is given up, nothing is said", async ({ pair, site }) => {
  const [asha, ben] = await pair();
  await asha.say("before the block");
  site.api.malice.query = (answer, asker) => { if (asker === BEN) for (const all of [answer.device_keys, answer.master_keys, answer.self_signing_keys]) delete all?.["@u1:w1"]; };
  site.api.malice.answer = (asked, answer) => {
    if (asked.who === BEN && asked.path === `/events/${ASHA}`) Object.assign(answer, { devices: [], events: [{ id: "9", what: "REMOVED", deviceName: "Old phone", at: site.api.now() }] });
  };
  await ben.event();
  await expect.poll(async () => (await ben.chat())?.held ?? null).not.toBeNull();
  await settled(ben);
  expect([await ben.phase(), await ben.lines(), ben.waiting.length, (await ben.state).unread]).toEqual(["OPEN", [], 1, 0]);
  site.api.malice = {};
  await ben.shows(["before the block"]);
});

test("blocked and let in again with the same key: a lower version and events that are gone are no attack, and the chat goes on", async ({ pair, site }) => {
  const [asha, ben] = await pair();
  await asha.say("one");
  await ben.shows(["one"]);
  await ben.say("two");
  await asha.shows(["one", "two"]);
  const before = await ben.do("keyChanges", 1);
  // As the server answers Ben while Asha blocks him: no devices, all of them REMOVED, a higher version, and he can't send.
  const keys = (gone: boolean) => (answer: any, asker: string) => { if (gone && asker === BEN) for (const all of [answer.device_keys, answer.master_keys, answer.self_signing_keys]) delete all?.["@u1:w1"]; };
  site.api.malice = {
    query: keys(true),
    answer: (asked, answer) => {
      if (asked.who !== BEN || asked.path !== `/events/${ASHA}`) return;
      Object.assign(answer, { identityVersion: 8, devices: [], events: [{ id: "99", what: "REMOVED", deviceName: "Laptop", at: site.api.now() }, ...answer.events] });
    }
  };
  site.api.blocked = true;
  await ben.event();
  await ben.do("sendText", 1, "while blocked");
  expect(await ben.notSent()).toBe("BUDDY_PRIVATE_BLOCKED");
  const during = await ben.do("keyChanges", 1);
  expect([during.server.identityVersion, during.server.devices]).toEqual([8, []]);
  await settled(ben);
  expect([await ben.phase(), await ben.lines(), (await ben.state).problem]).toEqual(["OPEN", ["one", "two"], null]);
  expect((await ben.chat()).contact).toMatchObject({ state: "SAME" });

  // Let in again: the version falls, and those events were never there.
  site.api.malice = {};
  site.api.blocked = false;
  await ben.event();
  await ben.do("retry", 1);
  await ben.sent();
  await asha.shows(["one", "two", "while blocked"]);
  await asha.say("three");
  await ben.shows(["one", "two", "while blocked", "three"]);
  await ben.reload();
  await expect.poll(async () => (await ben.chat())?.contact?.state).toBe("SAME");
  const chat = await ben.chat();
  expect([await ben.phase(), chat.contact.state, chat.held, (await ben.state).problem]).toEqual(["OPEN", "SAME", null, null]);
  const after = await ben.do("keyChanges", 1);
  expect(after.server.identityVersion).toBeLessThan(8);
  expect(after.server.events).toEqual(before.server.events);
  expect(after.here.changes.filter((one: any) => one.what === "KEY")).toEqual([]);
});

test("a broken session is repaired once an hour, and never as an answer to a silent copy", async ({ pair, site }) => {
  const [asha, ben] = await pair();
  await asha.say("one");
  await ben.shows(["one"]);
  await ben.say("answer");
  await asha.shows(["one", "answer"]);
  const spoil = async (text: string, silent = false) => {
    const [copy] = await held(asha, ben, text);
    const [[to, sealed]] = Object.entries(copy.copy.ciphertext as Record<string, { type: number; body: string }>);
    const at = sealed.body.length - 12;
    const body = sealed.body.slice(0, at) + (sealed.body[at] === "A" ? "B" : "A") + sealed.body.slice(at + 1);
    site.api.put({ ...copy, silent, copy: { ...copy.copy, ciphertext: { [to]: { ...sealed, body } } } });
  };
  const sent = () => ben.asked(/messages$/).filter((one) => one.body.silent).length;
  await spoil("silent and spoilt", true);
  await ben.shows(["one", "answer", "(lost)"]);
  await settled(ben);
  expect(sent()).toBe(0);
  await spoil("spoilt");
  await ben.shows(["one", "answer", "(lost)", "(lost)"]);
  await expect.poll(sent).toBe(1);
  await spoil("spoilt again");
  await ben.shows(["one", "answer", "(lost)", "(lost)", "(lost)"]);
  await settled(ben);
  expect(sent()).toBe(1);
  // It shows nothing, and the next one opens.
  await asha.event();
  await expect.poll(() => asha.waiting.length).toBe(0);
  expect(await asha.lines()).toEqual(["one", "answer", "silent and spoilt", "spoilt", "spoilt again"]);
  await asha.say("whole");
  await ben.event();
  await expect.poll(async () => (await ben.lines()).at(-1)).toBe("whole");
  // An hour later it may happen again.
  await ben.page.clock.setSystemTime(Date.now() + 61 * 60_000);
  await spoil("spoilt later");
  await ben.event();
  await expect.poll(sent).toBe(2);
});

test("a list that never ends, and one with nonsense in it, keep nobody busy", async ({ pair, site }) => {
  const [asha, ben] = await pair();
  await asha.say("one");
  let asked = 0;
  site.api.malice.answer = (request, answer) => {
    if (request.who !== BEN || !request.path.startsWith("/inbox?") && request.path !== "/inbox") return;
    asked++;
    answer.more = true;
    answer.items.unshift(null, { id: "x" }, { ...answer.items[0], senderId: "no body", id: "5" });
  };
  await ben.shows(["one"]);
  await settled(ben);
  expect(asked).toBeLessThan(8);
});

test("the workspace removed a message: it goes here as well, and no other one", async ({ pair, site }) => {
  const [asha, ben] = await pair();
  await asha.say("one");
  await asha.say("two");
  await ben.shows(["one", "two"]);
  site.api.removed = [{ chatId: 1, messageId: (await ben.chat()).lines[0].message.id }, { chatId: 7, messageId: (await ben.chat()).lines[1].message.id }];
  await ben.shows(["(removed)", "two"]);
  await ben.reload();
  await ben.shows(["(removed)", "two"]);
});
