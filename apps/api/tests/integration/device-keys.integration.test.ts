/**
 * Signing in with fingerprint or face, over the real routes and the real tables: adding a phone, signing in with it, and everything that ends it. The phone is a P-256 key of node:crypto,
 * and signs what the app will sign.
 */
import { createSign, generateKeyPairSync, randomUUID } from "node:crypto";
import cookieParser from "cookie-parser";
import express from "express";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { DEVICE_KEY_CODES as CODES, DEVICE_KEY_LIMITS, deviceKeyMessage, type DeviceKeyPurpose } from "@timesheet/shared";

const hooks = vi.hoisted(() => {
  Object.assign(process.env, { SMTP_HOST: "mail.invalid", SMTP_USER: "", SMTP_PASS: "", ROOT_DOMAIN: "" });
  return { mails: [] as { to: string; html: string }[], compared: undefined as undefined | (() => Promise<unknown>) };
});
const transport = vi.hoisted(() => () => ({ verify: async () => true, close: () => undefined, sendMail: async (m: { to: unknown; html?: unknown }) => (hooks.mails.push({ to: String(m.to), html: String(m.html) }), { messageId: "fake", response: "250 fake" }) }));
vi.mock("nodemailer", () => ({ default: { createTransport: transport }, createTransport: transport }));
vi.mock("../../src/utils/security.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../src/utils/security.js")>();
  return {
    ...real,
    verifyPassword: async (...args: Parameters<typeof real.verifyPassword>) => {
      const right = await real.verifyPassword(...args);
      const work = hooks.compared;
      hooks.compared = undefined;
      await work?.();
      return right;
    }
  };
});

import { controlPrisma } from "../../src/config/control-prisma.js";
import { tenantContext } from "../../src/config/tenant-context.js";
import { authRouter } from "../../src/controllers/auth.controller.js";
import { deviceKeysRouter } from "../../src/controllers/device-keys.controller.js";
import { userRouter } from "../../src/controllers/user.controller.js";
import { errorHandler } from "../../src/middleware/error.js";
import { __resetLoginLockoutsForTests } from "../../src/services/auth.service.js";
import { assertByPassword } from "../../src/services/buddy/investigations/people.js";
import { deviceKeysForExport } from "../../src/services/device-keys/subject-record.js";
import { updateMaintenanceSettings } from "../../src/services/maintenance.service.js";
import { forgetMfaPolicy } from "../../src/services/mfa.service.js";
import { endRestoredDeviceKeys } from "../../src/services/platform-backup.service.js";
import { issueResetToken } from "../../src/services/reset-token.service.js";
import { hashPassword } from "../../src/utils/security.js";
import { totpCodeForStep, totpStepAt } from "../../src/utils/totp.js";
import { appClient, closeWorld, ids, inOrg, openWorld, ORG, tenant, type Who } from "../helpers/buddy-world.js";

/** `<slug>.localhost` leads to that workspace. */
const HOME = `https://${ORG}.localhost:5174`;
const ELSEWHERE = "99999999-9999-4999-8999-999999999999";
/** Where the request arrives: the workspace, or another one on the same server. */
let workspace = ORG;
const app = express();
app.use(express.json());
app.use(cookieParser());
app.use(async (_req, _res, next) => tenantContext.run({ orgId: workspace, orgSlug: workspace, client: await appClient() }, next));
app.use("/api/auth", authRouter);
app.use("/api/auth", deviceKeysRouter);
app.use("/api/users", userRouter);
app.use(errorHandler);

