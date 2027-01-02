/**
 * "Decide from notifications" against the real tables, the real decision services and a push service of our own: what such a push says, and what its button
 * can do. The button has no sign-in, so each thing that must stop it has a test of its own. Nothing leaves this machine.
 */
import { createHash, randomUUID } from "node:crypto";
import type { PushRequestKind } from "@timesheet/shared";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { controlPrisma } from "../../src/config/control-prisma.js";
import { env } from "../../src/config/env.js";
import { changes, pushRouter, refusals } from "../../src/controllers/push.controller.js";
import { timesheetRouter } from "../../src/controllers/timesheet.controller.js";
import { errorHandler } from "../../src/middleware/error.js";
import { endSessions } from "../../src/services/auth.service.js";
import { clearModuleRulesFor } from "../../src/services/module-access.service.js";
import { forgetMfaPolicy } from "../../src/services/mfa.service.js";
import { dispatchNotification } from "../../src/services/notify.service.js";
import { approveFromPush } from "../../src/services/push/approve.js";
import { cleanDevices } from "../../src/services/push/clean.js";
import { PLAIN_BYTES } from "../../src/services/push/encrypt.js";
import { setPushListener } from "../../src/services/push/hook.js";
import { forgetPushKeys } from "../../src/services/push/keys.js";
import { forgetPushLine, pushLineEmpty, sendNews } from "../../src/services/push/outbox.js";
import { forgetPushSwitch } from "../../src/services/push/settings.js";
import { forgetPushWorkspaces } from "../../src/services/push/who.js";
import { signAccessToken } from "../../src/utils/security.js";
import { app, closeWorld, ids, inOrg, openWorld, ORG, setStatus, tenant, type Method, type Who } from "../helpers/buddy-world.js";
import { FakePushService, type FakeBrowser } from "../helpers/push-service.js";

/** The real one, counted. */
const looked = vi.hoisted(() => ({ times: 0 }));
vi.mock("../../src/services/push/requests.js", async (original) => {
  const real = await original<typeof import("../../src/services/push/requests.js")>();
  return { ...real, waitingRequest: (...asked: Parameters<typeof real.waitingRequest>) => ((looked.times += 1), real.waitingRequest(...asked)) };
});

const DAY = 24 * 3_600_000;
const service = new FakePushService();
const before = { WEB_PUSH_PRIVATE_KEY: env.WEB_PUSH_PRIVATE_KEY, WEB_PUSH_CONTACT: env.WEB_PUSH_CONTACT, WEB_PUSH_TEST_ORIGIN: env.WEB_PUSH_TEST_ORIGIN, SESSION_IDLE_TIMEOUT_MINUTES: env.SESSION_IDLE_TIMEOUT_MINUTES };

app.use("/api/push", pushRouter);
app.use("/api/timesheets", timesheetRouter);
app.use(errorHandler);

interface Device {
  id: string;
  session: string;
  browser: FakeBrowser;
}
const signIn = async (who: Who, over: object = {}): Promise<string> => (await tenant.session.create({ data: { userId: ids[who], refreshHash: "none", expiresAt: new Date(Date.now() + 30 * DAY), lastSeenAt: new Date(), ...over }, select: { id: true } })).id;
const as = (who: Who, session: string, method: Method, path: string, body: object = {}) => request(app)[method](`/api${path}`).set({ Authorization: `Bearer ${signAccessToken(ids[who], session, ORG)}`, "User-Agent": "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36" }).send(body);
/** A device of somebody who switched it on, unless `choices` says otherwise. */
async function device(who: Who, choices: object = { decide: true }, over: object = {}): Promise<Device> {
  const [session, browser] = [await signIn(who, over), service.browser()];
  const { body } = await as(who, session, "post", "/push/devices", browser.subscription).expect(201);
  await as(who, session, "put", "/push/choices", { outsideHours: "SEND", ...choices }).expect(200);
  return { id: body.id, session, browser };
}
const told = async ({ browser }: Device) => {
  await pushLineEmpty();
  return service.take(browser) as unknown as { body: string; approve?: string; url: string; d: string; tag: string }[];
};

/* ---------- Requests ---------- */

