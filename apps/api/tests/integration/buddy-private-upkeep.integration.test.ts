/** Private chat, what ends by itself at night (services/buddy/private/upkeep.ts): copies, devices, and the names of keys that were given out. */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { runPrivateNight } from "../../src/services/buddy/private/upkeep.js";
import { ids, inOrg, lastEvent, settings, tenant } from "../helpers/buddy-world.js";
import { ask, begin, claim, closePrivateWorld, freshPrivate, inbox, join, openChat, openPrivateWorld, personOf, rowOf, said, sendTo, setUp, signIn, state, written, type Here } from "../helpers/private-world.js";

const DAY = 86_400_000;
beforeAll(openPrivateWorld, 120_000);
beforeEach(freshPrivate);
afterAll(closePrivateWorld);

const night = (now?: Date) => inOrg(() => runPrivateNight(now));
const ago = (days: number) => new Date(Date.now() - days * DAY);
const seen = (here: Here, days: number) => tenant.buddyPrivateDevice.update({ where: { id: here.device.id }, data: { lastSeenAt: ago(days) }, select: { id: true } });

describe("copies", () => {
  it("go after 30 days, and the entry that they were sent stays", async () => {
    const [ana, ben] = [await setUp(await signIn("ana")), await setUp(await signIn("ben"))];
    const chatId = await openChat(ana, "ben");
    const [old] = [await sendTo(ana, chatId, [ben]), await sendTo(ana, chatId, [ben])];
    await tenant.buddyPrivateItem.updateMany({ where: { seq: old.seq }, data: { createdAt: ago(30.01) } });
    await tenant.buddyPrivateItem.updateMany({ where: { seq: 2 }, data: { createdAt: ago(29.9) } });
    expect(await night()).toEqual({ copies: 1, devices: 0, keyNames: 0, entries: 0 });
    expect((await inbox(ben)).items.map((item) => item.seq)).toEqual([2]);
    expect(await tenant.buddyPrivateMessage.count()).toBe(2);
  });
  it("many, a few at a time, by two servers at once: each is counted once, and those that are not old stay", async () => {
    const ana = await setUp(await signIn("ana"));
    const row = (createdAt: Date) => ({ deviceId: ana.device.id, chatId: 1, seq: 1, copyEnc: new Uint8Array(3), createdAt });
    await tenant.buddyPrivateItem.createMany({ data: [...Array.from({ length: 900 }, () => row(ago(31))), ...Array.from({ length: 50 }, () => row(ago(1)))] });
    const [one, two] = await Promise.all([night(), night()]);
    expect(one.copies + two.copies).toBe(900);
    expect(await tenant.buddyPrivateItem.count()).toBe(50);
  });
});

