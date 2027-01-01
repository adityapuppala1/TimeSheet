/**
 * What was begun before a password was reset, or before an account or its rights were taken away, ends with it. Over the real routes, with the real password hashing, the real sign-in
 * and its second step, and with requests that overlap. The record that goes with it: buddy-investigation-review.integration; every order of steps: buddy-investigation-walk.integration.
 *
 * HOW THEY OVERLAP. Nothing here waits and hopes. `between` runs its work right after a password was compared (or hashed), before the request goes on. `whileLocked` holds the row that
 * a change has to lock, lets the request arrive there, does its work and lets go: the request then goes on after it.
 */
import cookieParser from "cookie-parser";
import express from "express";
import request from "supertest";
import type { Prisma } from "@prisma/client";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const hooks = vi.hoisted(() => {
  Object.assign(process.env, { SMTP_HOST: "mail.invalid", SMTP_USER: "", SMTP_PASS: "" });
  return { ahead: 0, mails: [] as { to: string; html: string }[], after: {} as Partial<Record<"compared" | "hashed", () => Promise<unknown>>> };
});
const transport = vi.hoisted(() => () => ({ verify: async () => true, close: () => undefined, sendMail: async (m: { to: unknown; html?: unknown }) => (hooks.mails.push({ to: String(m.to), html: String(m.html) }), { messageId: "fake", response: "250 fake" }) }));
vi.mock("nodemailer", () => ({ default: { createTransport: transport }, createTransport: transport }));
vi.mock("../../src/utils/security.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../src/utils/security.js")>();
  const then = async <T>(when: "compared" | "hashed", result: T): Promise<T> => {
    const work = hooks.after[when];
    delete hooks.after[when];
    await work?.();
    return result;
  };
  return {
    ...real,
    verifyPassword: async (...args: Parameters<typeof real.verifyPassword>) => then("compared", await real.verifyPassword(...args)),
    hashPassword: async (...args: Parameters<typeof real.hashPassword>) => then("hashed", await real.hashPassword(...args))
  };
});
vi.mock("../../src/services/buddy/investigations/log.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../src/services/buddy/investigations/log.js")>();
  return { ...real, dbNow: async (db: Parameters<typeof real.dbNow>[0]) => new Date((await real.dbNow(db)).getTime() + hooks.ahead) };
});

import { controlPrisma } from "../../src/config/control-prisma.js";
import { tenantContext } from "../../src/config/tenant-context.js";
import { authRouter } from "../../src/controllers/auth.controller.js";
import { buddyRouter } from "../../src/controllers/buddy.controller.js";
import { userRouter } from "../../src/controllers/user.controller.js";
import { errorHandler } from "../../src/middleware/error.js";
import { __resetLoginLockoutsForTests, completeSsoLogin, requestPasswordReset } from "../../src/services/auth.service.js";
import { issueResetToken, voidOutstandingResetTokens } from "../../src/services/reset-token.service.js";
import { ACTOR_TX, lockActor } from "../../src/services/sign-in-people.js";
import { hashPassword } from "../../src/utils/security.js";
import { totpCodeForStep, totpStepAt } from "../../src/utils/totp.js";
import { appClient, closeWorld, direct, freshChats, inOrg, openWorld, ORG, sent, tenant } from "../helpers/buddy-world.js";
import { closeInvestigations, freshInvestigations, idOf, inSettings, openInvestigations, row, wanted, type Anyone } from "../helpers/investigation-world.js";

const DAY = 86_400_000;
const app = express();
app.use(express.json());
app.use(cookieParser());
app.use(async (_req, _res, next) => tenantContext.run({ orgId: ORG, orgSlug: ORG, client: await appClient() }, next));
app.use("/api/auth", authRouter);
app.use("/api/buddy", buddyRouter);
app.use("/api/users", userRouter);
app.use(errorHandler);