const on = (day: string) => new Date(`${day}T00:00:00Z`);
let leaveTypeId: string;
let work: { projectId: string; moduleId: string };
const asked = (over: object = {}) => ({ userId: ids.ben, approverId: ids.dev, ...over });
const leave = async (over: object = {}) => (await tenant.leaveRequest.create({ data: { ...asked(), leaveTypeId, startDate: on("2027-03-08"), endDate: on("2027-03-10"), days: 3, leaveYear: 2027, reason: "A reason nobody else may read", ...over } as never, select: { id: true } })).id;
const wfh = async (over: object = {}) => (await tenant.workFromHomeRequest.create({ data: { ...asked(), startDate: on("2027-03-08"), endDate: on("2027-03-08"), days: 1, dayKeys: ["2027-03-08"], quarter: "2027-Q1", ...over } as never, select: { id: true } })).id;
/** What the web app writes before it is sent: no marks, as there is enough to read and no ticket is expected. */
const entry = async (over: object = {}) =>
  (await tenant.timesheet.create({ data: { userId: ids.ben, ...work, activityType: "Meeting", taskDescription: "Planning the next quarter with the whole team", workDate: on("2027-01-04"), startTime: "09:00", endTime: "12:00", totalHours: 3, status: "SUBMITTED", submittedAt: new Date(), ...over } as never, select: { id: true } })).id;
const make: Record<PushRequestKind, () => Promise<string>> = {
  LEAVE: leave,
  WFH: wfh,
  COMP_OFF: async () => (await tenant.compOffRequest.create({ data: { ...asked(), workDate: on("2027-01-02"), dayKind: "WEEKEND", hoursLogged: 8, days: 1 } as never, select: { id: true } })).id,
  OVERTIME: async () => (await tenant.overtimeClaim.create({ data: { ...asked(), weekStart: on("2026-12-28"), hours: 6.5, workedHours: 46.5, expectedHours: 40 } as never, select: { id: true } })).id,
  CORRECTION: async () => (await tenant.attendanceRegularizationRequest.create({ data: { ...asked(), workDate: on("2026-12-30"), punchInAt: new Date("2026-12-30T09:05:00Z"), punchOutAt: new Date("2026-12-30T18:10:00Z"), reason: "Forgot" } as never, select: { id: true } })).id,
  TIMESHEET: entry
};
const KEY_OF: Record<PushRequestKind, string> = { LEAVE: "leaveRequestId", WFH: "wfhRequestId", COMP_OFF: "compOffRequestId", OVERTIME: "overtimeClaimId", CORRECTION: "regularizationRequestId", TIMESHEET: "timesheetId" };
const TABLE = { LEAVE: "leaveRequest", WFH: "workFromHomeRequest", COMP_OFF: "compOffRequest", OVERTIME: "overtimeClaim", CORRECTION: "attendanceRegularizationRequest", TIMESHEET: "timesheet" } as const;
const statusOf = async (kind: PushRequestKind, id: string) => (await (tenant[TABLE[kind]] as unknown as { findUniqueOrThrow: (a: object) => Promise<{ status: string }> }).findUniqueOrThrow({ where: { id } })).status;
/** As each module tells its approver, without the email. */
const ask = (who: Who, kind: PushRequestKind, id: string) =>
  inOrg(() => dispatchNotification({ userId: ids[who], category: kind === "TIMESHEET" ? "timesheet.awaiting_review" : "leave.requested", title: "Ben Example asks for Sick leave", body: "A reason nobody else may read", link: "/app/my-approvals", metadata: { [KEY_OF[kind]]: id } }));

/** The button. No sign-in, as the service worker has none. */
const press = (secret: unknown, deviceId: unknown) => request(app).post("/api/push/approve").send({ secret, device: deviceId } as object);
const REFUSED = { message: "This could not be approved from here. Open it in the app.", code: "PUSH_NOT_APPROVED" };
const refused = async (secret: unknown, deviceId: unknown) => {
  const { status, body } = await press(secret, deviceId);
  expect([status, body]).toEqual([409, expect.objectContaining(REFUSED)]);
};
/** One request that waits for Dev, and the push for it on Dev's phone. */
async function waiting(kind: PushRequestKind = "WFH", id?: string) {
  const [dev, requestId] = [await device("dev"), id ?? (await make[kind]())];
  await ask("dev", kind, requestId);
  const [message] = await told(dev);
  expect(message!.approve).toMatch(/^[\w-]{43}$/);
  return { dev, id: requestId, secret: message!.approve!, message: message! };
}

/* ---------- The workspace ---------- */

