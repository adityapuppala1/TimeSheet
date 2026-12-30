/**
 * Private chat over HTTP against the throwaway test databases: the door, and what stands behind it now (GET /state). Also its two migrations on an
 * installation that is older, on one where they stopped half way, and once more. Invented people only; there is no key and no text here.
 */
import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { ACCESS_OPEN_ROUTES, BUDDY_DEFAULT_SETTINGS, BUDDY_PLAN_COLUMNS, BUDDY_PRIVATE_TRIAL_LIMITS, PLAN_TIER_LIMITS, type BuddyPrivateState, type BuddySettings, type BuddySettingsView } from "@timesheet/shared";
import mariadb from "mariadb";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { parseBuddyKeyRing } from "../../src/config/buddy-key-ring.js";
import { controlPrisma } from "../../src/config/control-prisma.js";
import { env } from "../../src/config/env.js";
import { clearModuleRulesFor } from "../../src/services/module-access.service.js";
import { plans } from "../../src/services/buddy/gate.js";
import { readBuddySwitches } from "../../src/services/buddy/settings.js";
import { forgetWorkspaceKeyCheck } from "../../src/services/buddy/workspace-key.js";
import { BuddyKey, sealWorkspaceKey } from "../../src/utils/buddy-crypto.js";
import { platformDayKey, shiftDayKey } from "../../src/utils/platform-time.js";
import { anonymously, callAs, closeWorld, denyRole, freshChats, fromOtherWorkspace, ids, inOrg, openWorld, ORG, putInPlan, setAccount, settings, tenant, type Method, type Who } from "../helpers/buddy-world.js";

const NODE_ENV = env.NODE_ENV;
const day = (from: number) => shiftDayKey(platformDayKey(new Date()), from);
const trial = (until = day(30), slug: string = ORG) => {
  env.BUDDY_PRIVATE_TRIAL = `${slug}:${until}`;
};
const NOTHING = { message: "There is nothing here.", code: "BUDDY_PRIVATE_NOT_FOUND" };
const extra: string[] = [];

/** One sign-in of each person, in a browser of their own. */
const sessions = {} as Record<Who, string>;
const browsers = {} as Record<Who, string>;
const ask = (who: Who, method: Method = "get", path = "/state", body?: object) => callAs(ids[who], method, `/private${path}`, body, ORG, sessions[who]);
const state = async (who: Who): Promise<BuddyPrivateState> => (await ask(who).expect(200)).body;
/** "TRIAL", "STOPPED PLAN", or the status and code of a refusal. */
const standing = async (who: Who) => {
  const { status, body } = await ask(who);
  if (status !== 200) return `${status} ${body.code}`;
  return body.reason === null ? body.mode : `${body.mode} ${body.reason}`;
};
const OFF = "404 BUDDY_PRIVATE_NOT_FOUND";
const device = async (who: Who, over: object = {}) => {
  const id = randomUUID();
  await tenant.buddyPrivateDevice.create({ data: { id, userId: ids[who], name: "Chrome on Windows", browserId: browsers[who], state: "ACTIVE", main: true, shareEnc: "sealed-share-half", ...over }, select: { id: true } });
  return id;
};
const inPlan = async (over: object) => {
  await controlPrisma.planTierLimit.update({ where: { tier: "TEAM" }, data: over });
  clearModuleRulesFor(ORG);
  plans.reset();
};
const denied = async (denies: Record<string, string[]>) => {
  await tenant.globalNotificationSettings.updateMany({ data: { roleModuleDenies: denies } });
  clearModuleRulesFor(ORG);
};
const activeEmployees = () => tenant.user.count({ where: { status: "ACTIVE", deletedAt: null, isAgent: false, accountType: "EMPLOYEE", NOT: { email: { endsWith: "@system.local" } } } });
async function fillUpTo(count: number) {
  const { id: roleId } = await tenant.role.findFirstOrThrow({ where: { name: "EMPLOYEE" } });
  for (let n = await activeEmployees(); n < count; n += 1) {
    extra.push((await tenant.user.create({ data: { name: "One More", email: `more-${randomUUID()}@integration.test`, passwordHash: "not-a-real-hash", status: "ACTIVE", accountType: "EMPLOYEE", roleId }, select: { id: true } })).id);
  }
}

