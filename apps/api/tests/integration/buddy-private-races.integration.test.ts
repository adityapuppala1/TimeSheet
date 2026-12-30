/**
 * Private chat, two things at the same moment (services/buddy/private/rows.ts: whoever changes a device locks its person). Over HTTP, with made-up keys. After each round the rows
 * must fit together, whichever came first, and no answer may be a fault of the server.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { BuddyPrivateOneTimeKey } from "@timesheet/shared";
import { endPrivateDevices } from "../../src/services/buddy/private/devices.js";
import { hashPassword } from "../../src/utils/security.js";
import { ids, tenant, type Who } from "../helpers/buddy-world.js";
import { accept, FakeIdentity } from "../helpers/private-library.js";
import { approve, ask, begin, claim, closePrivateWorld, freshPrivate, identityOf, join, newDevice, openPrivateWorld, personOf, rowOf, said, setUp, signIn, written, type Here } from "../helpers/private-world.js";

beforeAll(openPrivateWorld, 120_000);
beforeEach(freshPrivate);
afterAll(closePrivateWorld);

/** What must be true at any moment. */
async function sound(who: Who = "ana") {
  const [person, devices] = await Promise.all([personOf(who), tenant.buddyPrivateDevice.findMany({ where: { userId: ids[who] }, select: { id: true, state: true, main: true, shareEnc: true, deviceKeys: true, _count: { select: { keys: true, items: true } } } })]);
  const of = (state: string) => devices.filter((device) => device.state === state);
  expect(of("ACTIVE").length > 0, "an identity exactly while there is an active device").toBe(typeof person?.identityKeys === "string");
  expect(of("ACTIVE").length).toBeLessThanOrEqual(3);
  expect(of("WAITING").length).toBeLessThanOrEqual(1);
  expect(of("WAITING").some((device) => device.main)).toBe(false);
  expect(of("ACTIVE").filter((device) => device.main).length).toBeLessThanOrEqual(1);
  for (const gone of of("REMOVED")) expect(gone).toMatchObject({ main: false, shareEnc: null, deviceKeys: null, _count: { keys: 0, items: 0 } });
  for (const device of [...of("ACTIVE"), ...of("WAITING")]) expect(device.shareEnc).not.toBeNull();
}
const ROUNDS = 6;
const rounds = async (round: () => Promise<void>) => {
  for (let n = 0; n < ROUNDS; n += 1) {
    if (n > 0) await freshPrivate();
    await round();
  }
};

