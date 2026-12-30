/** What a security review found in investigations (services/buddy/investigations/): one administrator acting as others, burying or repairing the log, ending an investigation by
 *  adding people, and finding out who talks to whom. No mail can leave: nodemailer is a fake here. */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const mail = vi.hoisted(() => {
  Object.assign(process.env, { SMTP_HOST: "mail.invalid", SMTP_PORT: "1", SMTP_USER: "nobody@example.test", SMTP_PASS: "none" });
  return { sent: [] as { to: string; subject: string }[] };
});
vi.mock("../../src/utils/run-in-background.js", () => import("../helpers/background.js"));
vi.mock("nodemailer", () => {
  const createTransport = () => ({ verify: async () => true, close: () => undefined, sendMail: async (message: (typeof mail.sent)[number]) => (mail.sent.push(message), { messageId: "fake", response: "250 fake" }) });
  return { default: { createTransport }, createTransport };
});

import request from "supertest";
import { BUDDY_INVESTIGATION_LIMITS } from "@timesheet/shared";
import express from "express";
import { controlPrisma } from "../../src/config/control-prisma.js";
import { tenantContext } from "../../src/config/tenant-context.js";
import { buddyRouter } from "../../src/controllers/buddy.controller.js";
import { emailTemplatesRouter } from "../../src/controllers/email-templates.controller.js";
import { scimRouter } from "../../src/controllers/scim.controller.js";
import { settingsRouter } from "../../src/controllers/settings.controller.js";
import { userRouter } from "../../src/controllers/user.controller.js";
import { errorHandler } from "../../src/middleware/error.js";
import { encryptSecret } from "../../src/utils/encryption.js";
import { prisma } from "../../src/config/prisma.js";
import { changePassword, completeSsoLogin, resetPassword } from "../../src/services/auth.service.js";
import { approversSince } from "../../src/services/buddy/investigations/approvers.js";
import { keepInvestigations } from "../../src/services/buddy/investigations/upkeep.js";
import { noteRestoredSignIn } from "../../src/services/platform-backup.service.js";
import { issueResetToken } from "../../src/services/reset-token.service.js";
import { behindSession, noteSignIn } from "../../src/services/sign-in-people.js";
import { signAccessToken } from "../../src/utils/security.js";
import { appClient, closeWorld, denyRole, direct, freshChats, group, ids, inOrg, openWorld, ORG, sent, tenant } from "../helpers/buddy-world.js";
import { approved, APPROVERS, ask, between, callBy, closeInvestigations, dayBefore, decision, extra, freshInvestigations, idOf, investigationsInPlan, logOf, notices, openInvestigations, page, read, row, see, settled, signInOf, theGroup, wanted, type Anyone } from "../helpers/investigation-world.js";

const DAY = 86_400_000;
const WAIT = 3 * DAY;
const noSetup = async () => {
  await controlPrisma.orgSsoConfig.deleteMany({ where: { organizationId: ORG } });
  await controlPrisma.orgAuthMethod.deleteMany({ where: { organizationId: ORG } });
  await tenant.emailTemplate.deleteMany({ where: { key: { in: ["reset", "timesheet.submitted"] } } });
  await tenant.globalMailSettings.deleteMany({});
  await tenant.session.deleteMany({ where: { userId: { in: [...Object.values(extra), ...Object.values(ids)] }, NOT: { id: { startsWith: "password-" } } } });
  await tenant.hrRetentionCase.deleteMany({ where: { subjectUserId: { in: Object.values(ids) } } });
};
let mailSettings: Awaited<ReturnType<typeof tenant.globalMailSettings.findUnique>> = null;
beforeAll(async () => {
  await openWorld();
  await openInvestigations();
  mailSettings = await tenant.globalMailSettings.findUnique({ where: { id: "global" } });
}, 120_000);
beforeEach(async () => {
  await freshChats();
  await freshInvestigations();
  await noSetup();
  mail.sent.length = 0;
});
afterAll(async () => {
  await noSetup();
  await tenant.scimSettings.deleteMany({});
  if (mailSettings) await tenant.globalMailSettings.create({ data: mailSettings });
  await closeInvestigations();
  await closeWorld();
});

/** The routes that change how people sign in, next to Buddy Chat's. */
const app = express();
app.use(express.json());
app.use(async (_req, _res, next) => tenantContext.run({ orgId: ORG, orgSlug: ORG, client: await appClient() }, next));
for (const [path, router] of [["buddy", buddyRouter], ["settings", settingsRouter], ["users", userRouter], ["email-templates", emailTemplatesRouter], ["scim", scimRouter]] as const) app.use(`/api/${path}`, router);
app.use(errorHandler);
type Verb = "get" | "post" | "patch" | "put" | "delete";
/** Any route of the app, not only Buddy Chat's. */
const http = (who: Anyone, method: Verb, path: string, body: object = {}, session?: string) => request(app)[method](`/api${path}`).set({ Authorization: `Bearer ${signAccessToken(idOf(who), session as unknown as string, ORG)}` }).send(body);
const refuses = async (sending: PromiseLike<{ status: number; body: { code?: string } }>, status: number, code: string) => {
  const { status: is, body } = await sending;
  expect([is, body.code]).toEqual([status, code]);
};
const titles = async (who: Anyone) => (await notices(who)).map((n) => n.title);
const member = (chatId: number, who: Anyone, over: object = {}) => tenant.buddyChatMember.create({ data: { chatId, userId: idOf(who), ...over }, select: { userId: true } });
/** What was written down about how this person signs in. */
const written = async (who: Anyone) => (await tenant.signInChange.findMany({ where: { ofId: idOf(who) }, orderBy: { id: "asc" } })).map((r) => [r.what, r.byId, ...JSON.parse(r.behind)]);
const session = async (who: Anyone, authMethod = "PASSWORD") => (await tenant.session.create({ data: { userId: idOf(who), refreshHash: "x", expiresAt: new Date(Date.now() + DAY), authMethod }, select: { id: true } })).id;
/** As if everything that was changed about signing in had been changed this long ago. */
async function ago(ms: number): Promise<void> {
  const at = new Date(Date.now() - ms);
  await tenant.signInChange.updateMany({ data: { at } });
}
const saml = { idpEntityId: "https://idp.example.test", idpSsoUrl: "https://idp.example.test/sso" };

