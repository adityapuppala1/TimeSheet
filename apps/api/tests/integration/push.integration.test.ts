/** Push notifications against the real tables and a push service of our own: who gets one, and when it ends (services/push/). Nothing leaves this machine. */
import { randomUUID } from "node:crypto";
import type { PushView } from "@timesheet/shared";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { controlPrisma } from "../../src/config/control-prisma.js";
import { env } from "../../src/config/env.js";
import { tenantContext } from "../../src/config/tenant-context.js";
import { authRouter } from "../../src/controllers/auth.controller.js";
import { changes, pushRouter } from "../../src/controllers/push.controller.js";
import { errorHandler } from "../../src/middleware/error.js";
import { forgetMfaPolicy } from "../../src/services/mfa.service.js";
import { changePassword, endSessions } from "../../src/services/auth.service.js";
import { forgetHours } from "../../src/services/buddy/notices/hours.js";
import { dispatchInAppToMany, dispatchNotification } from "../../src/services/notify.service.js";
import { cleanDevices } from "../../src/services/push/clean.js";
import { endPushOfOthersHere } from "../../src/services/push/end.js";
import { setPushListener } from "../../src/services/push/hook.js";
import { forgetPushKeys } from "../../src/services/push/keys.js";
import { forgetPushLine, lookFirst, pushLineEmpty, restFor, sendNews } from "../../src/services/push/outbox.js";
import { changePushChoices, forgetPushSwitch } from "../../src/services/push/settings.js";
import { PUSH_EXPORT_HR_NOTE, pushForExport } from "../../src/services/push/subject-record.js";
import { forgetPushWorkspaces } from "../../src/services/push/who.js";
import { revokeUserAccess } from "../../src/services/user-access.service.js";
import { hashPassword, signAccessToken } from "../../src/utils/security.js";
import { app, call, closeWorld, contact, denyRole, direct, freshChats, group, ids, inOrg, openWorld, ORG, putInPlan, sent, settings, setStatus, tenant, type Method, type Who } from "../helpers/buddy-world.js";
import { FakePushService, type FakeBrowser } from "../helpers/push-service.js";

const KEY = "1c5f0e7a9b3d8246f1e0d9c8b7a6958473625140f9e8d7c6b5a4938271605f4e";
const DAY = 24 * 3_600_000;
const service = new FakePushService();
const before = { WEB_PUSH_PRIVATE_KEY: env.WEB_PUSH_PRIVATE_KEY, WEB_PUSH_CONTACT: env.WEB_PUSH_CONTACT, WEB_PUSH_TEST_ORIGIN: env.WEB_PUSH_TEST_ORIGIN, SESSION_IDLE_TIMEOUT_MINUTES: env.SESSION_IDLE_TIMEOUT_MINUTES };
const withKey = (key: string | undefined) => {
  Object.assign(env, { WEB_PUSH_PRIVATE_KEY: key, WEB_PUSH_CONTACT: "mailto:it@example.com" });
  forgetPushKeys();
};

app.use("/api/push", pushRouter);
app.use("/api/auth", authRouter);
app.use(errorHandler);

const UA = "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36";
const signIn = async (who: Who, over: object = {}): Promise<string> => (await tenant.session.create({ data: { userId: ids[who], refreshHash: "none", expiresAt: new Date(Date.now() + DAY), lastSeenAt: new Date(), ...over }, select: { id: true } })).id;
const push = (who: Who, session: string | undefined, method: Method, path: string, body?: object) => {
  const asked = request(app)[method](`/api/push${path}`).set({ Authorization: `Bearer ${signAccessToken(ids[who], session as string, ORG)}`, "User-Agent": UA });
  return body === undefined ? asked : asked.send(body);
};
interface Device {
  id: string;
  session: string;
  browser: FakeBrowser;
}
async function device(who: Who, over: object = {}): Promise<Device> {
  const [session, browser] = [await signIn(who, over), service.browser()];
  const { body } = await push(who, session, "post", "/devices", browser.subscription).expect(201);
  return { id: body.id, session, browser };
}
const view = async (who: Who, session: string): Promise<PushView> => (await push(who, session, "get", "/").expect(200)).body;
const choose = (who: Who, session: string, body: object) => push(who, session, "put", "/choices", body).expect(200);
/** What this device was told, once everything is sent. */
const told = async ({ browser }: Device) => {
  await pushLineEmpty();
  return service.take(browser);
};
const assigned = (who: Who) => inOrg(() => dispatchNotification({ userId: ids[who], category: "ticket.assigned", title: "TS-41 Salary export is broken", body: "Assigned by Ana", link: "/app/tickets/abc" }));
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const arrivals = (n: number) => vi.waitFor(() => expect(service.arrived.length).toBeGreaterThanOrEqual(n), { timeout: 5_000, interval: 5 });
const notices = (who: Who, n: number, prefix: string) => sendNews({ kind: "notices", category: "ticket.assigned", notices: [{ id: `${prefix}-${n}`, userId: ids[who] }] });
const mention = (from: Who, chatId: number, who: Who) => call(from, "post", `/chats/${chatId}/messages`, { clientId: randomUUID(), html: `<p><span data-mention-id="${ids[who]}" data-mention-label="x">@x</span> hello</p>` }).expect(201);
const requireMfa = async (on: boolean) => {
  await controlPrisma.orgAuthMethod.upsert({ where: { organizationId: ORG }, create: { organizationId: ORG, requireMfa: on }, update: { requireMfa: on } });
  forgetMfaPolicy(ORG);
};
const always = (who: Who, session: string) => choose(who, session, { outsideHours: "SEND" });

