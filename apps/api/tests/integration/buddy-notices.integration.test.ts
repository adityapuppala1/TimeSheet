/** Short notices, counted mentions, a person's choices and the email about missed mentions (services/buddy/notices/). No mail can leave: nodemailer is a fake here. */
import { randomUUID } from "node:crypto";
import type { BuddyNotice, BuddyUnread } from "@timesheet/shared";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const mail = vi.hoisted(() => {
  Object.assign(process.env, { SMTP_HOST: "mail.invalid", SMTP_PORT: "1", SMTP_USER: "nobody@example.test", SMTP_PASS: "none" });
  return { sent: [] as { to: string; subject: string; html: string; bcc?: unknown }[], before: null as null | (() => Promise<void>) };
});
vi.mock("nodemailer", () => {
  const createTransport = () => ({
    verify: async () => true,
    close: () => undefined,
    sendMail: async (message: (typeof mail.sent)[number]) => {
      mail.sent.push(message);
      await mail.before?.();
      return { messageId: "fake", response: "250 fake" };
    }
  });
  return { default: { createTransport }, createTransport };
});

import { BUDDY_DEFAULT_SETTINGS, type BuddySettings } from "@timesheet/shared";
import { countsFinished, watchAll } from "../../src/services/buddy/dashboard/watch.js";
import { forgetHours, isAtWork } from "../../src/services/buddy/notices/hours.js";
import { mailMissedMentions, nextMissed } from "../../src/services/buddy/notices/mention-mail.js";
import { concerns, messageKey, whomItConcerns } from "../../src/services/buddy/notices/mentions.js";
import { rememberSwitch, switchedOn } from "../../src/services/buddy/switched-on.js";
import { buddyEraseItems, eraseBuddyTx } from "../../src/services/buddy/subject-record.js";
import { drainMailQueue } from "../../src/workers/mail-queue.worker.js";
import { call, closeWorld, contact, denyRole, direct, freshChats, group, ids, inOrg, list, openWorld, ORG, sent, setAccount, setStatus, settings, tenant, view, type Who } from "../helpers/buddy-world.js";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const shifts: string[] = [];
beforeAll(openWorld);
beforeEach(async () => {
  await freshChats();
  await settings({ quietHours: "SEND" });
  forgetHours();
  mail.sent.length = 0;
  mail.before = null;
});
afterAll(async () => {
  await tenant.attendanceShift.deleteMany({ where: { id: { in: shifts } } });
  await tenant.emailLog.deleteMany({ where: { template: { startsWith: "buddy." } } });
  await closeWorld();
});

const named = (who: Who | "everyone") => `<span data-mention-id="${who === "everyone" ? who : ids[who]}" data-mention-label="x">@x</span>`;
const mention = async (from: Who, chatId: number, whom: Who | "everyone", over: object = {}): Promise<number> => (await call(from, "post", `/chats/${chatId}/messages`, { clientId: randomUUID(), html: `<p>Hi ${named(whom)} the lamp is broken</p>`, ...over }).expect(201)).body.message.seq;
const notice = async (who: Who, chatId: number, seq: number): Promise<BuddyNotice | null> => (await call(who, "get", `/chats/${chatId}/messages/${seq}/notice`).expect(200)).body.notice;
const choose = (who: Who, body: object) => call(who, "put", "/choices", body);
const unread = async (who: Who): Promise<BuddyUnread> => (await call(who, "get", "/unread").expect(200)).body;
/** A shift around now, or twelve hours away from now, every day of the week. */
async function works(who: Who, now: boolean) {
  const minute = Math.floor((Date.now() % DAY) / 60_000);
  const start = (minute + (now ? 1_440 - 240 : 720 - 120)) % 1_440;
  const shift = await tenant.attendanceShift.create({ data: { name: `Test ${randomUUID()}`, startMinute: start, endMinute: (start + (now ? 480 : 240)) % 1_440, workingDays: [0, 1, 2, 3, 4, 5, 6] }, select: { id: true } });
  shifts.push(shift.id);
  await tenant.user.update({ where: { id: ids[who] }, data: { timezone: "UTC" }, select: { id: true } });
  await tenant.attendanceShiftAssignment.deleteMany({ where: { userId: ids[who] } });
  await tenant.attendanceShiftAssignment.create({ data: { shiftId: shift.id, userId: ids[who], effectiveFrom: new Date(Date.now() - 5 * DAY) }, select: { id: true } });
  forgetHours();
}