const OWN = "Their very own password 1!";
const TYPED = "Typed by an administrator 1!";
const NEXT = "Another one of their own 1!";
const LINKED = "Chosen with the emailed link 1!";
type Method = "get" | "post" | "put" | "patch" | "delete";
const call = (token: string | null, method: Method, path: string, body: object = {}) => {
  const r = request(app)[method](`/api${path}`);
  if (token) r.set({ Authorization: `Bearer ${token}` });
  return r.send(body);
};
interface Answer {
  status: number;
  body: any;
}
/** Sent at once: supertest waits for the first `then`. */
const now = (r: PromiseLike<Answer>): Promise<Answer> => Promise.resolve(r.then(({ status, body }) => ({ status, body })));
const ok = async (p: PromiseLike<Answer>) => {
  const { status, body } = await p;
  if (status >= 300) throw new Error(`${status} ${JSON.stringify(body)}`);
  return body;
};
const mail = {} as Record<string, string>;
const login = (who: Anyone, password: string) => call(null, "post", "/auth/login", { email: mail[who], password });
const signIn = async (who: Anyone, password = OWN): Promise<string> => (await ok(login(who, password))).accessToken;
const linkFor = (who: Anyone) => inOrg(() => issueResetToken(idOf(who), DAY));
const byLink = async (who: Anyone, password = LINKED) => ok(call(null, "post", "/auth/reset-password", { token: await linkFor(who), password }));
const alive = async (token: string) => (await call(token, "get", "/auth/me")).status === 200;
/** Without the one that freshInvestigations makes for everybody. */
const live = (who: Anyone) => tenant.session.findMany({ where: { userId: idOf(who), revokedAt: null, id: { not: { startsWith: "password-" } } } });
const liveSessions = async (who: Anyone) => (await live(who)).length;
const account = (who: Anyone) => tenant.user.findUniqueOrThrow({ where: { id: idOf(who) }, omit: { passwordHash: false } });
const rowsOf = (who: Anyone, what: string) => tenant.signInChange.count({ where: { ofId: idOf(who), what } });
const between = (when: keyof typeof hooks.after, work: () => Promise<unknown>) => {
  hooks.after[when] = work;
};
/** `ended`: what somebody else commits while the request waits for the account of `who`. */
async function whileLocked(who: Anyone, start: () => PromiseLike<Answer>, ended: (tx: Prisma.TransactionClient) => Promise<unknown>): Promise<Answer> {
  let pending!: Promise<Answer>;
  await tenant.$transaction(
    async (tx) => {
      await tx.$queryRaw`SELECT id FROM \`User\` WHERE id = ${idOf(who)} FOR UPDATE`;
      pending = now(start());
      await new Promise((r) => setTimeout(r, 500));
      await ended(tx);
    },
    { timeout: 20_000 }
  );
  return pending;
}
const secondStep = async (who: Anyone, password = OWN) => {
  const { secret } = await ok(call(await signIn(who, password), "post", "/auth/mfa/setup"));
  // The code of the step before, so that this one is still good.
  const token = await signIn(who, password);
  const { recoveryCodes } = await ok(call(token, "post", "/auth/mfa/confirm", { code: totpCodeForStep(secret, totpStepAt() - 1) }));
  return { token, secret: secret as string, codes: recoveryCodes as string[] };
};
const firstStep = async (who: Anyone, password = OWN): Promise<string> => {
  const { mfaRequired, mfaToken } = await ok(login(who, password));
  expect(mfaRequired).toBe(true);
  return mfaToken;
};
const finish = (mfaToken: string, code: string) => call(null, "post", "/auth/login/mfa", { mfaToken, code });
const EXPIRED = { status: 401, body: { code: "MFA_CHALLENGE_EXPIRED", message: "That sign-in has expired. Enter your email and password again." } };
const WRONG = { status: 401, body: { message: "Invalid email or password" } };

const USED = ["sup", "adm", "via", "vic"] as const;
let roles: Record<string, string>;
beforeAll(async () => {
  await openWorld();
  await openInvestigations();
  await freshChats();
  await sent("ana", await direct("ana", "ben"), "Between us");
  roles = Object.fromEntries((await tenant.role.findMany({ select: { id: true, name: true } })).map((r) => [r.name, r.id]));
}, 120_000);
beforeEach(async () => {
  hooks.ahead = 0;
  hooks.after = {};
  hooks.mails = [];
  __resetLoginLockoutsForTests();
  await tenant.session.deleteMany({});
  await tenant.passwordResetToken.deleteMany({});
  await tenant.globalMailSettings.deleteMany({});
  await tenant.emailTemplate.deleteMany({ where: { key: { in: ["reset", "workspace.join_approved", "user.invite", "buddy.investigation"] } } });
  await tenant.hrRateLimitCounter.deleteMany({});
  await tenant.buddyInvestigation.deleteMany({});
  await tenant.buddyInvestigationApprover.deleteMany({});
  await freshInvestigations();
  await tenant.buddyInvestigationApprover.deleteMany({});
  await inSettings({ investigationsEnabled: false, investigationApproverIds: [] });
  const passwordHash = await hashPassword(OWN);
  for (const who of USED) {
    const { email } = await tenant.user.update({
      where: { id: idOf(who) },
      data: { passwordHash, mustChangePassword: false, mfaEnabled: false, mfaSecret: null, mfaPendingSecret: null, mfaLastStep: null, status: "ACTIVE", roleId: roles[who === "sup" || who === "adm" ? "SUPER_ADMIN" : "EMPLOYEE"] },
      select: { email: true }
    });
    mail[who] = email;
  }
});
afterAll(async () => {
  await controlPrisma.orgAuthMethod.deleteMany({ where: { organizationId: ORG } });
  await closeInvestigations();
  await closeWorld();
}, 60_000);

