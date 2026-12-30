/**
 * Private chat when access ends (services/buddy/private/end.ts): a sign-in that somebody else reset, and an account that was closed. Over the real routes, each of them, with made-up
 * keys. No mail can leave: nodemailer is a fake here. That every such place is among these: tests/unit/sign-in-writes.test.ts.
 *
 * WHAT IS PROVEN HERE is the server's part: the old browser gets no half of the key any more, and nothing waits for it. That its stores then stay shut is a test of the browser.
 */
import { randomUUID } from "node:crypto";
import express from "express";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const mail = vi.hoisted(() => {
  Object.assign(process.env, { SMTP_HOST: "mail.invalid", SMTP_PORT: "1", SMTP_USER: "nobody@example.test", SMTP_PASS: "none" });
  return { sent: [] as { subject: string }[] };
});
vi.mock("../../src/utils/run-in-background.js", () => import("../helpers/background.js"));
vi.mock("nodemailer", () => {
  const createTransport = () => ({ verify: async () => true, close: () => undefined, sendMail: async (message: { subject: string }) => (mail.sent.push(message), { messageId: "fake", response: "250 fake" }) });
  return { default: { createTransport }, createTransport };
});
/** The last step of ending somebody's devices, after all the rows of the reset and of the devices, fails while `now` is set. */
const fails = vi.hoisted(() => ({ now: false }));
vi.mock("../../src/services/buddy/private/events.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../src/services/buddy/private/events.js")>();
  return {
    ...real,
    noteChanges: async (...args: Parameters<typeof real.noteChanges>) => {
      await real.noteChanges(...args);
      if (fails.now) throw new Error("made to fail");
    }
  };
});
// Who works at the platform's console. Everything after that question is real.
vi.mock("../../src/middleware/platform-admin-auth.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  requirePlatformAdmin: (req: express.Request, _res: express.Response, next: express.NextFunction) => {
    req.platformAdmin = { id: "console-1", name: "Ops", email: "ops@example.test", role: "SUPPORT" } as never;
    next();
  }
}));

import { platformAdminRouter } from "../../src/controllers/platform-admin.controller.js";
import { scimRouter } from "../../src/controllers/scim.controller.js";
import { userRouter } from "../../src/controllers/user.controller.js";
import { errorHandler } from "../../src/middleware/error.js";
import { resetPassword } from "../../src/services/auth.service.js";
import { listenForCommits } from "../../src/services/buddy/live/bus.js";
import { runHrExitDeactivation } from "../../src/services/hr-offboarding/exit-deactivation.js";
import { hrExitOpenKey } from "../../src/services/hr-offboarding/exit-access.js";
import { issueResetToken } from "../../src/services/reset-token.service.js";
import { revokeUserAccess } from "../../src/services/user-access.service.js";
import { encryptSecret } from "../../src/utils/encryption.js";
import { signAccessToken } from "../../src/utils/security.js";
import { backgroundDone } from "../helpers/background.js";
import { app, contact, ids, inOrg, lastEvent, ORG, setAccount, setStatus, settings, tenant, type Method, type Who } from "../helpers/buddy-world.js";
import { ask, begin, claim, closePrivateWorld, eventsOf, freshPrivate, inbox, join, message, openChat, openPrivateWorld, personOf, post, queried, rowOf, said, sendTo, setUp, signIn, written, type Browser, type Here, type Person } from "../helpers/private-world.js";

app.use("/api/users", userRouter);
app.use("/api/platform-admin", platformAdminRouter);
app.use("/api/scim", scimRouter);
app.use(errorHandler);