describe("acting as another person", () => {
  const WAYS: [string, string, () => PromiseLike<{ status: number }>][] = [
    ["a sign-in provider of their own", "SSO_SAML", () => http("sup", "patch", "/settings/sso/saml", saml)],
    ["Google", "SSO_GOOGLE", () => http("sup", "patch", "/settings/sso/google", { clientId: "somebody-elses" })],
    ["a directory of their own", "SSO_LDAP", () => http("sup", "patch", "/settings/sso/ldap", { ldapUrl: "ldaps://directory.example.test" })],
    ["the ways to sign in", "AUTH_METHOD", () => http("sup", "patch", "/settings/auth-method", { passwordLoginEnabled: false })],
    ["the mail server", "MAIL_SERVER", () => http("sup", "patch", "/settings/mail", { host: `mail-${Date.now()}.example.test` })],
    ["the reset mail", "MAIL_TEXT", () => http("sup", "put", "/email-templates/reset", { subject: "Reset it", bodyHtml: "<p>Please open this page and choose a password.</p>" })],
    ["the reset mail, back again", "MAIL_TEXT", () => http("sup", "delete", "/email-templates/reset")]
  ];
  it.each(WAYS)("%s, changed by a super admin: nobody else decides or reads for three days, and everybody with a part in it is told", async (_what, kind, change) => {
    await direct("ana", "ben");
    const open = await approved({}, "adm");
    await page(open, 1, {}, "adm");
    const id = await ask();
    await settled();
    await tenant.notification.deleteMany({ where: { category: "buddy.investigation" } });
    expect((await change()).status).toBeLessThan(300);
    expect(await tenant.signInChange.findMany({ select: { what: true, byId: true, behind: true, ofId: true, fresh: true } })).toEqual([{ what: kind, byId: ids.sup, behind: "[]", ofId: null, fresh: kind.startsWith("SSO_") }]);
    for (const who of ["sup", "adm", ...APPROVERS] as const) expect(await titles(who), who).toEqual(["How people sign in was changed"]);
    await refuses(decision("via", id), 403, "BUDDY_INVESTIGATION_SIGN_IN");
    await refuses(read("adm", open), 403, "BUDDY_INVESTIGATION_SIGN_IN");
    expect(await callBy("via", "get", "/access").then((r) => r.body)).toMatchObject({ mayApprove: false, waiting: 0, records: true });
    const { at } = await tenant.signInChange.findFirstOrThrow();
    const until = new Date(at.getTime() + WAIT).toISOString();
    expect(await see("via", id)).toMatchObject({ mayDecide: false, waitsUntil: until, mayStop: true });
    expect(await see("adm", open)).toMatchObject({ open: false, waitsUntil: until, mayStop: true });
    expect(await inOrg(() => approversSince())).toContainEqual({ id: extra.via, countsFrom: until, cantDecide: null });
    // Three full days, not a moment less.
    await ago(WAIT - 5_000);
    await refuses(decision("via", id), 403, "BUDDY_INVESTIGATION_SIGN_IN");
    await ago(WAIT + 1_000);
    if (kind.startsWith("SSO_")) return;
    expect((await decision("via", id)).status).toBe(200);
    await page(open, 1, {}, "adm");
  });
  it("nothing waits when nothing about signing in changed, or for whoever made the change", async () => {
    await http("sup", "patch", "/settings/sso/saml", { ...saml, isEnabled: false }).expect(200);
    await tenant.signInChange.deleteMany({});
    await http("sup", "patch", "/settings/sso/saml", { ...saml, jitEnabled: false }).expect(200);
    await http("sup", "patch", "/settings/auth-method", { passwordLoginEnabled: true }).expect(200);
    await http("sup", "patch", "/settings/mail", { maxConnections: 3 }).expect(200);
    await http("sup", "put", "/email-templates/timesheet.submitted", { subject: "A timesheet", bodyHtml: "<p>There is a timesheet to look at.</p>" }).expect(200);
    expect(await tenant.signInChange.count()).toBe(0);
    await controlPrisma.orgSsoConfig.deleteMany({ where: { organizationId: ORG } });
    await direct("ana", "ben");
    const id = await approved();
    await http("sup", "patch", "/settings/sso/google", { clientId: "x" }).expect(200);
    // sup changed it and asked: that is no way to act as somebody else.
    await http("sup", "post", `/buddy/investigations/${id}/chats/1/messages`, {}, await session("sup")).expect(200);
  });

  it("only a sign-in with their password decides or reads, whoever changed the provider and however long ago", async () => {
    await direct("ana", "ben");
    const through = async (who: Anyone, provider: "SAML" | "LDAP") => {
      const { email } = await tenant.user.findUniqueOrThrow({ where: { id: idOf(who) }, select: { email: true } });
      // Switched on for the moment of the sign-in: whose session it is counts later, not whether it still is.
      const where = { organizationId_providerType: { organizationId: ORG, providerType: provider } };
      const before = await controlPrisma.orgSsoConfig.findUnique({ where });
      await controlPrisma.orgSsoConfig.upsert({ where, create: { organizationId: ORG, providerType: provider, isEnabled: true }, update: { isEnabled: true } });
      await inOrg(() => completeSsoLogin(ORG, { email, name: null, provider }, "Test", "127.0.0.1"));
      await (before ? controlPrisma.orgSsoConfig.update({ where, data: { isEnabled: before.isEnabled } }) : controlPrisma.orgSsoConfig.delete({ where }));
      return (await tenant.session.findFirstOrThrow({ where: { userId: idOf(who) }, orderBy: { createdAt: "desc" } })).id;
    };
    await http("sup", "patch", "/settings/sso/saml", saml).expect(200);
    await ago(400 * DAY);
    const id = await ask({}, "adm");
    const { scopeHash } = await row(id);
    const decide = (who: Anyone, s?: string) => http(who, "post", `/buddy/investigations/${id}/approval`, { decision: "APPROVED", scopeHash }, s);
    // Whose session it is counts, and one whose way in nobody knows is one that could have come through the provider.
    for (const s of [await through("via", "SAML"), await through("via", "LDAP"), await session("vic"), undefined]) await refuses(decide("via", s), 403, "BUDDY_INVESTIGATION_SIGN_IN");
    expect((await tenant.session.findMany({ where: { userId: extra.via, NOT: { id: { startsWith: "password-" } } }, select: { authMethod: true } })).map((x) => x.authMethod).sort()).toEqual(["SSO_LDAP", "SSO_SAML"]);
    for (const who of ["via", "vic"] as const) await decide(who, await session(who)).expect(200);
    const opens = (s?: string) => http("adm", "post", `/buddy/investigations/${id}/chats/1/messages`, {}, s);
    for (const s of [await through("adm", "SAML"), undefined]) await refuses(opens(s), 403, "BUDDY_INVESTIGATION_SIGN_IN");
    await opens(await session("adm")).expect(200);
  });

  const TOKEN = "a-made-up-directory-token";
  const byDirectory = async () => {
    await tenant.scimSettings.upsert({ where: { id: "global" }, create: { id: "global", isEnabled: true, encryptedToken: encryptSecret(TOKEN) }, update: { isEnabled: true, encryptedToken: encryptSecret(TOKEN) } });
    await tenant.user.update({ where: { id: extra.via }, data: { status: "INACTIVE" }, select: { id: true } });
    return request(app).patch(`/api/scim/${ORG}/v2/Users/${extra.via}`).set({ Authorization: `Bearer ${TOKEN}` }).send({ schemas: ["urn:ietf:params:scim:api:messages:2.0:PatchOp"], Operations: [{ op: "replace", path: "active", value: true }] });
  };
  it.each([
    ["an account the directory made active again", byDirectory, false, "nobody known"],
    ["a password somebody set", () => http("adm", "post", `/users/${extra.via}/reset-password`), true, "somebody else"],
    ["passwords of several people", () => http("adm", "post", "/users/bulk-action", { action: "RESET_PASSWORD", userIds: [extra.via] }), true, "somebody else"],
    ["another address to sign in with", () => http("sup", "patch", `/users/${extra.via}`, { email: `inv-via-${ORG}-new@integration.test` }), true, "the asker"],
    ["an account made active again", async () => (await http("sup", "patch", `/users/${extra.via}`, { status: "INACTIVE" }), http("sup", "patch", `/users/${extra.via}`, { status: "ACTIVE" })), false, "the asker"],
    ["several made active again", async () => (await http("sup", "patch", `/users/${extra.via}`, { status: "INACTIVE" }), http("sup", "post", "/users/bulk-action", { action: "ACTIVATE", userIds: [extra.via] })), false, "the asker"]
  ])("%s: the approver's three days begin again, and unlocking private HR pages changes nothing about it", async (_what, change, locksHrPages, madeBy) => {
    const { email } = await tenant.user.findUniqueOrThrow({ where: { id: extra.via }, select: { email: true } });
    const before = await ask();
    expect((await decision("via", before)).status).toBe(200);
    await settled();
    await tenant.notification.deleteMany({ where: { category: "buddy.investigation" } });
    try {
      const { status, body } = await change();
      expect([status, JSON.stringify(body)]).toEqual([200, expect.not.stringContaining("reason")]);
      expect(await written("via")).toHaveLength(1);
      expect((await tenant.user.findUniqueOrThrow({ where: { id: extra.via }, select: { signInResetByOtherAt: true } })).signInResetByOtherAt !== null).toBe(locksHrPages);
      for (const who of ["via", "vic", "adm"] as const) expect(await titles(who)).toEqual(["How people sign in was changed"]);
      // What unlockPrivatePages does.
      await tenant.user.update({ where: { id: extra.via }, data: { signInResetByOtherAt: null }, select: { id: true } });
      expect((await decision("vic", before)).body).toMatchObject({ approvals: 2, state: "WAITING" });
      await refuses(decision("via", await ask()), 404, "BUDDY_INVESTIGATION_NOT_FOUND");
      await ago(WAIT + 1_000);
      const later = await ask();
      // Three days are enough only when whoever made the change has no part in the request.
      const { status: then, body: answer } = await decision("via", later);
      if (madeBy === "somebody else") expect(then).toBe(200);
      else {
        expect([then, answer.code, answer.message]).toEqual([403, "BUDDY_INVESTIGATION_SIGN_IN", expect.stringMatching(/Ask another super admin/)]);
        expect(await see("via", later)).toMatchObject({ mayDecide: false, cantDecide: answer.message, waitsUntil: null });
        expect((await callBy("via", "get", "/access")).body.waiting).toBe(0);
        expect((await inOrg(() => approversSince())).find((a) => a.id === extra.via)?.cantDecide).toMatch(/Another super admin has to/);
      }
    } finally {
      await tenant.user.update({ where: { id: extra.via }, data: { email }, select: { id: true } });
    }
  });

  it("whoever approves or refuses is told so themselves, without a word about what it was", async () => {
    const id = await ask();
    await settled();
    await tenant.notification.deleteMany({ where: { category: "buddy.investigation" } });
    mail.sent.length = 0;
    await decision("via", id);
    const [told, ...more] = await notices("via");
    expect([told.title, more]).toEqual(["You approved an investigation request", []]);
    expect(told.body).toMatch(/If this was not you/);
    expect(`${told.title} ${told.body}`).not.toMatch(/Case 7|complaint|Ana|Ben/);
    const { email } = await tenant.user.findUniqueOrThrow({ where: { id: extra.via }, select: { email: true } });
    await vi.waitFor(() => expect(mail.sent.filter((m) => m.subject.startsWith("You ")).map((m) => [m.to, m.subject])).toEqual([[email, "You approved an investigation request"]]));
    await decision("vic", id, { decision: "REFUSED", note: "No" });
    expect(await titles("vic")).toEqual(["You refused an investigation request"]);
    expect(await titles("via")).toEqual(["You approved an investigation request", "An investigation was refused"]);
  });
});

