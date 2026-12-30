/**
 * Private chat, the public keys over HTTP (services/buddy/private/keys.ts): giving them, asking for them, taking one, and the identity with its signatures. The keys are made up by
 * the test and signed as the library signs them; real ones of the library: tests/unit/buddy-private-signed.test.ts.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { BUDDY_PRIVATE_LIMITS, type BuddyPrivateOneTimeKey } from "@timesheet/shared";
import { keysLeft } from "../../src/services/buddy/private/keys.js";
import { withSignature } from "../../src/services/buddy/private/signed.js";
import { contact, ids, ORG, setAccount, settings, tenant } from "../helpers/buddy-world.js";
import { accept, FakeDevice, FakeIdentity, signature, signedBy } from "../helpers/private-library.js";
import { approve, ask, begin, claim, closePrivateWorld, freshPrivate, identityOf, join, madeOf, nameOf, newDevice, NOTHING, openPrivateWorld, personOf, queried, rowOf, said, setUp, signIn, state, written, type Browser, type Here } from "../helpers/private-world.js";

beforeAll(openPrivateWorld, 120_000);
beforeEach(freshPrivate);
afterAll(closePrivateWorld);

const KEYS = "409 BUDDY_PRIVATE_KEYS";
const upload = (at: Browser, body: object) => ask(at, "post", "/keys/upload", body);
const count = async (at: Browser, body: object = {}) => (await upload(at, body).expect(200)).body.one_time_key_counts.signed_curve25519;
/** The names of the keys an answer gave of this device. */
const got = (body: { one_time_keys: Record<string, Record<string, Record<string, BuddyPrivateOneTimeKey>>> }, of: Here) => Object.entries(body.one_time_keys[of.device.user]?.[of.device.id] ?? {});
const take = async (at: Browser, of: Here) => got((await claim(at, of.device).expect(200)).body, of)[0];
const waitingFor = async (who: "ana" | "ben" = "ana") => {
  const at = await signIn(who);
  return madeOf(at, (await newDevice(at).expect(201)).body);
};

