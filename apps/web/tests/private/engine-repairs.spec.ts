/** What the security review of the engine found (sections 4 to 6 and 9 of the plan). Each of these went wrong once. */
import { ASHA, BEN, CHEN, expect, letIn, newTab, stores, test, villain, type Desk, type Site } from "./engine-help.ts";

const outgoing = async (desk: Desk, id = 1) => ((await desk.chat(id))?.outgoing ?? []).map((one: any) => [one.text, one.state, one.why]);
const online = (desk: Desk) => desk.page.evaluate(() => window.dispatchEvent(new Event("online")));
const settled = (desk: Desk, ms = 2500) => desk.page.waitForTimeout(ms);
/** Until nothing waits at the server for this device. */
const fetched = (desk: Desk) => expect.poll(async () => { await desk.event(); return desk.waiting.length; }, { intervals: [1500], timeout: 60_000 }).toBe(0);
const isMessage = (asked: { method: string; path: string }) => asked.method === "POST" && asked.path.endsWith("/messages");
/** The requests with a message that left this desk, each by the devices it named. */
const left = (desk: Desk) => desk.asked(/POST .*messages$/).map(({ body }) => (body as any).copies.map((one: any) => one.deviceId));
/** Another person starts again as Ben. */
async function thiefOf(desk: (user: string, browser?: string) => Promise<Desk>) {
  const thief = await desk(BEN, "elsewhere");
  await thief.open();
  await thief.do("startAgain", { name: "Mine", password: "right" });
  return thief;
}
/** Two texts wait, the first of them has left, and Ben has another identity since. */
async function stoppedTexts(asha: Desk, ben: Desk, site: Site, desk: (user: string, browser?: string) => Promise<Desk>) {
  await asha.say("one");
  await ben.shows(["one"]);
  site.api.malice.fail = (asked) => (asked.who === ASHA && isMessage(asked) ? [503, "BUDDY_BUSY"] : undefined);
  await asha.do("sendText", 1, "first");
  await expect.poll(async () => (await asha.chat()).outgoing[0].maybeSent).toBe(true);
  await asha.do("sendText", 1, "second");
  // Until Ben has a device again: without one it would stop as well, for another reason.
  site.api.malice.fail = (asked) => (asked.who === ASHA && (asked.path.endsWith("/messages") || asked.path === "/keys/query") ? [503, "BUDDY_BUSY"] : undefined);
  const thief = await thiefOf(desk);
  site.api.malice = {};
  await online(asha);
  expect(await asha.notSent()).toBe("IDENTITY_CHANGED");
  return thief;
}
const accept = async (desk: Desk) => expect(await desk.do("goOn", 1, (await desk.do("securityNumberOf", 1)).key)).toBeUndefined();

/* ---------- Whose chat it is ---------- */

test("a number that the server gives to somebody else: the chat stays with its person, and nothing is sent", async ({ pair, desk, site }) => {
  const [asha, ben] = await pair();
  await asha.say("hi Ben");
  await ben.shows(["hi Ben"]);
  const chen = await (await desk(CHEN)).setUp();
  site.api.malice.answer = ({ who, method, path }, answer) => {
    if (who === ASHA && method === "GET" && path === "/chats") answer.chats[0].person = { ...answer.chats[0].person, id: CHEN };
  };
  site.api.malice.named = () => [{ userId: CHEN, deviceId: chen.here.id }];
  await asha.reload();
  const chat = await asha.chat();
  expect([chat.view.person.id, chat.unlisted, await asha.lines()]).toEqual([BEN, true, ["hi Ben"]]);
  // As the screen names it now, and as somebody would who believes the server.
  for (const userId of [BEN, CHEN]) for (const call of ["sendText", "retry", "goOn", "numbersMatch", "numbersDiffer", "securityNumberOf"]) expect(await asha.do(call, { chatId: 1, userId }, "secret for Ben"), call).toBe("!WRONG_CHAT");
  expect(await asha.do("repliedTo", { chatId: 1, userId: CHEN }, chat.lines[0].message.id)).toBeNull();
  expect(await asha.do("repliedTo", { chatId: 1, userId: BEN }, chat.lines[0].message.id)).toMatchObject({ text: "hi Ben" });
  expect(left(asha)).toHaveLength(1);
  // The truth again: it goes on.
  site.api.malice = {};
  await asha.reload();
  expect((await asha.chat()).unlisted).toBe(false);
  await asha.say("still for you");
  await ben.shows(["hi Ben", "still for you"]);
});