beforeAll(async () => {
  await openWorld();
  for (const who of Object.keys(ids) as Who[]) {
    browsers[who] = randomUUID();
    sessions[who] = (await tenant.session.create({ data: { userId: ids[who], refreshHash: "x", expiresAt: new Date(Date.now() + 3_600_000), deviceId: browsers[who], rememberMe: true, authMethod: "PASSWORD" }, select: { id: true } })).id;
  }
});
beforeEach(async () => {
  env.NODE_ENV = NODE_ENV;
  delete env.BUDDY_PRIVATE_TRIAL;
  await freshChats();
  plans.reset();
  await tenant.buddyPrivateDevice.deleteMany({});
  await tenant.buddyPrivatePerson.deleteMany({});
  await tenant.user.deleteMany({ where: { id: { in: extra.splice(0) } } });
  await inPlan(Object.fromEntries(BUDDY_PLAN_COLUMNS.map((c) => [c, (PLAN_TIER_LIMITS.TEAM as unknown as Record<string, unknown>)[c]])));
  await settings({ privateChats: true });
});
afterAll(async () => {
  env.NODE_ENV = NODE_ENV;
  delete env.BUDDY_PRIVATE_TRIAL;
  await tenant.buddyPrivateDevice.deleteMany({});
  await tenant.user.deleteMany({ where: { id: { in: extra } } });
  await closeWorld();
});

/** Every route of the contract, also those that are not built yet, and two that will never be. */
const ROUTES: [Method, string][] = [
  ...ACCESS_OPEN_ROUTES.filter(({ rule }) => rule.includes("/buddy/private/")).map(({ rule }): [Method, string] => {
    const [method, path] = rule.split(" ");
    return [method.toLowerCase() as Method, path.replace("/buddy/private", "").replaceAll("*", "17")];
  }),
  ["get", "/nothing"],
  ["get", ""]
];

describe("while it is off", () => {
  const refuses = async (who: Who = "ana") => {
    for (const [method, path] of ROUTES) {
      const { status, body } = await ask(who, method, path, method === "get" ? undefined : {});
      expect([status, body], `${method} ${path}`).toEqual([404, NOTHING]);
    }
  };
  it("there are the nineteen routes of the contract to ask", () => {
    expect(ROUTES).toHaveLength(21);
  });
  // eslint-disable-next-line sonarjs/assertions-in-tests -- `refuses` asserts every route
  it("without the variable every route answers the same 404, though setting, plan and role allow it", async () => {
    await refuses();
    await refuses("sup");
  });
  it.each([
    ["for another workspace", () => trial(day(30), "acme")],
    ["on the day after its last day", () => trial(day(-1))],
    ["more than 90 days ahead", () => trial(day(91))],
    [
      "on a live server",
      () => {
        trial();
        env.NODE_ENV = "production";
      }
    ]
  ])("the same with a trial %s", async (_name, set) => {
    set();
    await refuses();
  });
  it("no plan and no exception of one workspace opens it", async () => {
    await controlPrisma.organization.update({ where: { id: ORG }, data: { planTier: "ENTERPRISE", featureOverrides: { buddyChatEnabled: true, buddyPrivateEnabled: true }, subModuleOverrides: { "buddy.private": true } } });
    clearModuleRulesFor(ORG);
    plans.reset();
    try {
      expect(await standing("ana")).toBe(OFF);
      expect((await callAs(ids.sup, "get", "/settings").expect(200)).body.locks.privateChats.by).toBe("LATER");
    } finally {
      await controlPrisma.organization.update({ where: { id: ORG }, data: { planTier: "TEAM", featureOverrides: {}, subModuleOverrides: {} } });
      clearModuleRulesFor(ORG);
    }
  });
  it("with a trial, but not switched on: nothing either, and the rest of Buddy Chat works", async () => {
    trial();
    await settings({ privateChats: false });
    await refuses();
    expect((await callAs(ids.ana, "get", "/status").expect(200)).body.available).toBe(true);
    await settings({ enabled: false, privateChats: true });
    await refuses();
  });
  it("nobody without a session, with a token that has none, or from another workspace", async () => {
    trial();
    expect(await standing("ana")).toBe("TRIAL");
    expect((await anonymously("get", "/private/state")).status).toBe(401);
    expect((await fromOtherWorkspace("get", "/private/state")).status).toBe(401);
    const { status, body } = await callAs(ids.ana, "get", "/private/state");
    expect([status, body]).toEqual([404, NOTHING]);
  });
});