const OWN = "Their very own password 1!";
const NEXT = "Another one of their own 1!";
type Method = "get" | "post" | "put" | "patch" | "delete";
const call = (token: string | null, method: Method, path: string, body: object = {}, origin: string | null = HOME) => {
  const r = request(app)[method](`/api${path}`);
  if (token) r.set({ Authorization: `Bearer ${token}` });
  if (origin) r.set({ Origin: origin });
  return r.send(body);
};
type Answer = { status: number; body: any };
const ok = async (p: PromiseLike<Answer>) => {
  const { status, body } = await p;
  if (status >= 300) throw new Error(`${status} ${JSON.stringify(body)}`);
  return body;
};
const said = async (p: PromiseLike<Answer>) => {
  const { status, body } = await p;
  return [status, body.code];
};
const mail = {} as Record<Who, string>;
const signIn = async (who: Who, password = OWN): Promise<string> => (await ok(call(null, "post", "/auth/login", { email: mail[who], password }))).accessToken;

interface Question {
  keyId: string;
  workspaceId: string;
  challenge: string;
}
class Phone {
  private readonly pair = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  keyId = "";
  readonly publicKey = this.pair.publicKey.export({ format: "der", type: "spki" }).toString("base64");
  /** `origin`: the address the app has opened. */
  sign(purpose: DeviceKeyPurpose, { keyId, workspaceId, challenge }: Question, origin = HOME): string {
    return createSign("sha256").update(deviceKeyMessage({ purpose, origin, workspaceId, keyId, challenge }), "utf8").sign(this.pair.privateKey).toString("base64");
  }
  answer(question: Question, over: object = {}) {
    return { keyId: question.keyId, challenge: question.challenge, publicKey: this.publicKey, signature: this.sign("add", question), kind: "APP_ANDROID", name: "Pixel 8", ...over };
  }
}
const askToAdd = (token: string, given: object = { password: OWN }) => call(token, "post", "/auth/device-keys/options", given);
async function added(token: string, given: object = { password: OWN }): Promise<Phone> {
  const phone = new Phone();
  const { id } = await ok(call(token, "post", "/auth/device-keys", phone.answer(await ok(askToAdd(token, given)))));
  phone.keyId = id;
  return phone;
}
const question = async (phone: Phone): Promise<Question> => ok(call(null, "post", "/auth/login/device-key/options", { keyId: phone.keyId }));
const answered = (phone: Phone, q: Question, over: object = {}, origin = HOME) => call(null, "post", "/auth/login/device-key", { keyId: q.keyId, challenge: q.challenge, signature: phone.sign("sign-in", q), ...over }, origin);
const enter = async (phone: Phone, over: object = {}) => answered(phone, await question(phone), over);
const REFUSED = [401, CODES.REFUSED];
const rowsOf = (action: string) => tenant.auditLog.findMany({ where: { action }, orderBy: { createdAt: "asc" } });
const lastReason = async () => ((await rowsOf("auth.login_failed")).at(-1)?.metadata as { reason?: string } | undefined)?.reason;
const only = (data: { requireSsoOnly?: boolean; passwordLoginEnabled?: boolean; requireMfa?: boolean }) => controlPrisma.orgAuthMethod.upsert({ where: { organizationId: ORG }, create: { organizationId: ORG, ...data }, update: data });
const key = (phone: Phone) => tenant.deviceKey.findUnique({ where: { id: phone.keyId } });
const secondStep = async (token: string) => {
  const { secret } = await ok(call(token, "post", "/auth/mfa/setup"));
  const { recoveryCodes } = await ok(call(token, "post", "/auth/mfa/confirm", { code: totpCodeForStep(secret, totpStepAt() - 1) }));
  return { secret: secret as string, codes: recoveryCodes as string[] };
};

beforeAll(async () => {
  await openWorld();
}, 120_000);
beforeEach(async () => {
  workspace = ORG;
  hooks.mails = [];
  hooks.compared = undefined;
  __resetLoginLockoutsForTests();
  for (const table of ["session", "deviceKey", "deviceKeyChallenge", "deviceKeySettings", "auditLog", "passwordResetToken"] as const) await (tenant[table] as unknown as { deleteMany: (a: object) => Promise<unknown> }).deleteMany({});
  await controlPrisma.orgAuthMethod.deleteMany({ where: { organizationId: ORG } });
  forgetMfaPolicy(ORG);
  const passwordHash = await hashPassword(OWN);
  for (const who of ["ana", "ben", "sup"] as const) {
    const { email } = await tenant.user.update({
      where: { id: ids[who] },
      data: { passwordHash, mustChangePassword: false, mfaEnabled: false, mfaSecret: null, mfaPendingSecret: null, mfaLastStep: null, status: "ACTIVE", deletedAt: null },
      select: { email: true }
    });
    mail[who] = email;
  }
});
afterAll(async () => {
  await controlPrisma.orgAuthMethod.deleteMany({ where: { organizationId: ORG } });
  await tenant.deviceKey.deleteMany({});
  await closeWorld();
}, 60_000);

