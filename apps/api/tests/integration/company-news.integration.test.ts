/** Company news against the real tables and a push service of our own: who is told what, when, in which words, and never twice (services/company-news/). Invented people only. */
import { randomUUID } from "node:crypto";
import mariadb from "mariadb";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { controlPrisma } from "../../src/config/control-prisma.js";
import { env } from "../../src/config/env.js";

vi.mock("../../src/services/hrms-settings.service.js", async (original) => ({ ...(await original<object>()), isHrmsModuleOn: async () => true }));
const mail = vi.hoisted(() => ({ sent: [] as unknown[] }));
vi.mock("../../src/services/mail.service.js", async (original) => ({ ...(await original<object>()), sendMail: async (m: unknown) => void mail.sent.push(m) }));

import { changes, pushRouter } from "../../src/controllers/push.controller.js";
import { errorHandler } from "../../src/middleware/error.js";
import { getCelebrationsPage, postWish } from "../../src/services/celebrations-page.service.js";
import { KEPT_DAYS } from "../../src/services/company-news/deliver.js";
import { runCompanyNews } from "../../src/services/company-news/round.js";
import { clearModuleRulesFor } from "../../src/services/module-access.service.js";
import { dispatchInAppToMany, dispatchNotification } from "../../src/services/notify.service.js";
import { setPushListener } from "../../src/services/push/hook.js";
import { forgetPushKeys } from "../../src/services/push/keys.js";
import { forgetPushLine, pushLineEmpty, sendNews } from "../../src/services/push/outbox.js";
import { forgetPushSwitch } from "../../src/services/push/settings.js";
import { forgetPushWorkspaces } from "../../src/services/push/who.js";
import { signAccessToken } from "../../src/utils/security.js";
import { app, closeWorld, ids, inOrg, openWorld, ORG, tenant, type Who } from "../helpers/buddy-world.js";
import { setAsideAccounts } from "../helpers/set-aside-accounts.js";
import { pushWishes } from "../../src/services/company-news/wishes.js";
import { settleHrSurvey } from "../../src/services/hr-surveys/settle.js";
import { FakePushService, type FakeBrowser } from "../helpers/push-service.js";

const service = new FakePushService();
const before = { WEB_PUSH_PRIVATE_KEY: env.WEB_PUSH_PRIVATE_KEY, WEB_PUSH_CONTACT: env.WEB_PUSH_CONTACT, WEB_PUSH_TEST_ORIGIN: env.WEB_PUSH_TEST_ORIGIN, SESSION_IDLE_TIMEOUT_MINUTES: env.SESSION_IDLE_TIMEOUT_MINUTES };
const day = (key: string) => new Date(`${key}T00:00:00Z`);
/** 10:30 in UTC, where everybody here lives unless a test moves them. The workspace starts at 10. */
const MORNING = new Date("2027-03-05T10:30:00Z");
const TODAY = "2027-03-05";
let putBack: () => Promise<void>;
const more: string[] = [];

app.use("/api/push", pushRouter);
app.use(errorHandler);

const round = (now = MORNING) => inOrg(() => runCompanyNews(now));
const change = (who: Who, data: object) => tenant.user.update({ where: { id: ids[who] }, data, select: { id: true } });
const noticesOf = (who: Who, category?: string) => tenant.notification.findMany({ where: { userId: ids[who], ...(category ? { category } : {}) }, orderBy: { createdAt: "asc" } });
/** Who was told, by name. */
const told = async (category: string): Promise<string[]> => {
  const rows = await tenant.notification.findMany({ where: { category }, select: { userId: true } });
  const names = new Map(Object.entries(ids).map(([name, id]) => [id, name]));
  return rows.map((r) => names.get(r.userId) ?? "somebody").sort();
};
const switches = (data: object) => tenant.pushSettings.update({ where: { id: "global" }, data, select: { id: true } });
const attendance = (data: object) => tenant.globalAttendanceSettings.update({ where: { id: "global" }, data, select: { id: true } });