const DAY = 86_400_000;
const SCIM = "scim-token-of-this-test";
const users = (at: Browser, method: Method, path: string, body: object = {}) => request(app)[method](`/api/users${path}`).set({ Authorization: `Bearer ${signAccessToken(ids[at.who], at.session, ORG)}` }).send(body);
const scim = (method: Method, who: Who, body: object = {}) => request(app)[method](`/api/scim/${ORG}/v2/Users/${ids[who]}`).set({ Authorization: `Bearer ${SCIM}` }).send(body);
const share = (at: Browser) => said(ask(at, "post", "/devices/here/share", {}));
const live = (who: Who) => tenant.session.count({ where: { userId: ids[who], revokedAt: null } });

let mails = {} as Record<Who, string>;
beforeAll(async () => {
  await openPrivateWorld();
  mails = Object.fromEntries(await Promise.all(Object.entries(ids).map(async ([who, id]) => [who, (await tenant.user.findUniqueOrThrow({ where: { id }, select: { email: true } })).email]))) as Record<Who, string>;
  await tenant.scimSettings.upsert({ where: { id: "global" }, create: { id: "global", isEnabled: true, encryptedToken: encryptSecret(SCIM) }, update: { isEnabled: true, encryptedToken: encryptSecret(SCIM) } });
}, 120_000);
let admin: Browser;
beforeEach(async () => {
  await freshPrivate();
  for (const [who, email] of Object.entries(mails)) await tenant.user.update({ where: { id: ids[who as Who] }, data: { email, signInResetByOtherAt: null }, select: { id: true } });
  await backgroundDone();
  mail.sent.length = 0;
  admin = await signIn("sup");
});
afterAll(async () => {
  await backgroundDone();
  await tenant.scimSettings.deleteMany({});
  await closePrivateWorld();
});

/** Somebody with a main device, one more and one that waits, who writes with ben, who has written to them. */
interface World {
  main: Person;
  phone: Here;
  waiting: Here;
  ben: Person;
  chatId: number;
}
async function worldOf(who: Who): Promise<World> {
  const main = await setUp(await signIn(who));
  const [phone, ben] = [await join(main, await signIn(who)), await setUp(await signIn("ben"))];
  const waiting = await begin(await signIn(who));
  const chatId = await openChat(ben, who);
  await sendTo(ben, chatId, [main, phone]);
  expect(await share(main)).toBe("200");
  return { main, phone, waiting, ben, chatId };
}
const devicesOf = ({ main, phone, waiting }: World) => [main, phone, waiting];
const idsOf = (world: World) => devicesOf(world).map(({ device }) => device.id);

/** What the old browsers can do now, also after the person signed in there again: nothing. */
async function allEnded(who: Who, world: World, why: "RESET" | "LEFT") {
  for (const id of idsOf(world)) expect(await rowOf(id)).toMatchObject({ state: "REMOVED", removedWhy: why, shareEnc: null, deviceKeys: null, main: false });
  const deviceId = { in: idsOf(world) };
  expect([await tenant.buddyPrivateKey.count({ where: { deviceId } }), await tenant.buddyPrivateItem.count({ where: { deviceId } })]).toEqual([0, 0]);
  expect(await personOf(who)).toMatchObject({ identityKeys: null, identityVersion: 2 });
  await tenant.user.update({ where: { id: ids[who] }, data: { status: "ACTIVE", deletedAt: null, mustChangePassword: false }, select: { id: true } });
  for (const old of devicesOf(world)) expect(await share(await signIn(who, { browser: old.browser }))).toBe("409 BUDDY_PRIVATE_NO_DEVICE");
  // Whoever wrote with them keeps theirs, is told, and can't send to a device that is gone.
  expect(await share(world.ben)).toBe("200");
  expect((await eventsOf(world.ben, who)).events.filter((event) => event.what === "REMOVED")).toHaveLength(2);
  expect(await said(post(world.ben, world.chatId, message(world.ben, [world.main, world.phone])))).toBe("409 BUDDY_PRIVATE_DEVICES");
}
async function allKept(world: World) {
  expect((await Promise.all(devicesOf(world).map(({ device }) => rowOf(device.id)))).map((row) => row.state)).toEqual(["ACTIVE", "ACTIVE", "WAITING"]);
  expect(await tenant.buddyPrivateItem.count({ where: { deviceId: { in: idsOf(world) } } })).toBe(2);
}

