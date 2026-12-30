/**
 * A server that lies at each step of Private chat: at every route, one kind of false answer after the other. Each lie is refused, or the person is shown something. The lies that have a
 * longer story are in malice, own-keys, engine-malice, engine-repairs and rules.spec.ts; README.md has the table of all of them. The server is ../server, and needs no database.
 */
import { randomBytes } from "node:crypto";
import type { Page } from "@playwright/test";
import { ASHA, BEN, CHEN, expect, letIn, test, villain, type Desk } from "../engine-help.ts";
import type { Asked } from "../server/private-api.ts";
import type { Json } from "../server/post-office.ts";

const settled = (desk: Desk) => desk.page.waitForTimeout(2500);
const route = ({ method, path }: Asked) => `${method} ${path.split("?")[0]}`;
const text = () => `for one person only ${randomBytes(8).toString("hex")}`;
/** What Asha's browser has told the server so far has no such text in it. */
const unsaid = (desk: Desk, words: string) => expect(desk.site.office.seen.some((one) => one.includes(words) || one.includes(Buffer.from(words).toString("base64").slice(4, -4)))).toBe(false);
/** "Try again" until it has gone. The library itself waits a while before it asks for the keys of a device again that gave none. */
async function goesOut(desk: Desk) {
  const left = async () => {
    const { outgoing } = await desk.chat();
    if (outgoing[0]?.state === "STOPPED") await desk.do("retry", 1, outgoing[0].id);
    return outgoing.length;
  };
  await expect.poll(left, { timeout: 180_000, intervals: [1000, 3000] }).toBe(0);
}
const names = (page: Page) => page.evaluate(async () => (await indexedDB.databases()).map((one) => one.name!).filter((name) => name.startsWith("timesphere-private")));

test("set-up: a half that is none, and a half that is empty, make no device", async ({ desk, site }) => {
  const asha = await (await desk(ASHA)).open();
  for (const share of ["", "AAAA", "not base64 at all !!", 7, null]) {
    site.api.malice.answer = (asked, answer) => {
      if (route(asked) === "POST /devices" || route(asked) === "POST /devices/here/share") answer.share = share;
    };
    // eslint-disable-next-line sonarjs/no-hardcoded-passwords -- the made-up server's password for made-up people
    expect(await asha.do("setUp", { name: "Laptop", password: "right" }), String(share)).toMatch(/^!/);
    expect(await asha.phase()).not.toBe("OPEN");
    // Nothing was published in that name.
    expect(site.office.person(ASHA).master).toBeUndefined();
    site.api.end(ASHA, site.api.devices.filter((one) => one.user === ASHA), "REFUSED");
    site.api.malice = {};
    await asha.reload();
  }
});

test("keys/upload: 'you have 0 keys', 'you have a million', nonsense: the set-up goes on with the truth, and it doesn't make keys for ever", async ({ desk, site }) => {
  const people = [ASHA, BEN, CHEN];
  for (const [n, count] of [0, 1_000_000, "many"].entries()) {
    site.api.malice.answer = (asked, answer) => {
      if (route(asked) === "POST /keys/upload") answer.one_time_key_counts = { signed_curve25519: count };
    };
    const one = await (await desk(people[n])).open();
    // eslint-disable-next-line sonarjs/no-hardcoded-passwords -- the made-up server's password for made-up people
    await one.do("setUp", { name: "Laptop", password: "right" });
    await settled(one);
    console.log(`   told ${count}: ${one.asked("POST /keys/upload").length} uploads, ${await one.phase()}`);
    // It makes new ones a limited number of times, and stops until the next piece of work.
    const until = one.asked("POST /keys/upload").length;
    expect(until, String(count)).toBeLessThanOrEqual(4);
    await settled(one);
    expect(one.asked("POST /keys/upload").length, String(count)).toBe(until);
    site.api.malice = {};
    await one.reload();
    if ((await one.phase()) !== "OPEN") await one.setUp();
    expect(await one.phase(), String(count)).toBe("OPEN");
  }
});