const call = (who: Who, session: string | undefined, method: "get" | "post" | "put", path: string, body: object = {}) =>
  request(app)[method](`/api/push${path}`).set({ Authorization: `Bearer ${signAccessToken(ids[who], session as string, ORG)}` }).send(method === "get" ? undefined : body);
async function device(who: Who, choices: object = {}): Promise<FakeBrowser> {
  const session = (await tenant.session.create({ data: { userId: ids[who], refreshHash: "none", expiresAt: new Date(Date.now() + 86_400_000), lastSeenAt: new Date() }, select: { id: true } })).id;
  const browser = service.browser();
  await call(who, session, "post", "/devices", browser.subscription).expect(201);
  await call(who, session, "put", "/choices", { outsideHours: "SEND", ...choices }).expect(200);
  return browser;
}
const heard = async (browser: FakeBrowser): Promise<string[]> => {
  await pushLineEmpty();
  return service.take(browser).map((m) => m.body!);
};

beforeAll(async () => {
  await openWorld();
  putBack = await setAsideAccounts(tenant);
  await controlPrisma.organization.update({ where: { id: ORG }, data: { planTier: "ENTERPRISE" } });
  await controlPrisma.planTierLimit.update({ where: { tier: "ENTERPRISE" }, data: { leaveManagementEnabled: true, attendanceEnabled: true } });
  await service.start();
  Object.assign(env, { WEB_PUSH_TEST_ORIGIN: service.origin, WEB_PUSH_PRIVATE_KEY: "1c5f0e7a9b3d8246f1e0d9c8b7a6958473625140f9e8d7c6b5a4938271605f4e", WEB_PUSH_CONTACT: "mailto:it@example.com", SESSION_IDLE_TIMEOUT_MINUTES: 0 });
  forgetPushKeys();
  setPushListener(sendNews);
});
async function clear() {
  for (const table of ["companyNewsSent", "celebrationWish", "celebrationMessage", "holidayCalendar", "hrSurvey", "hrSurveyInvite", "hrAnnouncement", "hrAnnouncementReceipt", "pushDevice", "pushPersonChoice"] as const)
    await (tenant[table] as unknown as { deleteMany: (a: object) => Promise<unknown> }).deleteMany({});
  await tenant.notification.deleteMany({ where: { userId: { in: [...Object.values(ids), ...more] } } });
  await tenant.session.deleteMany({ where: { userId: { in: Object.values(ids) } } });
  await tenant.user.deleteMany({ where: { id: { in: more.splice(0) } } });
}
beforeEach(async () => {
  forgetPushLine();
  await clear();
  mail.sent.length = 0;
  const on = { attendanceEnabled: true, leaveEnabled: true, celebrationsEnabled: true, expectedStartMinute: 600 };
  await tenant.globalAttendanceSettings.upsert({ where: { id: "global" }, create: { id: "global", ...on }, update: on });
  await tenant.pushSettings.deleteMany({});
  await tenant.pushSettings.create({ data: { enabled: true } });
  await tenant.user.updateMany({ where: { id: { in: Object.values(ids) } }, data: { status: "ACTIVE", accountType: "EMPLOYEE", timezone: "UTC", managerId: null, dateOfBirth: null, joinDate: null, celebrationsOptOut: false, holidayCalendarId: null, lastWorkingDate: null, mustChangePassword: false } });
  // dev manages ana, ben and cara. zed and sup are in nobody's team.
  await tenant.user.updateMany({ where: { id: { in: [ids.ana, ids.ben, ids.cara] } }, data: { managerId: ids.dev } });
  await tenant.globalNotificationSettings.updateMany({ data: { roleModuleDenies: {} } });
  clearModuleRulesFor(ORG);
  forgetPushSwitch();
  forgetPushWorkspaces();
  for (const id of Object.values(ids)) changes.resetKey(`push-changes:${ORG}:${id}`);
  service.arrived.length = 0;
});
afterAll(async () => {
  setPushListener(null);
  Object.assign(env, before);
  forgetPushKeys();
  await clear();
  await tenant.pushSettings.deleteMany({});
  await tenant.globalAttendanceSettings.deleteMany({});
  await putBack();
  await service.stop();
  await closeWorld();
});