const requireMfa = async (on: boolean) => {
  await controlPrisma.orgAuthMethod.upsert({ where: { organizationId: ORG }, create: { organizationId: ORG, requireMfa: on }, update: { requireMfa: on } });
  forgetMfaPolicy(ORG);
};
const deny = async (modules: Record<string, string[]>) => {
  await tenant.globalNotificationSettings.updateMany({ data: { roleModuleDenies: modules } });
  clearModuleRulesFor(ORG);
};
const POLICY = { leaveEnabled: true, attendanceEnabled: true, wfhEnabled: true, compOffEnabled: true, regularizationEnabled: true, overtimeEnabled: true, overtimeRequireApproval: true, leaveApprovalFallback: "ADMINS" } as const;
async function clear() {
  const mine = { userId: { in: Object.values(ids) } };
  for (const table of Object.values(TABLE)) await (tenant[table] as unknown as { deleteMany: (a: object) => Promise<unknown> }).deleteMany({ where: mine });
  await tenant.pushApproval.deleteMany({});
  await tenant.pushDevice.deleteMany({});
  await tenant.pushPersonChoice.deleteMany({});
  await tenant.leaveBalanceLedger.deleteMany({ where: mine });
  await tenant.approvalDelegation.deleteMany({});
  await tenant.auditLog.deleteMany({ where: { actorId: { in: Object.values(ids) } } });
  await tenant.session.deleteMany({ where: mine });
}

beforeAll(async () => {
  await openWorld();
  await controlPrisma.organization.update({ where: { id: ORG }, data: { planTier: "ENTERPRISE" } });
  await controlPrisma.planTierLimit.update({ where: { tier: "ENTERPRISE" }, data: { leaveManagementEnabled: true, attendanceEnabled: true, hrPoliciesEnabled: true } });
  await tenant.globalAttendanceSettings.upsert({ where: { id: "global" }, create: { id: "global", ...POLICY }, update: POLICY });
  leaveTypeId = (await tenant.leaveType.create({ data: { code: `P${Date.now().toString(36)}`.slice(0, 16), name: "Sick leave", isPaid: true, annualQuota: 12, accrual: "YEARLY_UPFRONT", requiresApproval: true, allowNegative: true, enabled: true } as never, select: { id: true } })).id;
  const project = await tenant.project.create({ data: { name: "Invented project", code: `PD${Date.now().toString(36)}`.toUpperCase(), modules: { create: { name: "Secret module" } } }, include: { modules: true } });
  work = { projectId: project.id, moduleId: project.modules[0]!.id };
  await service.start();
  Object.assign(env, { WEB_PUSH_TEST_ORIGIN: service.origin, WEB_PUSH_PRIVATE_KEY: "1c5f0e7a9b3d8246f1e0d9c8b7a6958473625140f9e8d7c6b5a4938271605f4e", WEB_PUSH_CONTACT: "mailto:it@example.com", SESSION_IDLE_TIMEOUT_MINUTES: 0 });
  forgetPushKeys();
  setPushListener(sendNews);
});
beforeEach(async () => {
  forgetPushLine();
  await clear();
  await tenant.pushSettings.upsert({ where: { id: "global" }, create: { enabled: true }, update: { enabled: true, decideAllowed: true } });
  await tenant.user.updateMany({ where: { id: { in: Object.values(ids) } }, data: { status: "ACTIVE", mustChangePassword: false, mfaEnabled: false, managerId: null } });
  await tenant.user.updateMany({ where: { id: { in: [ids.ana, ids.ben, ids.cara] } }, data: { managerId: ids.dev, timezone: "UTC" } });
  await deny({});
  forgetPushSwitch();
  forgetPushWorkspaces();
  for (const id of Object.values(ids)) changes.resetKey(`push-changes:${ORG}:${id}`);
  for (const ip of ["::/64", "::ffff:127.0.0.1", "127.0.0.1", "::1/64"]) refusals.resetKey(`push-approve:${ORG}:ip:${ip}`);
  service.arrived.length = 0;
  service.answers.length = 0;
});
afterAll(async () => {
  setPushListener(null);
  Object.assign(env, before);
  forgetPushKeys();
  await clear();
  await deny({});
  await tenant.pushSettings.deleteMany({});
  await tenant.leaveType.deleteMany({ where: { id: leaveTypeId } });
  await tenant.projectModule.deleteMany({ where: { projectId: work.projectId } });
  await tenant.project.deleteMany({ where: { id: work.projectId } });
  await tenant.globalAttendanceSettings.deleteMany({});
  await service.stop();
  await closeWorld();
});