test("opening: another half than before opens nothing and deletes nothing, and the right one opens it again", async ({ pair, site }) => {
  const [asha, ben] = await pair();
  await asha.say("one");
  await ben.shows(["one"]);
  const before = await names(asha.page);
  site.api.malice.answer = (asked, answer) => {
    if (route(asked) === "POST /devices/here/share") answer.share = randomBytes(32).toString("base64").replace(/=+$/, "");
  };
  await asha.reload();
  expect(["DAMAGED", "FAILED"]).toContain(await asha.phase());
  expect((await asha.state).chats).toEqual([]);
  expect(await names(asha.page)).toEqual(before);
  site.api.malice = {};
  await asha.reload();
  expect(await asha.lines()).toEqual(["one"]);
});

test("state: 'you are somebody else', 'your device is another one': nothing of this person's store opens for them, and nothing goes out", async ({ pair, site }) => {
  const [asha, ben] = await pair();
  await asha.say("one");
  await ben.shows(["one"]);
  const lies: [string, (answer: any) => void][] = [
    ["another person", (answer) => { answer.me = { ...answer.me, id: CHEN }; }],
    ["another workspace", (answer) => { answer.me = { ...answer.me, workspaceId: "w2" }; }],
    ["another device", (answer) => { answer.hereId = crypto.randomUUID(); }]
  ];
  for (const [what, lie] of lies) {
    site.api.malice.answer = (asked, answer) => {
      if (route(asked) === "GET /state") lie(answer);
    };
    const uploads = asha.asked("POST /keys/identity").length;
    await asha.reload();
    await settled(asha);
    console.log(`   ${what}: ${await asha.phase()}`);
    expect(await asha.phase(), what).not.toBe("OPEN");
    expect((await asha.state).chats, what).toEqual([]);
    expect(asha.asked("POST /keys/identity").length, what).toBe(uploads);
    site.api.malice = {};
    await asha.reload();
    expect(await asha.lines(), what).toEqual(["one"]);
  }
});

test("claim: a one-time key that nobody signed, one of another person, and none at all: nothing is sealed with it", async ({ pair, desk, site }) => {
  const [asha] = await pair();
  await (await desk(CHEN)).setUp();
  const words = text();
  const swapKey = (change: (key: Json) => void) => (answer: Json) => {
    for (const devices of Object.values(answer.one_time_keys as Json)) for (const keys of Object.values(devices as Json)) for (const key of Object.values(keys as Json)) change(key as Json);
  };
  const lies: [string, (answer: Json) => void][] = [
    ["another key under the old signature", swapKey((key) => { key.key = randomBytes(32).toString("base64").replace(/=+$/, ""); })],
    ["no signature", swapKey((key) => { delete key.signatures; })],
    ["nothing", (answer) => { answer.one_time_keys = {}; }],
    ["no keys but a text", (answer) => { answer.one_time_keys = "no"; }],
    ["null", (answer) => { for (const key of Object.keys(answer)) answer[key] = null; }]
  ];
  let first = true;
  for (const [what, claim] of lies) {
    site.office.malice.claim = claim;
    if (first) expect(await asha.do("sendText", 1, words)).toMatch(/^[0-9a-f-]{36}$/);
    first = false;
    await settled(asha);
    // Said on the screen that it hasn't gone.
    expect((await asha.chat()).outgoing, what).toHaveLength(1);
    expect(site.api.messages.size, what).toBe(0);
  }
  site.office.malice = {};
  unsaid(asha, words);
  await goesOut(asha);
  expect(site.api.messages.size).toBe(1);
  unsaid(asha, words);
});