beforeAll(async () => {
  await openWorld();
  await service.start();
  Object.assign(env, { WEB_PUSH_TEST_ORIGIN: service.origin });
  lookFirst(20);
  setPushListener(sendNews);
});
beforeEach(async () => {
  Object.assign(env, { SESSION_IDLE_TIMEOUT_MINUTES: 0 });
  withKey(KEY);
  forgetPushLine();
  lookFirst(20);
  restFor(30_000);
  await freshChats();
  await settings({ quietHours: "SEND" });
  await tenant.pushDevice.deleteMany({});
  await tenant.pushPersonChoice.deleteMany({});
  await tenant.pushSettings.upsert({ where: { id: "global" }, create: { enabled: true }, update: { enabled: true } });
  await tenant.session.deleteMany({ where: { userId: { in: Object.values(ids) } } });
  await tenant.user.updateMany({ where: { id: { in: Object.values(ids) } }, data: { mustChangePassword: false, mfaEnabled: false } });
  forgetPushSwitch();
  forgetPushWorkspaces();
  forgetHours();
  for (const id of Object.values(ids)) changes.resetKey(`push-changes:${ORG}:${id}`);
  service.arrived.length = 0;
  service.answers.length = 0;
});
afterAll(async () => {
  setPushListener(null);
  Object.assign(env, before);
  forgetPushKeys();
  await tenant.pushDevice.deleteMany({});
  await tenant.pushPersonChoice.deleteMany({});
  await tenant.pushSettings.deleteMany({});
  await tenant.session.deleteMany({ where: { userId: { in: Object.values(ids) } } });
  await service.stop();
  await closeWorld();
});

describe("switching it on", () => {
  it("is off for a new workspace, and nobody can add a device then", async () => {
    await tenant.pushSettings.deleteMany({});
    const session = await signIn("ben");
    expect(await view("ben", session)).toMatchObject({ reason: "OFF", publicKey: null, devices: [], choices: { showNames: false, outsideHours: "HOLD" } });
    expect((await push("ben", session, "post", "/devices", service.browser().subscription).expect(409)).body.code).toBe("PUSH_OFF");
    await push("ben", session, "put", "/settings", { enabled: true }).expect(403);
    await push("ben", session, "get", "/settings").expect(403);
    const admin = await signIn("sup");
    expect((await push("sup", admin, "put", "/settings", { enabled: true }).expect(200)).body).toMatchObject({ enabled: true, server: { ready: true, problem: null } });
    expect(await view("ben", session)).toMatchObject({ reason: null, publicKey: expect.stringMatching(/^[\w-]{87}$/) });
    await request(app).get("/api/push").expect(401);
  });
  it("without a key on the server it says so, sends nothing, and can still be switched off", async () => {
    const ben = await device("ben");
    withKey(undefined);
    const admin = await signIn("sup");
    const { body } = await push("sup", admin, "get", "/settings").expect(200);
    expect(body.server).toMatchObject({ ready: false, problem: expect.stringContaining("WEB_PUSH_PRIVATE_KEY") });
    expect((await push("sup", admin, "put", "/settings", { enabled: true }).expect(409)).body.code).toBe("PUSH_NO_KEY");
    await push("sup", admin, "put", "/settings", { enabled: false }).expect(200);
    expect((await view("ben", ben.session)).reason).toBe("SERVER");
    await assigned("ben");
    expect(await told(ben)).toEqual([]);
  });
});

describe("a sign-in that ends with the browser", () => {
  it("can't switch them on, and the screen is told so and how long an unused sign-in lasts", async () => {
    const short = await signIn("ben", { rememberMe: false, authMethod: "PASSWORD" });
    Object.assign(env, { SESSION_IDLE_TIMEOUT_MINUTES: 480 });
    expect(await view("ben", short)).toMatchObject({ endsWithBrowser: true, idleMinutes: 480 });
    expect((await push("ben", short, "post", "/devices", service.browser().subscription).expect(409)).body.code).toBe("PUSH_SESSION_SHORT");
    expect(await tenant.pushDevice.count()).toBe(0);
    // Ticked, and SSO, which has no such box.
    for (const rememberMe of [true, null]) expect(await view("ben", (await device("ben", { rememberMe })).session)).toMatchObject({ endsWithBrowser: false });
  });
  /** The same browser signed in again without the box: the session is used again (auth.service.ts, establishSession). */
  const fromBefore = async () => {
    const ben = await device("ben", { rememberMe: true });
    await always("ben", ben.session);
    await tenant.session.update({ where: { id: ben.session }, data: { rememberMe: false }, select: { id: true } });
    return ben;
  };
  it("gets nothing on a device from before", async () => {
    const ben = await fromBefore();
    await assigned("ben");
    expect(await told(ben)).toEqual([]);
  });
  it("such a device goes at night", async () => {
    await fromBefore();
    expect(await inOrg(() => cleanDevices())).toBe(1);
  });
  it("and ends in the browser when the app opens", async () => {
    const ben = await fromBefore();
    expect((await push("ben", ben.session, "post", "/devices/check", { endpoint: ben.browser.endpoint }).expect(200)).body).toEqual({ state: "OFF", id: null });
    expect(await tenant.pushDevice.count()).toBe(0);
  });
});