describe("what it says", () => {
  it("nothing new until the person switches it on", async () => {
    const dev = await device("dev", {});
    await ask("dev", "LEAVE", await leave());
    const [message] = await told(dev);
    expect(message).toMatchObject({ body: "There is news about your time or a request." });
    expect(message).not.toHaveProperty("approve");
    expect(await tenant.pushApproval.count()).toBe(0);
  });

  it.each([
    ["LEAVE", "Ben Example asks for leave: 8 Mar 2027 to 10 Mar 2027, 3 days"],
    ["WFH", "Ben Example asks to work from home: 8 Mar 2027, 1 day"],
    ["COMP_OFF", "Ben Example asks for comp-off: 1 day for work on 2 Jan 2027"],
    ["OVERTIME", "Ben Example claims overtime: 6.5 hours in the week of 28 Dec 2026"],
    ["CORRECTION", "Ben Example asks to correct 30 Dec 2026: in 09:05, out 18:10"],
    ["TIMESHEET", "Ben Example sent a timesheet: 3 hours on 4 Jan 2027"]
  ] as const)("%s: who and for what, never the type, the reason or the project; and its button approves it", async (kind, words) => {
    const { dev, id, secret, message } = await waiting(kind);
    expect(message.body).toBe(words);
    expect(JSON.stringify(message)).not.toMatch(/sick|reason|project|module|planning/i);
    expect(message.url).toMatch(/^\/app\/open\/[\w-]{36}$/);
    expect((await press(secret, dev.id).expect(200)).body).toEqual({ result: "APPROVED" });
    expect(await statusOf(kind, id)).toBe("APPROVED");
    expect(await tenant.pushApproval.count()).toBe(0);
  });

  it("stays neutral for everything else, also with a request's number in it", async () => {
    const dev = await device("dev");
    const id = await leave();
    for (const category of ["leave.decided", "hr.approval_waiting", "hr.expense_paid"] as const) await inOrg(() => dispatchNotification({ userId: ids.dev, category, title: "x", body: "y", link: "/app", metadata: { leaveRequestId: id } }));
    for (const message of await told(dev)) expect(message).not.toHaveProperty("approve");
    expect(await tenant.pushApproval.count()).toBe(0);
  });

  it("nothing about a request that is not theirs: a super admin who could only override, and the person who asks", async () => {
    const [sup, ben] = [await device("sup"), await device("ben")];
    const id = await leave();
    await ask("sup", "LEAVE", id);
    await ask("ben", "LEAVE", id);
    for (const of of [sup, ben]) expect((await told(of))[0]).toMatchObject({ body: "There is news about your time or a request." });
  });

  it("fits into a push with the longest names, and a name can't turn the line round", async () => {
    const [was, id] = [(await tenant.user.findUniqueOrThrow({ where: { id: ids.ben } })).name, await leave()];
    await tenant.user.update({ where: { id: ids.ben }, data: { name: `\u202E${"ह".repeat(150)}` }, select: { id: true } });
    const dev = await device("dev");
    await ask("dev", "LEAVE", id);
    const [message] = await told(dev);
    await tenant.user.update({ where: { id: ids.ben }, data: { name: was }, select: { id: true } });
    expect(message!.approve).toBeDefined();
    expect(message!.body).not.toContain("\u202E");
    expect(Buffer.byteLength(JSON.stringify(message))).toBeLessThan(PLAIN_BYTES);
  });
});

describe("no button for a request that wants a look first", () => {
  /** The words, without a button or a secret. */
  const silent = async (kind: PushRequestKind, id: string) => {
    const phone = await device("dev");
    await ask("dev", kind, id);
    const [message] = await told(phone);
    return message!.body.startsWith("Ben Example") && !("approve" in message!) && (await tenant.pushApproval.count()) === 0;
  };
  it("short notice", async () => expect(await silent("LEAVE", await leave({ shortNotice: true }))).toBe(true));
  it("a colleague is off on one of the days", async () => {
    await leave({ userId: ids.cara, startDate: on("2027-03-10"), endDate: on("2027-03-12") });
    expect(await silent("LEAVE", await leave())).toBe(true);
  });
  it("whether somebody is off can't be seen", async () => {
    await deny({ "leave.who_is_off": ["MANAGER"] });
    expect(await silent("LEAVE", await leave())).toBe(true);
  });
  it("over the quota", async () => expect(await silent("WFH", await wfh({ overQuota: true }))).toBe(true));
  it("marks on a timesheet", async () => expect(await silent("TIMESHEET", await entry({ taskDescription: "Work" }))).toBe(true));
  it("marked after the push was sent: the button approves it no more", async () => {
    const { dev, id, secret } = await waiting("LEAVE");
    await leave({ userId: ids.cara });
    await refused(secret, dev.id);
    expect(await statusOf("LEAVE", id)).toBe("PENDING");
  });
});