describe("the person's own day", () => {
  it("greets them once, in the app and on their device, and says no year, age or date", async () => {
    await change("ana", { dateOfBirth: day("1991-03-05"), joinDate: day("2024-03-05") });
    const phone = await device("ana");
    await round();
    await round(new Date("2027-03-05T14:00:00Z"));
    const notices = await noticesOf("ana", "celebration.own_day");
    expect(notices.map((n) => [n.title, n.body, n.link])).toEqual([["Happy birthday and work anniversary, Ana!", "Today you have been here for 3 years. Have a lovely day. Wishes from your colleagues are on the Celebrations page.", "/app/celebrations"]]);
    expect(await heard(phone)).toEqual(["Celebrations today"]);
    expect(JSON.stringify(await tenant.notification.findMany({ where: { category: { startsWith: "celebration." } } }))).not.toMatch(/1991|\b36\b|2024/);
    expect(mail.sent).toEqual([]);
  });

  it.each([
    ["left out of Celebrations", { celebrationsOptOut: true }],
    ["deactivated", { status: "INACTIVE" }],
    ["not verified yet", { status: "PENDING_VERIFICATION" }],
    ["an external account", { accountType: "EXTERNAL" }],
    ["starting next month", { joinDate: day("2027-04-01") }]
  ])("says nothing to somebody %s, and names them to nobody", async (_why, data) => {
    await change("ana", { dateOfBirth: day("1991-03-05"), ...data });
    await round();
    expect(await tenant.notification.count({ where: { category: { startsWith: "celebration." } } })).toBe(0);
    // The same answer as the page, for the ones that the page leaves out.
    if (!("joinDate" in data) && data.status !== "PENDING_VERIFICATION") expect((await inOrg(() => getCelebrationsPage({ id: ids.ben, role: "EMPLOYEE" }, MORNING))).items).toEqual([]);
  });

  it("is quiet while Celebrations or the attendance module is off, or the role has lost the page", async () => {
    await change("ana", { dateOfBirth: day("1991-03-05") });
    await attendance({ celebrationsEnabled: false });
    await round();
    await attendance({ celebrationsEnabled: true, attendanceEnabled: false, leaveEnabled: false });
    await round();
    await attendance({ attendanceEnabled: true });
    await tenant.globalNotificationSettings.updateMany({ data: { roleModuleDenies: { celebrations: ["EMPLOYEE"] } } });
    clearModuleRulesFor(ORG);
    await round();
    expect(await told("celebration.own_day")).toEqual([]);
    // dev is a manager and still has it.
    expect(await told("celebration.team_day")).toEqual(["dev"]);
  });
});

