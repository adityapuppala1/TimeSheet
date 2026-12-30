/**
 * Buddy Chat, phase 1, against REAL MySQL/MariaDB: the throwaway `<db>_test` databases. Invented people and texts only; no email.
 * What only a real database and the real sign-in check can prove: both migrations run again without harm; the plan, the switch and
 * the role each close it on their own over HTTP; two saves or two keys at once; what the tables keep; replacing the master key.
 */
import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { PrismaClient } from "@prisma/client";
import { BUDDY_DEFAULT_SETTINGS, BUDDY_PLAN_COLUMNS, PLAN_TIER_LIMITS, type BuddySettings, type BuddySettingsView, type BuddyStatus } from "@timesheet/shared";
import express from "express";
import mariadb from "mariadb";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { controlPrisma } from "../../src/config/control-prisma.js";
import { parseBuddyKeyRing } from "../../src/config/buddy-key-ring.js";
import { mysqlAdapter } from "../../src/utils/prisma-adapter.js";
import { signAccessToken } from "../../src/utils/security.js";
import { runInTenant } from "../helpers/tenant-context.js";

const { TENANT_CLIENT_OMIT } = await import("../../src/config/prisma.js");
const { tenantContext } = await import("../../src/config/tenant-context.js");
const { errorHandler } = await import("../../src/middleware/error.js");
const { buddyRouter } = await import("../../src/controllers/buddy.controller.js");
const { clearModuleRulesFor } = await import("../../src/services/module-access.service.js");
const { saveOrgPlanAccess } = await import("../../src/services/plan-access.service.js");
const { ensureWorkspaceKey, forgetWorkspaceKeyCheck, getWorkspaceKey, rekeyWorkspaceKeys } = await import("../../src/services/buddy/workspace-key.js");
const crypto = await import("../../src/utils/buddy-crypto.js");

const RUN = Date.now().toString(36);
const ORG = `org-buddy-${RUN}`;
let tenant: PrismaClient;
const who = { admin: "", ana: "" };
const run = <T>(fn: () => Promise<T>) => runInTenant(tenant, fn, ORG, "buddy-integration");

const app = express();
app.use(express.json());
app.use((_req, _res, next) => tenantContext.run({ orgId: ORG, orgSlug: "buddy-integration", client: tenant }, next));
app.use("/api/buddy", buddyRouter);
app.use(errorHandler);
const bearer = (key: keyof typeof who) => ({ Authorization: `Bearer ${signAccessToken(who[key], undefined as unknown as string, ORG)}` });
const status = async (key: keyof typeof who): Promise<BuddyStatus> => (await request(app).get("/api/buddy/status").set(bearer(key)).expect(200)).body;
const read = async (): Promise<BuddySettingsView> => (await request(app).get("/api/buddy/settings").set(bearer("admin")).expect(200)).body;
const save = (version: number, over: Partial<BuddySettings> = {}, key: keyof typeof who = "admin") =>
  request(app).put("/api/buddy/settings").set(bearer(key)).send({ version, settings: { ...BUDDY_DEFAULT_SETTINGS, ...over } });
const switchTo = async (enabled: boolean) => {
  const view = await read();
  await save(view.version, { ...view.settings, enabled, reportReviewerIds: [who.ana] }).expect(200);
};

/** Runs a migration file the way `migrate deploy` does: whole, on one connection. */
async function runMigration(databaseUrl: string, file: string) {
  expect(new URL(databaseUrl).pathname).toMatch(/_test$/);
  const url = new URL(databaseUrl);
  const db = await mariadb.createConnection({ host: url.hostname, port: Number(url.port || 3306), user: decodeURIComponent(url.username), password: decodeURIComponent(url.password), database: url.pathname.slice(1), multipleStatements: true });
  try {
    await db.query(readFileSync(fileURLToPath(new URL(`../../prisma/${file}/migration.sql`, import.meta.url)), "utf8"));
  } finally {
    await db.end();
  }
}
const tier = async (name: "STARTER" | "TEAM" | "ENTERPRISE") => (await controlPrisma.planTierLimit.findUniqueOrThrow({ where: { tier: name } })) as unknown as Record<string, unknown>;
const buddyColumns = (row: object) => Object.fromEntries(BUDDY_PLAN_COLUMNS.map((column) => [column, (row as Record<string, unknown>)[column]]));

