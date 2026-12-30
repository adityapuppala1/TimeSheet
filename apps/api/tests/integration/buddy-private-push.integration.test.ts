/** Private chat and pushes (services/push/, services/buddy/private/notice.ts): that something came, never what, where or that it was private. A push service of our own, nothing leaves this machine. */
import { createHash } from "node:crypto";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { env } from "../../src/config/env.js";
import { changes, pushRouter } from "../../src/controllers/push.controller.js";
import { errorHandler } from "../../src/middleware/error.js";
import { forgetHours } from "../../src/services/buddy/notices/hours.js";
import { setPushListener } from "../../src/services/push/hook.js";
import { forgetPushKeys } from "../../src/services/push/keys.js";
import { forgetPushLine, lookFirst, pushLineEmpty, sendNews } from "../../src/services/push/outbox.js";
import { forgetPushSwitch } from "../../src/services/push/settings.js";
import { forgetPushWorkspaces } from "../../src/services/push/who.js";
import { signAccessToken } from "../../src/utils/security.js";
import { app, contact, denyRole, ids, inOrg, ORG, putInPlan, setAccount, setStatus, settings, tenant, type Who } from "../helpers/buddy-world.js";
import { ask, closePrivateWorld, freshPrivate, inbox, join, message, openChat, openPrivateWorld, post, received, said, sendTo, setUp, signIn, type Browser, type Here, type Person } from "../helpers/private-world.js";
import { FakePushService, type FakeBrowser } from "../helpers/push-service.js";

const service = new FakePushService();
const before = { WEB_PUSH_PRIVATE_KEY: env.WEB_PUSH_PRIVATE_KEY, WEB_PUSH_CONTACT: env.WEB_PUSH_CONTACT, WEB_PUSH_TEST_ORIGIN: env.WEB_PUSH_TEST_ORIGIN, SESSION_IDLE_TIMEOUT_MINUTES: env.SESSION_IDLE_TIMEOUT_MINUTES };
app.use("/api/push", pushRouter);
app.use(errorHandler);

interface Phone {
  id: string;
  at: Browser;
  browser: FakeBrowser;
}
const push = (at: Browser, method: "post" | "put", path: string, body: object) => request(app)[method](`/api/push${path}`).set({ Authorization: `Bearer ${signAccessToken(ids[at.who], at.session, ORG)}` }).send(body);
async function phoneOf(who: Who, choices: object = {}): Promise<Phone> {
  const [at, browser] = [await signIn(who), service.browser()];
  const { body } = await push(at, "post", "/devices", browser.subscription).expect(201);
  await push(at, "put", "/choices", { outsideHours: "SEND", ...choices }).expect(200);
  return { id: body.id, at, browser };
}
const told = async ({ browser }: Phone) => {
  await pushLineEmpty();
  return service.take(browser);
};

beforeAll(async () => {
  await openPrivateWorld();
  await service.start();
  Object.assign(env, { WEB_PUSH_TEST_ORIGIN: service.origin, WEB_PUSH_PRIVATE_KEY: "1c5f0e7a9b3d8246f1e0d9c8b7a6958473625140f9e8d7c6b5a4938271605f4e", WEB_PUSH_CONTACT: "mailto:it@example.com", SESSION_IDLE_TIMEOUT_MINUTES: 0 });
  forgetPushKeys();
  setPushListener(sendNews);
}, 120_000);
let ana: Person, ben: Person, chatId: number;
beforeEach(async () => {
  forgetPushLine();
  lookFirst(20);
  await freshPrivate();
  await settings({ privateChats: true, quietHours: "SEND" });
  await tenant.pushDevice.deleteMany({});
  await tenant.pushPersonChoice.deleteMany({});
  await tenant.pushSettings.upsert({ where: { id: "global" }, create: { enabled: true }, update: { enabled: true } });
  forgetPushSwitch();
  forgetPushWorkspaces();
  forgetHours();
  for (const id of Object.values(ids)) changes.resetKey(`push-changes:${ORG}:${id}`);
  service.arrived.length = 0;
  service.answers.length = 0;
  [ana, ben] = [await setUp(await signIn("ana")), await setUp(await signIn("ben"))];
  chatId = await openChat(ana, "ben");
});
afterAll(async () => {
  setPushListener(null);
  Object.assign(env, before);
  forgetPushKeys();
  await tenant.pushDevice.deleteMany({});
  await tenant.pushPersonChoice.deleteMany({});
  await tenant.pushSettings.deleteMany({});
  await service.stop();
  await closePrivateWorld();
});
const send = (to: readonly Here[] = [ben], over = {}) => sendTo(ana, chatId, to, over);

describe("what arrives", () => {
  it("that there is a new message, the chat page, and nothing that tells it from a normal chat", async () => {
    const phone = await phoneOf("ben");
    const own = await phoneOf("ana");
    const { id } = await send();
    await pushLineEmpty();
    const [raw] = service.arrived;
    const arrived = await told(phone);
    expect(arrived).toEqual([{ d: phone.id, title: "Buddy Chats Test", body: "You have a new message.", url: "/app/chat", tag: "chat-new" }]);
    const all = JSON.stringify(arrived);
    expect(all).not.toMatch(/private/i);
    for (const secret of [id, ids.ana, ids.ben, ana.device.id, ben.device.id, "Ana", `${chatId}?`, `/${chatId}`]) expect(all).not.toContain(secret);
    // Outside, too: like any chat message. The topic is a hash, another one for each device.
    expect(raw.headers).toMatchObject({ ttl: "14400", urgency: "high", topic: createHash("sha256").update(`${phone.id} chat-new`).digest("base64url").slice(0, 32) });
    expect(JSON.stringify(raw.headers)).not.toMatch(/private/i);
    expect(await told(own)).toEqual([]);
  });
  it("the name of who wrote it, only for a person who allowed names", async () => {
    const phone = await phoneOf("ben", { showNames: true });
    await send();
    const [one] = await told(phone);
    expect(one).toMatchObject({ body: "New message from Ana Example", url: "/app/chat", tag: "chat-new" });
    expect(JSON.stringify(one)).not.toMatch(/private/i);
  });
});