describe("may a short notice be shown", () => {
  it("for a direct message and for a mention, without its text; not for anything else, nor to the sender", async () => {
    const [team, pair] = [await group("ana", ["ben", "cara"]), await direct("ana", "ben")];
    const said = (await sent("ana", pair, "The lamp is broken")).seq;
    expect(await notice("ben", pair, said)).toEqual({ chatId: pair, seq: said, threadSeq: null, why: "DIRECT", sender: expect.objectContaining({ id: ids.ana, name: "Ana Example" }), chatName: null, text: null });
    expect(await notice("ana", pair, said)).toBeNull();
    const plain = (await sent("ana", team, "Nobody in particular")).seq;
    expect(await notice("ben", team, plain)).toBeNull();
    const forBen = await mention("ana", team, "ben");
    expect(await notice("ben", team, forBen)).toMatchObject({ why: "MENTION", chatName: "Lunch club", text: null });
    expect(await notice("cara", team, forBen)).toBeNull();
    const all = await mention("ana", team, "everyone", { threadSeq: plain });
    expect(await notice("cara", team, all)).toMatchObject({ why: "MENTION", threadSeq: plain });
    for (const who of ["zed", "sup"] as const) expect((await call(who, "get", `/chats/${team}/messages/${all}/notice`)).body.code).toBe("BUDDY_NOT_FOUND");
  });
  it("with text only when the workspace and the person both allow it", async () => {
    const pair = await direct("ana", "ben");
    const { seq } = await sent("ana", pair, "The lamp is broken");
    const text = async () => (await notice("ben", pair, seq))?.text;
    await choose("ben", { showText: true }).expect(200);
    expect(await text()).toBeNull();
    await settings({ quietHours: "SEND", showTextInNotifications: true });
    expect(await text()).toBe("The lamp is broken");
    await choose("ben", { showText: false }).expect(200);
    expect(await text()).toBeNull();
  });
  it("not when muted, blocked, read, deleted, old, switched off by the person, or after they left, and never why", async () => {
    const cases: [string, (chatId: number, seq: number) => Promise<unknown>][] = [
      ["muted", (chatId) => call("ben", "put", `/chats/${chatId}/mine`, { mute: "HOUR" }).expect(204)],
      ["blocked", () => contact("ben", "ana", "BLOCK").expect(200)],
      ["read", (chatId, seq) => call("ben", "put", `/chats/${chatId}/read`, { seq }).expect(200)],
      ["deleted", (chatId, seq) => call("ana", "delete", `/chats/${chatId}/messages/${seq}`).expect(200)],
      ["old", (chatId, seq) => tenant.buddyMessage.updateMany({ where: { chatId, seq }, data: { sentAt: new Date(Date.now() - 11 * 60_000) } })],
      ["the person's choice", () => choose("ben", { notices: false }).expect(200)],
      ["left", (chatId) => call("ben", "post", `/chats/${chatId}/leave`, {}).expect(200)],
      ["switched off", () => settings({ enabled: false })]
    ];
    for (const [name, change] of cases) {
      await freshChats();
      await settings({ quietHours: "SEND" });
      const chatId = await group("ana", ["ben", "cara"]);
      const seq = await mention("ana", chatId, "ben");
      expect(await notice("ben", chatId, seq), name).not.toBeNull();
      await change(chatId, seq);
      expect((await call("ben", "get", `/chats/${chatId}/messages/${seq}/notice`)).body, name).toEqual({ notice: null });
    }
  });
  it("outside working hours as the workspace or the person has it", async () => {
    const pair = await direct("ana", "ben");
    const { seq } = await sent("ana", pair, "Late");
    const shown = async () => (await notice("ben", pair, seq)) !== null;
    await works("ben", false);
    await settings({ quietHours: "HOLD" });
    expect(await shown()).toBe(false);
    await choose("ben", { outsideHours: "SEND" }).expect(200);
    expect(await shown()).toBe(true);
    await settings({ quietHours: "SEND" });
    await choose("ben", { outsideHours: "HOLD" }).expect(200);
    expect(await shown()).toBe(false);
    await choose("ben", { outsideHours: "WORKSPACE" }).expect(200);
    expect(await shown()).toBe(true);
    await works("ben", true);
    await settings({ quietHours: "HOLD" });
    expect(await shown()).toBe(true);
  });
});