describe("at the same moment", () => {
  it("many claims: no one-time key is given twice, and everybody gets one", async () => {
    const ben = await setUp(await signIn("ben"), "/devices", 12);
    const askers = [await setUp(await signIn("ana")), await setUp(await signIn("cara")), await setUp(await signIn("dev"))];
    const answers = await Promise.all(Array.from({ length: 15 }, (_, n) => claim(askers[n % 3], ben.device)));
    expect(answers.map((answer) => answer.status)).toEqual(Array(15).fill(200));
    const keys = answers.map((answer) => Object.entries((answer.body.one_time_keys as Record<string, Record<string, Record<string, BuddyPrivateOneTimeKey>>>)[ben.device.user][ben.device.id])[0]);
    const once = keys.filter(([, key]) => !key.fallback).map(([name]) => name);
    expect([once.length, new Set(once).size]).toEqual([12, 12]);
    expect(keys.filter(([, key]) => key.fallback)).toHaveLength(3);
  });

  it("claims that name two devices in different orders all finish", async () => {
    const [ana, cara] = [await setUp(await signIn("ana")), await setUp(await signIn("cara"))];
    const [ben, dev] = [await setUp(await signIn("ben"), "/devices", 10), await setUp(await signIn("dev"), "/devices", 10)];
    const answers = await Promise.all(Array.from({ length: 8 }, (_, n) => (n % 2 ? claim(ana, ben.device, dev.device) : claim(cara, dev.device, ben.device))));
    expect(answers.map((answer) => answer.status)).toEqual(Array(8).fill(200));
    for (const { body } of answers) expect(Object.keys(body.one_time_keys)).toHaveLength(2);
  });

  it("claiming while the device sends new keys: the numbers fit", async () => {
    const [ana, ben] = [await setUp(await signIn("ana")), await setUp(await signIn("ben"), "/devices", 5)];
    const answers = await Promise.all([...Array.from({ length: 4 }, () => claim(ana, ben.device)), ...Array.from({ length: 4 }, () => ask(ben, "post", "/keys/upload", { one_time_keys: ben.device.oneTime(2) }))]);
    expect(answers.map((answer) => answer.status)).toEqual(Array(8).fill(200));
    expect(await tenant.buddyPrivateKey.count({ where: { deviceId: ben.device.id, fallback: false, value: { not: "" } } })).toBe(5 + 8 - 4);
  });

  it("two browsers set up: one is first, the other is refused", () =>
    rounds(async () => {
      const [a, b] = [await signIn("ana"), await signIn("ana")];
      const results = await Promise.all([said(newDevice(a)), said(newDevice(b))]);
      expect(results.sort()).toEqual(["201", "409 BUDDY_PRIVATE_TOO_MANY_DEVICES"]);
      await sound();
    }));

  it("the same browser asks twice: one device, and both get the same half", () =>
    rounds(async () => {
      const at = await signIn("ana");
      const [one, two] = await Promise.all([newDevice(at), newDevice(at)]);
      expect([one.status, two.status]).toEqual([201, 201]);
      expect(two.body).toEqual(one.body);
      expect(await tenant.buddyPrivateDevice.count()).toBe(1);
    }));

  it("the same identity twice is one set-up, and two different ones leave one", () =>
    rounds(async () => {
      const here = await begin(await signIn("ana"));
      const [one, other] = [new FakeIdentity(here.device.user, here.device), new FakeIdentity(here.device.user, here.device)];
      const send = (identity: FakeIdentity) => said(ask(here, "post", "/keys/identity", identity.begin(here.device)));
      const results = await Promise.all([send(one), send(one), send(other)]);
      expect(["200", "409 BUDDY_PRIVATE_KEYS"]).toEqual([...new Set(results)].sort());
      expect(await written("ana")).toEqual(["SET_UP"]);
      expect((await personOf("ana"))!.identityVersion).toBe(1);
      await sound();
    }));

  it("joining while everything starts again: the new start is what counts", () =>
    rounds(async () => {
      const ana = await setUp(await signIn("ana"));
      const [joining, again] = await Promise.all([newDevice(await signIn("ana")), newDevice(ana, "/start-again")]);
      expect(again.status).toBe(201);
      await sound();
      expect((await rowOf(ana.device.id)).state).toBe("REMOVED");
      expect(await personOf("ana")).toMatchObject({ identityKeys: null });
      const open = await tenant.buddyPrivateDevice.findMany({ where: { userId: ids.ana, state: { not: "REMOVED" } }, select: { id: true } });
      // Joined first: it went with all the others. Asked later: there is one that waits already.
      expect(open.map((row) => row.id)).toEqual([again.body.deviceId]);
      expect([201, 409]).toContain(joining.status);
    }));

  it("approving while it is refused: approved and then removed, or refused; never an active device without its half", () =>
    rounds(async () => {
      const ana = await setUp(await signIn("ana"));
      const waiting = await begin(await signIn("ana"));
      const [approved, removed] = await Promise.all([said(approve(ana, waiting)), said(ask(waiting, "delete", `/devices/${waiting.device.id}`))]);
      expect(removed).toBe("204");
      expect(["200", "404 BUDDY_PRIVATE_NOT_FOUND"]).toContain(approved);
      expect((await rowOf(waiting.device.id)).state).toBe("REMOVED");
      expect((await written("ana")).slice(2)).toEqual(approved === "200" ? ["APPROVED", "REMOVED"] : ["REFUSED"]);
      await sound();
    }));

  it("approving while the main device is removed: nobody is active without an identity", () =>
    rounds(async () => {
      const ana = await setUp(await signIn("ana"));
      const waiting = await begin(await signIn("ana"));
      const [approved] = await Promise.all([said(approve(ana, waiting)), said(ask(ana, "delete", `/devices/${ana.device.id}`))]);
      await sound();
      expect((await rowOf(waiting.device.id)).state).toBe(approved === "200" ? "ACTIVE" : "REMOVED");
    }));

  it("two signatures for the identity: both stay", () =>
    rounds(async () => {
      const ana = await setUp(await signIn("ana"));
      const others: Here[] = [await join(ana, await signIn("ana")), await join(ana, await signIn("ana"))];
      const results = await Promise.all(others.map((here) => said(ask(here, "post", "/keys/signatures", accept(ana.identity.keys.master_key, here.device)))));
      expect(results).toEqual(["200", "200"]);
      const { signatures } = (await identityOf("ana")).master_key;
      for (const here of others) expect(signatures[ana.device.user]).toHaveProperty(`ed25519:${here.device.id}`);
    }));
});