test("a call for another person than the chat's is refused, also while everything is honest", async ({ pair }) => {
  const [asha] = await pair();
  for (const call of ["sendText", "retry", "goOn", "numbersMatch", "numbersDiffer", "securityNumberOf", "deleteForBoth"]) expect(await asha.do(call, { chatId: 1, userId: CHEN }, "x"), call).toBe("!WRONG_CHAT");
  expect(await outgoing(asha)).toEqual([]);
});

test("opening a chat: the answer has to be the chat of the person who was chosen", async ({ pair, site }) => {
  const [asha] = await pair();
  site.api.malice.answer = ({ method, path }, answer) => {
    if (method === "POST" && path === "/chats") answer.person = { ...answer.person, id: BEN };
  };
  expect(await asha.do("openChatWith", CHEN)).toBe("!WRONG_CHAT");
});

test("another name for the same chat is shown, until the person has looked at it", async ({ pair, site }) => {
  const [asha, ben] = await pair();
  await asha.say("hi Ben");
  await ben.shows(["hi Ben"]);
  expect((await asha.chat()).contact.nameBefore).toBeUndefined();
  site.api.names.set(BEN, "Chen Li");
  await asha.reload();
  await asha.do("showChat", 1);
  expect((await asha.chat()).contact).toMatchObject({ state: "SAME", nameBefore: "Ben Okoro" });
  await accept(asha);
  expect((await asha.chat()).contact.nameBefore).toBeUndefined();
  // After "They match" only another "They match" ends it.
  const { key } = await asha.do("securityNumberOf", 1);
  await asha.do("numbersMatch", 1, key);
  site.api.names.set(BEN, "Ben Okoro");
  await asha.reload();
  await asha.do("showChat", 1);
  expect(await asha.do("goOn", 1, key)).toBe("!MUST_COMPARE");
  expect((await asha.chat()).contact.nameBefore).toBe("Chen Li");
  await asha.do("numbersMatch", 1, key);
  expect((await asha.chat()).contact.nameBefore).toBeUndefined();
});

/* ---------- One number, one message ---------- */

test("delivered, and refused all the same: the next text has a number of its own and arrives, and the given-up one goes", async ({ pair, site }) => {
  const [asha, ben] = await pair();
  site.api.malice.answer = (asked) => {
    if (!isMessage(asked)) return;
    site.api.malice.answer = undefined;
    throw site.api.refuse(403, "BUDDY_PRIVATE_BLOCKED", { block: "PERSON_UNAVAILABLE" });
  };
  await asha.do("sendText", 1, "yes, pay it");
  expect(await asha.notSent()).toBe("BUDDY_PRIVATE_BLOCKED");
  const [one] = (await asha.chat()).outgoing;
  expect(one.maybeSent).toBe(true);
  await ben.shows(["yes, pay it"]);
  expect(await asha.do("discard", one.id)).toBe(true);
  await asha.say("no, stop");
  await ben.shows(["(deleted)", "no, stop"]);
  await asha.say("third");
  await ben.shows(["(deleted)", "no, stop", "third"]);
});

test("an honest refusal, given up: nothing seems to be missing for the other one", async ({ pair, site }) => {
  const [asha, ben] = await pair();
  site.api.blocked = true;
  for (const text of ["a", "b"]) {
    await asha.do("sendText", 1, text);
    await asha.notSent();
    expect(await asha.do("discard", (await asha.chat()).outgoing[0].id)).toBe(true);
  }
  site.api.blocked = false;
  await asha.say("c");
  await ben.shows(["c"]);
  await asha.reload();
  await asha.say("d");
  await ben.shows(["c", "d"]);
});

test("what was given up and comes late has no text", async ({ pair, site }) => {
  const [asha, ben] = await pair();
  await asha.say("one");
  await ben.shows(["one"]);
  site.api.malice.answer = (asked) => {
    if (!isMessage(asked)) return;
    site.api.malice.answer = undefined;
    throw site.api.refuse(403, "BUDDY_PRIVATE_BLOCKED");
  };
  await asha.do("sendText", 1, "changed my mind");
  await asha.notSent();
  const [copy] = ben.waiting;
  site.api.waiting = [];
  await asha.do("discard", (await asha.chat()).outgoing[0].id);
  await asha.say("two");
  await ben.shows(["one", "two"]);
  site.api.put(copy);
  await ben.shows(["one", "(deleted)", "two"]);
});