describe("a device", () => {
  it("is named, sealed in the database, and its address is never answered", async () => {
    const ben = await device("ben");
    const { devices } = await view("ben", ben.session);
    expect(devices).toEqual([{ id: ben.id, name: "Chrome on Android 14", addedAt: expect.any(String), lastSentAt: null, here: true }]);
    const [row] = await tenant.$queryRawUnsafe<{ addressEnc: string }[]>("SELECT * FROM `PushDevice`");
    expect(JSON.stringify(row)).not.toContain(new URL(ben.browser.endpoint).pathname.slice(1));
    expect(JSON.stringify(row)).not.toContain(ben.browser.subscription.keys.auth);
    expect(await tenant.pushDevice.findFirst()).not.toHaveProperty("addressEnc");
  });
  it("is refused with an inside or unknown address, or with keys no browser gives", async () => {
    const [session, { keys }] = [await signIn("ben"), service.browser().subscription];
    // eslint-disable-next-line sonarjs/no-clear-text-protocols -- addresses the server must refuse; nothing is called
    for (const endpoint of ["http://169.254.169.254/latest", "https://localhost/x", "https://example.com/x", "https://fcm.googleapis.com:1/x"]) expect((await push("ben", session, "post", "/devices", { endpoint, keys }).expect(422)).body.code).toBe("PUSH_SERVICE_UNKNOWN");
    expect((await push("ben", session, "post", "/devices", { endpoint: `${service.origin}/x`, keys: { ...keys, p256dh: "AAAA" } }).expect(422)).body.code).toBe("PUSH_KEYS_INVALID");
    expect((await push("ben", undefined, "post", "/devices", service.browser().subscription).expect(409)).body.code).toBe("PUSH_NO_SESSION");
    expect(await tenant.pushDevice.count()).toBe(0);
  });
  it("can only be removed and tried by its owner", async () => {
    const ben = await device("ben");
    const cara = await signIn("cara");
    await push("cara", cara, "delete", `/devices/${ben.id}`).expect(404);
    await push("cara", cara, "post", `/devices/${ben.id}/test`).expect(404);
    await push("ben", ben.session, "post", `/devices/${ben.id}/test`).expect(204);
    expect(await told(ben)).toEqual([{ d: ben.id, title: "Buddy Chats Test", body: "Notifications work on this device.", url: "/app/profile?tab=account#devices", tag: "trial" }]);
    await push("ben", ben.session, "delete", `/devices/${ben.id}`).expect(204);
    await assigned("ben");
    expect(await told(ben)).toEqual([]);
  });
  it("can't be tried while the workspace has them switched off", async () => {
    const ben = await device("ben");
    await push("sup", await signIn("sup"), "put", "/settings", { enabled: false }).expect(200);
    expect((await push("ben", ben.session, "post", `/devices/${ben.id}/test`).expect(409)).body.code).toBe("PUSH_OFF");
    expect(await told(ben)).toEqual([]);
  });
  it("gets nothing once its address is not on the list any more: asked again at every sending", async () => {
    const ben = await device("ben");
    await always("ben", ben.session);
    Object.assign(env, { WEB_PUSH_TEST_ORIGIN: "http://127.0.0.1:1" });
    try {
      await assigned("ben");
      expect(await told(ben)).toEqual([]);
      expect((await tenant.pushDevice.findUniqueOrThrow({ where: { id: ben.id } })).failingSince).not.toBeNull();
    } finally {
      Object.assign(env, { WEB_PUSH_TEST_ORIGIN: service.origin });
    }
  });
  it("rings at most twenty times in five minutes, another one is not held back by it", async () => {
    const [ben, cara] = [await device("ben"), await device("cara")];
    await always("ben", ben.session);
    await always("cara", cara.session);
    await inOrg(async () => {
      for (let i = 0; i < 25; i += 1) notices("ben", i, "n");
      notices("cara", 0, "c");
    });
    expect(await told(ben)).toHaveLength(20);
    expect(await told(cara)).toHaveLength(1);
  });
  it("is one of ten: the one used longest ago gives way", async () => {
    for (let i = 0; i < 10; i += 1) await tenant.pushDevice.create({ data: { userId: ids.ben, sessionId: await signIn("ben"), endpointHash: `${i}`, addressEnc: "x", keyId: "k", name: `Old ${i}`, createdAt: new Date(Date.now() - (i + 1) * DAY) } });
    await device("ben");
    const left = (await tenant.pushDevice.findMany({ select: { name: true } })).map((d) => d.name);
    expect(left).toHaveLength(10);
    expect(left).toContain("Chrome on Android 14");
    expect(left).not.toContain("Old 9");
  });
});