async function emptyTables() {
  await tenant.buddySearchWord.deleteMany({});
  await tenant.buddyMessage.deleteMany({});
  await tenant.buddyChatMember.deleteMany({});
  await tenant.buddyChat.deleteMany({});
  await tenant.buddyChatSettings.deleteMany({});
  await tenant.buddyWorkspaceKey.deleteMany({});
}

beforeAll(async () => {
  for (const url of [process.env.DATABASE_URL, process.env.CONTROL_DATABASE_URL]) expect(new URL(url ?? "").pathname).toMatch(/_test$/);
  tenant = new PrismaClient({ adapter: mysqlAdapter(process.env.DATABASE_URL ?? ""), omit: TENANT_CLIENT_OMIT }) as unknown as PrismaClient;
  for (const [key, name] of [["admin", "SUPER_ADMIN"], ["ana", "EMPLOYEE"]] as const) {
    const role = await tenant.role.findFirstOrThrow({ where: { name } });
    who[key] = (await tenant.user.create({ data: { name: `Buddy ${key} Test`, email: `buddy-${key}-${RUN}@integration.test`, passwordHash: "not-a-real-hash", status: "ACTIVE", roleId: role.id }, select: { id: true } })).id;
  }
  await controlPrisma.organization.create({ data: { id: ORG, name: "Buddy Integration Test", slug: ORG, status: "ACTIVE", planTier: "TEAM" } });
});
beforeEach(async () => {
  await emptyTables();
  for (const name of ["STARTER", "TEAM", "ENTERPRISE"] as const) await controlPrisma.planTierLimit.update({ where: { tier: name }, data: buddyColumns(PLAN_TIER_LIMITS[name]) });
  await controlPrisma.organization.update({ where: { id: ORG }, data: { planTier: "TEAM", featureOverrides: undefined } });
  await tenant.globalNotificationSettings.updateMany({ data: { roleModuleDenies: {} } });
  clearModuleRulesFor(ORG);
  forgetWorkspaceKeyCheck(ORG);
});
afterAll(async () => {
  await emptyTables();
  await tenant.globalNotificationSettings.updateMany({ data: { roleModuleDenies: {} } });
  await tenant.auditLog.deleteMany({ where: { actorId: { in: Object.values(who) } } });
  await tenant.user.deleteMany({ where: { id: { in: Object.values(who) } } });
  await controlPrisma.organization.delete({ where: { id: ORG } });
  await tenant.$disconnect();
});

describe("the migrations run again without harm", () => {
  it("the tables keep what is in them", async () => {
    await save(0, { stickers: false }).expect(200);
    const { id: chatId } = await tenant.buddyChat.create({ data: { kind: "GROUP" } });
    await tenant.buddyChatMember.create({ data: { chatId, userId: who.ana, toSeq: 12 } });
    await tenant.buddyInvestigationApprover.create({ data: { userId: who.ana, since: new Date(), chosenById: who.ana, chosenBehind: "[]", confirmedBehind: "[]" } });
    for (const file of ["20270111100000_buddy_chat_foundation", "20270112100000_buddy_chat_room", "20270113100000_buddy_chat_groups", "20270113100000_buddy_chat_groups", "20270117100000_buddy_chat_search_index", "20270118100000_buddy_chat_reports", "20270119100000_buddy_chat_notices", "20270320100000_buddy_chat_investigations"]) await runMigration(process.env.DATABASE_URL!, `migrations/${file}`);
    expect((await read()).settings.stickers).toBe(false);
    expect((await tenant.buddyChatMember.findFirstOrThrow({ where: { chatId } })).toSeq).toBe(12);
    expect(await tenant.buddyInvestigationApprover.deleteMany({ where: { userId: who.ana } })).toEqual({ count: 1 });
  });
  it("the plans end up as they are sold, a number somebody chose stays, and Starter gets nothing", async () => {
    const migrate = async () => {
      for (const file of ["20270111100000_buddy_chat_entitlements", "20270320110000_buddy_investigations_entitlement", "20270325110000_buddy_private_entitlement"]) await runMigration(process.env.CONTROL_DATABASE_URL!, `control/migrations/${file}`);
    };
    const nothing = buddyColumns(PLAN_TIER_LIMITS.STARTER);
    for (const name of ["TEAM", "ENTERPRISE"] as const) await controlPrisma.planTierLimit.update({ where: { tier: name }, data: nothing });
    await migrate();
    for (const name of ["STARTER", "TEAM", "ENTERPRISE"] as const) expect(buddyColumns(await tier(name)), name).toEqual(buddyColumns(PLAN_TIER_LIMITS[name]));
    const chosen = { buddyMaxGroupSize: 20, buddyMaxFileMb: 40, buddyStorageMb: 60 };
    for (const name of ["TEAM", "ENTERPRISE"] as const) await controlPrisma.planTierLimit.update({ where: { tier: name }, data: chosen });
    await migrate();
    for (const name of ["TEAM", "ENTERPRISE"] as const) expect(await tier(name), name).toMatchObject(chosen);
  });
});