describe("who is told nothing", () => {
  it("of something silent; and a normal one after it does come", async () => {
    const phone = await phoneOf("ben");
    await send([ben], { silent: true });
    expect(await told(phone)).toEqual([]);
    await send();
    expect(await told(phone)).toHaveLength(1);
    // The waiting one from before is no reason for the silent one.
    await received(ben, (await inbox(ben)).items.map((item) => item.id));
    await send([ben], { silent: true });
    await inOrg(async () => sendNews({ kind: "private", userId: ids.ben, senderId: ids.ana }));
    expect(await told(phone)).toEqual([]);
  });
  it("of the same message sent again", async () => {
    const phone = await phoneOf("ben");
    const body = message(ana, [ben]);
    for (let n = 0; n < 2; n += 1) await post(ana, chatId, body).expect(201);
    expect(await told(phone)).toHaveLength(1);
  });
  it("whoever has it on every device already; while one still waits for it they are told", async () => {
    const [phone, second] = [await phoneOf("ben"), await join(ben, await signIn("ben"))];
    lookFirst(400);
    await send([ben, second]);
    await received(ben, (await inbox(ben)).items.map((item) => item.id));
    expect(await told(phone)).toHaveLength(1);
    await received(second, (await inbox(second)).items.map((item) => item.id));
    await send([ben, second]);
    for (const at of [ben, second]) await received(at, (await inbox(at)).items.map((item) => item.id));
    expect(await told(phone)).toEqual([]);
  });
  it("whoever sent it from another device of theirs, and somebody for whom only a copy of their own waits", async () => {
    const second = await join(ben, await signIn("ben"));
    const phone = await phoneOf("ben");
    // Nobody has written yet, so ben has the chat only once they open it themselves.
    await openChat(ben, "ana");
    await sendTo(ben, chatId, [second, ana]);
    // Told by mistake: what waits for ben's second device is ben's own.
    await inOrg(async () => sendNews({ kind: "private", userId: ids.ben, senderId: ids.ana }));
    expect(await told(phone)).toEqual([]);
  });
  it("whoever blocked the sender: nothing is stored, and the sender reads what they would of somebody without a device", async () => {
    const [phone, cara] = [await phoneOf("ben"), await setUp(await signIn("cara"))];
    const never = await openChat(ana, "cara");
    await ask(cara, "delete", `/devices/${cara.device.id}`).expect(204);
    await contact("ben", "ana", "BLOCK").expect(200);
    const [blocked, without] = [await post(ana, chatId, message(ana, [ben])), await post(ana, never, message(ana, [cara]))];
    expect([blocked.status, blocked.body]).toEqual([without.status, without.body]);
    expect(await told(phone)).toEqual([]);
  });
  it.each<[string, () => Promise<unknown>]>([
    ["nothing changed: then it does arrive", async () => undefined],
    ["blocked the sender", () => contact("ben", "ana", "BLOCK").expect(200)],
    ["Private chat was switched off", () => settings({ privateChats: false, quietHours: "SEND" })],
    ["Buddy Chat was switched off", () => settings({ privateChats: true, enabled: false, quietHours: "SEND" })],
    ["the plan ended", () => putInPlan(false)],
    ["the trial ended", async () => void delete env.BUDDY_PRIVATE_TRIAL],
    ["their role lost it", () => denyRole("EMPLOYEE")],
    ["the account became External", () => setAccount("ben", "EXTERNAL")],
    ["the account was closed", () => setStatus("ben", "INACTIVE")],
    ["they signed out", () => tenant.session.updateMany({ where: { userId: ids.ben }, data: { revokedAt: new Date() } })],
    ["they want no notices of chats", () => tenant.buddyPersonChoice.create({ data: { userId: ids.ben, notices: false }, select: { userId: true } })],
    ["the workspace removed the message", () => tenant.buddyPrivateMessage.updateMany({ data: { removedAt: new Date() } })],
    ["it waited for an hour", () => tenant.buddyPrivateItem.updateMany({ data: { createdAt: new Date(Date.now() - 3_600_000) } })]
  ])("asked again right before it is sent: %s", async (what, change) => {
    const phone = await phoneOf("ben");
    lookFirst(700);
    await send();
    await change();
    expect(await told(phone)).toHaveLength(what.startsWith("nothing") ? 1 : 0);
  });
  it("whoever switched chats off for their devices", async () => {
    const phone = await phoneOf("ben", { chat: false });
    await send();
    expect(await told(phone)).toEqual([]);
  });
  it("before a second try, too: the device got its copy in between", async () => {
    const phone = await phoneOf("ben");
    service.answers.push({ status: 503, headers: { "retry-after": "1" } });
    await send();
    await new Promise((resolve) => setTimeout(resolve, 400));
    await received(ben, (await inbox(ben)).items.map((item) => item.id));
    expect(await told(phone)).toHaveLength(1);
  });
  it("nobody at all when sending was refused", async () => {
    const phone = await phoneOf("ben");
    expect(await said(post(ana, chatId, message(ana, [])))).not.toBe("201");
    expect(await told(phone)).toEqual([]);
  });
});