describe("a sign-in with a password", () => {
  it("whose password is reset while it is checked makes no session", async () => {
    between("compared", () => byLink("via"));
    expect(await now(login("via", OWN))).toMatchObject(WRONG);
    expect(await liveSessions("via")).toBe(0);
    expect(await alive(await signIn("via", LINKED))).toBe(true);
  });
  it("nor one whose account is made inactive, or whose way in is switched off", async () => {
    const sup = await signIn("sup");
    between("compared", () => ok(call(sup, "patch", `/users/${idOf("via")}`, { status: "INACTIVE" })));
    expect(await now(login("via", OWN))).toMatchObject({ status: 403, body: { message: "Account is not active" } });
    const only = (requireSsoOnly: boolean) => controlPrisma.orgAuthMethod.upsert({ where: { organizationId: ORG }, create: { organizationId: ORG, requireSsoOnly }, update: { requireSsoOnly } });
    between("compared", () => only(true));
    expect((await now(login("vic", OWN))).status).toBe(403);
    await only(false);
    expect([await liveSessions("via"), await liveSessions("vic")]).toEqual([0, 0]);
  });
  it("a reset that comes while the session is made ends it as well", async () => {
    // The other order: the session is there first. The account's row decides which of the two it is.
    for (let i = 0; i < 4; i += 1) {
      await tenant.user.update({ where: { id: idOf("via") }, data: { passwordHash: await hashPassword(OWN) } });
      const reset = byLink("via", `${LINKED}${i}`);
      const late: Promise<Answer>[] = [];
      for (let k = 0; k < 8; k += 1) {
        late.push(now(login("via", OWN)));
        await new Promise((r) => setTimeout(r, 90));
      }
      await reset;
      for (const { status, body } of await Promise.all(late)) {
        expect([200, 401]).toContain(status);
        if (status === 200) expect(await alive(body.accessToken)).toBe(false);
      }
      expect(await liveSessions("via")).toBe(0);
      __resetLoginLockoutsForTests();
    }
  }, 90_000);
  it("the same browser goes on in one session, and in another one after another way in", async () => {
    const browser = request.agent(app);
    const enter = () => browser.post("/api/auth/login").set("User-Agent", "One browser").send({ email: mail.via, password: OWN, rememberMe: true });
    const first = (await enter().expect(200)).body.accessToken;
    const second = (await enter().expect(200)).body.accessToken;
    // The first tab goes on.
    expect([await liveSessions("via"), await alive(first), await alive(second)]).toEqual([1, true, true]);
    const { body } = await browser.post("/api/auth/refresh").set("Origin", (process.env.WEB_ORIGIN ?? "http://localhost:5173").split(",")[0]).expect(200);
    expect(await alive(body.accessToken)).toBe(true);
    const [{ id, deviceId }] = await live("via");
    // The directory signs them in on the same browser.
    await inOrg(() => completeSsoLogin(ORG, { email: mail.via, name: "Via" }, "One browser", "127.0.0.1", deviceId!));
    const [after] = await live("via");
    expect([after.id === id, after.authMethod, await liveSessions("via"), await alive(second)]).toEqual([false, null, 1, false]);
  });
  it("on several devices, each has its own", async () => {
    const tokens = await Promise.all(["Phone", "Laptop", "Tablet"].map(async (agent) => (await request(app).post("/api/auth/login").set("User-Agent", agent).send({ email: mail.via, password: OWN }).expect(200)).body.accessToken));
    expect([await liveSessions("via"), ...(await Promise.all(tokens.map(alive)))]).toEqual([3, true, true, true]);
  });
});

describe("the second step of a sign-in", () => {
  it("is good once, however often it is sent", async () => {
    const { codes } = await secondStep("via");
    const mfaToken = await firstStep("via");
    const both = await Promise.all([now(finish(mfaToken, codes[0])), now(finish(mfaToken, codes[1]))]);
    expect(both.map((b) => b.status).sort()).toEqual([200, 401]);
    expect(await now(finish(mfaToken, codes[2]))).toMatchObject(EXPIRED);
    // The refused one left the third code alone.
    expect((await now(finish(await firstStep("via"), codes[2]))).status).toBe(200);
  });
  it.each<[string, () => Promise<unknown>]>([
    ["a reset with the emailed link", () => byLink("via")],
    ["a reset by an administrator", async () => ok(call(await signIn("sup"), "post", `/users/${idOf("via")}/reset-password`, { password: TYPED }))],
    [
      "the account made inactive and active again",
      async () => {
        const sup = await signIn("sup");
        for (const status of ["INACTIVE", "ACTIVE"]) await ok(call(sup, "patch", `/users/${idOf("via")}`, { status }));
      }
    ]
  ])("is worth nothing after %s", async (_what, reset) => {
    const { codes } = await secondStep("via");
    const mfaToken = await firstStep("via");
    await reset();
    expect(await now(finish(mfaToken, codes[0]))).toMatchObject(EXPIRED);
    expect(await liveSessions("via")).toBe(0);
  });
  it("nor when the reset comes while its code is checked", async () => {
    const { codes } = await secondStep("via");
    const mfaToken = await firstStep("via");
    const answer = await whileLocked("via", () => finish(mfaToken, codes[0]), async (tx) => {
      await tx.user.update({ where: { id: idOf("via") }, data: { passwordHash: await hashPassword(LINKED) } });
      await tx.session.updateMany({ where: { userId: idOf("via"), revokedAt: null }, data: { revokedAt: new Date() } });
    });
    expect(answer).toMatchObject(EXPIRED);
    expect(await liveSessions("via")).toBe(0);
  });
  it("nor for an account that is inactive, and it says no more than a wrong password", async () => {
    const { codes } = await secondStep("via");
    const mfaToken = await firstStep("via");
    await tenant.user.update({ where: { id: idOf("via") }, data: { status: "INACTIVE" } });
    expect(await now(finish(mfaToken, codes[0]))).toMatchObject(WRONG);
  });
  it("can't be set up by a request from before the reset", async () => {
    const token = await signIn("via");
    const { secret } = await ok(call(token, "post", "/auth/mfa/setup"));
    const answer = await whileLocked("via", () => call(token, "post", "/auth/mfa/confirm", { code: totpCodeForStep(secret, totpStepAt()) }), (tx) => tx.session.updateMany({ where: { userId: idOf("via") }, data: { revokedAt: new Date() } }));
    expect(answer).toMatchObject({ status: 401, body: { code: "SIGNED_OUT" } });
    expect((await account("via")).mfaEnabled).toBe(false);
  });
  it("remembers what was chosen in the first one", async () => {
    const { codes } = await secondStep("via");
    const { mfaToken } = await ok(call(null, "post", "/auth/login", { email: mail.via, password: OWN, rememberMe: true }));
    const { body, headers, status } = await finish(mfaToken, codes[0]);
    expect([status, body.user.id, /refreshToken=[^;]+;.*Expires=/i.test(String(headers["set-cookie"]))]).toEqual([200, idOf("via"), true]);
  });
});