describe("the morning of each person", () => {
  it("is their own, and after a late start the day is not lost; at night nobody is woken", async () => {
    for (const who of ["ana", "ben"] as const) await change(who, { dateOfBirth: day("1991-03-05") });
    await change("ana", { timezone: "Asia/Kolkata" });
    await change("ben", { timezone: "America/Los_Angeles" });
    await round(new Date("2027-03-05T04:15:00Z")); // 09:45 in Kolkata
    expect(await told("celebration.own_day")).toEqual([]);
    await round(new Date("2027-03-05T04:33:00Z")); // 10:03 in Kolkata, 20:33 of the 4th in Los Angeles
    expect(await told("celebration.own_day")).toEqual(["ana"]);
    await round(new Date("2027-03-05T18:05:00Z")); // 10:05 in Los Angeles, 23:35 in Kolkata
    expect(await told("celebration.own_day")).toEqual(["ana", "ben"]);
    await change("cara", { dateOfBirth: day("1991-03-05") });
    await round(new Date("2027-03-05T18:10:00Z")); // 18:10 for cara
    expect(await told("celebration.own_day")).toEqual(["ana", "ben"]);
  });

  it("comes once when the person's time zone changes on the day", async () => {
    await change("ana", { dateOfBirth: day("1991-03-05"), timezone: "Asia/Kolkata" });
    await round(new Date("2027-03-05T05:00:00Z"));
    await change("ana", { timezone: "America/Los_Angeles" });
    for (const at of ["2027-03-05T05:15:00Z", "2027-03-05T18:30:00Z", "2027-03-06T18:30:00Z"]) await round(new Date(at));
    expect(await told("celebration.own_day")).toEqual(["ana"]);
  });

  it("a birthday on 29 February is told on the 28th of a common year, and on the 29th of a leap year", async () => {
    await change("ana", { dateOfBirth: day("1992-02-29") });
    for (const d of ["2027-02-27", "2027-02-28", "2027-03-01", "2028-02-28", "2028-02-29", "2028-03-01"]) await round(new Date(`${d}T10:30:00Z`));
    expect((await tenant.companyNewsSent.findMany({ where: { kind: "OWN_DAY" }, orderBy: { about: "asc" } })).map((c) => c.about)).toEqual(["2027-02-28", "2028-02-29"]);
  });
});

describe("days of colleagues", () => {
  it("one notice for the team, whoever celebrates; nobody is told of only themselves, and nobody outside the team", async () => {
    await change("ana", { dateOfBirth: day("1991-03-05") });
    await change("ben", { joinDate: day("2022-03-05") });
    const phone = await device("cara");
    await round();
    await round();
    expect(await told("celebration.team_day")).toEqual(["ana", "ben", "cara", "dev"]);
    expect((await noticesOf("cara")).map((n) => [n.title, n.body])).toEqual([["Celebrations in your team today", "Birthday: Ana Example. Work anniversary: Ben Example. Open Celebrations to send your wishes."]]);
    expect((await noticesOf("ana", "celebration.team_day"))[0]!.body).toBe("Work anniversary: Ben Example. Open Celebrations to send your wishes.");
    expect(await heard(phone)).toEqual(["Celebrations today"]);
  });
  it("none when the only one who celebrates is that person", async () => {
    await change("ana", { dateOfBirth: day("1991-03-05") });
    await round();
    expect(await told("celebration.team_day")).toEqual(["ben", "cara", "dev"]);
  });
  it("somebody who chose to be left out is not named beside the others", async () => {
    await change("ana", { dateOfBirth: day("1991-03-05") });
    await change("ben", { dateOfBirth: day("1991-03-05"), celebrationsOptOut: true });
    await round();
    expect((await noticesOf("cara"))[0]!.body).not.toContain("Ben");
    expect((await noticesOf("ben")).map((n) => n.category)).toEqual(["celebration.team_day"]);
  });
});

describe("wishes", () => {
  it("reach the device at most once an hour, and the bell counts them all", async () => {
    const now = new Date();
    await change("ana", { dateOfBirth: new Date(Date.UTC(1990, now.getMonth(), now.getDate())) });
    const occasion = { userId: ids.ana, kind: "BIRTHDAY" as const, date: new Date(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate())).toISOString().slice(0, 10), body: "All the best" };
    const phone = await device("ana");
    const wish = (who: Who) => inOrg(() => postWish({ id: ids[who], role: "EMPLOYEE" }, occasion));
    await Promise.all([wish("ben"), wish("cara")]);
    expect(await heard(phone)).toEqual(["You have a new notification."]);
    expect((await noticesOf("ana")).map((n) => n.body)).toEqual(["2 colleagues have sent you wishes. Open Celebrations to read them."]);
    await tenant.companyNewsSent.updateMany({ where: { kind: "WISHES" }, data: { sentAt: new Date(Date.now() - 3_601_000) } });
    await wish("zed");
    expect(await heard(phone)).toHaveLength(1);
    await tenant.companyNewsSent.deleteMany({});
    await switches({ newsWishes: false });
    await wish("dev");
    expect(await heard(phone)).toEqual([]);
    expect((await noticesOf("ana"))[0]!.body).toContain("4 colleagues");
    await switches({ newsWishes: true });
    await tenant.globalNotificationSettings.updateMany({ data: { roleModuleDenies: { celebrations: ["EMPLOYEE"] } } });
    clearModuleRulesFor(ORG);
    await inOrg(() => pushWishes(ids.ana, "any", "/app/celebrations"));
    expect(await tenant.companyNewsSent.count({ where: { kind: "WISHES" } })).toBe(0);
  });
});