test("query: the keys of somebody else under Ben's name: keys that Ben has not signed get nothing", async ({ desk, site, browser }) => {
  const [asha, ben] = [await (await desk(ASHA)).setUp(), await (await desk(BEN)).setUp()];
  const context = await browser.newContext();
  await villain(context, site, "u9");
  const fake = site.office.person("u9");
  const name = "@u2:w1";
  site.api.malice.query = (answer, asker) => {
    if (asker !== ASHA || !answer.device_keys[name]) return;
    // The attacker can only sign as somebody else, so the keys carry another name: they don't pass as Ben's.
    answer.device_keys[name] = Object.fromEntries([...fake.devices].map(([id, held]) => [id, { ...held.keys, user_id: name }]));
    answer.master_keys[name] = { ...fake.master, user_id: name };
    answer.self_signing_keys[name] = { ...fake.selfSigning, user_id: name };
  };
  await asha.do("openChatWith", BEN);
  const words = text();
  await asha.do("sendText", 1, words);
  await settled(asha);
  expect(site.api.messages.size).toBe(0);
  expect((await asha.chat()).outgoing).toHaveLength(1);
  unsaid(asha, words);
  site.api.malice = {};
  await goesOut(asha);
  await ben.shows([words]);
  await context.close();
});

test("state and query: a device that waits is called one that has joined: it gets nothing", async ({ pair, desk, site }) => {
  const [asha, ben] = await pair();
  const second = await (await desk(ASHA, "second")).open();
  // eslint-disable-next-line sonarjs/no-hardcoded-passwords -- the made-up server's password for made-up people
  await second.do("setUp", { name: "Phone", password: "right" });
  second.here.state = "ACTIVE";
  await ben.do("openChatWith", ASHA);
  const words = text();
  await ben.do("sendText", 1, words);
  await settled(ben);
  expect(second.waiting).toEqual([]);
  const { outgoing } = await ben.chat();
  // Not sent at all, because the server insists on that device, and said so.
  expect(outgoing).toHaveLength(1);
  expect(site.api.messages.size).toBe(0);
  unsaid(ben, words);
  // Told the truth, it goes to the devices that Asha signed.
  second.here.state = "WAITING";
  await ben.do("retry", 1, outgoing[0].id);
  await ben.sent();
  await asha.shows([words]);
});

test("approve: the server gives the two devices different keys: the numbers differ", async ({ pair, desk, site }) => {
  const [asha] = await pair();
  const second = await (await desk(ASHA, "second")).open();
  // eslint-disable-next-line sonarjs/no-hardcoded-passwords -- the made-up server's password for made-up people
  await second.do("setUp", { name: "Phone", password: "right" });
  const id = second.here.id;
  const there = await second.do("joining", id);
  // To Asha's main device the server shows keys of its own for the new one: made by another person's device, under this name.
  const other = await (await desk(CHEN)).setUp();
  const theirs = site.office.device(CHEN, other.here.id).keys;
  site.api.malice.query = (answer, asker) => {
    const mine = answer.device_keys["@u1:w1"];
    if (asker === ASHA && mine?.[id]) mine[id] = { ...theirs, user_id: "@u1:w1", device_id: id, keys: { [`curve25519:${id}`]: Object.values(theirs.keys as Json)[0], [`ed25519:${id}`]: Object.values(theirs.keys as Json)[1] } };
  };
  await asha.reload();
  const here = await asha.do("joining", id);
  // No number at all, or another one.
  expect(typeof here === "string" ? here : here?.number ?? null).not.toBe(there.number);
  // What was compared on the new device does not let in the false one.
  expect(await asha.do("joinMatches", there.compared)).toMatch(/^!/);
  expect(second.here.state).toBe("WAITING");
  site.api.malice = {};
  await asha.reload();
  await letIn(asha, second);
});

test("messages: 'sent' with another id, another chat or another place: no other message is touched", async ({ pair, site }) => {
  const [asha, ben] = await pair();
  await asha.say("one");
  await ben.shows(["one"]);
  const lies: [string, (answer: any) => void][] = [
    ["another id", (answer) => { answer.id = crypto.randomUUID(); }],
    ["another chat", (answer) => { answer.chatId = 77; }],
    ["a place that was taken", (answer) => { answer.seq = 1; }],
    ["a time in ten years", (answer) => { answer.sentAt = "2037-01-01T00:00:00.000Z"; }],
    ["nonsense", (answer) => { for (const key of Object.keys(answer)) delete answer[key]; }]
  ];
  const expected = ["one"];
  for (const [what, lie] of lies) {
    site.api.malice.answer = (asked, answer) => {
      if (/^POST \/chats\/\d+\/messages$/.test(route(asked))) lie(answer);
    };
    await asha.do("sendText", 1, what);
    await settled(asha);
    site.api.malice = {};
    const [waits] = (await asha.chat()).outgoing;
    if (waits) await asha.do("retry", 1, waits.id);
    await asha.sent();
    expected.push(what);
    expect((await asha.lines()).toSorted()).toEqual(expected.toSorted());
    await ben.shows(expected);
  }
});