test("one that never left gives its number back", async ({ pair, site }) => {
  const [asha, ben] = await pair();
  await asha.say("one");
  // The very last look says no, so the request is written down and doesn't go.
  await asha.page.evaluate(() => {
    const all = window as any;
    const real = IDBDatabase.prototype.transaction;
    const query = navigator.locks.query.bind(navigator.locks);
    let writes = 0;
    navigator.locks.query = async () => {
      if (all.gate) await all.gate;
      return query();
    };
    IDBDatabase.prototype.transaction = function (this: IDBDatabase, ...given: any[]) {
      const made = (real as any).apply(this, given);
      // First the text as it waits, then the finished request.
      if (all.armed && this.name.endsWith("-vault") && given[1] === "readwrite" && ++writes === 2) {
        all.gate = new Promise((done) => { all.openGate = done; });
      }
      return made;
    } as any;
  });
  const { key } = await asha.do("securityNumberOf", 1);
  await asha.page.evaluate(() => { (window as any).armed = true; });
  await asha.do("sendText", 1, "two");
  await asha.page.waitForFunction(() => (window as any).openGate);
  await asha.page.evaluate(async (key) => {
    const done = window.door.numbersDiffer({ chatId: 1, userId: "u2" }, key);
    const all = window as any;
    all.gate = undefined;
    all.openGate();
    await done;
  }, key);
  expect(await asha.notSent()).toBe("NUMBERS_DIFFER");
  const [one] = (await asha.chat()).outgoing;
  expect([one.maybeSent, left(asha).length]).toEqual([false, 1]);
  await asha.do("discard", one.id);
  await asha.do("numbersMatch", 1, key);
  await asha.say("three");
  await ben.shows(["one", "three"]);
  expect((await ben.chat()).lines.map((line: any) => line.message.n)).toEqual([1, 2]);
  expect(site.api.messages.size).toBe(2);
});

test("the same number or id for another text: one line, never nothing", async ({ pair, site, desk }) => {
  const [, ben] = await pair();
  const chen = await villain((await desk(CHEN)).context, site, CHEN, ben); // chat 2
  await chen.write(ben, { text: "yes" }, { chatId: 2 });
  await ben.shows(["yes"], 2);
  await chen.write(ben, { n: 1, prev: null, text: "no" }, { chatId: 2 });
  await ben.shows(["yes", "(strange)"], 2);
});

test("one id in the text and another at the server: not shown, because nobody could remove it here", async ({ pair, site, desk }) => {
  const [, ben] = await pair();
  const chen = await villain((await desk(CHEN)).context, site, CHEN, ben); // chat 2
  await chen.write(ben, { text: "stays for ever" }, { chatId: 2, messageId: crypto.randomUUID() });
  await ben.shows(["(strange)"], 2);
  await chen.write(ben, { text: "honest" }, { chatId: 2 });
  await ben.shows(["(strange)", "(earlier)", "honest"], 2);
});

/* ---------- What was sealed for somebody else ---------- */

test("a finished request for an identity that was refused never goes out, not even after the right one was compared", async ({ desk, site }) => {
  const asha = await (await desk(ASHA)).setUp();
  const evil = await (await desk(BEN, "evil")).setUp();
  const [evilId, theirs] = [evil.here.id, () => left(asha).flat()];
  await asha.do("openChatWith", BEN);
  await asha.page.route("**/chats/1/messages", (route) => route.abort());
  await asha.do("sendText", 1, "for the real Ben");
  await asha.do("sendText", 1, "and this");
  await expect.poll(async () => (await asha.chat()).outgoing[0].maybeSent).toBe(true);
  const { key } = await asha.do("securityNumberOf", 1);
  await asha.do("numbersDiffer", 1, key);
  // At once, and the whole queue.
  expect(await outgoing(asha)).toEqual([["for the real Ben", "STOPPED", "NUMBERS_DIFFER"], ["and this", "WAITING", null]]);
  const real = await desk(BEN, "real");
  await real.open();
  await real.do("startAgain", { name: "Real", password: "right" });
  await asha.do("numbersMatch", 1, (await asha.do("securityNumberOf", 1)).key);
  await asha.page.unroute("**/chats/1/messages");
  await online(asha);
  await settled(asha);
  expect(theirs()).toEqual([]);
  await asha.do("retry", 1);
  await asha.sent();
  expect(theirs()).toEqual([real.here.id, real.here.id]);
  expect(theirs()).not.toContain(evilId);
  await real.shows(["for the real Ben", "and this"]);
});

