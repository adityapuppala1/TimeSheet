/**
 * Private chat, messages at the same moment as something else (services/buddy/private/send.ts, inbox.ts). Over HTTP, with made-up keys and copies. Whichever came first, the rows must fit
 * together, and no answer may be a fault of the server.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { BuddyPrivateInboxItem } from "@timesheet/shared";
import { endPrivateDevices } from "../../src/services/buddy/private/devices.js";
import { contact, ids, settings, tenant } from "../helpers/buddy-world.js";
import { approve, ask, begin, closePrivateWorld, copyFor, freshPrivate, inbox, join, message, newDevice, openBoth, openChat, openPrivateWorld, post, received, said, sendTo, setUp, signIn, type Here, type Person } from "../helpers/private-world.js";

beforeAll(openPrivateWorld, 120_000);
beforeEach(freshPrivate);
afterAll(closePrivateWorld);

const ROUNDS = 6;
const rounds = async (round: (n: number) => Promise<void>) => {
  for (let n = 0; n < ROUNDS; n += 1) {
    if (n > 0) await freshPrivate();
    await round(n);
  }
};
const DEVICES = "409 BUDDY_PRIVATE_DEVICES";
/** Of every message there is a copy for each device that was active and is still there; a removed one keeps none. */
async function sound() {
  const [items, messages, removed, [chat]] = await Promise.all([
    tenant.buddyPrivateItem.findMany({ select: { deviceId: true, seq: true } }),
    tenant.buddyPrivateMessage.findMany({ orderBy: { seq: "asc" }, select: { seq: true } }),
    tenant.buddyPrivateDevice.findMany({ where: { state: "REMOVED" }, select: { id: true } }),
    tenant.buddyPrivateChat.findMany({ select: { lastSeq: true } })
  ]);
  expect(items.filter((item) => removed.some((device) => device.id === item.deviceId))).toEqual([]);
  expect(messages.map((row) => row.seq)).toEqual(Array.from({ length: chat.lastSeq }, (_, n) => n + 1));
  expect(new Set(items.map((item) => `${item.deviceId} ${item.seq}`)).size).toBe(items.length);
}

describe("sending at the same moment", () => {
  it("the same message from two requests is stored once, and both get the same answer", () =>
    rounds(async () => {
      const [ana, ben] = [await setUp(await signIn("ana")), await setUp(await signIn("ben"))];
      const chatId = await openChat(ana, "ben");
      const body = message(ana, [ben]);
      const answers = await Promise.all(Array.from({ length: 4 }, () => post(ana, chatId, body)));
      expect(answers.map((answer) => answer.status)).toEqual([201, 201, 201, 201]);
      for (const answer of answers) expect(answer.body).toEqual(answers[0].body);
      expect([await tenant.buddyPrivateMessage.count(), await tenant.buddyPrivateItem.count()]).toEqual([1, 1]);
    }));
  it("one id in two chats: one is stored, the other one learns nothing", () =>
    rounds(async () => {
      const [ana, ben, cara, dev] = [await setUp(await signIn("ana")), await setUp(await signIn("ben")), await setUp(await signIn("cara")), await setUp(await signIn("dev"))];
      const [one, other] = [await openChat(ana, "ben"), await openChat(cara, "dev")];
      const id = randomUUID();
      const results = await Promise.all([said(post(ana, one, message(ana, [ben], { id }))), said(post(cara, other, message(cara, [dev], { id })))]);
      expect(results.sort()).toEqual(["201", "404 BUDDY_PRIVATE_NOT_FOUND"]);
      expect(await tenant.buddyPrivateItem.count()).toBe(1);
    }));
  it("both people write at once: all are stored, the numbers have no gap, and each device gets them in one order", async () => {
    const [ana, ben] = [await setUp(await signIn("ana")), await setUp(await signIn("ben"))];
    const phone = await join(ana, await signIn("ana"));
    const chatId = await openBoth(ana, ben);
    const results = await Promise.all(Array.from({ length: 24 }, (_, n) => said(n % 2 ? post(ana, chatId, message(ana, [phone, ben])) : post(ben, chatId, message(ben, [ana, phone])))));
    expect(results).toEqual(Array(24).fill("201"));
    await sound();
    expect((await inbox(phone)).items.map((item) => item.seq)).toEqual(Array.from({ length: 24 }, (_, n) => n + 1));
  });
  it("both people open the chat at once: there is one, and both have it", () =>
    rounds(async () => {
      const [ana, ben] = [await setUp(await signIn("ana")), await setUp(await signIn("ben"))];
      const opened = await Promise.all([openChat(ana, "ben"), openChat(ben, "ana"), openChat(ana, "ben"), openChat(ben, "ana")]);
      expect(new Set(opened).size).toBe(1);
      for (const at of [ana, ben]) expect((await ask(at, "get", "/chats")).body.chats).toMatchObject([{ id: opened[0] }]);
    }));
});