describe("adding a phone", () => {
  it("makes a key that signs in, is on the list, in the audit log and in a mail", async () => {
    const token = await signIn("ana");
    expect(await ok(call(token, "get", "/auth/device-keys"))).toEqual({ keys: [], most: 5, cantAdd: null, needsCode: false });
    const phone = await added(token);
    const { status, body, headers } = await enter(phone);
    expect(status).toBe(200);
    expect(body.user).toMatchObject({ id: ids.ana, mustChangePassword: false, passwordChangeRequired: false, mfaSetupRequired: false });
    expect(String(headers["set-cookie"])).toContain("HttpOnly");
    expect((await ok(call(body.accessToken, "get", "/auth/me"))).id).toBe(ids.ana);
    expect(await tenant.session.findFirst({ where: { authMethod: "DEVICE_KEY" } })).toMatchObject({ userId: ids.ana, rememberMe: null });
    const { keys } = await ok(call(token, "get", "/auth/device-keys"));
    expect(keys).toEqual([{ id: phone.keyId, kind: "APP_ANDROID", name: "Pixel 8", addedAt: expect.any(String), lastUsedAt: expect.any(String), works: true }]);
    expect(await rowsOf("auth.device_key_added")).toHaveLength(1);
    expect((await rowsOf("auth.login_succeeded")).at(-1)!.metadata).toMatchObject({ method: "DEVICE_KEY", keyId: phone.keyId });
    // Never the key or a signature.
    expect(JSON.stringify(await tenant.auditLog.findMany({}))).not.toContain(phone.publicKey.slice(0, 40));
    await vi.waitFor(() => expect(hooks.mails).toEqual([{ to: mail.ana, html: expect.stringContaining("Pixel 8") }]));
  });
  it("asks for the password first, and wrong ones lock like those of the sign-in page", async () => {
    const token = await signIn("ana");
    expect(await said(call(token, "post", "/auth/device-keys/options", {}))).toEqual([422, undefined]);
    for (let i = 0; i < 5; i += 1) expect(await said(askToAdd(token, { password: "Not the password 1!" }))).toEqual([422, CODES.PASSWORD_WRONG]);
    expect((await askToAdd(token)).status).toBe(429);
    expect((await call(null, "post", "/auth/login", { email: mail.ana, password: OWN })).status).toBe(429);
    expect(await tenant.deviceKeyChallenge.count()).toBe(0);
    expect(await rowsOf("auth.login_failed")).toHaveLength(5);
  });
  it("needs a signature by that key over that question, and the question works once", async () => {
    const token = await signIn("ana");
    const add = (phone: Phone, q: Question, over: object = {}, origin = HOME, by = token) => call(by, "post", "/auth/device-keys", phone.answer(q, over), origin);
    const [phone, other] = [new Phone(), new Phone()];
    let q: Question = await ok(askToAdd(token));
    expect(await said(add(phone, q, { signature: other.sign("add", q) }))).toEqual([422, CODES.SIGNATURE_WRONG]);
    // Used up by the wrong one.
    expect(await said(add(phone, q))).toEqual([409, CODES.EXPIRED]);
    q = await ok(askToAdd(token));
    expect(await said(add(phone, q, { signature: phone.sign("sign-in", q) }))).toEqual([422, CODES.SIGNATURE_WRONG]);
    q = await ok(askToAdd(token));
    expect(await said(add(phone, q, { publicKey: generateKeyPairSync("ec", { namedCurve: "secp384r1" }).publicKey.export({ format: "der", type: "spki" }).toString("base64") }))).toEqual([422, CODES.KEY_INVALID]);
    // Another person's session can't use it, nor another one of the same person.
    q = await ok(askToAdd(token));
    expect(await said(add(phone, q, {}, HOME, await signIn("ben")))).toEqual([409, CODES.EXPIRED]);
    q = await ok(askToAdd(token));
    expect(await said(add(phone, q, {}, HOME, await signIn("ana")))).toEqual([409, CODES.EXPIRED]);
    q = await ok(askToAdd(token));
    await ok(add(phone, q));
    expect(await said(add(phone, q))).toEqual([409, CODES.EXPIRED]);
    expect(await said(add(phone, await ok(askToAdd(token))))).toEqual([409, CODES.KNOWN]);
    expect(await tenant.deviceKey.count()).toBe(1);
  });
  it("is refused to somebody who came in through single sign-on or the directory, and without a session that says how", async () => {
    const token = await signIn("ana");
    for (const [authMethod, code] of [["SSO_GOOGLE", CODES.NOT_PASSWORD], ["SSO_LDAP", CODES.NOT_PASSWORD], [null, CODES.SIGN_IN_AGAIN]] as const) {
      await tenant.session.updateMany({ data: { authMethod } });
      expect(await said(askToAdd(token))).toEqual([403, code]);
      expect((await ok(call(token, "get", "/auth/device-keys"))).cantAdd.code).toBe(code);
    }
  });
  it("stops at five for each person", async () => {
    const token = await signIn("ana");
    for (let i = 0; i < DEVICE_KEY_LIMITS.most - 1; i += 1) await added(token);
    // Two at once for the last place.
    const [a, b]: Question[] = [await ok(askToAdd(token)), await ok(askToAdd(token))];
    const both = await Promise.all([a, b].map((q) => said(call(token, "post", "/auth/device-keys", new Phone().answer(q)))));
    expect(both.map(([status]) => status).sort()).toEqual([201, 409]);
    expect(await said(askToAdd(token))).toEqual([409, CODES.FULL]);
    expect(await tenant.deviceKey.count({ where: { removedAt: null } })).toBe(5);
  });
  it("makes no key when the password is another one by then", async () => {
    const token = await signIn("ana");
    const newPassword = async () => tenant.user.update({ where: { id: ids.ana }, data: { passwordHash: await hashPassword(NEXT) } });
    // While the old one is compared, and after the question was given out.
    hooks.compared = newPassword;
    const early: Question = await ok(askToAdd(token));
    expect(await said(call(token, "post", "/auth/device-keys", new Phone().answer(early)))).toEqual([409, CODES.EXPIRED]);
    const late: Question = await ok(askToAdd(token, { password: NEXT }));
    await newPassword();
    expect(await said(call(token, "post", "/auth/device-keys", new Phone().answer(late)))).toEqual([409, CODES.EXPIRED]);
    expect(await tenant.deviceKey.count()).toBe(0);
  });
});