it("working hours: a shift counts to the minute; without one the workspace's day with an hour around it; no weekend", async () => {
  await tenant.user.updateMany({ where: { id: { in: [ids.cara, ids.dev] } }, data: { timezone: "UTC" } });
  const shift = await tenant.attendanceShift.create({ data: { name: `Early ${randomUUID()}`, startMinute: 360, endMinute: 840, workingDays: [1, 2, 3, 4, 5] }, select: { id: true } });
  shifts.push(shift.id);
  await tenant.attendanceShiftAssignment.create({ data: { shiftId: shift.id, userId: ids.dev, effectiveFrom: new Date("2026-01-01") }, select: { id: true } });
  // A Monday and a Sunday.
  const at = async (userId: string, time: string) => {
    forgetHours();
    return inOrg(() => isAtWork(userId, new Date(`${time}Z`)));
  };
  expect([await at(ids.dev, "2027-02-01T05:59:00"), await at(ids.dev, "2027-02-01T06:00:00"), await at(ids.dev, "2027-02-01T13:59:00"), await at(ids.dev, "2027-02-01T14:01:00"), await at(ids.dev, "2027-01-31T10:00:00")]).toEqual([false, true, true, false, false]);
  expect([await at(ids.cara, "2027-02-01T03:00:00"), await at(ids.cara, "2027-02-01T12:00:00"), await at(ids.cara, "2027-02-01T23:30:00"), await at(ids.cara, "2027-01-31T12:00:00")]).toEqual([false, true, false, false]);
});

describe("a person's choices", () => {
  it("are their own, begin with the approved defaults, and are kept one by one", async () => {
    const defaults = { notices: true, showText: false, outsideHours: "WORKSPACE", emailMentions: true, hideReads: false, hideStatus: false };
    expect((await call("ben", "get", "/choices").expect(200)).body).toEqual({ choices: defaults, workspace: { showText: false, outsideHours: "SEND", emailMentions: false, readReceipts: true, onlineStatus: true } });
    expect(await tenant.buddyPersonChoice.count()).toBe(0);
    expect((await choose("ben", { showText: true }).expect(200)).body.choices).toEqual({ ...defaults, showText: true });
    expect((await choose("ben", { notices: false }).expect(200)).body.choices).toEqual({ ...defaults, showText: true, notices: false });
    expect((await call("ana", "get", "/choices").expect(200)).body.choices).toEqual(defaults);
    for (const body of [{}, { sound: true }, { outsideHours: "NEVER" }, { userId: ids.ana, notices: false }]) expect((await choose("ben", body)).status).toBe(422);
    await setAccount("ben", "EXTERNAL");
    expect((await choose("ben", { notices: true })).status).toBe(403);
  });
});

