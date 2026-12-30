/**
 * Private chat, the devices of a person over HTTP (services/buddy/private/devices.ts, share.ts, events.ts, sign-in-again.ts): set up, join, refuse, remove, start again. The keys
 * are made up by the test. No mail can leave: nodemailer is a fake here.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const mail = vi.hoisted(() => {
  Object.assign(process.env, { SMTP_HOST: "mail.invalid", SMTP_PORT: "1", SMTP_USER: "nobody@example.test", SMTP_PASS: "none" });
  return { sent: [] as { to: string; subject: string; html: string; bcc?: unknown }[] };
});
vi.mock("../../src/utils/run-in-background.js", () => import("../helpers/background.js"));
vi.mock("nodemailer", () => {
  const createTransport = () => ({ verify: async () => true, close: () => undefined, sendMail: async (message: (typeof mail.sent)[number]) => (mail.sent.push(message), { messageId: "fake", response: "250 fake" }) });
  return { default: { createTransport }, createTransport };
});

import { BUDDY_PRIVATE_LIMITS } from "@timesheet/shared";
import { controlPrisma } from "../../src/config/control-prisma.js";
import { env } from "../../src/config/env.js";
import { __resetLoginLockoutsForTests } from "../../src/services/auth.service.js";
import { endPrivateDevices } from "../../src/services/buddy/private/devices.js";
import { liveEvent } from "../../src/services/buddy/live/room.js";
import { TEMPLATE_KEYS } from "../../src/services/template-store.service.js";
import { encryptSecret } from "../../src/utils/encryption.js";
import { hashToken } from "../../src/utils/security.js";
import { generateTotpSecret, totpCodeForStep, totpStepAt } from "../../src/utils/totp.js";
import { backgroundDone } from "../helpers/background.js";
import { contact, denyRole, ids, lastEvent, ORG, setAccount, setStatus, settings, tenant, type Who } from "../helpers/buddy-world.js";
import { FakeDevice, FakeIdentity } from "../helpers/private-library.js";
import { approve, ask, begin, chatOf, closePrivateWorld, eventsOf, freshPrivate, identityOf, join, madeOf, nameOf, newDevice, NOTHING, openPrivateWorld, PASSWORD, personOf, rowOf, said, setUp, signIn, state, written, type Browser, type Here } from "../helpers/private-world.js";

const HOUR = 3_600_000;
beforeAll(openPrivateWorld, 120_000);
beforeEach(async () => {
  await freshPrivate();
  await backgroundDone();
  mail.sent.length = 0;
});
afterAll(closePrivateWorld);

const share = (at: Browser) => ask(at, "post", "/devices/here/share", {});
const remove = (at: Browser, id: string) => said(ask(at, "delete", `/devices/${id}`));
/** The device has waited for this long. */
const waitedFor = (here: Here, ms: number) => tenant.buddyPrivateDevice.update({ where: { id: here.device.id }, data: { createdAt: new Date(Date.now() - ms) }, select: { id: true } });
/** Who was told to look again since then. */
const toldSince = async (after: bigint) => {
  const rows = await tenant.buddyEvent.findMany({ where: { id: { gt: after } }, select: { kind: true, userId: true, chatId: true, seq: true } });
  for (const { kind, chatId, seq } of rows) expect([kind, chatId, seq]).toEqual(["private", 0, null]);
  return [...new Set(rows.map((row) => Object.keys(ids).find((who) => ids[who as Who] === row.userId)))].sort();
};