describe("what arrives", () => {
  it("for a notification: that there is news, and the way to it", async () => {
    const ben = await device("ben");
    await always("ben", ben.session);
    await assigned("ben");
    const [message] = await told(ben);
    const row = await tenant.notification.findFirstOrThrow({ where: { userId: ids.ben }, orderBy: { createdAt: "desc" } });
    expect(message).toEqual({ d: ben.id, title: "Buddy Chats Test", body: "There is news about your work.", url: `/app/open/${row.id}`, tag: `notice-${row.id}` });
    expect((await view("ben", ben.session)).devices[0].lastSentAt).not.toBeNull();
  });
  it("for a company policy its kind and never its title, and to many at once each their own", async () => {
    const [ben, cara] = [await device("ben"), await device("cara")];
    await always("ben", ben.session);
    await always("cara", cara.session);
    await inOrg(() => dispatchInAppToMany({ userIds: [ids.ben, ids.cara], category: "hr.policy_published", title: "Read the new sick leave policy", body: "Soon", link: "/app/hr" }));
    await pushLineEmpty();
    const [one, two] = [(await told(ben))[0], (await told(cara))[0]];
    expect([one.body, two.body]).toEqual(["A company policy to read", "A company policy to read"]);
    for (const [message, who] of [[one, "ben"], [two, "cara"]] as const) expect(await tenant.notification.count({ where: { id: message.url.replace("/app/open/", ""), userId: ids[who] } })).toBe(1);
  });
  it("carries the headers of RFC 8030 and 8292, and always as many bytes", async () => {
    const ben = await device("ben");
    await always("ben", ben.session);
    await assigned("ben");
    await pushLineEmpty();
    await push("ben", ben.session, "post", `/devices/${ben.id}/test`).expect(204);
    const [first, second] = service.arrived;
    expect(first.headers).toMatchObject({ "content-encoding": "aes128gcm", ttl: "86400", urgency: "normal", authorization: expect.stringMatching(/^vapid t=[\w.-]+, k=[\w-]{87}$/), topic: expect.stringMatching(/^[\w-]{32}$/) });
    expect(first.body.length).toBe(second.body.length);
  });
  it("for a chat: no name unless the person wants it, and never the text or the group", async () => {
    const ben = await device("ben");
    await always("ben", ben.session);
    const [pair, team] = [await direct("ana", "ben"), await group("ana", ["ben", "cara"])];
    const { seq } = await sent("ana", pair, "My salary is wrong");
    expect(await told(ben)).toEqual([{ d: ben.id, title: "Buddy Chats Test", body: "You have a new message.", url: `/app/chat/${pair}?message=${seq}`, tag: `chat-${pair}` }]);
    await choose("ben", ben.session, { showNames: true });
    await sent("ana", pair, "My salary is wrong");
    expect((await told(ben))[0].body).toBe("New message from Ana Example");
    await sent("ana", team, "Nobody in particular");
    expect(await told(ben)).toEqual([]);
    await call("ana", "post", `/chats/${team}/messages`, { clientId: randomUUID(), html: `<p><span data-mention-id="${ids.ben}" data-mention-label="x">@x</span> my salary</p>` }).expect(201);
    expect((await told(ben))[0].body).toBe("Ana Example mentioned you");
  });
});

describe("two workspaces on one server", () => {
  it("each piece of work stays in its own, whoever ends before it", async () => {
    const ben = await device("ben");
    await always("ben", ben.session);
    const asked: string[] = [];
    // The other workspace's database: it answers "switched off", and notes who asks.
    const other = { orgId: randomUUID(), orgSlug: "other", client: { pushSettings: { findUnique: async () => { asked.push("other"); return null; } } } as unknown as typeof tenant };
    await inOrg(async () => {
      for (let i = 0; i < 12; i += 1) {
        sendNews({ kind: "notices", category: "ticket.assigned", notices: [{ id: `n-${i}`, userId: ids.ben }] });
        tenantContext.run({ ...other, orgId: randomUUID() }, () => sendNews({ kind: "notices", category: "ticket.assigned", notices: [{ id: `x-${i}`, userId: ids.ben }] }));
      }
    });
    const tags = (await told(ben)).map((m) => m.tag).sort();
    expect(tags).toEqual(Array.from({ length: 12 }, (_, i) => `notice-n-${i}`).sort());
    expect(asked).toHaveLength(12);
  });
});