describe("signing in with it", () => {
  it("takes an answer once, also when two come at the same moment", async () => {
    const phone = await added(await signIn("ana"));
    const q = await question(phone);
    const both = await Promise.all([said(answered(phone, q)), said(answered(phone, q))]);
    expect(both.sort((a, b) => a[0] - b[0])).toEqual([[200, undefined], [401, CODES.EXPIRED]]);
    expect(await said(answered(phone, q))).toEqual([401, CODES.EXPIRED]);
  });
  it("takes none after two minutes, none of an older question and none made for adding", async () => {
    const phone = await added(await signIn("ana"));
    const q = await question(phone);
    await tenant.deviceKeyChallenge.updateMany({ data: { expiresAt: new Date(Date.now() - 1) } });
    expect(await said(answered(phone, q))).toEqual([401, CODES.EXPIRED]);
    const [first, second] = [await question(phone), await question(phone)];
    expect(await said(answered(phone, second, { signature: phone.sign("sign-in", first) }))).toEqual(REFUSED);
    expect(await said(answered(phone, first, { signature: phone.sign("add", first) }))).toEqual(REFUSED);
  });
  it("takes no signature for another address, and no request from one", async () => {
    const phone = await added(await signIn("ana"));
    const q = await question(phone);
    // The page showed itself at another address, and passed the question on. The app signs the address it has opened.
    expect(await said(answered(phone, q, { signature: phone.sign("sign-in", q, "https://evil.example.com") }))).toEqual(REFUSED);
    for (const origin of ["https://evil.example.com", `https://${ELSEWHERE}.localhost:5174`, "null"]) expect(await said(answered(phone, await question(phone), {}, origin)), origin).toEqual([403, CODES.ORIGIN]);
    expect(await said(call(null, "post", "/auth/login/device-key", { keyId: phone.keyId, challenge: q.challenge, signature: "AAAA" }, null))).toEqual([403, CODES.ORIGIN]);
    // The same workspace at another port: trusted, but not where this phone was added.
    const port = `https://${ORG}.localhost:5175`;
    const next = await question(phone);
    expect(await said(answered(phone, next, { signature: phone.sign("sign-in", next, port) }, port))).toEqual(REFUSED);
  });
  it("takes no signature made for another workspace", async () => {
    const phone = await added(await signIn("ana"));
    const q = await question(phone);
    expect(await said(answered(phone, q, { signature: phone.sign("sign-in", { ...q, workspaceId: ELSEWHERE }) }))).toEqual(REFUSED);
    // A signature for here, sent to the other one, whose table happens to hold the same rows.
    workspace = ELSEWHERE;
    const there = `https://${ELSEWHERE}.localhost:5174`;
    const other: Question = await ok(call(null, "post", "/auth/login/device-key/options", { keyId: phone.keyId }, there));
    expect(other.workspaceId).toBe(ELSEWHERE);
    expect(await said(answered(phone, other, { signature: phone.sign("sign-in", { ...other, workspaceId: ORG }, there) }, there))).toEqual(REFUSED);
  });
  it("says the same of a key it doesn't know, a removed one and another person's", async () => {
    const [phone, bens] = [await added(await signIn("ana")), await added(await signIn("ben"))];
    const stranger = new Phone();
    stranger.keyId = randomUUID();
    const answers = [await enter(stranger)];
    expect(await lastReason()).toBe("unknown_key");
    const q = await question(bens);
    answers.push(await answered(phone, q));
    expect(await lastReason()).toBe("wrong_signature");
    await tenant.deviceKey.updateMany({ where: { id: phone.keyId }, data: { removedAt: new Date() } });
    answers.push(await enter(phone));
    expect(await lastReason()).toBe("removed_key");
    for (const { status, body } of answers) expect([status, body]).toEqual([401, answers[0].body]);
    expect(answers[0].body.code).toBe(CODES.REFUSED);
  });
  it("locks an id after five wrong answers, known or not, and nobody's password", async () => {
    const phone = await added(await signIn("ana"));
    const stranger = new Phone();
    stranger.keyId = randomUUID();
    for (const one of [phone, stranger]) {
      for (let i = 0; i < 5; i += 1) expect(await said(enter(one, { signature: "AAAA" }))).toEqual(REFUSED);
      expect((await enter(one)).status).toBe(429);
    }
    await signIn("ana");
  });
  it("works while strangers have locked the password", async () => {
    const phone = await added(await signIn("ana"));
    for (let i = 0; i < 5; i += 1) await call(null, "post", "/auth/login", { email: mail.ana, password: "Not the password 1!" });
    expect((await call(null, "post", "/auth/login", { email: mail.ana, password: OWN })).status).toBe(429);
    expect((await enter(phone)).status).toBe(200);
  });
});