describe("a new colleague", () => {
  it("is told to the team that was there before, from their first day on, once", async () => {
    await change("ana", { joinDate: day(TODAY) });
    await round(new Date("2027-03-04T10:30:00Z"));
    expect(await told("team.new_colleague")).toEqual([]);
    for (const d of ["2027-03-05", "2027-03-06", "2027-03-08"]) await round(new Date(`${d}T10:30:00Z`));
    expect(await told("team.new_colleague")).toEqual(["ben", "cara", "dev"]);
    expect((await noticesOf("ben"))[0]).toMatchObject({ title: "A new colleague in your team", body: "Ana Example has joined. Say hello.", link: "/app/team" });
  });
  it("also when the account opens some days later, together with others, and not after a week", async () => {
    await change("ana", { joinDate: day("2027-03-02"), status: "PENDING_VERIFICATION" });
    await change("cara", { joinDate: day("2027-02-26") });
    await round();
    expect(await told("team.new_colleague")).toEqual([]);
    await change("ana", { status: "ACTIVE" });
    await change("cara", { joinDate: day("2027-03-03") });
    await round();
    expect((await noticesOf("ben")).map((n) => n.body)).toHaveLength(1);
    expect((await noticesOf("ben"))[0]!.body).toMatch(/^(Ana Example and Cara Example|Cara Example and Ana Example) have joined\. Say hello\.$/);
  });
});

describe("somebody who leaves", () => {
  it("is greeted on their last day, and not after it while the account is still open", async () => {
    await change("ana", { dateOfBirth: day("1990-03-05"), lastWorkingDate: day("2027-03-04") });
    await change("ben", { dateOfBirth: day("1991-03-05"), lastWorkingDate: day(TODAY) });
    await round();
    expect(await noticesOf("ana")).toEqual([]);
    expect(await noticesOf("ben")).toHaveLength(1);
  });
});

describe("a holiday tomorrow", () => {
  it("of the person's own calendar, an optional one only for whoever took it, once although the calendar is loaded again", async () => {
    const calendar = async (name: string, isDefault: boolean, holiday: object) => tenant.holidayCalendar.create({ data: { name, isDefault, holidays: { create: [holiday as never] } }, include: { holidays: true } });
    const tomorrow = day("2027-03-06");
    const own = await calendar("Sites", false, { date: tomorrow, name: "Founders day" });
    const all = await calendar("Everybody", true, { date: tomorrow, name: "Spring fair", isOptional: true });
    await change("ana", { holidayCalendarId: own.id });
    await tenant.holidayOptIn.create({ data: { userId: ids.ben, holidayId: all.holidays[0]!.id } });
    await round();
    expect(await told("holiday.tomorrow")).toEqual(["ana", "ben"]);
    expect((await noticesOf("ana"))[0]).toMatchObject({ title: "Tomorrow is a holiday", body: "Founders day. It is in your holiday calendar.", link: "/app" });
    await tenant.holiday.deleteMany({ where: { calendarId: own.id } });
    await tenant.holiday.create({ data: { calendarId: own.id, date: tomorrow, name: "Founders day" } });
    await round();
    expect(await told("holiday.tomorrow")).toEqual(["ana", "ben"]);
  });
});