describe("a push service that does not answer", () => {
  it("holds up nobody at another service", async () => {
    // Nothing leaves this machine: both names are answered here.
    const stop: (() => void)[] = [];
    const [stuck, fine]: string[][] = [[], []];
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    vi.spyOn(globalThis, "fetch").mockImplementation((url) => {
      const at = String(url);
      if (!at.startsWith("https://fcm.googleapis.com/")) {
        fine.push(at);
        return Promise.resolve(new Response(null, { status: 201 }));
      }
      stuck.push(at);
      return new Promise((_resolve, reject) => stop.push(() => reject(new Error("timeout"))));
    });
    const at = async (who: Who, endpoint: string) => {
      const session = await signIn(who);
      await push(who, session, "post", "/devices", { ...service.browser().subscription, endpoint }).expect(201);
      await always(who, session);
    };
    await at("ben", "https://fcm.googleapis.com/fcm/send/invented");
    await at("cara", "https://updates.push.services.mozilla.com/wpush/v2/invented");
    await inOrg(async () => {
      for (let i = 0; i < 12; i += 1) notices("ben", i, "n");
    });
    await vi.waitFor(() => expect(stuck.length).toBeGreaterThan(0));
    await pause(100);
    await inOrg(async () => notices("cara", 0, "c"));
    try {
      await vi.waitFor(() => expect(fine).toHaveLength(1), { timeout: 2_000 });
      expect(stuck.length).toBeLessThan(12);
    } finally {
      forgetPushLine();
      for (const end of stop) end();
      await pause(50);
      forgetPushLine();
    }
  });
  it("is left alone for a while after a few faults, and nothing that waits is lost", async () => {
    const [ben, cara] = [await device("ben"), await device("cara")];
    await always("ben", ben.session);
    await always("cara", cara.session);
    restFor(600);
    for (let i = 0; i < 7; i += 1) service.answers.push({ status: 503, headers: { "retry-after": "1" } });
    await inOrg(async () => {
      for (let i = 0; i < 10; i += 1) for (const who of ["ben", "cara"] as const) notices(who, i, who);
    });
    await arrivals(5);
    await pause(250);
    // Six at once, and at most four more before the fifth fault was heard.
    expect(service.arrived.length).toBeLessThanOrEqual(10);
    await pushLineEmpty();
    for (const one of [ben, cara]) expect(new Set((await told(one)).map((m) => m.tag)).size).toBe(10);
  });
});

describe("who does not get one", () => {
  it("whoever read the message meanwhile, muted the chat, or wrote it", async () => {
    const [ben, ana] = [await device("ben"), await device("ana")];
    await always("ben", ben.session);
    await always("ana", ana.session);
    const pair = await direct("ana", "ben");
    lookFirst(300);
    const { seq } = await sent("ana", pair, "Hello");
    await call("ben", "put", `/chats/${pair}/read`, { seq }).expect((res) => expect(res.status).toBeLessThan(300));
    expect(await told(ben)).toEqual([]);
    lookFirst(20);
    expect(await told(ana)).toEqual([]);
    await call("ben", "put", `/chats/${pair}/mine`, { mute: "HOUR" }).expect(204);
    await sent("ana", pair, "Hello");
    expect(await told(ben)).toEqual([]);
    await call("ben", "put", `/chats/${pair}/mine`, { mute: "OFF" }).expect(204);
    await sent("ana", pair, "Hello");
    expect(await told(ben)).toHaveLength(1);
  });
  it.each<[string, (team: number) => Promise<unknown>]>([
    ["nothing changed: then it does arrive", async () => undefined],
    ["was taken out of the chat", (team) => call("ana", "delete", `/chats/${team}/members/${ids.ben}`).expect(200)],
    ["left the chat", (team) => call("ben", "post", `/chats/${team}/leave`, {}).expect((res) => expect(res.status).toBeLessThan(300))],
    ["blocked the sender", () => contact("ben", "ana", "BLOCK").expect(200)],
    ["lost the module with their role", () => denyRole("EMPLOYEE")],
    ["lost the module with the plan", () => putInPlan(false)],
    ["the chat is switched off for all", () => settings({ quietHours: "SEND", enabled: false })],
    ["the account was closed", () => setStatus("ben", "INACTIVE")]
  ])("of a message that was really sent and mentions them: %s", async (what, change) => {
    const ben = await device("ben");
    await always("ben", ben.session);
    const team = await group("ana", ["ben", "cara"]);
    lookFirst(400);
    await mention("ana", team, "ben");
    await change(team);
    expect(await told(ben)).toHaveLength(what.startsWith("nothing") ? 1 : 0);
  });
  it("whoever blocked the sender of a chat with two people", async () => {
    const ben = await device("ben");
    await always("ben", ben.session);
    const pair = await direct("ana", "ben");
    lookFirst(300);
    await sent("ana", pair, "Hello");
    await contact("ben", "ana", "BLOCK").expect(200);
    expect(await told(ben)).toEqual([]);
  });
  it("whoever has no account any more, of a notification", async () => {
    const ben = await device("ben");
    await always("ben", ben.session);
    await setStatus("ben", "INACTIVE");
    await inOrg(async () => sendNews({ kind: "notices", category: "ticket.assigned", notices: [{ id: "n-1", userId: ids.ben }] }));
    expect(await told(ben)).toEqual([]);
  });
  it("whoever switched this part off, or is outside their hours and wants to be left alone; the punch reminder comes then too", async () => {
    const ben = await device("ben");
    await choose("ben", ben.session, { tickets: false, outsideHours: "SEND" });
    await assigned("ben");
    expect(await told(ben)).toEqual([]);
    await choose("ben", ben.session, { tickets: true, outsideHours: "HOLD" });
    // Twelve hours away from now, every day.
    const start = (Math.floor((Date.now() % DAY) / 60_000) + 720) % 1_440;
    const shift = await tenant.attendanceShift.create({ data: { name: `Test ${randomUUID()}`, startMinute: start, endMinute: (start + 60) % 1_440, workingDays: [0, 1, 2, 3, 4, 5, 6] }, select: { id: true } });
    await tenant.user.update({ where: { id: ids.ben }, data: { timezone: "UTC" }, select: { id: true } });
    await tenant.attendanceShiftAssignment.create({ data: { shiftId: shift.id, userId: ids.ben, effectiveFrom: new Date(Date.now() - 5 * DAY) }, select: { id: true } });
    forgetHours();
    await assigned("ben");
    expect(await told(ben)).toEqual([]);
    await inOrg(() => dispatchNotification({ userId: ids.ben, category: "reminder.punch_in", title: "x", body: "x" }));
    expect(await told(ben)).toHaveLength(1);
    await tenant.attendanceShiftAssignment.deleteMany({ where: { shiftId: shift.id } });
    await tenant.attendanceShift.delete({ where: { id: shift.id } });
  });
  it("anybody in a workspace that is locked or has them switched off", async () => {
    const ben = await device("ben");
    await always("ben", ben.session);
    await controlPrisma.organization.update({ where: { id: ORG }, data: { status: "GRACE" } });
    forgetPushWorkspaces();
    await assigned("ben");
    expect(await told(ben)).toEqual([]);
    await controlPrisma.organization.update({ where: { id: ORG }, data: { status: "ACTIVE" } });
    forgetPushWorkspaces();
    await push("sup", await signIn("sup"), "put", "/settings", { enabled: false }).expect(200);
    await assigned("ben");
    expect(await told(ben)).toEqual([]);
  });
});