describe("who may use it, over HTTP", () => {
  it("a workspace that never touched it answers OFF and stores nothing", async () => {
    expect(await status("ana")).toMatchObject({ available: false, reason: "OFF" });
    expect(await read()).toMatchObject({ version: 0, settings: BUDDY_DEFAULT_SETTINGS });
    expect([await tenant.buddyChatSettings.count(), await tenant.buddyWorkspaceKey.count()]).toEqual([0, 0]);
  });

  it("the settings are for super admins, and nobody without a session gets an answer", async () => {
    await request(app).get("/api/buddy/status").expect(401);
    await request(app).get("/api/buddy/settings").set(bearer("ana")).expect(403);
    await request(app).post("/api/buddy/settings/approvers").set(bearer("ana")).send({ decision: "REFUSED", hash: "0".repeat(64) }).expect(403);
    await save(0, { enabled: true }, "ana").expect(403);
    expect(await tenant.buddyChatSettings.count()).toBe(0);
  });

  it("the switch, the plan and the role each close it on their own, and it opens again", async () => {
    await switchTo(true);
    expect(await status("ana")).toMatchObject({ available: true, can: { createGroups: true }, limits: { maxGroupSize: 200, maxFileMb: 100 } });

    await switchTo(false);
    expect((await status("ana")).reason).toBe("OFF");
    await switchTo(true);

    await controlPrisma.planTierLimit.update({ where: { tier: "TEAM" }, data: { buddyChatEnabled: false } });
    expect((await status("ana")).reason).toBe("NOT_IN_PLAN");
    await controlPrisma.planTierLimit.update({ where: { tier: "TEAM" }, data: { buddyChatEnabled: true } });
    expect((await status("ana")).available).toBe(true);

    await tenant.globalNotificationSettings.updateMany({ data: { roleModuleDenies: { "buddy.chat": ["EMPLOYEE"] } } });
    clearModuleRulesFor(ORG);
    expect((await status("ana")).reason).toBe("ROLE");
    expect((await status("admin")).available).toBe(true);
  });

  it("one workspace's exception closes it for that workspace alone", async () => {
    await switchTo(true);
    const { getOrgPlanAccess } = await import("../../src/services/plan-access.service.js");
    const { version } = await getOrgPlanAccess(ORG);
    await saveOrgPlanAccess(ORG, { capabilities: {}, parts: { buddy: false }, version }, async () => undefined);
    expect((await status("ana")).reason).toBe("NOT_IN_PLAN");
    expect((await tier("TEAM")).buddyChatEnabled).toBe(true);
    const again = await getOrgPlanAccess(ORG);
    await saveOrgPlanAccess(ORG, { capabilities: {}, parts: {}, version: again.version }, async () => undefined);
    expect((await status("ana")).available).toBe(true);
  });

  it("Starter never has it, whatever was stored for the plan or the workspace", async () => {
    await switchTo(true);
    await controlPrisma.planTierLimit.update({ where: { tier: "STARTER" }, data: buddyColumns(PLAN_TIER_LIMITS.TEAM) });
    await controlPrisma.organization.update({ where: { id: ORG }, data: { planTier: "STARTER", featureOverrides: { buddyChatEnabled: true, buddyMaxGroupSize: 50 } } });
    clearModuleRulesFor(ORG);
    expect((await status("ana")).reason).toBe("NOT_IN_PLAN");
    const view = await read();
    expect(view.plan).toMatchObject({ chat: false, maxGroupSize: 0 });
    await save(view.version, { ...view.settings, enabled: false }).expect(200);
    expect((await save(view.version + 1, { enabled: true }).expect(403)).body.code).toBe("BUDDY_NOT_IN_PLAN");
    await controlPrisma.organization.update({ where: { id: ORG }, data: { featureOverrides: {} } });
  });
});