describe("mentions are counted apart from unread messages", () => {
  it("in the list, in the chat and in the badge: by name and everyone, once per message, until read", async () => {
    const chatId = await group("ana", ["ben", "cara"]);
    await sent("ana", chatId, "Plain");
    expect((await list("ben")).chats[0]).not.toHaveProperty("mentions");
    expect(await unread("ben")).not.toHaveProperty("mentions");
    const both = (await call("ana", "post", `/chats/${chatId}/messages`, { clientId: randomUUID(), html: `<p>${named("ben")} and ${named("everyone")}</p>` }).expect(201)).body.message.seq;
    await mention("ana", chatId, "cara");
    const last = await mention("ana", chatId, "ben");
    expect((await list("ben")).chats[0]).toMatchObject({ unread: 4, mentions: 2 });
    expect(await view("ben", chatId)).toMatchObject({ mentions: 2 });
    expect(await unread("ben")).toMatchObject({ messages: 4, mentions: 2 });
    expect((await list("cara")).chats[0].mentions).toBe(2);
    expect((await list("ana")).chats[0]).not.toHaveProperty("mentions");
    await call("ben", "put", `/chats/${chatId}/read`, { seq: both }).expect(200);
    expect((await list("ben")).chats[0].mentions).toBe(1);
    await call("ana", "delete", `/chats/${chatId}/messages/${last}`).expect(200);
    expect((await list("ben")).chats[0]).not.toHaveProperty("mentions");
  });
  it("follow an edit, and leave out blocked people and what was before somebody joined", async () => {
    const chatId = await group("ana", ["ben", "cara"]);
    const seq = await mention("ana", chatId, "ben");
    await call("ana", "patch", `/chats/${chatId}/messages/${seq}`, { html: `<p>${named("cara")} instead</p>` }).expect(200);
    expect((await list("ben")).chats[0].mentions).toBeUndefined();
    expect((await list("cara")).chats[0].mentions).toBe(1);
    await contact("cara", "ana", "BLOCK").expect(200);
    expect((await list("cara")).chats[0].mentions).toBeUndefined();
    await mention("ana", chatId, "everyone");
    await call("ana", "post", `/chats/${chatId}/members`, { userIds: [ids.dev] }).expect(200);
    expect((await list("dev")).chats[0].mentions).toBeUndefined();
  });
  it("a muted chat shows them in the list and not in the badge", async () => {
    const chatId = await group("ana", ["ben"]);
    await mention("ana", chatId, "ben");
    await call("ben", "put", `/chats/${chatId}/mine`, { mute: "ALWAYS" }).expect(204);
    expect((await list("ben")).chats[0].mentions).toBe(1);
    expect(await unread("ben")).toEqual({ messages: 0, requests: 0 });
  });
  it("the live connection marks what concerns somebody directly", async () => {
    const [team, pair] = [await group("ana", ["ben", "cara"]), await direct("ana", "ben")];
    const [plain, forBen, all, one] = [(await sent("ana", team, "Plain")).seq, await mention("ana", team, "ben"), await mention("ana", team, "everyone"), (await sent("ana", pair, "Just you")).seq];
    const found = await inOrg(() => whomItConcerns([{ chatId: team, seq: plain }, { chatId: team, seq: forBen }, { chatId: team, seq: all }, { chatId: pair, seq: one }, { chatId: team, seq: null }]));
    const who = (chatId: number, seq: number) => (["ana", "ben", "cara"] as const).filter((p) => concerns(found, messageKey(chatId, seq), ids[p]));
    expect([who(team, plain), who(team, forBen), who(team, all), who(pair, one)]).toEqual([[], ["ben"], ["ben", "cara"], ["ben", "cara"]]);
  });
});