describe("devices", () => {
  it("one that waited for a day ends without a word to anybody else, and one that waits since today stays", async () => {
    const ana = await setUp(await signIn("ana"));
    await setUp(await signIn("ben"));
    const [late, fresh] = [await begin(await signIn("ana")), await begin(await signIn("ben"))];
    await openChat(ana, "ben");
    await tenant.buddyPrivateDevice.update({ where: { id: late.device.id }, data: { createdAt: ago(1.01) }, select: { id: true } });
    const after = await lastEvent();
    expect(await night()).toMatchObject({ devices: 1 });
    expect(await rowOf(late.device.id)).toMatchObject({ state: "REMOVED", removedWhy: "NOT_JOINED", shareEnc: null, deviceKeys: null });
    expect((await rowOf(fresh.device.id)).state).toBe("WAITING");
    expect((await rowOf(ana.device.id)).state).toBe("ACTIVE");
    expect((await tenant.buddyEvent.findMany({ where: { id: { gt: after } } })).map((event) => event.userId)).toEqual([ids.ana]);
    expect(await written("ana")).toEqual(["SET_UP", "ASKED"]);
  });
  it("one nobody opened for 90 days ends as if it was removed: its half, its keys and its copies go, and the contacts are told", async () => {
    const [ana, ben] = [await setUp(await signIn("ana")), await setUp(await signIn("ben"))];
    const phone = await join(ana, await signIn("ana"));
    const chatId = await openChat(ana, "ben");
    await sendTo(ana, chatId, [phone, ben]);
    await seen(phone, 90.01);
    await seen(ben, 89.9);
    const after = await lastEvent();
    expect(await night()).toMatchObject({ devices: 1 });
    expect(await rowOf(phone.device.id)).toMatchObject({ state: "REMOVED", removedWhy: "NOT_OPENED", shareEnc: null, deviceKeys: null });
    expect([await tenant.buddyPrivateKey.count({ where: { deviceId: phone.device.id } }), await tenant.buddyPrivateItem.count({ where: { deviceId: phone.device.id } })]).toEqual([0, 0]);
    expect((await rowOf(ben.device.id)).state).toBe("ACTIVE");
    expect((await tenant.buddyEvent.findMany({ where: { id: { gt: after } } })).map((event) => event.userId).sort()).toEqual([ids.ana, ids.ben].sort());
    expect((await written("ana")).at(-1)).toBe("REMOVED");
    // Not open for a month: it gets nothing until it is.
    await inbox(ben);
    await sendTo(ana, chatId, [ben]);
  });
  it("the last one takes the identity with it, and whoever waits", async () => {
    const ana = await setUp(await signIn("ana"));
    const waiting = await begin(await signIn("ana"));
    await seen(ana, 91);
    await night();
    expect(await personOf("ana")).toMatchObject({ identityKeys: null, identityVersion: 2 });
    expect(await rowOf(waiting.device.id)).toMatchObject({ state: "REMOVED", removedWhy: "NOT_JOINED" });
    expect((await state(ana)).devices).toEqual([]);
  });
  it("two servers at once, and somebody who opens theirs at that moment: each device ends once, and an open one is whole", async () => {
    const people = [await setUp(await signIn("ana")), await setUp(await signIn("ben")), await setUp(await signIn("cara")), await setUp(await signIn("dev"))];
    for (const here of people) await seen(here, 91);
    const [one, two, opened] = await Promise.all([night(), night(), said(ask(people[3], "post", "/devices/here/share", {}))]);
    const left = await tenant.buddyPrivateDevice.findMany({ where: { state: "ACTIVE" }, select: { id: true, shareEnc: true } });
    expect(one.devices + two.devices).toBe(4 - left.length);
    expect(left.length).toBe(opened === "200" ? 1 : 0);
    for (const device of left) expect(device).toEqual({ id: people[3].device.id, shareEnc: expect.any(String) });
    for (const who of ["ana", "ben", "cara"] as const) expect(await written(who)).toEqual(["SET_UP", "REMOVED"]);
  });
  it("one person whose devices can't be ended does not keep the others", async () => {
    const [ana, ben] = [await setUp(await signIn("ana")), await setUp(await signIn("ben"))].sort((a, b) => (ids[a.who] < ids[b.who] ? -1 : 1));
    for (const here of [ana, ben]) await seen(here, 91);
    // Rows nobody can read.
    await tenant.buddyPrivatePerson.update({ where: { userId: ids[ana.who] }, data: { identityKeys: "{" }, select: { userId: true } });
    const phone = await tenant.buddyPrivateDevice.create({ data: { id: randomUUID(), userId: ids[ana.who], name: "Phone", browserId: randomUUID(), state: "ACTIVE" }, select: { id: true } });
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    await night();
    expect(error.mock.calls).toEqual([["[buddy-nightly] private chat, devices failed: SyntaxError"]]);
    error.mockRestore();
    expect((await rowOf(ben.device.id)).state).toBe("REMOVED");
    expect((await rowOf(phone.id)).state).toBe("ACTIVE");
  });
});

describe("keys that were given out", () => {
  it("their names go after a day; keys that were not, and the fallback key, stay", async () => {
    const [ana, ben] = [await setUp(await signIn("ana")), await setUp(await signIn("ben"), "/devices", 3)];
    for (let n = 0; n < 2; n += 1) await claim(ana, ben.device).expect(200);
    const given = await tenant.buddyPrivateKey.findMany({ where: { deviceId: ben.device.id, value: "" }, select: { keyId: true } });
    expect(given).toHaveLength(2);
    await tenant.buddyPrivateKey.update({ where: { deviceId_fallback_keyId: { deviceId: ben.device.id, fallback: false, keyId: given[0].keyId } }, data: { givenAt: ago(1.01) }, select: { keyId: true } });
    await tenant.buddyPrivateKey.updateMany({ where: { deviceId: ben.device.id, fallback: true }, data: { givenAt: ago(40) } });
    expect(await night()).toMatchObject({ keyNames: 1 });
    const left = await tenant.buddyPrivateKey.findMany({ where: { deviceId: ben.device.id }, select: { keyId: true, value: true, fallback: true } });
    expect(left).toHaveLength(3);
    expect(left.filter((key) => key.value === "").map((key) => key.keyId)).toEqual([given[1].keyId]);
    expect((await inbox(ben)).keys).toEqual({ oneTime: 1, fallbackUnused: false });
  });
});

it("goes on where it is switched off, does nothing twice, and writes down numbers only", async () => {
  const ana = await setUp(await signIn("ana"));
  await seen(ana, 91);
  await settings({ enabled: false });
  const info = vi.spyOn(console, "info").mockImplementation(() => undefined);
  expect(await night()).toMatchObject({ devices: 1 });
  expect(await night()).toEqual({ copies: 0, devices: 0, keyNames: 0, entries: 0 });
  expect(info.mock.calls).toEqual([["[buddy-nightly] private chat: ended 1 devices, deleted 0 old copies."]]);
  info.mockRestore();
});