describe("the secret", () => {
  it("is stored as its hash only, for one person, one device, one request and a day", async () => {
    const { dev, id, secret } = await waiting();
    const [row] = await tenant.$queryRawUnsafe<Record<string, unknown>[]>("SELECT * FROM `PushApproval`");
    expect(JSON.stringify(row)).not.toContain(secret);
    expect(row).toMatchObject({ secretHash: createHash("sha256").update(secret).digest("hex"), userId: ids.dev, deviceId: dev.id, sessionId: dev.session, kind: "WFH", requestId: id });
    expect((row!.expiresAt as Date).getTime() - (row!.createdAt as Date).getTime()).toBe(DAY);
    expect(await tenant.pushApproval.findFirst()).not.toHaveProperty("secretHash");
  });

  it("works once", async () => {
    const { dev, id, secret } = await waiting();
    await press(secret, dev.id).expect(200);
    await tenant.workFromHomeRequest.update({ where: { id }, data: { status: "PENDING" } });
    await refused(secret, dev.id);
    expect(await statusOf("WFH", id)).toBe("PENDING");
  });

  it("is used up by a refusal too", async () => {
    const { dev, id, secret } = await waiting();
    await refused(secret, randomUUID());
    await refused(secret, dev.id);
    expect(await statusOf("WFH", id)).toBe("PENDING");
  });

  it("ten presses at the same moment approve once", async () => {
    const { dev, id, secret } = await waiting();
    looked.times = 0;
    const answers = await Promise.all(Array.from({ length: 10 }, () => press(secret, dev.id)));
    // Not only one approval, which the decision service sees to: only one got as far as the request.
    expect(looked.times).toBe(1);
    expect(answers.map((a) => a.status).sort()).toEqual([200, ...Array.from({ length: 9 }, () => 409)]);
    expect(await tenant.auditLog.count({ where: { action: "attendance.wfh_approved", entityId: id } })).toBe(1);
  });

  it("two devices at the same moment approve once, and both secrets are gone", async () => {
    const phones = [await device("dev"), await device("dev")];
    const id = await wfh();
    await ask("dev", "WFH", id);
    const secrets = [(await told(phones[0]!))[0]!.approve, (await told(phones[1]!))[0]!.approve];
    expect(new Set(secrets).size).toBe(2);
    const answers = await Promise.all(phones.map((phone, i) => press(secrets[i], phone.id)));
    expect(answers.map((a) => a.status).sort()).toEqual([200, 409]);
    expect(await tenant.auditLog.count({ where: { action: "attendance.wfh_approved", entityId: id } })).toBe(1);
    expect(await tenant.pushApproval.count()).toBe(0);
  });

  it("is another one for the same request told again, and the first one ends", async () => {
    const { dev, id, secret } = await waiting();
    await ask("dev", "WFH", id);
    const [again] = await told(dev);
    await refused(secret, dev.id);
    await press(again!.approve, dev.id).expect(200);
    expect(await statusOf("WFH", id)).toBe("APPROVED");
  });

  it("ends after a day, and the night deletes it", async () => {
    const { dev, id, secret } = await waiting();
    await expect(inOrg(() => approveFromPush({ secret, device: dev.id }, new Date(Date.now() + DAY)))).rejects.toMatchObject({ code: "PUSH_NOT_APPROVED" });
    expect(await statusOf("WFH", id)).toBe("PENDING");
    await ask("dev", "WFH", id);
    await told(dev);
    await inOrg(() => cleanDevices());
    expect(await tenant.pushApproval.count()).toBe(1);
    await inOrg(() => cleanDevices(new Date(Date.now() + DAY)));
    expect(await tenant.pushApproval.count()).toBe(0);
  });

  it("the answer is the same whatever is wrong, and a body that is no JSON is refused too", async () => {
    const dev = await device("dev");
    for (const secret of ["x".repeat(43), "short", 7, null, undefined, { $ne: "" }, ["a"]]) await refused(secret, dev.id);
    const { status, body } = await request(app).post("/api/push/approve").set("Content-Type", "text/plain").send("{}");
    expect([status, body.code]).toEqual([409, "PUSH_NOT_APPROVED"]);
  });

  it("guessing stops after many refusals, and approving doesn't count", async () => {
    const { dev, secret } = await waiting();
    const { MOST_REFUSALS } = await import("../../src/controllers/push.controller.js");
    for (let left = MOST_REFUSALS - 1; left > 0; left -= 50) await Promise.all(Array.from({ length: Math.min(left, 50) }, () => press("x".repeat(43), dev.id)));
    await press(secret, dev.id).expect(200);
    await press("x".repeat(43), dev.id).expect(409);
    expect((await press("x".repeat(43), dev.id).expect(429)).body.code).toBe("PUSH_TOO_MANY");
  });

  it("is in no log, also when something breaks, which is not called a refusal", async () => {
    const lines: unknown[] = [];
    for (const level of ["error", "warn", "log", "info"] as const) vi.spyOn(console, level).mockImplementation((...args) => {
      lines.push(...args);
    });
    const { dev, secret } = await waiting();
    await tenant.$executeRawUnsafe("RENAME TABLE `WorkFromHomeRequest` TO `WorkFromHomeRequest_away`");
    try {
      const { body } = await press(secret, dev.id).expect(500);
      expect(body.code).toBe("PUSH_APPROVE_FAILED");
    } finally {
      await tenant.$executeRawUnsafe("RENAME TABLE `WorkFromHomeRequest_away` TO `WorkFromHomeRequest`");
      vi.restoreAllMocks();
    }
    expect(lines.length).toBeGreaterThan(0);
    const said = lines.map((l) => (l instanceof Error ? `${l.message} ${l.stack}` : JSON.stringify(l))).join("\n");
    for (const word of [secret, createHash("sha256").update(secret).digest("hex"), ids.dev]) expect(said).not.toContain(word);
  });
});