describe("one's own password", () => {
  const change = (token: string, nextPassword: string, currentPassword = OWN) => call(token, "post", "/auth/change-password", { currentPassword, nextPassword });
  it("a reset during the change stays, and the change is refused", async () => {
    const token = await signIn("via");
    // After the new one is hashed: the last moment before it is written.
    between("compared", async () => between("hashed", () => byLink("via")));
    expect(await now(change(token, NEXT))).toMatchObject({ status: 401, body: { code: "SIGNED_OUT", message: "You were signed out, so nothing was changed. Sign in and try again." } });
    expect([(await now(login("via", NEXT))).status, (await now(login("via", LINKED))).status]).toEqual([401, 200]);
  });
  it("a password that isn't the checked one any more is not written over, also where the session lives on", async () => {
    const token = await signIn("via");
    const answer = await whileLocked("via", () => change(token, NEXT), async (tx) => {
      // The request is hashing or waits by now.
      await tx.user.update({ where: { id: idOf("via") }, data: { passwordHash: await hashPassword(LINKED) } });
      await new Promise((r) => setTimeout(r, 1_500));
    });
    expect(answer).toMatchObject({ status: 409, body: { code: "PASSWORD_CHANGED" } });
    expect((await now(login("via", LINKED))).status).toBe(200);
  });
  it("two changes at once have one winner, whose session goes on", async () => {
    const [one, two] = [await signIn("via"), await signIn("via")];
    const both = await Promise.all([now(change(one, `${NEXT}a`)), now(change(two, `${NEXT}b`))]);
    expect(both.map((b) => b.status).sort()).toEqual([204, 401]);
    const won = both[0].status === 204 ? "a" : "b";
    expect([(await now(login("via", `${NEXT}a`))).status, (await now(login("via", `${NEXT}b`))).status]).toEqual(won === "a" ? [200, 401] : [401, 200]);
    expect([await alive(one), await alive(two)]).toEqual([won === "a", won === "b"]);
  });
  it("the first one that an administrator gave has to be changed, and then everything opens", async () => {
    await ok(call(await signIn("sup"), "post", `/users/${idOf("via")}/reset-password`, { password: TYPED }));
    const { accessToken, user } = await ok(login("via", TYPED));
    expect(user.mustChangePassword).toBe(true);
    expect(await now(call(accessToken, "get", "/users"))).toMatchObject({ status: 403, body: { code: "PASSWORD_CHANGE_REQUIRED" } });
    expect((await now(change(accessToken, NEXT, TYPED))).status).toBe(204);
    expect((await now(call(accessToken, "get", "/auth/me"))).body.mustChangePassword).toBe(false);
    expect((await now(login("via", TYPED))).status).toBe(401);
  });
});

describe("the emailed link", () => {
  const use = (token: string, password: string) => call(null, "post", "/auth/reset-password", { token, password });
  it.each([["the same link", 1], ["two links", 2]])("%s twice at once: one is used, and its password is the one that counts", async (_what, count) => {
    const first = await linkFor("via");
    const second = count === 1 ? first : await linkFor("via");
    const both = await Promise.all([now(use(first, `${LINKED}a`)), now(use(second, `${LINKED}b`))]);
    expect(both.map((b) => b.status).sort()).toEqual([204, 422]);
    const won = both[0].status === 204 ? "a" : "b";
    expect((await now(login("via", `${LINKED}${won}`))).status).toBe(200);
    expect(await rowsOf("via", "RESET_LINK")).toBe(1);
    expect(await tenant.passwordResetToken.count({ where: { userId: idOf("via"), usedAt: null } })).toBe(0);
  });
  it("is refused when the account is made inactive meanwhile, and stays unused", async () => {
    const token = await linkFor("via");
    between("hashed", () => tenant.user.update({ where: { id: idOf("via") }, data: { status: "INACTIVE" } }));
    expect((await now(use(token, LINKED))).status).toBe(422);
    expect(await tenant.passwordResetToken.count({ where: { userId: idOf("via"), usedAt: null } })).toBe(1);
  });
  it("works however many people could be behind it: they are written down as somebody unknown", async () => {
    // Two changes of the address by people behind whom there are 900 each.
    for (const n of [1, 2]) {
      const behind = Array.from({ length: 900 }, (_, i) => `${n}0000000-0000-4000-8000-${String(i).padStart(12, "0")}`);
      await tenant.signInChange.create({ data: { what: "EMAIL", byId: idOf("adm"), behind: JSON.stringify(behind), ofId: idOf("via"), at: new Date() } });
    }
    await byLink("via");
    const { behind } = await tenant.signInChange.findFirstOrThrow({ where: { ofId: idOf("via"), what: "RESET_LINK" } });
    expect(behind).toBe('["?"]');
    expect((await now(login("via", LINKED))).status).toBe(200);
  });
});

