/**
 * Private chat, messages over HTTP (services/buddy/private/chats.ts, send.ts, inbox.ts): the chat with one person, sending copies, fetching and confirming them. The copies are made-up
 * bytes in the right form. What happens at the same moment is in buddy-private-messages-races, what ends at night in buddy-private-upkeep.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { BUDDY_PRIVATE_ENVELOPE, BUDDY_PRIVATE_LIMITS, buddyPrivateSendSchema, type BuddyPrivateChatView, type BuddyPrivateEvents, type BuddyPrivateInbox } from "@timesheet/shared";
import { endPrivateDevices } from "../../src/services/buddy/private/devices.js";
import { setPushListener, type PushNews } from "../../src/services/push/hook.js";
import { call, contact, denyRole, ids, lastEvent, setAccount, setStatus, settings, tenant, type Who } from "../helpers/buddy-world.js";
import { FakeDevice } from "../helpers/private-library.js";
import { ask, begin, closePrivateWorld, copyFor, eventsOf, freshPrivate, inbox, join, message, NOTHING, openBoth, openChat, openPrivateWorld, post, received, said, sendTo, setUp, signIn, state, type Browser, type Here, type Person } from "../helpers/private-world.js";

const DAY = 86_400_000;
const CLOSED = "This person has to open Private chat before another message from you can reach them. Yours was not sent.";
const pushed: PushNews[] = [];
beforeAll(async () => {
  await openPrivateWorld();
  setPushListener((news) => void pushed.push(news));
}, 120_000);
beforeEach(async () => {
  await freshPrivate();
  pushed.length = 0;
});
afterAll(async () => {
  setPushListener(null);
  await closePrivateWorld();
});

/** ana with two devices and ben with one, and their chat, which both opened. */
async function two() {
  const ana = await setUp(await signIn("ana"));
  const phone = await join(ana, await signIn("ana"));
  const ben = await setUp(await signIn("ben"));
  return { ana, phone, ben, chatId: await openBoth(ana, ben) };
}
const closedFor = (here: Here, days: number) => tenant.buddyPrivateDevice.update({ where: { id: here.device.id }, data: { lastSeenAt: new Date(Date.now() - days * DAY) }, select: { id: true } });
/** Copies that wait, without going through the server a thousand times. */
const fill = (here: Here, count: number, chatId = 0) => tenant.buddyPrivateItem.createMany({ data: Array.from({ length: count }, () => ({ deviceId: here.device.id, chatId, seq: 1, copyEnc: new Uint8Array(3) })) });
const stored = async () => [await tenant.buddyPrivateMessage.count(), await tenant.buddyPrivateItem.count()];
const devicesOf = (...all: Here[]) => all.map(({ who, device }) => ({ userId: ids[who], deviceId: device.id }));
const byDevice = (rows: { userId: string; deviceId: string }[]) => [...rows].sort((a, b) => (a.deviceId < b.deviceId ? -1 : 1));
/** What an answer about a person says, without whom it is about: to compare two people. Left out, not only undefined. */
const nameless = (answer: BuddyPrivateEvents): Omit<BuddyPrivateEvents, "userId"> => Object.fromEntries(Object.entries(answer).filter(([name]) => name !== "userId")) as Omit<BuddyPrivateEvents, "userId">;
const chats = async (at: Browser): Promise<BuddyPrivateChatView[]> => (await ask(at, "get", "/chats").expect(200)).body.chats;