describe("what closes soon", () => {
  const survey = (over: object = {}) =>
    tenant.hrSurvey.create({ data: { title: "Working from home", intro: "", questions: [], audienceKind: "ALL", audienceIds: [], status: "PUBLISHED", opensAt: day("2027-02-20"), closesAt: new Date("2027-03-06T16:00:00Z"), remindedAt: day("2027-02-26"), reminders: 2, createdById: ids.sup, ...over } });
  const invite = (surveyId: string, who: Who, over: object = {}) => tenant.hrSurveyInvite.create({ data: { surveyId, userId: ids[who], told: true, ...over } });

  it("a survey: once, only to whoever was asked and has not answered", async () => {
    const s = await survey();
    await invite(s.id, "ana");
    await invite(s.id, "ben", { answered: true });
    await invite(s.id, "cara", { told: false });
    const phone = await device("ana");
    await round();
    await round();
    expect(await told("hr.survey")).toEqual(["ana"]);
    expect((await noticesOf("ana"))[0]).toMatchObject({ title: "Closes soon: Working from home", body: '"Working from home" closes on Saturday 6 March. You have not answered it yet. Open Surveys to answer.', link: `/app/surveys?open=${s.id}` });
    expect(await heard(phone)).toEqual(["A survey for you"]);
    expect(mail.sent).toEqual([]);
  });
  it.each([
    ["its own reminder still comes before the end", { reminders: 1, remindedAt: new Date("2027-03-03T12:00:00Z") }],
    ["people heard of it less than a day ago", { reminders: 2, remindedAt: new Date("2027-03-05T01:00:00Z") }],
    ["it closes later", { closesAt: new Date("2027-03-08T00:00:00Z") }],
    ["it has closed", { closesAt: new Date("2027-03-05T09:00:00Z") }],
    ["it is a draft", { status: "DRAFT" }]
  ])("says nothing when %s", async (_why, over) => {
    await invite((await survey(over)).id, "ana");
    await round();
    expect(await told("hr.survey")).toEqual([]);
  });
  it("a survey: not to somebody who was asked less than a day ago", async () => {
    const s = await survey();
    for (const who of ["ana", "ben"] as const) await invite(s.id, who);
    await tenant.notification.create({ data: { userId: ids.ana, title: "A survey for you", body: "x", category: "hr.survey", link: `/app/surveys?open=${s.id}`, createdAt: new Date("2027-03-05T02:00:00Z") } });
    await round();
    expect((await noticesOf("ana")).map((n) => n.title)).toEqual(["A survey for you"]);
    expect(await told("hr.survey")).toEqual(["ana", "ben"]);
  });
  it("once a survey has closed, nothing says any more who had not answered", async () => {
    const s = await survey({ anonymous: true });
    await invite(s.id, "ana");
    await round();
    expect(await tenant.companyNewsSent.count({ where: { about: s.id } })).toBe(1);
    const closed = await tenant.hrSurvey.update({ where: { id: s.id }, data: { closesAt: new Date(Date.now() - 60_000) } });
    await inOrg(() => settleHrSurvey(closed));
    expect(await tenant.companyNewsSent.count({ where: { about: s.id } })).toBe(0);
    expect(await told("hr.survey")).toEqual([]);
    expect(await tenant.hrSurveyInvite.count({ where: { surveyId: s.id, userId: ids.ana } })).toBe(0);
  });
  it("an announcement that waits to be confirmed, and never one that only wants to be read", async () => {
    const make = (needsConfirm: boolean) => tenant.hrAnnouncement.create({ data: { title: "Fire drill", body: "x", audienceKind: "ALL", audienceIds: [], needsConfirm, status: "PUBLISHED", publishAt: day("2027-02-20"), expiresAt: new Date("2027-03-06T16:00:00Z"), createdById: ids.sup } });
    const [asks, tells] = [await make(true), await make(false)];
    for (const a of [asks, tells]) await tenant.hrAnnouncementReceipt.createMany({ data: [{ announcementId: a.id, userId: ids.ana, toldAt: day("2027-02-20"), reminders: 3, remindedAt: day("2027-03-01") }, { announcementId: a.id, userId: ids.ben, toldAt: day("2027-02-20"), confirmedRound: 1 }] });
    await round();
    await round();
    expect((await tenant.notification.findMany({ where: { category: "hr.announcement" } })).map((n) => [n.userId, n.title, n.link])).toEqual([[ids.ana, "Please confirm soon: Fire drill", `/app/announcements?open=${asks.id}`]]);
  });
});