describe("why reading is over before its time", () => {
  it("the asker reads the server's sentence with the request, nobody else does, and not when it ended or was stopped", async () => {
    await signInOf("sup", "adm", { at: new Date(Date.now() - 100 * DAY) });
    const id = await approved();
    expect(await see("sup", id)).toMatchObject({ open: true, closedBecause: null });
    // One of the two who approved sets the password of whoever once set the asker's.
    await signInOf("adm", "via");
    const { status, body } = await read("sup", id);
    expect([status, body.code]).toEqual([403, "BUDDY_INVESTIGATION_NOT_SEPARATE"]);
    expect(await see("sup", id)).toMatchObject({ open: false, state: "APPROVED", waitsUntil: null, closedBecause: body.message });
    for (const who of ["via", "vic", "adm"] as const) expect([who, (await see(who, id)).closedBecause]).toEqual([who, null]);
    const { requests } = (await callBy("sup", "get").expect(200)).body;
    expect(requests.find((r: { id: string }) => r.id === id)).not.toHaveProperty("closedBecause");
    await callBy("vic", "post", `/${id}/stop`, {}).expect(200);
    expect(await see("sup", id)).toMatchObject({ open: false, state: "STOPPED", closedBecause: null });
  });
});

describe("whoever could be signed in as somebody else, without any limit in time", () => {
  const LONG = 400 * DAY;
  const reset = async (by: Anyone, who: Anyone) => (await http(by, "post", `/users/${idOf(who)}/reset-password`).expect(200)).body.generatedPassword as string;
  /** They used an emailed link, as whoever got it could. */
  const byLink = (who: Anyone, password: string) => inOrg(async () => resetPassword(await issueResetToken(idOf(who), DAY), password));
  const about = /Ask another super admin/;
  const refusedAsTheirs = async (sending: PromiseLike<{ status: number; body: { code?: string; message?: string } }>) => {
    const { status, body } = await sending;
    expect([status, body.code, body.message]).toEqual([403, "BUDDY_INVESTIGATION_SIGN_IN", expect.stringMatching(about)]);
  };

  it.each([
    ["the asker", "adm", "adm"],
    ["whoever chose the approver", "sup", "adm"],
    ["nobody known", null, "adm"]
  ] as const)("a password that %s set never decides, also when the approver was chosen long after it", async (_who, by, asker) => {
    await signInOf("via", by, { at: new Date(Date.now() - LONG) });
    await refusedAsTheirs(decision("via", await ask({}, asker)));
  });
  // eslint-disable-next-line sonarjs/assertions-in-tests -- the helpers have them
  it("nor one set by somebody who could have been the asker, or by the one behind them", async () => {
    // val could have been signed in as vet, who set the password; and could have been adm, who asks.
    await signInOf("via", "vet", { at: new Date(Date.now() - LONG), behind: [extra.val] });
    await signInOf("adm", "val", { at: new Date(Date.now() - LONG) });
    const id = await ask({}, "adm");
    await refusedAsTheirs(decision("via", id));
    expect((await row(id)).approvedAt).toBeNull();
  });
  it("an own change of that password clears nothing: whoever set it can make that change. A reset by another super admin does", async () => {
    const first = await reset("sup", "via");
    await inOrg(() => changePassword(extra.via, first, "Chosen by whoever knew the first"));
    await ago(LONG);
    await refusedAsTheirs(decision("via", await ask()));
    await reset("adm", "via");
    await tenant.user.update({ where: { id: extra.via }, data: { mustChangePassword: false }, select: { id: true } });
    await ago(LONG);
    expect((await decision("via", await ask())).status).toBe(200);
  });
  it("two approvals that the same person could have given count as one, whichever was first", async () => {
    for (const who of ["via", "vic"] as const) await signInOf(who, "adm", { at: new Date(Date.now() - LONG) });
    const id = await ask();
    await decision("via", id);
    expect((await decision("vic", id)).body).toMatchObject({ state: "WAITING", approvals: 2 });
    expect((await decision("val", id)).body.state).toBe("APPROVED");
    // One of the approvers set the other's password.
    await tenant.signInChange.deleteMany({});
    await signInOf("vic", "via", { at: new Date(Date.now() - LONG) });
    const [first, second] = [await ask(), await ask()];
    for (const [request, order] of [[first, ["via", "vic"]], [second, ["vic", "via"]]] as const) {
      await decision(order[0], request);
      expect((await decision(order[1], request)).body.state).toBe("WAITING");
    }
  });

  it("an emailed link: an approver's three days begin again, an asker waits them", async () => {
    await direct("ana", "ben");
    const open = await approved();
    const waiting = await ask({}, "adm");
    for (const who of ["via", "sup"] as const) await byLink(who, `A new one of ${who}'s own`);
    for (const who of ["via", "sup"] as const) expect(await written(who)).toEqual([["RESET_LINK", idOf(who)]]);
    await settled();
    expect(await titles("adm")).toContain("How people sign in was changed");
    await refuses(decision("via", waiting), 404, "BUDDY_INVESTIGATION_NOT_FOUND");
    await refuses(read("sup", open), 403, "BUDDY_INVESTIGATION_SIGN_IN");
    await ago(WAIT + 1_000);
    await page(open);
    const later = await ask({}, "adm");
    expect((await decision("via", later)).status).toBe(200);
  });
  it("a link that somebody else could have read is theirs: they changed the mails or the address, however long ago", async () => {
    await direct("ana", "ben");
    const open = await approved({}, "adm");
    await http("sup", "patch", "/settings/mail", { host: `mail-${Date.now()}.example.test` }).expect(200);
    await http("sup", "patch", "/settings/mail", { host: null }).expect(200);
    await ago(LONG);
    await byLink("adm", "Perhaps not chosen by adm");
    await byLink("via", "Perhaps not chosen by via");
    expect(await written("adm")).toEqual([["RESET_LINK", extra.adm, ids.sup]]);
    await ago(LONG);
    await tenant.signInChange.updateMany({ where: { ofId: extra.adm }, data: { at: new Date() } });
    await refuses(read("adm", open), 403, "BUDDY_INVESTIGATION_NOT_ASKER");
    await refusedAsTheirs(decision("via", await ask()));
  });
  it("mail settings from before all this was written down count as changed by whoever is named there, or by nobody known", async () => {
    for (const [updatedById, behind] of [[ids.sup, ids.sup], [null, "?"]] as const) {
      await tenant.globalMailSettings.deleteMany({});
      await tenant.globalMailSettings.create({ data: { id: "global", host: "mail.example.test", updatedById } });
      await byLink("via", `A password, ${behind}`);
      expect((await written("via")).at(-1)).toEqual(["RESET_LINK", extra.via, behind]);
    }
  });

  it("one's own password without the present one, and one's own address, are written down as well", async () => {
    await direct("ana", "ben");
    const open = await approved({}, "adm");
    const { email } = await tenant.user.findUniqueOrThrow({ where: { id: extra.adm }, select: { email: true } });
    try {
      await http("adm", "patch", `/users/${extra.adm}`, { email: `inv-adm-${ORG}-new@integration.test` }).expect(200);
      await reset("adm", "adm");
      await http("adm", "post", "/users/bulk-action", { action: "RESET_PASSWORD", userIds: [extra.adm] }).expect(200);
      const all = await written("adm");
      expect(all.slice(0, 2)).toEqual([["EMAIL", extra.adm], ["PASSWORD", extra.adm]]);
      await refuses(read("adm", open), 403, "BUDDY_INVESTIGATION_SIGN_IN");
      await ago(WAIT + 1_000);
      await tenant.user.update({ where: { id: extra.adm }, data: { mustChangePassword: false }, select: { id: true } });
      await page(open, 1, {}, "adm");
    } finally {
      await tenant.user.update({ where: { id: extra.adm }, data: { email, mustChangePassword: false }, select: { id: true } });
    }
  });
  it("goes by the clock of the database, not the server's", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() - 30 * DAY });
    try {
      await inOrg(() => prisma.$transaction((tx) => noteSignIn(tx, { id: extra.adm, behind: [] }, "PASSWORD", { ofId: extra.via })));
    } finally {
      vi.useRealTimers();
    }
    expect(Math.abs((await tenant.signInChange.findFirstOrThrow()).at.getTime() - Date.now())).toBeLessThan(60_000);
  });

  it("the notice about the list names what was changed about signing in within ninety days, by whom and of whom", async () => {
    await signInOf("vet", "adm", { at: new Date(Date.now() - 80 * DAY) });
    await signInOf("val", "adm", { at: new Date(Date.now() - 100 * DAY) });
    await signInOf("ana", "adm");
    await http("sup", "patch", "/settings/sso/saml", saml).expect(200);
    await settled();
    await tenant.notification.deleteMany({ where: { category: "buddy.investigation" } });
    const choose = async (list: readonly Anyone[]) => {
      const { version, settings } = (await http("sup", "get", "/buddy/settings").expect(200)).body;
      await http("sup", "put", "/buddy/settings", { version, settings: { ...settings, investigationApproverIds: list.map(idOf) } }, await session("sup")).expect(200);
    };
    await tenant.buddyInvestigationApprover.deleteMany({ where: { userId: { in: [extra.vet, extra.val] } } });
    await choose(["via", "vet", "val"]);
    const { name } = await tenant.user.findUniqueOrThrow({ where: { id: ids.sup }, select: { name: true } });
    for (const who of ["via", "vic", "adm"] as const) {
      const body = (await notices(who)).find((n) => n.title === "Approvers of investigations were proposed")!.body;
      expect(body).toMatch(/Changes of how people sign in within the last 90 days: /);
      expect(body).toContain(`${name} changed single sign-on (SAML) (`);
      expect(body).toContain("adm Example changed the password of vet Example (");
      expect(body).not.toMatch(/of val Example|Ana/);
    }
    await tenant.signInChange.deleteMany({});
    await choose(["via", "vet", "vic"]);
    expect((await notices("adm")).at(-1)!.body).toContain("Nobody changed how people sign in within the last 90 days.");
  });
  it("warnings are mailed whatever the workspace switched off, other news is not", async () => {
    const off = await tenant.globalNotificationSettings.upsert({ where: { id: "global" }, create: { id: "global", emailBuddyChatAlert: false }, update: { emailBuddyChatAlert: false } });
    expect(off.emailBuddyChatAlert).toBe(false);
    try {
      const { email } = await tenant.user.findUniqueOrThrow({ where: { id: extra.via }, select: { email: true } });
      const subjects = () => mail.sent.filter((m) => m.to === email).map((m) => m.subject);
      await http("sup", "patch", "/settings/sso/saml", saml).expect(200);
      await vi.waitFor(() => expect(subjects()).toEqual(["How people sign in was changed"]));
      await controlPrisma.orgSsoConfig.deleteMany({ where: { organizationId: ORG } });
      await tenant.signInChange.deleteMany({});
      const id = await ask();
      await decision("via", id);
      await decision("vic", id);
      await vi.waitFor(() => expect(subjects()).toContain("You approved an investigation request"));
      await settled();
      expect(subjects()).toHaveLength(2);
      // Their role lost Buddy Chat: they are still an approver, and still to be warned.
      await denyRole("EMPLOYEE");
      await http("sup", "patch", "/settings/mail", { host: `mail-${Date.now()}.example.test` }).expect(200);
      await vi.waitFor(() => expect(subjects()).toHaveLength(3));
    } finally {
      await tenant.globalNotificationSettings.update({ where: { id: "global" }, data: { emailBuddyChatAlert: true } });
    }
  });

  it("a restored database says of every provider that nobody is known to have set it up", async () => {
    await http("sup", "patch", "/settings/sso/saml", saml).expect(200);
    await tenant.signInChange.deleteMany({ where: { what: { not: "SSO_SAML" } } });
    const behind = async () => inOrg(async () => behindSession(prisma, extra.adm, await session("adm", "SSO_SAML")));
    expect(await behind()).toEqual([ids.sup]);
    await noteRestoredSignIn(process.env.DATABASE_URL!);
    expect((await tenant.signInChange.findMany({ where: { byId: null } })).map((r) => r.what).sort()).toEqual(["SSO_GOOGLE", "SSO_LDAP", "SSO_MICROSOFT", "SSO_SAML"]);
    expect(await behind()).toEqual([ids.sup, "?"]);
  });
  it("whoever made an account is written down and named when it becomes an approver", async () => {
    const { body } = await http("sup", "post", "/users", { name: "Made Up", email: `made-up-${ORG}@integration.test`, password: "A long enough password 1!", role: "EMPLOYEE" }).expect(201);
    try {
      // The password as well: they typed it.
      expect((await tenant.signInChange.findMany({ where: { ofId: body.id }, orderBy: { id: "asc" } })).map((r) => [r.what, r.byId])).toEqual([["CREATED", ids.sup], ["PASSWORD", ids.sup]]);
    } finally {
      await tenant.user.delete({ where: { id: body.id } });
    }
  });
  it("whoever could have been the one who made an account, or made it a super admin, is written down, too", async () => {
    await http("sup", "patch", "/settings/sso/saml", saml).expect(200);
    const as = await session("adm", "SSO_SAML");
    const { body } = await http("adm", "post", "/users", { name: "Made Up", email: `made-up-${ORG}@integration.test`, password: "A long enough password 1!", role: "EMPLOYEE" }, as).expect(201);
    try {
      await http("adm", "patch", `/users/${body.id}`, { role: "SUPER_ADMIN", roles: ["SUPER_ADMIN"] }, as).expect(200);
      await http("adm", "patch", `/users/${body.id}`, { role: "SUPER_ADMIN", roles: ["SUPER_ADMIN"] }, as).expect(200);
      const rows = await tenant.signInChange.findMany({ where: { ofId: body.id }, orderBy: { id: "asc" } });
      expect(rows.filter((r) => r.what !== "PASSWORD").map((r) => [r.what, r.byId, JSON.parse(r.behind)])).toEqual([["CREATED", extra.adm, [ids.sup]], ["ROLE", extra.adm, [ids.sup]]]);
    } finally {
      await tenant.user.delete({ where: { id: body.id } });
    }
  });
  it("proposing and confirming approvers need a session with a password", async () => {
    const choose = async (s?: string) => {
      const { version, settings } = (await http("sup", "get", "/buddy/settings").expect(200)).body;
      return http("sup", "put", "/buddy/settings", { version, settings: { ...settings, investigationApproverIds: [...settings.investigationApproverIds, extra.vet] } }, s);
    };
    await tenant.buddyInvestigationApprover.deleteMany({ where: { userId: extra.vet } });
    const [own, theirs] = [await session("sup", "SSO_SAML"), await session("adm", "SSO_SAML")];
    await refuses(choose(own), 403, "BUDDY_INVESTIGATION_SIGN_IN");
    expect((await choose(await session("sup"))).status).toBe(200);
    const { approversProposal } = (await http("adm", "get", "/buddy/settings", {}, theirs).expect(200)).body;
    const decide = (s: string) => http("adm", "post", "/buddy/settings/approvers", { decision: "CONFIRMED", hash: approversProposal.hash }, s);
    await refuses(decide(theirs), 403, "BUDDY_INVESTIGATION_SIGN_IN");
    const { status, body } = await decide(await session("adm"));
    expect([status, body.settings?.investigationApproverIds.includes(extra.vet)]).toEqual([200, true]);
  });
});