describe("the chat with one person", () => {
  it("is made once, from either side, and shows a name and a time", async () => {
    const [ana, ben] = [await setUp(await signIn("ana")), await setUp(await signIn("ben"))];
    await join(ana, await signIn("ana"));
    const chatId = await openChat(ana, "ben");
    expect(await openChat(ana, "ben")).toBe(chatId);
    const [mine] = await chats(ana);
    expect(mine).toEqual({ id: chatId, person: { id: ids.ben, name: "Ben Example", avatarUrl: null, designation: null, active: true }, lastMessageAt: null, createdAt: expect.any(String), ready: true, sendBlock: null });
    // Ben hears of it with the first message.
    expect(await chats(ben)).toEqual([]);
    const { sentAt } = await sendTo(ana, chatId, [...(await othersOf(ana)), ben]);
    // Since then it is there for ben: not since ana opened it, which nobody tells.
    expect(await chats(ben)).toMatchObject([{ id: chatId, person: { id: ids.ana }, lastMessageAt: sentAt, createdAt: sentAt }]);
    expect(await openChat(ben, "ana")).toBe(chatId);
    expect((await chats(ana))[0].createdAt).toBe(mine.createdAt);
    expect(await tenant.buddyPrivateChat.count()).toBe(1);
    // Never how many, or from whom.
    expect(Object.keys((await chats(ben))[0]).sort()).toEqual(["createdAt", "id", "lastMessageAt", "person", "ready", "sendBlock"]);
  });
  const othersOf = async (at: Here): Promise<Here[]> => {
    const rows = await tenant.buddyPrivateDevice.findMany({ where: { userId: ids[at.who], state: "ACTIVE", id: { not: at.device.id } }, select: { id: true, deviceKeys: true } });
    return rows.map((row) => ({ ...at, device: { ...at.device, id: row.id, keys: JSON.parse(row.deviceKeys!) } as unknown as FakeDevice }));
  };
  it("while nobody has written, it is there only for whoever opened it; when the other one opens it too, it is as new", async () => {
    const [ana, ben] = [await setUp(await signIn("ana")), await setUp(await signIn("ben"))];
    const chatId = await openChat(ben, "ana");
    const first = new Date(Date.now() - DAY);
    await tenant.buddyPrivateChat.updateMany({ data: { createdAt: first } });
    const after = await lastEvent();
    await join(ben, await signIn("ben"));
    expect(await tenant.buddyEvent.count({ where: { id: { gt: after }, userId: ids.ana } })).toBe(0);
    expect(await chats(ana)).toEqual([]);
    for (const answer of [await ask(ana, "get", `/events/${ids.ben}`), await post(ana, chatId, message(ana, [ben]))]) expect([answer.status, answer.body]).toEqual([404, NOTHING]);
    // For ben it is a chat like any other.
    expect((await eventsOf(ben, "ana")).devices).toHaveLength(1);

    const from = Date.now();
    const { body } = await ask(ana, "post", "/chats", { userId: ids.ben }).expect(200);
    expect(body.id).toBe(chatId);
    expect(Date.parse(body.createdAt)).toBeGreaterThanOrEqual(from);
    expect(await chats(ana)).toEqual([body]);
    expect(await openChat(ana, "ben")).toBe(chatId);
    expect((await chats(ana))[0].createdAt).toBe(body.createdAt);
    expect((await chats(ben)).map((chat) => chat.createdAt)).toEqual([first.toISOString()]);
    expect((await eventsOf(ana, "ben")).devices).toHaveLength(2);
    await join(ben, await signIn("ben"));
    expect(await tenant.buddyEvent.count({ where: { id: { gt: after }, userId: ids.ana } })).toBe(1);
  });
  it("one that only the other person opened is asked about like a new one: nobody who blocked you, who has no device or who may not", async () => {
    const [ana, ben, cara, dev] = [await setUp(await signIn("ana")), await setUp(await signIn("ben")), await setUp(await signIn("cara")), await setUp(await signIn("dev"))];
    for (const at of [ben, cara, dev]) await openChat(at, "ana");
    await contact("ben", "ana", "BLOCK").expect(200);
    await ask(cara, "delete", `/devices/${cara.device.id}`).expect(204);
    await setStatus("dev", "INACTIVE");
    for (const who of ["ben", "cara", "dev"] as const) {
      for (const answer of [await ask(ana, "post", "/chats", { userId: ids[who] }), await ask(ana, "get", `/events/${ids[who]}`)]) expect([answer.status, answer.body], who).toEqual([404, NOTHING]);
    }
    expect(await chats(ana)).toEqual([]);
    await contact("ben", "ana", "UNBLOCK").expect(200);
    await openChat(ana, "ben");
  });
  it("the newest first; one that only got something without text stays where it was", async () => {
    const { ana, phone, ben, chatId } = await two();
    const cara = await setUp(await signIn("cara"));
    const second = await openChat(ana, "cara");
    await sendTo(ana, second, [phone, cara]);
    await sendTo(ana, chatId, [phone, ben]);
    expect((await chats(ana)).map((chat) => chat.id)).toEqual([chatId, second]);
    await sendTo(ana, second, [phone, cara], { silent: true });
    expect((await chats(ana)).map((chat) => chat.id)).toEqual([chatId, second]);
    await sendTo(ana, second, [phone, cara]);
    expect((await chats(ana)).map((chat) => chat.id)).toEqual([second, chatId]);
  });
  it("nobody unknown, not oneself, nobody who may not, nobody who is blocked, and nobody who has not set it up: always the same 404", async () => {
    const ana = await setUp(await signIn("ana"));
    for (const who of ["ben", "cara", "dev", "zed"] as Who[]) await setUp(await signIn(who));
    await contact("ana", "ben", "BLOCK").expect(200);
    await contact("cara", "ana", "BLOCK").expect(200);
    await setStatus("dev", "INACTIVE");
    await setAccount("zed", "EXTERNAL");
    for (const userId of [ids.ana, ids.ben, ids.cara, ids.dev, ids.zed, randomUUID(), ids.sup.toUpperCase()]) {
      const { status, body } = await ask(ana, "post", "/chats", { userId });
      expect([status, body], userId).toEqual([404, NOTHING]);
    }
    expect(await tenant.buddyPrivateChat.count()).toBe(0);
    expect((await ask(ana, "post", "/chats", { userId: ids.sup, name: "x" })).status).toBe(422);
  });
  it("needs an approved device in this browser", async () => {
    const ana = await setUp(await signIn("ana"));
    const waiting = await begin(await signIn("ana"));
    await setUp(await signIn("ben"));
    const open = (at: Browser) => said(ask(at, "post", "/chats", { userId: ids.ben }));
    expect(await open(waiting)).toBe("409 BUDDY_PRIVATE_WAITING");
    expect(await open(await signIn("ana"))).toBe("409 BUDDY_PRIVATE_NO_DEVICE");
    expect(await open(await signIn("ana", { browser: ana.browser, rememberMe: false }))).toBe("403 BUDDY_PRIVATE_NOT_HERE");
    expect(await open(ana)).toBe("200");
  });
  it("says why nothing can be sent, but never that the other person blocked you", async () => {
    const { ana, ben, chatId } = await two();
    await contact("ana", "ben", "BLOCK").expect(200);
    expect((await chats(ana))[0].sendBlock).toBe("YOU_BLOCKED");
    expect((await chats(ben))[0]).toMatchObject({ sendBlock: null, ready: false });
    // It can still be opened from either side.
    expect([await openChat(ana, "ben"), await openChat(ben, "ana")]).toEqual([chatId, chatId]);
    await setStatus("ana", "INACTIVE");
    expect((await chats(ben))[0].sendBlock).toBe("PERSON_UNAVAILABLE");
  });
  it("somebody who was erased is a former user", async () => {
    const { ana } = await two();
    const [firstId, secondId] = [ids.ana, ids.ben].sort();
    await tenant.buddyPrivateChat.updateMany({ data: { pairKey: null, ...(firstId === ids.ben ? { firstId: null } : {}), ...(secondId === ids.ben ? { secondId: null } : {}) } });
    expect(await chats(ana)).toMatchObject([{ person: { id: "", name: "Former user", active: false }, ready: false, sendBlock: "PERSON_UNAVAILABLE" }]);
  });
});