describe("it ends", () => {
  const nothingFor = async (ben: Device) => {
    await assigned("ben");
    expect(await told(ben)).toEqual([]);
  };
  const ready = async (): Promise<Device> => {
    const ben = await device("ben");
    await always("ben", ben.session);
    await assigned("ben");
    expect(await told(ben)).toHaveLength(1);
    return ben;
  };
  it("at sign-out, and the row is gone", async () => {
    const ben = await ready();
    await inOrg(() => endSessions({ accessToken: signAccessToken(ids.ben, ben.session, ORG) }));
    expect(await tenant.pushDevice.count()).toBe(0);
    await nothingFor(ben);
  });
  it("at a password change, also on the device where it was changed", async () => {
    const ben = await ready();
    await tenant.user.update({ where: { id: ids.ben }, data: { passwordHash: await hashPassword("Old-lamp-41-harbour") }, select: { id: true } });
    await inOrg(() => changePassword(ids.ben, "Old-lamp-41-harbour", "New-lamp-42-harbour", ben.session));
    expect(await tenant.pushDevice.count()).toBe(0);
    await nothingFor(ben);
  });
  it("when the session is ended by whoever, or runs out, or was not used for too long: without the row being touched", async () => {
    for (const over of [{ revokedAt: new Date() }, { expiresAt: new Date(Date.now() - 1000) }]) {
      const ben = await ready();
      await tenant.session.update({ where: { id: ben.session }, data: over, select: { id: true } });
      await nothingFor(ben);
      await tenant.pushDevice.deleteMany({});
    }
    const ben = await ready();
    Object.assign(env, { SESSION_IDLE_TIMEOUT_MINUTES: 30 });
    await tenant.session.update({ where: { id: ben.session }, data: { lastSeenAt: new Date(Date.now() - 31 * 60_000) }, select: { id: true } });
    await nothingFor(ben);
    expect((await tenant.session.findUniqueOrThrow({ where: { id: ben.session } })).revokedAt).toBeNull();
  });
  it("when the password must be changed, and when access is closed", async () => {
    const ben = await device("ben", { authMethod: "PASSWORD" });
    await always("ben", ben.session);
    await tenant.user.update({ where: { id: ids.ben }, data: { mustChangePassword: true }, select: { id: true } });
    await nothingFor(ben);
    await inOrg(() => revokeUserAccess(ids.ben, "admin"));
    expect(await tenant.pushDevice.count()).toBe(0);
  });
  it("while two-factor sign-in must still be set up, for a password sign-in only", async () => {
    const ben = await device("ben", { authMethod: "PASSWORD" });
    const sso = await device("cara");
    await always("ben", ben.session);
    await always("cara", sso.session);
    await requireMfa(true);
    try {
      await nothingFor(ben);
      await assigned("cara");
      expect(await told(sso)).toHaveLength(1);
      await tenant.user.update({ where: { id: ids.ben }, data: { mfaEnabled: true }, select: { id: true } });
      await assigned("ben");
      expect(await told(ben)).toHaveLength(1);
    } finally {
      await requireMfa(false);
    }
  });
  it("for the person before, found by the browser itself and not through the sessions", async () => {
    const [ben, other] = [await device("ben", { deviceId: "browser-2" }), await device("ben", { deviceId: "browser-3" })];
    // Even when the session is gone: every sign-in waits for this, so it must not search them.
    await tenant.session.delete({ where: { id: ben.session } });
    await inOrg(() => endPushOfOthersHere("browser-2", ids.ben));
    expect(await tenant.pushDevice.count()).toBe(2);
    await inOrg(() => endPushOfOthersHere("browser-2", ids.cara));
    expect(await tenant.pushDevice.findMany({ select: { id: true } })).toEqual([{ id: other.id }]);
    const [plan] = await tenant.$queryRawUnsafe<{ key: string }[]>("EXPLAIN SELECT id FROM `PushDevice` WHERE browserId = 'browser-3' AND userId <> 'x'");
    expect(plan.key).toBe("PushDevice_browserId_idx");
  });
  it("for the person before, when somebody else signs in to the same browser", async () => {
    const ben = await device("ben", { deviceId: "browser-1" });
    await always("ben", ben.session);
    await inOrg(() => endPushOfOthersHere("browser-1", ids.cara));
    await nothingFor(ben);
    // Also without the cookie: the same address belongs to one person.
    const again = await ready();
    const cara = await signIn("cara");
    await push("cara", cara, "post", "/devices", again.browser.subscription).expect(201);
    await nothingFor(again);
    expect(await tenant.pushDevice.findMany({ select: { userId: true } })).toEqual([{ userId: ids.cara }]);
  });
  it("when the push service says the device is gone; other faults are noted, then the night deletes it", async () => {
    const ben = await ready();
    service.answers.push({ status: 410 });
    await assigned("ben");
    await told(ben);
    expect(await tenant.pushDevice.count()).toBe(0);
    const next = await ready();
    service.answers.push({ status: 302, headers: { location: `${service.origin}/elsewhere` } });
    await assigned("ben");
    await pushLineEmpty();
    expect(service.arrived.some((a) => a.path === "/elsewhere")).toBe(false);
    expect((await tenant.pushDevice.findUniqueOrThrow({ where: { id: next.id } })).failingSince).not.toBeNull();
    expect(await inOrg(() => cleanDevices())).toBe(0);
    // One fault, then two quiet weeks: the device may be fine.
    const longAgo = new Date(Date.now() - 15 * DAY);
    await tenant.pushDevice.update({ where: { id: next.id }, data: { failingSince: longAgo, lastFailedAt: longAgo } });
    expect(await inOrg(() => cleanDevices())).toBe(0);
    // And again now.
    service.answers.push({ status: 400 });
    await assigned("ben");
    await pushLineEmpty();
    expect((await tenant.pushDevice.findUniqueOrThrow({ where: { id: next.id } })).failingSince).toEqual(longAgo);
    expect(await inOrg(() => cleanDevices())).toBe(1);
  });
  it("not after one that arrived in between", async () => {
    const ben = await ready();
    const longAgo = new Date(Date.now() - 15 * DAY);
    await tenant.pushDevice.update({ where: { id: ben.id }, data: { failingSince: longAgo, lastFailedAt: new Date() } });
    await assigned("ben");
    expect(await told(ben)).toHaveLength(1);
    expect(await tenant.pushDevice.findUniqueOrThrow({ where: { id: ben.id } })).toMatchObject({ failingSince: null, lastFailedAt: null });
  });
  it("the night also deletes devices of ended and long gone sessions, and keeps the others", async () => {
    const kept = await device("cara");
    const [ended, over] = [await device("ben"), await device("ben")];
    await tenant.session.update({ where: { id: ended.session }, data: { revokedAt: new Date() }, select: { id: true } });
    await tenant.session.update({ where: { id: over.session }, data: { expiresAt: new Date(Date.now() - 31 * DAY) }, select: { id: true } });
    expect(await inOrg(() => cleanDevices())).toBe(2);
    expect(await tenant.pushDevice.findMany({ select: { id: true } })).toEqual([{ id: kept.id }]);
  });
});