describe("the email about missed mentions", () => {
  const MAIL: BuddySettings = { ...BUDDY_DEFAULT_SETTINGS, enabled: true, quietHours: "SEND", emailMissedMentions: true };
  const run = (ms: number, over: Partial<BuddySettings> = {}) => inOrg(() => mailMissedMentions({ ...MAIL, ...over }, new Date(Date.now() + ms)));
  const to = (who: Who) => mail.sent.filter((m) => m.to.startsWith(`chat-${who}-`));

  it("is off by default", async () => {
    const chatId = await group("ana", ["ben"]);
    await mention("ana", chatId, "ben");
    expect(BUDDY_DEFAULT_SETTINGS.emailMissedMentions).toBe(false);
    expect(await run(2 * HOUR, { emailMissedMentions: false })).toBe(0);
    expect(mail.sent).toEqual([]);
  });
  it("comes after an hour, once from two servers, says how many and nothing else, and not again for the same ones", async () => {
    const chatId = await group("ana", ["ben", "cara"]);
    await mention("ana", chatId, "ben");
    await mention("ana", chatId, "ben");
    expect(await run(50 * 60_000)).toBe(0);
    const sentBy = await Promise.all([run(61 * 60_000), run(61 * 60_000), run(61 * 60_000)]);
    expect(sentBy.reduce((a, b) => a + b, 0)).toBe(1);
    expect(to("ben")).toHaveLength(1);
    expect(mail.sent).toHaveLength(1);
    const [message] = to("ben");
    expect(message.html).toContain("2 messages mention you");
    expect(JSON.stringify(message)).not.toMatch(/lamp|broken|Lunch club|Ana Example/);
    expect(message.bcc ?? []).toEqual([]);
    expect(await run(6 * HOUR)).toBe(0);
    // A new one: not before four hours are over.
    await tenant.buddyMention.updateMany({ where: { chatId }, data: { at: new Date(Date.now() + 90 * 60_000) } });
    expect(await run(3 * HOUR)).toBe(0);
    expect(await run(5 * HOUR + 2 * 60_000)).toBe(1);
    expect(to("ben")).toHaveLength(2);
  });
  it("leaves out who read it, muted the chat, blocked the sender, switched it off, left, lost access, or is not at work", async () => {
    const cases: [string, (chatId: number, seq: number) => Promise<unknown>, Partial<BuddySettings>?][] = [
      ["read", (chatId, seq) => call("ben", "put", `/chats/${chatId}/read`, { seq }).expect(200)],
      ["muted", (chatId) => call("ben", "put", `/chats/${chatId}/mine`, { mute: "ALWAYS" }).expect(204)],
      ["blocked", () => contact("ben", "ana", "BLOCK").expect(200)],
      ["switched off", () => choose("ben", { emailMentions: false }).expect(200)],
      ["deleted", (chatId, seq) => call("ana", "delete", `/chats/${chatId}/messages/${seq}`).expect(200)],
      ["left", (chatId) => call("ben", "post", `/chats/${chatId}/leave`, {}).expect(200)],
      ["outside account", () => setAccount("ben", "EXTERNAL")],
      ["deactivated", () => setStatus("ben", "INACTIVE")],
      ["role", () => denyRole("EMPLOYEE")],
      ["old", () => tenant.buddyMention.updateMany({ data: { at: new Date(Date.now() - 8 * DAY) } })]
    ];
    for (const [name, change] of cases) {
      await freshChats();
      mail.sent.length = 0;
      const chatId = await group("ana", ["ben", "cara"]);
      const seq = await mention("ana", chatId, "ben");
      await change(chatId, seq);
      expect(await run(2 * HOUR), name).toBe(0);
      expect(mail.sent, name).toEqual([]);
    }
    await freshChats();
    const chatId = await group("ana", ["ben", "cara"]);
    await mention("ana", chatId, "ben");
    await works("ben", false);
    expect(await run(HOUR + 60_000, { quietHours: "HOLD" })).toBe(0);
    await choose("ben", { outsideHours: "SEND" }).expect(200);
    expect(await run(HOUR + 60_000, { quietHours: "HOLD" })).toBe(1);
  });
  it("a mail that waits for the mail server keeps nobody else waiting: reviewers are told, no second round begins, and nobody gets two", async () => {
    await settings({ quietHours: "SEND", emailMissedMentions: true });
    for (const orgId of switchedOn()) if (orgId !== ORG) rememberSwitch(orgId, false);
    const chatId = await group("ana", ["ben", "cara"]);
    await mention("ana", chatId, "everyone");
    let go = (): void => undefined;
    const turn = new Promise<void>((r) => (go = r));
    mail.before = () => turn;
    const mentions = () => mail.sent.filter((m) => m.subject === "You were mentioned in Buddy Chat");
    const marked = () => tenant.buddyPersonChoice.count({ where: { mentionMailAt: { not: null } } });
    const look = (minutes: number) => watchAll(new Date(Date.now() + 2 * HOUR + minutes * 60_000));
    try {
      await look(0);
      await vi.waitFor(() => expect(mentions()).toHaveLength(1), 10_000);
      const { seq } = await sent("ana", chatId, "You are useless");
      await call("ben", "post", `/chats/${chatId}/messages/${seq}/report`, { reason: "HARASSMENT" }).expect(201);
      await vi.waitFor(async () => expect(await tenant.buddyReport.count({ where: { toldAt: { not: null } } })).toBe(1), 10_000);
      // As if telling had failed then: the next look does it, although the mail still waits.
      await tenant.buddyReport.updateMany({ data: { toldAt: null } });
      await look(1);
      await vi.waitFor(async () => expect(await tenant.buddyReport.count({ where: { toldAt: { not: null } } })).toBe(1), 10_000);
      // Only whose turn it is was marked: a server that stops now leaves out one mail and not all of them.
      expect([mentions().length, await marked()]).toEqual([1, 1]);
    } finally {
      go();
    }
    await countsFinished();
    await look(2);
    await countsFinished();
    expect([to("ben"), to("cara")].map((all) => all.filter((m) => mentions().includes(m)).length)).toEqual([1, 1]);
  });
  it("a mail that fails is left to the mail queue: the next round sends no second one, and the others get theirs", async () => {
    const chatId = await group("ana", ["ben", "cara"]);
    await mention("ana", chatId, "everyone");
    let first = true;
    mail.before = async () => {
      if (!first) return;
      first = false;
      throw Object.assign(new Error("451 too many messages"), { responseCode: 451 });
    };
    await tenant.emailLog.deleteMany({ where: { template: "buddy.mentions" } });
    await run(2 * HOUR);
    await run(2 * HOUR + 60_000);
    expect([to("ben").length, to("cara").length]).toEqual([1, 1]);
    // Only the one that waits for another try: the row of a private mail goes once it was sent (services/private-mail.ts).
    const log = await tenant.emailLog.findMany({ where: { template: "buddy.mentions" }, select: { status: true, nextAttemptAt: true } });
    expect(log.map((l) => [l.status, l.nextAttemptAt !== null])).toEqual([["QUEUED", true]]);
    // When it is due, two queues at the same moment send it once.
    await tenant.emailLog.updateMany({ where: { template: "buddy.mentions" }, data: { nextAttemptAt: new Date(Date.now() - 1_234) } });
    await Promise.all([inOrg(drainMailQueue), inOrg(drainMailQueue)]);
    expect([to("ben").length, to("cara").length].sort()).toEqual([1, 2]);
    expect(await tenant.emailLog.count({ where: { template: "buddy.mentions" } })).toBe(0);
  });
  it("everyone means everybody but the sender", async () => {
    const chatId = await group("ana", ["ben", "cara"]);
    await mention("ana", chatId, "everyone");
    expect(await run(2 * HOUR)).toBe(2);
    expect([to("ana"), to("ben"), to("cara")].map((m) => m.length)).toEqual([0, 1, 1]);
  });
  it("in a large workspace everybody gets their turn, some hundred at a time, whoever stays unread before them", async () => {
    const { id: roleId } = await tenant.role.findFirstOrThrow({ where: { name: "EMPLOYEE" } });
    const many = Array.from({ length: 1_100 }, () => randomUUID());
    await tenant.user.createMany({ data: many.map((id, i) => ({ id, name: `Many ${i} Example`, email: `many-${id}@integration.test`, passwordHash: "x", status: "ACTIVE" as const, accountType: "EMPLOYEE" as const, roleId })) });
    try {
      const chatId = await group("ana", ["ben"]);
      await tenant.buddyChatMember.createMany({ data: many.map((userId) => ({ chatId, userId })) });
      await mention("ana", chatId, "everyone");
      const later = new Date(Date.now() + 2 * HOUR);
      const next = () => inOrg(() => nextMissed(ORG, later));
      const seen = new Set<string>();
      for (let run = 0; run < 3; run++) {
        const people = await next();
        expect(people.length).toBeLessThanOrEqual(1_000);
        for (const id of people) seen.add(id);
      }
      expect([...seen].sort()).toEqual([...many, ids.ben].sort());
    } finally {
      await freshChats();
      await tenant.user.deleteMany({ where: { id: { in: many } } });
    }
  });
});