describe("sending", () => {
  it("stores one entry and one copy for each device, as they were sent; the inbox gives each device its own", async () => {
    const { ana, phone, ben, chatId } = await two();
    const after = await lastEvent();
    const body = message(ana, [phone, ben]);
    const answer = await post(ana, chatId, body).expect(201);
    expect(answer.body).toEqual({ id: body.id, chatId, seq: 1, sentAt: expect.any(String) });
    expect(answer.headers["cache-control"]).toBe("no-store");
    const [row] = await tenant.buddyPrivateMessage.findMany();
    expect({ ...row, commitment: Buffer.from(row.commitment!).toString("base64") }).toEqual({ chatId, seq: 1, id: body.id, senderId: ids.ana, senderDeviceId: ana.device.id, commitment: `${body.commitment}=`, sentAt: new Date(answer.body.sentAt), removedAt: null });
    for (const [at, n] of [[phone, 0], [ben, 1]] as const) {
      const { items, more, keys, removed } = await inbox(at);
      expect([more, keys, removed]).toEqual([false, { oneTime: 3, fallbackUnused: true }, []]);
      expect(items).toEqual([{ id: expect.stringMatching(/^\d+$/), chatId, seq: 1, messageId: body.id, senderId: ids.ana, senderDeviceId: ana.device.id, commitment: body.commitment, silent: false, sentAt: answer.body.sentAt, copy: body.copies[n].copy }]);
      // Letter by letter.
      expect(JSON.stringify(items[0].copy)).toBe(JSON.stringify(body.copies[n].copy));
    }
    expect((await inbox(ana)).items).toEqual([]);
    const told = await tenant.buddyEvent.findMany({ where: { id: { gt: after } }, select: { kind: true, userId: true, chatId: true, seq: true } });
    expect(told.map((event) => event.userId).sort()).toEqual([ids.ana, ids.ben].sort());
    for (const event of told) expect(event).toMatchObject({ kind: "private", chatId: 0, seq: null });
    expect(pushed).toEqual([{ kind: "private", userId: ids.ben, senderId: ids.ana }]);
    expect((await sendTo(ben, chatId, [ana, phone])).seq).toBe(2);
  });
  it("a missing, a foreign, a removed, a waiting device, one's own, or one too many: 409 with what is right, and nothing is stored", async () => {
    const { ana, phone, ben, chatId } = await two();
    const cara = await setUp(await signIn("cara"));
    const waiting = await begin(await signIn("ben"));
    const gone = await join(ana, await signIn("ana"));
    await ask(ana, "delete", `/devices/${gone.device.id}`).expect(204);
    for (const to of [[ben], [phone], [phone, ben, cara], [phone, ben, waiting], [phone, ben, gone], [phone, ben, ana], [phone, cara]]) {
      const { status, body } = await post(ana, chatId, message(ana, to));
      expect([status, body.code, body.message]).toEqual([409, "BUDDY_PRIVATE_DEVICES", "The devices in this chat have changed. Try again."]);
      expect(Object.keys(body.details).sort()).toEqual(["devices", "full"]);
      expect(byDevice(body.details.devices)).toEqual(byDevice(devicesOf(phone, ben)));
      expect(body.details.full).toEqual([]);
    }
    // Left out though it can take a copy.
    expect(await said(post(ana, chatId, message(ana, [ben], { leftOut: [phone.device.id] })))).toBe("409 BUDDY_PRIVATE_DEVICES");
    expect(await stored()).toEqual([0, 0]);
    expect(pushed).toEqual([]);
    await sendTo(ana, chatId, [phone, ben]);
  });
  it("to somebody who has no device any more: said, and nothing is stored", async () => {
    const { ana, phone, ben, chatId } = await two();
    await ask(ben, "delete", `/devices/${ben.device.id}`).expect(204);
    const { status, body } = await post(ana, chatId, message(ana, [phone]));
    expect([status, body.code, body.message]).toEqual([409, "BUDDY_PRIVATE_DEVICES", "This person has not set up Private chat, so your message was not sent."]);
    expect(body.details).toEqual({ devices: devicesOf(phone), full: [] });
    expect(await stored()).toEqual([0, 0]);
  });
  it.each([
    ["has a thousand copies", (here: Here) => fill(here, BUDDY_PRIVATE_LIMITS.waitingCopiesMax)],
    ["was not opened for a month", (here: Here) => closedFor(here, BUDDY_PRIVATE_LIMITS.waitingCopiesDays + 1)]
  ])("a device that %s is named and left out; the others get their copy", async (_what, close) => {
    const { ana, phone, ben, chatId } = await two();
    const tablet = await join(ben, await signIn("ben"));
    await close(tablet);
    const before = await tenant.buddyPrivateItem.count();
    const { status, body } = await post(ana, chatId, message(ana, [phone, ben, tablet]));
    expect([status, body.code, body.details.full]).toEqual([409, "BUDDY_PRIVATE_DEVICES", [tablet.device.id]]);
    expect(byDevice(body.details.devices)).toEqual(byDevice(devicesOf(phone, ben, tablet)));
    // It must be named, not only missing.
    expect(await said(post(ana, chatId, message(ana, [phone, ben])))).toBe("409 BUDDY_PRIVATE_DEVICES");
    await sendTo(ana, chatId, [phone, ben], { leftOut: [tablet.device.id] });
    expect(await tenant.buddyPrivateItem.count()).toBe(before + 2);
    // Nobody but devices like that is left on the other side: told, and nothing stored.
    await close(ben);
    const at = await stored();
    const refused = await post(ana, chatId, message(ana, [phone], { leftOut: [ben.device.id, tablet.device.id] }));
    expect([refused.status, refused.body.code, refused.body.message]).toEqual([409, "BUDDY_PRIVATE_DEVICES", CLOSED]);
    expect([...refused.body.details.full].sort()).toEqual([ben.device.id, tablet.device.id].sort());
    expect(await stored()).toEqual(at);
  });
  it("one copy less than the limit still fits, and then the device is full", async () => {
    const { ana, phone, ben, chatId } = await two();
    await fill(ben, BUDDY_PRIVATE_LIMITS.waitingCopiesMax - 1);
    await sendTo(ana, chatId, [phone, ben]);
    expect((await post(ana, chatId, message(ana, [phone, ben]))).body.details.full).toEqual([ben.device.id]);
  });
  it("one chat gets only its share of a device: then it is full for this chat, and for nobody else", async () => {
    const { ana, phone, ben, chatId } = await two();
    const cara = await setUp(await signIn("cara"));
    const other = await openChat(cara, "ben");
    await fill(ben, BUDDY_PRIVATE_LIMITS.waitingCopiesPerChat - 1, chatId);
    await sendTo(ana, chatId, [phone, ben], { silent: true });
    const refused = await post(ana, chatId, message(ana, [phone, ben], { silent: true }));
    expect([refused.status, refused.body.code, refused.body.message, refused.body.details.full]).toEqual([409, "BUDDY_PRIVATE_DEVICES", CLOSED, [ben.device.id]]);
    await sendTo(cara, other, [ben]);
    // The same words where others filled it, and nothing about them.
    await fill(ben, BUDDY_PRIVATE_LIMITS.waitingCopiesMax);
    const full = await post(cara, other, message(cara, [ben]));
    expect([full.status, full.body]).toEqual([409, { ...refused.body, details: { devices: devicesOf(ben), full: [ben.device.id] } }]);
    // What ben fetched makes room again.
    await tenant.buddyPrivateItem.deleteMany({ where: { deviceId: ben.device.id, chatId: 0 } });
    const { id } = await tenant.buddyPrivateItem.findFirstOrThrow({ where: { deviceId: ben.device.id, chatId }, select: { id: true } });
    await received(ben, [String(id)]);
    await sendTo(ana, chatId, [phone, ben]);
  });
  it("opening the inbox counts as opening the device", async () => {
    const { ana, phone, ben, chatId } = await two();
    await closedFor(ben, 31);
    expect(await said(post(ana, chatId, message(ana, [phone, ben])))).toBe("409 BUDDY_PRIVATE_DEVICES");
    await inbox(ben);
    await sendTo(ana, chatId, [phone, ben]);
  });
  it("a chat of others, and one that never was: the same 404, whatever is sent", async () => {
    const { ben, chatId } = await two();
    const cara = await setUp(await signIn("cara"));
    for (const id of [chatId, chatId + 999, 0, "x", "1e3", "99999999999", `${chatId}%20`]) {
      const { status, body } = await ask(cara, "post", `/chats/${id}/messages`, message(cara, [ben]));
      expect([status, body], String(id)).toEqual([404, NOTHING]);
    }
  });
  it("only copies made by this device for those devices", async () => {
    const { ana, phone, ben, chatId } = await two();
    const send = (copies: object[]) => said(post(ana, chatId, message(ana, [], { copies: copies as never })));
    const right = copyFor(ana.device, phone.device);
    expect(await send([{ deviceId: phone.device.id, copy: right }, { deviceId: ben.device.id, copy: copyFor(phone.device, ben.device) }])).toBe("409 BUDDY_PRIVATE_KEYS");
    expect(await send([{ deviceId: phone.device.id, copy: right }, { deviceId: ben.device.id, copy: right }])).toBe("409 BUDDY_PRIVATE_KEYS");
    expect(await stored()).toEqual([0, 0]);
  });
  it("nothing in a request but what the contract names, no copy that is too long, and no body that is", async () => {
    const { ana, phone, ben, chatId } = await two();
    const good = message(ana, [phone, ben]);
    const withCopy = (over: object) => ({ ...good, copies: [good.copies[0], { deviceId: ben.device.id, copy: { ...good.copies[1].copy, ...over } }] });
    const key = Object.keys(good.copies[1].copy.ciphertext)[0];
    const bodies: object[] = [
      { ...good, text: "hello" },
      { ...good, copies: [] },
      { ...good, copies: [good.copies[0], good.copies[0]] },
      { ...good, commitment: good.commitment.slice(1) },
      { ...good, silent: undefined },
      withCopy({ algorithm: "none" }),
      withCopy({ "org.matrix.msgid": "x" }),
      withCopy({ ciphertext: { ...good.copies[1].copy.ciphertext, ...good.copies[0].copy.ciphertext } }),
      withCopy({ ciphertext: { [key]: { type: 2, body: "AAAA" } } }),
      withCopy({ ciphertext: { [key]: { type: 1, body: "A".repeat(BUDDY_PRIVATE_ENVELOPE.copyBodyMax + 1) } } })
    ];
    for (const body of bodies) expect((await post(ana, chatId, body)).status, JSON.stringify(body).slice(0, 80)).toBe(422);
    const { status, body } = await post(ana, chatId, { ...good, text: "A".repeat(BUDDY_PRIVATE_LIMITS.bodyMaxBytes) });
    expect([status, body]).toEqual([413, { message: "Request body is too large." }]);
    expect(await stored()).toEqual([0, 0]);
  });
  it("the longest copies there can be fit, and come back whole, a few to a page", async () => {
    const { ana, phone, ben, chatId } = await two();
    const [second, third] = [await join(ana, await signIn("ana")), await join(ben, await signIn("ben"))];
    const last = await join(ben, await signIn("ben"));
    const long = (to: Here) => ({ deviceId: to.device.id, copy: copyFor(ana.device, to.device, 75_000) });
    const all = [phone, second, ben, third, last];
    const bodies = Array.from({ length: 22 }, () => message(ana, [], { copies: all.map(long) }));
    expect(bodies[0].copies[0].copy.ciphertext[Object.keys(bodies[0].copies[0].copy.ciphertext)[0]].body).toHaveLength(BUDDY_PRIVATE_ENVELOPE.copyBodyMax);
    for (const body of bodies) await post(ana, chatId, body).expect(201);
    const first = await inbox(last);
    expect([first.more, first.items.length]).toEqual([true, 20]);
    const rest = await inbox(last, first.items[19].id);
    expect([rest.more, rest.items.length]).toEqual([false, 2]);
    expect([...first.items, ...rest.items].map((item) => item.copy)).toEqual(bodies.map((body) => body.copies[4].copy));
  });
  it("counts together with all other messages of the person", async () => {
    const { ana, phone, ben, chatId } = await two();
    await settings({ privateChats: true, messagesPerMinute: 5 });
    const direct = (await call("ana", "post", "/chats/direct", { userId: ids.ben }).expect(200)).body.id;
    for (let n = 0; n < 2; n += 1) await call("ana", "post", `/chats/${direct}/messages`, { clientId: randomUUID(), html: "<p>hi</p>" }).expect(201);
    const last = message(ana, [phone, ben]);
    for (const body of [message(ana, [phone, ben]), message(ana, [phone, ben]), last]) await post(ana, chatId, body).expect(201);
    const { status, body } = await post(ana, chatId, message(ana, [phone, ben]));
    expect([status, body.code, body.details.retryAfterSeconds > 0]).toEqual([429, "BUDDY_TOO_MANY", true]);
    // One that was sent already is not counted.
    await post(ana, chatId, last).expect(201);
  });
});

