/** The engine between honest people and an honest server: set up, write, delete, join, remove, sign out. */
import { ASHA, BEN, expect, letIn, stores, newTab, test, type Desk } from "./engine-help.ts";

test("two people write to each other", async ({ pair }) => {
  const [asha, ben] = await pair();
  await asha.say("Can we talk before Friday?");
  await ben.shows(["Can we talk before Friday?"]);
  expect((await ben.chat()).unread).toBe(1);
  await ben.say("Yes. Four o'clock?");
  await asha.shows(["Can we talk before Friday?", "Yes. Four o'clock?"]);
  expect(asha.waiting).toEqual([]);
  expect(ben.waiting).toEqual([]);
  await ben.do("showChat", 1);
  expect([(await ben.state).unread, await ben.page.evaluate(() => window.useBuddyShell.getState().private)]).toEqual([0, { waiting: false, unread: 0 }]);
  // All of it is there after a reload, and it is still read.
  await ben.reload();
  expect(await ben.lines()).toEqual(["Can we talk before Friday?", "Yes. Four o'clock?"]);
  expect((await ben.state).unread).toBe(0);
  await ben.say("Three");
  await asha.shows(["Can we talk before Friday?", "Yes. Four o'clock?", "Three"]);
  expect((await asha.state).phase).toBe("OPEN");
});

test("a reply is looked up here, and 'Delete for both' takes the text away on both sides", async ({ pair }) => {
  const [asha, ben] = await pair();
  await asha.say("first");
  await ben.shows(["first"]);
  const first = (await ben.chat()).lines[0].message;
  await ben.do("sendText", 1, "about that", first.id);
  await ben.sent();
  await asha.shows(["first", "about that"]);
  const reply = (await asha.chat()).lines[1].message;
  expect((await asha.do("repliedTo", 1, reply.replyTo)).text).toBe("first");
  expect(await asha.do("deleteForBoth", 1, reply)).toBe("!NOT_A_MESSAGE"); // not hers
  await asha.do("deleteForBoth", 1, (await asha.chat()).lines[0].message);
  await asha.sent();
  expect(await asha.lines()).toEqual(["(deleted)", "about that"]);
  await ben.shows(["(deleted)", "about that"]);
  // It was silent, and nothing of the text is left in what is kept.
  expect([...asha.site.api.messages.values()].length).toBe(3);
  expect((await ben.chat()).lines[0].message.sealed).toBeNull();
  await ben.reload();
  expect(await ben.lines()).toEqual(["(deleted)", "about that"]);
});

test("a second device: nothing before both have said 'They match', then everything new, and it starts empty", async ({ pair, desk }) => {
  const [asha, ben] = await pair();
  await asha.say("before");
  await ben.shows(["before"]);
  const phone = await (await desk(ASHA, "phone")).setUp("Phone");
  expect((await phone.state).phase).toBe("WAITING");
  // One that waits is in the way of nobody.
  await asha.say("while it waits");
  expect(await phone.do("sendText", 1, "no")).toBe("!WRONG_CHAT");
  await letIn(asha, phone);
  await expect.poll(phone.phase).toBe("OPEN");
  expect(await phone.lines()).toEqual([]);
  await ben.say("to both");
  await asha.shows(["before", "while it waits", "to both"]);
  await phone.shows(["to both"]);
  await phone.say("from the phone");
  await ben.shows(["before", "while it waits", "to both", "from the phone"]);
  await asha.shows(["before", "while it waits", "to both", "from the phone"]);
  // What this person wrote on another device of theirs is not unread, and can be deleted from here.
  const own = (await asha.chat()).lines[3].message;
  expect([own.from, own.device]).toEqual([ASHA, phone.here.id]);
  await asha.do("deleteForBoth", 1, own);
  await ben.shows(["before", "while it waits", "to both", "(deleted)"]);
  // The laptop's two messages from before were not for this device.
  await phone.shows(["(earlier)", "to both", "(deleted)"]);
  // Ben's own list and the server's agree that a device was added.
  await ben.do("showChat", 1);
  const { server, here } = await ben.do("keyChanges", 1);
  expect(server.events[0].what).toBe("APPROVED");
  expect(here.changes.map((one: any) => [one.what, one.device])).toEqual([["DEVICE_ADDED", phone.here.id]]);
});

for (const side of ["main", "new"] as const)
  test(`'They don't match' on the ${side} device: refused, and nothing of it is left`, async ({ desk }) => {
    const asha = await (await desk(ASHA)).setUp();
    const phone = await (await desk(ASHA, "phone")).setUp("Phone");
    const id = phone.here.id;
    const pressed = side === "main" ? asha : phone;
    expect(await pressed.do("joinDiffers", (await pressed.do("joining", id)).compared)).toBeUndefined();
    await phone.event();
    await expect.poll(phone.phase).toBe("SET_UP");
    if (side === "main") expect((await phone.state).ended).toBe("REFUSED");
    await expect.poll(() => stores(phone.page)).toEqual([]);
    expect(asha.site.api.devices.find((one) => one.id === id)!.state).toBe("REMOVED");
    expect((await asha.state).phase).toBe("OPEN");
    // It may ask again.
    await phone.setUp("Phone once more");
    expect((await phone.state).phase).toBe("WAITING");
  });