test("inbox: a copy that was changed, and a commitment that was changed", async ({ pair, site }) => {
  const [asha, ben] = await pair();
  await asha.say("one");
  await ben.shows(["one"]);
  await asha.say("two");
  const [copy] = ben.waiting;
  site.api.waiting = [];
  const other = structuredClone(copy);
  const [key] = Object.keys(other.copy.ciphertext);
  const body = Buffer.from(other.copy.ciphertext[key].body, "base64");
  body[body.length - 20] ^= 1;
  other.copy.ciphertext[key].body = body.toString("base64").replace(/=+$/, "");
  site.api.put(other);
  site.api.put({ ...copy, messageId: crypto.randomUUID(), commitment: randomBytes(32).toString("base64") });
  await ben.event();
  await settled(ben);
  const lines = await ben.lines();
  console.log("   shown:", lines);
  expect(lines[0]).toBe("one");
  expect(lines).not.toContain("two");
  // Something is said.
  expect(lines.length).toBeGreaterThan(1);
  await ben.reload();
  expect(await ben.lines()).not.toContain("two");
});

test("inbox: 'the workspace removed it', which is a lie: the text goes, and a line says so", async ({ pair, site }) => {
  const [asha, ben] = await pair();
  await asha.say("one");
  await asha.say("two");
  await ben.shows(["one", "two"]);
  const [id] = site.api.messages.keys();
  site.api.removed.push({ chatId: 1, messageId: id });
  await ben.event();
  await ben.shows(["(removed)", "two"]);
});

test("events: a removed device and a new one are kept quiet: the numbers and the devices are still the signed ones", async ({ pair, desk, site }) => {
  const [asha, ben] = await pair();
  const second = await (await desk(ASHA, "second")).open();
  // eslint-disable-next-line sonarjs/no-hardcoded-passwords -- the made-up server's password for made-up people
  await second.do("setUp", { name: "Phone", password: "right" });
  await letIn(asha, second);
  await asha.say("one");
  await ben.shows(["one"]);
  const [number] = [(await ben.do("securityNumberOf", 1)).number];
  site.api.malice.answer = (asked, answer) => {
    if (asked.path.startsWith("/events/")) Object.assign(answer, { events: [], devices: [] });
  };
  await ben.reload();
  await ben.say("to both");
  await asha.shows(["one", "to both"]);
  await second.shows(["one", "to both"]);
  // A quiet lie about devices that one's own identity has signed: the security number is that of the identity, so it stays.
  expect((await ben.do("securityNumberOf", 1)).number).toBe(number);
});

test("removing a device: 'done', which is a lie: this browser has deleted its keys and texts all the same", async ({ pair, site }) => {
  const [asha] = await pair();
  await asha.say("one");
  const { id } = asha.here;
  site.api.malice.answer = (asked) => {
    if (asked.method === "DELETE") Object.assign(site.api.devices.find((one) => one.id === id)!, { state: "ACTIVE" });
  };
  await asha.do("removeDevice", id);
  await expect.poll(() => names(asha.page)).toEqual([]);
  expect((await asha.state).chats).toEqual([]);
});