test("stopped, accepted, and not tried again: it stays stopped after a reload, and only 'Try again' sends it", async ({ pair, site, desk }) => {
  const [asha, ben] = await pair();
  const thief = await stoppedTexts(asha, ben, site, desk);
  expect(await outgoing(asha)).toEqual([["first", "STOPPED", "IDENTITY_CHANGED"], ["second", "WAITING", null]]);
  await accept(asha);
  const before = left(asha).length;
  await asha.reload();
  await settled(asha, 4000);
  // The second one had no number yet, and is there all the same.
  expect(await outgoing(asha)).toEqual([["first", "STOPPED", "IDENTITY_CHANGED"], ["second", "WAITING", null]]);
  expect((await asha.chat()).outgoing[0].maybeSent).toBe(true);
  expect(left(asha)).toHaveLength(before);
  await asha.do("retry", 1);
  await asha.sent();
  await thief.shows(["(earlier)", "first", "second"]);
});

test("refused, and the server would take it by now: after a reload it is still stopped, until 'Try again'", async ({ pair, site }) => {
  const [asha, ben] = await pair();
  await asha.say("one");
  await ben.shows(["one"]);
  site.api.malice.fail = (asked) => (asked.who === ASHA && isMessage(asked) ? [403, "BUDDY_PERSON_UNAVAILABLE"] : undefined);
  await asha.do("sendText", 1, "two");
  const why = await asha.notSent();
  site.api.malice = {};
  const before = left(asha).length;
  await asha.reload();
  await settled(asha, 4000);
  expect(await outgoing(asha)).toEqual([["two", "STOPPED", why]]);
  expect(left(asha)).toHaveLength(before);
  await asha.do("retry", 1);
  await ben.shows(["one", "two"]);
});

test("discarding the first one doesn't send the second, and the second can be discarded as well", async ({ pair, site, desk }) => {
  const [asha, ben] = await pair();
  await stoppedTexts(asha, ben, site, desk);
  await accept(asha);
  const before = left(asha).length;
  await asha.do("sendText", 1, "third");
  const [first, second] = (await asha.chat()).outgoing;
  expect(await asha.do("discard", first.id)).toBe(true);
  await settled(asha);
  expect(await outgoing(asha)).toEqual([["second", "STOPPED", "IDENTITY_CHANGED"], ["third", "WAITING", null]]);
  expect(await asha.do("discard", second.id)).toBe(true);
  expect(await outgoing(asha)).toEqual([["third", "STOPPED", "IDENTITY_CHANGED"]]);
  expect(left(asha)).toHaveLength(before);
  // Gone already.
  expect(await asha.do("discard", second.id)).toBe(false);
});

test("a device that was removed since the copies were made: it gets nothing, and the others get new ones", async ({ pair, site, desk }) => {
  const [asha, ben] = await pair();
  const phone = await (await desk(BEN, "phone")).setUp("Phone");
  await letIn(ben, phone);
  await expect.poll(phone.phase).toBe("OPEN");
  site.api.malice.fail = (asked) => (asked.who === ASHA && isMessage(asked) ? [503, "BUDDY_BUSY"] : undefined);
  await asha.do("sendText", 1, "one");
  await expect.poll(async () => (await asha.chat()).outgoing[0].maybeSent).toBe(true);
  const gone = phone.here.id;
  await ben.do("removeDevice", gone);
  const before = left(asha).length;
  site.api.malice = {};
  await online(asha);
  await asha.sent();
  expect(left(asha).slice(before)).toEqual([[ben.here.id]]);
  await ben.shows(["one"]);
});

test("while one is on its way it can't be discarded; between two tries it can", async ({ pair, site }) => {
  const [asha, ben] = await pair();
  site.api.malice.silent = (asked) => (isMessage(asked) ? "BEFORE" : undefined);
  await asha.do("sendText", 1, "one");
  await expect.poll(() => left(asha).length).toBe(1);
  const [one] = (await asha.chat()).outgoing;
  expect([one.state, one.maybeSent, await asha.do("discard", one.id)]).toEqual(["SENDING", true, false]);
  site.api.malice = { fail: (asked) => (isMessage(asked) ? [503, "BUDDY_BUSY"] : undefined) };
  await expect.poll(() => left(asha).length, { timeout: 40_000 }).toBe(2);
  await settled(asha, 500);
  expect(await asha.do("discard", one.id)).toBe(true);
  site.api.malice = {};
  await asha.say("two");
  await ben.shows(["two"]);
});

/* ---------- Another person at the same browser ---------- */

/** The next request like this gets its answer only when `go` is called. */
async function slowly(desk: Desk, glob: string) {
  let go = () => {};
  const held = new Promise<void>((done) => { go = done; });
  let first = true;
  await desk.page.route(glob, async (route) => {
    const answer = await route.fetch();
    if (first) {
      first = false;
      await held;
    }
    await route.fulfill({ response: answer });
  });
  return go;
}
const signOut = async (desk: Desk) => {
  await desk.page.evaluate(() => window.signOut({ endSession: async () => undefined, clearLocal: () => { window.setAccessToken(null); window.useAuthStore.setState({ user: null }); } }));
  await settled(desk, 1800);
};
const signIn = (desk: Desk, user: string) => desk.page.evaluate((user) => window.signIn(user, "browser-of-u1"), user);