describe("the same message again", () => {
  it("gets the first answer, with other copies too, and when the devices, the block or the person have changed since", async () => {
    const { ana, phone, ben, chatId } = await two();
    const body = message(ana, [phone, ben]);
    const { body: first } = await post(ana, chatId, body).expect(201);
    const again = async (over: object = {}) => expect((await post(ana, chatId, { ...body, ...over }).expect(201)).body).toEqual(first);
    await again();
    await again({ copies: message(ana, [phone, ben]).copies });
    await join(ben, await signIn("ben"));
    await again();
    await ask(ana, "delete", `/devices/${phone.device.id}`).expect(204);
    await contact("ben", "ana", "BLOCK").expect(200);
    await again();
    await setStatus("ben", "INACTIVE");
    await again();
    expect(await stored()).toEqual([1, 1]);
    expect(pushed).toHaveLength(1);
  });
  it("the same id for anything else is refused, and says nothing", async () => {
    const { ana, phone, ben, chatId } = await two();
    const cara = await setUp(await signIn("cara"));
    const [other, theirs] = [await openChat(ana, "cara"), await openChat(cara, "ben")];
    const body = message(ana, [phone, ben]);
    await post(ana, chatId, body).expect(201);
    const { id, commitment } = body;
    const tries: [Browser, number, object][] = [
      [ana, chatId, message(ana, [phone, ben], { id })],
      [ana, chatId, { ...body, id: id.toUpperCase() }],
      [ana, other, message(ana, [phone, cara], { id, commitment })],
      [phone, chatId, message(phone, [ana, ben], { id, commitment })],
      [ben, chatId, message(ben, [ana, phone], { id, commitment })],
      [cara, theirs, message(cara, [ben], { id, commitment })]
    ];
    for (const [at, chat, again] of tries) {
      const { status, body: answer } = await post(at, chat, again);
      expect([status, answer]).toEqual([404, NOTHING]);
    }
    expect(await stored()).toEqual([1, 2]);
  });
});