/** Each of these happens between the push and the press. */
describe("what ends it", () => {
  const admin = async (body: object) => as("sup", await signIn("sup"), "put", "/push/settings", body).expect(200);
  const ends: [what: string, happens: (w: { dev: Device; id: string }) => Promise<unknown>][] = [
    ["signing out", ({ dev }) => inOrg(() => endSessions({ accessToken: signAccessToken(ids.dev, dev.session, ORG) }))],
    ["a session ended by another server", ({ dev }) => tenant.session.update({ where: { id: dev.session }, data: { revokedAt: new Date() } })],
    ["another sign-in on the same device", async ({ dev }) => tenant.pushDevice.update({ where: { id: dev.id }, data: { sessionId: await signIn("dev") }, select: { id: true } })],
    ["removing the device", ({ dev }) => as("dev", dev.session, "delete", `/push/devices/${dev.id}`).expect(204)],
    ["the person's switch", ({ dev }) => as("dev", dev.session, "put", "/push/choices", { decide: false }).expect(200)],
    ["the person's switch, off and on again", async ({ dev }) => {
      for (const decide of [false, true]) await as("dev", dev.session, "put", "/push/choices", { decide }).expect(200);
    }],
    ["no more notifications about time and approvals", ({ dev }) => as("dev", dev.session, "put", "/push/choices", { time: false }).expect(200)],
    ["the workspace forbids it", () => admin({ decideAllowed: false })],
    ["the workspace forbade it for a moment", async () => {
      for (const decideAllowed of [false, true]) await admin({ decideAllowed });
    }],
    ["forbidden on another server", () => tenant.pushSettings.updateMany({ data: { decideAllowed: false } })],
    ["pushes switched off", () => admin({ enabled: false })],
    ["the account closed", () => setStatus("dev", "INACTIVE")],
    ["a new password to choose", async ({ dev }) => {
      await tenant.session.update({ where: { id: dev.session }, data: { authMethod: "PASSWORD" } });
      await tenant.user.update({ where: { id: ids.dev }, data: { mustChangePassword: true }, select: { id: true } });
    }],
    ["the request decided by somebody else", ({ id }) => tenant.workFromHomeRequest.update({ where: { id }, data: { status: "REJECTED" } })],
    ["the request taken back", ({ id }) => tenant.workFromHomeRequest.update({ where: { id }, data: { status: "CANCELLED" } })],
    ["the request changed", ({ id }) => tenant.workFromHomeRequest.update({ where: { id }, data: { dayKeys: ["2027-03-09"] } })],
    ["another approver", ({ id }) => tenant.workFromHomeRequest.update({ where: { id }, data: { approverId: ids.sup } })],
    ["another role", async () => {
      const { id: roleId } = await tenant.role.findFirstOrThrow({ where: { name: "EMPLOYEE" } });
      await tenant.user.update({ where: { id: ids.dev }, data: { roleId }, select: { id: true } });
      await deny({ "leave.wfh": ["EMPLOYEE"] });
    }],
    ["the module switched off for the role", () => deny({ "leave.wfh": ["MANAGER"] })],
    ["work from home switched off", () => tenant.globalAttendanceSettings.updateMany({ data: { wfhEnabled: false } })],
    ["two-factor sign-in required", async ({ dev }) => {
      await tenant.session.update({ where: { id: dev.session }, data: { authMethod: "PASSWORD" } });
      await requireMfa(true);
    }],
    ["a plan that ended", async () => {
      await controlPrisma.organization.update({ where: { id: ORG }, data: { status: "GRACE" } });
      forgetPushWorkspaces();
    }]
  ];
  it.each(ends)("%s", async (_what, happens) => {
    const { dev, id, secret } = await waiting();
    const { roleId } = await tenant.user.findUniqueOrThrow({ where: { id: ids.dev } });
    const was = (await tenant.workFromHomeRequest.findUniqueOrThrow({ where: { id } })).status;
    expect(was).toBe("PENDING");
    try {
      await happens({ dev, id });
      await refused(secret, dev.id);
    } finally {
      await tenant.user.update({ where: { id: ids.dev }, data: { roleId }, select: { id: true } });
      await tenant.globalAttendanceSettings.updateMany({ data: { wfhEnabled: true } });
      await requireMfa(false);
      await controlPrisma.organization.update({ where: { id: ORG }, data: { status: "ACTIVE" } });
    }
    expect(await statusOf("WFH", id)).not.toBe("APPROVED");
  });

  it("a closed workspace, and a super admin is let in there as always", async () => {
    const [dev, sup] = [await waiting(), await device("sup")];
    const forSup = await wfh({ userId: ids.cara, approverId: ids.sup });
    await ask("sup", "WFH", forSup);
    const [message] = await told(sup);
    const maintenance = await import("../../src/services/maintenance.service.js");
    await inOrg(() => maintenance.updateMaintenanceSettings({ enabled: true, scheduledStartAt: new Date(Date.now() - 30_000), scheduledEndAt: new Date(Date.now() + 3_600_000), message: "Closed", userId: ids.sup }));
    try {
      await refused(dev.secret, dev.dev.id);
      await press(message!.approve, sup.id).expect(200);
    } finally {
      await inOrg(() => maintenance.updateMaintenanceSettings({ enabled: false, scheduledStartAt: null, scheduledEndAt: null, message: null, userId: ids.sup }));
    }
    expect(await statusOf("WFH", dev.id)).toBe("PENDING");
  });

  it("it can't be switched on where the workspace forbids it", async () => {
    await admin({ decideAllowed: false });
    const dev = await device("dev", {});
    expect((await as("dev", dev.session, "put", "/push/choices", { decide: true }).expect(409)).body.code).toBe("PUSH_DECIDE_OFF");
    expect((await as("dev", dev.session, "get", "/push").expect(200)).body).toMatchObject({ decideAllowed: false, choices: { decide: false } });
    await as("dev", dev.session, "put", "/push/settings", { decideAllowed: true }).expect(403);
  });
});