describe("sending while the devices change", () => {
  const world = async () => {
    const [ana, ben] = [await setUp(await signIn("ana")), await setUp(await signIn("ben"))];
    return { ana, ben, tablet: await join(ben, await signIn("ben")), chatId: await openChat(ana, "ben") };
  };
  const during = async (change: (at: Awaited<ReturnType<typeof world>>) => Promise<unknown>) => {
    const at = await world();
    const sends = Array.from({ length: 4 }, () => said(post(at.ana, at.chatId, message(at.ana, [at.ben, at.tablet]))));
    const [changed, ...results] = await Promise.all([change(at), ...sends]);
    for (const result of results) expect(["201", DEVICES]).toContain(result);
    expect(await tenant.buddyPrivateMessage.count()).toBe(results.filter((result) => result === "201").length);
    await sound();
    return { ...at, changed, results: results as string[] };
  };

  it("removing one: a copy goes with it, or the message is refused", () =>
    rounds(async () => {
      const { ana, ben, tablet, chatId } = await during(({ ben: at, tablet: gone }) => ask(at, "delete", `/devices/${gone.device.id}`).expect(204));
      expect(await tenant.buddyPrivateItem.count({ where: { deviceId: tablet.device.id } })).toBe(0);
      expect(await said(post(ana, chatId, message(ana, [ben, tablet])))).toBe(DEVICES);
      expect(await said(post(ana, chatId, message(ana, [ben])))).toBe("201");
    }));
  it("approving one: it gets everything that is stored after it, and nothing from before", () =>
    rounds(async () => {
      const { ana, ben, tablet, chatId } = await world();
      const waiting = await begin(await signIn("ben"));
      const [approved, ...results] = await Promise.all([said(approve(ben, waiting)), ...Array.from({ length: 4 }, () => said(post(ana, chatId, message(ana, [ben, tablet]))))]);
      expect(approved).toBe("200");
      for (const result of results) expect(["201", DEVICES]).toContain(result);
      expect(await tenant.buddyPrivateItem.count({ where: { deviceId: waiting.device.id } })).toBe(0);
      expect(await said(post(ana, chatId, message(ana, [ben, tablet])))).toBe(DEVICES);
      await sendTo(ana, chatId, [ben, tablet, waiting]);
      await sound();
    }));
  it("starting again: nothing waits for a device that is gone", () =>
    rounds(async () => {
      const { ana, ben, tablet, chatId } = await during(({ ben: at }) => newDevice(at, "/start-again").expect(201));
      expect(await tenant.buddyPrivateItem.count()).toBe(0);
      expect(await said(post(ana, chatId, message(ana, [ben, tablet])))).toBe(DEVICES);
    }));
  it("the sending device itself is removed: afterwards nothing of it is stored any more", () =>
    rounds(async () => {
      const { ana, ben, tablet, chatId } = await world();
      const phone = await join(ana, await signIn("ana"));
      const [removed, ...results] = await Promise.all([said(ask(ana, "delete", `/devices/${phone.device.id}`)), ...Array.from({ length: 4 }, () => said(post(phone, chatId, message(phone, [ana, ben, tablet]))))]);
      expect(removed).toBe("204");
      for (const result of results) expect(["201", "409 BUDDY_PRIVATE_NO_DEVICE"]).toContain(result);
      expect(await tenant.buddyPrivateMessage.count()).toBe(results.filter((result) => result === "201").length);
      await sound();
    }));
});

/** Runs `hold` in a transaction that stays open until requests that began meanwhile came to its lock. */
async function held<T>(hold: (tx: Parameters<Parameters<typeof tenant.$transaction>[0]>[0]) => Promise<unknown>, begins: () => Promise<T>): Promise<T> {
  let begun!: Promise<T>;
  await tenant.$transaction(
    async (tx) => {
      await hold(tx);
      begun = begins();
      begun.catch(() => undefined);
      await new Promise((resolve) => setTimeout(resolve, 1_200));
    },
    { timeout: 10_000 }
  );
  return begun;
}
const lockAccount = (tx: Parameters<typeof endPrivateDevices>[0], id: string) => tx.$queryRaw`SELECT id FROM \`User\` WHERE id = ${id} FOR UPDATE`;