describe("who may send", () => {
  const block = async (at: Here, chatId: number, to: Here[]) => {
    const { status, body } = await post(at, chatId, message(at, to));
    return status === 201 ? "201" : `${status} ${body.code} ${body.details?.block ?? body.details?.reason ?? "-"}`;
  };
  it("a block stops both ways, and is told only to whoever set it: the other one hears what somebody without a device answers", async () => {
    const { ana, phone, ben, chatId } = await two();
    await contact("ana", "ben", "BLOCK").expect(200);
    expect(await block(ana, chatId, [phone, ben])).toBe("403 BUDDY_PRIVATE_BLOCKED YOU_BLOCKED");
    expect(await block(ben, chatId, [ana, phone])).toBe("409 BUDDY_PRIVATE_DEVICES -");
    await contact("ana", "ben", "UNBLOCK").expect(200);
    expect(await block(ben, chatId, [ana, phone])).toBe("201");
  });
  it("nobody whose account can't be reached: the list says so before one tries, whether they blocked one or not", async () => {
    const { ana, phone, ben, chatId } = await two();
    await sendTo(ana, chatId, [phone, ben]);
    await setAccount("ana", "EXTERNAL");
    const seen = async () => [(await chats(ben))[0].sendBlock, await block(ben, chatId, [ana, phone])];
    const open = await seen();
    expect(open).toEqual(["PERSON_UNAVAILABLE", "403 BUDDY_PRIVATE_BLOCKED PERSON_UNAVAILABLE"]);
    await tenant.buddyContact.create({ data: { userId: ids.ana, otherId: ids.ben, state: "BLOCKED" } });
    expect(await seen()).toEqual(open);
  });
  it("only buddies where the workspace says so", async () => {
    const { ana, phone, ben, chatId } = await two();
    await settings({ privateChats: true, whoCanMessage: "BUDDIES" });
    expect(await block(ana, chatId, [phone, ben])).toBe("403 BUDDY_PRIVATE_BLOCKED REQUEST_NEEDED");
    for (const [userId, otherId] of [[ids.ana, ids.ben], [ids.ben, ids.ana]]) await tenant.buddyContact.create({ data: { userId, otherId, state: "BUDDY" } });
    expect(await block(ana, chatId, [phone, ben])).toBe("201");
  });
  it("nobody from another browser, without Remember me, or from a device that waits or was removed", async () => {
    const { ana, phone, ben, chatId } = await two();
    const as = (at: Browser): Here => ({ ...ana, ...at });
    expect(await block(as(await signIn("ana")), chatId, [phone, ben])).toBe("409 BUDDY_PRIVATE_NO_DEVICE -");
    expect(await block(as(await signIn("ana", { browser: ana.browser, rememberMe: false })), chatId, [phone, ben])).toBe("403 BUDDY_PRIVATE_NOT_HERE -");
    const waiting = await begin(await signIn("ana"));
    expect(await block(waiting, chatId, [ana, phone, ben])).toBe("409 BUDDY_PRIVATE_WAITING -");
    await ask(ana, "delete", `/devices/${phone.device.id}`).expect(204);
    expect(await block(phone, chatId, [ana, ben])).toBe("409 BUDDY_PRIVATE_NO_DEVICE -");
    expect(await stored()).toEqual([0, 0]);
  });
  it("nobody while it is stopped; the list and what waits can still be read and confirmed", async () => {
    const { ana, phone, ben, chatId } = await two();
    await sendTo(ana, chatId, [phone, ben]);
    await settings({ privateChats: false });
    expect(await block(ana, chatId, [phone, ben])).toBe("409 BUDDY_PRIVATE_STOPPED SETTING");
    expect(await said(ask(ana, "post", "/chats", { userId: ids.ben }))).toBe("409 BUDDY_PRIVATE_STOPPED");
    expect(await chats(ben)).toHaveLength(1);
    const { items } = await inbox(ben);
    await received(ben, [items[0].id]);
    expect((await inbox(ben)).items).toEqual([]);
  });
  it("nobody whose role may not use it", async () => {
    const [dev, ben] = [await setUp(await signIn("dev")), await setUp(await signIn("ben"))];
    const chatId = await openChat(ben, "dev");
    await denyRole("MANAGER");
    try {
      expect(await block(ben, chatId, [dev])).toBe("403 BUDDY_PRIVATE_BLOCKED PERSON_UNAVAILABLE");
      expect(await said(post(dev, chatId, message(dev, [ben])))).toBe("404 BUDDY_PRIVATE_NOT_FOUND");
    } finally {
      await denyRole(null);
    }
  });
});