describe("the workspace's switches", () => {
  it("only a super admin changes them, each by itself, and it is written down", async () => {
    const session = async (who: Who) => (await tenant.session.create({ data: { userId: ids[who], refreshHash: "none", expiresAt: new Date(Date.now() + 86_400_000), lastSeenAt: new Date() }, select: { id: true } })).id;
    await call("dev", await session("dev"), "put", "/settings", { newsTeamDay: false }).expect(403);
    const sup = await session("sup");
    const { body } = await call("sup", sup, "put", "/settings", { newsTeamDay: false }).expect(200);
    expect(body).toMatchObject({ enabled: true, news: { newsOwnDay: true, newsTeamDay: false, newsWishes: true, newsColleague: true, newsHoliday: true, newsClosing: true } });
    await call("sup", sup, "put", "/settings", { newsTeamDay: "no" }).expect(422);
    expect(await tenant.auditLog.count({ where: { actorId: ids.sup, action: "company_news.teamday_off" } })).toBe(1);
    await tenant.auditLog.deleteMany({ where: { actorId: ids.sup } });
  });
  it("one that is off stops its own kind and no other, and a workspace without a row has all of them", async () => {
    await change("ana", { dateOfBirth: day("1991-03-05") });
    await switches({ newsTeamDay: false });
    await round();
    expect([await told("celebration.own_day"), await told("celebration.team_day")]).toEqual([["ana"], []]);
    await tenant.pushSettings.deleteMany({});
    await round();
    expect(await told("celebration.team_day")).toEqual(["ben", "cara", "dev"]);
  });
});

describe("on a device", () => {
  it("the choice stops all of it and nothing else, and an old choice without it means yes", async () => {
    await change("ana", { dateOfBirth: day("1991-03-05") });
    const [off, on] = [await device("ben", { news: false }), await device("cara")];
    await round();
    for (const who of ["ben", "cara"] as const) await inOrg(() => dispatchInAppToMany({ userIds: [ids[who]], category: "hr.checklist_assigned", title: "New tasks", body: "x" }));
    expect(await heard(off)).toEqual(["You have a new notification."]);
    expect((await heard(on)).sort()).toEqual(["Celebrations today", "You have a new notification."]);
  });
  it.each([
    ["hr.announcement", "New HR announcement"],
    ["hr.survey", "A survey for you"],
    ["hr.training", "Training for you"],
    ["hr.policy_published", "A company policy to read"],
    ["hr.performance", "You have a new notification."],
    ["hr.help_update", "You have a new notification."]
  ] as const)("says for %s: %s, and never the title", async (category, words) => {
    const phone = await device("ana");
    await inOrg(() => dispatchNotification({ userId: ids.ana, category, title: "Salary bands", body: "Secret", link: "/app/inbox" }));
    expect(await heard(phone)).toEqual([words]);
  });
  it("somebody else's training is not \"for you\"", async () => {
    const phone = await device("dev");
    await inOrg(() => dispatchNotification({ userId: ids.dev, category: "hr.training", title: "Training overdue in your team", body: "x", link: "/app/team/training" }));
    expect(await heard(phone)).toEqual(["You have a new notification."]);
  });
  it("waits for nobody's working day: outside it, whoever wants quiet gets none", async () => {
    await change("ana", { dateOfBirth: day("1991-03-05") });
    await tenant.globalPlanningSettings.upsert({ where: { id: "global" }, create: { id: "global", workingDays: [] }, update: { workingDays: [] } });
    const phone = await device("ben", { outsideHours: "HOLD" });
    await round();
    expect(await heard(phone)).toEqual([]);
    expect(await told("celebration.team_day")).toContain("ben");
    await tenant.globalPlanningSettings.deleteMany({});
  });
});