describe("while a trial runs", () => {
  beforeEach(() => trial());

  it("says so, for somebody who has set up nothing", async () => {
    expect(await state("ana")).toEqual({ mode: "TRIAL", reason: null, trial: { until: day(30), peopleMax: 25 }, me: { id: ids.ana, workspaceId: ORG }, hasIdentity: false, identityVersion: 0, deviceVersion: 0, devices: [], hereId: null, remembered: true, waiting: false, retentionDays: 365, now: expect.any(String) });
    const answer = await ask("ana");
    expect(answer.headers["cache-control"]).toBe("no-store");
    expect(Math.abs(Date.parse(answer.body.now) - Date.now())).toBeLessThan(60_000);
  });
  it("says for how many days messages are kept, so that each device deletes its own", async () => {
    await settings({ privateChats: true, retentionDays: 30 });
    expect((await state("ana")).retentionDays).toBe(30);
    await settings({ privateChats: true, retentionDays: null });
    expect((await state("ana")).retentionDays).toBeNull();
  });
  it("on its last day too", async () => {
    trial(day(0));
    expect(await standing("ana")).toBe("TRIAL");
  });
  it("shows your own devices, which one this is, and that something waits; never a key, or anything of others", async () => {
    await tenant.buddyPrivatePerson.create({ data: { userId: ids.ana, identityKeys: '{"public":1}', identityVersion: 2, deviceVersion: 5 } });
    const old = await device("ana", { state: "REMOVED", main: false });
    const phone = await device("ana", { main: false, browserId: randomUUID(), name: "Phone", createdAt: new Date(0) });
    const here = await device("ana");
    const foreign = await device("ben");
    await tenant.buddyPrivateItem.create({ data: { deviceId: phone, chatId: 1, seq: 1, copyEnc: new Uint8Array(3) }, select: { id: true } });
    const answer = await ask("ana").expect(200);
    expect(answer.body).toMatchObject({ hasIdentity: true, identityVersion: 2, deviceVersion: 5, hereId: here, waiting: false });
    expect(answer.body.devices.map((d: { id: string; main: boolean }) => [d.id, d.main])).toEqual([[here, true], [phone, false]]);
    for (const hidden of [old, foreign, "share", "public", browsers.ana]) expect(answer.text).not.toContain(hidden);
    await tenant.buddyPrivateItem.create({ data: { deviceId: here, chatId: 1, seq: 1, copyEnc: new Uint8Array(3) }, select: { id: true } });
    expect((await state("ana")).waiting).toBe(true);
  });
  it('a sign-in without "Remember me" is told, and another browser is no device', async () => {
    await device("ana");
    await tenant.session.update({ where: { id: sessions.ana }, data: { rememberMe: false, deviceId: randomUUID() } });
    try {
      expect(await state("ana")).toMatchObject({ remembered: false, hereId: null });
    } finally {
      await tenant.session.update({ where: { id: sessions.ana }, data: { rememberMe: true, deviceId: browsers.ana } });
    }
  });
  it("the 25th person is fine; the 26th stops it for those who have a device, and closes it for the others", async () => {
    await device("ana");
    await fillUpTo(BUDDY_PRIVATE_TRIAL_LIMITS.peopleMax);
    expect(await activeEmployees()).toBe(25);
    expect([await standing("ana"), await standing("ben")]).toEqual(["TRIAL", "TRIAL"]);
    await fillUpTo(BUDDY_PRIVATE_TRIAL_LIMITS.peopleMax + 1);
    expect([await standing("ana"), await standing("ben")]).toEqual(["STOPPED TRIAL_FULL", OFF]);
    // Somebody leaves: it goes on by itself.
    await tenant.user.update({ where: { id: extra[0] }, data: { status: "INACTIVE" }, select: { id: true } });
    expect([await standing("ana"), await standing("ben")]).toEqual(["TRIAL", "TRIAL"]);
  });
  it("a server that can't open the workspace's key says so, instead of letting anybody in", async () => {
    const foreign = sealWorkspaceKey(BuddyKey.random(), { orgId: ORG, version: 1 }, parseBuddyKeyRing(`v1:${randomBytes(32).toString("hex")}`)!);
    await tenant.buddyWorkspaceKey.update({ where: { version: 1 }, data: { wrappedKey: foreign }, select: { version: true } });
    forgetWorkspaceKeyCheck(ORG);
    expect(await standing("ana")).toBe("503 BUDDY_SERVER");
    await tenant.buddyWorkspaceKey.deleteMany({});
    forgetWorkspaceKeyCheck(ORG);
  });
});