describe("somebody who blocked you looks like a colleague without Private chat", () => {
  it.each(["EVERYONE", "BUDDIES"] as const)("a new chat, when %s may write: the same answer, and nothing is stored or told", async (whoCanMessage) => {
    const ana = await setUp(await signIn("ana"));
    await setUp(await signIn("ben"));
    await signIn("cara");
    await settings({ privateChats: true, whoCanMessage });
    if (whoCanMessage === "BUDDIES") for (const other of [ids.ben, ids.cara]) await tenant.buddyContact.createMany({ data: [{ userId: ids.ana, otherId: other, state: "BUDDY" }, { userId: other, otherId: ids.ana, state: "BUDDY" }] });
    await contact("ben", "ana", "BLOCK").expect(200);
    const after = await lastEvent();
    const [blocker, never] = [await ask(ana, "post", "/chats", { userId: ids.ben }), await ask(ana, "post", "/chats", { userId: ids.cara })];
    expect([blocker.status, blocker.body]).toEqual([404, NOTHING]);
    expect([never.status, never.body]).toEqual([404, NOTHING]);
    expect([await chats(ana), await tenant.buddyPrivateChat.count(), await tenant.buddyEvent.count({ where: { id: { gt: after } } })]).toEqual([[], 0, 0]);
    await contact("ben", "ana", "UNBLOCK").expect(200);
    if (whoCanMessage === "EVERYONE") await openChat(ana, "ben");
  });
  it("a chat there is: the list, the changes and the answer to a message are those of somebody whose last device is gone, and nothing new shows", async () => {
    const { ana, phone, ben, chatId } = await two();
    const cara = await setUp(await signIn("cara"));
    const second = await openChat(ana, "cara");
    await sendTo(ana, chatId, [phone, ben]);
    await sendTo(ana, second, [phone, cara]);
    expect((await eventsOf(ana, "ben")).events.map((event) => event.what)).toEqual(["SET_UP"]);

    await contact("ben", "ana", "BLOCK").expect(200);
    await ask(cara, "delete", `/devices/${cara.device.id}`).expect(204);
    const listed = async () => (await chats(ana)).map(({ id, ready, sendBlock }) => ({ id, ready, sendBlock }));
    const changes = async () => {
      const [blocker, gone] = [nameless(await eventsOf(ana, "ben")), nameless(await eventsOf(ana, "cara"))];
      expect(seenIn(blocker)).toEqual(seenIn(gone));
      expect(gone.events.map((event) => event.what)).toEqual(["REMOVED", "SET_UP"]);
      return blocker;
    };
    const known = await changes();
    const answer = async (chat: number, to: Here[]) => {
      const { status, body } = await post(ana, chat, message(ana, to));
      return { status, body };
    };
    const nothingShows = async (blocker: Here[]) => {
      expect(await listed()).toEqual([second, chatId].map((id) => ({ id, ready: false, sendBlock: null })));
      // Also the same as the last time.
      expect(await changes()).toEqual(known);
      const none = await answer(second, [phone]);
      expect([none.status, none.body.message]).toEqual([409, "This person has not set up Private chat, so your message was not sent."]);
      expect(none.body.details).toEqual({ devices: devicesOf(phone), full: [] });
      for (const to of [[phone], [phone, ...blocker]]) expect(await answer(chatId, to)).toEqual(none);
    };
    await nothingShows([ben]);

    // What changes afterwards is neither shown nor hinted at.
    const at = await stored();
    const after = await lastEvent();
    const tablet = await join(ben, await signIn("ben"));
    await nothingShows([ben, tablet]);
    const again = await setUp(ben, "/start-again");
    await nothingShows([again]);
    expect(await tenant.buddyEvent.count({ where: { id: { gt: after }, userId: ids.ana } })).toBe(0);
    // Only the copy that waited for the device ben gave up is gone.
    expect(await stored()).toEqual([at[0], at[1] - 1]);

    await contact("ben", "ana", "UNBLOCK").expect(200);
    expect((await chats(ana)).find((chat) => chat.id === chatId)).toMatchObject({ ready: true, sendBlock: null });
    expect((await eventsOf(ana, "ben")).devices).toHaveLength(1);
    await sendTo(ana, chatId, [phone, again]);
  });
});

/** All of it but the exact times and the ids, which must have the same form. */
function seenIn({ events, ...rest }: Omit<BuddyPrivateEvents, "userId">) {
  const [ids, times] = [events.map((event) => event.id), events.map((event) => event.at)];
  expect(new Set(ids).size).toBe(ids.length);
  expect(times).toEqual([...times].sort().reverse());
  for (const id of ids) expect(id).toMatch(/^[1-9]\d{14,18}$/);
  for (const at of times) expect(Math.abs(Date.parse(at) - Date.now())).toBeLessThan(60_000);
  return { ...rest, events: events.map(({ what, deviceName }) => ({ what, deviceName })) };
}
describe("what changed, of somebody who blocked you", () => {
  /** Three devices were there, one of them is gone, and one waits. */
  async function busy(who: Who) {
    const main = await setUp(await signIn(who));
    const [old, phone] = [await join(main, await signIn(who)), await join(main, await signIn(who))];
    for (const [{ device }, name] of [[main, "Edge on Windows"], [phone, "Safari on iPhone"]] as const) await tenant.buddyPrivateDevice.update({ where: { id: device.id }, data: { name }, select: { id: true } });
    await ask(main, "delete", `/devices/${old.device.id}`).expect(204);
    return { main, phone, waiting: await begin(await signIn(who)) };
  }
  const events = async (who: Who) => (await tenant.buddyEvent.findMany({ where: { userId: ids[who], kind: "private" } })).length;

  it("every device that was active then is removed at that moment, as if somebody had reset their account, and nothing of it is stored", async () => {
    const ana = await setUp(await signIn("ana"));
    const ben = await busy("ben");
    await busy("cara");
    for (const other of ["ben", "cara"] as const) await openChat(ana, other);
    const [rows, told] = [await tenant.buddyPrivateEvent.count({ where: { userId: ids.ben } }), await events("ana")];
    await contact("ben", "ana", "BLOCK").expect(200);
    expect(await events("ana")).toBe(told + 1);
    await tenant.$transaction((tx) => endPrivateDevices(tx, ids.cara, "RESET"));
    expect(await events("ana")).toBe(told + 2);

    const [blocker, gone] = [nameless(await eventsOf(ana, "ben")), nameless(await eventsOf(ana, "cara"))];
    expect(gone.events.slice(0, 2).map(({ what, deviceName }) => [what, deviceName])).toEqual([["REMOVED", "Safari on iPhone"], ["REMOVED", "Edge on Windows"]]);
    expect(gone.events).toHaveLength(6);
    expect(seenIn(blocker)).toEqual(seenIn(gone));
    const { updatedAt } = await tenant.buddyContact.findUniqueOrThrow({ where: { userId_otherId: { userId: ids.ben, otherId: ids.ana } } });
    expect(blocker.events.slice(0, 3).map((event) => event.at === updatedAt.toISOString())).toEqual([true, true, false]);
    expect(gone.events[0].at).toBe(gone.events[1].at);
    expect(await tenant.buddyPrivateEvent.count({ where: { userId: ids.ben } })).toBe(rows);
    expect((await eventsOf(ben.main)).devices).toHaveLength(2);

    // Whatever ben does with the devices afterwards.
    await ask(ben.main, "delete", `/devices/${ben.phone.device.id}`).expect(204);
    await setUp(ben.main, "/start-again");
    const later = nameless(await eventsOf(ana, "ben"));
    expect(later).toEqual(blocker);
    expect(await events("ana")).toBe(told + 2);
  });
  it("whoever had no device left at that moment, or is in no chat with them, is not heard of", async () => {
    const [ana, ben, cara] = [await setUp(await signIn("ana")), await setUp(await signIn("ben")), await setUp(await signIn("cara"))];
    await openChat(ana, "ben");
    // Only cara knows of this one.
    await openChat(cara, "ana");
    await ask(ben, "delete", `/devices/${ben.device.id}`).expect(204);
    const [seen, told] = [await eventsOf(ana, "ben"), await events("ana")];
    await contact("ben", "ana", "BLOCK").expect(200);
    await contact("cara", "ana", "BLOCK").expect(200);
    expect(await eventsOf(ana, "ben")).toEqual(seen);
    expect(await events("ana")).toBe(told);
  });
  it("no more of them than a page holds", async () => {
    const [ana] = [await setUp(await signIn("ana")), await setUp(await signIn("ben"))];
    await openChat(ana, "ben");
    const at = new Date();
    await tenant.buddyPrivateEvent.createMany({ data: Array.from({ length: BUDDY_PRIVATE_LIMITS.eventsPage }, () => ({ userId: ids.ben, what: "APPROVED", deviceName: "Chrome on Windows", at })) });
    await contact("ben", "ana", "BLOCK").expect(200);
    const { events: page } = await eventsOf(ana, "ben");
    expect([page.length, page[0].what, page[1].what]).toEqual([BUDDY_PRIVATE_LIMITS.eventsPage, "REMOVED", "APPROVED"]);
    // Also those that are the same in everything.
    expect(new Set(page.map((event) => event.id)).size).toBe(page.length);
  });
});