describe("the person's own file and its end", () => {
  it("lists their devices and choices without an address, and forgets the choices once access ended", async () => {
    await device("ben");
    await inOrg(() => changePushChoices(ids.ben, { showNames: true, tickets: false }));
    const { rows, note } = await inOrg(() => pushForExport("self", ids.ben));
    expect(await inOrg(() => pushForExport("hr", ids.ben))).toEqual({ rows: [], note: PUSH_EXPORT_HR_NOTE });
    expect(rows).toEqual([{ device: expect.stringContaining("Chrome"), addedAt: expect.any(String), lastNotifiedAt: null }]);
    expect(note).toContain("Names in chat notifications: shown");
    expect(note).not.toContain("Tickets");
    expect(JSON.stringify(rows)).not.toContain(service.origin);
    await tenant.user.update({ where: { id: ids.ben }, data: { status: "INACTIVE" }, select: { id: true } });
    await inOrg(() => cleanDevices());
    expect(await tenant.pushPersonChoice.count({ where: { userId: ids.ben } })).toBe(0);
    await tenant.user.update({ where: { id: ids.ben }, data: { status: "ACTIVE" }, select: { id: true } });
  });
});

describe("a fault that passes", () => {
  it("is tried once more, and not when the person signed out meanwhile", async () => {
    const ben = await device("ben");
    await always("ben", ben.session);
    service.answers.push({ status: 503, headers: { "retry-after": "1" } });
    await assigned("ben");
    expect(await told(ben)).toHaveLength(2);
    service.answers.push({ status: 429, headers: { "retry-after": "1" } });
    await assigned("ben");
    await new Promise((resolve) => setTimeout(resolve, 300));
    await tenant.session.update({ where: { id: ben.session }, data: { revokedAt: new Date() }, select: { id: true } });
    expect(await told(ben)).toHaveLength(1);
  });
});