describe("the log", () => {
  /** More entries than one answer holds, sealed as the app does it. */
  async function long(id: string, count: number): Promise<void> {
    const { addEntry, dbNow } = await import("../../src/services/buddy/investigations/log.js");
    const { INVESTIGATION, investigationCipher } = await import("../../src/services/buddy/investigations/scope.js");
    const { viewerOf } = await import("../../src/services/buddy/investigations/people.js");
    await inOrg(async () => {
      const viewer = await viewerOf(ids.sup);
      const it = await tenant.buddyInvestigation.findUniqueOrThrow({ where: { id }, select: INVESTIGATION });
      const at = await dbNow(tenant as never);
      for (let n = 0; n < count; n += 1) await addEntry(tenant as never, it, investigationCipher(viewer, it), { what: "OPENED_CHAT", byId: ids.sup, at, position: 1, messages: 1, fromSeq: 1, toSeq: 1 });
    });
  }
  it("can be paged back to the first entry, however many came after it, and takes only so many openings a day", async () => {
    await direct("ana", "ben");
    const id = await approved();
    await page(id);
    await long(id, 505);
    const view = await see("via", id);
    expect([view.log.length, view.logMore, view.log[0].no, view.logBefore, view.logDamaged]).toEqual([500, true, 509, 10, false]);
    const older = (who: Anyone, before: unknown) => callBy(who, "get", `/${id}/log?before=${before}`);
    const { log, before } = (await older("via", view.logBefore).expect(200)).body;
    expect([log.map((e: { no: number }) => e.no), log.at(-1).what, before]).toEqual([[9, 8, 7, 6, 5, 4, 3, 2, 1], "ASKED", null]);
    expect((await older("via", 505).expect(200)).body.before).toBe(5);
    expect((await older("via", 509).expect(200)).body.before).toBe(9);
    await refuses(older("ana", 10), 404, "BUDDY_INVESTIGATION_NOT_FOUND");
    expect((await older("via", "x")).status).toBe(422);
    // A changed entry shows on its page as well.
    await tenant.buddyInvestigationEvent.updateMany({ where: { investigationId: id, no: 6 }, data: { messages: 7 } });
    expect((await older("via", 10)).body.log.filter((e: { changed?: true }) => e.changed).map((e: { no: number }) => e.no)).toEqual([6]);
    await tenant.buddyInvestigationEvent.updateMany({ where: { investigationId: id, no: 6 }, data: { messages: 1 } });
    await refuses(read("sup", id), 429, "BUDDY_TOO_MANY");
    expect((await row(id)).entries).toBe(509);
    await tenant.buddyInvestigationEvent.updateMany({ where: { investigationId: id, no: 9 }, data: { at: new Date(Date.now() - 2 * DAY) } });
    expect(BUDDY_INVESTIGATION_LIMITS.opensPerDay).toBe(500);
    await refuses(read("sup", id), 429, "BUDDY_TOO_MANY");
  }, 60_000);
  it("the newest entries taken away and the number put right: writing on, closing and stopping never make it whole again", async () => {
    await direct("ana", "ben");
    const id = await approved();
    for (let n = 0; n < 3; n += 1) await page(id);
    await tenant.buddyInvestigationEvent.deleteMany({ where: { investigationId: id, no: { gte: 5 } } });
    await tenant.buddyInvestigation.update({ where: { id }, data: { entries: 4 }, select: { id: true } });
    expect((await see("adm", id)).logDamaged).toBe(true);
    // The closing note may still be written. It hides nothing.
    expect((await callBy("sup", "post", `/${id}/closing`, { text: "Nothing was found." }).expect(200)).body).toMatchObject({ logDamaged: true, open: false, closing: "Nothing was found." });
    await refuses(read("sup", id), 409, "BUDDY_INVESTIGATION_SCOPE_WRONG");
    expect((await callBy("adm", "post", `/${id}/stop`, {}).expect(200)).body).toMatchObject({ logDamaged: true, state: "STOPPED" });
    expect((await see("adm", id)).logDamaged).toBe(true);
    // All of it taken away, as if nothing had ever happened.
    const other = await approved();
    await tenant.buddyInvestigationEvent.deleteMany({ where: { investigationId: other } });
    await tenant.buddyInvestigation.update({ where: { id: other }, data: { entries: 0, entriesMark: "" }, select: { id: true } });
    await refuses(read("sup", other), 409, "BUDDY_INVESTIGATION_SCOPE_WRONG");
    expect((await callBy("adm", "post", `/${other}/stop`, {}).expect(200)).body.logDamaged).toBe(true);
  });
  it.each([
    ["a number no entry can follow", { entries: 2_147_483_647 }],
    ["a key that does not open", { wrappedKey: "broken" }]
  ])("access can be stopped with %s", async (_what, data) => {
    await direct("ana", "ben");
    const id = await approved();
    await tenant.buddyInvestigation.update({ where: { id }, data, select: { id: true } });
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    await callBy("adm", "post", `/${id}/stop`, {});
    const after = await row(id);
    expect([after.state, after.endedById, after.entriesMark]).toEqual(["STOPPED", extra.adm, "damaged"]);
    await settled();
    expect(await titles("via")).toContain("An investigation was stopped");
    vi.restoreAllMocks();
  });
  it("says which messages and which file were opened, by their numbers", async () => {
    const chatId = await direct("ana", "ben");
    for (let n = 1; n <= 3; n += 1) await sent("ana", chatId, `Line ${n}`);
    const id = await approved();
    await page(id);
    expect((await see("via", id)).log[0]).toMatchObject({ what: "OPENED_CHAT", messages: 3, fromSeq: 1, toSeq: 3, fileId: null });
    // The entry of a file: buddy-investigation-reading writes a real one.
    expect(Object.keys((await see("via", id)).log[0])).toEqual(expect.arrayContaining(["fromSeq", "toSeq", "fileId"]));
  });
});

