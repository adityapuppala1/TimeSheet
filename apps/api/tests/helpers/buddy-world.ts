/** Buddy Chat over HTTP against the throwaway test databases: a workspace with invented people, and one short call per route. */
import { randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { BUDDY_DEFAULT_SETTINGS, BUDDY_PLAN_COLUMNS, BUDDY_PRIVATE_LIMITS, BUDDY_RULES_VERSION, PLAN_TIER_LIMITS, type BuddyChatList, type BuddyChatView, type BuddyMessagesPage, type BuddyMessageView, type BuddySettings } from "@timesheet/shared";
import express from "express";
import request from "supertest";
import { controlPrisma } from "../../src/config/control-prisma.js";
import { getTenantClient, TENANT_CLIENT_OMIT } from "../../src/config/prisma.js";
import { tenantRequestProvenanceOf } from "../../src/config/request-provenance.js";
import { tenantContext } from "../../src/config/tenant-context.js";
import { buddyRouter } from "../../src/controllers/buddy.controller.js";
import { buddyChangesLimit, buddyContentLimit, buddyLibraryLimit, buddyNoticeLimit, buddyPartLimit, buddyWriteLimit } from "../../src/controllers/buddy-chats.controller.js";
import { buddyInvestigationLimits } from "../../src/controllers/buddy-investigations.controller.js";
import { buddyLiveLimits } from "../../src/controllers/buddy-live.controller.js";
import { buddyPrivateChatsLimit } from "../../src/controllers/buddy-private-messages.controller.js";
import { buddyPrivateReportsLimit } from "../../src/controllers/buddy-private-reports.controller.js";
import { buddyPrivateLimits } from "../../src/controllers/buddy-private-devices.controller.js";
import { errorHandler } from "../../src/middleware/error.js";
import { clearModuleRulesFor } from "../../src/services/module-access.service.js";
import { setHrRateLimitCounterBackend } from "../../src/services/hr-rate-limit-counter.js";
import { ensureWorkspaceKey, forgetWorkspaceKeyCheck } from "../../src/services/buddy/workspace-key.js";
import { signFileUrlsDeep } from "../../src/utils/file-url.js";
import { encryptSecret } from "../../src/utils/encryption.js";
import { mysqlAdapter } from "../../src/utils/prisma-adapter.js";
import { signAccessToken } from "../../src/utils/security.js";
import { runInTenant } from "./tenant-context.js";

const RUN = Date.now().toString(36);
/** A UUID: stored files lie in a folder of this name, and no other name is let near a path. */
export const ORG: string = randomUUID();
const OTHER_ORG = `${ORG}-other`;
/** Changes what kind of account somebody has, as the Users screen does. */
export const setAccount = (who: Who, accountType: "EMPLOYEE" | "EXTERNAL" | "SYSTEM") => tenant.user.update({ where: { id: ids[who] }, data: { accountType }, select: { id: true } });
/** sup: a super admin who is in no chat. zed: nobody's colleague in any chat. */
const PEOPLE = { ana: "EMPLOYEE", ben: "EMPLOYEE", cara: "EMPLOYEE", dev: "MANAGER", zed: "EMPLOYEE", sup: "SUPER_ADMIN" } as const;
export type Who = keyof typeof PEOPLE;
export const ids = {} as Record<Who, string>;
export let tenant: PrismaClient;

export const app = express();
// As app.ts does it.
app.use("/api/buddy/private", express.json({ limit: BUDDY_PRIVATE_LIMITS.bodyMaxBytes }));
app.use(express.json());
/** The app's own client, with its hooks. `tenant` has none of them: what is written through it is what another server writes. */
export const appClient = () => getTenantClient(ORG, process.env.DATABASE_URL ?? "");
/** Runs something as a request or a worker of this workspace does. */
export const inOrg = async <T>(work: () => Promise<T>): Promise<T> => tenantContext.run({ orgId: ORG, orgSlug: ORG, client: await appClient() }, work);
app.use(async (req, _res, next) => tenantContext.run({ orgId: ORG, orgSlug: ORG, client: await appClient(), request: tenantRequestProvenanceOf(req) }, next));
/** `session` of callAs: they sign in anew when somebody signed them out, and choose their password. */
app.use(async (req, _res, next) => {
  const id = req.get("x-test-session");
  if (id) {
    await tenant.session.updateMany({ where: { id }, data: { revokedAt: null } });
    await tenant.user.updateMany({ where: { sessions: { some: { id } } }, data: { mustChangePassword: false } });
  }
  next();
});
// As app.ts does it: every "/uploads/..." string that passes res.json becomes a link that opens the file.
app.use("/api", (_req, res, next) => {
  const sendJson = res.json.bind(res);
  res.json = ((body?: unknown) => sendJson(signFileUrlsDeep(body, ORG))) as typeof res.json;
  next();
});
app.use("/api/buddy", buddyRouter);
app.use(errorHandler);

export type Method = "get" | "post" | "patch" | "put" | "delete";
export const callAs = (userId: string, method: Method, path: string, body?: object, org = ORG, session?: string) => {
  const call = request(app)[method](`/api/buddy${path}`).set({ Authorization: `Bearer ${signAccessToken(userId, session as string, org)}`, ...(session === undefined ? {} : { "x-test-session": session }) });
  return body === undefined ? call : call.send(body);
};
export const call = (who: Who, method: Method, path: string, body?: object) => callAs(ids[who], method, path, body);
export const anonymously = (method: Method, path: string) => request(app)[method](`/api/buddy${path}`);
export const fromOtherWorkspace = (method: Method, path: string) => callAs(ids.ana, method, path, method === "get" ? undefined : {}, OTHER_ORG);

export const text = (words: string) => ({ clientId: randomUUID(), html: `<p>${words}</p>` });
export const send = (who: Who, chatId: number, words: string, over: object = {}) => call(who, "post", `/chats/${chatId}/messages`, { ...text(words), ...over });
export const sent = async (who: Who, chatId: number, words: string, over: object = {}): Promise<BuddyMessageView> => (await send(who, chatId, words, over).expect(201)).body.message;
export const view = async (who: Who, chatId: number): Promise<BuddyChatView> => (await call(who, "get", `/chats/${chatId}`).expect(200)).body;
export const list = async (who: Who, query = ""): Promise<BuddyChatList> => (await call(who, "get", `/chats${query}`).expect(200)).body;
export const messages = async (who: Who, chatId: number, query = ""): Promise<BuddyMessagesPage> => (await call(who, "get", `/chats/${chatId}/messages${query}`).expect(200)).body;
export const group = async (who: Who, others: Who[], over: object = {}): Promise<number> => (await call(who, "post", "/groups", { name: "Lunch club", userIds: others.map((o) => ids[o]), ...over }).expect(201)).body.id;
export const direct = async (who: Who, other: Who): Promise<number> => (await call(who, "post", "/chats/direct", { userId: ids[other] }).expect(200)).body.id;
export const contact = (who: Who, other: Who, action: string, note?: string) => call(who, "post", `/contacts/${ids[other]}`, { action, ...(note === undefined ? {} : { note }) });
export const events = async (chatId: number, after = 0n) => {
  const rows = await tenant.buddyEvent.findMany({ where: { chatId, id: { gt: after } }, orderBy: { id: "asc" } });
  const names = Object.fromEntries(Object.entries(ids).map(([name, id]) => [id, name]));
  return rows.map((e) => [e.kind, ...(e.userId ? [names[e.userId]] : []), ...(e.seq === null ? [] : [e.seq])].join(" "));
};
export const lastEvent = async () => (await tenant.buddyEvent.findFirst({ orderBy: { id: "desc" } }))?.id ?? 0n;

export async function settings(over: Partial<BuddySettings> = {}) {
  const value = { ...BUDDY_DEFAULT_SETTINGS, enabled: true, messagesPerMinute: 60, reportReviewerIds: [ids.dev], ...over } as object;
  await tenant.buddyChatSettings.upsert({ where: { id: "global" }, create: { id: "global", version: 1, value }, update: { value } });
}
export async function denyRole(role: string | null) {
  await tenant.globalNotificationSettings.updateMany({ data: { roleModuleDenies: role === null ? {} : { "buddy.chat": [role] } } });
  clearModuleRulesFor(ORG);
}
export async function putInPlan(chat: boolean) {
  await controlPrisma.planTierLimit.update({ where: { tier: "TEAM" }, data: { buddyChatEnabled: chat } });
  clearModuleRulesFor(ORG);
}
export const setStatus = (who: Who, status: "ACTIVE" | "INACTIVE") => tenant.user.update({ where: { id: ids[who] }, data: { status }, select: { id: true } });

/** Everybody in these tests accepted the rules, except where a test is about that. */
export const acceptedBy = (...who: Who[]) => tenant.buddyRulesAccepted.createMany({ data: who.map((w) => ({ userId: ids[w], version: BUDDY_RULES_VERSION, acceptedAt: new Date() })), skipDuplicates: true });

async function emptyTables() {
  for (const table of ["buddyInvestigation", "buddyInvestigationApprover", "buddyInvestigationProposal", "buddyFile", "buddyReport", "buddyBlob", "buddyPendingSend", "buddyFileState", "buddyMention", "buddyPersonChoice", "buddyRulesAccepted", "buddySearchWord", "buddySaved", "buddyReaction", "buddyDraft", "buddyMessage", "buddyChatMember", "buddyChat", "buddyContact", "buddyEvent", "buddyDailyTotal", "buddyHealthMinute", "buddyDashboardState", "buddyAlert"] as const) {
    await (tenant[table] as unknown as { deleteMany: (args: object) => Promise<unknown> }).deleteMany({});
  }
  await tenant.hrRateLimitCounter.deleteMany({});
}

export async function openWorld() {
  for (const url of [process.env.DATABASE_URL, process.env.CONTROL_DATABASE_URL]) if (!new URL(url ?? "").pathname.endsWith("_test")) throw new Error("Not a test database.");
  // The real table, as in production: under the test runner the counter is in memory otherwise.
  setHrRateLimitCounterBackend("db");
  tenant = new PrismaClient({ adapter: mysqlAdapter(process.env.DATABASE_URL ?? ""), omit: TENANT_CLIENT_OMIT }) as unknown as PrismaClient;
  for (const [who, role] of Object.entries(PEOPLE)) {
    const { id: roleId } = await tenant.role.findFirstOrThrow({ where: { name: role } });
    ids[who as Who] = (await tenant.user.create({ data: { name: `${who[0].toUpperCase()}${who.slice(1)} Example`, email: `chat-${who}-${RUN}@integration.test`, passwordHash: "not-a-real-hash", status: "ACTIVE", accountType: "EMPLOYEE", roleId }, select: { id: true } })).id;
  }
  await controlPrisma.organization.create({ data: { id: ORG, name: "Buddy Chats Test", slug: ORG, status: "ACTIVE", planTier: "TEAM", database: { create: { encryptedDsn: encryptSecret(process.env.DATABASE_URL ?? ""), host: "test", databaseName: "test" } } } });
  const sold = PLAN_TIER_LIMITS.TEAM as unknown as Record<string, unknown>;
  await controlPrisma.planTierLimit.update({ where: { tier: "TEAM" }, data: Object.fromEntries(BUDDY_PLAN_COLUMNS.map((c) => [c, sold[c]])) });
}
export async function freshChats() {
  await emptyTables();
  for (const id of Object.values(ids)) {
    buddyWriteLimit.resetKey(`buddy-write:${ORG}:${id}`);
    buddyChangesLimit.resetKey(`buddy-changes:${ORG}:${id}`);
    buddyNoticeLimit.resetKey(`buddy-notice:${ORG}:${id}`);
    buddyPartLimit.resetKey(`buddy-part:${ORG}:${id}`);
    buddyContentLimit.resetKey(`buddy-content:${ORG}:${id}`);
    buddyLibraryLimit.resetKey(`buddy-library:${ORG}:${id}`);
    buddyInvestigationLimits.look.resetKey(`buddy-investigation:${ORG}:${id}`);
    buddyInvestigationLimits.open.resetKey(`buddy-investigation-open:${ORG}:${id}`);
    buddyLiveLimits.stream.resetKey(`buddy-stream:${ORG}:${id}`);
    buddyLiveLimits.catchUp.resetKey(`buddy-catch-up:${ORG}:${id}`);
    buddyLiveLimits.window.resetKey(`buddy-window:${ORG}:${id}`);
    buddyPrivateLimits.look.resetKey(`buddy-private-look:${ORG}:${id}`);
    buddyPrivateChatsLimit.resetKey(`buddy-private-chats:${ORG}:${id}`);
    buddyPrivateReportsLimit.resetKey(`buddy-private-reports:${ORG}:${id}`);
  }
  await tenant.user.updateMany({ where: { id: { in: Object.values(ids) } }, data: { status: "ACTIVE", accountType: "EMPLOYEE" } });
  await acceptedBy(...(Object.keys(ids) as Who[]));
  await settings();
  await denyRole(null);
  await putInPlan(true);
  forgetWorkspaceKeyCheck(ORG);
  await runInTenant(tenant, () => ensureWorkspaceKey(ORG), ORG, "buddy-chats");
}
export async function closeWorld() {
  await emptyTables();
  await denyRole(null);
  await tenant.buddyChatSettings.deleteMany({});
  await tenant.buddyWorkspaceKey.deleteMany({});
  await tenant.user.deleteMany({ where: { id: { in: Object.values(ids) } } });
  await controlPrisma.organization.delete({ where: { id: ORG } });
  await tenant.$disconnect();
}