describe("saving, at the same time", () => {
  it("of two first saves one counts, and the other is told", async () => {
    const answers = await Promise.all([save(0, { stickers: false }), save(0, { readReceipts: false })]);
    expect(answers.map((a) => a.status).sort()).toEqual([200, 409]);
    expect((await read()).version).toBe(1);
  });
  it("of two later saves one counts, and the other is told", async () => {
    await save(0, { stickers: false }).expect(200);
    const answers = await Promise.all([save(1, { stickers: true }), save(1, { readReceipts: false })]);
    expect(answers.map((a) => a.status).sort()).toEqual([200, 409]);
    expect((await read()).version).toBe(2);
  });
  it("records who and what, without the values", async () => {
    await save(0, { enabled: true, reportReviewerIds: [who.ana], blockedWords: ["bluebird"] }).expect(200);
    const row = await tenant.auditLog.findFirstOrThrow({ where: { actorId: who.admin, action: "buddy.settings_updated" }, orderBy: { createdAt: "desc" } });
    expect(row.metadata).toEqual({ version: 1, changed: ["enabled", "reportReviewerIds", "blockedWords"], switchedOn: true });
    expect(JSON.stringify(row)).not.toContain("bluebird");
  });
});

describe("keys", () => {
  it("a server with other keys says SERVER over HTTP, and reads no sealed column by accident", async () => {
    await switchTo(true);
    expect((await status("ana")).available).toBe(true);
    const foreign = crypto.sealWorkspaceKey(crypto.BuddyKey.random(), { orgId: ORG, version: 1 }, parseBuddyKeyRing(`v1:${randomBytes(32).toString("hex")}`)!);
    await tenant.buddyWorkspaceKey.update({ where: { version: 1 }, data: { wrappedKey: foreign } });
    forgetWorkspaceKeyCheck(ORG);
    expect(await status("ana")).toMatchObject({ available: false, reason: "SERVER" });
    expect(Object.keys((await tenant.buddyWorkspaceKey.findFirst())!)).not.toContain("wrappedKey");
  });

  it("five first uses at once make one key, and all get the same", async () => {
    const keys = await Promise.all(Array.from({ length: 5 }, () => run(() => ensureWorkspaceKey(ORG))));
    expect(await tenant.buddyWorkspaceKey.count()).toBe(1);
    expect(new Set(keys.map((k) => crypto.BuddyKey.bytesOf(k.key).toString("hex"))).size).toBe(1);
  });

  it("replacing the master key moves the workspace key, and an old message still opens with the new one alone", async () => {
    const [k1, k2, k3] = Array.from({ length: 3 }, () => randomBytes(32).toString("hex"));
    const [one, both, two, other] = [`v1:${k1}`, `v1:${k1},v2:${k2}`, `v2:${k2}`, `v1:${k3},v2:${k2}`].map((raw) => parseBuddyKeyRing(raw)!);
    const workspace = await run(() => ensureWorkspaceKey(ORG, one));
    const chatKey = crypto.BuddyKey.random();
    const chat = await tenant.buddyChat.create({ data: { kind: "GROUP" } });
    await tenant.buddyChat.update({ where: { id: chat.id }, data: { wrappedKey: crypto.sealChatKey(chatKey, { orgId: ORG, chatId: chat.id }, workspace) } });
    const id = randomUUID();
    const place = { orgId: ORG, chatId: chat.id, item: crypto.buddyMessageItem(1, id), field: "body" };
    await tenant.buddyMessage.create({ data: { chatId: chat.id, seq: 1, id, clientId: randomUUID(), senderId: who.ana, bodyEnc: new Uint8Array(crypto.sealBuddyText("Lunch at noon?", place, chatKey)) } });

    // A server with another v1 key stops before it writes.
    await expect(run(() => rekeyWorkspaceKeys(ORG, { apply: true }, other))).rejects.toMatchObject({ code: "BUDDY_DECRYPT_FAILED" });
    expect(await run(() => rekeyWorkspaceKeys(ORG, { apply: false }, both))).toEqual({ before: { 1: 1 }, pending: 1, moved: 0, opened: 1 });
    expect(await run(() => rekeyWorkspaceKeys(ORG, { apply: true }, both))).toEqual({ before: { 1: 1 }, pending: 0, moved: 1, opened: 1 });
    expect(await run(() => rekeyWorkspaceKeys(ORG, { apply: false }, both))).toEqual({ before: { 2: 1 }, pending: 0, moved: 0, opened: 1 });

    const reopened = await run(() => getWorkspaceKey(ORG, two));
    const stored = await tenant.buddyChat.findUniqueOrThrow({ where: { id: chat.id }, select: { wrappedKey: true } });
    const message = await tenant.buddyMessage.findUniqueOrThrow({ where: { chatId_seq: { chatId: chat.id, seq: 1 } }, select: { bodyEnc: true } });
    expect(Buffer.from(message.bodyEnc!).toString("latin1")).not.toContain("Lunch");
    expect(crypto.openBuddyText(message.bodyEnc!, place, crypto.openChatKey(stored.wrappedKey!, { orgId: ORG, chatId: chat.id }, reopened))).toBe("Lunch at noon?");
    await expect(run(() => getWorkspaceKey(ORG, one))).rejects.toMatchObject({ code: "BUDDY_KEY_VERSION_UNKNOWN" });
  });
});