describe("a link that was mailed before", () => {
  const NEW_ADDRESS = "via.elsewhere@integration.test";
  const use = (token: string) => now(call(null, "post", "/auth/reset-password", { token, password: LINKED }));
  const open = () => tenant.passwordResetToken.count({ where: { userId: idOf("via"), usedAt: null } });
  const readdress = async (more: object = {}) => ok(call(await signIn("sup"), "patch", `/users/${idOf("via")}`, { email: NEW_ADDRESS, ...more }));
  /** As a link that was asked for on the sign-in page: it lives half an hour. */
  const askedFor = () => inOrg(() => issueResetToken(idOf("via"), DAY / 48));
  const REFUSED = { status: 422, body: { message: "This reset link is invalid or has expired." } };
  let address: string;
  beforeEach(() => {
    address = mail.via;
  });
  afterEach(() => tenant.user.update({ where: { id: idOf("via") }, data: { email: address } }));

  it.each<[string, () => Promise<unknown>]>([
    ["one reset by an administrator", async () => ok(call(await signIn("sup"), "post", `/users/${idOf("via")}/reset-password`, { password: TYPED }))],
    ["a reset of many", async () => ok(call(await signIn("sup"), "post", "/users/bulk-action", { action: "RESET_PASSWORD", userIds: [idOf("via"), idOf("vic")], password: TYPED }))]
  ])("is worth nothing after %s, and the given password stays", async (_what, reset) => {
    const [asked, welcome] = [await askedFor(), await linkFor("via")];
    await reset();
    expect([await use(asked), await use(welcome)]).toMatchObject([REFUSED, REFUSED]);
    expect([(await now(login("via", LINKED))).status, (await now(login("via", TYPED))).status]).toEqual([401, 200]);
  });
  it("is worth nothing after a change of address, and one that was only asked for is not sent again", async () => {
    const asked = await askedFor();
    const body = await readdress();
    expect(await use(asked)).toMatchObject(REFUSED);
    expect([await open(), "newLink" in body, hooks.mails.filter((m) => m.html.includes("reset-password?token"))]).toEqual([0, false, []]);
  });
  it("to choose the first password: after a change of address it is dead, and a new one is made for the new address", async () => {
    const first = await linkFor("via");
    hooks.mails.length = 0;
    const body = await readdress();
    expect(body.newLink).toEqual({ sent: true });
    expect([await use(first), await open()]).toMatchObject([REFUSED, 1]);
    expect(hooks.mails.filter((x) => x.html.includes("reset-password?token")).map((m) => m.to)).toEqual([NEW_ADDRESS]);
    // Not for an account that is made inactive by the same change.
    await linkFor("via");
    expect("newLink" in (await readdress({ email: mail.via, status: "INACTIVE" }))).toBe(false);
    expect(await open()).toBe(0);
  });
  it("a change of a name leaves it alone", async () => {
    const first = await linkFor("via");
    await ok(call(await signIn("sup"), "patch", `/users/${idOf("via")}`, { name: "Via", email: mail.via }));
    expect((await use(first)).status).toBe(204);
  });
  it("asked for while the address is changed: none is made for the old one", async () => {
    let asked!: Promise<unknown>;
    await tenant.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT id FROM \`User\` WHERE id = ${idOf("via")} FOR UPDATE`;
        asked = inOrg(() => requestPasswordReset(mail.via));
        await new Promise((r) => setTimeout(r, 500));
        await tx.user.update({ where: { id: idOf("via") }, data: { email: NEW_ADDRESS } });
        await voidOutstandingResetTokens(idOf("via"), tx as never);
      },
      { timeout: 20_000 }
    );
    expect([await asked, await open()]).toEqual([null, 0]);
  });
  it("a request that finds the account being changed keeps no connection, and sends its link afterwards", async () => {
    let asked!: Promise<unknown[]>;
    await tenant.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT id FROM \`User\` WHERE id = ${idOf("via")} FOR UPDATE`;
        asked = Promise.all([1, 2].map(() => inOrg(() => requestPasswordReset(mail.via))));
        await new Promise((r) => setTimeout(r, 400));
        const [{ n }] = await tx.$queryRaw<{ n: bigint }[]>`SELECT COUNT(*) AS n FROM information_schema.innodb_trx WHERE trx_state = 'LOCK WAIT'`;
        expect(Number(n)).toBe(0);
      },
      { timeout: 20_000 }
    );
    expect((await asked).filter(Boolean)).toHaveLength(2);
  });
  it("however many are asked for at once, three are made in an hour", async () => {
    const all = await Promise.all(Array.from({ length: 6 }, () => inOrg(() => requestPasswordReset(mail.via))));
    expect([all.filter(Boolean).length, await open()]).toEqual([3, 3]);
  });
});