describe("giving keys", () => {
  it("the number left is always told, and the same upload again changes nothing", async () => {
    const here = await waitingFor();
    const body = { device_keys: here.device.keys, one_time_keys: here.device.oneTime(3), fallback_keys: here.device.fallback() };
    expect(await count(here, body)).toBe(3);
    const version = (await personOf("ana"))!.deviceVersion;
    expect(await count(here, body)).toBe(3);
    expect(await count(here)).toBe(3);
    expect((await personOf("ana"))!.deviceVersion).toBe(version);
    expect(await keysLeft(tenant, here.device.id)).toEqual({ oneTime: 3, fallbackUnused: true });
  });
  it("0 is a number too", async () => {
    const here = await waitingFor();
    expect(await count(here, { device_keys: here.device.keys })).toBe(0);
  });
  it("only those of this device of this person, signed by it, and never others in their place", async () => {
    const here = await waitingFor();
    const stranger = new FakeDevice(here.device.user, here.device.id);
    const no = async (body: object) => expect(await said(upload(here, body))).toBe(KEYS);
    await no({ device_keys: new FakeDevice(nameOf("ben"), here.device.id).keys });
    await no({ device_keys: new FakeDevice(here.device.user, randomUUID()).keys });
    await no({ device_keys: withSignature(here.device.keys, here.device.user, here.device.id, signature(here.device.keys, stranger.own)) });
    // One-time keys before the device's own, signed by somebody else, or changed.
    await no({ one_time_keys: here.device.oneTime(1) });
    await no({ device_keys: here.device.keys, one_time_keys: stranger.oneTime(1) });
    const [[name, key]] = Object.entries(here.device.oneTime(1));
    await no({ device_keys: here.device.keys, one_time_keys: { [name]: { ...key, key: `B${"A".repeat(42)}` } } });
    expect((await rowOf(here.device.id)).deviceKeys).toBeNull();
    await count(here, { device_keys: here.device.keys });
    await no({ device_keys: stranger.keys });
    expect(JSON.parse((await rowOf(here.device.id)).deviceKeys!)).toEqual(here.device.keys);
  });
  it("signatures that were added since stay when the device sends its keys again", async () => {
    const ana = await setUp(await signIn("ana"));
    const before = (await rowOf(ana.device.id)).deviceKeys;
    expect(Object.keys(JSON.parse(before!).signatures[ana.device.user])).toHaveLength(2);
    await count(ana, { device_keys: ana.device.keys });
    // As the library sends them once it has an identity.
    await count(ana, { device_keys: signedBy(ana.device.keys, ana.device.user, { [ana.device.id]: ana.device.own, [ana.identity.own.key]: ana.identity.own }) });
    expect((await rowOf(ana.device.id)).deviceKeys).toBe(before);
  });
  it("at most fifty wait; more are left out, and the browser hears the real number", async () => {
    const ana = await begin(await signIn("ana"), "/devices", 45);
    expect(await count(ana, { one_time_keys: ana.device.oneTime(10) })).toBe(BUDDY_PRIVATE_LIMITS.oneTimeKeysMax);
    expect(await tenant.buddyPrivateKey.count({ where: { deviceId: ana.device.id, fallback: false } })).toBe(50);
  });
  it("one fallback key: a new one takes the place of the last", async () => {
    const ana = await begin(await signIn("ana"));
    const next = ana.device.fallback();
    await count(ana, { fallback_keys: next });
    expect((await tenant.buddyPrivateKey.findMany({ where: { deviceId: ana.device.id, fallback: true }, select: { keyId: true } })).map((row) => row.keyId)).toEqual(Object.keys(next));
  });
  it("another key under a name that is there already is refused", async () => {
    const ana = await begin(await signIn("ana"));
    const [{ keyId }] = await tenant.buddyPrivateKey.findMany({ where: { deviceId: ana.device.id, fallback: false }, take: 1, select: { keyId: true } });
    const other = Object.values(ana.device.oneTime(1))[0];
    expect(await said(upload(ana, { one_time_keys: { [keyId]: other } }))).toBe(KEYS);
    const [{ keyId: fallback }] = await tenant.buddyPrivateKey.findMany({ where: { deviceId: ana.device.id, fallback: true }, select: { keyId: true } });
    expect(await said(upload(ana, { fallback_keys: { [fallback]: Object.values(ana.device.fallback())[0] } }))).toBe(KEYS);
  });
  it("the first one-time key and the first fallback key have the same name, and both are kept and given", async () => {
    const [ana, ben] = [await setUp(await signIn("ana")), await setUp(await signIn("ben"), "/devices", 0)];
    const oneTime = ben.device.oneTime(1);
    const [name] = Object.keys(oneTime);
    // The fallback key was given at set-up; now the one-time key of the same name, twice.
    for (let n = 0; n < 2; n += 1) expect(await count(ben, { one_time_keys: oneTime })).toBe(1);
    const rows = await tenant.buddyPrivateKey.findMany({ where: { deviceId: ben.device.id }, orderBy: { fallback: "asc" }, select: { keyId: true, fallback: true, value: true } });
    expect(rows.map((row) => [row.keyId, row.fallback])).toEqual([[name, false], [name, true]]);
    const fallback = { [name]: JSON.parse(rows[1].value) as BuddyPrivateOneTimeKey };
    expect(await count(ben, { one_time_keys: oneTime, fallback_keys: fallback })).toBe(1);
    // Each is given as what it is. That the first is spent says nothing about the second, which can still be sent again.
    expect(await take(ana, ben)).toEqual([name, oneTime[name]]);
    expect(await count(ben, { one_time_keys: oneTime, fallback_keys: fallback })).toBe(0);
    expect(await take(ana, ben)).toEqual([name, fallback[name]]);
  });
  it("names that differ only in capital letters are two keys", async () => {
    const ana = await begin(await signIn("ana"), "/devices", 0);
    const [a, b] = Object.values(ana.device.oneTime(2));
    expect(await count(ana, { one_time_keys: { "signed_curve25519:AAAAAAAAAAa": a, "signed_curve25519:AAAAAAAAAAA": b } })).toBe(2);
  });
  it("a browser that is no device gives none", async () => {
    await setUp(await signIn("ana"));
    expect(await said(upload(await signIn("ana"), {}))).toBe("409 BUDDY_PRIVATE_NO_DEVICE");
  });
});