describe("what the tables keep", () => {
  const chatWithMessage = async () => {
    const { id: chatId } = await tenant.buddyChat.create({ data: { kind: "GROUP" } });
    const clientId = randomUUID();
    await tenant.buddyMessage.create({ data: { chatId, seq: 1, id: randomUUID(), clientId, senderId: who.ana } });
    return { chatId, clientId };
  };
  it("a message sent twice by the same device is stored once", async () => {
    const { chatId, clientId } = await chatWithMessage();
    await expect(tenant.buddyMessage.create({ data: { chatId, seq: 2, id: randomUUID(), clientId, senderId: who.ana } })).rejects.toMatchObject({ code: "P2002" });
  });
  it("two emoji that the usual collation counts as equal are two reactions", async () => {
    const { chatId } = await chatWithMessage();
    for (const emoji of ["🍣", "🍺", "👍", "👍🏽"]) await tenant.buddyReaction.create({ data: { chatId, seq: 1, userId: who.ana, emoji } });
    expect(await tenant.buddyReaction.count({ where: { chatId } })).toBe(4);
    await tenant.buddyMessage.deleteMany({ where: { chatId } });
    expect(await tenant.buddyReaction.count({ where: { chatId } })).toBe(0);
  });
  it("two people have one direct chat, and a chat with messages can't be deleted by accident", async () => {
    await tenant.buddyChat.create({ data: { kind: "DIRECT", directKey: "a:b" } });
    await expect(tenant.buddyChat.create({ data: { kind: "DIRECT", directKey: "a:b" } })).rejects.toMatchObject({ code: "P2002" });
    const { chatId } = await chatWithMessage();
    await expect(tenant.buddyChat.delete({ where: { id: chatId } })).rejects.toMatchObject({ code: "P2003" });
  });
  it("the search table holds a full block of 1,024 messages in one row, and finds them", async () => {
    const key = crypto.BuddyKey.random();
    const code = new Uint8Array(crypto.buddySearchCode(key, "invoice"));
    const positions = Buffer.concat(Array.from({ length: 1024 }, (_, i) => crypto.buddySearchPosition(1024 + i).position));
    await tenant.buddySearchWord.create({ data: { chatId: 1, code, block: 1, positions: new Uint8Array(positions) } });
    const row = await tenant.buddySearchWord.findUniqueOrThrow({ where: { chatId_code_block: { chatId: 1, code: new Uint8Array(crypto.buddySearchCode(key, "invoice")), block: 1 } } });
    const seqs = crypto.buddySearchSeqs(row.block, row.positions);
    expect([seqs.length, seqs[0], seqs.at(-1)]).toEqual([1024, 2047, 1024]);

    // The same batch once more: there is room to append it, nothing is cut off, and the merge makes it a full block again.
    const where = { chatId_code_block: { chatId: 1, code, block: 1 } };
    await tenant.$executeRaw`UPDATE \`BuddySearchWord\` SET positions = CONCAT(positions, ${new Uint8Array(positions)}) WHERE chatId = 1 AND block = 1`;
    const twice = (await tenant.buddySearchWord.findUniqueOrThrow({ where })).positions;
    expect(twice).toHaveLength(4096);
    expect(crypto.buddySearchSeqs(1, twice)).toEqual(seqs);
    await tenant.buddySearchWord.update({ where, data: { positions: new Uint8Array(crypto.mergeBuddySearchPositions(twice, positions)) } });
    expect((await tenant.buddySearchWord.findUniqueOrThrow({ where })).positions).toHaveLength(2048);
  });
  it("old blocks are found by an index of their own", async () => {
    const plan = await tenant.$queryRaw<{ Key_name: string; Column_name: string }[]>`SHOW INDEX FROM \`BuddySearchWord\` WHERE Key_name = 'BuddySearchWord_chatId_block_idx'`;
    expect(plan.map((row) => row.Column_name)).toEqual(["chatId", "block"]);
  });
});