/* ---------- The four places of a reset ---------- */

type Reset = (who: Who) => Promise<{ status: number; body: any }>;
const byConsole: Reset = async () => request(app).post(`/api/platform-admin/organizations/${ORG}/reset-admin-password`).set("X-Platform-Reason", "Ticket 4192: nobody there can sign in").send({ email: mails.sup });
const RESETS: [string, Who, Reset][] = [
  ["one person's password", "ana", (who) => users(admin, "post", `/${ids[who]}/reset-password`)],
  ["the password of several", "ana", (who) => users(admin, "post", "/bulk-action", { action: "RESET_PASSWORD", userIds: [ids[who]] })],
  ["the sign-in address", "ana", (who) => users(admin, "patch", `/${ids[who]}`, { email: `new-${randomUUID()}@integration.test` })],
  ["the password, from the platform's console", "sup", byConsole]
];

describe("somebody else changed how a person signs in", () => {
  it.each(RESETS)("%s: every device ends with it, and the old browsers get nothing any more", async (what, who, reset) => {
    const world = await worldOf(who);
    const [after, commits] = [await lastEvent(), [] as string[]];
    listenForCommits((orgId) => commits.push(orgId));
    try {
      expect((await reset(who)).status).toBe(200);
    } finally {
      listenForCommits(null);
    }
    // At once, before anybody signs in again. A new address alone ends no session.
    const staysSignedIn = what === "the sign-in address";
    expect(await share(world.main)).toMatch(staysSignedIn ? /^409 BUDDY_PRIVATE_NO_DEVICE$/ : /^401/);
    if (!staysSignedIn) expect(await live(who)).toBe(0);
    const told = await tenant.buddyEvent.findMany({ where: { id: { gt: after }, kind: "private" }, select: { userId: true, chatId: true, seq: true } });
    expect(new Set(told.map((row) => row.userId))).toEqual(new Set([ids[who], ids.ben]));
    for (const row of told) expect([row.chatId, row.seq]).toEqual([0, null]);
    expect(commits).toContain(ORG);
    await allEnded(who, world, "RESET");
  });
  it.each(RESETS)("%s: when the devices can't be ended, nothing of the reset happens", async (_what, who, reset) => {
    const world = await worldOf(who);
    const before = await tenant.user.findUniqueOrThrow({ where: { id: ids[who] }, select: { passwordHash: true, email: true, mustChangePassword: true, signInResetByOtherAt: true } });
    const sessions = await live(who);
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    fails.now = true;
    try {
      const { status, body } = await reset(who);
      // Several at once: this person is named as skipped.
      if (status === 200) expect(body.skipped).toHaveLength(1);
      else expect(status).toBeGreaterThanOrEqual(500);
    } finally {
      fails.now = false;
    }
    expect(await tenant.user.findUniqueOrThrow({ where: { id: ids[who] }, select: { passwordHash: true, email: true, mustChangePassword: true, signInResetByOtherAt: true } })).toEqual(before);
    expect([await live(who), await tenant.signInChange.count({ where: { ofId: ids[who] } })]).toEqual([sessions, 0]);
    await allKept(world);
    expect(await share(world.main)).toBe("200");
  });
  it.each(RESETS)("%s: of somebody who never set it up, nothing about Private chat is written", async (_what, who, reset) => {
    const [after, commits] = [await lastEvent(), [] as string[]];
    await settings();
    listenForCommits((orgId) => commits.push(orgId));
    try {
      expect((await reset(who)).status).toBe(200);
    } finally {
      listenForCommits(null);
    }
    expect([await personOf(who), await tenant.buddyPrivateEvent.count(), await tenant.buddyEvent.count({ where: { id: { gt: after } } }), commits]).toEqual([null, 0, 0, []]);
  });
  it("also while Private chat is switched off: the devices are still there, so they end", async () => {
    const world = await worldOf("ana");
    await settings({ privateChats: false });
    await users(admin, "post", `/${ids.ana}/reset-password`).expect(200);
    await settings({ privateChats: true });
    await allEnded("ana", world, "RESET");
  });
  it("whoever was blocked by this person is told nothing, before and after", async () => {
    const world = await worldOf("ana");
    const cara = await setUp(await signIn("cara"));
    await openChat(cara, "ana");
    await contact("ana", "cara", "BLOCK").expect(200);
    const [seen, after] = [await eventsOf(cara, "ana"), await lastEvent()];
    await users(admin, "post", `/${ids.ana}/reset-password`).expect(200);
    expect(await tenant.buddyEvent.count({ where: { id: { gt: after }, userId: ids.cara } })).toBe(0);
    expect(await eventsOf(cara, "ana")).toEqual(seen);
    // As somebody who never set it up.
    expect(await queried(cara, "ana")).toMatchObject({ device_keys: {} });
    expect((await claim(cara, world.main.device)).body.one_time_keys ?? {}).toEqual({});
    expect((await eventsOf(world.ben, "ana")).events.some((event) => event.what === "REMOVED")).toBe(true);
  });
  it("whoever sets it up afterwards has started again, for everybody", async () => {
    const world = await worldOf("ana");
    await users(admin, "post", `/${ids.ana}/reset-password`).expect(200);
    await tenant.user.update({ where: { id: ids.ana }, data: { mustChangePassword: false, passwordHash: (await tenant.user.findUniqueOrThrow({ where: { id: ids.ben }, select: { passwordHash: true } })).passwordHash }, select: { id: true } });
    const again = await setUp(await signIn("ana", { browser: world.main.browser }));
    expect(again.share).not.toBe(world.main.share);
    expect((await inbox(again)).items).toEqual([]);
    expect((await eventsOf(world.ben, "ana")).events[1].what).toBe("STARTED_AGAIN");
  });
});