describe("taking a key", () => {
  it("each is given once, then the fallback key again and again", async () => {
    const [ana, ben] = [await setUp(await signIn("ana")), await setUp(await signIn("ben"), "/devices", 2)];
    const [first, second, third, fourth] = [await take(ana, ben), await take(ana, ben), await take(ana, ben), await take(ana, ben)];
    expect(new Set([first, second, third].map(([, one]) => one.key)).size).toBe(3);
    expect(first[1].fallback).toBeUndefined();
    expect(third[1].fallback).toBe(true);
    expect(fourth).toEqual(third);
    expect(await keysLeft(tenant, ben.device.id)).toEqual({ oneTime: 0, fallbackUnused: false });
    expect(await count(ben)).toBe(0);
    // A new fallback key counts as unused again.
    await count(ben, { fallback_keys: ben.device.fallback() });
    expect((await keysLeft(tenant, ben.device.id)).fallbackUnused).toBe(true);
  });
  it("the key itself is deleted, and an upload that is repeated does not bring it back", async () => {
    const [ana, ben] = [await setUp(await signIn("ana")), await setUp(await signIn("ben"), "/devices", 0)];
    const body = { one_time_keys: ben.device.oneTime(2) };
    expect(await count(ben, body)).toBe(2);
    const [name, { key }] = await take(ana, ben);
    expect(JSON.stringify(await tenant.buddyPrivateKey.findMany({ where: { deviceId: ben.device.id } }))).not.toContain(key);
    // The answer to the upload was lost, so the library sends all of them again.
    expect(await count(ben, body)).toBe(1);
    const [next] = await take(ana, ben);
    expect(next).not.toBe(name);
    expect(await count(ben, body)).toBe(0);
    expect((await take(ana, ben))[1].fallback).toBe(true);
  });
  it("the names of keys that were given out are forgotten after a day", async () => {
    const [ana, ben] = [await setUp(await signIn("ana")), await setUp(await signIn("ben"))];
    await take(ana, ben);
    const spent = () => tenant.buddyPrivateKey.count({ where: { deviceId: ben.device.id, value: "" } });
    await count(ben, { one_time_keys: ben.device.oneTime(1) });
    expect(await spent()).toBe(1);
    await tenant.buddyPrivateKey.updateMany({ where: { deviceId: ben.device.id, value: "" }, data: { givenAt: new Date(Date.now() - 25 * 3_600_000) } });
    await count(ben, { one_time_keys: ben.device.oneTime(1) });
    expect(await spent()).toBe(0);
  });
  it("of many at once: whoever one may not write to, waits, is gone or never was is left out, and the others are given", async () => {
    const [ana, ben, cara, dev] = [await setUp(await signIn("ana")), await setUp(await signIn("ben")), await setUp(await signIn("cara")), await setUp(await signIn("dev"))];
    const waiting = await begin(await signIn("ben"));
    const gone = await join(dev, await signIn("dev"));
    await ask(dev, "delete", `/devices/${gone.device.id}`).expect(204);
    await contact("cara", "ana", "BLOCK").expect(200);
    const nobody = new FakeDevice(`@${randomUUID()}:${ORG}`, randomUUID());
    const elsewhere = new FakeDevice(`@${ids.ben}:another-workspace`, ben.device.id);
    // Ben's device under the name of dev.
    const mixed = new FakeDevice(nameOf("dev"), ben.device.id);
    const { body } = await claim(ana, ben.device, waiting.device, cara.device, dev.device, gone.device, nobody, elsewhere, mixed).expect(200);
    expect(body.failures).toEqual({});
    expect(Object.fromEntries(Object.entries(body.one_time_keys).map(([user, devices]) => [user, Object.keys(devices as object)]))).toEqual({ [nameOf("ben")]: [ben.device.id], [nameOf("dev")]: [dev.device.id] });
    expect((await claim(ana, waiting.device, mixed).expect(200)).body.one_time_keys).toEqual({});
  });
  it("of your own other device too", async () => {
    const ana = await setUp(await signIn("ana"));
    const phone = await join(ana, await signIn("ana"));
    expect(await take(ana, phone)).toBeDefined();
  });
  it("a device that waits takes none, and a browser that is no device neither", async () => {
    const [ana, ben] = [await setUp(await signIn("ana")), await setUp(await signIn("ben"))];
    expect(await said(claim(await begin(await signIn("ana")), ben.device))).toBe("409 BUDDY_PRIVATE_WAITING");
    expect(await said(claim(await signIn("ana"), ben.device))).toBe("409 BUDDY_PRIVATE_NO_DEVICE");
    expect(await keysLeft(tenant, ben.device.id)).toEqual({ oneTime: 3, fallbackUnused: true });
    void ana;
  });
  it("ten an hour of one device, then it is left out; sixty questions an hour, then a refusal", async () => {
    const [ana, ben, cara] = [await setUp(await signIn("ana")), await setUp(await signIn("ben"), "/devices", 12), await setUp(await signIn("cara"))];
    for (let n = 0; n < BUDDY_PRIVATE_LIMITS.claimsPerDevicePerHour; n += 1) expect(await take(ana, ben)).toBeDefined();
    expect((await claim(ana, ben.device).expect(200)).body).toEqual({ one_time_keys: {}, failures: {} });
    expect((await keysLeft(tenant, ben.device.id)).oneTime).toBe(2);
    // For somebody else it goes on.
    expect(await take(cara, ben)).toBeDefined();
    for (let n = BUDDY_PRIVATE_LIMITS.claimsPerDevicePerHour + 1; n < BUDDY_PRIVATE_LIMITS.claimsPerHour; n += 1) await claim(ana, ben.device).expect(200);
    expect(await said(claim(ana, ben.device))).toBe("429 BUDDY_TOO_MANY");
  });
});