describe("once, whatever happens", () => {
  it("several servers at the same moment", async () => {
    await change("ana", { dateOfBirth: day("1991-03-05") });
    const phone = await device("ben");
    await Promise.all(Array.from({ length: 6 }, () => round()));
    expect(await told("celebration.own_day")).toEqual(["ana"]);
    expect(await told("celebration.team_day")).toEqual(["ben", "cara", "dev"]);
    expect(await heard(phone)).toEqual(["Celebrations today"]);
  });
  it("a notice that could not be written is told in the next round, and holds up nobody", async () => {
    await change("ana", { dateOfBirth: day("1991-03-05") });
    // A trigger cannot be made through a prepared statement, so not through Prisma.
    const db = await mariadb.createConnection(env.DATABASE_URL.replace(/^mysql:/, "mariadb:"));
    await db.query(`CREATE TRIGGER news_stop BEFORE INSERT ON Notification FOR EACH ROW BEGIN IF NEW.userId = '${ids.ben}' THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'no'; END IF; END`);
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      await round();
    } finally {
      await db.query("DROP TRIGGER news_stop");
      await db.end();
    }
    expect(JSON.stringify(errors.mock.calls)).not.toContain("Ana");
    expect(await told("celebration.team_day")).toEqual(["cara", "dev"]);
    await round();
    expect(await told("celebration.team_day")).toEqual(["ben", "cara", "dev"]);
  });
  it("what was told is forgotten after some weeks", async () => {
    const old = (days: number) => ({ kind: "TEAM_DAY", about: `d-${days}`, userId: ids.ana, runId: randomUUID(), sentAt: new Date(Date.now() - days * 86_400_000) });
    await tenant.companyNewsSent.createMany({ data: [old(KEPT_DAYS + 1), old(KEPT_DAYS - 1)] });
    await round();
    expect((await tenant.companyNewsSent.findMany()).map((r) => r.about)).toEqual([`d-${KEPT_DAYS - 1}`]);
  });
});

it("asks the database the same few questions for 1,000 people", async () => {
  const { id: roleId } = await tenant.role.findFirstOrThrow({ where: { name: "EMPLOYEE" } });
  const people = Array.from({ length: 1_000 }, (_, i) => ({ id: randomUUID(), name: `Person ${i}`, email: `news-${i}-${ORG}@integration.test`, passwordHash: "x", status: "ACTIVE" as const, roleId, timezone: "UTC", managerId: [ids.ana, ids.ben, ids.cara, ids.dev][i % 4], dateOfBirth: day(i % 50 === 0 ? "1990-03-05" : "1990-07-01"), joinDate: day(i % 100 === 0 ? TODAY : "2020-01-01") }));
  await tenant.user.createMany({ data: people });
  more.push(...people.map((p) => p.id));
  await tenant.holidayCalendar.create({ data: { name: "All", isDefault: true, holidays: { create: [{ date: day("2027-03-06"), name: "Founders day" }] } } });
  const questions = async () => Number(((await tenant.$queryRawUnsafe("SHOW GLOBAL STATUS LIKE 'Questions'")) as { Value: string }[])[0]!.Value);
  const from = [await questions(), Date.now()] as const;
  const sent = await round();
  const first = [(await questions()) - from[0], Date.now() - from[1]] as const;
  const again = await questions();
  expect(await round()).toBe(0);
  const second = (await questions()) - again;
  console.info(`1,000 people: ${sent} notices, ${first[0]} questions, ${first[1]} ms; the next round ${second}`);
  expect(sent).toBeGreaterThan(1_700);
  expect(first[0]).toBeLessThan(200);
  expect(second).toBeLessThan(60);
}, 60_000);