/* ---------- What does not end them ---------- */

describe("the devices stay", () => {
  it("when the person uses Forgot password themselves; the old session gives nothing, and signing in there again does", async () => {
    const world = await worldOf("ana");
    const token = await inOrg(() => issueResetToken(ids.ana, DAY));
    await inOrg(() => resetPassword(token, "Chosen with the link 41!"));
    await allKept(world);
    expect(await share(world.main)).toMatch(/^401/);
    expect(await share(await signIn("ana", { browser: world.main.browser }))).toBe("200");
  });
  it.each<[string, (sup: Person) => ReturnType<typeof users>]>([
    ["password", (sup) => users(sup, "post", `/${ids.sup}/reset-password`)],
    ["address", (sup) => users(sup, "patch", `/${ids.sup}`, { email: `own-${randomUUID()}@integration.test` })]
  ])("when an administrator changes their own %s", async (_what, change) => {
    const sup = await setUp(admin);
    await change(sup).expect(200);
    await tenant.user.update({ where: { id: ids.sup }, data: { mustChangePassword: false }, select: { id: true } });
    expect(await share(await signIn("sup", { browser: sup.browser }))).toBe("200");
  });
  it("when an edit changes nothing about the sign-in, also with the same address in other letters", async () => {
    const world = await worldOf("ana");
    await users(admin, "patch", `/${ids.ana}`, { designation: "Baker", email: mails.ana.toUpperCase() }).expect(200);
    await allKept(world);
    expect(await share(world.main)).toBe("200");
  });
  it("when somebody is signed out everywhere: they sign in again and go on", async () => {
    const world = await worldOf("ana");
    await users(admin, "post", "/bulk-action", { action: "FORCE_LOGOUT", userIds: [ids.ana] }).expect(200);
    await allKept(world);
    expect(await share(world.main)).toMatch(/^401/);
    expect(await share(await signIn("ana", { browser: world.main.browser }))).toBe("200");
  });
  it("when the account becomes External, but it opens nothing until that is changed back", async () => {
    const world = await worldOf("ana");
    await setAccount("ana", "EXTERNAL");
    expect(await share(world.main)).toBe("404 BUDDY_PRIVATE_NOT_FOUND");
    expect(await said(post(world.ben, world.chatId, message(world.ben, [world.main, world.phone])))).toBe("403 BUDDY_PRIVATE_BLOCKED");
    await allKept(world);
    await setAccount("ana", "EMPLOYEE");
    expect(await share(world.main)).toBe("200");
  });
});