describe("somebody resets the password meanwhile", () => {
  /** What a reset does (step 9): the account, its sessions, its devices, all in one. `during` runs while its lock is held. */
  const reset = async (during: () => Promise<unknown>, sessions = true) => {
    const passwordHash = await hashPassword("another password altogether");
    let begun: Promise<unknown> = Promise.resolve();
    await tenant.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT id FROM \`User\` WHERE id = ${ids.ana} FOR UPDATE`;
        begun = during();
        // Long enough to check a password, and to come to the lock.
        await new Promise((resolve) => setTimeout(resolve, 1_500));
        await tx.user.update({ where: { id: ids.ana }, data: { passwordHash }, select: { id: true } });
        if (sessions) await tx.session.updateMany({ where: { userId: ids.ana }, data: { revokedAt: new Date() } });
        await endPrivateDevices(tx, ids.ana, "RESET");
      },
      { timeout: 10_000 }
    );
    return begun;
  };
  const open = () => tenant.buddyPrivateDevice.count({ where: { userId: ids.ana, state: { not: "REMOVED" } } });

  it.each(["/devices", "/start-again"])("a request to %s that was proved with the old password makes no device after it", async (path) => {
    const at = await signIn("ana");
    expect(await reset(() => said(newDevice(at, path)))).toMatch(/^401 /);
    expect(await open()).toBe(0);
  });
  it("not even when the session was left as it was", async () => {
    const at = await signIn("ana");
    expect(await reset(() => said(newDevice(at)), false)).toBe("403 BUDDY_PRIVATE_SIGN_IN_AGAIN");
    expect(await open()).toBe(0);
  });
  it("a set-up that was half done is over: its identity comes too late", async () => {
    const here = await begin(await signIn("ana"));
    const identity = new FakeIdentity(here.device.user, here.device);
    expect(await reset(() => said(ask(here, "post", "/keys/identity", identity.begin(here.device))))).toMatch(/^401 /);
    expect(await open()).toBe(0);
    expect(await personOf("ana")).toMatchObject({ identityKeys: null });
    await sound();
  });
  it("an approval comes too late as well, and so does the server's half", async () => {
    const ana = await setUp(await signIn("ana"));
    const waiting = await begin(await signIn("ana"));
    const answers = (await reset(() => Promise.all([said(approve(ana, waiting)), said(ask(ana, "post", "/devices/here/share", {}))]))) as string[];
    for (const answer of answers) expect(answer).toMatch(/^401 /);
    expect(await open()).toBe(0);
    await sound();
  });
  it("and a set-up that came first is ended by it", () =>
    rounds(async () => {
      const at = await signIn("ana");
      await Promise.all([
        said(newDevice(at)),
        tenant.$transaction(async (tx) => {
          await tx.$queryRaw`SELECT id FROM \`User\` WHERE id = ${ids.ana} FOR UPDATE`;
          await tx.session.updateMany({ where: { userId: ids.ana }, data: { revokedAt: new Date() } });
          await endPrivateDevices(tx, ids.ana, "RESET");
        })
      ]);
      expect(await open()).toBe(0);
    }));
});