describe("from the first device to starting again", () => {
  it("sets up, joins, refuses, removes and starts again; no other answer and no log line holds the server's half", async () => {
    const lines: string[] = [];
    const spies = (["log", "info", "warn", "error"] as const).map((kind) => vi.spyOn(console, kind).mockImplementation((...args) => void lines.push(args.map(String).join(" "))));
    const shares: string[] = [];
    const answers: string[] = [];
    const keep = async (call: ReturnType<typeof ask>) => {
      const answer = await call;
      expect(answer.status, answer.text).toBeLessThan(300);
      expect(answer.status === 204 || answer.headers["cache-control"] === "no-store").toBe(true);
      answers.push(answer.text ?? "");
      return answer.body;
    };
    const made = async (at: Browser, path = "/devices") => {
      const { body } = await newDevice(at, path).expect(201);
      expect(Object.keys(body).sort()).toEqual(["deviceId", "joining", "share"]);
      expect(body.share).toMatch(/^[A-Za-z0-9+/]{43}$/);
      shares.push(body.share);
      const here = madeOf(at, body);
      expect(await keep(ask(here, "post", "/keys/upload", { device_keys: here.device.keys, one_time_keys: here.device.oneTime(3), fallback_keys: here.device.fallback() }))).toEqual({ one_time_key_counts: { signed_curve25519: 3 } });
      return here;
    };
    try {
      const laptop = await made(await signIn("ana"));
      expect(laptop.joining).toBe(false);
      expect(await state(laptop)).toMatchObject({ hasIdentity: false, hereId: laptop.device.id, devices: [{ state: "WAITING", main: false }] });
      const identity = new FakeIdentity(nameOf("ana"), laptop.device);
      expect(await keep(ask(laptop, "post", "/keys/identity", identity.begin(laptop.device)))).toEqual({});
      expect(await state(laptop)).toMatchObject({ hasIdentity: true, identityVersion: 1, devices: [{ state: "ACTIVE", main: true }] });

      const phone = await made(await signIn("ana"));
      expect(phone.joining).toBe(true);
      expect(await state(phone)).toMatchObject({ hereId: phone.device.id, devices: [{ main: true }, { id: phone.device.id, state: "WAITING", main: false }] });
      expect(await keep(ask(laptop, "post", `/devices/${phone.device.id}/approve`, identity.signDevice(phone.device)))).toEqual({});
      expect((await state(phone)).devices.map((device) => device.state)).toEqual(["ACTIVE", "ACTIVE"]);

      const stranger = await made(await signIn("ana"));
      await keep(ask(laptop, "delete", `/devices/${stranger.device.id}`));
      expect(await rowOf(stranger.device.id)).toMatchObject({ state: "REMOVED", removedWhy: "REFUSED", shareEnc: null, deviceKeys: null });
      await keep(ask(laptop, "delete", `/devices/${phone.device.id}`));
      expect(await rowOf(phone.device.id)).toMatchObject({ state: "REMOVED", removedWhy: "PERSON", shareEnc: null, deviceKeys: null });
      expect(await state(phone)).toMatchObject({ hereId: null, devices: [{ id: laptop.device.id }] });

      const again = await made(phone, "/start-again");
      expect(again.joining).toBe(false);
      expect(await rowOf(laptop.device.id)).toMatchObject({ state: "REMOVED", removedWhy: "STARTED_AGAIN", shareEnc: null, main: false });
      await keep(ask(again, "post", "/keys/identity", new FakeIdentity(nameOf("ana"), again.device).begin(again.device)));
      expect(await state(again)).toMatchObject({ hasIdentity: true, hereId: again.device.id, devices: [{ main: true }] });
      expect(await written("ana")).toEqual(["SET_UP", "ASKED", "APPROVED", "ASKED", "REFUSED", "REMOVED", "STARTED_AGAIN", "SET_UP"]);

      await keep(ask(again, "get", `/events/${ids.ana}`));
      await keep(ask(again, "get", "/people"));
      await keep(ask(again, "post", "/keys/query", { device_keys: { [nameOf("ana")]: [] } }));
      await backgroundDone();
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
    expect(new Set(shares).size).toBe(4);
    const all = [...answers, ...lines, ...mail.sent.map((message) => JSON.stringify(message))].join("\n");
    for (const half of shares) expect(all).not.toContain(half);
    expect(all).not.toContain("shareEnc");
    // Of what is left in the database, nothing holds it either.
    const kept = JSON.stringify(await tenant.buddyPrivateDevice.findMany({ select: { shareEnc: true } }));
    for (const half of shares) expect(kept).not.toContain(half);
  });
});

describe("the server's half of the key", () => {
  it("is the same every time, and says that the device was opened", async () => {
    const ana = await setUp(await signIn("ana"));
    await tenant.buddyPrivateDevice.update({ where: { id: ana.device.id }, data: { lastSeenAt: new Date(0) }, select: { id: true } });
    expect((await share(ana).expect(200)).body).toEqual({ deviceId: ana.device.id, share: ana.share });
    expect((await share(ana).expect(200)).body.share).toBe(ana.share);
    expect(Date.now() - Date.parse((await state(ana)).devices[0].lastSeenAt)).toBeLessThan(60_000);
    // While it waits, too: the browser keeps its own secrets under it from the first moment.
    const waiting = await begin(await signIn("ana"));
    expect((await share(waiting).expect(200)).body.share).toBe(waiting.share);
  });
  it("is given to a living session of this person in this browser, and to nobody else", async () => {
    const ana = await setUp(await signIn("ana"));
    const no = async (at: Browser, answer: string) => expect(await said(share(at))).toBe(answer);
    await no(await signIn("ana"), "409 BUDDY_PRIVATE_NO_DEVICE");
    await no(await signIn("ana", { browser: ana.browser, rememberMe: false }), "403 BUDDY_PRIVATE_NOT_HERE");
    // Somebody else at the same browser.
    await no(await signIn("ben", { browser: ana.browser }), "409 BUDDY_PRIVATE_NO_DEVICE");
    // A token that belongs to no session.
    await no({ ...ana, session: undefined as unknown as string }, "404 BUDDY_PRIVATE_NOT_FOUND");
    expect(await said(share(await signIn("ana", { browser: ana.browser })))).toBe("200");
    // A field nobody knows: a device can't be named.
    expect((await ask(await signIn("ana"), "post", "/devices/here/share", { deviceId: ana.device.id })).status).toBe(422);
    await tenant.session.update({ where: { id: ana.session }, data: { revokedAt: new Date() }, select: { id: true } });
    expect((await share(ana)).status).toBe(401);
  });
  it("is gone with the device", async () => {
    const ana = await setUp(await signIn("ana"));
    const phone = await join(ana, await signIn("ana"));
    expect(await remove(ana, phone.device.id)).toBe("204");
    expect(await said(share(phone))).toBe("409 BUDDY_PRIVATE_NO_DEVICE");
    expect(await said(share(ana))).toBe("200");
  });
  it("does not open in the row of another device", async () => {
    const [ana, ben] = [await setUp(await signIn("ana")), await setUp(await signIn("ben"))];
    const { shareEnc } = await rowOf(ana.device.id);
    await tenant.buddyPrivateDevice.update({ where: { id: ben.device.id }, data: { shareEnc }, select: { id: true } });
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    expect(await said(share(ben))).toBe("500 BUDDY_DECRYPT_FAILED");
    error.mockRestore();
  });
});

describe("how many", () => {
  it("three devices, and a fourth is refused before a password or a code is used up", async () => {
    const ana = await setUp(await signIn("ana"));
    await join(ana, await signIn("ana"));
    const third = await join(ana, await signIn("ana"));
    const fourth = await signIn("ana");
    expect(await said(newDevice(fourth))).toBe("409 BUDDY_PRIVATE_TOO_MANY_DEVICES");
    expect(await said(newDevice(fourth, "/devices", { password: "wrong" }))).toBe("409 BUDDY_PRIVATE_TOO_MANY_DEVICES");
    expect(await remove(ana, third.device.id)).toBe("204");
    expect((await begin(fourth)).joining).toBe(true);
  });
  it("one at a time waits, for a day", async () => {
    const ana = await setUp(await signIn("ana"));
    const waiting = await begin(await signIn("ana"));
    const other = await signIn("ana");
    expect(await said(newDevice(other))).toBe("409 BUDDY_PRIVATE_TOO_MANY_DEVICES");
    await waitedFor(waiting, 23 * HOUR);
    expect(await said(newDevice(other))).toBe("409 BUDDY_PRIVATE_TOO_MANY_DEVICES");
    await waitedFor(waiting, 24 * HOUR + 1_000);
    expect((await state(ana)).devices).toHaveLength(1);
    expect((await state(waiting)).hereId).toBeNull();
    expect(await said(share(waiting))).toBe("409 BUDDY_PRIVATE_NO_DEVICE");
    expect(await said(approve(ana, waiting))).toBe("404 BUDDY_PRIVATE_NOT_FOUND");
    expect(await said(newDevice(other))).toBe("201");
    expect(await rowOf(waiting.device.id)).toMatchObject({ state: "REMOVED", removedWhy: "NOT_JOINED", shareEnc: null });
  });
  it("a first device that was never finished is over after a day as well, and Private chat with it for whoever has nothing else", async () => {
    const ana = await begin(await signIn("ana"));
    await settings({ privateChats: false });
    expect(await said(ask(ana, "get", "/state"))).toBe("200");
    await waitedFor(ana, 24 * HOUR + 1_000);
    expect(await said(ask(ana, "get", "/state"))).toBe("404 BUDDY_PRIVATE_NOT_FOUND");
  });
  it("five times a day, joining and starting again together", async () => {
    const at = await signIn("ana");
    for (let n = 0; n < BUDDY_PRIVATE_LIMITS.startsPerDay; n += 1) await newDevice(at, "/start-again").expect(201);
    const { status, body } = await newDevice(at, "/start-again");
    expect([status, body.code, body.details.retryAfterSeconds > 0]).toEqual([429, "BUDDY_TOO_MANY", true]);
  });
  it("of several at the same moment only the last one that is left", async () => {
    const at = await signIn("ana");
    for (let n = 1; n < BUDDY_PRIVATE_LIMITS.startsPerDay; n += 1) await newDevice(at, "/start-again").expect(201);
    const answers = await Promise.all([1, 2, 3].map(() => said(newDevice(at, "/start-again"))));
    expect(answers.sort()).toEqual(["201", "429 BUDDY_TOO_MANY", "429 BUDDY_TOO_MANY"]);
  });
  it("once they are gone, no recovery code is used up", async () => {
    const at = await signIn("ana");
    for (let n = 0; n < BUDDY_PRIVATE_LIMITS.startsPerDay; n += 1) await newDevice(at, "/start-again").expect(201);
    await tenant.user.update({ where: { id: ids.ana }, data: { mfaEnabled: true, mfaSecret: encryptSecret(generateTotpSecret()) }, select: { id: true } });
    const { id } = await tenant.userRecoveryCode.create({ data: { userId: ids.ana, codeHash: await hashToken("ABCDEFGHJK") }, select: { id: true } });
    const used = async () => (await tenant.userRecoveryCode.findUniqueOrThrow({ where: { id }, select: { usedAt: true } })).usedAt !== null;
    const withCode = () => said(newDevice(at, "/start-again", { password: undefined, code: "abcdefghjk" }));
    expect([await withCode(), await used()]).toEqual(["429 BUDDY_TOO_MANY", false]);
    // It is a right one: on the next day it works.
    await tenant.hrRateLimitCounter.deleteMany({});
    expect([await withCode(), await used()]).toEqual(["201", true]);
    await tenant.userRecoveryCode.deleteMany({ where: { userId: ids.ana } });
  });
});

describe("refusing and removing", () => {
  it.each(["the main device", "the one that asks"])("a device that waits is refused by %s, and by both at once", async (by) => {
    const ana = await setUp(await signIn("ana"));
    const waiting = await begin(await signIn("ana"));
    expect(await remove(by === "the main device" ? ana : waiting, waiting.device.id)).toBe("204");
    // The other side presses the same, or an answer was lost.
    expect([await remove(ana, waiting.device.id), await remove(waiting, waiting.device.id)]).toEqual(["204", "204"]);
    expect(await written("ana")).toEqual(["SET_UP", "ASKED", "REFUSED"]);
    expect(await tenant.buddyPrivateKey.count({ where: { deviceId: waiting.device.id } })).toBe(0);
    expect(await said(approve(ana, waiting))).toBe("404 BUDDY_PRIVATE_NOT_FOUND");
  });
  it("takes away the keys, the copies that waited, and the device's signature under the identity", async () => {
    const ana = await setUp(await signIn("ana"));
    const phone = await join(ana, await signIn("ana"));
    const { master_key } = await identityOf("ana");
    const { accept } = await import("../helpers/private-library.js");
    await ask(phone, "post", "/keys/signatures", accept(master_key, phone.device)).expect(200);
    expect(JSON.stringify(await identityOf("ana"))).toContain(phone.device.id);
    for (const deviceId of [ana.device.id, phone.device.id]) await tenant.buddyPrivateItem.create({ data: { deviceId, chatId: 1, seq: 1, copyEnc: new Uint8Array(3) }, select: { id: true } });
    const before = (await personOf("ana"))!;
    expect(await remove(ana, phone.device.id)).toBe("204");
    expect(await tenant.buddyPrivateKey.count({ where: { deviceId: phone.device.id } })).toBe(0);
    expect((await tenant.buddyPrivateItem.findMany({ select: { deviceId: true } })).map((item) => item.deviceId)).toEqual([ana.device.id]);
    expect(await identityOf("ana")).toEqual(ana.identity.keys);
    const after = (await personOf("ana"))!;
    expect([after.identityVersion - before.identityVersion, after.deviceVersion - before.deviceVersion]).toEqual([0, 1]);
  });
  it("the last active device takes the identity with it, and whoever waits; setting up after that is told as starting again", async () => {
    const ana = await setUp(await signIn("ana"));
    const waiting = await begin(await signIn("ana"));
    expect(await remove(ana, ana.device.id)).toBe("204");
    expect(await state(ana)).toMatchObject({ hasIdentity: false, identityVersion: 2, devices: [], hereId: null });
    expect(await rowOf(waiting.device.id)).toMatchObject({ state: "REMOVED", removedWhy: "NOT_JOINED" });
    await setUp(ana);
    expect(await written("ana")).toEqual(["SET_UP", "ASKED", "REMOVED", "STARTED_AGAIN", "SET_UP"]);
    expect((await personOf("ana"))!.startedAgainAt).not.toBeNull();
  });
  it("without the main device the others go on, but nobody joins until everything starts again", async () => {
    const ana = await setUp(await signIn("ana"));
    const phone = await join(ana, await signIn("ana"));
    expect(await remove(phone, ana.device.id)).toBe("204");
    expect(await state(phone)).toMatchObject({ hasIdentity: true, devices: [{ id: phone.device.id, main: false }] });
    const waiting = await begin(await signIn("ana"));
    expect(await said(ask(phone, "post", `/devices/${waiting.device.id}/approve`, ana.identity.signDevice(waiting.device)))).toBe("409 BUDDY_PRIVATE_KEYS");
  });
  it("of a first device that is only being set up nobody is told", async () => {
    const ana = await begin(await signIn("ana"));
    expect(await remove(ana, ana.device.id)).toBe("204");
    expect(await written("ana")).toEqual([]);
    expect(await personOf("ana")).toMatchObject({ identityVersion: 0 });
  });
});

describe("devices of others", () => {
  it("are not there: the same 404 as for one that never was", async () => {
    const [ana, ben] = [await setUp(await signIn("ana")), await setUp(await signIn("ben"))];
    const waiting = await begin(await signIn("ben"));
    for (const id of [ben.device.id, waiting.device.id, randomUUID(), "17", ana.device.id.toUpperCase()]) {
      const { status, body } = await ask(ana, "delete", `/devices/${id}`);
      expect([status, body], id).toEqual([404, NOTHING]);
      const { status: refused, body: why } = await ask(ana, "post", `/devices/${id}/approve`, { [nameOf("ana")]: { [waiting.device.id]: Object.values(Object.values(ben.identity.signDevice(waiting.device))[0])[0] } });
      expect([refused, why], id).toEqual([404, NOTHING]);
    }
    expect((await state(ben)).devices).toHaveLength(2);
  });
  it("only the main device approves, only with its own signature, and only the keys that are stored", async () => {
    const ana = await setUp(await signIn("ana"));
    const phone = await join(ana, await signIn("ana"));
    const waiting = await begin(await signIn("ana"));
    const send = (at: Browser, body: object) => said(ask(at, "post", `/devices/${waiting.device.id}/approve`, body));
    const right = ana.identity.signDevice(waiting.device);
    expect(await send(phone, right)).toBe("409 BUDDY_PRIVATE_KEYS");
    expect(await send(waiting, right)).toBe("409 BUDDY_PRIVATE_KEYS");
    expect(await send(ana, new FakeIdentity(nameOf("ana"), ana.device).signDevice(waiting.device))).toBe("409 BUDDY_PRIVATE_KEYS");
    // Somebody put other keys in the place of the ones that were compared.
    expect(await send(ana, ana.identity.signDevice(new FakeDevice(nameOf("ana"), waiting.device.id)))).toBe("409 BUDDY_PRIVATE_KEYS");
    expect((await rowOf(waiting.device.id)).state).toBe("WAITING");
    expect(await send(ana, right)).toBe("200");
    // The answer was lost.
    expect(await send(ana, right)).toBe("200");
    expect((await written("ana")).filter((what) => what === "APPROVED")).toHaveLength(2);
  });
  it("one that has given no keys can't be approved yet", async () => {
    const ana = await setUp(await signIn("ana"));
    const at = await signIn("ana");
    const waiting = madeOf(at, (await newDevice(at).expect(201)).body);
    expect(await said(approve(ana, waiting))).toBe("409 BUDDY_PRIVATE_KEYS");
  });
});

describe("the same browser once more", () => {
  it("when the answer was lost it gets the same device and the same half", async () => {
    const at = await signIn("ana");
    const { body } = await newDevice(at).expect(201);
    expect((await newDevice(at, "/devices", { name: "Firefox" }).expect(201)).body).toEqual(body);
    expect((await state(at)).devices).toMatchObject([{ id: body.deviceId, name: "Firefox" }]);
    expect(await said(newDevice(at, "/devices", { password: "wrong" }))).toBe("403 BUDDY_PRIVATE_SIGN_IN_AGAIN");
  });
  it("one that has keys already is refused: its browser lost them, and must remove it first", async () => {
    const ana = await setUp(await signIn("ana"));
    expect(await said(newDevice(ana))).toBe("409 BUDDY_PRIVATE_KEYS");
    expect((await state(ana)).devices).toHaveLength(1);
  });
  it('no device without "Remember me"', async () => {
    for (const path of ["/devices", "/start-again"]) expect(await said(newDevice(await signIn("ana", { rememberMe: false }), path))).toBe("403 BUDDY_PRIVATE_NOT_HERE");
  });
});

describe("showing again that it is you", () => {
  const needs = async (at: Browser, over: object, path = "/devices") => {
    const { status, body } = await newDevice(at, path, { password: undefined, ...over });
    return status === 201 ? "201" : `${status} ${body.code ?? "-"} ${body.details?.needs ?? "-"}`;
  };
  const no = (what: string) => `403 BUDDY_PRIVATE_SIGN_IN_AGAIN ${what}`;
  const secondStep = async () => {
    const secret = generateTotpSecret();
    await tenant.user.update({ where: { id: ids.ana }, data: { mfaEnabled: true, mfaSecret: encryptSecret(secret) }, select: { id: true } });
    return totpCodeForStep(secret, totpStepAt());
  };

  it.each(["/devices", "/start-again"])("%s needs the password, and guessing it closes the account's sign-in as on the sign-in page", async (path) => {
    const at = await signIn("ana");
    expect(await needs(at, {}, path)).toBe(no("PASSWORD"));
    expect(await needs(at, { code: "123456" }, path)).toBe(no("PASSWORD"));
    let tries = 0;
    let last = "";
    for (; tries < 30 && !last.startsWith("429"); tries += 1) last = await needs(at, { password: "wrong" }, path);
    expect(last).toBe("429 - -");
    expect(tries).toBeLessThanOrEqual(11);
    // Not even with the right one.
    expect(await needs(at, { password: PASSWORD }, path)).toBe("429 - -");
    expect(await tenant.buddyPrivateDevice.count()).toBe(0);
  });
  const refusedRows = () => tenant.auditLog.findMany({ where: { action: "auth.login_failed", entityId: ids.ana }, orderBy: { createdAt: "desc" } });
  it.each(["/devices", "/start-again"])("%s: of many guesses at the same moment no more are looked at than one after the other, each is in the audit log, and the right one after them is too late", async (path) => {
    const at = await signIn("ana");
    const before = (await refusedRows()).length;
    const answers = await Promise.all(Array.from({ length: 30 }, (_v, n) => needs(at, { password: `wrong ${n}` }, path)));
    const looked = answers.filter((answer) => answer === no("PASSWORD")).length;
    expect(looked).toBe(5);
    expect(answers.filter((answer) => answer === "429 - -")).toHaveLength(25);
    expect(await needs(at, { password: PASSWORD }, path)).toBe("429 - -");
    const rows = (await refusedRows()).slice(0, (await refusedRows()).length - before);
    expect(rows).toHaveLength(looked);
    const { email } = await tenant.user.findUniqueOrThrow({ where: { id: ids.ana }, select: { email: true } });
    for (const row of rows) {
      expect(row).toMatchObject({ actorId: ids.ana, actorType: "GUEST", entity: "User", metadata: { email, method: "PASSWORD", reason: "invalid_credentials" } });
      expect(Object.keys(row.metadata as object).sort()).toEqual(["email", "method", "reason"]);
      expect(row.ipAddress).toBeTruthy();
      expect(JSON.stringify(row)).not.toMatch(/wrong \d|private|device|Chrome/i);
    }
  });
  it("ten an hour are looked at over all copies of the server, each of which has a lock of its own", async () => {
    const at = await signIn("ana");
    for (let n = 0; n < BUDDY_PRIVATE_LIMITS.proofsPerHour; n += 1) {
      expect(await needs(at, { password: "wrong" })).toBe(no("PASSWORD"));
      __resetLoginLockoutsForTests();
    }
    expect(await needs(at, { password: PASSWORD })).toBe("429 BUDDY_TOO_MANY -");
  });
  it("a wrong code is in the audit log too", async () => {
    await secondStep();
    const before = (await refusedRows()).length;
    expect(await needs(await signIn("ana"), { code: "000000" })).toBe(no("PASSWORD_OR_CODE"));
    const rows = await refusedRows();
    expect(rows).toHaveLength(before + 1);
    expect(rows[0].metadata).toMatchObject({ method: "PASSWORD", reason: "mfa_code_invalid" });
  });
  it("a sign-in that seems to come later than now is not fresh: how long sessions live was made shorter since", async () => {
    const old = await signIn("ana", { authMethod: "SSO_OIDC", rememberMe: null, ago: 5 * 24 * HOUR });
    const days = env.REFRESH_TOKEN_TTL_DAYS;
    try {
      env.REFRESH_TOKEN_TTL_DAYS = 1;
      expect(await needs(old, {})).toBe(no("FRESH"));
      // The clocks of two servers may differ a little.
      expect(await needs(await signIn("ana", { authMethod: "SSO_OIDC", rememberMe: null, ago: -30_000 }), {})).toBe("201");
    } finally {
      env.REFRESH_TOKEN_TTL_DAYS = days;
    }
  });
  it("or a code, which works once", async () => {
    const code = await secondStep();
    const at = await signIn("ana");
    expect(await needs(at, {})).toBe(no("PASSWORD_OR_CODE"));
    expect(await needs(at, { code: "000000" })).toBe(no("PASSWORD_OR_CODE"));
    expect(await needs(at, { code })).toBe("201");
    expect(await needs(at, { code }, "/start-again")).toBe(no("PASSWORD_OR_CODE"));
  });
  it("signed in by the company's own page: a code, or a sign-in of the last ten minutes; never a password, which such an account has by chance", async () => {
    const old = await signIn("ana", { authMethod: "OIDC", rememberMe: null, ago: 11 * 60_000 });
    expect(await needs(old, { password: PASSWORD })).toBe(no("FRESH"));
    const code = await secondStep();
    expect(await needs(old, { password: PASSWORD })).toBe(no("CODE"));
    expect(await needs(old, { code })).toBe("201");
    await tenant.user.update({ where: { id: ids.ana }, data: { mfaEnabled: false, mfaSecret: null }, select: { id: true } });
    const fresh = await signIn("ana", { authMethod: "OIDC", rememberMe: null, ago: 9 * 60_000 });
    expect(await needs(fresh, {}, "/start-again")).toBe("201");
  });
  it("a password the workspace no longer takes for signing in is not taken here", async () => {
    await controlPrisma.orgAuthMethod.create({ data: { organizationId: ORG, passwordLoginEnabled: false } });
    const at = await signIn("ana");
    expect(await needs(at, { password: PASSWORD })).toMatch(/^403 BUDDY_PRIVATE_SIGN_IN_AGAIN/);
    expect(await needs(at, { code: await secondStep() })).toBe("201");
  });
});

describe("while it is stopped", () => {
  it("what is on a device can be read and taken away; nothing is set up, approved or begun", async () => {
    const ana = await setUp(await signIn("ana"));
    const phone = await join(ana, await signIn("ana"));
    const waiting = await begin(await signIn("ana"));
    await settings({ privateChats: false });
    const stopped = "409 BUDDY_PRIVATE_STOPPED";
    expect(await said(newDevice(await signIn("ana")))).toBe(stopped);
    expect(await said(newDevice(ana, "/start-again"))).toBe(stopped);
    expect(await said(approve(ana, waiting))).toBe(stopped);
    expect(await said(ask(ana, "post", "/keys/identity", {}))).toBe(stopped);
    expect(await said(ask(ana, "post", "/keys/signatures", {}))).toBe(stopped);
    expect(await said(ask(ana, "post", "/keys/claim", {}))).toBe(stopped);
    expect(await said(ask(ana, "get", "/people"))).toBe(stopped);
    expect(await said(share(ana))).toBe("200");
    expect(await said(ask(ana, "post", "/keys/upload", {}))).toBe("200");
    expect(await said(ask(ana, "post", "/keys/query", { device_keys: { [nameOf("ana")]: [] } }))).toBe("200");
    expect(await said(ask(ana, "get", `/events/${ids.ana}`))).toBe("200");
    expect([await remove(ana, waiting.device.id), await remove(ana, phone.device.id)]).toEqual(["204", "204"]);
  });
});

describe("who hears of it", () => {
  it("contacts see what changed about the keys, never who asked or was refused; nobody else sees anything", async () => {
    const ana = await setUp(await signIn("ana"));
    const [ben, cara] = [await signIn("ben"), await signIn("cara")];
    await chatOf("ana", "ben");
    let after = await lastEvent();
    const phone = await begin(await signIn("ana"));
    expect(await toldSince(after)).toEqual(["ana"]);
    after = await lastEvent();
    await remove(ana, phone.device.id);
    expect(await toldSince(after)).toEqual(["ana"]);
    const tablet = await begin(await signIn("ana"));
    after = await lastEvent();
    await approve(ana, tablet).expect(200);
    expect(await toldSince(after)).toEqual(["ana", "ben"]);
    after = await lastEvent();
    await remove(ana, tablet.device.id);
    expect(await toldSince(after)).toEqual(["ana", "ben"]);

    const seen = await eventsOf(ben, "ana");
    expect(seen).toMatchObject({ userId: ids.ana, identityVersion: 1, devices: [{ id: ana.device.id, name: "Chrome on Windows", main: true }] });
    expect(seen.events.map((event) => event.what)).toEqual(["REMOVED", "APPROVED", "SET_UP"]);
    expect((await eventsOf(ana)).events.map((event) => event.what)).toEqual(["REMOVED", "APPROVED", "ASKED", "REFUSED", "ASKED", "SET_UP"]);
    for (const [at, id] of [[cara, ids.ana], [ben, ids.cara], [ben, randomUUID()], [ben, ids.ana.toUpperCase()]] as const) {
      const { status, body } = await ask(at, "get", `/events/${id}`);
      expect([status, body]).toEqual([404, NOTHING]);
    }
    // A block is never told: from then on it is the page of somebody whose devices are gone.
    await contact("ana", "ben", "BLOCK").expect(200);
    expect(await eventsOf(ben, "ana")).toEqual({ userId: ids.ana, identityVersion: 2, devices: [], events: [{ id: expect.any(String), what: "REMOVED", deviceName: "Chrome on Windows", at: expect.any(String) }, ...seen.events] });
  });
  it("the live event says only that something changed", () => {
    expect(liveEvent({ kind: "private", chatId: 0, seq: null })).toEqual({ kind: "private" });
  });
  it("an email when a device asks to join and when it was started again, without a name, a device or a chat, and with no copy for administrators", async () => {
    // The workspace has a copy of all its mails sent to its super admins, but not of these.
    await tenant.globalNotificationSettings.updateMany({ data: { bccSuperAdminOnAllEmails: true } });
    const ana = await setUp(await signIn("ana"));
    await backgroundDone();
    expect(mail.sent).toEqual([]);
    const at = await signIn("ana");
    await newDevice(at, "/devices", { name: "Secret laptop" }).expect(201);
    // The same request once more is not another device.
    await newDevice(at, "/devices", { name: "Secret laptop" }).expect(201);
    await backgroundDone();
    expect(mail.sent.map((message) => message.subject)).toEqual(["A device asked to join"]);
    await newDevice(ana, "/start-again").expect(201);
    await backgroundDone();
    expect(mail.sent.map((message) => message.subject)).toEqual(["A device asked to join", "Your Private chat was started again"]);
    const { email, name } = await tenant.user.findUniqueOrThrow({ where: { id: ids.ana }, select: { email: true, name: true } });
    for (const message of mail.sent) {
      expect(message.to).toBe(email);
      expect(message.bcc ?? "").toEqual("");
      for (const hidden of ["Secret laptop", name, "end-to-end"]) expect(message.html).not.toContain(hidden);
    }
    await tenant.globalNotificationSettings.updateMany({ data: { bccSuperAdminOnAllEmails: false } });
  });
  const subjects = async () => {
    await backgroundDone();
    return mail.sent.splice(0).map((message) => message.subject);
  };
  const STARTED = "Your Private chat was started again";
  const REMOVED = "Your last Private chat device was removed";
  it("whoever removes all devices instead of pressing Start again does not get around the email", async () => {
    const ana = await setUp(await signIn("ana"));
    const phone = await join(ana, await signIn("ana"));
    await subjects();
    const stranger = await signIn("ana");
    expect(await remove(stranger, phone.device.id)).toBe("204");
    expect(await subjects()).toEqual([]);
    expect([await remove(stranger, ana.device.id), await remove(stranger, ana.device.id)]).toEqual(["204", "204"]);
    expect(await subjects()).toEqual([REMOVED]);
    const here = await begin(stranger);
    expect(await subjects()).toEqual([]);
    const identity = new FakeIdentity(nameOf("ana"), here.device).begin(here.device);
    // The second time its answer was lost.
    for (let n = 0; n < 2; n += 1) await ask(here, "post", "/keys/identity", identity).expect(200);
    expect(await subjects()).toEqual([STARTED]);
  });
  it("Start again is mailed once, also when every device was removed before", async () => {
    const ana = await setUp(await signIn("ana"));
    const again = await setUp(ana, "/start-again");
    expect(await subjects()).toEqual([STARTED]);
    await remove(again, again.device.id);
    await setUp(again, "/start-again");
    expect((await subjects()).sort()).toEqual([REMOVED, STARTED].sort());
  });
  it("a first set-up, one that is broken off, and a reset by somebody else say nothing of a removal", async () => {
    const half = await begin(await signIn("ben"));
    await remove(half, half.device.id);
    const ana = await setUp(await signIn("ana"));
    await tenant.$transaction((tx) => endPrivateDevices(tx, ids.ana, "RESET"));
    expect(await subjects()).toEqual([]);
    await setUp(ana);
    expect(await subjects()).toEqual([STARTED]);
  });
  it("nobody can change the words of the email: it is no template, and a row that is left of one counts for nothing", async () => {
    expect(TEMPLATE_KEYS).not.toContain("buddy.private_device");
    const row = { subject: "News", bodyHtml: "<p>Nothing to do.</p>", enabled: true };
    await tenant.emailTemplate.upsert({ where: { key: "buddy.private_device" }, create: { key: "buddy.private_device", variables: [], ...row }, update: row });
    try {
      await newDevice(await setUp(await signIn("ana")), "/start-again").expect(201);
      await backgroundDone();
      expect(mail.sent.map((message) => [message.subject, message.html.includes("started Private chat again")])).toEqual([[STARTED, true]]);
    } finally {
      await tenant.emailTemplate.deleteMany({ where: { key: "buddy.private_device" } });
    }
  });
});

describe("whom one can write to", () => {
  const names = async (at: Browser, q = "") => (await ask(at, "get", `/people${q}`).expect(200)).body.people.map((row: { person: { id: string }; ready: boolean }) => [Object.keys(ids).find((who) => ids[who as Who] === row.person.id), row.ready]);
  const mine = (rows: [string | undefined, boolean][]) => rows.filter(([who]) => who !== undefined);

  it("active employees who may, never yourself; `ready` once they have an active device", async () => {
    const ana = await signIn("ana");
    await setUp(await signIn("ben"));
    await begin(await signIn("cara"));
    await setStatus("dev", "INACTIVE");
    await setAccount("zed", "EXTERNAL");
    expect(mine(await names(ana))).toEqual([["ben", true], ["cara", false], ["sup", false]]);
    expect(await names(ana, "?q=Ben%20Ex")).toEqual([["ben", true]]);
    expect((await ask(ana, "get", "/people?who=1")).status).toBe(422);
  });
  it("nobody you blocked, and only buddies where the workspace says so; whoever blocked you looks like a colleague who is not ready", async () => {
    const ana = await setUp(await signIn("ana"));
    const cara = await setUp(await signIn("cara"));
    await contact("ana", "ben", "BLOCK").expect(200);
    expect(mine(await names(ana))).toEqual([["cara", true], ["dev", false], ["sup", false], ["zed", false]]);
    await contact("cara", "ana", "BLOCK").expect(200);
    expect(mine(await names(ana))).toEqual([["cara", false], ["dev", false], ["sup", false], ["zed", false]]);
    // And has no keys, like somebody who never set it up.
    const { device_keys } = (await ask(ana, "post", "/keys/query", { device_keys: { [cara.device.user]: [] } }).expect(200)).body;
    expect(device_keys).toEqual({});
    await settings({ privateChats: true, whoCanMessage: "BUDDIES" });
    expect(await names(ana)).toEqual([]);
    for (const [userId, otherId] of [[ids.ana, ids.dev], [ids.dev, ids.ana]]) await tenant.buddyContact.create({ data: { userId, otherId, state: "BUDDY" } });
    expect((await names(ana)).map(([who]: [string]) => who)).toEqual(["dev"]);
    await setUp(await signIn("dev"));
    expect(await names(ana)).toEqual([["dev", true]]);
    await contact("dev", "ana", "BLOCK").expect(200);
    expect(await names(ana)).toEqual([["dev", false]]);
  });
  it("nobody whose role may not use it", async () => {
    await denyRole("MANAGER");
    expect(mine(await names(await signIn("ana"))).map(([who]) => who)).toEqual(["ben", "cara", "sup", "zed"]);
    await denyRole(null);
  });
});

describe("for a reset, a leaver and an erasure", () => {
  it.each(["RESET", "LEFT", "ERASED"] as const)("%s ends every device and the identity in the caller's transaction, of any kind", async (why) => {
    const ana = await setUp(await signIn("ana"));
    const phone = await join(ana, await signIn("ana"));
    const waiting = await begin(await signIn("ana"));
    const ben = await setUp(await signIn("ben"));
    await chatOf("ana", "ben");
    const after = await lastEvent();
    await tenant.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT id FROM \`User\` WHERE id = ${ids.ana} FOR UPDATE`;
        expect(await endPrivateDevices(tx, ids.ana, why)).toBe(3);
        expect(await endPrivateDevices(tx, ids.ana, why)).toBe(0);
        expect(await endPrivateDevices(tx, ids.cara, why)).toBe(0);
      },
      { isolationLevel: why === "RESET" ? "RepeatableRead" : "ReadCommitted" }
    );
    for (const { device } of [ana, phone, waiting]) expect(await rowOf(device.id)).toMatchObject({ state: "REMOVED", removedWhy: why, shareEnc: null, deviceKeys: null, main: false });
    expect(await personOf("ana")).toMatchObject({ identityKeys: null, identityVersion: 2 });
    expect(await personOf("cara")).toBeNull();
    expect(await tenant.buddyPrivateKey.count({ where: { deviceId: { in: [ana, phone, waiting].map((here) => here.device.id) } } })).toBe(0);
    expect(await toldSince(after)).toEqual(["ana", "ben"]);
    expect(await said(share(ana))).toBe("409 BUDDY_PRIVATE_NO_DEVICE");
    expect(await said(share(ben))).toBe("200");
    // Whoever sets up after it has started again, for everybody who knew the old key.
    await setUp(ana);
    expect((await eventsOf(ben, "ana")).events.map((event) => event.what)).toEqual(["SET_UP", "STARTED_AGAIN", "REMOVED", "REMOVED", "APPROVED", "SET_UP"]);
  });
  it("nothing of it stays when the caller's transaction fails", async () => {
    const ana = await setUp(await signIn("ana"));
    await expect(
      tenant.$transaction(async (tx) => {
        await endPrivateDevices(tx, ids.ana, "RESET");
        throw new Error("the rest failed");
      })
    ).rejects.toThrow("the rest failed");
    expect(await said(share(ana))).toBe("200");
  });
});