describe("one browser that signs in again", () => {
  const cookieOf = (r: { headers: Record<string, unknown> }) => ([] as string[]).concat((r.headers["set-cookie"] as string[]) ?? []).find((c) => c.startsWith("refreshToken="))!.split(";")[0];
  const renew = (cookie: string) => request(app).post("/api/auth/refresh").set("Origin", (process.env.WEB_ORIGIN ?? "http://localhost:5173").split(",")[0]).set("Cookie", cookie);
  /** Two sign-ins, and the cookie of each. */
  const twice = async () => {
    const browser = request.agent(app);
    const enter = () => browser.post("/api/auth/login").set("User-Agent", "Two tabs").send({ email: mail.via, password: OWN }).expect(200);
    const [old, fresh] = [await enter(), await enter()];
    expect(await liveSessions("via")).toBe(1);
    return { old: cookieOf(old), fresh: cookieOf(fresh), token: fresh.body.accessToken as string };
  };
  /** The sign-in is that much longer ago. */
  const later = async (ms: number) => {
    const [{ id, createdAt, expiresAt, refreshRotatedAt }] = await live("via");
    const back = (d: Date) => new Date(d.getTime() - ms);
    await tenant.session.update({ where: { id }, data: { createdAt: back(createdAt), expiresAt: back(expiresAt), refreshRotatedAt: refreshRotatedAt && back(refreshRotatedAt) } });
  };
  it("another tab that sends the old cookie a moment later is refused, and the new session goes on", async () => {
    const { old, fresh, token } = await twice();
    const late = await renew(old);
    expect([late.status, late.body.accessToken, late.headers["set-cookie"], await alive(token)]).toEqual([401, undefined, undefined, true]);
    // Also after the new one was renewed.
    const next = cookieOf(await renew(fresh).expect(200));
    expect([(await renew(old)).status, await alive(token), (await renew(next)).status]).toEqual([401, true, 200]);
  });
  it("half a minute later the old cookie counts as stolen, as before", async () => {
    const { old, token } = await twice();
    await later(31_000);
    expect([(await renew(old)).status, await alive(token), await liveSessions("via")]).toEqual([401, false, 0]);
  });
  it("in a row that was never used again a wrong cookie counts as stolen at once", async () => {
    const first = await request(app).post("/api/auth/login").set("User-Agent", "One tab").send({ email: mail.via, password: OWN }).expect(200);
    expect([(await renew(`${cookieOf(first).slice(0, -4)}zzzz`)).status, await alive(first.body.accessToken)]).toEqual([401, false]);
  });
});

describe("many at once", () => {
  it("people who sign in in the same moment get in, or are told that many do: never that their account is busy, and never an error", async () => {
    const passwordHash = await hashPassword(OWN);
    const emails = Array.from({ length: 50 }, (_, i) => `burst-${i}-${ORG.slice(0, 8)}@integration.test`);
    await tenant.user.createMany({ data: emails.map((email) => ({ email, name: "Burst", passwordHash, status: "ACTIVE" as const, roleId: roles.EMPLOYEE })) });
    const server = app.listen(0);
    try {
      const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/auth/login`;
      const all = await Promise.all(
        emails.map(async (email) => {
          const r = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email, password: OWN }) });
          return r.status === 200 ? "in" : `${r.status} ${((await r.json()) as { message: string }).message}`;
        })
      );
      // How many get in at once is up to the machine: hashing takes a quarter of a second of it each.
      expect(new Set(all)).toContain("in");
      expect(all.filter((a) => a !== "in" && a !== "503 Many people are signing in. Try again in a moment.")).toEqual([]);
    } finally {
      server.close();
      const theirs = { user: { email: { in: emails } } };
      await tenant.auditLog.deleteMany({ where: { actor: theirs.user } });
      await tenant.session.deleteMany({ where: theirs });
      await tenant.user.deleteMany({ where: { email: { in: emails } } });
    }
  }, 120_000);
  /** All connections of the workspace are taken from the moment the password was checked, until `work` is over or `ms` have passed. */
  async function withoutConnections<T>(work: () => Promise<T>, ms = 60_000): Promise<T> {
    const client = await appClient();
    let letGo!: () => void;
    const until = new Promise<void>((r) => (letGo = r));
    const held: Promise<unknown>[] = [];
    // After the password was checked, before the session is made.
    between("compared", async () => {
      for (let i = 0; i < 5; i += 1) held.push(client.$transaction(async (tx) => (await tx.$queryRaw`SELECT 1`, until), { maxWait: 20_000, timeout: 60_000 }));
      await new Promise((r) => setTimeout(r, 500));
      setTimeout(letGo, ms).unref();
    });
    try {
      return await work();
    } finally {
      letGo();
      await Promise.all(held);
    }
  }
  it("a sign-in waits some seconds for a connection", async () => {
    expect((await withoutConnections(() => now(login("via", OWN)), 5_000)).status).toBe(200);
  }, 60_000);
  it("so do a password change and an emailed link", async () => {
    const [token, link] = [await signIn("via"), await linkFor("vic")];
    const change = () => now(call(token, "post", "/auth/change-password", { currentPassword: OWN, nextPassword: NEXT }));
    const use = () => now(call(null, "post", "/auth/reset-password", { token: link, password: LINKED }));
    for (const work of [change, use]) {
      // From the moment that the new one is hashed: the next that is asked of the database is the transaction.
      const answer = await withoutConnections(async () => {
        const hold = hooks.after.compared!;
        hooks.after = { hashed: hold };
        return work();
      }, 4_000);
      expect(answer.status).toBe(204);
    }
  }, 60_000);
  it("when none becomes free in time it is nobody's account that is busy", async () => {
    expect(await withoutConnections(() => now(login("via", OWN)))).toEqual({ status: 503, body: { code: "SIGN_IN_CROWDED", message: "Many people are signing in. Try again in a moment." } });
  }, 60_000);
  it("the stamp of when a session was last used does not meet a change of one's own account in a deadlock", async () => {
    await signIn("sup");
    const [{ id }] = await live("sup");
    let stamp!: Promise<unknown>;
    await tenant.$transaction(
      async (tx) => {
        await lockActor(tx as never, { id: idOf("sup"), sessionId: id }, [idOf("sup")]);
        stamp = Promise.resolve(tenant.$executeRaw`UPDATE \`Session\` SET lastSeenAt = UTC_TIMESTAMP(3) WHERE id = ${id}`).catch((e: unknown) => e);
        await new Promise((r) => setTimeout(r, 500));
        await tx.session.updateMany({ where: { userId: idOf("sup"), revokedAt: null }, data: { revokedAt: new Date() } });
      },
      { ...ACTOR_TX, timeout: 20_000 }
    );
    expect(await stamp).toBe(1);
  });
});