test("signing out in the middle of the set-up: nothing is made afterwards", async ({ desk }) => {
  const asha = await desk(ASHA);
  await asha.open();
  const go = await slowly(asha, "**/private/devices");
  const done = asha.do("setUp", { name: "Laptop", password: "right" });
  await expect.poll(() => asha.asked("POST /devices").length).toBe(1);
  await signOut(asha);
  go();
  await done;
  await settled(asha);
  const { phase, server, problem } = await asha.state;
  expect([phase, server, problem, await stores(asha.page)]).toEqual(["CLOSED", null, null, []]);
});

test("another person has set up meanwhile: their stores stay, and nobody's keys go out as somebody else", async ({ desk, site }) => {
  const asha = await desk(ASHA);
  await asha.open();
  const go = await slowly(asha, "**/private/devices");
  const done = asha.do("setUp", { name: "Asha's laptop", password: "right" });
  await expect.poll(() => asha.asked("POST /devices").length).toBe(1);
  await signOut(asha);
  await signIn(asha, CHEN);
  await asha.setUp("Chen's");
  const [before, asked] = [await stores(asha.page), site.api.asked.length];
  go();
  await done;
  await settled(asha);
  const { phase, server } = await asha.state;
  expect([phase, server.me.id, server.devices.map((one: any) => one.name)]).toEqual(["OPEN", CHEN, ["Chen's"]]);
  expect(await stores(asha.page)).toEqual(before);
  expect(site.api.asked.slice(asked).filter((one) => one.path.endsWith("/share") || JSON.stringify(one.body ?? {}).includes(`@${ASHA}:`))).toEqual([]);
});

test("the answer to 'Remove this device' comes after another person has signed in: nothing of theirs changes", async ({ pair }) => {
  const [asha] = await pair();
  const go = await slowly(asha, "**/private/devices/*");
  const done = asha.do("removeDevice", (await asha.state).server.hereId);
  await expect.poll(() => asha.asked(/^DELETE/).length).toBe(1);
  await signOut(asha);
  await signIn(asha, CHEN);
  await asha.setUp("Chen's");
  const chens = (await stores(asha.page)).filter((name) => name.includes(CHEN));
  go();
  await done;
  await settled(asha, 1500);
  const { phase, server } = await asha.state;
  expect([phase, server.me.id]).toEqual(["OPEN", CHEN]);
  expect((await stores(asha.page)).filter((name) => name.includes(CHEN))).toEqual(chens);
});

test("signing out while everything is being read: the keys are closed and the lock is free", async ({ pair }) => {
  const [asha] = await pair();
  await asha.load();
  const go = await slowly(asha, "**/keys/query");
  const opening = asha.open();
  await expect.poll(async () => asha.page.evaluate(async () => (await navigator.locks.query()).held?.length)).toBe(1);
  await expect.poll(async () => asha.asked("POST /keys/query").length).toBeGreaterThan(2);
  await signOut(asha);
  expect(await asha.page.evaluate(async () => (await navigator.locks.query()).held?.length)).toBe(0);
  go();
  await opening;
  expect(await asha.phase()).toBe("CLOSED");
});

test("signing out before there is anything to read, while the half of the key is on its way: the lock is free at once", async ({ pair }) => {
  const [asha] = await pair();
  await asha.load();
  const go = await slowly(asha, "**/devices/here/share");
  const opening = asha.open();
  const locks = () => asha.page.evaluate(async () => (await navigator.locks.query()).held?.length);
  await expect.poll(locks).toBe(1);
  await signOut(asha);
  await expect.poll(locks, { timeout: 3000 }).toBe(0);
  go();
  await opening;
  expect(await asha.phase()).toBe("CLOSED");
});

/* ---------- Answers that aren't ours ---------- */