describe("when it ends for somebody who has a device", () => {
  const endings: [string, () => unknown, string][] = [
    ["the switch of Private chat", () => settings({ privateChats: false }), "SETTING"],
    ["the switch of Buddy Chat", () => settings({ enabled: false, privateChats: true }), "SETTING"],
    ["the plan loses Private chat", () => inPlan({ buddyPrivateEnabled: false }), "PLAN"],
    ["the plan loses Buddy Chat", () => putInPlan(false).then(() => plans.reset()), "PLAN"],
    ["the last day is over", () => trial(day(-1)), "TRIAL_ENDED"],
    ["the variable is taken away", () => delete env.BUDDY_PRIVATE_TRIAL, "TRIAL_ENDED"]
  ];
  it.each(endings)("%s: they go on reading, and everybody else has nothing", async (_name, end, reason) => {
    trial();
    const here = await device("ana");
    await device("ben", { state: "REMOVED" });
    await end();
    expect(await state("ana")).toMatchObject({ mode: "STOPPED", reason, trial: null, hereId: here });
    expect([await standing("ben"), await standing("cara")]).toEqual([OFF, OFF]);
  });
  it("a role or an account that may not use it: closed, and nothing is deleted", async () => {
    trial();
    const here = await device("ana");
    for (const part of ["buddy.private", "buddy.chat"]) {
      await denied({ [part]: ["EMPLOYEE"] });
      expect([part, await standing("ana"), await standing("dev")]).toEqual([part, OFF, "TRIAL"]);
    }
    await denyRole(null);
    await setAccount("ana", "EXTERNAL");
    expect(await standing("ana")).toBe(OFF);
    await setAccount("ana", "EMPLOYEE");
    expect((await state("ana")).hereId).toBe(here);
  });
});

describe("the switch, for super admins", () => {
  const read = async (): Promise<BuddySettingsView> => (await callAs(ids.sup, "get", "/settings").expect(200)).body;
  const save = async (over: Partial<BuddySettings>) => {
    const view = await read();
    return callAs(ids.sup, "put", "/settings", { version: view.version, settings: { ...view.settings, ...over } });
  };
  beforeEach(() => settings({ privateChats: false }));

  it("can't be turned on without a trial, nor after one, nor with too many people", async () => {
    const refused = async () => {
      const { status, body } = await save({ privateChats: true });
      expect([status, body.code]).toEqual([409, "BUDDY_NOT_READY"]);
      expect((await read()).settings.privateChats).toBe(false);
      return body.message;
    };
    expect(await refused()).toBe("Private chat is not available yet.");
    expect(await read()).not.toHaveProperty("privateTrial");
    trial(day(-1));
    expect(await refused()).toBe("The trial of Private chat has ended.");
    trial();
    await fillUpTo(BUDDY_PRIVATE_TRIAL_LIMITS.peopleMax + 1);
    expect(await refused()).toContain("25 active employees");
    expect((await read()).privateTrial).toEqual({ until: day(30), peopleMax: 25 });
  });
  it("can be turned on while the trial runs and the plan has it, and off at any time", async () => {
    trial();
    await inPlan({ buddyPrivateEnabled: false });
    expect((await read()).locks.privateChats).toEqual({ by: "PLAN", reason: "Private chat is not in your plan." });
    expect((await save({ privateChats: true })).status).toBe(403);
    await inPlan({ buddyPrivateEnabled: true });
    expect((await read()).locks.privateChats).toBeUndefined();
    expect(await standing("ana")).toBe(OFF);
    expect((await save({ privateChats: true })).status).toBe(200);
    expect(await standing("ana")).toBe("TRIAL");
    expect((await inOrg(readBuddySwitches)).buddyPrivate).toBe(true);
    delete env.BUDDY_PRIVATE_TRIAL;
    expect((await inOrg(readBuddySwitches)).buddyPrivate).toBe(false);
    // It is stored as on now. Another setting can still be saved, and this one switched off.
    expect((await save({ stickers: false })).status).toBe(200);
    expect((await save({ privateChats: false })).status).toBe(200);
  });
  it("is off in a workspace that never saved anything", () => {
    expect(BUDDY_DEFAULT_SETTINGS.privateChats).toBe(false);
  });
});

/* ---------- Tables and migrations ---------- */