describe("asking for keys", () => {
  it("of others: their active devices and two keys of the identity. Of yourself: all three, and the device that waits", async () => {
    const [ana, ben] = [await setUp(await signIn("ana")), await setUp(await signIn("ben"))];
    const waiting = await begin(await signIn("ben"));
    const asked = await queried(ana, "ana", "ben");
    expect(Object.keys(asked.device_keys[nameOf("ben")])).toEqual([ben.device.id]);
    expect(asked.master_keys[nameOf("ben")]).toEqual(ben.identity.keys.master_key);
    expect(asked.self_signing_keys[nameOf("ben")]).toEqual(ben.identity.keys.self_signing_key);
    expect(asked.user_signing_keys).toEqual({ [nameOf("ana")]: ana.identity.keys.user_signing_key });
    expect(asked.failures).toEqual({});
    const own = await queried(ben, "ben");
    expect(Object.keys(own.device_keys[nameOf("ben")]).sort()).toEqual([ben.device.id, waiting.device.id].sort());
    expect(own.device_keys[nameOf("ben")][ben.device.id].signatures[nameOf("ben")]).toHaveProperty(`ed25519:${ben.identity.own.key}`);
  });
  it("a device that waits hears of its own person only, but of all three keys", async () => {
    const [ana] = [await setUp(await signIn("ana")), await setUp(await signIn("ben"))];
    const waiting = await begin(await signIn("ana"));
    const asked = await queried(waiting, "ana", "ben");
    expect(Object.keys(asked.device_keys)).toEqual([nameOf("ana")]);
    expect([asked.master_keys, asked.self_signing_keys, asked.user_signing_keys].map((keys) => keys[nameOf("ana")])).toEqual([ana.identity.keys.master_key, ana.identity.keys.self_signing_key, ana.identity.keys.user_signing_key]);
  });
  it("whoever one can't write to is left out, exactly like somebody who never set it up", async () => {
    const [ana] = [await setUp(await signIn("ana")), await setUp(await signIn("ben")), await setUp(await signIn("cara")), await setUp(await signIn("dev"))];
    await begin(await signIn("zed"));
    await contact("ben", "ana", "BLOCK").expect(200);
    await setAccount("cara", "EXTERNAL");
    const asked = await queried(ana, "ben", "cara", "dev", "zed", "sup");
    for (const part of ["device_keys", "master_keys", "self_signing_keys"] as const) expect(Object.keys(asked[part])).toEqual([nameOf("dev")]);
    await settings({ privateChats: true, whoCanMessage: "BUDDIES" });
    expect((await queried(ana, "dev")).device_keys).toEqual({});
  });
  it("250 people in one question, and not one more", async () => {
    const ana = await setUp(await signIn("ana"));
    const names = (n: number) => Object.fromEntries([[nameOf("ana"), []], ...Array.from({ length: n - 1 }, () => [`@${randomUUID()}:${ORG}`, []])]);
    expect(Object.keys((await ask(ana, "post", "/keys/query", { device_keys: names(250) }).expect(200)).body.device_keys)).toEqual([nameOf("ana")]);
    expect((await ask(ana, "post", "/keys/query", { device_keys: names(251) })).status).toBe(422);
  });
  it("a browser that is no device hears nothing", async () => {
    await setUp(await signIn("ana"));
    expect(await said(ask(await signIn("ana"), "post", "/keys/query", { device_keys: { [nameOf("ana")]: [] } }))).toBe("409 BUDDY_PRIVATE_NO_DEVICE");
  });
});