describe("who is involved", () => {
  it("adding people to the group takes nothing from the asker, the approvers or the super admins", async () => {
    const chatId = await group("ana", ["ben"], { name: "Harbour" });
    await sent("ana", chatId, "Line 1");
    const id = await approved({ chats: [theGroup("Harbour", "ana")] });
    for (const who of ["sup", "adm", "via", "vic", "val", "vet"] as const) await member(chatId, who);
    expect((await page(id)).messages.length).toBeGreaterThan(0);
    for (const who of ["sup", "adm", "via", "val"] as const) expect(await see(who, id), who).toMatchObject({ id, mayStop: true });
    await callBy("val", "post", `/${id}/stop`, {}).expect(200);
    expect(await titles("vet")).toContain("An investigation was stopped");
  });
  it("members of every group that fits, also when several do; nobody learns that, or which groups they are", async () => {
    const [one, two] = [await group("ana", ["ben"], { name: "Twin" }), await group("ana", ["cara"], { name: "Twin" })];
    await member(one, "adm");
    await member(two, "via");
    await member(two, "vic", { leftAt: new Date(), toSeq: 1 });
    const id = await ask({ chats: [theGroup("Twin", "ana")] });
    await settled();
    expect((await tenant.buddyInvestigationChat.findMany({ where: { investigationId: id } })).map((c) => [c.result, c.chatId])).toEqual([["SEVERAL", null]]);
    for (const who of ["adm", "via", "vic", "ben", "cara"] as const) {
      await refuses(callBy(who, "get", `/${id}`), 404, "BUDDY_INVESTIGATION_NOT_FOUND");
      expect((await callBy(who, "get", "")).body.requests).toEqual([]);
      expect(await notices(who)).toEqual([]);
    }
    const seen = JSON.stringify(await see("sup", id));
    for (const hidden of [extra.adm, extra.via, extra.vic, ids.ben, ids.cara, "SEVERAL"]) expect(seen).not.toContain(hidden);
    // HR's note for the person's own data speaks of those who were named only.
    expect(await tenant.buddyInvestigationPerson.findMany({ where: { investigationId: id, how: "NAMED" }, select: { userId: true } })).toEqual([{ userId: ids.ana }]);
  });
  it("trying names of groups is counted, also when the answer is a refusal", async () => {
    await group("ana", ["ben", "sup"], { name: "With sup" });
    const own = () => callBy("sup", "post", "", wanted({ chats: [theGroup("With sup", "ana")] }));
    for (let n = 0; n < BUDDY_INVESTIGATION_LIMITS.perDay; n += 1) await refuses(own(), 409, "BUDDY_INVESTIGATION_OWN_CHAT");
    await refuses(own(), 429, "BUDDY_TOO_MANY");
    expect(await tenant.buddyInvestigation.count()).toBe(0);
  });
  it("is under the seal: a row that is taken away, added or changed opens nothing, and gives nobody a decision", async () => {
    const chatId = await group("ana", ["ben"], { name: "Harbour" });
    await member(chatId, "vet");
    const chats = [theGroup("Harbour", "ana")];
    const TAMPER = [
      (id: string) => tenant.buddyInvestigationPerson.deleteMany({ where: { investigationId: id, userId: extra.vet } }),
      (id: string) => tenant.buddyInvestigationPerson.create({ data: { investigationId: id, userId: ids.zed } }),
      (id: string) => tenant.buddyInvestigationPerson.updateMany({ where: { investigationId: id, userId: ids.ana }, data: { how: "MEMBER" } })
    ];
    for (const tamper of TAMPER) {
      const id = await approved({ chats });
      await page(id);
      await tamper(id);
      await refuses(read("sup", id), 409, "BUDDY_INVESTIGATION_SCOPE_WRONG");
      expect((await logOf(id)).at(-1)).toBe("SCOPE_WRONG");
    }
    await tenant.buddyInvestigation.deleteMany({});
    const waiting = await ask({ chats }, "adm");
    await TAMPER[0](waiting);
    await refuses(decision("via", waiting), 409, "BUDDY_INVESTIGATION_CHANGED");
  });
  // eslint-disable-next-line sonarjs/assertions-in-tests -- the helpers have them
  it("a person who was erased may be missing", async () => {
    await direct("ana", "ben");
    const id = await approved();
    await tenant.buddyInvestigationPerson.deleteMany({ where: { investigationId: id, userId: ids.ben } });
    await tenant.hrRetentionCase.create({ data: { subjectKind: "USER", subjectUserId: ids.ben, status: "CLOSED", exitDay: new Date(0), nextDueOn: new Date(0), lastErasedAt: new Date() } });
    expect(await page(id)).toHaveProperty("messages");
  });
});