describe("what ends it", () => {
  it("a new password of their own, one by an emailed link, and one an administrator sets", async () => {
    const sup = await signIn("sup");
    const ways: (() => Promise<unknown>)[] = [
      async () => ok(call(await signIn("ana"), "post", "/auth/change-password", { currentPassword: OWN, nextPassword: NEXT })),
      async () => ok(call(null, "post", "/auth/reset-password", { token: await inOrg(() => issueResetToken(ids.ana, 60_000)), password: `${NEXT}2` })),
      async () => ok(call(sup, "post", `/users/${ids.ana}/reset-password`, { password: `${NEXT}3` })),
      async () => ok(call(sup, "post", "/users/bulk-action", { action: "RESET_PASSWORD", userIds: [ids.ana], password: `${NEXT}4` }))
    ];
    for (const [i, change] of ways.entries()) {
      await tenant.user.update({ where: { id: ids.ana }, data: { passwordHash: await hashPassword(OWN), mustChangePassword: false } });
      const phone = await added(await signIn("ana"));
      await change();
      expect(await key(phone), String(i)).toMatchObject({ removedAt: expect.any(Date), removedWhy: "SIGN_IN" });
      expect(await said(enter(phone)), String(i)).toEqual(REFUSED);
    }
  });
  it("a new password that nobody told it about", async () => {
    const token = await signIn("ana");
    const phone = await added(token);
    await tenant.user.update({ where: { id: ids.ana }, data: { passwordHash: await hashPassword(NEXT) } });
    expect(await said(enter(phone))).toEqual(REFUSED);
    expect(await lastReason()).toBe("sign_in_changed");
    expect((await ok(call(token, "get", "/auth/device-keys"))).keys).toMatchObject([{ works: false }]);
    // And it takes no place from a new one.
    await added(token, { password: NEXT });
    expect(await key(phone)).toMatchObject({ removedWhy: "STALE" });
  });
  it("an account that is made inactive or deleted, also after it is active again", async () => {
    const sup = await signIn("sup");
    let phone = await added(await signIn("ana"));
    // Only the status: the account's own state decides, whoever wrote it.
    await tenant.user.update({ where: { id: ids.ana }, data: { status: "INACTIVE" } });
    expect(await said(enter(phone))).toEqual(REFUSED);
    expect(await lastReason()).toBe("inactive");
    await tenant.user.update({ where: { id: ids.ana }, data: { status: "ACTIVE" } });
    await ok(call(sup, "patch", `/users/${ids.ana}`, { status: "INACTIVE" }));
    expect(await key(phone)).toBeNull();
    await ok(call(sup, "patch", `/users/${ids.ana}`, { status: "ACTIVE" }));
    expect(await said(enter(phone))).toEqual(REFUSED);
    phone = await added(await signIn("ana"));
    await tenant.user.update({ where: { id: ids.ana }, data: { deletedAt: new Date() } });
    expect(await said(enter(phone))).toEqual(REFUSED);
  });
  it("two-factor that is switched on later, until it is added again with a code; and switched off again", async () => {
    const token = await signIn("ana");
    const before = await added(token);
    const { codes } = await secondStep(token);
    expect(await key(before)).toMatchObject({ removedWhy: "SIGN_IN" });
    // Also when the row still stood there.
    await tenant.deviceKey.updateMany({ data: { removedAt: null } });
    expect(await said(enter(before))).toEqual(REFUSED);
    expect(await lastReason()).toBe("added_without_second_step");

    expect(await said(askToAdd(token))).toEqual([422, CODES.CODE_NEEDED]);
    expect(await said(askToAdd(token, { password: OWN, code: "000000" }))).toEqual([422, CODES.CODE_WRONG]);
    const after = await added(token, { password: OWN, code: codes[0] });
    expect(await key(after)).toMatchObject({ withCode: true });
    // Both steps in one: no code is asked for.
    expect((await enter(after)).body).toMatchObject({ accessToken: expect.any(String) });
    await ok(call(token, "post", "/auth/mfa/disable", { code: codes[1] }));
    expect(await said(enter(after))).toEqual(REFUSED);
  });
  it("wrong codes lock although the password beside them is right", async () => {
    const token = await signIn("ana");
    await secondStep(token);
    for (let i = 0; i < 5; i += 1) expect(await said(askToAdd(token, { password: OWN, code: "wrong-code" }))).toEqual([422, CODES.CODE_WRONG]);
    expect((await askToAdd(token, { password: OWN, code: "wrong-code" })).status).toBe(429);
  });
  it("whoever removes it: the person, or an administrator who may act on them", async () => {
    const [ana, ben, sup] = [await signIn("ana"), await signIn("ben"), await signIn("sup")];
    const [first, second] = [await added(ana), await added(ana)];
    expect(await said(call(ben, "delete", `/auth/device-keys/${first.keyId}`))).toEqual([404, CODES.NOT_FOUND]);
    expect((await call(ben, "delete", `/users/${ids.ana}/device-keys/${first.keyId}`)).status).toBe(403);
    expect((await call(ben, "get", `/users/${ids.ana}/device-keys`)).status).toBe(403);
    expect((await enter(first)).status).toBe(200);
    await ok(call(ana, "delete", `/auth/device-keys/${first.keyId}`));
    expect(await said(call(ana, "delete", `/auth/device-keys/${first.keyId}`))).toEqual([404, CODES.NOT_FOUND]);
    expect((await ok(call(sup, "get", `/users/${ids.ana}/device-keys`))).keys).toMatchObject([{ id: second.keyId }]);
    // One session came in with the phone that ana removed, and goes on; an administrator's removal ends it, and leaves the one with the password.
    const live = () => tenant.session.findMany({ where: { userId: ids.ana, revokedAt: null }, select: { authMethod: true } });
    expect((await live()).map((s) => s.authMethod).sort()).toEqual(["DEVICE_KEY", "PASSWORD"]);
    await ok(call(sup, "delete", `/users/${ids.ana}/device-keys/${second.keyId}`));
    expect((await live()).map((s) => s.authMethod)).toEqual(["PASSWORD"]);
    expect([(await key(first))!.removedWhy, (await key(second))!.removedWhy]).toEqual(["PERSON", "ADMIN"]);
    for (const phone of [first, second]) expect(await said(enter(phone))).toEqual(REFUSED);
    expect((await rowsOf("auth.device_key_removed")).map((r) => r.actorId)).toEqual([ids.ana, ids.sup]);
    await vi.waitFor(() => expect(hooks.mails.filter((m) => m.to === mail.ana)).toHaveLength(4));
  });
  it("a restored snapshot", async () => {
    const phone = await added(await signIn("ana"));
    await endRestoredDeviceKeys(process.env.DATABASE_URL!);
    expect(await said(enter(phone))).toEqual(REFUSED);
    // One from before this table: the control database has none either.
    await endRestoredDeviceKeys(process.env.CONTROL_DATABASE_URL!);
  });
});