test("a page of a proxy in place of an answer: not sent, not spoilt, and tried again", async ({ pair, site }) => {
  const [asha, ben] = await pair();
  const page = { status: 200, contentType: "text/html", body: "<html>Sign in to the network</html>" };
  await asha.page.route("**/chats/1/messages", (route) => route.fulfill(page));
  await asha.do("sendText", 1, "one");
  await expect.poll(async () => (await asha.chat()).outgoing[0]?.maybeSent).toBe(true);
  await settled(asha, 1000);
  expect([await asha.lines(), await outgoing(asha), site.api.messages.size]).toEqual([[], [["one", "SENDING", null]], 0]);
  await asha.page.unroute("**/chats/1/messages");
  await online(asha);
  await asha.sent();
  await ben.shows(["one"]);
  await asha.page.route("**/private/state", (route) => route.fulfill(page));
  await asha.reload();
  expect([await asha.phase(), (await asha.state).problem]).toEqual(["FAILED", "NO_ANSWER"]);
  await asha.page.unroute("**/private/state");
  await asha.open();
  expect([await asha.phase(), await asha.lines()]).toEqual(["OPEN", ["one"]]);
});

test("a list of chats that is broken, and keys that are none: no answer, and never 'spoilt'", async ({ pair, site }) => {
  const [asha, ben] = await pair();
  await asha.say("one");
  await ben.shows(["one"]);
  site.api.malice.answer = ({ who, method, path }, answer) => {
    if (who === BEN && method === "GET" && path === "/chats") answer.chats.push({ ...answer.chats[0], id: 9, person: null });
  };
  await ben.reload();
  expect([await ben.phase(), (await ben.state).problem]).toEqual(["FAILED", "NO_ANSWER"]);
  // The frame of an answer about keys, and nonsense in it.
  site.api.malice = { query: (answer, who) => { if (who === BEN) answer.device_keys = { nonsense: 7 }; } };
  await ben.open();
  expect(["OPEN", "FAILED"]).toContain(await ben.phase());
  expect((await ben.state).problem).not.toBe("DAMAGED");
  site.api.malice = {};
  await ben.reload();
  await ben.shows(["one"]);
});

test("'try again later' has a shortest and a longest time", async ({ pair, site }) => {
  const [asha] = await pair();
  site.api.malice.fail = ({ who, path }) => (who === ASHA && path.startsWith("/inbox") ? [429, "RATE", { retryAfterSeconds: 0.001 }] : undefined);
  await asha.event();
  await settled(asha);
  const before = asha.asked(/inbox/).length;
  await settled(asha, 6000);
  expect(asha.asked(/inbox/).length - before).toBeLessThanOrEqual(6);
});

test("the library never comes: said after a minute, and not 'opening' for ever", async ({ desk }) => {
  const asha = await desk(ASHA);
  await asha.open();
  await asha.page.route("**/*.wasm", () => undefined);
  await asha.page.clock.install();
  const done = asha.do("setUp", { name: "Laptop", password: "right" });
  await expect.poll(asha.phase).toBe("OPENING");
  await expect.poll(async () => { await asha.page.clock.runFor(10_000); return asha.phase(); }).toBe("FAILED");
  expect((await asha.state).problem).toBe("NOT_LOADED");
  await done;
});

/* ---------- What is missing ---------- */

test("the first message held back: one line says that there are earlier ones, and it goes when they come", async ({ pair, site }) => {
  const [asha, ben] = await pair();
  await asha.say("first");
  const [copy] = ben.waiting;
  site.api.waiting = [];
  await asha.say("second");
  await ben.shows(["(earlier)", "second"]);
  expect((await ben.chat()).lines[0]).toMatchObject({ line: "EARLIER", from: ASHA });
  site.api.put(copy);
  await ben.shows(["first", "second"]);
});

test("an answer that the server moves under another question", async ({ pair, site }) => {
  const [asha, ben] = await pair();
  await asha.say("Shall I cancel the order?");
  await ben.shows(["Shall I cancel the order?"]);
  await ben.do("openChatWith", ASHA);
  await ben.say("Yes, please");
  for (const one of asha.waiting) one.seq = 50;
  await asha.say("Shall I pay them double?");
  await asha.shows(["Shall I cancel the order?", "Shall I pay them double?", "Yes, please"]);
  expect((await asha.chat()).lines.map((line: any) => line.crossed)).toEqual([false, false, true]);
});

test("copies for a chat that nobody knows: something is said, and they wait", async ({ pair, site }) => {
  const [asha, ben] = await pair();
  await asha.say("one");
  await ben.shows(["one"]);
  await asha.say("two");
  site.api.waiting = site.api.waiting.map((one) => ({ ...one, chatId: 77 }));
  await ben.event();
  await expect.poll(async () => (await ben.state).stray).toBe(true);
  expect(ben.waiting).toHaveLength(1);
  site.api.waiting = site.api.waiting.map((one) => ({ ...one, chatId: 1 }));
  await ben.shows(["one", "two"]);
  expect((await ben.state).stray).toBe(false);
});