describe("what comes without text", () => {
  it("is fetched like the rest, but gives no push and no dot; nor does what one wrote oneself", async () => {
    const { ana, phone, ben, chatId } = await two();
    const after = await lastEvent();
    await sendTo(ana, chatId, [phone, ben], { silent: true });
    expect(pushed).toEqual([]);
    expect([(await state(ben)).waiting, (await state(phone)).waiting]).toEqual([false, false]);
    expect((await inbox(ben)).items).toMatchObject([{ silent: true }]);
    // An open device still hears that there is something.
    expect(await tenant.buddyEvent.count({ where: { id: { gt: after }, userId: ids.ben, kind: "private" } })).toBe(1);
    await sendTo(ana, chatId, [phone, ben]);
    expect([(await state(ben)).waiting, (await state(phone)).waiting]).toEqual([true, false]);
    // Only that something waits.
    expect((await state(ben)).waiting).toBe(true);
    expect(Object.keys(await state(ben))).not.toContain("count");
    const { items } = await inbox(ben);
    await received(ben, [items[1].id]);
    expect((await state(ben)).waiting).toBe(false);
  });
});

describe("the inbox", () => {
  it("page by page in the order they were sent, also past copies that are held; every round begins with the oldest", async () => {
    const { ana, phone, ben, chatId } = await two();
    const [seqs, count] = [[] as number[], BUDDY_PRIVATE_LIMITS.inboxPage + 5];
    await tenant.buddyPrivateMessage.createMany({ data: Array.from({ length: count }, (_, n) => ({ chatId, seq: n + 1, id: randomUUID(), senderId: ids.ana, senderDeviceId: ana.device.id, commitment: new Uint8Array(32), sentAt: new Date() })) });
    await tenant.buddyPrivateItem.createMany({ data: Array.from({ length: count }, (_, n) => ({ deviceId: ben.device.id, chatId, seq: n + 1, copyEnc: new Uint8Array(Buffer.from(JSON.stringify(copyFor(ana.device, ben.device)))) })) });
    await tenant.buddyPrivateChat.updateMany({ data: { lastSeq: count } });
    const first = await inbox(ben);
    expect([first.more, first.items.length]).toEqual([true, BUDDY_PRIVATE_LIMITS.inboxPage]);
    // All but the first two are confirmed. Those two are held.
    await received(ben, first.items.slice(2).map((item) => item.id));
    const second = await inbox(ben, first.items[99].id);
    expect([second.more, second.items.length]).toEqual([false, 5]);
    seqs.push(...first.items.map((item) => item.seq), ...second.items.map((item) => item.seq));
    expect(seqs).toEqual(Array.from({ length: count }, (_, n) => n + 1));
    await sendTo(ana, chatId, [phone, ben]);
    expect((await inbox(ben)).items.map((item) => item.seq)).toEqual([1, 2, 101, 102, 103, 104, 105, 106]);
  });
  it("confirming is by name: what is not named stays, what is of somebody else or gone is passed over", async () => {
    const { ana, phone, ben, chatId } = await two();
    for (let n = 0; n < 3; n += 1) await sendTo(ana, chatId, [phone, ben]);
    const [mine, theirs] = [(await inbox(ben)).items, (await inbox(phone)).items];
    await received(ben, [mine[2].id, ...theirs.map((item) => item.id), "9223372036854775807", "9999999999999999999"]);
    expect((await inbox(ben)).items.map((item) => item.seq)).toEqual([1, 2]);
    expect((await inbox(phone)).items).toEqual(theirs);
    // An answer that was lost.
    await received(ben, [mine[2].id]);
    expect((await ask(ben, "post", "/inbox/received", { ids: [] })).status).toBe(422);
    expect((await ask(ben, "post", "/inbox/received", { upTo: mine[1].id })).status).toBe(422);
    expect((await ask(ben, "get", "/inbox?after=-1")).status).toBe(422);
    expect((await inbox(ben, "9999999999999999999")).items).toEqual([]);
  });
  it("is for the approved device of this browser only", async () => {
    const { ana, phone, ben, chatId } = await two();
    await sendTo(ana, chatId, [phone, ben]);
    const waiting = await begin(await signIn("ben"));
    for (const [at, answer] of [[waiting, "409 BUDDY_PRIVATE_WAITING"], [await signIn("ben"), "409 BUDDY_PRIVATE_NO_DEVICE"], [await signIn("ben", { browser: ben.browser, rememberMe: false }), "403 BUDDY_PRIVATE_NOT_HERE"], [await signIn("cara"), "409 BUDDY_PRIVATE_NO_DEVICE"]] as const) {
      expect(await said(ask(at, "get", "/inbox"))).toBe(answer);
      expect(await said(ask(at, "post", "/inbox/received", { ids: ["1"] }))).toBe(answer);
    }
  });
  it("names what the workspace removed in the last 90 days, of one's own chats, once in a round", async () => {
    const { ana, phone, ben, chatId } = await two();
    const cara = await setUp(await signIn("cara"));
    const foreign = await openChat(ana, "cara");
    const [old, late] = [await sendTo(ana, chatId, [phone, ben]), await sendTo(ana, chatId, [phone, ben])];
    const theirs = await sendTo(ana, foreign, [phone, cara]);
    const { items } = await inbox(ben);
    const remove = (id: string, days: number) => tenant.buddyPrivateMessage.update({ where: { id }, data: { removedAt: new Date(Date.now() - days * DAY) }, select: { id: true } });
    await remove(old.id, 91);
    await remove(late.id, 89);
    await remove(theirs.id, 1);
    const page = await inbox(ben);
    // Its copy is not given out any more either.
    expect([page.items, page.removed]).toEqual([[], [{ chatId, messageId: late.id }]]);
    expect((await inbox(ben, items[0].id)).removed).toEqual([]);
    expect((await state(ben)).waiting).toBe(false);
  });
  it("names every removed one, however many there are, also many of one moment and one that shows late, and the next round begins where this one ended", async () => {
    const { ana, ben, chatId } = await two();
    const { removedPage } = BUDDY_PRIVATE_LIMITS;
    const count = 2 * removedPage + 200;
    const hourAgo = Date.now() - 3_600_000;
    // 1,200 of them, and 600 have the same time, across the end of the first page.
    const at = (n: number) => new Date(hourAgo + (n < 300 ? n : n < 900 ? 300 : n));
    const mark = (seq: number, removedAt: Date) => ({ chatId, seq, id: randomUUID(), sentAt: removedAt, removedAt });
    const marks = Array.from({ length: count }, (_, n) => mark(n + 1, at(n)));
    await tenant.buddyPrivateMessage.createMany({ data: marks });
    const read = async (query: string): Promise<BuddyPrivateInbox> => (await ask(ben, "get", `/inbox${query}`).expect(200)).body;
    const round = async (from?: string) => {
      const pages = [await read(from ? `?removedAfter=${from}` : "")];
      const names = () => pages.flatMap((page) => page.removed.map((one) => one.messageId));
      for (let next = pages[0].removedNext; next; next = pages.at(-1)!.removedNext) {
        // More of them come while it reads: one now, and one of the time it has read already is not named in this round.
        if (pages.length === 1 && !from) await tenant.buddyPrivateMessage.create({ data: during, select: { id: true } });
        pages.push(await read(`?after=9&removedAfter=${next}`));
      }
      return { sizes: pages.map((page) => page.removed.length), names: names(), from: pages.at(-1)!.removedFrom! };
    };
    const during = mark(count + 1, new Date());
    const first = await round();
    expect(first.sizes).toEqual([removedPage, removedPage, 201]);
    expect(first.names).toEqual([...marks, during].map((one) => one.id));
    // The next round names the last minutes again: this one bears a time from before the first round, and shows only now.
    const late = mark(count + 2, new Date(Date.now() - 5 * 60_000));
    await tenant.buddyPrivateMessage.create({ data: late, select: { id: true } });
    const second = await round(first.from);
    expect(second.names).toEqual([late.id, during.id]);
    // Another device of the same person has a place of its own, and a place of long ago is no error.
    expect((await inbox(ana)).removed).toHaveLength(removedPage);
    expect((await read("?removedAfter=0-0-0")).removed).toHaveLength(removedPage);
    for (const wrong of ["1", "1-2", "a-b-c", "1-2-3-4", "-1-2-3"]) expect((await ask(ben, "get", `/inbox?removedAfter=${wrong}`)).status).toBe(422);
  });
  it("sixty times a minute for each open device", async () => {
    const { phone, ana } = await two();
    const answers = await Promise.all(Array.from({ length: BUDDY_PRIVATE_LIMITS.inboxPerMinute + 1 }, () => ask(ana, "get", "/inbox")));
    expect(answers.filter((answer) => answer.status === 429)).toHaveLength(1);
    expect(await said(ask(phone, "get", "/inbox"))).toBe("200");
  });
});