describe("notices", () => {
  it("a server that stops in the middle leaves neither the change nor the notice, and the next try tells once", async () => {
    await direct("ana", "ben");
    const id = await ask({ chats: [between("ana", "ben")] });
    await settled();
    await decision("via", id);
    const count = () => tenant.notification.count({ where: { category: "buddy.investigation" } });
    const before = await count();
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const broken = async (work: () => Promise<unknown>) => {
      await tenant.$executeRawUnsafe("ALTER TABLE `Notification` CHANGE `body` `bodyx` TEXT NOT NULL");
      try {
        await work();
      } finally {
        await tenant.$executeRawUnsafe("ALTER TABLE `Notification` CHANGE `bodyx` `body` TEXT NOT NULL");
      }
    };
    await broken(async () => expect((await decision("vic", id)).status).toBe(500));
    expect(await row(id)).toMatchObject({ state: "WAITING", entries: 2 });
    expect((await decision("vic", id)).body.state).toBe("APPROVED");
    await settled();
    // sup, adm, val, vet and via learn that it was approved, vic that they approved it.
    expect(await count()).toBe(before + 6);
    // Ending is the one thing that never waits for a notice.
    await broken(async () => callBy("adm", "post", `/${id}/stop`, {}));
    expect((await row(id)).state).toBe("STOPPED");

    // "It waits" has its time only together with the notices.
    await tenant.buddyInvestigation.updateMany({ data: { toldAt: null, state: "WAITING" } });
    await broken(() => inOrg(() => keepInvestigations()));
    expect((await row(id)).toldAt).toBeNull();
    const again = await count();
    await inOrg(() => Promise.all([keepInvestigations(), keepInvestigations()]));
    expect((await row(id)).toldAt).not.toBeNull();
    expect(await count()).toBe(again + 4);
    vi.restoreAllMocks();
  });
});