describe("the identity", () => {
  const give = (at: Browser, body: object) => ask(at, "post", "/keys/identity", body);

  it("once: the same again is fine, also after signatures were added, and a second one is refused", async () => {
    const ana = await setUp(await signIn("ana"));
    const phone = await join(ana, await signIn("ana"));
    await ask(phone, "post", "/keys/signatures", accept(ana.identity.keys.master_key, phone.device)).expect(200);
    const before = await personOf("ana");
    expect(await said(give(ana, ana.identity.begin(ana.device)))).toBe("200");
    expect(await personOf("ana")).toEqual(before);
    expect(await said(give(ana, new FakeIdentity(nameOf("ana"), ana.device).begin(ana.device)))).toBe(KEYS);
    // Not even the same one from another device.
    expect(await said(give(phone, new FakeIdentity(nameOf("ana"), phone.device).begin(phone.device)))).toBe(KEYS);
    expect(await said(give(await begin(await signIn("ana")), ana.identity.begin(ana.device)))).toBe("404 BUDDY_PRIVATE_NOT_FOUND");
    expect(await identityOf("ana").then((keys) => keys.self_signing_key)).toEqual(ana.identity.keys.self_signing_key);
    expect((await written("ana")).filter((what) => what === "SET_UP")).toHaveLength(1);
  });
  it("of another person or device, with a wrong signature, or before the device's own keys: refused, and nothing is stored", async () => {
    const here = await waitingFor();
    const identity = new FakeIdentity(here.device.user, here.device);
    const right = identity.begin(here.device);
    expect(await said(give(here, right))).toBe(KEYS);
    await count(here, { device_keys: here.device.keys });
    const other = new FakeIdentity(here.device.user, here.device);
    expect(await said(give(here, { ...right, signatures: other.signDevice(here.device) }))).toBe(KEYS);
    expect(await said(give(here, { ...right, keys: { ...right.keys, user_signing_key: other.keys.user_signing_key } }))).toBe(KEYS);
    const ben = new FakeDevice(nameOf("ben"), here.device.id);
    const { status, body } = await give(here, new FakeIdentity(nameOf("ben"), ben).begin(ben));
    expect([status, body]).toEqual([404, NOTHING]);
    const elsewhere = new FakeDevice(here.device.user, randomUUID());
    expect(await said(give(here, new FakeIdentity(here.device.user, elsewhere).begin(elsewhere)))).toBe("404 BUDDY_PRIVATE_NOT_FOUND");
    expect(await personOf("ana")).toMatchObject({ identityKeys: null, identityVersion: 0 });
    expect(await rowOf(here.device.id)).toMatchObject({ state: "WAITING", main: false });
    expect(await said(give(here, right))).toBe("200");
  });
  it("a device that joins adds its signature, once or twice; none for another person, another key or another device", async () => {
    const [ana, ben] = [await setUp(await signIn("ana")), await setUp(await signIn("ben"))];
    const phone = await begin(await signIn("ana"));
    const send = (body: object, at: Browser = phone) => said(ask(at, "post", "/keys/signatures", body));
    const master = ana.identity.keys.master_key;
    expect(await send(accept(ben.identity.keys.master_key, phone.device, nameOf("ben")))).toBe("404 BUDDY_PRIVATE_NOT_FOUND");
    expect(await send(accept(new FakeIdentity(nameOf("ana"), ana.device).keys.master_key, phone.device))).toBe(KEYS);
    expect(await send(accept(master, ana.device))).toBe(KEYS);
    expect(await identityOf("ana")).toEqual(ana.identity.keys);
    expect([await send(accept(master, phone.device)), await send(accept(master, phone.device))]).toEqual(["200", "200"]);
    const stored = (await identityOf("ana")).master_key;
    expect(Object.keys(stored.signatures[nameOf("ana")]).sort()).toEqual([`ed25519:${ana.device.id}`, `ed25519:${ana.identity.main.key}`, `ed25519:${phone.device.id}`].sort());
    await approve(ana, phone).expect(200);
    expect((await state(phone)).devices.map((device) => device.state)).toEqual(["ACTIVE", "ACTIVE"]);
  });
});