test("a device that is removed elsewhere closes, deletes what it had, and can be set up again", async ({ pair, desk }) => {
  const [asha, ben] = await pair();
  const phone = await (await desk(ASHA, "phone")).setUp("Phone");
  await letIn(asha, phone);
  await expect.poll(phone.phase).toBe("OPEN");
  await ben.do("openChatWith", ASHA);
  await ben.say("hello");
  await phone.shows(["hello"]);
  await asha.do("removeDevice", phone.here.id);
  await phone.event();
  await expect.poll(phone.phase).toBe("SET_UP");
  expect([(await phone.state).ended, (await phone.state).chats]).toEqual(["REMOVED", []]);
  await expect.poll(() => stores(phone.page)).toEqual([]);
  await ben.say("only for the laptop");
  await asha.shows(["hello", "only for the laptop"]);
  // One's own, in the same page.
  await asha.do("removeDevice", asha.here.id);
  expect(await asha.phase()).toBe("SET_UP");
  await expect.poll(() => stores(asha.page)).toEqual([]);
  await asha.setUp("Once more");
  expect(await asha.phase()).toBe("OPEN");
});

test("signing out: memory and stores give nothing in the same step, also when the server doesn't answer", async ({ pair }) => {
  const [asha, ben] = await pair();
  await asha.say("a very private word");
  await ben.shows(["a very private word"]);
  const now = await ben.page.evaluate(() => {
    void window.signOut({ endSession: () => new Promise(() => undefined), clearLocal: () => undefined });
    const { phase, chats, server, unread } = window.door.usePrivate.getState();
    return { phase, chats, server, unread, dot: window.useBuddyShell.getState().private };
  });
  expect(now).toEqual({ phase: "CLOSED", chats: [], server: null, unread: 0, dot: null });
  for (const [name, ...given] of [["sendText", 1, "x"], ["showChat", 1], ["findPeople", ""], ["securityNumberOf", 1], ["keyChanges", null]] as const) if (name !== "showChat") expect(await ben.do(name, ...given), name).toBe("!CLOSED");
  // Another person in the same browser has a store of their own, and finds nothing.
  await ben.page.evaluate(() => window.signIn("u3", "browser-of-u2"));
  await ben.open();
  expect(await ben.phase()).toBe("SET_UP");
  expect((await stores(ben.page)).every((name) => name.includes("w1-u2"))).toBe(true);
  // The store of the app changes to another person: the same.
  await ben.page.evaluate(() => window.signIn("u2", "browser-of-u2"));
  await ben.open();
  expect(await ben.lines()).toEqual(["a very private word"]);
  expect(await ben.page.evaluate(() => { window.useAuthStore.setState({ user: undefined }); return window.door.usePrivate.getState().phase; })).toBe("CLOSED");
});

test("150 messages after a long time offline: all of them, in order, and each once", async ({ pair }) => {
  test.setTimeout(600_000);
  const [asha, ben] = await pair();
  await ben.page.goto("about:blank");
  const all = Array.from({ length: 150 }, (_, at) => `message ${at + 1}`);
  await asha.page.evaluate((all) => { for (const text of all) window.door.sendText({ chatId: 1, userId: "u2" }, text); }, all);
  await expect.poll(async () => (await asha.chat()).outgoing.length, { timeout: 300_000 }).toBe(0);
  await ben.reload();
  await expect.poll(async () => (await ben.lines()).length, { timeout: 200_000 }).toBe(150);
  expect(await ben.lines()).toEqual(all);
  expect((await ben.chat()).unread).toBe(150);
  expect(ben.waiting).toEqual([]);
  // Confirmed by lists, in two pages.
  expect(ben.asked("POST /inbox/received").map((one) => one.body.ids.length)).toEqual([100, 50]);
});

test("two tabs: one holds the keys, and 'Use it here' takes them at once", async ({ pair }) => {
  const [asha, ben] = await pair();
  await asha.say("one");
  await ben.shows(["one"]);
  const page = await newTab(ben.context, `${ben.site.origin}/engine.html`);
  const second = new (ben.constructor as typeof Desk)(page, ben.context, ben.site, ben.user, ben.browser);
  await second.reload();
  expect(await second.phase()).toBe("OTHER_TAB");
  expect((await second.state).chats).toEqual([]);
  await second.do("useHere");
  expect([await second.phase(), await second.lines()]).toEqual(["OPEN", ["one"]]);
  await expect.poll(ben.phase).toBe("OTHER_TAB");
  expect([(await ben.state).chats, await ben.do("sendText", 1, "x")]).toEqual([[], "!CLOSED"]);
  await second.say("from the second");
  await asha.shows(["one", "from the second"]);
});