describe("for the screens", () => {
  const find = (who: Anyone, q: string) => callBy(who, "get", `/people?q=${encodeURIComponent(q)}`);
  it("whoever may ask finds people by name, also those who have left, and learns nothing else about them", async () => {
    await tenant.user.update({ where: { id: ids.cara }, data: { status: "INACTIVE" }, select: { id: true } });
    await tenant.user.update({ where: { id: ids.ben }, data: { deletedAt: new Date(), status: "INACTIVE" }, select: { id: true } });
    try {
      const names = await tenant.user.findMany({ where: { id: { in: [ids.ana, ids.ben, ids.cara] } }, select: { id: true, name: true } });
      const nameOf = (id: string) => names.find((u) => u.id === id)!.name;
      for (const who of ["via", "sup"] as const)
        for (const [id, hasLeft] of [[ids.ana, false], [ids.ben, true], [ids.cara, true]] as const) expect((await find(who, nameOf(id).slice(0, 12)).expect(200)).body.people).toContainEqual({ id, name: nameOf(id), hasLeft });
      expect((await find("via", "Example").expect(200)).body.people.length).toBeLessThanOrEqual(BUDDY_INVESTIGATION_LIMITS.peopleMax);
      expect((await find("via", "Example")).body.people.map((p: { id: string }) => p.id)).not.toContain(extra.via);
      // Not by their address, and "%" is no way to list everybody.
      for (const q of ["integration.test", "%%", "__", "a%"]) expect((await find("via", q).expect(200)).body).toEqual({ people: [] });
      for (const q of ["", "a", " a "]) expect((await find("via", q)).status).toBe(422);
    } finally {
      await tenant.user.updateMany({ where: { id: { in: [ids.ben, ids.cara] } }, data: { status: "ACTIVE", deletedAt: null } });
    }
  });
  it("for everybody else that search is not there, whatever they send, and it is limited", async () => {
    await tenant.buddyInvestigationApprover.update({ where: { userId: extra.vic }, data: { since: new Date() } });
    const none = (await callBy("ana", "get", "/00000000-0000-4000-8000-000000000000").expect(404)).body;
    for (const who of ["ana", "zed", "vic"] as const) for (const q of ["Ana", "a"]) expect((await find(who, q).expect(404)).body).toEqual(none);
    for (let n = 0; n < 30; n += 1) await find("val", "Ana").expect(200);
    await refuses(find("val", "Ana"), 429, "BUDDY_TOO_MANY");
    await investigationsInPlan(false);
    expect((await find("via", "Ana").expect(404)).body).toEqual(none);
  });
  it("the days come back as they were asked for", async () => {
    const [from, to] = [dayBefore(5), dayBefore(0)];
    const id = await ask({ from, to });
    expect(await see("via", id)).toMatchObject({ fromDay: from, toDay: to });
    expect((await callBy("via", "get", "")).body.requests[0]).toMatchObject({ fromDay: from, toDay: to });
  });
  it("an approver sees since when they are one, and who chose them, until they decide", async () => {
    const id = await ask({}, "adm");
    const { since } = await tenant.buddyInvestigationApprover.findUniqueOrThrow({ where: { userId: extra.via } });
    expect((await see("via", id)).youAsApprover).toEqual({ approverSince: since.toISOString(), chosenBy: expect.objectContaining({ id: ids.sup }) });
    for (const who of ["adm", "sup"] as const) expect((await see(who, id)).youAsApprover).toBeNull();
    expect((await decision("via", id)).body.youAsApprover).toBeNull();
    expect((await see("vic", id)).youAsApprover).not.toBeNull();
    expect((await see("vic", await ask({}, "vic"))).youAsApprover).toBeNull();
  });
});