describe("the workspace", () => {
  it("that takes single sign-on only, or no passwords, takes no such key", async () => {
    const token = await signIn("ana");
    const phone = await added(token);
    const q = await question(phone);
    for (const closed of [{ requireSsoOnly: true, passwordLoginEnabled: true }, { requireSsoOnly: false, passwordLoginEnabled: false }]) {
      await only(closed);
      expect(await said(answered(phone, q))).toEqual([403, CODES.SSO_ONLY]);
      expect(await said(call(null, "post", "/auth/login/device-key/options", { keyId: phone.keyId }))).toEqual([403, CODES.SSO_ONLY]);
      expect(await said(askToAdd(token))).toEqual([403, CODES.SSO_ONLY]);
    }
    await only({ requireSsoOnly: false, passwordLoginEnabled: true });
    expect((await answered(phone, q)).status).toBe(200);
  });
  it("can switch it off, by a super admin only, and on again with the keys as they were", async () => {
    const [ana, sup] = [await signIn("ana"), await signIn("sup")];
    const phone = await added(ana);
    expect((await call(ana, "put", "/auth/device-keys/settings", { enabled: false })).status).toBe(403);
    expect((await call(ana, "get", "/auth/device-keys/settings")).status).toBe(403);
    expect(await ok(call(sup, "get", "/auth/device-keys/settings"))).toEqual({ enabled: true });
    const q = await question(phone);
    await ok(call(sup, "put", "/auth/device-keys/settings", { enabled: false }));
    expect(await said(answered(phone, q))).toEqual([403, CODES.OFF]);
    expect(await said(askToAdd(ana))).toEqual([403, CODES.OFF]);
    // Removing works also then.
    expect((await ok(call(ana, "get", "/auth/device-keys"))).cantAdd.code).toBe(CODES.OFF);
    await ok(call(sup, "put", "/auth/device-keys/settings", { enabled: true }));
    expect((await enter(phone)).status).toBe(200);
    expect(await rowsOf("workspace.device_keys_updated")).toHaveLength(2);
  });
  it("in maintenance lets nobody in but super admins", async () => {
    const phones = [await added(await signIn("ana")), await added(await signIn("sup"))];
    const now = { userId: ids.sup, message: null, enabled: true, scheduledStartAt: new Date(Date.now() - 60_000), scheduledEndAt: new Date(Date.now() + 60_000) };
    await inOrg(() => updateMaintenanceSettings(now));
    try {
      expect([await said(enter(phones[0])), (await enter(phones[1])).status]).toEqual([[503, "MAINTENANCE"], 200]);
    } finally {
      await inOrg(() => updateMaintenanceSettings({ ...now, enabled: false }));
    }
  });
});