describe("new threads of a chat that is opened", () => {
  const threads = async (who: Who, chatId: number) => {
    const { newThreads, newThreadsMore } = await view(who, chatId);
    return { list: newThreads.map((t) => [t.rootSeq, t.lastSeq]), more: newThreadsMore };
  };
  it("those with a reply above the read mark that is not one's own, the newest first", async () => {
    const chatId = await group("ana", ["ben", "cara"]);
    const [one, two, three] = [(await sent("ana", chatId, "One")).seq, (await sent("ana", chatId, "Two")).seq, (await sent("ana", chatId, "Three")).seq];
    await sent("cara", chatId, "Read already", { threadSeq: three });
    const read = (await sent("ana", chatId, "Up to here")).seq;
    await call("ben", "put", `/chats/${chatId}/read`, { seq: read }).expect(200);
    expect(await threads("ben", chatId)).toEqual({ list: [], more: false });
    await sent("cara", chatId, "a", { threadSeq: one });
    const inTwo = (await sent("ana", chatId, "b", { threadSeq: two })).seq;
    const inOne = (await sent("cara", chatId, "c", { threadSeq: one })).seq;
    await sent("ben", chatId, "My own", { threadSeq: three });
    expect(await threads("ben", chatId)).toEqual({ list: [[one, inOne], [two, inTwo]], more: false });
    // A deleted reply is not new, and the one before it is.
    await call("cara", "delete", `/chats/${chatId}/messages/${inOne}`).expect(200);
    expect((await threads("ben", chatId)).list).toEqual([[two, inTwo], [one, inTwo - 1]]);
    await contact("ben", "cara", "BLOCK").expect(200);
    expect((await threads("ben", chatId)).list).toEqual([[two, inTwo]]);
    await call("ben", "put", `/chats/${chatId}/read`, { seq: inTwo }).expect(200);
    expect((await threads("ben", chatId)).list).toEqual([]);
    expect((await list("ben")).chats[0]).not.toHaveProperty("newThreads");
  });
  it("within what somebody may see: not from before they joined, not after they left; and nobody else gets any", async () => {
    const chatId = await group("ana", ["ben", "cara"]);
    const old = (await sent("ana", chatId, "Old root")).seq;
    await call("ana", "post", `/chats/${chatId}/members`, { userIds: [ids.dev] }).expect(200);
    await sent("ana", chatId, "In the old one", { threadSeq: old });
    const fresh = (await sent("ana", chatId, "New root")).seq;
    const reply = (await sent("ana", chatId, "In the new one", { threadSeq: fresh })).seq;
    // The replies to a first message they can't open stand in the main conversation.
    expect((await threads("dev", chatId)).list).toEqual([[fresh, reply]]);
    await call("ana", "delete", `/chats/${chatId}/members/${ids.dev}`).expect(200);
    await sent("ana", chatId, "After they left", { threadSeq: fresh });
    // Nothing is new for somebody who left: they read what they had, and there is no read mark any more.
    expect(await threads("dev", chatId)).toEqual({ list: [], more: false });
    await call("zed", "get", `/chats/${chatId}`).expect(404);
    await settings({ enabled: false });
    expect((await threads("ben", chatId)).list).toEqual([]);
  });
  it("twenty at most, and it says when there are more or when it did not look at everything", async () => {
    const chatId = await group("ana", ["ben"]);
    const { lastSeq } = await tenant.buddyChat.findUniqueOrThrow({ where: { id: chatId } });
    const row = (seq: number, threadSeq: number | null) => ({ chatId, seq, id: randomUUID(), clientId: randomUUID(), senderId: ids.ana, threadSeq, changeSeq: seq });
    const to = async (seq: number) => tenant.buddyChat.update({ where: { id: chatId }, data: { lastSeq: seq, lastChangeSeq: seq }, select: { id: true } });
    const roots = Array.from({ length: 21 }, (_, i) => lastSeq + 1 + i);
    await tenant.buddyMessage.createMany({ data: [...roots.map((seq) => row(seq, null)), ...roots.slice(0, 20).map((root, i) => row(lastSeq + 22 + i, root))] });
    await to(lastSeq + 41);
    const twenty = await threads("ben", chatId);
    expect([twenty.list.length, twenty.more, twenty.list[0]]).toEqual([20, false, [roots[19], lastSeq + 41]]);
    await tenant.buddyMessage.create({ data: row(lastSeq + 42, roots[20]), select: { seq: true } });
    await to(lastSeq + 42);
    expect(await threads("ben", chatId)).toMatchObject({ more: true, list: { length: 20 } });
    await to(lastSeq + 6_000);
    expect(await threads("ben", chatId)).toEqual({ list: [], more: true });
  });
});

it("erasing somebody takes their choices and the mentions of them", async () => {
  const chatId = await group("ana", ["ben"]);
  await mention("ana", chatId, "ben");
  await choose("ben", { notices: false }).expect(200);
  await inOrg(() => tenant.$transaction((tx) => eraseBuddyTx(tx, ids.ben, new Date())));
  expect([await tenant.buddyMention.count(), await tenant.buddyPersonChoice.count(), ORG.length > 0]).toEqual([0, 0, true]);
  expect(await inOrg(() => buddyEraseItems(tenant, ids.ben))).toEqual([]);
});
