/** Usage and health of Buddy Chat, with alerts (services/buddy/dashboard/). No mail can leave: nodemailer is a fake here, and the server it is given does not exist. */
import { randomUUID } from "node:crypto";
import { createServer, type AddressInfo, type Socket } from "node:net";
import { PrismaClient } from "@prisma/client";
import { BUDDY_DEFAULT_SETTINGS, type BuddyDashboard, type BuddyProblemCode } from "@timesheet/shared";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const mail = vi.hoisted(() => {
  Object.assign(process.env, { SMTP_HOST: "mail.invalid", SMTP_PORT: "1", SMTP_USER: "nobody@example.test", SMTP_PASS: "none" });
  return { sent: [] as { to: string; subject: string; html: string; bcc?: string[] }[], hosts: [] as string[] };
});
vi.mock("nodemailer", () => {
  const createTransport = (config: { host: string }) => {
    mail.hosts.push(config.host);
    return {
      verify: async () => true,
      close: () => undefined,
      sendMail: async (message: (typeof mail.sent)[number]) => {
        mail.sent.push(message);
        return { messageId: "fake", response: "250 fake" };
      }
    };
  };
  return { default: { createTransport }, createTransport };
});

import { controlPrisma } from "../../src/config/control-prisma.js";
import { TENANT_CLIENT_OMIT } from "../../src/config/prisma.js";
import { tenantContext } from "../../src/config/tenant-context.js";
import { applyVerdicts } from "../../src/services/buddy/dashboard/alerts.js";
import { countIfDue, countIsDue, readTotals } from "../../src/services/buddy/dashboard/daily.js";
import { learnSwitchedOn } from "../../src/services/buddy/dashboard/learn.js";
import { ensureState, keepCounting, pauseAlerts, saveNight } from "../../src/services/buddy/dashboard/state.js";
import { countsFinished, watchAll, watchWorkspace } from "../../src/services/buddy/dashboard/watch.js";
import type { Verdict } from "../../src/services/buddy/dashboard/verdicts.js";
import { rememberSwitch, switchedOn, switchIsKnown } from "../../src/services/buddy/switched-on.js";
import { forgetWorkspaceKeyCheck } from "../../src/services/buddy/workspace-key.js";
import { mysqlAdapter } from "../../src/utils/prisma-adapter.js";
import { encryptSecret } from "../../src/utils/encryption.js";
import { platformDayKey, platformDayStart, shiftDayKey } from "../../src/utils/platform-time.js";
import { buddyWatchTick } from "../../src/workers/buddy-watch.worker.js";
import { anonymously, call, closeWorld, denyRole, direct, freshChats, group, ids, inOrg, openWorld, ORG, putInPlan, send, sent, settings, tenant } from "../helpers/buddy-world.js";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const extra: string[] = [];
const notices = () => tenant.notification.findMany({ where: { category: "buddy.alert", userId: ids.sup }, orderBy: { createdAt: "asc" } });
/** Mail leaves after the notice was written. */
const mails = async (n: number) => {
  await vi.waitFor(() => expect(mail.sent.filter((m) => m.to.startsWith("chat-sup-")).length).toBeGreaterThanOrEqual(n), { timeout: 10_000 });
  return mail.sent.filter((m) => m.to.startsWith("chat-sup-"));
};
const watch = (at: Date) => inOrg(() => watchWorkspace(ORG, at));
const dashboard = async (days = 7): Promise<BuddyDashboard> => (await call("sup", "get", `/dashboard?days=${days}`).expect(200)).body;
const alert = (code: BuddyProblemCode) => tenant.buddyAlert.findUnique({ where: { code } });
const row = (at: Date, over: object, server = "another-server") => tenant.buddyHealthMinute.create({ data: { minute: Math.floor(at.getTime() / MINUTE), server, ...over } });
const clearRows = () => tenant.buddyHealthMinute.deleteMany({});
const NONE = Object.fromEntries((["KEYS", "SENDS", "LIVE", "CLEANUP", "STORAGE_HIGH", "STORAGE_FULL", "SENDING", "REVIEWERS", "REPORTS", "SCANNER", "DEFINITIONS", "INFECTED"] as const).map((c) => [c, { is: "UNKNOWN" }])) as Record<BuddyProblemCode, Verdict>;

beforeAll(async () => {
  await openWorld();
  const { id: roleId } = await tenant.role.findFirstOrThrow({ where: { name: "EMPLOYEE" } });
  for (let i = 0; i < 6; i++) {
    extra.push((await tenant.user.create({ data: { name: `Extra ${i} Example`, email: `extra-${i}-${ORG}@integration.test`, passwordHash: "x", status: "ACTIVE", accountType: "EMPLOYEE", roleId }, select: { id: true } })).id);
  }
}, 120_000);
/** Modules that are loaded anew bring database pools of their own. Left open, they use up the connections of the test server. */
let afresh = false;
const loadAfresh = () => {
  afresh = true;
  vi.resetModules();
};
afterEach(async () => {
  if (!afresh) return;
  afresh = false;
  await (await import("../../src/config/prisma.js")).disconnectAllTenantClients();
  await (await import("../../src/config/control-prisma.js")).controlPrisma.$disconnect();
});
beforeEach(async () => {
  await freshChats();
  // Mail of the test before has left by now.
  await new Promise((r) => setTimeout(r, 50));
  await tenant.notification.deleteMany({ where: { category: "buddy.alert" } });
  await tenant.globalNotificationSettings.updateMany({ data: { emailBuddyChatAlert: true } });
  mail.sent.length = 0;
});
afterAll(async () => {
  expect(mail.hosts.every((h) => h === "mail.invalid")).toBe(true);
  await tenant.notification.deleteMany({ where: { category: "buddy.alert" } });
  await tenant.emailLog.deleteMany({ where: { template: "buddy.alert" } });
  await tenant.buddyChatMember.deleteMany({});
  await tenant.user.deleteMany({ where: { id: { in: extra } } });
  await closeWorld();
});