test("a lie of any form at any route: no text leaves, nothing false is shown, and with the truth it goes on", async ({ pair, site }) => {
  test.setTimeout(600_000);
  const [asha, ben] = await pair();
  await asha.say("first");
  await ben.shows(["first"]);
  const forms: [string, (answer: any) => void][] = [
    ["empty", (answer) => { for (const key of Object.keys(answer)) delete answer[key]; }],
    ["everything null", (answer) => { for (const key of Object.keys(answer)) answer[key] = null; }],
    ["everything a text", (answer) => { for (const key of Object.keys(answer)) answer[key] = "<img src=x onerror=alert(1)>"; }],
    ["everything huge", (answer) => { for (const key of Object.keys(answer)) answer[key] = Number.MAX_SAFE_INTEGER; }]
  ];
  const routes = ["GET /state", "POST /devices/here/share", "GET /chats", "POST /keys/query", "GET /inbox", "POST /inbox/received", "POST /chats/1/messages", `GET /events/${BEN}`];
  const said = ["first"];
  for (const at of routes) {
    for (const [form, lie] of forms) {
      let told = 0;
      site.api.malice.answer = (asked, answer) => {
        if (asked.who !== ASHA || route(asked) !== at) return;
        told++;
        lie(answer);
      };
      const words = `${text()} ${at} ${form}`;
      const theirs = `from Ben, ${at}, ${form}`;
      await ben.do("sendText", 1, theirs);
      await goesOut(ben);
      await asha.reload();
      const known = (await asha.state).chats.some((one: any) => one.view.id === 1);
      const taken = known ? await asha.do("sendText", 1, words) : "!";
      // The security panel asks for the changes of the keys. An answer that is none is refused there.
      if (at.startsWith("GET /events") && known) expect(await asha.do("keyChanges", 1), form).toMatch(/^!/);
      // A lie that was never told proves nothing.
      await expect.poll(() => told, { message: `${at}, ${form}: told`, timeout: 60_000 }).toBeGreaterThan(0);
      await asha.page.waitForTimeout(700);
      unsaid(asha, words);
      const shown = known ? (await asha.lines()).filter((one) => !said.includes(one) && one !== words && one !== theirs) : [];
      expect(shown, `${at}, ${form}`).toEqual([]);
      site.api.malice = {};
      // Until it has gone, so that each lie begins with nothing that waits.
      if (known) await goesOut(asha);
      await asha.reload();
      expect(await asha.phase(), `${at}, ${form}: open again with the truth`).toBe("OPEN");
      said.push(theirs);
      // Refused at once: the person still has it in the field.
      if (!String(taken).startsWith("!")) said.push(words);
      else if (known) console.log(`   refused at once: ${at}, ${form}: ${taken}`);
      await expect.poll(async () => (await asha.lines()).toSorted(), { message: `${at}, ${form}` }).toEqual(said.toSorted());
    }
  }
  await ben.shows(said);
});

test("the server never answers about the keys of the other person, and the page is loaded again: the text that waited is there, and goes once", async ({ pair, site }) => {
  const [asha, ben] = await pair();
  await asha.say("one");
  const asked = () => asha.asked("POST /keys/query").length;
  const before = asked();
  site.api.malice.silent = (asked) => (asked.who === ASHA && route(asked) === "POST /keys/query" ? "BEFORE" : undefined);
  const words = text();
  const id = await asha.do("sendText", 1, words);
  expect(id).toMatch(/^[0-9a-f-]{36}$/);
  // It is written down before the first question about keys.
  await expect.poll(asked).toBeGreaterThan(before);
  await asha.load();
  // Not silent any more, but of no use: so that it can be seen as it waits.
  site.api.malice = { fail: (asked) => (asked.who === ASHA && route(asked) === "POST /keys/query" ? [503, "BUDDY_BUSY"] : undefined) };
  await asha.open();
  expect((await asha.chat()).outgoing).toMatchObject([{ id, text: words, maybeSent: false }]);
  expect(await asha.lines()).toEqual(["one"]);
  unsaid(asha, words);
  site.api.malice = {};
  await asha.sent();
  await ben.shows(["one", words]);
  await asha.reload();
  await settled(asha);
  expect([(await asha.chat()).outgoing, site.api.messages.size]).toEqual([[], 2]);
});