describe("a timesheet", () => {
  it("approved in the app and then reopened: the old button doesn't approve it again", async () => {
    const dev = await device("dev");
    const id = await entry({});
    await ask("dev", "TIMESHEET", id);
    const [message] = await told(dev);
    await as("dev", dev.session, "patch", `/timesheets/${id}/approve`, {}).expect(200);
    await as("dev", dev.session, "post", `/timesheets/${id}/reopen`, { reason: "Approved by mistake" }).expect(200);
    await refused(message!.approve, dev.id);
    expect(await statusOf("TIMESHEET", id)).toBe("SUBMITTED");
  });

  it("says so when it is sent for approval, and its button ends when its author changes it", async () => {
    const [dev, ben] = [await device("dev"), await signIn("ben")];
    const id = await entry({ status: "DRAFT", submittedAt: null, workDate: on(new Date(Date.now() - 2 * DAY).toISOString().slice(0, 10)) });
    await as("ben", ben, "post", `/timesheets/${id}/submit`).expect(200);
    const [message] = await told(dev);
    expect(message!.body).toMatch(/^Ben Example sent a timesheet: 3 hours on /);
    await as("ben", ben, "patch", `/timesheets/${id}`, { endTime: "17:00" }).expect(200);
    await refused(message!.approve, dev.id);
    expect(await statusOf("TIMESHEET", id)).toBe("SUBMITTED");
  });

  it("changed in the same moment is not approved: the write itself asks", async () => {
    const id = await entry();
    const { approveOneTimesheet } = await import("../../src/controllers/timesheet.controller.js");
    await tenant.timesheet.update({ where: { id }, data: { lastEditedAt: new Date(), totalHours: 8 } });
    await expect(inOrg(() => approveOneTimesheet(id, { id: ids.dev, name: "Dev", email: "dev@integration.test" } as never, { lastEditedAt: null }))).rejects.toMatchObject({ statusCode: 409 });
    expect(await statusOf("TIMESHEET", id)).toBe("SUBMITTED");
  });

  it("of their own, or without the right to approve time, has neither words nor a button", async () => {
    const [dev, ana] = [await device("dev"), await device("ana")];
    await ask("dev", "TIMESHEET", await entry({ userId: ids.dev }));
    await ask("ana", "TIMESHEET", await entry());
    for (const phone of [dev, ana]) expect((await told(phone))[0]).toMatchObject({ body: "There is news about your time or a request." });
  });
});