/* ---------- Leaving ---------- */

const leaves = async (who: Who) => {
  const exit = await tenant.hrExit.create({ data: { userId: ids[who], type: "TERMINATION", status: "ACCEPTED", openKey: hrExitOpenKey(ids[who]), submittedOn: new Date(Date.now() - 30 * DAY), submittedById: ids[who], proposedLastDay: new Date(Date.now() - 3 * DAY), lastWorkingDate: new Date(Date.now() - 3 * DAY), acceptedAt: new Date(), acceptedById: ids[who] }, select: { id: true } });
  await inOrg(() => runHrExitDeactivation());
  await tenant.hrExit.delete({ where: { id: exit.id } });
  return { status: 200 };
};
const LEAVING: [string, (who: Who) => Promise<{ status: number }>][] = [
  ["is made inactive in their profile", (who) => users(admin, "patch", `/${ids[who]}`, { status: "INACTIVE" })],
  ["waits to be verified again", (who) => users(admin, "patch", `/${ids[who]}`, { status: "PENDING_VERIFICATION" })],
  ["is made inactive with others", (who) => users(admin, "post", "/bulk-action", { action: "DEACTIVATE", userIds: [ids[who]] })],
  ["is deleted", (who) => users(admin, "delete", `/${ids[who]}`)],
  ["is deleted with others", (who) => users(admin, "post", "/bulk-action", { action: "DELETE", userIds: [ids[who]] })],
  ["is switched off by the directory", (who) => scim("patch", who, { Operations: [{ op: "replace", path: "active", value: false }] })],
  ["is deleted by the directory", (who) => scim("delete", who)],
  ["has worked their last day", leaves]
];

describe("somebody whose account ends", () => {
  it.each(LEAVING)("%s: every device ends, and the other person keeps theirs in a closed chat", async (_what, leave) => {
    const world = await worldOf("ana");
    expect((await leave("ana")).status).toBeLessThan(300);
    expect((await tenant.user.findUniqueOrThrow({ where: { id: ids.ana }, select: { status: true } })).status).not.toBe("ACTIVE");
    expect(await share(world.main)).toMatch(/^401/);
    expect(await said(post(world.ben, world.chatId, message(world.ben, [world.main, world.phone])))).toBe("403 BUDDY_PRIVATE_BLOCKED");
    await allEnded("ana", world, "LEFT");
  });
  it("one that could not be ended then is ended before the account comes back", async () => {
    const world = await worldOf("ana");
    await setStatus("ana", "INACTIVE");
    await allKept(world);
    await users(admin, "patch", `/${ids.ana}`, { status: "ACTIVE" }).expect(200);
    await allEnded("ana", world, "LEFT");
  });
  it("a second time changes nothing, and nothing is written for somebody who never set it up", async () => {
    await worldOf("ana");
    await inOrg(() => revokeUserAccess(ids.ana, "admin"));
    const [events, after] = [await written("ana"), await lastEvent()];
    await inOrg(() => revokeUserAccess(ids.ana, "admin"));
    await inOrg(() => revokeUserAccess(ids.zed, "admin"));
    expect([await written("ana"), await personOf("zed"), await tenant.buddyEvent.count({ where: { id: { gt: after } } })]).toEqual([events, null, 0]);
  });
});