describe("an administrator who is stopped in the middle", () => {
  const target = () => idOf("via");
  const changes: [string, (token: string) => PromiseLike<Answer>][] = [
    ["resets a password", (t) => call(t, "post", `/users/${target()}/reset-password`, { password: TYPED })],
    ["changes an address", (t) => call(t, "patch", `/users/${target()}`, { email: "somebody.else@integration.test" })],
    ["gives a role", (t) => call(t, "patch", `/users/${target()}`, { role: "SUPER_ADMIN", roles: ["SUPER_ADMIN"] })],
    ["changes several at once", (t) => call(t, "post", "/users/bulk-action", { action: "RESET_PASSWORD", userIds: [target()] })],
    ["deletes an account", (t) => call(t, "delete", `/users/${target()}`)],
    ["makes an account", (t) => call(t, "post", "/users", { name: "Made Just Now", email: "made.just.now@integration.test", role: "SUPER_ADMIN", accountType: "EMPLOYEE", password: TYPED })]
  ];
  const signedOut = (tx: Prisma.TransactionClient) => tx.session.updateMany({ where: { userId: idOf("adm") }, data: { revokedAt: new Date() } });
  const state = async () => ({ via: await account("via"), rows: await tenant.signInChange.count(), made: await tenant.user.count({ where: { email: "made.just.now@integration.test" } }) });

  it.each(changes)("%s: nothing is done after they were signed out", async (_what, change) => {
    const token = await signIn("adm");
    const before = await state();
    const { status, body } = await whileLocked("adm", () => change(token), signedOut);
    // Several at once are answered one by one.
    const said = body.skipped?.[0].reason ?? body.message;
    expect([status, body.applied ?? 0, said]).toEqual([body.skipped ? 200 : 401, 0, "You were signed out, so nothing was changed. Sign in and try again."]);
    expect(await state()).toEqual(before);
  });
  it.each<[string, object, object]>([
    ["their account was made inactive", { status: "INACTIVE" }, { status: 401, body: { code: "SIGNED_OUT" } }],
    ["their role was taken away", { role: "EMPLOYEE" }, { status: 403, body: { code: "ROLE_CHANGED", message: "Your own role was changed, so nothing was done. Reload the page and try again." } }]
  ])("nor after %s", async (_what, data, refused) => {
    const change = "role" in data ? { roleId: roles.EMPLOYEE } : data;
    for (const [name, act] of [changes[0], changes[1], changes[5]]) {
      await tenant.user.update({ where: { id: idOf("adm") }, data: { status: "ACTIVE", roleId: roles.SUPER_ADMIN } });
      const token = await signIn("adm");
      const before = await state();
      expect(await whileLocked("adm", () => act(token), (tx) => tx.user.update({ where: { id: idOf("adm") }, data: change })), name).toMatchObject(refused);
      expect(await state(), name).toEqual(before);
    }
  }, 60_000);
  it("a role that is taken away does not come back by switching to it at that moment", async () => {
    await tenant.userRole.createMany({ data: ["SUPER_ADMIN", "EMPLOYEE"].map((name) => ({ userId: idOf("adm"), roleId: roles[name] })) });
    await tenant.user.update({ where: { id: idOf("adm") }, data: { roleId: roles.EMPLOYEE } });
    const token = await signIn("adm");
    const answer = await whileLocked("adm", () => call(token, "post", "/auth/switch-role", { role: "SUPER_ADMIN" }), (tx) => tx.userRole.deleteMany({ where: { userId: idOf("adm"), roleId: roles.SUPER_ADMIN } }));
    expect([answer.status, (await account("adm")).roleId]).toEqual([403, roles.EMPLOYEE]);
    await tenant.userRole.deleteMany({ where: { userId: idOf("adm") } });
  });
  it("somebody signed in as them, while the owner uses the link: every row that is written still names whoever gave the password", async () => {
    for (let i = 0; i < 3; i += 1) {
      const sup = await signIn("sup");
      await ok(call(sup, "post", `/users/${idOf("adm")}/reset-password`, { password: TYPED }));
      const as = await signIn("adm", TYPED);
      await ok(call(as, "post", "/auth/change-password", { currentPassword: TYPED, nextPassword: NEXT }));
      const reset = byLink("adm", `${LINKED}${i}`);
      const late: Promise<Answer>[] = [];
      for (let k = 0; k < 8; k += 1) {
        late.push(now(call(as, "post", `/users/${idOf("via")}/reset-password`, { password: `Typed again ${i} ${k}!` })));
        await new Promise((r) => setTimeout(r, 90));
      }
      await reset;
      for (const { status } of await Promise.all(late)) expect([200, 401]).toContain(status);
    }
    for (const r of await tenant.signInChange.findMany({ where: { ofId: idOf("via"), byId: idOf("adm") } })) expect(JSON.parse(r.behind)).toContain(idOf("sup"));
  }, 90_000);
  it("two who reset each other at the same moment: no error, and one of them at least is through", async () => {
    for (let i = 0; i < 6; i += 1) {
      const [sup, adm] = [await signIn("sup"), await signIn("adm")];
      const reset = (t: string, who: Anyone) => now(call(t, "post", `/users/${idOf(who)}/reset-password`, { password: OWN }));
      const patch = (t: string, who: Anyone) => now(call(t, "patch", `/users/${idOf(who)}`, { designation: `Number ${i}` }));
      const answers = await Promise.all([reset(sup, "adm"), reset(adm, "sup"), patch(sup, "adm"), patch(adm, "sup")]);
      for (const { status } of answers) expect([200, 401, 409]).toContain(status);
      expect(answers.slice(0, 2).some((a) => a.status === 200)).toBe(true);
      await tenant.user.updateMany({ where: { id: { in: [idOf("sup"), idOf("adm")] } }, data: { mustChangePassword: false } });
      await tenant.hrRateLimitCounter.deleteMany({});
    }
  }, 90_000);
});