describe("a session made with it", () => {
  it("is held where one with the password is held: a password somebody else set, and two-factor that is required", async () => {
    const phone = await added(await signIn("ana"));
    await tenant.user.update({ where: { id: ids.ana }, data: { mustChangePassword: true } });
    let { body } = await enter(phone);
    expect(body.user.passwordChangeRequired).toBe(true);
    expect(await said(call(body.accessToken, "get", "/auth/device-keys"))).toEqual([403, "PASSWORD_CHANGE_REQUIRED"]);
    await tenant.user.update({ where: { id: ids.ana }, data: { mustChangePassword: false } });
    await only({ requireMfa: true });
    forgetMfaPolicy(ORG);
    ({ body } = await enter(phone));
    expect(body.user.mfaSetupRequired).toBe(true);
    expect(await said(call(body.accessToken, "get", "/auth/device-keys"))).toEqual([403, "MFA_SETUP_REQUIRED"]);
  });
  it("can add another phone with the password, but is not enough for an investigation", async () => {
    const { accessToken } = (await enter(await added(await signIn("ana")))).body;
    await added(accessToken);
    const sessionOf = async (authMethod: string) => (await tenant.session.findFirstOrThrow({ where: { userId: ids.ana, authMethod } })).id;
    await expect(assertByPassword(tenant as never, ids.ana, await sessionOf("DEVICE_KEY"))).rejects.toMatchObject({ code: "BUDDY_INVESTIGATION_SIGN_IN", message: expect.stringContaining("fingerprint") });
    await expect(assertByPassword(tenant as never, ids.ana, await sessionOf("PASSWORD"))).resolves.toBeUndefined();
  });
  it("keeps the choice of Remember me", async () => {
    const phone = await added(await signIn("ana"));
    const { headers } = await enter(phone, { rememberMe: false });
    const cookie = (headers["set-cookie"] as unknown as string[]).find((c) => c.includes("refresh"))!;
    expect(cookie).not.toContain("Expires");
  });
});

it("a person's own file names the phones, HR's does not", async () => {
  await added(await signIn("ana"));
  const { rows } = await inOrg(() => deviceKeysForExport("self", ids.ana));
  expect(rows).toEqual([{ device: "Pixel 8", addedAt: expect.any(String), lastUsedAt: null, removedAt: null }]);
  expect((await inOrg(() => deviceKeysForExport("hr", ids.ana))).rows).toEqual([]);
});