test("pages without end: a round ends, and what is strange is one line", async ({ pair, site }) => {
  const [asha, ben] = await pair();
  await asha.say("one");
  await ben.shows(["one"]);
  await settled(ben);
  let id = 1000;
  site.api.malice.answer = ({ who, method, path }, answer) => {
    if (who !== BEN || method !== "GET" || !path.startsWith("/inbox")) return;
    answer.more = true;
    answer.items = [{ id: String(++id), chatId: 1, seq: id, messageId: crypto.randomUUID(), senderId: ASHA, senderDeviceId: "d", commitment: "x", silent: true, sentAt: site.api.now(), copy: {} }];
  };
  const before = ben.asked(/GET .inbox/).length;
  await ben.event();
  await expect.poll(async () => (await ben.lines()).length, { timeout: 60_000 }).toBe(2);
  const pages = () => ben.asked(/GET .inbox/).length - before;
  await expect.poll(pages, { timeout: 120_000 }).toBeGreaterThanOrEqual(60);
  await settled(ben, 6000);
  expect(pages()).toBe(60);
  expect((await ben.chat()).lines[1].message).toMatchObject({ is: "STRANGE", times: 60 });
});

/* ---------- What goes away ---------- */

const RETENTION_DAY = 86_400_000;

test("removed by the workspace: a line without a text stays, on every page of a long list", async ({ pair, site }) => {
  const [asha, ben] = await pair();
  await asha.say("secret");
  await ben.shows(["secret"]);
  const { id } = (await ben.chat()).lines[0].message;
  // Far behind the 500 of one answer.
  site.api.removed = [...Array.from({ length: 1199 }, () => ({ chatId: 1, messageId: crypto.randomUUID() })), { chatId: 1, messageId: id }];
  // One round reads all of it: the next one would come after a minute.
  await ben.event();
  await expect.poll(() => ben.lines(), { timeout: 25_000 }).toEqual(["(removed)"]);
  await ben.reload();
  expect((await ben.chat()).lines[0].message).toMatchObject({ is: "REMOVED", text: null, sealed: null });
  expect((await ben.chat()).lines[0].message.hash).toBeUndefined();
  // The next round begins where this one stopped.
  await ben.event();
  await expect.poll(() => ben.asked(/GET .inbox/).at(-1)!.path).toContain("removedAfter=1200-0-0");
});

test("the other person was erased: their texts go, though the server doesn't say any more who it was", async ({ pair, site }) => {
  const [asha, ben] = await pair();
  await ben.do("openChatWith", ASHA);
  for (const [desk, text] of [[asha, "hers"], [ben, "his"]] as const) {
    await desk.say(text);
    await expect.poll(async () => { await ben.event(); return (await ben.lines()).at(-1); }, { intervals: [1500] }).toBe(text);
  }
  const [hers] = (await ben.chat()).lines;
  await ben.load(); // closed while it happens
  site.api.erased.add(ASHA);
  site.api.removed = [{ chatId: 1, messageId: hers.message.id }];
  await ben.open();
  await expect.poll(() => ben.lines()).toEqual(["(removed)", "his"]);
  const chat = await ben.chat();
  expect([chat.view.person.id, chat.view.person.name]).toEqual([ASHA, "Former colleague"]);
});

test("the workspace keeps messages for a number of days: older ones go when it is opened, by the server's clock, and new ones count as unread", async ({ pair, site }) => {
  const [asha, ben] = await pair();
  await asha.say("old");
  await ben.shows(["old"]);
  await ben.do("showChat", 1);
  await ben.do("showChat", null);
  site.api.retentionDays = 30;
  site.api.ahead = 29 * RETENTION_DAY;
  await ben.reload();
  expect(await ben.lines()).toEqual(["old"]);
  site.api.ahead = 31 * RETENTION_DAY;
  await ben.reload();
  expect(await ben.lines()).toEqual([]);
  // Now only the note of what was read says how far the count had come.
  await ben.reload();
  await asha.say("new");
  await ben.shows(["new"]);
  expect((await ben.chat()).unread).toBe(1);
  await ben.reload();
  expect(await ben.lines()).toEqual(["new"]);
});

test("while it stays open, older ones go once a day", async ({ pair, site }) => {
  const [asha, ben] = await pair();
  await asha.say("old");
  await ben.shows(["old"]);
  site.api.retentionDays = 30;
  site.api.ahead = 31 * RETENTION_DAY;
  await ben.event();
  await settled(ben);
  expect(await ben.lines()).toEqual(["old"]);
  await ben.page.clock.setSystemTime(Date.now() + RETENTION_DAY + 60_000);
  await ben.event();
  await expect.poll(() => ben.lines()).toEqual([]);
});