describe("what was asked at the door is asked again under the locks", () => {
  let ana: Person, ben: Person, chatId: number;
  beforeEach(async () => {
    [ana, ben] = [await setUp(await signIn("ana")), await setUp(await signIn("ben"))];
    chatId = await openChat(ana, "ben");
  });
  const send = () => said(post(ana, chatId, message(ana, [ben])));
  const nothing = async () => expect(await tenant.buddyPrivateMessage.count()).toBe(0);

  it("a block that is being stored", async () => {
    const answer = await held(async (tx) => {
      await lockAccount(tx, ids.ben);
      await tx.buddyContact.create({ data: { userId: ids.ben, otherId: ids.ana, state: "BLOCKED" } });
    }, send);
    expect(answer).toBe(DEVICES);
    await nothing();
  });
  it("and one over HTTP: once it is stored, nothing comes through", async () => {
    for (let n = 0; n < ROUNDS; n += 1) {
      const results = Promise.all(Array.from({ length: 4 }, send));
      await contact("ben", "ana", "BLOCK").expect(200);
      const at = await tenant.buddyPrivateMessage.count();
      for (const result of await results) expect(["201", DEVICES]).toContain(result);
      expect(await tenant.buddyPrivateMessage.count()).toBe(at);
      await contact("ben", "ana", "UNBLOCK").expect(200);
      await tenant.hrRateLimitCounter.deleteMany({});
    }
  });
  it("an account that is being closed", async () => {
    const close = (id: string) => held(async (tx) => {
      await lockAccount(tx, id);
      await tx.user.update({ where: { id }, data: { status: "INACTIVE" }, select: { id: true } });
    }, send);
    expect(await close(ids.ben)).toBe("403 BUDDY_PRIVATE_BLOCKED");
    expect(await close(ids.ana)).toBe("401 SIGNED_OUT");
    await nothing();
  });
  it("a password that somebody resets", async () => {
    const answer = await held(async (tx) => {
      await lockAccount(tx, ids.ben);
      await endPrivateDevices(tx, ids.ben, "RESET");
    }, send);
    expect(answer).toBe(DEVICES);
    await nothing();
  });
  it("the switch, and the rule about buddies", async () => {
    // The chat is held, so the request has passed the door when the setting changes.
    const change = (over: object) => held(async (tx) => {
      await tx.$queryRaw`SELECT id FROM \`BuddyPrivateChat\` WHERE id = ${chatId} FOR UPDATE`;
      setTimeout(() => void settings(over).catch(() => undefined), 600);
    }, send);
    expect(await change({ privateChats: false })).toBe("409 BUDDY_PRIVATE_STOPPED");
    await settings({ privateChats: true });
    expect(await change({ privateChats: true, whoCanMessage: "BUDDIES" })).toBe("403 BUDDY_PRIVATE_BLOCKED");
    await nothing();
  });
  it("a device that becomes full", async () => {
    const answer = await held(async (tx) => {
      await tx.$queryRaw`SELECT userId FROM \`BuddyPrivatePerson\` WHERE userId = ${ids.ben} FOR UPDATE`;
      await tx.buddyPrivateItem.createMany({ data: Array.from({ length: 1000 }, () => ({ deviceId: ben.device.id, chatId: 1, seq: 1, copyEnc: new Uint8Array(3) })) });
    }, send);
    expect(answer).toBe(DEVICES);
    await nothing();
  });
});

describe("copies that become visible out of order", () => {
  it("sending never does it: whoever stores a copy for a device waits until the one before is committed", async () => {
    const [ana, ben, cara] = [await setUp(await signIn("ana")), await setUp(await signIn("ben")), await setUp(await signIn("cara"))];
    const [one, two] = [await openChat(ana, "ben"), await openChat(cara, "ben")];
    // Another server stores a copy for ben and has not committed yet.
    const answer = await held(async (tx) => {
      await tx.$queryRaw`SELECT userId FROM \`BuddyPrivatePerson\` WHERE userId = ${ids.ben} FOR UPDATE`;
      await tx.buddyPrivateMessage.create({ data: { chatId: one, seq: 1, id: randomUUID(), senderId: ids.ana, senderDeviceId: ana.device.id, commitment: new Uint8Array(32), sentAt: new Date() }, select: { seq: true } });
      await tx.buddyPrivateItem.create({ data: { deviceId: ben.device.id, chatId: one, seq: 1, copyEnc: new Uint8Array(Buffer.from(JSON.stringify(copyFor(ana.device, ben.device)))) }, select: { id: true } });
    }, async () => {
      const sending = said(post(cara, two, message(cara, [ben])));
      await new Promise((resolve) => setTimeout(resolve, 700));
      expect((await inbox(ben)).items).toEqual([]);
      return sending;
    });
    expect(answer).toBe("201");
    expect((await inbox(ben)).items.map((item) => item.chatId)).toEqual([one, two]);
  });
  it("and where it happens all the same, the late one is in the next round, though the device read and confirmed past it", async () => {
    const [ana, ben] = [await setUp(await signIn("ana")), await setUp(await signIn("ben"))];
    const chatId = await openChat(ana, "ben");
    const data = (seq: number) => ({ deviceId: ben.device.id, chatId, seq, copyEnc: new Uint8Array(Buffer.from(JSON.stringify(copyFor(ana.device, ben.device)))) });
    await tenant.buddyPrivateMessage.createMany({ data: [1, 2].map((seq) => ({ chatId, seq, id: randomUUID(), senderId: ids.ana, senderDeviceId: ana.device.id, commitment: new Uint8Array(32), sentAt: new Date() })) });
    let late = 0n;
    let read: BuddyPrivateInboxItem[] = [];
    await tenant.$transaction(async (tx) => {
      late = (await tx.buddyPrivateItem.create({ data: data(1), select: { id: true } })).id;
      await tenant.buddyPrivateItem.create({ data: data(2), select: { id: true } });
      read = (await inbox(ben)).items;
      await received(ben, read.map((item) => item.id));
    });
    expect(read.map((item) => item.seq)).toEqual([2]);
    expect(BigInt(read[0].id)).toBeGreaterThan(late);
    expect((await inbox(ben)).items).toMatchObject([{ id: String(late), seq: 1 }]);
  });
});