describe("what is written down", () => {
  /** Everything the console got while `work` ran. */
  async function logOf(work: () => Promise<void>): Promise<string> {
    const lines: string[] = [];
    const spies = (["log", "info", "warn", "error", "debug"] as const).map((kind) => vi.spyOn(console, kind).mockImplementation((...args) => void lines.push(args.map((arg) => (arg instanceof Error ? `${arg.stack} ${JSON.stringify(arg)}` : typeof arg === "string" ? arg : JSON.stringify(arg))).join(" "))));
    try {
      await work();
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
    return lines.join("\n");
  }
  const secretsOf = (chatId: number, body: ReturnType<typeof message>, ...all: Person[]) => [
    `chats/${chatId}`,
    body.id,
    body.commitment,
    ...body.copies.flatMap(({ deviceId, copy }) => [deviceId, copy.sender_key, ...Object.entries(copy.ciphertext).flatMap(([key, { body: sealed }]) => [key, sealed])]),
    ...all.flatMap(({ who, device }) => [ids[who], device.id, `${who[0].toUpperCase()}${who.slice(1)} Example`, `chat-${who}`])
  ];

  it("no text, id or name, after a good request, a 413, a refusal, an id used twice and a fault of the database", async () => {
    const ana = await setUp(await signIn("ana"));
    const ben = await setUp(await signIn("ben"));
    const cara = await setUp(await signIn("cara"));
    const [chatId, other] = [await openChat(ana, "ben"), await openChat(cara, "ben")];
    const body = message(ana, [ben]);
    const answers: string[] = [];
    const log = await logOf(async () => {
      expect((await post(ana, chatId, { ...body, text: "A".repeat(BUDDY_PRIVATE_LIMITS.bodyMaxBytes) })).status).toBe(413);
      expect((await post(ana, chatId, { ...body, text: "hello" })).status).toBe(422);
      const both = await Promise.all([post(ana, chatId, body), post(cara, other, { ...message(cara, [ben]), id: body.id })]);
      expect(both.map((answer) => answer.status).sort()).toEqual([201, 404]);
      await tenant.$executeRawUnsafe("RENAME TABLE `BuddyPrivateItem` TO `BuddyPrivateItemAway`");
      try {
        for (const answer of [await post(ana, chatId, message(ana, [ben], { commitment: body.commitment })), await ask(ben, "get", "/inbox"), await ask(ben, "post", "/inbox/received", { ids: ["1"] })]) {
          expect(answer.status).toBe(500);
          answers.push(answer.text);
        }
      } finally {
        await tenant.$executeRawUnsafe("RENAME TABLE `BuddyPrivateItemAway` TO `BuddyPrivateItem`");
      }
    });
    expect(log).toContain("[buddy] a request failed: ");
    for (const secret of secretsOf(chatId, body, ana, ben, cara)) expect(log).not.toContain(secret);
    expect(answers).toEqual(Array(3).fill('{"message":"Something went wrong in Buddy Chat. Try again.","code":"BUDDY_FAILED"}'));
    // Nothing was half stored.
    expect(await tenant.buddyPrivateMessage.count()).toBe(1);
  });
});

it("a private chat never shows among the other chats", async () => {
  const { ana, phone, ben, chatId } = await two();
  await sendTo(ana, chatId, [phone, ben]);
  for (const who of ["ana", "ben", "sup"] as Who[]) {
    expect((await call(who, "get", "/chats").expect(200)).body.chats).toEqual([]);
    expect((await call(who, "get", `/chats/${chatId}/messages`)).status).toBe(404);
  }
  expect(await tenant.buddyChat.count()).toBe(0);
  // The form the browser sends is the one that is checked.
  expect(buddyPrivateSendSchema.safeParse(message(ana, [phone, ben])).success).toBe(true);
});