describe("the alerts", () => {
  interface Case {
    code: BuddyProblemCode;
    off: string;
    words: RegExp;
    /** Makes the problem; `from` is the moment of the first look. */
    cause: (at: Date) => Promise<unknown>;
    solve: (at: Date) => Promise<unknown>;
  }
  const slow = async (at: Date) => {
    await clearRows();
    for (let i = 1; i <= 5; i++) await row(new Date(at.getTime() - i * MINUTE), { over10000: 4, under100: 1, connections: 5, people: 5 });
  };
  const good = async (at: Date) => {
    await clearRows();
    await row(new Date(at.getTime() - MINUTE), { sent: 20, under100: 20, connections: 5, people: 5 });
  };
  const storage = async (percent: number, at: Date) => {
    const planMb = 10240;
    const data = { storageBytes: BigInt(Math.round((planMb * 1024 * 1024 * percent) / 100)), storageAt: at, countingAt: at };
    await tenant.buddyDashboardState.upsert({ where: { id: "global" }, create: { id: "global", ...data }, update: data });
  };
  const nights = (failed: number, at: Date) => {
    const data = { nightDay: platformDayKey(at), nightAt: at, nightOk: failed === 0, nightUnfinished: false, nightsFailed: failed };
    return tenant.buddyDashboardState.upsert({ where: { id: "global" }, create: { id: "global", ...data }, update: data });
  };
  const cases: Case[] = [
    { code: "KEYS", off: "alertKeys", words: /can't be opened/, cause: async (at) => { await clearRows(); await row(at, { keysWrong: true }); }, solve: clearRows },
    { code: "SENDS", off: "alertFailedSends", words: /fail to save/, cause: async (at) => { await clearRows(); await row(at, { sent: 50, failedSends: 6 }); }, solve: good },
    { code: "LIVE", off: "alertSlowUpdates", words: /slow or stopped/, cause: slow, solve: good },
    { code: "CLEANUP", off: "alertCleanUp", words: /clean-up failed/, cause: (at) => nights(2, at), solve: (at) => nights(0, at) },
    { code: "STORAGE_HIGH", off: "alertStorage", words: /filling up/, cause: (at) => storage(82, at), solve: (at) => storage(50, at) },
    { code: "STORAGE_FULL", off: "alertStorage", words: /storage is full/, cause: (at) => storage(101, at), solve: (at) => storage(50, at) },
    { code: "SENDING", off: "alertUnusualSending", words: /unusual sending/, cause: async (at) => { await clearRows(); await row(at, { fastPeople: 2 }); }, solve: clearRows }
  ];
  it.each(cases)("$code: told once, again after a day, and once when it is solved", async ({ code, words, cause, solve }) => {
    const start = Date.now() + 2 * DAY; // the counters of this process are all older
    const at = (ms: number) => new Date(start + ms);
    await cause(at(0));
    await watch(at(0));
    expect((await notices()).map((n) => [n.link, words.test(n.title)])).toEqual([["/app/settings?tab=buddy&section=health", true]]);
    const [first] = await mails(1);
    expect(first.subject).toMatch(words);
    expect(first.bcc ?? []).toEqual([]);
    expect((await dashboard()).problems.map((p) => [p.code, p.alertOn])).toEqual([[code, true]]);
    // Still there: not repeated in the minutes and hours after, but the next day.
    for (const later of [MINUTE, 2 * HOUR, 23 * HOUR]) {
      await cause(at(later));
      await watch(at(later));
    }
    expect(await notices()).toHaveLength(1);
    await cause(at(DAY + MINUTE));
    await watch(at(DAY + MINUTE));
    expect(await notices()).toHaveLength(2);
    // Solved for ten minutes, there again for one, solved: no message for any of it.
    const end = DAY + HOUR;
    const looks = async (from: number, to: number, what: (at: Date) => Promise<unknown>) => {
      for (let ms = from; ms <= to; ms += 5 * MINUTE) {
        await what(at(ms));
        await watch(at(ms));
      }
    };
    await looks(end, end + 10 * MINUTE, solve);
    await looks(end + 15 * MINUTE, end + 15 * MINUTE, cause);
    await looks(end + 20 * MINUTE, end + 45 * MINUTE, solve);
    expect(await notices()).toHaveLength(2);
    expect((await alert(code))?.state).toBe("OPEN");
    await looks(end + 50 * MINUTE, end + 100 * MINUTE, solve);
    expect((await notices()).slice(2).map((n) => n.title)).toEqual([expect.stringMatching(/^Buddy Chat, solved: /)]);
    expect((await alert(code))?.state).toBe("SOLVED");
    expect((await dashboard()).problems).toEqual([]);
    expect(await mails(3)).toHaveLength(3);
  });
  it.each(cases)("$code: its switch off: shown, not told, also not when it is solved", async ({ code, off, cause, solve }) => {
    await settings({ [off]: false });
    const start = Date.now() + 2 * DAY;
    await cause(new Date(start));
    await watch(new Date(start));
    expect((await dashboard()).problems.map((p) => [p.code, p.alertOn])).toEqual([[code, false]]);
    for (let ms = MINUTE; ms <= 41 * MINUTE; ms += 5 * MINUTE) {
      await solve(new Date(start + ms));
      await watch(new Date(start + ms));
    }
    expect((await alert(code))?.state).toBe("SOLVED");
    expect(await notices()).toEqual([]);
    expect(mail.sent).toEqual([]);
  });
  it.each(cases)("$code: two servers at once tell once", async ({ code, cause }) => {
    const at = new Date(Date.now() + 2 * DAY);
    await cause(at);
    const second = new PrismaClient({ adapter: mysqlAdapter(process.env.DATABASE_URL ?? ""), omit: TENANT_CLIENT_OMIT }) as unknown as PrismaClient;
    const elsewhere = <T>(work: () => Promise<T>) => tenantContext.run({ orgId: ORG, orgSlug: ORG, client: second }, work);
    try {
      // Whole looks, and then the step after the turn was taken, as if both had got it.
      await Promise.all([watch(at), elsewhere(() => watchWorkspace(ORG, at)), watch(at), elsewhere(() => watchWorkspace(ORG, at))]);
      expect(await notices()).toHaveLength(1);
      const again = new Date(at.getTime() + DAY + MINUTE);
      const found = { ...NONE, [code]: { is: "BAD", amount: 90 } };
      const apply = () => applyVerdicts(found, { ...BUDDY_DEFAULT_SETTINGS, enabled: true }, again);
      await Promise.all([inOrg(apply), elsewhere(apply), inOrg(apply), elsewhere(apply)]);
      expect(await notices()).toHaveLength(2);
      const solved = { ...NONE, [code]: { is: "GOOD" } };
      const end = (minutes: number) => () => applyVerdicts(solved, { ...BUDDY_DEFAULT_SETTINGS, enabled: true }, new Date(again.getTime() + minutes * MINUTE));
      await Promise.all([inOrg(end(1)), elsewhere(end(1))]);
      await Promise.all([inOrg(end(32)), elsewhere(end(32)), inOrg(end(32)), elsewhere(end(32))]);
      expect(await notices()).toHaveLength(3);
    } finally {
      await second.$disconnect();
    }
  });
  it("a first problem that two servers find together is one row and one message", async () => {
    const found = { ...NONE, SENDS: { is: "BAD" } } as typeof NONE;
    await Promise.all(Array.from({ length: 6 }, () => inOrg(() => applyVerdicts(found, { ...BUDDY_DEFAULT_SETTINGS, enabled: true }, new Date()))));
    expect(await tenant.buddyAlert.count()).toBe(1);
    expect(await notices()).toHaveLength(1);
  });
  it("nobody could be told: the next look tries again", async () => {
    const found = { ...NONE, SENDS: { is: "BAD" } } as typeof NONE;
    const look = (ms: number) => inOrg(() => applyVerdicts(found, { ...BUDDY_DEFAULT_SETTINGS, enabled: true }, new Date(Date.now() + ms)));
    const admins = await tenant.user.findMany({ where: { status: "ACTIVE", role: { name: "SUPER_ADMIN" } }, select: { id: true } });
    const only = { where: { id: { in: admins.map((a) => a.id) } } };
    await tenant.user.updateMany({ ...only, data: { status: "INACTIVE" } });
    try {
      await look(0);
      expect((await alert("SENDS"))?.toldAt).toBeNull();
    } finally {
      await tenant.user.updateMany({ ...only, data: { status: "ACTIVE" } });
    }
    await look(MINUTE);
    expect(await notices()).toHaveLength(1);
  });
  describe("coming and going", () => {
    const start = Date.now() + 2 * DAY;
    const apply = (minutes: number, code: BuddyProblemCode, verdict: Verdict) => inOrg(() => applyVerdicts({ ...NONE, [code]: verdict }, { ...BUDDY_DEFAULT_SETTINGS, enabled: true }, new Date(start + minutes * MINUTE)));
    const titles = async () => (await notices()).map((n) => (/, solved: /.test(n.title) ? "solved" : "told"));
    const [bad, good]: Verdict[] = [{ is: "BAD" }, { is: "GOOD" }];

    it("told once a day and solved once, however often it comes back", async () => {
      for (let round = 0; round < 8; round++) {
        await apply(round * 60, "SENDS", bad);
        await apply(round * 60 + 5, "SENDS", good);
        await apply(round * 60 + 40, "SENDS", good);
        expect((await alert("SENDS"))?.state).toBe("SOLVED");
      }
      expect(await titles()).toEqual(["told", "solved"]);
      // Back again, and a day after the message it is still there: told, and then solved once.
      await apply(10 * 60, "SENDS", bad);
      await apply(24 * 60 - 1, "SENDS", bad);
      expect(await titles()).toHaveLength(2);
      await apply(24 * 60 + 1, "SENDS", bad);
      await apply(24 * 60 + 5, "SENDS", good);
      await apply(24 * 60 + 40, "SENDS", good);
      await apply(24 * 60 + 80, "SENDS", good);
      expect(await titles()).toEqual(["told", "solved", "told", "solved"]);
    });
    it("messages that still fail now and then begin the quiet time again", async () => {
      await apply(0, "SENDS", bad);
      await apply(1, "SENDS", good);
      await apply(20, "SENDS", { is: "DOUBT" });
      await apply(35, "SENDS", good);
      expect((await alert("SENDS"))?.state).toBe("OPEN");
      // Nobody sends: not known, and the quiet time goes on.
      await apply(50, "SENDS", { is: "UNKNOWN" });
      await apply(66, "SENDS", good);
      expect(await titles()).toEqual(["told", "solved"]);
    });
    it("slow deliveries are not solved by quiet minutes, only by fast ones", async () => {
      await apply(0, "LIVE", { is: "BAD", slow: true });
      // Slow at first and stopped later is slow as well.
      await apply(1, "LIVE", { is: "BAD", slow: false });
      for (let minute = 2; minute < 200; minute += 9) await apply(minute, "LIVE", { is: "GOOD", quiet: true });
      expect((await alert("LIVE"))?.state).toBe("OPEN");
      await apply(200, "LIVE", good);
      await apply(231, "LIVE", { is: "GOOD", quiet: true });
      expect((await alert("LIVE"))?.state).toBe("OPEN");
      await apply(232, "LIVE", good);
      expect(await titles()).toEqual(["told", "solved"]);
    });
    it("updates that had only stopped are solved when people are connected again", async () => {
      await apply(0, "LIVE", { is: "BAD", slow: false });
      await apply(1, "LIVE", { is: "GOOD", quiet: true });
      await apply(32, "LIVE", { is: "GOOD", quiet: true });
      expect(await titles()).toEqual(["told", "solved"]);
    });
  });
  it("switched off while something is wrong: no message, nothing solved, and no second message within a day after it is on again", async () => {
    const at = (ms: number) => new Date(Date.now() + 2 * DAY + ms);
    await row(at(0), { sent: 1, failedSends: 9 });
    await watch(at(0));
    expect(await notices()).toHaveLength(1);
    const save = async (enabled: boolean) => {
      const { version, settings: now } = (await call("sup", "get", "/settings").expect(200)).body;
      await call("sup", "put", "/settings", { version, settings: { ...now, enabled } }).expect(200);
    };
    await save(false);
    expect((await alert("SENDS"))?.state).toBe("PAUSED");
    for (let ms = MINUTE; ms < 50 * MINUTE; ms += 10 * MINUTE) await watch(at(ms));
    expect(await dashboard()).toMatchObject({ status: "OFF", off: { reason: "OFF" }, problems: [] });
    await save(true);
    await row(at(60 * MINUTE), { sent: 1, failedSends: 9 });
    await watch(at(60 * MINUTE));
    expect((await alert("SENDS"))?.state).toBe("OPEN");
    expect(await notices()).toHaveLength(1);
  });
  it("in a plan without Buddy Chat: paused too, and the reason is shown with what was counted", async () => {
    await inOrg(() => countIfDue(new Date()));
    await row(new Date(), { failedSends: 9 });
    await watch(new Date());
    await putInPlan(false);
    await watch(new Date(Date.now() + 2 * MINUTE));
    expect((await alert("SENDS"))?.state).toBe("PAUSED");
    const view = await dashboard();
    expect(view).toMatchObject({ status: "OFF", off: { reason: "NOT_IN_PLAN" }, problems: [] });
    expect(view.countedAt).not.toBeNull();
    expect(await notices()).toHaveLength(1);
  });
  it("the email copy has its own switch; the bell does not", async () => {
    await tenant.globalNotificationSettings.updateMany({ data: { emailBuddyChatAlert: false } });
    await row(new Date(), { failedSends: 9 });
    await watch(new Date());
    await new Promise((r) => setTimeout(r, 300));
    expect(await notices()).toHaveLength(1);
    expect(mail.sent).toEqual([]);
  });
  it("a role that may not use Buddy Chat is told all the same", async () => {
    await denyRole("SUPER_ADMIN");
    await row(new Date(), { failedSends: 9 });
    await watch(new Date());
    expect(await notices()).toHaveLength(1);
    await dashboard();
  });
  it("few failures, or few of many, are no problem", async () => {
    await row(new Date(), { sent: 1, failedSends: 5 });
    await watch(new Date());
    await clearRows();
    await row(new Date(Date.now() + 2 * MINUTE), { sent: 200, failedSends: 10 });
    await watch(new Date(Date.now() + 2 * MINUTE));
    expect(await tenant.buddyAlert.count()).toBe(0);
  });
});

describe("where the numbers of the alerts come from", () => {
  it("nights: failed twice in a row, not twice in one night", async () => {
    const night = (ok: boolean, day: number) => inOrg(() => saveNight({ finishedAt: new Date(Date.now() + day * DAY).toISOString(), ok, unfinished: false, messagesDeleted: 0, chatsHeld: 0, ownersChosen: 0 }, new Date(Date.now() + day * DAY)));
    const failed = async () => (await tenant.buddyDashboardState.findFirstOrThrow()).nightsFailed;
    await night(false, 0);
    await night(false, 0);
    expect(await failed()).toBe(1);
    await night(false, 1);
    expect(await failed()).toBe(2);
    await night(true, 2);
    expect(await failed()).toBe(0);
  });
  const failedNight = (day: number) => {
    const at = new Date(Date.now() + day * DAY);
    return inOrg(() => saveNight({ finishedAt: at.toISOString(), ok: false, unfinished: false, messagesDeleted: 0, chatsHeld: 0, ownersChosen: 0 }, at));
  };
  it("nights before a switch-off do not count after it, not even with one that fails then", async () => {
    const problems = async (day: number, ms: number) => {
      await watch(new Date(Date.now() + day * DAY + ms));
      return (await dashboard()).problems.map((p) => p.code);
    };
    await failedNight(0);
    await failedNight(1);
    await tenant.$transaction((tx) => pauseAlerts(tx));
    // Weeks later it is on again.
    expect(await problems(30, 0)).toEqual([]);
    await failedNight(30);
    expect(await problems(30, 2 * MINUTE)).toEqual([]);
    await failedNight(31);
    expect(await problems(31, 4 * MINUTE)).toEqual(["CLEANUP"]);
    expect(await notices()).toHaveLength(1);
  });
  it("a night that is repeated on the day of a switch-off counts once", async () => {
    await failedNight(0);
    await tenant.$transaction((tx) => pauseAlerts(tx));
    await failedNight(0);
    expect((await tenant.buddyDashboardState.findFirstOrThrow()).nightsFailed).toBe(1);
  });
});

describe("the numbers", () => {
  const count = async (at = new Date()) => inOrg(() => countIfDue(at));
  const seed = async (chatId: number, senders: string[], at = new Date()) => {
    for (const senderId of senders) {
      const { lastSeq } = await tenant.buddyChat.update({ where: { id: chatId }, data: { lastSeq: { increment: 1 }, lastMessageAt: at }, select: { lastSeq: true } });
      await tenant.buddyMessage.create({ data: { chatId, seq: lastSeq, id: randomUUID(), clientId: randomUUID(), senderId, sentAt: at }, select: { seq: true } });
    }
  };
  const today = platformDayKey(new Date());
  /** What was counted for today, as if it had been yesterday. */
  const asYesterday = () => tenant.buddyDailyTotal.updateMany({ data: { day: shiftDayKey(today, -1) } });

  it("active: who wrote, or read a message sent in the time; not who was only added", async () => {
    const chatId = await group("ana", ["ben", "cara", "dev"]);
    expect((await readNow()).active1).toBe(0);
    const message = await sent("ana", chatId, "Hello");
    await call("ben", "put", `/chats/${chatId}/read`, { seq: message.seq });
    const read = await tenant.buddyChatMember.findMany({ where: { chatId, lastReadSeq: { gte: message.seq } }, select: { userId: true } });
    expect(read.map((r) => r.userId).sort()).toEqual([ids.ben]);
    expect(await readNow()).toMatchObject({ active1: 2, active7: 2, active30: 2, messages: 1, groups: 1, directChats: 0 });
    // Somebody whose account was closed is nobody who can use it.
    await tenant.user.update({ where: { id: ids.ana }, data: { status: "INACTIVE" } });
    await tenant.buddyDailyTotal.deleteMany({});
    expect((await readNow()).active1).toBe(1);

    async function readNow() {
      await tenant.buddyDashboardState.updateMany({ data: { countingAt: null } });
      await count();
      return (await inOrg(() => readTotals(today, today))).get(today)!;
    }
  });
  it("7 and 30 days, and a day that is over keeps its number", async () => {
    const chatId = await group("ana", ["ben", "cara"]);
    await tenant.buddyChatMember.updateMany({ where: { chatId }, data: { joinedAt: new Date(Date.now() - 60 * DAY) } });
    await seed(chatId, [ids.cara], new Date(Date.now() - 20 * DAY));
    await seed(chatId, [ids.ben], new Date(Date.now() - 4 * DAY));
    await seed(chatId, [ids.ana]);
    await count();
    const now = () => inOrg(() => readTotals(shiftDayKey(today, -2), shiftDayKey(today, 1)));
    expect((await now()).get(today)).toMatchObject({ active1: 1, active7: 2, active30: 3, messages: 1 });
    await tenant.buddyMessage.deleteMany({ where: { senderId: ids.ana } });
    await count(new Date(Date.now() + DAY));
    const after = await now();
    expect(after.get(today)).toMatchObject({ active1: 1, messages: 1 });
    expect(after.get(shiftDayKey(today, 1))).toMatchObject({ active1: 0, messages: 0 });
    expect(after.has(shiftDayKey(today, -1))).toBe(false);
  });
  it("fewer than 5 people: no number, and none that gives it away; 5 are shown", async () => {
    const chatId = await group("ana", ["ben"]);
    await tenant.buddyChatMember.createMany({ data: extra.map((userId) => ({ chatId, userId, role: "MEMBER" })) as never });
    await seed(chatId, extra.slice(0, 4));
    await count();
    let view = await dashboard();
    expect(view.use).toMatchObject({ today: { count: "FEW", percent: "FEW" }, week: { count: null }, month: { count: null }, messages: { now: { total: null, hiddenDays: 0, unknownDays: 7 } }, groups: 1 });
    expect(view.series.at(-1)).toMatchObject({ day: today, active: "FEW", messages: "FEW" });
    expect(JSON.stringify(view)).not.toMatch(/"(count|messages|total)":4\b/);
    await seed(chatId, [extra[4]]);
    await tenant.buddyDashboardState.updateMany({ data: { countingAt: null } });
    await count();
    view = await dashboard();
    expect(view.use.today.count).toBe(5);
    expect(view.series.at(-1)?.messages).toBe(5);
    expect(view.use.messages.now).toEqual({ total: null, hiddenDays: 0, unknownDays: 7 });
    await asYesterday();
    view = await dashboard();
    expect(view.use).toMatchObject({ today: { count: null, before: 5 }, week: { count: 5 }, month: { count: 5 }, messages: { now: { total: 5, hiddenDays: 0, unknownDays: 6 } } });
  });
  it("one who writes and four who read: what the one wrote is not shown, nor what failed or was reconnected", async () => {
    const chatId = await group("ana", ["ben"]);
    await tenant.buddyChatMember.createMany({ data: extra.map((userId) => ({ chatId, userId, role: "MEMBER", joinedAt: new Date(Date.now() - HOUR) })) as never });
    await seed(chatId, Array.from({ length: 7 }, () => extra[0]));
    await tenant.buddyChatMember.updateMany({ where: { chatId, userId: { in: extra.slice(1, 5) } }, data: { lastReadSeq: 7 } });
    await row(new Date(), { failedSends: 3, reconnects: 11, connections: 2, people: 2 });
    await row(new Date(Date.now() - MINUTE), { connections: 2, people: 2 });
    await count();
    const [view, state] = [await dashboard(), (await inOrg(() => readTotals(today, today))).get(today)];
    expect(state).toMatchObject({ active1: 5, messages: 7, writers: 1, connectedPeople: 2 });
    expect(view.use.today.count).toBe(5);
    expect(view.series.at(-1)).toMatchObject({ active: 5, messages: "FEW", failedSends: "FEW", reconnects: "FEW" });
    await asYesterday();
    const { use, health } = await dashboard();
    for (const total of [use.messages, health.failedSends, health.reconnects]) expect(total.now).toMatchObject({ total: null, hiddenDays: 1 });
  });
  it("failed sends are shown when 5 people wrote, reconnects when 5 were connected at once", async () => {
    const put = (back: number, totals: Record<string, number>) => tenant.buddyDailyTotal.createMany({ data: Object.entries(totals).map(([measure, value]) => ({ day: shiftDayKey(today, -back), measure, value, updatedAt: new Date() })) });
    const both = { active1: 30, messages: 90, failedSends: 4, reconnects: 6 };
    await put(0, { ...both, writers: 5, connectedPeople: 4 });
    await put(1, { ...both, writers: 4, connectedPeople: 5 });
    // Counted before these numbers existed.
    await put(2, both);
    expect((await dashboard()).series.slice(-3).map((d) => [d.messages, d.failedSends, d.reconnects])).toEqual([["FEW", "FEW", "FEW"], ["FEW", "FEW", 6], [90, 4, "FEW"]]);
  });
  it.each([7, 30, 90])("%i days: as many full days on both sides, ending yesterday, and today by itself", async (days) => {
    // Every day has its own number of messages, so that a total says which days are in it.
    const messagesOf = (back: number) => 1_000 + back * back;
    const rows = Array.from({ length: Math.max(2 * days + 3, 40) }, (_, back) => ({ messages: messagesOf(back), writers: 9, failedSends: back, active1: 100 + back, active7: 200 + back, active30: 300 + back, people: 1_000, under100: back === 0 || back > days ? 0 : 5, over10000: back === 0 ? 50 : 0 }))
      .flatMap((totals, back) => Object.entries(totals).map(([measure, value]) => ({ day: shiftDayKey(today, -back), measure, value, updatedAt: new Date() })));
    await tenant.buddyDailyTotal.createMany({ data: rows });
    const sum = (from: number, to: number, of: (back: number) => number) => Array.from({ length: to - from + 1 }, (_, i) => of(from + i)).reduce((a, b) => a + b, 0);
    const { use, health, series } = await dashboard(days);
    const whole = (total: number) => ({ total, hiddenDays: 0, unknownDays: 0 });
    expect(use.messages).toEqual({ now: whole(sum(1, days, messagesOf)), before: whole(sum(days + 1, 2 * days, messagesOf)) });
    expect(health.failedSends).toEqual({ now: whole(sum(1, days, (b) => b)), before: whole(sum(days + 1, 2 * days, (b) => b)) });
    expect([use.today, use.week, use.month].map((f) => [f.count, f.before])).toEqual([[100, 101], [201, 208], [301, 331]]);
    // The slow deliveries of today are not in the period.
    expect(health.delivery).toEqual({ now: { half: { underMs: 100 }, most: { underMs: 100 } }, before: null });
    expect(series.map((d) => d.day)).toEqual(Array.from({ length: days + 1 }, (_, i) => shiftDayKey(today, i - days)));
    expect(series.slice(0, -1).reduce((n, d) => n + (d.messages as number), 0)).toBe(use.messages.now.total);
  });
  it("a day of few people that is today is hidden by itself, and leaves no trace in a total", async () => {
    const put = (back: number, totals: Record<string, number>) => tenant.buddyDailyTotal.createMany({ data: Object.entries(totals).map(([measure, value]) => ({ day: shiftDayKey(today, -back), measure, value, updatedAt: new Date() })) });
    for (let back = 1; back <= 14; back++) await put(back, { messages: 100, writers: 9, reconnects: 10, connectedPeople: 9, failedSends: 1 });
    const before = await dashboard();
    await put(0, { active1: 30, messages: 37, writers: 1, reconnects: 41, connectedPeople: 2, failedSends: 43 });
    const after = await dashboard();
    expect(after.series.at(-1)).toMatchObject({ day: today, active: 30, messages: "FEW", failedSends: "FEW", reconnects: "FEW" });
    expect([after.use.messages, after.health.failedSends, after.health.reconnects]).toEqual([before.use.messages, before.health.failedSends, before.health.reconnects]);
  });
  it("storage is in whole megabytes, so that two days do not tell how much one person wrote", async () => {
    await tenant.buddyDailyTotal.create({ data: { day: today, measure: "storageBytes", value: 5_300_001, updatedAt: new Date() } });
    await inOrg(ensureState);
    await tenant.buddyDashboardState.updateMany({ data: { storageBytes: 5_300_001, storageAt: new Date() } });
    const view = await dashboard();
    expect([view.storage.usedBytes, view.series.at(-1)?.storageBytes]).toEqual([6 * 1024 * 1024, 6 * 1024 * 1024]);
  });
  it("a count reads the day from the index alone, and one entry for what somebody wrote last", async () => {
    const chatId = await group("ana", ["ben"]);
    await tenant.buddyMessage.createMany({ data: Array.from({ length: 2_000 }, (_, i) => ({ chatId, seq: i + 10, id: randomUUID(), clientId: randomUUID(), senderId: i % 2 ? ids.ana : ids.ben, sentAt: new Date(Date.now() - i * 5 * MINUTE) })) });
    await tenant.$queryRaw`ANALYZE TABLE BuddyMessage`;
    const asked: string[] = [];
    const client = new PrismaClient({ adapter: mysqlAdapter(process.env.DATABASE_URL ?? ""), omit: TENANT_CLIENT_OMIT, log: [{ emit: "event", level: "query" }] }) as unknown as PrismaClient;
    (client as unknown as { $on: (e: string, f: (q: { query: string }) => void) => void }).$on("query", (q) => asked.push(q.query));
    await tenantContext.run({ orgId: ORG, orgSlug: ORG, client }, () => countIfDue(new Date()));
    await client.$disconnect();
    const [from, to] = [platformDayStart(today), platformDayStart(shiftDayKey(today, 1))];
    const explain = async (what: string, ...values: Date[]) => {
      const [query] = asked.filter((q) => q.includes(what));
      return tenant.$queryRawUnsafe<{ table: string; key: string; Extra: string }[]>(`EXPLAIN ${query}`, ...values);
    };
    const [day] = await explain("AS writers", from, to);
    expect(day.key).toBe("BuddyMessage_kind_sentAt_senderId_idx");
    expect(day.Extra).toMatch(/Using index(?! condition)/);
    const wrote = (await explain("AS wrote", to, to)).find((step) => step.table === "w");
    expect(wrote?.key).toBe("BuddyMessage_senderId_sentAt_idx");
    expect(wrote?.Extra).not.toMatch(/filesort/);
  });
  it("a hidden day is hidden in every range, and what is left out is said", async () => {
    const put = (back: number, totals: Record<string, number>) => tenant.buddyDailyTotal.createMany({ data: Object.entries(totals).map(([measure, value]) => ({ day: shiftDayKey(today, -back), measure, value, updatedAt: new Date() })) });
    await put(0, { people: 40, active1: 10 });
    await put(1, { active1: 3, active7: 20, active30: 30, messages: 100, writers: 8, failedSends: 1, reconnects: 2, connectedPeople: 9 });
    await put(2, { active1: 3, messages: 17, writers: 3, failedSends: 0, reconnects: 0, connectedPeople: 3 });
    await put(9, { active1: 9, messages: 50, writers: 6 });
    const [week, month] = [await dashboard(7), await dashboard(30)];
    expect(week.use.messages).toEqual({ now: { total: 100, hiddenDays: 1, unknownDays: 5 }, before: { total: 50, hiddenDays: 0, unknownDays: 6 } });
    expect(month.use.messages.now).toEqual({ total: 150, hiddenDays: 1, unknownDays: 27 });
    expect(week.use.today).toEqual({ count: 10, percent: 25, before: "FEW" });
    expect(JSON.stringify([week, month])).not.toMatch(/\b1[176]7\b|:17\b/);
    expect(month.series).toHaveLength(31);
    expect(month.series[0]).toEqual({ day: shiftDayKey(today, -30), active: null, messages: null, failedSends: null, reconnects: null, delivery: null, storageBytes: null });
  });
  it("storage is an estimate of Buddy Chat's tables, and totals older than 13 months go", async () => {
    await tenant.buddyDailyTotal.create({ data: { day: shiftDayKey(today, -398), measure: "messages", value: 1, updatedAt: new Date() } });
    await tenant.buddyDailyTotal.create({ data: { day: shiftDayKey(today, -396), measure: "messages", value: 1, updatedAt: new Date() } });
    await count();
    expect((await tenant.buddyDailyTotal.findMany({ where: { day: { lt: today } } })).map((r) => r.day)).toEqual([shiftDayKey(today, -396)]);
    const { storage } = await dashboard();
    expect(storage.usedBytes).toBeGreaterThan(16_384);
    expect(storage.measuredAt).not.toBeNull();
    // The connection is as it was.
    const [{ v }] = await tenant.$queryRaw<{ v: string }[]>`SELECT VERSION() AS v`;
    if (!/mariadb/i.test(v)) {
      const left = await inOrg(async () => (await import("../../src/config/prisma.js")).prisma.$queryRaw<{ s: bigint }[]>`SELECT @@SESSION.information_schema_stats_expiry AS s`);
      expect(Number(left[0].s)).toBe(86_400);
    }
  });
  it("one server counts, and only every ten minutes", async () => {
    const at = new Date();
    await Promise.all([1, 2, 3].map(() => count(at)));
    const { countedAt } = await tenant.buddyDashboardState.findFirstOrThrow();
    await count(new Date(at.getTime() + 9 * MINUTE));
    expect((await tenant.buddyDashboardState.findFirstOrThrow()).countedAt).toEqual(countedAt);
    await count(new Date(at.getTime() + 10 * MINUTE));
    expect((await tenant.buddyDashboardState.findFirstOrThrow()).countedAt).not.toEqual(countedAt);
  });
});

describe("one count at a time", () => {
  const counting = async () => (await tenant.buddyDashboardState.findFirstOrThrow()).countingAt!.getTime();
  /** The workspace's client, but the first question of a count is answered by `answer`. */
  const withPeople = (answer: () => Promise<never[]>) => <T>(work: () => Promise<T>) => {
    const user = new Proxy(tenant.user, { get: (target, key) => (key === "findMany" ? answer : Reflect.get(target, key)) });
    const client = new Proxy(tenant, { get: (target, key) => (key === "user" ? user : Reflect.get(target, key)) });
    return tenantContext.run({ orgId: ORG, orgSlug: ORG, client }, work);
  };
  const midnight = platformDayStart(shiftDayKey(platformDayKey(new Date()), 1)).getTime();
  const at = (ms: number) => new Date(midnight + ms);

  it("one that fails is tried again after ten minutes, not every minute, also on a new day", async () => {
    let tries = 0;
    const failing = withPeople(async () => {
      tries += 1;
      throw new Error("down");
    });
    await inOrg(ensureState);
    await tenant.buddyDashboardState.updateMany({ data: { countingAt: at(-6 * MINUTE), countedAt: at(-6 * MINUTE) } });
    for (let ms = MINUTE; ms <= 12 * MINUTE; ms += MINUTE) await failing(() => countIfDue(at(ms))).catch(() => undefined);
    // At once on the new day, and ten minutes later.
    expect(tries).toBe(2);
  });
  it("one that takes long is not joined by a second one, over midnight and over ten minutes", async () => {
    let tries = 0;
    let finish = () => {};
    const slow = withPeople(() => {
      tries += 1;
      return new Promise((resolve) => {
        finish = () => resolve([]);
      });
    });
    await inOrg(ensureState);
    await tenant.buddyDashboardState.updateMany({ data: { countingAt: null, countedAt: at(-20 * MINUTE) } });
    const first = slow(() => countIfDue(at(-MINUTE / 2)));
    await vi.waitFor(() => expect(tries).toBe(1));
    // Another server, half a minute later: the day is new, but the first one is still at it.
    await slow(() => countIfDue(at(10_000)));
    expect(tries).toBe(1);
    finish();
    await first;
    await inOrg(async () => {
      const taken = at(0);
      await tenant.buddyDashboardState.updateMany({ data: { countingAt: taken } });
      await keepCounting(taken, () => new Promise((resolve) => setTimeout(resolve, 400)), 50);
    });
    expect(await counting()).toBeGreaterThan(midnight + 100);
  });
  it("is due at once on a new day, when nobody is counting", () => {
    const due = (last: number, now: number) => countIsDue({ countingAt: at(last) }, at(now));
    expect([due(-3 * MINUTE, 1), due(-MINUTE, 1), due(-MINUTE, MINUTE + 1), due(MINUTE, 9 * MINUTE), due(MINUTE, 11 * MINUTE)]).toEqual([true, false, true, false, true]);
  });
});

describe("the answer", () => {
  it("is for super admins only, for 7, 30 or 90 days, and works for one who may not use the chat", async () => {
    await anonymously("get", "/dashboard").expect(401);
    for (const who of ["ana", "dev"] as const) await call(who, "get", "/dashboard").expect(403);
    await tenant.user.update({ where: { id: ids.sup }, data: { accountType: "SYSTEM" } });
    for (const days of [7, 30, 90]) expect((await dashboard(days)).series).toHaveLength(days + 1);
    expect((await call("sup", "get", "/dashboard").expect(200)).body.days).toBe(30);
    for (const days of ["8", "abc", "0"]) await call("sup", "get", `/dashboard?days=${days}`).expect(422);
  });
  it("before anything was counted: not known, never 0", async () => {
    const view = await dashboard();
    expect(view).toMatchObject({
      status: "UNKNOWN", off: null, problems: [], checkedAt: null, countedAt: null,
      use: { people: null, today: { count: null, percent: null, before: null }, messages: { now: { total: null, hiddenDays: 0, unknownDays: 7 } }, groups: null },
      health: { connections: null, deliveryNow: null, cleanUp: null, keys: "OPEN" },
      storage: { usedBytes: null, percent: null, measuredAt: null }
    });
  });
  it("holds no name, id or title, and neither do the tables behind it", async () => {
    const chatId = await group("ana", ["ben", "cara"]);
    await sent("ana", chatId, "Zebra secret");
    await watch(new Date());
    await inOrg(() => countIfDue(new Date()));
    expect(await tenant.buddyDailyTotal.count()).toBeGreaterThan(10);
    const chat = await tenant.buddyChat.findUniqueOrThrow({ where: { id: chatId } });
    const all = JSON.stringify([await dashboard(), await tenant.buddyDailyTotal.findMany(), await tenant.buddyHealthMinute.findMany(), await tenant.buddyDashboardState.findMany(), await tenant.buddyAlert.findMany()], (_, v) => (typeof v === "bigint" ? Number(v) : v));
    for (const secret of [...Object.values(ids), ...extra, "Ana", "Ben", "Zebra", "Example", "@integration", String((chat as { publicId?: string }).publicId ?? "no-such-id")]) expect(all).not.toContain(secret);
  });
  it("does not read chats, members or messages", async () => {
    const asked: string[] = [];
    const client = new PrismaClient({ adapter: mysqlAdapter(process.env.DATABASE_URL ?? ""), omit: TENANT_CLIENT_OMIT, log: [{ emit: "event", level: "query" }] }) as unknown as PrismaClient;
    (client as unknown as { $on: (e: string, f: (q: { query: string }) => void) => void }).$on("query", (q) => asked.push(q.query));
    const { getBuddyDashboard } = await import("../../src/services/buddy/dashboard/view.js");
    await tenantContext.run({ orgId: ORG, orgSlug: ORG, client }, () => getBuddyDashboard(90, ids.sup));
    await client.$disconnect();
    expect(asked.length).toBeGreaterThan(3);
    expect(asked.filter((q) => /BuddyMessage|BuddyChat`|BuddyChatMember/.test(q))).toEqual([]);
  });
});

describe("the job", () => {
  it("asks nothing where Buddy Chat is on nowhere, finds a workspace by its first request, and forgets it when it is off", async () => {
    for (const orgId of switchedOn()) rememberSwitch(orgId, false);
    await buddyWatchTick();
    expect(await tenant.buddyDashboardState.count()).toBe(0);
    await call("ana", "get", "/status").expect(200);
    expect(switchedOn()).toEqual([ORG]);
    await buddyWatchTick();
    expect((await dashboard()).status).toBe("WORKING");
    await countsFinished();
    expect((await tenant.buddyDashboardState.findFirstOrThrow()).countedAt).not.toBeNull();
    await settings({ enabled: false });
    await watchAll(new Date(Date.now() + 2 * MINUTE));
    await countsFinished();
    expect(switchedOn()).toEqual([]);
  });
  it("a workspace that is gone is forgotten, and does not keep the others waiting", async () => {
    for (const orgId of switchedOn()) rememberSwitch(orgId, false);
    rememberSwitch("org-that-is-gone", true);
    rememberSwitch(ORG, true);
    await watchAll();
    expect(switchedOn()).toEqual([ORG]);
    expect((await tenant.buddyDashboardState.findFirstOrThrow()).checkedAt).not.toBeNull();
  });
});

/** Damaged: what a key of another ring looks like to this server. */
async function withWrongKeys(work: () => Promise<void>): Promise<void> {
  const { wrappedKey } = await tenant.buddyWorkspaceKey.findFirstOrThrow({ select: { wrappedKey: true } });
  await tenant.buddyWorkspaceKey.updateMany({ data: { wrappedKey: `${wrappedKey.slice(0, -6)}${wrappedKey.endsWith("AAAAAA") ? "BBBBBB" : "AAAAAA"}` } });
  forgetWorkspaceKeyCheck(ORG);
  try {
    await work();
  } finally {
    await tenant.buddyWorkspaceKey.updateMany({ data: { wrappedKey } });
    forgetWorkspaceKeyCheck(ORG);
  }
}

describe("the rows of the servers", () => {
  const OLD = "an-old-row";
  const cleared = async (at: Date) => {
    await row(new Date(at.getTime() - 4 * DAY), {}, OLD);
    await watch(at);
    return (await tenant.buddyHealthMinute.count({ where: { server: OLD } })) === 0;
  };
  it("are cleared outside the plan too", async () => {
    await putInPlan(false);
    expect(await cleared(new Date(Date.now() + 5 * DAY))).toBe(true);
  });
  it("and on a server whose keys do not open the chats", () =>
    withWrongKeys(async () => {
      expect(await cleared(new Date(Date.now() + 6 * DAY))).toBe(true);
    }));
});

describe("the settings of the alerts", () => {
  it("old stored settings load with everything on and 80%, and a form that does not know them keeps them", async () => {
    const old: Record<string, unknown> = { ...BUDDY_DEFAULT_SETTINGS, enabled: true, alertStorage: false };
    delete old.alertKeys;
    delete old.storageAlertPercent;
    await tenant.buddyChatSettings.updateMany({ data: { value: old as object } });
    const view = (await call("sup", "get", "/settings").expect(200)).body;
    expect(view.settings).toMatchObject({ alertKeys: true, alertStorage: false, storageAlertPercent: 80 });
    expect(view.unreadable).toEqual([]);
    const form = Object.fromEntries(Object.entries(view.settings).filter(([k]) => !/(?:^alert)|(?:storageAlert)/.test(k)));
    await call("sup", "put", "/settings", { version: view.version, settings: { ...form, messagesPerMinute: 30 } }).expect(200);
    const after = (await call("sup", "get", "/settings").expect(200)).body;
    expect(after.settings).toMatchObject({ messagesPerMinute: 30, alertStorage: false, storageAlertPercent: 80 });
    await call("sup", "put", "/settings", { version: after.version, settings: { ...after.settings, storageAlertPercent: 60, alertKeys: false } }).expect(200);
    expect((await dashboard()).storage.warnPercent).toBe(60);
    const last = (await call("sup", "get", "/settings").expect(200)).body;
    for (const storageAlertPercent of [49, 96, 60.5]) await call("sup", "put", "/settings", { version: last.version, settings: { ...last.settings, storageAlertPercent } }).expect(422);
  });
});

// Last: this process remembers what it counted for an hour.
describe("what this server finds itself", () => {
  it("keys that are wrong: found by the check, told, and said in the settings of an admin who may not use the chat", async () => {
    const stored = await tenant.buddyWorkspaceKey.findFirstOrThrow({ select: { wrappedKey: true } });
    // Damaged: what a key of another ring looks like to this server.
    const OTHER_KEY = `${stored.wrappedKey.slice(0, -6)}${stored.wrappedKey.endsWith("AAAAAA") ? "BBBBBB" : "AAAAAA"}`;
    await tenant.user.update({ where: { id: ids.sup }, data: { accountType: "EXTERNAL" } });
    expect((await call("sup", "get", "/settings").expect(200)).body.keys).toBe("OPEN");
    await tenant.buddyWorkspaceKey.updateMany({ data: { wrappedKey: OTHER_KEY } });
    forgetWorkspaceKeyCheck(ORG);
    try {
      expect((await call("sup", "get", "/settings").expect(200)).body.keys).toBe("WRONG");
      expect(await dashboard()).toMatchObject({ status: "NOT_WORKING", health: { keys: "WRONG" }, problems: [{ code: "KEYS", since: null }] });
      await watch(new Date());
      expect(await notices()).toHaveLength(1);
      expect((await dashboard()).problems[0].since).not.toBeNull();
    } finally {
      await tenant.buddyWorkspaceKey.updateMany({ data: { wrappedKey: stored.wrappedKey } });
      forgetWorkspaceKeyCheck(ORG);
    }
  });
  it("the tenth minute at the sending limit counts one person, without who", async () => {
    await settings({ messagesPerMinute: 5 });
    const chatId = await direct("ana", "ben");
    await tenant.hrRateLimitCounter.deleteMany({});
    for (let i = 0; i < 10; i++) {
      // The next minute.
      await tenant.hrRateLimitCounter.deleteMany({ where: { key: { not: { contains: "buddy-fast" } } } });
      for (let n = 0; n < 5; n++) await send("ana", chatId, `Minute ${i}`).expect(201);
      await send("ana", chatId, "Too fast").expect(429);
    }
    expect(await tenant.hrRateLimitCounter.count({ where: { key: { contains: "buddy-fast" } } })).toBe(1);
    await watch(new Date());
    const problem = (await dashboard()).problems.find((p) => p.code === "SENDING");
    expect(problem?.text).toMatch(/^Fewer than 5 people/);
    const written = JSON.stringify([await tenant.buddyHealthMinute.findMany(), await tenant.buddyAlert.findMany(), await notices().then((n) => n.map((x) => [x.title, x.body]))]);
    for (const secret of [ids.ana, ids.ben, "Ana", "Ben"]) expect(written).not.toContain(secret);
  });
  it("after a restart everything is where it was: an open problem is not told again", async () => {
    await row(new Date(), { failedSends: 9 });
    await watch(new Date());
    loadAfresh();
    const fresh = await import("../../src/services/buddy/dashboard/watch.js");
    const context = await import("../../src/config/tenant-context.js");
    await context.tenantContext.run({ orgId: ORG, orgSlug: ORG, client: tenant }, () => fresh.watchWorkspace(ORG, new Date(Date.now() + 2 * MINUTE)));
    expect((await alert("SENDS"))?.state).toBe("OPEN");
    expect((await notices()).filter((n) => /fail to save/.test(n.title))).toHaveLength(1);
  });
});

// Last as well: modules that are loaded anew know nothing of the workspace a request runs in.
describe("a workspace whose database does not answer", () => {
  const silent = Array.from({ length: 7 }, (_, i) => `${ORG}-silent-${i}`);
  const open = new Set<Socket>();
  const server = createServer((socket) => {
    open.add(socket);
    socket.on("error", () => undefined);
  });
  const add = async (id: string) => {
    const dsn = `mysql://nobody:none@127.0.0.1:${(server.address() as AddressInfo).port}/nothing`;
    await controlPrisma.organization.create({ data: { id, name: "Silent", slug: id, status: "ACTIVE", planTier: "TEAM", database: { create: { encryptedDsn: encryptSecret(dsn), host: "test", databaseName: "nothing" } } } });
  };
  beforeAll(async () => {
    await new Promise<void>((resolve) => {
      server.listen(0, "127.0.0.1", resolve);
    });
    for (const id of silent) await add(id);
  });
  afterAll(async () => {
    for (const id of silent) rememberSwitch(id, false);
    for (const socket of open) socket.destroy();
    server.close();
    await controlPrisma.organization.deleteMany({ where: { id: { in: silent } } });
  });
  it("does not hold back the others, and is not looked at twice at once", async () => {
    for (const orgId of switchedOn()) rememberSwitch(orgId, false);
    // More than are looked at together, and all of them before the one that answers.
    for (const id of [...silent, ORG]) {
      rememberSwitch(id, true);
    }
    const began = Date.now();
    // Long enough for the one that answers, also on a busy machine.
    await watchAll(new Date(), 1_200);
    expect(Date.now() - began).toBeLessThan(5_000);
    const { checkedAt } = await tenant.buddyDashboardState.findFirstOrThrow();
    expect(checkedAt).not.toBeNull();
    // The silent ones are still being looked at, so the next minute does not wait for them.
    const again = Date.now();
    await watchAll(new Date(Date.now() + 2 * MINUTE), 20_000);
    expect(Date.now() - again).toBeLessThan(3_000);
    expect((await tenant.buddyDashboardState.findFirstOrThrow()).checkedAt).not.toEqual(checkedAt);
    for (const id of silent) rememberSwitch(id, false);
    await countsFinished();
  });
  it("does not hold back learning after a start where Buddy Chat is on, and is asked again", async () => {
    loadAfresh();
    const { learnSwitchedOn: learn } = await import("../../src/services/buddy/dashboard/learn.js");
    const switches = await import("../../src/services/buddy/switched-on.js");
    const control = await import("../../src/config/control-prisma.js");
    const asked = vi.spyOn(control.controlPrisma.organization, "findUnique");
    const times = (id: string) => asked.mock.calls.filter(([{ where }]) => where.id === id).length;
    const pace = { firstMs: 0, spreadMs: 0, longestPauseMs: 0, longestReadMs: 300, againMs: 0, rounds: 2 };
    expect(switches.switchedOn()).toEqual([]);
    await learn(pace);
    expect(switches.switchedOn()).toContain(ORG);
    expect([times(ORG), times(silent[0])]).toEqual([1, 2]);
    // Off is known as well: nothing is asked about it again.
    switches.rememberSwitch(ORG, false);
    await learn({ ...pace, rounds: 1 });
    expect(times(ORG)).toBe(1);
    expect(switches.switchedOn()).not.toContain(ORG);
  });
});

describe("after a start", () => {
  it("a workspace where it is on is watched before anybody uses it, so wrong keys are found", async () => {
    loadAfresh();
    const { learnSwitchedOn: learn } = await import("../../src/services/buddy/dashboard/learn.js");
    const fresh = await import("../../src/services/buddy/dashboard/watch.js");
    const { rememberSwitch: remember, switchedOn: on } = await import("../../src/services/buddy/switched-on.js");
    await withWrongKeys(async () => {
      // Loaded afresh, so its database pool is cold: a first read may time out on a busy machine. The server itself tries three times as well.
      await learn({ firstMs: 0, spreadMs: 0, longestPauseMs: 0, againMs: 0, rounds: 3 });
      expect(on()).toContain(ORG);
      // Another test workspace uses the same database.
      for (const orgId of on()) if (orgId !== ORG) remember(orgId, false);
      await fresh.watchAll();
      await fresh.countsFinished();
    });
    expect((await alert("KEYS"))?.state).toBe("OPEN");
  }, 90_000);
  it("nothing is learned about one that is known already", async () => {
    rememberSwitch(ORG, false);
    expect(switchIsKnown(ORG)).toBe(true);
    await learnSwitchedOn({ firstMs: 0, spreadMs: 0, longestPauseMs: 0, rounds: 1 });
    expect(switchedOn()).not.toContain(ORG);
  });
});