describe("investigations", () => {
  let last = 0n;
  /** `days` pass. The rows written until now are that much older then. */
  async function wait(days = 4) {
    const rows = await tenant.signInChange.findMany({ where: { id: { gt: last } }, orderBy: { id: "asc" } });
    for (const r of rows) await tenant.signInChange.update({ where: { id: r.id }, data: { at: new Date(r.at.getTime() + hooks.ahead) } });
    last = rows.at(-1)?.id ?? last;
    hooks.ahead += days * DAY;
  }
  const propose = async (token: string, ids: string[]) => {
    const { version, settings } = await ok(call(token, "get", "/buddy/settings"));
    return now(call(token, "put", "/buddy/settings", { version, settings: { ...settings, investigationsEnabled: true, investigationApproverIds: ids } }));
  };
  async function choose() {
    await ok(propose(await signIn("sup"), [idOf("via"), idOf("vic")]));
    const adm = await signIn("adm");
    const { approversProposal } = await ok(call(adm, "get", "/buddy/settings"));
    await ok(call(adm, "post", "/buddy/settings/approvers", { decision: "CONFIRMED", hash: approversProposal.hash }));
  }
  it("proposing approvers waits after a change of how one signs in, like confirming them", async () => {
    await byLink("sup");
    const token = await signIn("sup", LINKED);
    expect(await propose(token, [idOf("via"), idOf("vic")])).toMatchObject({ status: 403, body: { code: "BUDDY_INVESTIGATION_SIGN_IN" } });
    expect(await tenant.buddyInvestigationProposal.count()).toBe(0);
    await wait();
    expect((await propose(token, [idOf("via"), idOf("vic")])).status).toBe(200);
  });
  it("one administrator can't go on as the approvers after these have used their emailed links, and so not read alone", async () => {
    await choose();
    await wait();
    const begun: Record<string, { mfaToken: string; codes: string[] }> = {};
    for (const who of ["via", "vic"] as const) {
      await ok(call(await signIn("sup"), "post", `/users/${idOf(who)}/reset-password`, { password: TYPED }));
      await ok(call(await signIn(who, TYPED), "post", "/auth/change-password", { currentPassword: TYPED, nextPassword: NEXT }));
      const { codes } = await secondStep(who, NEXT);
      begun[who] = { codes, mfaToken: await firstStep(who, NEXT) };
    }
    for (const who of ["via", "vic"] as const) await byLink(who);
    const as: Record<string, string> = {};
    for (const who of ["via", "vic"] as const) {
      const answer = await now(finish(begun[who].mfaToken, begun[who].codes[0]));
      if (answer.status === 200) as[who] = answer.body.accessToken;
    }
    await wait();
    const sup = await signIn("sup");
    const { id } = await ok(call(sup, "post", "/buddy/investigations", wanted()));
    const { scopeHash } = await row(id);
    for (const token of Object.values(as)) await now(call(token, "post", `/buddy/investigations/${id}/approval`, { decision: "APPROVED", scopeHash }));
    // Not approved by anybody.
    expect([Object.keys(as), (await now(call(sup, "post", `/buddy/investigations/${id}/chats/1/messages`))).status]).toEqual([[], 409]);
  }, 60_000);
});

describe("a browser whose name is longer than the column", () => {
  it("signs in, and signs in again on the same row", async () => {
    const agent = "Mozilla/5.0 (Linux; Android 17; sdk_gphone64_x86_64 Build/CP11.250805.004; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/140.0.7339.51 Mobile Safari/537.36 TimeSphereApp/9.0.1-debug build for the test workspace".padEnd(400, "x");
    const from = (cookies: string[]) => login("vic", OWN).set("User-Agent", agent).set("Cookie", cookies);
    const first = await login("vic", OWN).set("User-Agent", agent);
    expect(first.status).toBe(200);
    const cookies = (first.headers["set-cookie"] as unknown as string[]).map((c) => c.split(";")[0]!);
    expect((await from(cookies)).status).toBe(200);
    const rows = (await live("vic")).filter((s) => s.userAgent?.startsWith("Mozilla/5.0 (Linux; Android 17"));
    expect(rows.map((s) => s.userAgent)).toEqual([agent.slice(0, 191)]);
  });
});