describe("somebody who stands in for the approver", () => {
  const standIn = () => tenant.approvalDelegation.create({ data: { delegatorId: ids.sup, delegateId: ids.dev, startDate: on(new Date(Date.now() - DAY).toISOString().slice(0, 10)), endDate: on(new Date(Date.now() + DAY).toISOString().slice(0, 10)), createdById: ids.sup }, select: { id: true } });
  const pushed = async () => {
    const delegation = await standIn();
    const id = await wfh({ userId: ids.zed, approverId: ids.sup });
    return { delegation, ...(await waiting("WFH", id)) };
  };
  it("approves for them, and it is written down", async () => {
    const { dev, id, secret } = await pushed();
    await press(secret, dev.id).expect(200);
    expect(await tenant.workFromHomeRequest.findUniqueOrThrow({ where: { id } })).toMatchObject({ status: "APPROVED", decidedById: ids.dev, onBehalfOfId: ids.sup });
  });
  it("not after it has ended", async () => {
    const { dev, id, secret, delegation } = await pushed();
    await tenant.approvalDelegation.delete({ where: { id: delegation.id } });
    await refused(secret, dev.id);
    expect(await statusOf("WFH", id)).toBe("PENDING");
  });
});

describe("what is written down", () => {
  it("the decision says that it came from a notification, on which device and from where", async () => {
    const { dev, id, secret } = await waiting();
    await press(secret, dev.id).expect(200);
    const row = await tenant.auditLog.findFirstOrThrow({ where: { action: "attendance.wfh_approved", entityId: id } });
    expect(row).toMatchObject({ actorId: ids.dev, actorType: "USER", actorLabel: "notification: Chrome on Android 14", ipAddress: expect.stringContaining("127.0.0.1") });
    expect(await tenant.workFromHomeRequest.findUniqueOrThrow({ where: { id } })).toMatchObject({ decidedById: ids.dev, overriddenBySuperAdmin: false });
  });
  it("so are the two switches, by who pressed them", async () => {
    const dev = await device("dev");
    await as("dev", dev.session, "put", "/push/choices", { decide: false }).expect(200);
    await as("sup", await signIn("sup"), "put", "/push/settings", { decideAllowed: false }).expect(200);
    const rows = await tenant.auditLog.findMany({ where: { action: { startsWith: "push.decide" } }, orderBy: { createdAt: "asc" }, select: { action: true, actorId: true } });
    expect(rows).toEqual([{ action: "push.decide_on", actorId: ids.dev }, { action: "push.decide_off", actorId: ids.dev }, { action: "push.decide_forbidden", actorId: ids.sup }]);
  });
});
