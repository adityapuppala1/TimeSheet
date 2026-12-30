/** Private chat over HTTP: the invented people of buddy-world.ts with a password, browsers of their own, and devices with made-up keys. */
import { randomBytes, randomUUID } from "node:crypto";
import { BUDDY_OLM, BUDDY_PLAN_COLUMNS, buddyLibraryUser, PLAN_TIER_LIMITS, type BuddyPrivateCopy, type BuddyPrivateEvents, type BuddyPrivateInbox, type BuddyPrivateNewDevice, type BuddyPrivateQueried, type BuddyPrivateSendInput, type BuddyPrivateSent, type BuddyPrivateState } from "@timesheet/shared";
import request from "supertest";
import { controlPrisma } from "../../src/config/control-prisma.js";
import { env } from "../../src/config/env.js";
import { __resetLoginLockoutsForTests } from "../../src/services/auth.service.js";
import { plans } from "../../src/services/buddy/gate.js";
import { clearModuleRulesFor } from "../../src/services/module-access.service.js";
import { platformDayKey, shiftDayKey } from "../../src/utils/platform-time.js";
import { hashPassword, signAccessToken } from "../../src/utils/security.js";
import { app, closeWorld, freshChats, ids, openWorld, ORG, settings, tenant, type Method, type Who } from "./buddy-world.js";
import { FakeDevice, FakeIdentity } from "./private-library.js";

export const PASSWORD = "correct horse battery";
let passwordHash = "";
export const NOTHING = { message: "There is nothing here.", code: "BUDDY_PRIVATE_NOT_FOUND" };
const DAY = 86_400_000;

/** One sign-in in one browser. */
export interface Browser {
  who: Who;
  session: string;
  browser: string;
}
export async function signIn(who: Who, over: { browser?: string; rememberMe?: boolean | null; authMethod?: string; ago?: number } = {}): Promise<Browser> {
  const { browser = randomUUID(), rememberMe = true, authMethod = "PASSWORD", ago = 0 } = over;
  const signedIn = Date.now() - ago;
  const { id } = await tenant.session.create({ data: { userId: ids[who], refreshHash: "x", createdAt: new Date(signedIn), expiresAt: new Date(signedIn + (rememberMe ? 30 : env.REFRESH_TOKEN_TTL_DAYS) * DAY), deviceId: browser, rememberMe, authMethod }, select: { id: true } });
  return { who, session: id, browser };
}
/** As the app is asked: with the token of this session, and no word about it to the test's own middleware. */
export function ask(at: Browser, method: Method, path: string, body?: object, headers: Record<string, string> = {}) {
  const call = request(app)[method](`/api/buddy/private${path}`).set({ Authorization: `Bearer ${signAccessToken(ids[at.who], at.session, ORG)}`, ...headers });
  return body === undefined ? call : call.send(body);
}
/** "200", or the status and code of a refusal. */
export async function said(call: ReturnType<typeof ask>): Promise<string> {
  const { status, body } = await call;
  return status < 400 ? String(status) : `${status} ${body.code ?? body.message}`;
}
export const state = async (at: Browser): Promise<BuddyPrivateState> => (await ask(at, "get", "/state").expect(200)).body;
export const nameOf = (who: Who) => buddyLibraryUser(ids[who], ORG);
export const queried = async (at: Browser, ...who: Who[]): Promise<BuddyPrivateQueried> => (await ask(at, "post", "/keys/query", { device_keys: Object.fromEntries(who.map((one) => [nameOf(one), []])) }).expect(200)).body;
export const claim = (at: Browser, ...devices: FakeDevice[]) => {
  const one_time_keys: Record<string, Record<string, string>> = {};
  for (const device of devices) one_time_keys[device.user] = { ...one_time_keys[device.user], [device.id]: "signed_curve25519" };
  return ask(at, "post", "/keys/claim", { one_time_keys, timeout: 10_000 });
};
export const eventsOf = async (at: Browser, who: Who = at.who): Promise<BuddyPrivateEvents> => (await ask(at, "get", `/events/${ids[who]}`).expect(200)).body;
/** Newest last. */
export const written = async (who: Who) => (await tenant.buddyPrivateEvent.findMany({ where: { userId: ids[who] }, orderBy: { id: "asc" } })).map((row) => row.what);
export const rowOf = (id: string) => tenant.buddyPrivateDevice.findUniqueOrThrow({ where: { id }, select: { state: true, main: true, shareEnc: true, deviceKeys: true, removedWhy: true, removedAt: true } });
export const personOf = (who: Who) => tenant.buddyPrivatePerson.findUnique({ where: { userId: ids[who] } });
export const identityOf = async (who: Who) => JSON.parse((await personOf(who))!.identityKeys!) as FakeIdentity["keys"];