test("removed on another device while this browser was closed: said, and nothing stays here", async ({ pair, desk }) => {
  const [asha] = await pair();
  const phone = await (await desk(ASHA, "phone")).setUp("Phone");
  await letIn(asha, phone);
  await expect.poll(phone.phase).toBe("OPEN");
  await phone.load();
  expect(await stores(phone.page)).toHaveLength(3);
  await asha.do("removeDevice", phone.here.id);
  await phone.open();
  expect([await phone.phase(), (await phone.state).ended, await stores(phone.page)]).toEqual(["SET_UP", "REMOVED", []]);
});

/* ---------- Beside it ---------- */

test("a tab that lost the lock has no number in its menu", async ({ pair }) => {
  const [asha, ben] = await pair();
  await asha.say("one");
  await ben.shows(["one"]);
  const mark = () => ben.page.evaluate(() => window.useBuddyShell.getState().private);
  expect(await mark()).toEqual({ waiting: false, unread: 1 });
  const two = await newTab(ben.context, `${ben.site.origin}/engine.html`);
  await two.waitForFunction(() => window.signIn);
  await two.evaluate(async () => {
    window.signIn("u2", "browser-of-u2");
    await window.load();
    await window.door.useHere();
  });
  await expect.poll(ben.phase).toBe("OTHER_TAB");
  expect(await mark()).toEqual({ waiting: false, unread: 0 });
});

test("a screen that throws doesn't stop receiving", async ({ pair }) => {
  const [asha, ben] = await pair();
  await ben.page.evaluate(() => {
    window.door.onArrived(() => { throw new Error("a broken notice"); });
    const all = window as any;
    window.door.usePrivate.subscribe(() => { if (!all.whole) throw new Error("a broken screen"); });
  });
  await asha.say("one");
  await fetched(ben);
  await settled(ben);
  await asha.say("two");
  await fetched(ben);
  // Sending goes on as well: it shows each of its steps.
  await ben.do("sendText", 1, "three").catch(() => undefined);
  await asha.shows(["one", "two", "three"]);
  await ben.page.evaluate(() => { (window as any).whole = true; });
  await ben.shows(["one", "two", "three"]);
});

test("a device of one's own that takes no more is not counted as one of the other person", async ({ pair, desk, site }) => {
  const [asha, ben] = await pair();
  const phone = await (await desk(ASHA, "phone")).setUp("Phone");
  await letIn(asha, phone);
  await expect.poll(phone.phase).toBe("OPEN");
  site.api.full.add(phone.here.id);
  await asha.say("one");
  expect((await asha.chat()).lines[0].message.leftOut).toBeUndefined();
  await ben.shows(["one"]);
});

test("more than 250 chats: their keys are asked for in parts", async ({ pair, site }) => {
  const [asha] = await pair();
  site.api.malice.answer = ({ who, method, path }, answer) => {
    if (who === ASHA && method === "GET" && path === "/chats") for (let at = 0; at < 300; at++) answer.chats.push({ ...answer.chats[0], id: 100 + at, person: { ...answer.chats[0].person, id: `p${at}`, name: `Person ${at}` } });
  };
  await asha.reload();
  const named = () => asha.asked("POST /keys/query").map(({ body }) => Object.keys((body as any).device_keys));
  await expect.poll(() => new Set(named().flat()).size, { timeout: 60_000 }).toBe(302);
  expect(Math.max(...named().map((people) => people.length))).toBeLessThanOrEqual(250);
});

test("no space left in this browser: said at once, nothing has left, and 'Try again' sends it when there is some", async ({ pair }) => {
  const [asha, ben] = await pair();
  await asha.say("one");
  await ben.shows(["one"]);
  await asha.page.evaluate(() => {
    const real = IDBDatabase.prototype.transaction;
    const all = window as any;
    all.full = true;
    IDBDatabase.prototype.transaction = function (this: IDBDatabase, ...given: any[]) {
      if (all.full && this.name.endsWith("-vault") && given[1] === "readwrite") throw new DOMException("full", "QuotaExceededError");
      return (real as any).apply(this, given);
    } as any;
  });
  await asha.do("sendText", { chatId: 1, userId: BEN }, "two");
  await expect.poll(async () => (await asha.chat()).outgoing[0]).toMatchObject({ state: "STOPPED", why: "NO_ROOM", maybeSent: false });
  await asha.page.evaluate(() => { (window as any).full = false; });
  await asha.do("retry", { chatId: 1, userId: BEN });
  await ben.shows(["one", "two"]);
});