describe("before the second try everything is asked again", () => {
  /** The first try reached the service and was sent back. What happens now counts for the second. */
  const sentBack = async () => {
    service.answers.push({ status: 503, headers: { "retry-after": "1" } });
    const ben = await device("ben");
    await always("ben", ben.session);
    const team = await group("ana", ["ben", "cara"]);
    return { ben, team };
  };
  it.each<[string, (team: number, session: string) => Promise<unknown>]>([
    ["read", (team) => call("ben", "put", `/chats/${team}/read`, { seq: 50 }).expect((res) => expect(res.status).toBeLessThan(300))],
    ["muted", (team) => call("ben", "put", `/chats/${team}/mine`, { mute: "HOUR" }).expect(204)],
    ["left", (team) => call("ana", "delete", `/chats/${team}/members/${ids.ben}`).expect(200)],
    ["blocked", () => contact("ben", "ana", "BLOCK").expect(200)],
    ["chat switched off", (_team, session) => choose("ben", session, { chat: false })],
    ["all switched off", async () => push("sup", await signIn("sup"), "put", "/settings", { enabled: false }).expect(200)]
  ])("a message: %s", async (_what, change) => {
    const { ben, team } = await sentBack();
    await mention("ana", team, "ben");
    await arrivals(1);
    await change(team, ben.session);
    expect(await told(ben)).toHaveLength(1);
  });
  it("a message: names hidden meanwhile", async () => {
    const { ben, team } = await sentBack();
    await choose("ben", ben.session, { showNames: true });
    await mention("ana", team, "ben");
    await arrivals(1);
    await choose("ben", ben.session, { showNames: false });
    const [first, second] = await told(ben);
    expect(first.body).toBe("Ana Example mentioned you");
    expect(second.body).not.toContain("Ana");
  });
  it.each<[string, (session: string) => Promise<unknown>]>([
    ["read", () => tenant.notification.updateMany({ where: { userId: ids.ben }, data: { readAt: new Date() } })],
    ["this part switched off", (session) => choose("ben", session, { tickets: false })]
  ])("a notification: %s", async (_what, change) => {
    const { ben } = await sentBack();
    await assigned("ben");
    await arrivals(1);
    await change(ben.session);
    expect(await told(ben)).toHaveLength(1);
  });
});

describe("the check when the app opens", () => {
  const check = async (who: Who, session: string, browser: FakeBrowser) => (await push(who, session, "post", "/devices/check", { endpoint: browser.endpoint }).expect(200)).body;
  it("goes on with a new sign-in after the old one ran out, but not after a sign-out from elsewhere", async () => {
    const ben = await device("ben");
    expect(await check("ben", ben.session, ben.browser)).toEqual({ state: "ON", id: ben.id });
    await tenant.session.update({ where: { id: ben.session }, data: { expiresAt: new Date(Date.now() - 1000) }, select: { id: true } });
    const next = await signIn("ben");
    expect(await check("ben", next, ben.browser)).toEqual({ state: "ON", id: ben.id });
    await always("ben", next);
    await assigned("ben");
    expect(await told(ben)).toHaveLength(1);
    await tenant.session.update({ where: { id: next }, data: { revokedAt: new Date() }, select: { id: true } });
    expect(await check("ben", await signIn("ben"), ben.browser)).toEqual({ state: "OFF", id: null });
    expect(await tenant.pushDevice.count()).toBe(0);
  });
  it("ends the one of somebody else, and asks for a new one after a new key", async () => {
    const ben = await device("ben");
    expect(await check("cara", await signIn("cara"), ben.browser)).toEqual({ state: "OFF", id: null });
    expect(await tenant.pushDevice.count()).toBe(0);
    const again = await device("ben");
    await always("ben", again.session);
    withKey(KEY.replace("1c", "2d"));
    expect((await check("ben", again.session, again.browser)).state).toBe("RENEW");
    await assigned("ben");
    expect(await told(again)).toEqual([]);
  });
});