const TABLES = ["BuddyPrivatePerson", "BuddyPrivateDevice", "BuddyPrivateKey", "BuddyPrivateChat", "BuddyPrivateMessage", "BuddyPrivateItem", "BuddyPrivateEvent"];
/** On a throwaway test database only: the name is checked first. */
async function onDatabase<T>(databaseUrl: string, work: (query: (sql: string) => Promise<Record<string, unknown>[]>) => Promise<T>): Promise<T> {
  const url = new URL(databaseUrl);
  if (!url.pathname.endsWith("_test")) throw new Error("Not a test database.");
  const db = await mariadb.createConnection({ host: url.hostname, port: Number(url.port || 3306), user: decodeURIComponent(url.username), password: decodeURIComponent(url.password), database: url.pathname.slice(1), multipleStatements: true, allowPublicKeyRetrieval: true });
  try {
    return await work((sql) => db.query(sql));
  } finally {
    await db.end();
  }
}
const file = (name: string) => readFileSync(fileURLToPath(new URL(`../../prisma/${name}/migration.sql`, import.meta.url)), "utf8");

describe("the migration of the tables", () => {
  const shape = () =>
    onDatabase(process.env.DATABASE_URL!, async (query) => {
      const made: unknown[] = [];
      for (const table of TABLES) made.push(String((await query(`SHOW CREATE TABLE \`${table}\``))[0]["Create Table"]).replace(/ AUTO_INCREMENT=\d+/, ""));
      made.push(await query("SELECT COLUMN_TYPE, IS_NULLABLE FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'BuddyReport' AND COLUMN_NAME = 'proof'"));
      return JSON.stringify(made);
    });
  const migrate = () => onDatabase(process.env.DATABASE_URL!, (query) => query(file("migrations/20270325100000_buddy_chat_private")));

  it("an older installation, one where it stopped half way, and a second run all end up like a new one, and reports stay", async () => {
    const fresh = await shape();
    const id = randomUUID();
    await tenant.buddyReport.create({ data: { id, chatId: 1, seq: 1, chatKind: "GROUP", authorId: ids.ben, wrappedKey: "x", detailsEnc: new Uint8Array(1), createdAt: new Date() }, select: { id: true } });
    const takeAway = (tables: string[], column: boolean) =>
      onDatabase(process.env.DATABASE_URL!, async (query) => {
        for (const table of tables) await query(`DROP TABLE \`${table}\``);
        if (column) await query("ALTER TABLE `BuddyReport` DROP COLUMN `proof`");
      });
    // From the last to the first, so that no foreign key is in the way.
    const backwards = [...TABLES].reverse();
    for (const [tables, column] of [[backwards, true], [backwards.slice(0, 3), true], [backwards.slice(0, 1), false], [[], false]] as [string[], boolean][]) {
      await takeAway(tables, column);
      await migrate();
      expect(await shape()).toBe(fresh);
    }
    expect(await tenant.buddyReport.findUniqueOrThrow({ where: { id }, select: { proof: true, chatKind: true } })).toEqual({ proof: null, chatKind: "GROUP" });
    await tenant.buddyReport.delete({ where: { id }, select: { id: true } });
  });
});

describe("the migration of the plans", () => {
  it("gives Team and Enterprise what a new installation has, Starter nothing, and nothing to a plan whose Buddy Chat was taken away", async () => {
    const tiers = ["STARTER", "TEAM", "ENTERPRISE"] as const;
    const migrate = () => onDatabase(process.env.CONTROL_DATABASE_URL!, (query) => query(file("control/migrations/20270325110000_buddy_private_entitlement")));
    const now = async () => Object.fromEntries((await controlPrisma.planTierLimit.findMany({ select: { tier: true, buddyPrivateEnabled: true } })).map((row) => [row.tier, row.buddyPrivateEnabled]));
    const chat = (tier: (typeof tiers)[number], buddyChatEnabled: boolean) => controlPrisma.planTierLimit.update({ where: { tier }, data: { buddyChatEnabled }, select: { tier: true } });
    const older = () => onDatabase(process.env.CONTROL_DATABASE_URL!, (query) => query("ALTER TABLE `PlanTierLimit` DROP COLUMN `buddyPrivateEnabled`"));

    for (const tier of tiers) await chat(tier, PLAN_TIER_LIMITS[tier].buddyChatEnabled);
    await older();
    await migrate();
    expect(await now()).toEqual(Object.fromEntries(tiers.map((tier) => [tier, PLAN_TIER_LIMITS[tier].buddyPrivateEnabled])));
    await migrate();
    expect(await now()).toEqual({ STARTER: false, TEAM: true, ENTERPRISE: true });

    await chat("ENTERPRISE", false);
    await older();
    await migrate();
    expect(await now()).toEqual({ STARTER: false, TEAM: true, ENTERPRISE: false });
    await controlPrisma.planTierLimit.update({ where: { tier: "ENTERPRISE" }, data: { buddyChatEnabled: true, buddyPrivateEnabled: true }, select: { tier: true } });
  });
});