/** A device of a browser, and the server's half it was given. */
export interface Here extends Browser {
  device: FakeDevice;
  share: string;
  joining: boolean;
}
export const madeOf = (at: Browser, { deviceId, share, joining }: BuddyPrivateNewDevice): Here => ({ ...at, device: new FakeDevice(nameOf(at.who), deviceId), share, joining });
export const newDevice = (at: Browser, path = "/devices", over: object = {}) => ask(at, "post", path, { name: "Chrome on Windows", password: PASSWORD, ...over });
/** POST /devices and the first upload. */
export async function begin(at: Browser, path = "/devices", keys = 3): Promise<Here> {
  const here = madeOf(at, (await newDevice(at, path).expect(201)).body);
  await ask(here, "post", "/keys/upload", { device_keys: here.device.keys, one_time_keys: here.device.oneTime(keys), fallback_keys: here.device.fallback() }).expect(200);
  return here;
}
export interface Person extends Here {
  identity: FakeIdentity;
}
/** Everything a person's first device does. */
export async function setUp(at: Browser, path = "/devices", keys = 3): Promise<Person> {
  const here = await begin(at, path, keys);
  const identity = new FakeIdentity(here.device.user, here.device);
  await ask(here, "post", "/keys/identity", identity.begin(here.device)).expect(200);
  return { ...here, identity };
}
export const approve = (main: Person, waiting: Here) => ask(main, "post", `/devices/${waiting.device.id}/approve`, main.identity.signDevice(waiting.device));
/** A second device, asked for and approved. */
export async function join(main: Person, at: Browser): Promise<Here> {
  const here = await begin(at);
  await approve(main, here).expect(200);
  return here;
}
/** Opened by `b`, and nobody wrote in it. */
export const chatOf = async (a: Who, b: Who) => {
  const [firstId, secondId] = [ids[a], ids[b]].sort();
  await tenant.buddyPrivateChat.create({ data: { firstId, secondId, pairKey: `${firstId}:${secondId}`, createdById: ids[b] } });
};

/* ---------- Messages ---------- */

const plain = (bytes: Buffer) => bytes.toString("base64").replace(/=+$/, "");
/** Stands in for a sealed copy: the right form and the right keys around bytes that mean nothing. */
export const copyFor = (from: FakeDevice, to: FakeDevice, bytes = 48): BuddyPrivateCopy => ({
  algorithm: BUDDY_OLM,
  sender_key: from.keys.keys[`curve25519:${from.id}`],
  ciphertext: { [to.keys.keys[`curve25519:${to.id}`]]: { type: 1, body: plain(randomBytes(bytes)) } }
});
export const message = (from: Here, to: readonly Here[], over: Partial<BuddyPrivateSendInput> = {}): BuddyPrivateSendInput => ({
  id: randomUUID(),
  commitment: plain(randomBytes(32)),
  silent: false,
  copies: to.map(({ device }) => ({ deviceId: device.id, copy: copyFor(from.device, device) })),
  ...over
});
export const post = (from: Browser, chatId: number, body: object) => ask(from, "post", `/chats/${chatId}/messages`, body);
export const openChat = async (at: Browser, other: Who): Promise<number> => (await ask(at, "post", "/chats", { userId: ids[other] }).expect(200)).body.id;
/** For both of them: until one writes, the chat is there only for whoever opened it. */
export const openBoth = async (a: Browser, b: Browser): Promise<number> => {
  await openChat(a, b.who);
  return openChat(b, a.who);
};
export const sendTo = async (from: Here, chatId: number, to: readonly Here[], over: Partial<BuddyPrivateSendInput> = {}): Promise<BuddyPrivateSent> => (await post(from, chatId, message(from, to, over)).expect(201)).body;
export const inbox = async (at: Browser, after?: string): Promise<BuddyPrivateInbox> => (await ask(at, "get", `/inbox${after === undefined ? "" : `?after=${after}`}`).expect(200)).body;
export const received = (at: Browser, itemIds: string[]) => ask(at, "post", "/inbox/received", { ids: itemIds }).expect(204);

const emptyPrivate = async () => {
  for (const table of ["buddyPrivateItem", "buddyPrivateKey", "buddyPrivateDevice", "buddyPrivatePerson", "buddyPrivateEvent", "buddyPrivateMessage", "buddyPrivateChat"] as const) await (tenant[table] as unknown as { deleteMany: (args: object) => Promise<unknown> }).deleteMany({});
};
export async function openPrivateWorld() {
  await openWorld();
  passwordHash = await hashPassword(PASSWORD);
}
export async function freshPrivate() {
  await freshChats();
  await emptyPrivate();
  __resetLoginLockoutsForTests();
  await tenant.session.deleteMany({ where: { userId: { in: Object.values(ids) } } });
  await tenant.user.updateMany({ where: { id: { in: Object.values(ids) } }, data: { passwordHash, mustChangePassword: false, mfaEnabled: false, mfaSecret: null, mfaLastStep: null, deletedAt: null } });
  await tenant.signInChange.deleteMany({ where: { ofId: { in: Object.values(ids) } } });
  await tenant.buddyContact.deleteMany({});
  await controlPrisma.orgAuthMethod.deleteMany({ where: { organizationId: ORG } });
  await controlPrisma.planTierLimit.update({ where: { tier: "TEAM" }, data: Object.fromEntries(BUDDY_PLAN_COLUMNS.map((c) => [c, (PLAN_TIER_LIMITS.TEAM as unknown as Record<string, unknown>)[c]])) });
  clearModuleRulesFor(ORG);
  plans.reset();
  env.BUDDY_PRIVATE_TRIAL = `${ORG}:${shiftDayKey(platformDayKey(new Date()), 30)}`;
  await settings({ privateChats: true });
}
export async function closePrivateWorld() {
  delete env.BUDDY_PRIVATE_TRIAL;
  await emptyPrivate();
  await controlPrisma.orgAuthMethod.deleteMany({ where: { organizationId: ORG } });
  await closeWorld();
}