it("two hundred messages between six devices, while they fetch and confirm: nothing is lost, nothing comes twice, and each device gets them in order", async () => {
  await settings({ privateChats: true, messagesPerMinute: 120 });
  const ana = await setUp(await signIn("ana"));
  const ben = await setUp(await signIn("ben"));
  const cara = await setUp(await signIn("cara"));
  const all: Here[] = [ana, await join(ana, await signIn("ana")), await join(ana, await signIn("ana")), ben, await join(ben, await signIn("ben")), cara];
  const chats = [{ id: await openBoth(ana, ben), who: ["ana", "ben"] }, { id: await openBoth(ana, cara), who: ["ana", "cara"] }, { id: await openBoth(ben, cara), who: ["ben", "cara"] }];
  const sentTo = new Map(all.map((here) => [here.device.id, [] as string[]]));
  const got = new Map(all.map((here) => [here.device.id, [] as BuddyPrivateInboxItem[]]));
  const copies = new Map<string, string>();

  let sending = true;
  let left = 200;
  const sender = async (from: Here) => {
    while (left > 0) {
      const n = (left -= 1);
      const chat = chats.filter(({ who }) => who.includes(from.who))[n % 2];
      const to = all.filter((here) => chat.who.includes(here.who) && here !== from);
      const body = message(from, to);
      // Every seventh answer is lost, and the browser sends it again.
      const answers = n % 7 === 0 ? await Promise.all([post(from, chat.id, body), post(from, chat.id, body)]) : [await post(from, chat.id, body)];
      for (const answer of answers) expect(answer.status, answer.text).toBe(201);
      for (const copy of body.copies) {
        sentTo.get(copy.deviceId)!.push(body.id);
        copies.set(`${copy.deviceId} ${body.id}`, JSON.stringify(copy.copy));
      }
    }
  };
  /** As a browser does it: rounds from the oldest one, page by page, and some confirmations lost on the way. */
  const round = async (at: Here, n: number) => {
    let after: string | undefined;
    for (let more = true; more; ) {
      const page = await inbox(at, after);
      const known = new Set(got.get(at.device.id)!.map((item) => item.id));
      got.get(at.device.id)!.push(...page.items.filter((item) => !known.has(item.id)));
      if (page.items.length > 0 && n % 3 !== 0) await received(at, page.items.map((item) => item.id));
      after = page.items.at(-1)?.id;
      more = page.more;
    }
  };
  const receiver = async (at: Here) => {
    let n = 0;
    while (sending) {
      n += 1;
      await round(at, n);
      await new Promise((resolve) => setTimeout(resolve, 1_500));
    }
    await round(at, 1);
  };
  const reading = all.map(receiver);
  await Promise.all(all.map(sender)).finally(() => (sending = false));
  await Promise.all(reading);

  expect(await tenant.buddyPrivateMessage.count()).toBe(200);
  for (const { device } of all) {
    const items = got.get(device.id)!;
    const messageIds = items.map((item) => item.messageId);
    expect(messageIds).toHaveLength(new Set(messageIds).size);
    expect([...messageIds].sort()).toEqual([...sentTo.get(device.id)!].sort());
    // In the order of their numbers, over all chats, and within each chat.
    expect(items.map((item) => BigInt(item.id))).toEqual(items.map((item) => BigInt(item.id)).sort((a, b) => (a < b ? -1 : 1)));
    for (const chat of chats) {
      const seqs = items.filter((item) => item.chatId === chat.id).map((item) => item.seq);
      expect(seqs).toEqual([...seqs].sort((a, b) => a - b));
    }
    for (const item of items) expect(JSON.stringify(item.copy)).toBe(copies.get(`${device.id} ${item.messageId}`));
  }
  expect(await tenant.buddyPrivateItem.count()).toBe(0);
}, 180_000);