test("the text is nowhere but in the sealed store: not in the app's other stores, the address, the title, the console or on the wire", async ({ pair, site }) => {
  const [asha, ben] = await pair();
  const said: string[] = [];
  for (const { page } of [asha, ben]) page.on("console", (line) => said.push(line.text()));
  const word = "zanzibar-lighthouse";
  await asha.say(word);
  await ben.shows([word]);
  // A failure says nothing either.
  site.api.blocked = true;
  await asha.do("sendText", 1, `${word} again`);
  expect(await asha.notSent()).toBe("BUDDY_PRIVATE_BLOCKED");
  for (const { page } of [asha, ben]) {
    const places = await page.evaluate(() => JSON.stringify([window.useBuddy.getState(), window.useBuddyShell.getState(), window.useAuthStore.getState(), { ...localStorage }, { ...sessionStorage }, history.state, location.href, document.title, document.body.innerHTML, performance.getEntriesByType("resource").map((one) => one.name)]));
    expect(places).not.toContain(word);
  }
  expect(said.join("\n")).not.toContain(word);
  expect(site.office.seen.join("\n")).not.toContain(word);
  expect(site.office.seen.length).toBeGreaterThan(20);
});

test("a device that hasn't been open for a long time is left out, and the sender learns of it", async ({ pair, desk, site }) => {
  const [asha, ben] = await pair();
  const phone = await (await desk(BEN, "phone")).setUp("Phone");
  await letIn(ben, phone);
  site.api.full.add(phone.here.id);
  await asha.say("for the laptop");
  expect((await asha.chat()).lines[0].message.leftOut).toBe(1);
  await ben.shows(["for the laptop"]);
  expect(phone.waiting).toEqual([]);
  site.api.full.add(ben.here.id);
  await asha.do("sendText", 1, "for nobody");
  expect(await asha.notSent()).toBe("ALL_CLOSED");
  // Its number was not used up: nothing is missing afterwards.
  await asha.do("discard", (await asha.chat()).outgoing[0].id);
  site.api.full.clear();
  await asha.say("for both");
  await ben.shows(["for the laptop", "for both"]);
});

test("switched off for the workspace: reading goes on, writing doesn't", async ({ pair, site }) => {
  const [asha, ben] = await pair();
  await asha.say("sent before");
  site.api.mode = "STOPPED";
  await ben.reload();
  await ben.shows(["sent before"]);
  expect(await ben.do("sendText", 1, "x")).toBe("!BUDDY_PRIVATE_STOPPED");
  // She doesn't know yet.
  await asha.do("sendText", 1, "too late");
  expect(await asha.notSent()).toBe("BUDDY_PRIVATE_STOPPED");
  site.api.mode = "OFF";
  await ben.event();
  await expect.poll(ben.phase).toBe("OFF");
  expect(await ben.page.evaluate(() => window.useBuddyShell.getState().private)).toBeNull();
});

test("what a browser is told before anything is opened", async ({ desk, site }) => {
  const asha = await desk(ASHA);
  site.api.remembered = false;
  await asha.open();
  expect(await asha.phase()).toBe("NOT_REMEMBERED");
  site.api.remembered = true;
  site.api.mode = "OFF";
  await asha.open();
  expect(await asha.phase()).toBe("OFF");
  site.api.mode = "TRIAL";
  await asha.open();
  expect(await asha.phase()).toBe("SET_UP");
  expect(await asha.do("setUp", { name: "Laptop", password: "wrong" })).toBe("!BUDDY_PRIVATE_SIGN_IN_AGAIN");
  expect(await asha.phase()).toBe("SET_UP");
  expect(await stores(asha.page)).toEqual([]);
  // Nothing of the library was loaded for any of this.
  expect(site.loaded.filter((one) => one.path.endsWith(".wasm"))).toEqual([]);
});

test("'Start again': a wrong password loses nothing, a right one begins from nothing", async ({ pair }) => {
  const [asha, ben] = await pair();
  await ben.do("openChatWith", ASHA);
  await ben.say("old");
  await asha.shows(["old"]);
  expect(await asha.do("startAgain", { name: "Laptop", password: "wrong" })).toBe("!BUDDY_PRIVATE_SIGN_IN_AGAIN");
  expect([await asha.phase(), await asha.lines()]).toEqual(["OPEN", ["old"]]);
  await asha.do("startAgain", { name: "Laptop", password: "right" });
  expect([await asha.phase(), await asha.lines()]).toEqual(["OPEN", []]);
  // Ben is stopped until he decides.
  await ben.do("sendText", 1, "are you there?");
  expect(await ben.notSent()).toBe("IDENTITY_CHANGED");
  expect((await ben.do("keyChanges", 1)).server.events.slice(0, 2).map((one: any) => one.what)).toEqual(["SET_UP", "STARTED_AGAIN"]);
  expect((await ben.do("keyChanges", 1)).here.changes.map((one: any) => one.what)).toEqual(["KEY", "DEVICE_ADDED", "DEVICE_GONE"]);
  await ben.do("goOn", 1, (await ben.do("securityNumberOf", 1)).key);
  await ben.do("retry", 1);
  await ben.sent();
  // One message for the old device came before it. The new one can't know what it was, and doesn't have it.
  await asha.shows(["(earlier)", "are you there?"]);
});