describe("what the tables keep", () => {
  it("one-time keys whose names differ only in upper and lower case are two keys, and go with their device", async () => {
    const deviceId = await device("ana");
    for (const keyId of ["signed_curve25519:AAAAAAAAAAA", "signed_curve25519:AAAAAAAAAAa", "signed_curve25519:AAAAAAAAAaA"]) await tenant.buddyPrivateKey.create({ data: { deviceId, keyId, value: "{}" } });
    expect(await tenant.buddyPrivateKey.count({ where: { deviceId } })).toBe(3);
    expect((await tenant.buddyPrivateKey.findMany({ where: { deviceId, keyId: "signed_curve25519:AAAAAAAAAAa" } })).map((key) => key.keyId)).toEqual(["signed_curve25519:AAAAAAAAAAa"]);
    await tenant.buddyPrivateItem.create({ data: { deviceId, chatId: 1, seq: 1, copyEnc: new Uint8Array(1) }, select: { id: true } });
    await tenant.buddyPrivateDevice.delete({ where: { id: deviceId }, select: { id: true } });
    expect([await tenant.buddyPrivateKey.count({ where: { deviceId } }), await tenant.buddyPrivateItem.count({ where: { deviceId } })]).toEqual([0, 0]);
  });
  it("two people have one chat, a message is stored once, and a chat with messages can't be deleted by accident", async () => {
    const pairKey = [ids.ana, ids.ben].sort().join(":");
    const { id: chatId } = await tenant.buddyPrivateChat.create({ data: { pairKey, firstId: ids.ana, secondId: ids.ben } });
    await expect(tenant.buddyPrivateChat.create({ data: { pairKey } })).rejects.toMatchObject({ code: "P2002" });
    const commitment = new Uint8Array(randomBytes(32));
    const message = { id: randomUUID(), chatId, seq: 1, senderId: ids.ana, commitment, sentAt: new Date() };
    await tenant.buddyPrivateMessage.create({ data: message });
    await expect(tenant.buddyPrivateMessage.create({ data: { ...message, seq: 2 } })).rejects.toMatchObject({ code: "P2002" });
    expect([...(await tenant.buddyPrivateMessage.findUniqueOrThrow({ where: { id: message.id } })).commitment!]).toEqual([...commitment]);
    await expect(tenant.buddyPrivateChat.delete({ where: { id: chatId } })).rejects.toMatchObject({ code: "P2003" });
    await tenant.buddyPrivateMessage.deleteMany({ where: { chatId } });
    // Of people who were erased nothing is left to compare, and there can be many such chats.
    for (const id of [chatId, (await tenant.buddyPrivateChat.create({ data: { pairKey: "x:y" } })).id]) await tenant.buddyPrivateChat.update({ where: { id }, data: { pairKey: null, firstId: null, secondId: null } });
    await tenant.buddyPrivateChat.deleteMany({});
  });
  it("the storage key's half and a sealed copy come only when they are named, and a copy of 128 KB fits", async () => {
    const id = await device("ana");
    const copyEnc = new Uint8Array(randomBytes(128 * 1024));
    await tenant.buddyPrivateItem.create({ data: { deviceId: id, chatId: 1, seq: 1, copyEnc }, select: { id: true } });
    expect(Object.keys(await tenant.buddyPrivateDevice.findUniqueOrThrow({ where: { id } }))).not.toContain("shareEnc");
    expect(Object.keys((await tenant.buddyPrivateDevice.findUniqueOrThrow({ where: { id }, include: { items: true } })).items[0])).not.toContain("copyEnc");
    expect((await tenant.buddyPrivateDevice.findUniqueOrThrow({ where: { id }, select: { shareEnc: true } })).shareEnc).toBe("sealed-share-half");
    expect(Buffer.compare(Buffer.from((await tenant.buddyPrivateItem.findFirstOrThrow({ where: { deviceId: id }, select: { copyEnc: true } })).copyEnc), Buffer.from(copyEnc))).toBe(0);
  });
});
